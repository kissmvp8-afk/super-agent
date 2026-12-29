"""Single explicitly selected task entry, with independent explicit send gate.

Policy comes from a protected installation file reviewed for one real command,
never an incoming message, model output or guessed requirement. This controller
has no queue scan or automatic resume/retry. An uncertain phase stays quarantined.
It uses a dedicated planning database so the hub cannot route unrelated work.
"""
from dataclasses import asdict
from copy import deepcopy
import re
from .first_module import PlanningError
from .planning_identity import _digest
from .planning_card_digest import card_digest, stored_ask

class ScopedActiveTask:
    def __init__(self,assembly,handoff,*,policy,emit_event,next_card,enabled=False,allow_send=False,reuse_binding=None):
        if type(enabled) is not bool or type(allow_send) is not bool or not callable(emit_event) or not callable(next_card):
            raise PlanningError('explicit active task configuration required')
        if type(policy) is not dict or set(policy)!={'activation_id','command_id','intent_digest','question_key','question','options','scope','max_hops'}:
            raise PlanningError('exact task and question policy required')
        for name in ('activation_id','command_id'):
            if type(policy[name]) is not str or not policy[name].strip() or len(policy[name])>256:raise PlanningError('invalid task identity')
        if (type(policy['intent_digest']) is not str or not re.fullmatch('[0-9a-f]{64}',policy['intent_digest'])
            or type(policy['max_hops']) is not int or policy['max_hops']!=8):raise PlanningError('pinned intent and eight-hop limit required')
        spec=assembly.workbench.gate.requirements.get(policy['question_key'])
        if (spec is None or policy['question']!=spec.question or policy['options']!=list(spec.options)
            or policy['scope']!=asdict(spec.scope)
            or assembly.workbench.gate.askable!={spec.key}):raise PlanningError('assembly differs from single-question policy')
        if handoff.target is not assembly.workbench.intake:raise PlanningError('handoff must use this dedicated workbench')
        from .preflight_bindings import ReuseCheckBinding
        if reuse_binding is not None:
            if type(reuse_binding) is not ReuseCheckBinding or asdict(reuse_binding.scope)!=policy['scope']:
                raise PlanningError('reuse binding must match the selected project')
            reuse_binding.gate.require_shared(assembly.workbench.intake.db)
        self.reuse_binding=reuse_binding
        self.a,self.h,self.policy=assembly,handoff,deepcopy(policy)
        self.emit,self.next_card=emit_event,next_card
        self.enabled,self.allow_send=enabled,allow_send;self.db=assembly.workbench.gate.db
        self.digest=_digest(policy)
        self.db.execute('''CREATE TABLE IF NOT EXISTS athena_active_task(
          id INTEGER PRIMARY KEY CHECK(id=1), policy_digest TEXT NOT NULL,
          phase TEXT NOT NULL, task_id TEXT)''');self.db.commit()
    def _only_selected(self):
        if _digest(self.policy)!=self.digest:raise PlanningError('active policy changed after validation')
        rows=self.db.execute('SELECT command_id FROM planning_intake').fetchall()
        if any(r['command_id']!=self.policy['command_id'] for r in rows):raise PlanningError('dedicated task database contains another command')
    def _phase(self,expected,new):
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row=self.db.execute('SELECT * FROM athena_active_task WHERE id=1').fetchone()
            if not row or row['policy_digest']!=self.digest or row['phase']!=expected:raise PlanningError('active phase requires reconciliation; no retry')
            self.db.execute('UPDATE athena_active_task SET phase=? WHERE id=1',(new,))
    def prepare(self):
        if not self.enabled:raise PlanningError('active task disabled')
        # Before any side effect: a refused claim must not leave a 'preparing' activation or a reuse enrollment behind.
        self.a.workbench.intake.require_claim_allowed(self.policy['command_id'])
        self._only_selected()
        row=self.db.execute('SELECT * FROM athena_active_task WHERE id=1').fetchone()
        if row:raise PlanningError('activation already started; reconcile instead of replay')
        receipt=None;run=None
        if self.reuse_binding is not None:
            # Reuse checks occur before activation, event emission or card send.
            # A search failure leaves only a waiting task with a durable guard;
            # no activation is consumed, so a fresh check can be requested safely.
            receipt=self.h.transfer_one(self.policy['command_id'],expected_digest=self.policy['intent_digest'])
            run=self.a.workbench.intake.check_reuse(self.policy['command_id'],claim_id=self.policy['activation_id'],binding=self.reuse_binding)
            if not run['checks_complete']:
                raise PlanningError('reuse checks incomplete; selected task remains awaiting planning')
        # Pin local activation before intake; partial local outcomes remain visible.
        with self.db:self.db.execute('INSERT INTO athena_active_task VALUES (1,?,\'preparing\',NULL)',(self.digest,))
        if receipt is None:
            receipt=self.h.transfer_one(self.policy['command_id'],expected_digest=self.policy['intent_digest'])
        request=self.a.workbench.intake.claim_for_planning(self.policy['command_id'],claim_id=self.policy['activation_id'],
            reuse_binding=self.reuse_binding,preflight_run_id=run['id'] if run else None)
        with self.db:self.db.execute("UPDATE athena_active_task SET phase='prepared',task_id=? WHERE id=1",(request.task_id,))
        return {'status':'prepared','task_id':request.task_id,'hops':receipt['hops'],'max_hops':8,'sent':False}
    def publish_question(self):
        if not self.enabled:raise PlanningError('active task disabled')
        # The hub event and the worker lease below consume work: refuse before any phase change or event.
        self.a.workbench.intake.require_run_authorization()
        self._only_selected();self._phase('prepared','event_attempted')
        row=self.db.execute('SELECT task_id FROM athena_active_task WHERE id=1').fetchone()
        event={'id':'athena:'+self.policy['activation_id'],'type':'planning.start','subject':row['task_id'],'summary':'Explicitly selected planning task','hops':1}
        if self.emit(event) is not True:raise PlanningError('event outcome uncertain; no retry')
        self._phase('event_attempted','event_confirmed')
        result=self.a.worker.step(claim_id=self.policy['activation_id']+':question')
        if result.get('status')!='acknowledged' or result.get('command_id')!=self.policy['command_id']:raise PlanningError('selected question not acknowledged')
        self._phase('event_confirmed','question_acknowledged')
        return {'status':'question_recorded_in_hub','sent':False}
    def send_one(self):
        if not self.enabled or not self.allow_send:raise PlanningError('specific one-card send not enabled')
        # A card is only sent while a RUN authorization is in force: HOLD or a revocation stops it before any phase change.
        # RUN v2 (docs/planning-run-protocol-v2.md), always: a document must name this command, question key, the digest of the stored
        # question and the recipient before the card is even claimed from the hub. A v1 document never does, and with the send gate
        # off (every deployed entry) this refuses. The sender checks again before the network call when the gate is on.
        intake=self.a.workbench.intake
        ask=stored_ask(self.db,self.policy['command_id'],self.policy['question_key'])
        if ask is None:raise PlanningError('no stored question to send')
        intake.require_send_grant(self.policy['command_id'],self.policy['question_key'],
            card_sha256=card_digest(self.policy['command_id'],self.policy['question_key'],ask),recipient=self.a.sender.recipient)
        self._only_selected();self._phase('question_acknowledged','card_claim_attempted')
        card=self.next_card()
        if type(card) is not dict:raise PlanningError('card claim outcome requires reconciliation')
        self._phase('card_claim_attempted','send_attempted')
        result=self.a.sender.send_one(self.policy['command_id'],self.policy['question_key'],card)
        self._phase('send_attempted','sent')
        return result
    def resume_once(self):
        if not self.enabled:raise PlanningError('active task disabled')
        # RUN v3 (docs/planning-run-protocol-v3.md): the answer is consumed only for a card a v3 document names for the decision operator;
        # always required, so with the gate off (every deployed entry) nothing is consumed. The answer step below also takes a hub lease.
        ask=stored_ask(self.db,self.policy['command_id'],self.policy['question_key'])
        if ask is None:raise PlanningError('no stored question to resume')
        self.a.workbench.intake.require_answer_grant(self.policy['command_id'],self.policy['question_key'],
            card_sha256=card_digest(self.policy['command_id'],self.policy['question_key'],ask),operator=self.a.sender.recipient)
        self._only_selected()
        row=self.db.execute('SELECT * FROM athena_active_task WHERE id=1').fetchone()
        if not row or row['policy_digest']!=self.digest or row['phase']!='sent':raise PlanningError('task not awaiting its sent card')
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lark_choice_forwarding'").fetchone():
            return {'status':'waiting_for_choice','execution_verified':False}
        sent=self.db.execute('SELECT card FROM planning_card_send_attempts WHERE command_id=? AND decision_key=?',(self.policy['command_id'],self.policy['question_key'])).fetchone()
        import json
        accepted=self.db.execute("SELECT e.payload FROM lark_choice_evidence e JOIN lark_choice_forwarding f ON e.hub=f.hub AND e.app=f.app AND e.tenant=f.tenant AND e.event=f.event WHERE f.state='accepted'").fetchall()
        if not sent or not any(json.loads(r['payload'])['card']==sent['card'] for r in accepted):
            return {'status':'waiting_for_choice','execution_verified':False}
        self._phase('sent','answer_attempted')
        result=self.a.worker.step(claim_id=self.policy['activation_id']+':answer')
        if result.get('status')!='acknowledged' or result.get('command_id')!=self.policy['command_id'] or result.get('resume',{}).get('status')!='decision_recorded':
            raise PlanningError('answer outcome requires reconciliation')
        self._phase('answer_attempted','completed')
        return result
    def recover_confirmed_local_phase(self):
        """Repair only an outer-phase crash gap backed by completed local facts.

        Makes no network request, consumes no task/answer and returns no replay
        execution handoff. Unknown event/send/result outcomes remain blocked.
        """
        if not self.enabled:raise PlanningError('active task disabled')
        # A phase repair changes an activation: like every other step it needs a RUN authorization in force (fail-closed).
        self.a.workbench.intake.require_run_authorization()
        self._only_selected()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row=self.db.execute('SELECT * FROM athena_active_task WHERE id=1').fetchone()
            if not row or row['policy_digest']!=self.digest:raise PlanningError('matching activation required')
            phase=row['phase'];new=None
            if phase=='event_confirmed':
                worker=self.db.execute("SELECT * FROM planning_hub_runs WHERE claim=? AND command_id=? AND state='acknowledged' AND phase='question'",(self.policy['activation_id']+':question',self.policy['command_id'])).fetchone()
                if worker and worker['decision_key']==self.policy['question_key']:new='question_acknowledged'
            elif phase=='send_attempted':
                sent=self.db.execute("SELECT * FROM planning_card_send_attempts WHERE command_id=? AND decision_key=? AND state='delivered'",(self.policy['command_id'],self.policy['question_key'])).fetchone()
                if sent:
                    import json
                    bindings=[json.loads(r['payload_json']) for r in self.db.execute("SELECT payload_json FROM planning_identity_bindings WHERE state='active'")]
                    matches=[g for g in bindings if g['command_id']==self.policy['command_id'] and g['decision_key']==self.policy['question_key'] and g['card']==sent['card'] and g['message_ref']==sent['message_ref']]
                    if len(matches)==1:new='sent'
            elif phase=='answer_attempted':
                import json
                worker=self.db.execute("SELECT * FROM planning_hub_runs WHERE claim=? AND command_id=? AND state='acknowledged' AND phase='answer_v2'",(self.policy['activation_id']+':answer',self.policy['command_id'])).fetchone()
                if worker and json.loads(worker['decision_key'])==[self.policy['question_key']]:
                    count=self.db.execute("SELECT COUNT(*) FROM planning_answers a JOIN planning_questions q ON a.question_id=q.id WHERE q.task_id=? AND q.decision_key=? AND a.resume_state='claimed'",(row['task_id'],self.policy['question_key'])).fetchone()[0]
                    if count==1:new='completed'
            elif phase in ('prepared','question_acknowledged','sent','completed'):
                return {'status':'already_consistent','phase':phase,'execution_verified':False}
            if new is None:raise PlanningError('outcome not locally confirmed; independent reconciliation required')
            self.db.execute('''CREATE TABLE IF NOT EXISTS athena_phase_recovery_audit(
              sequence INTEGER PRIMARY KEY,policy_digest TEXT NOT NULL,old_phase TEXT NOT NULL,new_phase TEXT NOT NULL)''')
            self.db.execute('INSERT INTO athena_phase_recovery_audit(policy_digest,old_phase,new_phase) VALUES (?,?,?)',(self.digest,phase,new))
            self.db.execute('UPDATE athena_active_task SET phase=? WHERE id=1',(new,))
        return {'status':'recovered_confirmed_phase','phase':new,'execution_verified':False}
