"""Opt-in local orchestration for original hub work/result protocol.

Client is a trusted injected transport; no HTTP/auth implementation or agent
process is supplied here. No source event emission, channel or CLI replacement.
All external outcomes are claim-before-call; never automatically retry unknowns.
"""
from copy import deepcopy
import json

from .first_module import PlanningError, _text


class HubJobAnswers:
    """Process-local references for answers fetched by the trusted worker client.

    Not authentication on its own. Only the bridge may stage authenticated jobs;
    never expose _stage/read_answer to model tools or raw callback endpoints.
    """
    def __init__(self):
        self._items = {}
    def _stage(self, answer):
        ref = object()
        self._items[ref] = deepcopy(answer)
        return ref
    def read_answer(self, reference):
        try:
            return deepcopy(self._items[reference])
        except (KeyError,TypeError):
            raise PlanningError('answer reference was not issued by trusted hub worker') from None
    def _forget(self, reference):
        self._items.pop(reference,None)


class PlanningHubWorker:
    """Trusted installation binds one hub/rule/workbench; disabled by default.

    client.work takes the documented claim/wait/running/capacity fields;
    client.result(run, token, body) uses the original run token. A real client
    must independently authenticate the fixed hub and protect those tokens.
    Hub rules must partition the planning lane by task subject (parallel set).
    No token is persisted. After crash/uncertainty, independent reconciliation is
    required; this prototype deliberately cannot replay a receipt automatically.
    """
    def __init__(self, workbench, client, answer_source, *, rule_name, source_name, initial_event_types, enabled=False):
        if workbench.hub_answers is not answer_source or type(answer_source) is not HubJobAnswers:
            raise PlanningError('workbench must use this trusted job answer source')
        _text(rule_name,200,'hub rule')
        _text(source_name,100,'hub source')
        if not isinstance(initial_event_types,(tuple,list)) or not initial_event_types:
            raise PlanningError('explicit initial event types required')
        for event_type in initial_event_types:
            _text(event_type,64,'event type')
            if event_type == 'card.answered':
                raise PlanningError('card.answered is reserved for answer continuations')
        self.event_types = frozenset(initial_event_types)
        self.source_name = source_name
        if type(enabled) is not bool:
            raise PlanningError('enabled must be boolean')
        self.w, self.client, self.source = workbench,client,answer_source
        self.rule, self.enabled = rule_name,enabled
        self.db = workbench.gate.db
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_hub_runs(
          claim TEXT PRIMARY KEY, command_id TEXT NOT NULL, decision_key TEXT NOT NULL,
          phase TEXT NOT NULL, state TEXT NOT NULL, run INTEGER UNIQUE, result_json TEXT)''')
        self.db.execute("CREATE UNIQUE INDEX IF NOT EXISTS planning_hub_active_step ON planning_hub_runs(command_id,decision_key,phase) WHERE state!='idle'")
        self.db.commit()

    def step(self, *, claim_id):
        """One bounded claim + question receipt OR answer/resume + receipt.

        Returned resume is a handoff only. Hub receipt outcome=done ends this
        orchestration run; it does not mean the requested software was developed.
        """
        if not self.enabled:
            raise PlanningError('hub worker bridge is disabled')
        _text(claim_id,200,'hub claim')
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM planning_hub_runs WHERE claim=?',(claim_id,)).fetchone():
                raise PlanningError('claim already attempted; reconcile, no automatic replay')
            if self.db.execute("SELECT 1 FROM planning_hub_runs WHERE state IN ('claiming','working','submitting','uncertain')").fetchone():
                raise PlanningError('previous hub lease needs reconciliation before claiming more work')
            self.db.execute('INSERT INTO planning_hub_runs VALUES (?,?,?,?,?,NULL,NULL)',
                             (claim_id,'unrouted:'+claim_id,'','unrouted','claiming'))
        try:
            response = self.client.work(claim=claim_id,wait=0,running=[],capacity=True)
            if (type(response) is not dict or 'job' not in response or type(response.get('cancel')) is not list or
                    any(type(x) is not int or x < 1 for x in response['cancel'])):
                raise PlanningError('invalid hub work response')
            job = response.get('job')
            if job is None:
                with self.db:
                    self.db.execute("UPDATE planning_hub_runs SET state='idle' WHERE claim=?",(claim_id,))
                return {'status':'idle','execution_verified':False}
            if type(job) is not dict or type(job.get('run')) is not int or not 1 <= job['run'] <= 9007199254740991:
                raise PlanningError('invalid hub run')
            _text(job.get('token'),100,'run token')
            if job['run'] in response['cancel']:
                raise PlanningError('hub run was cancelled')
            if type(job.get('rule')) is not dict or job['rule'].get('name') != self.rule:
                raise PlanningError('unexpected hub rule')
            context = job.get('context')
            if type(context) is not dict or type(context.get('events')) is not list or not context['events']:
                raise PlanningError('hub job missing task events')
            subjects = {e.get('subject') for e in context['events'] if type(e) is dict and isinstance(e.get('subject'),str)}
            if len(subjects) != 1 or len([e for e in context['events'] if type(e) is dict and isinstance(e.get('subject'),str)]) != len(context['events']):
                raise PlanningError('hub job must belong to exactly one task lane')
            task_id = subjects.pop()
            row = self.db.execute('SELECT command_id FROM planning_intake WHERE task_id=?',(task_id,)).fetchone()
            if row is None:
                raise PlanningError('hub task is not a local planning task')
            command_id = row['command_id']
            request = self.w.intake.get(command_id)
            if request.state != 'planning_claimed':
                raise PlanningError('planning task is not locally claimed')
            if type(context.get('answers')) is not list:
                raise PlanningError('hub answers missing')
            phase = 'answer' if context['answers'] else 'question'
            allowed_types = self.event_types | ({'card.answered'} if phase == 'answer' else set())
            if any(e.get('source') != self.source_name or not isinstance(e.get('type'),str) or e['type'] not in allowed_types for e in context['events']):
                raise PlanningError('hub event source/type is outside trusted route policy')
            if phase == 'answer' and not any(e['type']=='card.answered' for e in context['events']):
                raise PlanningError('answer context has no matching card continuation event')
            if phase == 'answer':
                keys = []
                questions = self.db.execute(
                    'SELECT decision_key,ask_json FROM planning_questions WHERE task_id=? AND state=?',
                    (task_id,'claimed')).fetchall()
                for answer in context['answers']:
                    if type(answer) is not dict:
                        raise PlanningError('invalid scoped planning answer')
                    matches = [r['decision_key'] for r in questions
                               if json.loads(r['ask_json']).get('about') == answer.get('about')]
                    if len(matches) != 1 or matches[0] in keys:
                        raise PlanningError('each answer must match one distinct local question')
                    keys.append(matches[0])
                key = keys[0] if len(keys) == 1 else None
            else:
                # Hub claimNext is unfiltered. Select local policy only AFTER
                # routing its actual task, never predict queue order or key.
                key = None
                for candidate in self.w.gate.requirements:
                    decision = self.w.gate.inspect(command_id,candidate,context=self.w.context)
                    if decision['status'] == 'needs_input' and decision['question_state'] == 'pending':
                        key = candidate
                        break
                if key is None:
                    raise PlanningError('no permitted pending question for claimed task')
            # Encode ALL answer key sets identically, with a versioned phase
            # domain separate from legacy raw/synthetic labels. Do not rewrite
            # ambiguous legacy labels. Their uncertain leases still block, and
            # per-question resume claims remain the authoritative replay guard.
            ledger_phase = 'answer_v2' if phase == 'answer' else phase
            ledger_key = (json.dumps(sorted(keys),ensure_ascii=False,separators=(',',':'))
                          if phase == 'answer' else key)
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET command_id=?,decision_key=?,phase=?,run=?,state='working' WHERE claim=?",
                                 (command_id,ledger_key,ledger_phase,job['run'],claim_id))
            resume = None
            resumes = []
            if phase == 'question':
                if context['answers']:
                    raise PlanningError('answer context cannot be consumed as a question run')
                packet = self.w.prepare_question(command_id,key)
                if packet['status'] != 'question_prepared':
                    raise PlanningError('no newly prepared question; do not fabricate a receipt')
                body = {'outcome':'done','summary':'等待本人澄清规划，不代表开发完成','ask':[packet['ask']]}
            else:
                references = []
                try:
                    for answer_key, answer in zip(keys,context['answers']):
                        references.append((answer_key,self.source._stage(answer)))
                    resumes = self.w.resume_batch_from_hub(command_id,references)
                    resume = resumes[0] if len(resumes) == 1 else None
                finally:
                    for _, ref in references:
                        self.source._forget(ref)
                body = {'outcome':'done','summary':'已记录规划回答并领取本地恢复记录，尚未执行开发'}
            encoded = json.dumps(body,ensure_ascii=False,sort_keys=True,allow_nan=False)
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='submitting',result_json=? WHERE claim=?",(encoded,claim_id))
            ack = self.client.result(job['run'],job['token'],deepcopy(body))
            if (type(ack) is not dict or ack.get('rejected') != [] or
                    ('duplicate' in ack and type(ack['duplicate']) is not bool)):
                raise PlanningError('hub result not acknowledged cleanly')
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='acknowledged' WHERE claim=?",(claim_id,))
            return {'status':'acknowledged','run':job['run'],'command_id':command_id,'decision_key':key if phase == 'question' or len(keys) == 1 else None,
                    'decision_keys':keys if phase == 'answer' else [key],
                    'resume':resume,'resumes':resumes,'execution_verified':False}
        except Exception:
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='uncertain' WHERE claim=?",(claim_id,))
            # Never log/propagate transport errors containing tokens or raw text.
            raise PlanningError('hub step incomplete or outcome unknown; reconcile without automatic retry') from None
