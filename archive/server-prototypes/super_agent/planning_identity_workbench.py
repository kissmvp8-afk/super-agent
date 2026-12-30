"""Choice-only composition for an existing authenticated identity evidence source.

No network, credentials, SDK listener or inference of cross-app identities. This
closes the worker/workbench transaction gap, not the production authentication
boundary. Installation must supply independently authenticated binding/verifier
and answer evidence; raw event JSON or channel-reported provenance cannot do so.
"""
from copy import deepcopy
import json

from . import control_lock
from .first_module import PlanningClaimPaused, PlanningError
from .planning_identity import PlanningIdentityBridge, VerifiedAnswerEvidence, _digest
from .planning_workbench import LocalPlanningWorkbench


class IdentityBoundPlanningWorkbench(LocalPlanningWorkbench):
    """Compatible with PlanningHubWorker; keeps original app-specific actors.

    proof_source.reference_for_answer receives a trusted hub answer copy and
    must resolve it against an independently authenticated event store. Its
    output is an opaque reference understood by identity_verifier, not a
    self-attested proof built from that hub answer. No default is provided.
    """
    def __init__(self, path, *, proof_source, identity_verifier,
                 decision_endpoint, authorities, decision_chat=None, **kwargs):
        super().__init__(path, **kwargs)
        try:
            self.proof_source = proof_source
            self.identity = PlanningIdentityBridge(self.answers, verifier=identity_verifier,
                decision_endpoint=decision_endpoint, authorities=authorities, decision_chat=decision_chat)
        except Exception:
            self.close()
            raise

    def resume_batch_from_hub(self, command_id, references):
        self.intake.require_run_authorization()   # before the hub or the proof source is read
        if not isinstance(references, (list, tuple)) or not references:
            raise PlanningError('nonempty answer batch required')
        prepared, keys = [], set()
        for item in references:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                raise PlanningError('answer batch requires key/reference pairs')
            key, reference = item
            if not isinstance(key, str) or key in keys:
                raise PlanningError('answer batch requires distinct decision keys')
            keys.add(key)
            answer = self.hub_answers.read_answer(reference)
            if type(answer) is not dict or type(answer.get('choice')) is not int or answer.get('text') is not None:
                raise PlanningError('Athena accepts option selections only')
            try:
                proof_ref = self.proof_source.reference_for_answer(deepcopy(answer))
                proof = deepcopy(self.identity._verified('verify_answer', proof_ref, VerifiedAnswerEvidence))
            except Exception:
                raise PlanningError('independent choice evidence unavailable') from None
            if _digest(proof.answer) != _digest(answer):
                raise PlanningError('hub answer differs from authenticated callback evidence')
            prepared.append((key, proof))
        self.gate._check_connections(require_shared=True)
        # The shared control lock is held until after the COMMIT: the linearization point with revocations (control_lock.py).
        with control_lock.shared(self.intake.control_dir, refusal=PlanningClaimPaused):
            with self.gate.db:
                self.gate.db.execute('BEGIN IMMEDIATE')
                for key, proof in prepared:
                    row = self.gate.db.execute('SELECT payload_json FROM planning_identity_bindings WHERE id=?',
                                              (proof.binding_id,)).fetchone()
                    if row is None:
                        raise PlanningError('choice has no verified identity binding')
                    grant = json.loads(row['payload_json'])
                    if grant['command_id'] != command_id or grant['decision_key'] != key:
                        raise PlanningError('choice binding belongs to another command or question')
                    self.identity._accept_verified_locked(proof, context=self.context)
                return [self.identity._claim_resume_locked(proof.binding_id, proof.binding_version,
                                                           context=self.context)
                        for _, proof in prepared]
