"""Local composition of existing intake, questions, answers and resume ledgers.

No network listener, credentials, models or deployment. Both injected boundary
objects must authenticate their sources; this facade does not authenticate JSON.
It intentionally does not map distinct cross-app open_ids or bypass bindings.
"""
from typing import Protocol

from .command_inbox import CommandInbox, EventVerifier, Source
from .first_module import PlanningIntake, PlanningError, PlanningClaimPaused
from .knowledge import AccessContext, KnowledgeStore
from .planning_decisions import PlanningDecisionGate
from .planning_answers import PlanningAnswers


class AuthenticatedHubAnswers(Protocol):
    def read_answer(self, reference: object) -> dict:
        """Return one authenticated Job.context.answers item.

        Verify hub endpoint/session and job provenance independently. Never use
        a passthrough JSON implementation or trust by/verified=True as identity.
        Original hub must check channel answerers and delivered card/ref.
        """


class LocalPlanningWorkbench:
    """One configured owner; one shared SQLite file; one instance per thread.

    Configuration is trusted installation input, not event/model input. Hub and
    command actor must already use the same authenticated identity namespace.
    Different app-scoped IDs fail closed; use an independently verified existing
    binding rather than rewriting answer.by. This facade adds no identity system.
    """
    def __init__(self, path, *, owner: Source, command_verifier: EventVerifier,
                 hub_answers: AuthenticatedHubAnswers, requirements,
                 askable_keys, decision_options, control_dir=None, run_protocol=False, send_protocol=False, listen_protocol=False,
                 reuse_required=False):
        if type(owner) is not Source:
            raise PlanningError('one explicit owner source required')
        specs = tuple(requirements)
        self.context = AccessContext(owner.tenant_id,owner.actor_id,
                                     frozenset(spec.scope for spec in specs))
        self.hub_answers = hub_answers
        self.intake = PlanningIntake(path,allowed_sources=[owner],control_dir=control_dir,run_protocol=run_protocol,send_protocol=send_protocol,listen_protocol=listen_protocol,
                                     reuse_required=reuse_required)
        self.inbox = CommandInbox(path,verifier=command_verifier,allowed_sources=[owner])
        self.knowledge = KnowledgeStore(path)
        self.gate = PlanningDecisionGate(path,intake=self.intake,knowledge=self.knowledge,
                                        requirements=specs,askable_keys=askable_keys)
        self.answers = PlanningAnswers(self.gate,decision_options=decision_options)

    def close(self):
        self.gate.close()
        self.knowledge.close()
        self.inbox.close()
        self.intake.close()

    def receive_and_start(self, envelope: object, *, claim_id: str, reuse_binding=None):
        """Authenticate, durably accept, forward locally once and claim planning.

        Already accepted inbox records are read, not resent. Claimed/uncertain
        dispatch remains blocked for reconciliation; no reset or blind retry.
        Same local planning claim is idempotent, not permission to repeat work.
        """
        intent = self.inbox.receive(envelope)
        state = self.inbox.state(intent.command_id)
        if state == 'pending':
            self.inbox.dispatch(intent.command_id,self.intake,enabled=True)
        elif state != 'accepted':
            raise PlanningError('intake dispatch needs reconciliation; no resend')
        run = None
        if reuse_binding is not None and self.intake.get(intent.command_id).state == 'awaiting_planning':
            # Explicitly selected waiting task only. No global/default rollout.
            run = self.intake.check_reuse(intent.command_id,claim_id=claim_id,binding=reuse_binding)
        try:
            return self.intake.claim_for_planning(intent.command_id,claim_id=claim_id,
                reuse_binding=reuse_binding,preflight_run_id=run['id'] if run else None)
        except PlanningClaimPaused as exc:
            raise PlanningClaimPaused(str(exc) + '；命令已入库，但未领取规划任务，不代表没有任务',
                                      reason=exc.reason) from None

    def prepare_question(self, command_id: str, key: str):
        """Return local Result.ask data once, or a known decision/waiting status.

        This does NOT send a message. Caller hands ask to the existing hub worker
        using its real run/token. Delivery uncertainty must be reconciled there.
        No workbench-owned message transport or listener is introduced.
        Claiming the question needs a RUN authorization in force; HOLD stops it before any write.
        """
        self.intake.require_run_authorization()
        self.gate._check_connections(require_shared=True)
        with self.gate.db:
            self.gate.db.execute('BEGIN IMMEDIATE')
            result = self.gate._inspect_locked(command_id,key,self.context,shared=True)
            if result['status'] != 'needs_input':
                return result
            if result['question_state'] == 'claimed':
                return dict(result,status='awaiting_hub_answer')
            row = self.gate.db.execute('SELECT ask_json FROM planning_questions WHERE id=?',
                                       (result['question_id'],)).fetchone()
            import json
            from .planning_decisions import _validate_hub_ask
            ask = json.loads(row['ask_json'])
            _validate_hub_ask(ask)
            self.gate.db.execute("UPDATE planning_questions SET state='claimed' WHERE id=? AND state='pending'",
                                 (result['question_id'],))
            return {'status':'question_prepared','task_id':result['task_id'],
                    'question_id':result['question_id'],'ask':ask,'sent':False}

    def resume_from_hub(self, command_id: str, key: str, reference: object):
        """Authenticate via injected source, then consume and claim atomically.

        Returns a durable handoff, not executed work. Lost returned handoff must
        be reconciled, never automatically reclaimed/re-executed. Source failure
        occurs before the local transaction and cannot partly write decisions.
        """
        return self.resume_batch_from_hub(command_id, [(key, reference)])[0]

    def resume_batch_from_hub(self, command_id: str, references):
        """Consume every answer and claim every handoff in one transaction.

        Reject duplicate keys and authenticate all references before writing.
        Any invalid/stale/replayed member rolls back the entire batch. This is
        local atomicity only; a remote receipt is not part of this transaction.
        Needs a RUN authorization in force before the hub is read or anything is written.
        """
        self.intake.require_run_authorization()
        if not isinstance(references, (list, tuple)) or not references:
            raise PlanningError('nonempty answer batch required')
        answers = []
        keys = set()
        for item in references:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                raise PlanningError('answer batch requires key/reference pairs')
            key, reference = item
            if not isinstance(key, str) or key in keys:
                raise PlanningError('answer batch requires distinct decision keys')
            keys.add(key)
            answers.append((key, self.hub_answers.read_answer(reference)))
        self.gate._check_connections(require_shared=True)
        with self.gate.db:
            self.gate.db.execute('BEGIN IMMEDIATE')
            for key, answer in answers:
                self.answers._accept_answer_locked(command_id,key,answer,context=self.context)
            return [self.answers._claim_resume_locked(command_id,key,context=self.context)
                    for key, _ in answers]
