"""Durable simulation-only coordinator for the proposed Mac/SSH topology.

No shell, SSH, model client, credential access or OS isolation is implemented.
Availability is a trusted observation, not authentication. Only the existing
FakeExecutor adapter is accepted. Completion never updates real review approval.
"""
import hashlib
import json
import sqlite3
import os

from .executors import ExecutionAdapter,ExecutionRequest,Role,Outcome,ContractError


class OfflineExecutionQueue:
    def __init__(self,path,*,workflow):
        if str(path)==':memory:': raise ContractError('persistent execution queue required')
        self.workflow=workflow
        self.db=sqlite3.connect(path,timeout=10);self.db.row_factory=sqlite3.Row
        self.db.execute('''CREATE TABLE IF NOT EXISTS offline_execution_queue (
          request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
          role TEXT NOT NULL, profile_ref TEXT NOT NULL, route_ref TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('queued','claimed','completed','uncertain','cancelled')),
          outcome TEXT, report BLOB, UNIQUE(task_id,role,fingerprint))''')
        self.db.commit()
        from .preflight_bindings import initialize_guards
        initialize_guards(self.db)

    def close(self): self.db.close()

    @staticmethod
    def _fingerprint(task_id,request,adapter,route_ref):
        if type(request) is not ExecutionRequest or type(adapter) is not ExecutionAdapter:
            raise ContractError('explicit execution contract required')
        if request.role!=adapter.role: raise ContractError('adapter role mismatch')
        if type(route_ref) is not str or not route_ref.strip() or len(route_ref)>256:
            raise ContractError('explicit opaque route reference required')
        value={'task_id':task_id,'request_id':request.request_id,'role':request.role.value,
               'profile':adapter.profile_ref,'route':route_ref,'revision':request.revision,
               'instruction':hashlib.sha256(request.instruction).hexdigest(),
               'artifacts':[(a.name,hashlib.sha256(a.data).hexdigest()) for a in request.artifacts]}
        return hashlib.sha256(json.dumps(value,sort_keys=True).encode()).hexdigest()

    def _check_task(self,task_id,request,*,shared=False):
        workflow=self.workflow
        if shared:
            from .workflow import Workflow
            workflow=object.__new__(Workflow)
            workflow.db=self.db
        task=workflow.task(task_id)
        if request.role is Role.DEVELOPER:
            if task['state'] not in ('building','needs_fix'): raise ContractError('task is not accepting development')
        else:
            if task['state']!='awaiting_review' or task['revision']!=request.revision:
                raise ContractError('review must match the exact pending revision')
        if task['review_count']>=8: raise ContractError('eight review rounds exhausted')

    def enqueue(self,task_id,request,*,adapter,route_ref,enabled=False):
        if enabled is not True: raise ContractError('offline scheduling disabled')
        fingerprint=self._fingerprint(task_id,request,adapter,route_ref)
        self._check_task(task_id,request)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old=self.db.execute('SELECT * FROM offline_execution_queue WHERE request_id=?',(request.request_id,)).fetchone()
            if old:
                if old['fingerprint']!=fingerprint: raise ContractError('request identity is immutable')
                return old['state']
            self.db.execute('INSERT INTO offline_execution_queue VALUES (?,?,?,?,?,?,?,NULL,NULL)',
                (request.request_id,task_id,fingerprint,request.role.value,adapter.profile_ref,route_ref,'queued'))
            return 'queued'

    def inspect(self,request_id):
        row=self.db.execute('SELECT * FROM offline_execution_queue WHERE request_id=?',(request_id,)).fetchone()
        if row is None: raise ContractError('unknown queued request')
        return dict(row)

    def cancel_queued(self,request_id):
        with self.db:
            self.db.execute('BEGIN IMMEDIATE');row=self.inspect(request_id)
            if row['state'] not in ('queued','cancelled'):
                raise ContractError('attempt may have started; cancellation cannot undo it')
            self.db.execute("UPDATE offline_execution_queue SET state='cancelled' WHERE request_id=?",(request_id,))

    def _require_shared_store(self):
        connections=(self.db,self.workflow.db)
        if any(c.in_transaction for c in connections):
            raise ContractError('queue owns its transaction boundary')
        paths=[]
        for c in connections:
            path=next(row[2] for row in c.execute('PRAGMA database_list') if row[1]=='main')
            if not path: raise ContractError('persistent shared task/queue database required')
            paths.append(os.path.realpath(path))
        if len(set(paths))!=1:
            raise ContractError('claim requires shared task/queue database; separate-store preflight is not atomic')

    def check_reuse(self,request,*,adapter,route_ref,binding):
        """Enroll one queued development attempt, then check before any execution."""
        from .preflight_bindings import ReuseCheckBinding,enroll_locked,development_request
        if request.role is not Role.DEVELOPER or type(binding) is not ReuseCheckBinding:
            raise ContractError('reuse enrollment is for a configured development attempt')
        self._require_shared_store()
        if binding.gate.mode != 'simulation':
            raise ContractError('simulation queue requires explicitly simulated reuse checks')
        binding.gate.require_shared(self.db)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row=self.inspect(request.request_id)
            fingerprint=self._fingerprint(row['task_id'],request,adapter,route_ref)
            if row['state']!='queued' or row['fingerprint']!=fingerprint:
                raise ContractError('only the unchanged queued attempt may enroll reuse checks')
            self._check_task(row['task_id'],request,shared=True)
            action=development_request(row['task_id'],request,fingerprint)
            enroll_locked(self.db,'development',request.request_id,binding,action)
        return binding.check(action)

    def simulate(self,request,*,adapter,route_ref,mac_online=False,route_verified=False,enabled=False,reuse_binding=None,preflight_run_id=None):
        if enabled is not True: raise ContractError('simulation disabled')
        row=self.inspect(request.request_id)
        if row['fingerprint']!=self._fingerprint(row['task_id'],request,adapter,route_ref):
            raise ContractError('queued request/profile/route changed')
        if type(mac_online) is not bool or type(route_verified) is not bool:
            raise ContractError('explicit availability observations required')
        # Offline Mac/route or absent fake cannot consume a task or trigger fallback.
        if not mac_online or not route_verified or adapter.executor is None:
            return {'state':row['state'],'blocked':'mac_route_or_fake_unavailable','simulated':True}
        self._require_shared_store()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self._check_task(row['task_id'],request,shared=True)
            from .preflight_bindings import claim_locked,development_request
            if request.role is Role.DEVELOPER:
                guard=self.db.execute("SELECT 1 FROM action_entry_guards WHERE entry_kind='development' AND entry_id=?",(request.request_id,)).fetchone()
                action=development_request(row['task_id'],request,row['fingerprint']) if guard or reuse_binding is not None else None
                claim_locked(self.db,'development',request.request_id,reuse_binding,preflight_run_id,action)
            elif reuse_binding is not None or preflight_run_id is not None:
                raise ContractError('development preflight cannot be applied to a review')
            changed=self.db.execute("UPDATE offline_execution_queue SET state='claimed' WHERE request_id=? AND state='queued'",(request.request_id,)).rowcount
            if changed!=1: raise ContractError('attempt already consumed; no automatic resend')
        try:
            result=adapter.execute(request)
            state='completed' if result.outcome in (Outcome.PASS,Outcome.FAIL) else 'uncertain'
            with self.db:
                self.db.execute("UPDATE offline_execution_queue SET state=?,outcome=?,report=? WHERE request_id=? AND state='claimed'",
                                (state,result.outcome.value,result.raw_report,request.request_id))
        except Exception:
            with self.db:self.db.execute("UPDATE offline_execution_queue SET state='uncertain' WHERE request_id=? AND state='claimed'",(request.request_id,))
            raise ContractError('simulation outcome uncertain; do not resend') from None
        return {'state':state,'outcome':result.outcome.value,'simulated':True,'isolation_enforced':False}
