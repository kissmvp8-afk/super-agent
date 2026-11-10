"""SDK-callback admission. No SDK import, network, or outbound messages."""
import json
import queue
from attachment_event import extract_attachment, InvalidAttachment
from receipt_audit import attachment_reason, utc


def unavailable_line(clock, stage):
    # Use only fixed values when even the durable audit cannot be written.
    return 'HERACLES_ASSET_RECEIPT_UNAVAILABLE ' + json.dumps({
        'observed_at': utc(clock()), 'stage': stage,
        'reason': 'audit_unavailable', 'outcome_unknown': True,
    }, sort_keys=True)


def reject_at_ingress(event, reason, *, receiver_factory, clock, sink, received_at=None):
    receiver = None
    try:
        receiver = receiver_factory()
        receiver.audit.record(event=event, reason=reason, stage='ingress', received_at=received_at)
    except Exception:
        sink(unavailable_line(clock, 'ingress'))
    finally:
        if receiver:
            receiver.close()


def admit_authenticated_event(event, *, owner, work, receiver_factory, clock, sink):
    """Call only from the official authenticated SDK dispatcher."""
    received_at = clock()
    try:
        extract_attachment(event, owner=owner)
    except Exception as exc:
        reason = attachment_reason(exc) if isinstance(exc, InvalidAttachment) else 'malformed_event'
        reject_at_ingress(event, reason, receiver_factory=receiver_factory,
                          clock=clock, sink=sink, received_at=received_at)
        return False
    try:
        work.put_nowait((event, received_at))
    except queue.Full:
        reject_at_ingress(event, 'queue_full', receiver_factory=receiver_factory,
                          clock=clock, sink=sink, received_at=received_at)
        return False
    return True
