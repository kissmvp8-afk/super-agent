"""Opt-in bridge between durable lineage and the upstream source protocol.

This is not authentication, a scheduler, or an executor. The trusted scheduler
must supply the actual causal parent, authorize new roots independently, and
verify execution evidence before reconciliation. No fallback roots, retries,
model calls, credentials, or automatic reconciliation are provided here.
"""
from .autoloop_http import HubEventReceipt, _event_body
from .lineage import LineageLedger, _payload


class DispatchError(RuntimeError):
    """Refused dispatch or unknown outcome; never automatically retry."""


class DurableEventDispatcher:
    """Keep the same ledger across restarts. Inject a trusted transport explicitly.

    prepare() returns the exact event to retain for submit(). A pending event is
    safe to submit after restart; claimed/uncertain events require independently
    verified reconciliation and can never be sent again by this bridge. Even an
    HTTP rejection is conservatively quarantined. Ingestion is not execution.
    """
    DESTINATION = 'agent-autoloop:/v1/events'

    def __init__(self, ledger: LineageLedger, transport, *, enabled=False):
        if type(enabled) is not bool:
            raise DispatchError('enabled must be boolean')
        self.ledger = ledger
        self.transport = transport
        self.enabled = enabled

    def prepare(self, *, parent_event_id, event):
        # hops belong to persisted lineage, never user/model event content.
        if not isinstance(event, dict) or 'hops' in event:
            raise DispatchError('event must be an object without caller-supplied hops')
        parent = self.ledger.get(parent_event_id)
        wire = dict(event, hops=parent.depth + 1)
        _event_body(wire)
        self.ledger.create_child(event_id=wire['id'], parent_event_id=parent_event_id,
                                 destination=self.DESTINATION, payload=wire)
        return wire

    def submit(self, event):
        if not self.enabled:
            raise DispatchError('durable dispatch is disabled')
        # Copy before validation: the transport receives this exact validated
        # snapshot, not a mutable caller mapping. Wire fields are primitives.
        if not isinstance(event, dict):
            raise DispatchError('event must be an object')
        wire = dict(event)
        _event_body(wire)
        stored = self.ledger.get(wire['id'])
        if (stored.destination != self.DESTINATION or stored.depth != wire['hops']
                or stored.payload_sha256 != _payload(wire)[1]):
            raise DispatchError('event differs from persisted identity, payload or hops')
        nonce = self.ledger.claim_delivery(wire['id'])
        try:
            receipt = self.transport.submit_event(wire)
            if (not isinstance(receipt, HubEventReceipt)
                    or type(receipt.event) is not int or not 1 <= receipt.event <= 9007199254740991
                    or type(receipt.duplicate) is not bool
                    or not isinstance(receipt.routed, tuple)
                    or any(not isinstance(x, str) or not x or len(x) > 200 for x in receipt.routed)):
                raise DispatchError('invalid ingestion receipt')
        except Exception:
            # Never persist exception strings: transports may include secrets.
            self.ledger.record_outcome(wire['id'], nonce=nonce, status='uncertain')
            raise DispatchError('delivery outcome unknown; reconcile independently, no resend') from None
        # Failure while recording leaves a claimed event, also blocking retries.
        self.ledger.record_outcome(wire['id'], nonce=nonce,
                                   status='duplicate' if receipt.duplicate else 'accepted',
                                   evidence=f'upstream-ingestion:{receipt.event}; not execution evidence')
        return receipt
