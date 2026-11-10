"""Explicit trusted evidence boundary, not a hub reader or authentication system.

An installation must authenticate its fixed hub and the operator/evidence source.
Do not expose this interface to model tools, raw JSON callbacks or arbitrary users.
Worker /work is mutating and MUST NOT be used to obtain reconciliation evidence.
"""
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class VerifiedHubTerminal:
    """Attestation from an independently authenticated inspection of the hub.

    The verifier must establish the exact claim/run/rule/source/task binding and
    immutable terminal state, not infer success from a missing row, elapsed time,
    cancel_at, or a page of recent runs. For done it must also establish the full
    accepted result and empty rejection list. result_body is a parsed body, NOT
    the upstream last_result hash (which uses JavaScript serialization).
    evidence_id is a non-secret durable audit reference, never a credential.
    This Python type alone is not authentication.
    """
    claim_id: str
    run: int
    rule_name: str
    source_name: str
    command_id: str
    terminal: str
    result_body: dict | None
    rejected: tuple
    operator: str
    evidence_id: str


class HubReconciliationVerifier(Protocol):
    def verify_terminal(self, reference: object) -> VerifiedHubTerminal:
        """Verify provenance and return an attestation for this installation's hub.

        A manual implementation must independently authenticate the operator and
        verify the evidence; a pass-through dict/verified flag is not sufficient.
        No production implementation is supplied by this offline prototype.
        """
