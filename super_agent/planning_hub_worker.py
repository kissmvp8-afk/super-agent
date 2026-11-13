"""Opt-in local orchestration for original hub work/result protocol.

Client is a trusted injected transport; no HTTP/auth implementation or agent
process is supplied here. No source event emission, channel or CLI replacement.
All external outcomes are claim-before-call; never automatically retry unknowns.
"""
from copy import deepcopy
from contextlib import contextmanager
import os
import stat
import json

from .planning_hub_reconciliation import VerifiedHubTerminal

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
    def __init__(self, workbench, client, answer_source, *, rule_name, source_name, initial_event_types, enabled=False, reconciliation_verifier=None):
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
        self.reconciliation_verifier = reconciliation_verifier
        self.db = workbench.gate.db
        self._database_identity = None
        self._active_lock_fd = None
        self._database_path = next(row[2] for row in self.db.execute('PRAGMA database_list') if row[1] == 'main')
        if not self._database_path:
            raise PlanningError('persistent single-link database required')
        self._database_path = os.path.realpath(self._database_path)
        self._lock_path = self._database_path + '.planning-hub.lock'
        self._database_identity = self._validate_database()
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_hub_runs(
          claim TEXT PRIMARY KEY, command_id TEXT NOT NULL, decision_key TEXT NOT NULL,
          phase TEXT NOT NULL, state TEXT NOT NULL, run INTEGER UNIQUE, result_json TEXT)''')
        self.db.execute("CREATE UNIQUE INDEX IF NOT EXISTS planning_hub_active_step ON planning_hub_runs(command_id,decision_key,phase) WHERE state!='idle'")
        self.db.commit()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            columns = {row['name'] for row in self.db.execute('PRAGMA table_info(planning_hub_runs)')}
            for column in ('rule_name','source_name'):
                if column not in columns:
                    self.db.execute('ALTER TABLE planning_hub_runs ADD COLUMN ' + column + ' TEXT')
            if 'operation_lock' not in columns:
                self.db.execute('ALTER TABLE planning_hub_runs ADD COLUMN operation_lock INTEGER')
            self.db.execute('''CREATE TABLE IF NOT EXISTS planning_hub_reconciliations(
              claim TEXT PRIMARY KEY REFERENCES planning_hub_runs(claim),
              run INTEGER NOT NULL, terminal TEXT NOT NULL, operator TEXT NOT NULL,
              evidence_id TEXT NOT NULL, result_json TEXT,
              recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)''')

    def _validate_database(self):
        try:
            info = os.lstat(self._database_path)
            identity = (info.st_dev,info.st_ino)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
                    self._database_identity not in (None,identity)):
                raise ValueError()
            return identity
        except Exception:
            raise PlanningError('database identity changed or has hard links; keep isolated') from None

    def _assert_operation_files(self):
        try:
            database = self._validate_database()
            held = os.fstat(self._active_lock_fd)
            named = os.lstat(self._lock_path)
            identity = (held.st_dev,held.st_ino)
            if (not stat.S_ISREG(held.st_mode) or held.st_nlink != 1 or
                    not stat.S_ISREG(named.st_mode) or named.st_nlink != 1 or
                    identity != (named.st_dev,named.st_ino) or identity == database):
                raise ValueError()
        except Exception:
            raise PlanningError('operation file identity changed; keep isolated') from None

    @contextmanager
    def _exclusive_operation(self):
        """OS releases this lock on process death; never infer death from a PID.

        Every step/reconcile on this database must use the same persistent lock
        inode. The protected local database directory must not be moved or have
        its lock file removed while an operation is running. No lock-file delete.
        Unsupported platforms fail closed rather than pretend mutual exclusion.
        """
        fd = None
        try:
            import fcntl
            self._validate_database()
            fd = os.open(self._lock_path,os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW,0o600)
            held = os.fstat(fd)
            if not stat.S_ISREG(held.st_mode) or held.st_nlink != 1:
                raise ValueError()
            fcntl.flock(fd,fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._active_lock_fd = fd
            self._assert_operation_files()
        except Exception:
            # A nested failed acquisition must not erase an outer live handle.
            if self._active_lock_fd == fd:
                self._active_lock_fd = None
            if fd is not None:
                os.close(fd)
            raise PlanningError('hub operation active or exclusive lock unavailable; keep isolated') from None
        try:
            yield
        finally:
            self._active_lock_fd = None
            os.close(fd)

    def reconcile(self, *, claim_id, reference):
        if not self.enabled or self.reconciliation_verifier is None:
            raise PlanningError('explicit trusted reconciliation verifier required')
        with self._exclusive_operation():
            return self._reconcile_locked(claim_id=claim_id,reference=reference)

    def _reconcile_locked(self, *, claim_id, reference):
        """Retire a known uncertain lease using independent terminal evidence.

        Never sends, reclaims, renews, resets a question, or returns a handoff.
        Unknown run and legacy unbound rows remain quarantined. Only uncertain
        rows and crash-abandoned working/submitting rows qualify only while
        holding the exclusive operation lock; live workers cannot be interrupted.
        """
        if not self.enabled or self.reconciliation_verifier is None:
            raise PlanningError('explicit trusted reconciliation verifier required')
        _text(claim_id,200,'hub claim')
        self.w.gate._check_connections(require_shared=True)
        row = self.db.execute('SELECT * FROM planning_hub_runs WHERE claim=?',(claim_id,)).fetchone()
        if (row is None or row['state'] not in ('claiming','working','submitting','uncertain') or row['run'] is None or
                row['rule_name'] != self.rule or row['source_name'] != self.source_name or
                row['command_id'].startswith('unrouted:') or
                (row['state'] != 'uncertain' and row['operation_lock'] != 1)):
            raise PlanningError('known, bound interrupted lease required; keep isolated')
        snapshot = dict(row)
        try:
            self._assert_operation_files()
            proof = self.reconciliation_verifier.verify_terminal(reference)
            if type(proof) is not VerifiedHubTerminal:
                raise ValueError()
            if (proof.claim_id != claim_id or type(proof.run) is not int or proof.run != row['run'] or
                    proof.rule_name != self.rule or proof.source_name != self.source_name or
                    proof.command_id != row['command_id'] or proof.terminal not in ('done','cancelled') or
                    type(proof.rejected) is not tuple or proof.rejected):
                raise ValueError()
            _text(proof.operator,200,'reconciliation operator')
            _text(proof.evidence_id,1000,'reconciliation evidence reference')
            result_json = None
            if proof.terminal == 'done':
                if type(proof.result_body) is not dict or row['result_json'] is None:
                    raise ValueError()
                result_json = json.dumps(proof.result_body,ensure_ascii=False,sort_keys=True,allow_nan=False)
                if result_json != row['result_json'] or proof.result_body.get('outcome') != 'done':
                    raise ValueError()
            elif proof.result_body is not None:
                raise ValueError()
            self.w.gate._check_connections(require_shared=True)
            self._assert_operation_files()
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                current = self.db.execute('SELECT * FROM planning_hub_runs WHERE claim=?',(claim_id,)).fetchone()
                if current is None or dict(current) != snapshot:
                    raise ValueError()
                self.db.execute('''INSERT INTO planning_hub_reconciliations
                    (claim,run,terminal,operator,evidence_id,result_json) VALUES (?,?,?,?,?,?)''',
                    (claim_id,proof.run,proof.terminal,proof.operator,proof.evidence_id,result_json))
                self.db.execute('UPDATE planning_hub_runs SET state=? WHERE claim=?',
                                ('reconciled_' + proof.terminal,claim_id))
        except Exception:
            raise PlanningError('terminal evidence not established; keep lease isolated') from None
        return {'status':'reconciled_' + proof.terminal,'claim_id':claim_id,
                'run':proof.run,'execution_verified':False,'resent':False}

    def step(self, *, claim_id):
        if not self.enabled:
            raise PlanningError('hub worker bridge is disabled')
        # Before the lock file is even created; the same check runs again inside the lock, before the ledger row.
        self.w.intake.require_run_authorization()
        with self._exclusive_operation():
            return self._step_locked(claim_id=claim_id)

    def _step_locked(self, *, claim_id):
        """One bounded claim + question receipt OR answer/resume + receipt.

        Returned resume is a handoff only. Hub receipt outcome=done ends this
        orchestration run; it does not mean the requested software was developed.
        """
        if not self.enabled:
            raise PlanningError('hub worker bridge is disabled')
        _text(claim_id,200,'hub claim')
        # No hub lease, no ledger row and no network call unless a RUN authorization is in force.
        self.w.intake.require_run_authorization()
        self._assert_operation_files()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM planning_hub_runs WHERE claim=?',(claim_id,)).fetchone():
                raise PlanningError('claim already attempted; reconcile, no automatic replay')
            if self.db.execute("SELECT 1 FROM planning_hub_runs WHERE state IN ('claiming','working','submitting','uncertain')").fetchone():
                raise PlanningError('previous hub lease needs reconciliation before claiming more work')
            self.db.execute('''INSERT INTO planning_hub_runs
                (claim,command_id,decision_key,phase,state,run,result_json,rule_name,source_name,operation_lock)
                VALUES (?,?,?,?,?,NULL,NULL,?,?,1)''',
                (claim_id,'unrouted:'+claim_id,'','unrouted','claiming',self.rule,self.source_name))
        try:
            self._assert_operation_files()
            response = self.client.work(claim=claim_id,wait=0,running=[],capacity=True)
            self._assert_operation_files()
            if (type(response) is not dict or 'job' not in response or type(response.get('cancel')) is not list or
                    any(type(x) is not int or x < 1 for x in response['cancel'])):
                raise PlanningError('invalid hub work response')
            job = response.get('job')
            if job is None:
                self._assert_operation_files()
                with self.db:
                    self.db.execute("UPDATE planning_hub_runs SET state='idle' WHERE claim=?",(claim_id,))
                return {'status':'idle','execution_verified':False}
            if type(job) is not dict or type(job.get('run')) is not int or not 1 <= job['run'] <= 9007199254740991:
                raise PlanningError('invalid hub run')
            # Preserve a known run before subsequent token/route/schema checks.
            # Never persist its token. Unknown/unrouted context is not invented.
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET run=? WHERE claim=?",(job['run'],claim_id))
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
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET command_id=? WHERE claim=?",(command_id,claim_id))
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
                    self._assert_operation_files()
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
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET command_id=?,decision_key=?,phase=?,run=?,state='working' WHERE claim=?",
                                 (command_id,ledger_key,ledger_phase,job['run'],claim_id))
            resume = None
            resumes = []
            if phase == 'question':
                if context['answers']:
                    raise PlanningError('answer context cannot be consumed as a question run')
                self._assert_operation_files()
                packet = self.w.prepare_question(command_id,key)
                if packet['status'] != 'question_prepared':
                    raise PlanningError('no newly prepared question; do not fabricate a receipt')
                body = {'outcome':'done','summary':'等待本人澄清规划，不代表开发完成','ask':[packet['ask']]}
            else:
                references = []
                try:
                    for answer_key, answer in zip(keys,context['answers']):
                        references.append((answer_key,self.source._stage(answer)))
                    self._assert_operation_files()
                    resumes = self.w.resume_batch_from_hub(command_id,references)
                    resume = resumes[0] if len(resumes) == 1 else None
                finally:
                    for _, ref in references:
                        self.source._forget(ref)
                body = {'outcome':'done','summary':'已记录规划回答并领取本地恢复记录，尚未执行开发'}
            encoded = json.dumps(body,ensure_ascii=False,sort_keys=True,allow_nan=False)
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='submitting',result_json=? WHERE claim=?",(encoded,claim_id))
            self._assert_operation_files()
            ack = self.client.result(job['run'],job['token'],deepcopy(body))
            if (type(ack) is not dict or ack.get('rejected') != [] or
                    ('duplicate' in ack and type(ack['duplicate']) is not bool)):
                raise PlanningError('hub result not acknowledged cleanly')
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='acknowledged' WHERE claim=?",(claim_id,))
            return {'status':'acknowledged','run':job['run'],'command_id':command_id,'decision_key':key if phase == 'question' or len(keys) == 1 else None,
                    'decision_keys':keys if phase == 'answer' else [key],
                    'resume':resume,'resumes':resumes,'execution_verified':False}
        except Exception:
            self._assert_operation_files()
            with self.db:
                self.db.execute("UPDATE planning_hub_runs SET state='uncertain' WHERE claim=?",(claim_id,))
            # Never log/propagate transport errors containing tokens or raw text.
            raise PlanningError('hub step incomplete or outcome unknown; reconcile without automatic retry') from None
