"""Trusted hub answer consumption and durable, offline planning resumption.

This API does NOT authenticate JSON. Only an authenticated hub worker may call it
with Job.context.answers; never wire it to command-bot events or public callbacks.
"""
import hashlib
import json
from datetime import datetime

from .first_module import PlanningError, _text
from .knowledge import KnowledgeStore
from .planning_decisions import _validate_hub_ask


class PlanningAnswers:
    """Uses the gate's shared-file transaction; does not own/close its connection.

    decision_options maps configured keys to indices whose exact displayed labels
    are concrete decisions. Other choices/free text are archived for interpretation,
    never silently converted into confirmed decisions or execution permission.
    """
    def __init__(self, gate, *, decision_options):
        self.gate, self.db = gate, gate.db
        self.decision_options = {}
        for key, indices in decision_options.items():
            if key not in gate.requirements:
                raise PlanningError('unknown decision option key')
            indices = frozenset(indices)
            if any(type(i) is not int or not 0 <= i < len(gate.requirements[key].options) for i in indices):
                raise PlanningError('invalid concrete decision option')
            self.decision_options[key] = indices
        gate._check_connections(require_shared=True)
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_answers (
            question_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
            claim_id TEXT NOT NULL, card INTEGER NOT NULL UNIQUE,
            digest TEXT NOT NULL, answer_json TEXT NOT NULL,
            status TEXT NOT NULL, entry_ids_json TEXT NOT NULL,
            post_fingerprint TEXT NOT NULL,
            resume_state TEXT NOT NULL CHECK(resume_state IN ('pending','claimed'))
        )''')
        self.db.commit()

    @staticmethod
    def _validate_answer(answer):
        fields = {'card','title','options','choice','text','about','by','at'}
        if type(answer) is not dict or not fields <= answer.keys():
            raise PlanningError('complete authenticated context answer required')
        card, choice = answer['card'], answer['choice']
        if type(card) is not int or not 1 <= card <= 9007199254740991:
            raise PlanningError('invalid hub card')
        if choice is not None and type(choice) is not int:
            raise PlanningError('invalid answer choice')
        text = answer['text']
        if text is not None and (not isinstance(text,str) or len(text)>4000):
            raise PlanningError('invalid answer text')
        if text is not None:
            try:
                text.encode('utf-8')
            except UnicodeEncodeError:
                raise PlanningError('invalid answer Unicode') from None
        if choice is None and (text is None or not text.strip()):
            raise PlanningError('empty free answer')
        _text(answer['by'],500,'answer actor')
        _text(answer['at'],100,'answer timestamp')
        try:
            at = datetime.fromisoformat(answer['at'].replace('Z','+00:00'))
            if at.tzinfo is None:
                raise ValueError()
        except (TypeError,ValueError):
            raise PlanningError('answer timestamp must include timezone') from None
        body = {key: answer[key] for key in fields if key != 'at'}
        try:
            encoded = json.dumps(body,sort_keys=True,ensure_ascii=False,allow_nan=False).encode()
        except (TypeError,ValueError,UnicodeEncodeError):
            raise PlanningError('invalid answer encoding') from None
        return hashlib.sha256(encoded).hexdigest()

    def _question(self, command_id, key, context):
        request, spec, refs, fingerprint = self.gate._evidence(command_id,key,context,shared=True)
        row = self.db.execute('SELECT * FROM planning_questions WHERE task_id=? AND decision_key=?',
                              (request.task_id,key)).fetchone()
        if row is None or row['state'] != 'claimed':
            raise PlanningError('question was not handed to the hub')
        ask = json.loads(row['ask_json'])
        _validate_hub_ask(ask)
        return request,spec,refs,fingerprint,row,ask

    def accept_answer(self, command_id, key, answer, *, context):
        """Record a trusted answer once. No outgoing message or model invocation.

        The first authenticated answer binds its card to the exact random about
        identifier; card reuse across questions is rejected. This is not a delivery
        receipt or independent platform verification performed by this module.
        """
        self.gate._check_connections(require_shared=True)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return self._accept_answer_locked(command_id,key,answer,context=context)

    def _accept_answer_locked(self, command_id, key, answer, *, context, expected_actor=None, identity_binding_id=None):
        """Internal transaction join for the verified identity bridge only.

        expected_actor is not a public authentication mechanism. The bridge must
        validate current binding and event evidence in this same transaction.
        """
        if not self.db.in_transaction:
            raise PlanningError('answer consumption requires an active transaction')
        digest = self._validate_answer(answer)
        answer = {field: answer[field] for field in ('card','title','options','choice','text','about','by','at')}
        request,spec,refs,fingerprint,question,ask = self._question(command_id,key,context)
        self._require_identity_bridge(question['id'],identity_binding_id)
        if (answer['by'] != (request.intent.source.actor_id if expected_actor is None else expected_actor) or answer['about'] != ask['about'] or
                answer['title'] != ask['title'] or answer['options'] != ask['options']):
            raise PlanningError('answer does not match question and original owner')
        choice = answer['choice']
        if choice is not None and not 0 <= choice < len(ask['options']):
            raise PlanningError('answer choice outside displayed options')
        previous = self.db.execute('SELECT * FROM planning_answers WHERE question_id=?',(question['id'],)).fetchone()
        if previous is not None:
            if previous['digest'] != digest or previous['claim_id'] != request.claim_id:
                raise PlanningError('conflicting answer replay or planning claim')
            return self._receipt(previous,duplicate=True)
        if fingerprint != question['fingerprint']:
            raise PlanningError('decision context changed; stale answer refused')
        if self.db.execute('SELECT 1 FROM planning_answers WHERE card=?',(answer['card'],)).fetchone():
            raise PlanningError('hub card already bound to another question')
        store = object.__new__(KnowledgeStore)
        store._db = self.db
        source = 'hub:card:' + str(answer['card']) + ':question:' + question['id']
        entry_ids = []
        if choice in self.decision_options.get(key,frozenset()) and not (answer['text'] or '').strip():
            value = ask['options'][choice]
            # Supersede only the exact currently displayed decision tips.
            # _insert joins this transaction; public add/supersede commit or
            # open their own transaction and must not be called here.
            old_entries = [store.get(context,spec.scope,ref['id']) for ref in refs]
            for old in old_entries or [None]:
                entry = store._insert(context,spec.scope,kind='decision',title=key,
                                      content=value,source=source,status='confirmed',previous=old)
                entry_ids.append(entry['id'])
            status = 'decision_recorded'
        else:
            content = ('选择：' + ask['options'][choice] + '\n' if choice is not None else '') + (answer['text'] or '')
            entry = store._insert(context,spec.scope,kind='knowledge',title='planning-response:' + key,
                                  content=content,source=source,status='draft')
            entry_ids.append(entry['id'])
            status = 'needs_interpretation'
        post_fingerprint = self.gate._evidence(command_id,key,context,shared=True)[3]
        self.db.execute('INSERT INTO planning_answers VALUES (?,?,?,?,?,?,?,?,?,?)',
                        (question['id'],request.task_id,request.claim_id,answer['card'],digest,
                         json.dumps(answer,ensure_ascii=False),status,json.dumps(entry_ids),post_fingerprint,'pending'))
        row = self.db.execute('SELECT * FROM planning_answers WHERE question_id=?',(question['id'],)).fetchone()
        return self._receipt(row,duplicate=False)

    @staticmethod
    def _receipt(row, *, duplicate):
        return {'question_id':row['question_id'],'task_id':row['task_id'],'status':row['status'],
                'entry_ids':json.loads(row['entry_ids_json']),'duplicate':duplicate,'execution_verified':False}

    def _require_identity_bridge(self, question_id, binding_id):
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='planning_identity_bindings'").fetchone():
            return
        bindings = self.db.execute('SELECT id,state FROM planning_identity_bindings WHERE question_id=?',(question_id,)).fetchall()
        if bindings and not any(row['id']==binding_id and row['state']=='active' for row in bindings):
            raise PlanningError('bound question requires its active verified identity bridge')

    def claim_resume(self, command_id, key, *, context):
        """Return one durable resume record; does not launch/approve planning work."""
        self.gate._check_connections(require_shared=True)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return self._claim_resume_locked(command_id,key,context=context)

    def _claim_resume_locked(self, command_id, key, *, context, identity_binding_id=None):
        if not self.db.in_transaction:
            raise PlanningError('resume requires active transaction')
        # Every resume claim passes here (answers, identity bridge, workbench): the control is read inside the transaction.
        self.gate.intake.require_run_authorization()
        request,spec,refs,fingerprint,question,ask = self._question(command_id,key,context)
        self._require_identity_bridge(question['id'],identity_binding_id)
        row = self.db.execute('SELECT * FROM planning_answers WHERE question_id=?',(question['id'],)).fetchone()
        if row is None or row['resume_state'] != 'pending':
            raise PlanningError('no unclaimed planning answer')
        if row['claim_id'] != request.claim_id or fingerprint != row['post_fingerprint']:
            raise PlanningError('planning context changed before resume')
        self.db.execute("UPDATE planning_answers SET resume_state='claimed' WHERE question_id=?",(question['id'],))
        return {'task_id':request.task_id,'command_id':command_id,'intent_text':request.intent.text,
                'question_id':question['id'],'status':row['status'],
                'answer':json.loads(row['answer_json']),'entry_ids':json.loads(row['entry_ids_json']),
                'execution_verified':False}
