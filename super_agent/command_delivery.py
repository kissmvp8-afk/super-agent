"""Explicit local handoff pump: verified command inbox -> durable planning intake.

No network, model, execution worker or automatic retries of ambiguous outcomes.
Disabled by default. Database files must be protected from untrusted writers.

HOLD gate (docs/hermes-delivery-hold.md). Both entry points, deliver_pending and recover_pending, refuse BEFORE they open either
database unless all of these hold:
  * an explicit control directory is given, and the shared control lock (super_agent/control_lock.py) is taken on it within
    LOCK_TIMEOUT seconds;
  * the control document there is a valid RUN authorization inside its window (read through the locked directory descriptor);
  * the caller turned the code gate on (run_protocol=True, a Python argument: no option, environment variable or file sets it);
  * the commands are named explicitly, every one of them is named by the authorization, and every allowed source is one of its
    sources.
HOLD, a missing, unreadable, malformed, oversized or unknown document, a replaced or symlinked directory, an expired window and the
gate off all raise DeliveryHeld: nothing is claimed, handed off or recovered, the inbox is not even opened, and every pending command
stays pending. `enabled=True` is necessary and never sufficient.

The check is made once per call, under the shared lock, and the lock is held until the call returns. An operator's write of the
control document takes the exclusive lock (docs/planning-run-protocol.md section 4), so a HOLD written at any moment is ordered
entirely before a call (the call refuses) or entirely after it (the call finished under the RUN it checked); no claim of a call
happens after a HOLD that the call did not see.
"""
import time

from . import control_lock
from .command_inbox import CommandError, CommandInbox, Source
from .first_module import PlanningIntake
from .planning_hold import PlanningHoldDenied, require_planning_consumption, require_run_authorization

LOCK_TIMEOUT = 10


class DeliveryHeld(CommandError):
    """The control state does not permit this hand-off; nothing was claimed or changed. `reason` is a fixed code."""

    def __init__(self, message, *, reason):
        super().__init__(message)
        self.reason = reason


class _NoReceive:
    def verify(self, envelope):
        raise CommandError('delivery pump cannot authenticate new events')


def _require_handoff(control_dir, *, run_protocol=False, command_ids, sources, now):
    """DeliveryHeld unless the RUN authorization in control_dir names every command and every source. Call under the lock."""
    try:
        if command_ids is None:
            require_run_authorization(control_dir, run_protocol=run_protocol, now=now)   # HOLD and every anomaly refuse first
            raise PlanningHoldDenied('规划投递已暂停：RUN 下必须逐条指定命令', reason='explicit_selection_required')
        if not isinstance(command_ids, (list, tuple)) or not command_ids:
            require_run_authorization(control_dir, run_protocol=run_protocol, now=now)
            raise PlanningHoldDenied('规划投递已暂停：命令列表为空或不合法', reason='explicit_selection_required')
        authorization = None
        for command_id in command_ids:
            authorization = require_planning_consumption(control_dir, command_id=command_id, run_protocol=run_protocol, now=now)
        keys = {(s.tenant_id, s.app_id, s.conversation_id, s.actor_id) for s in sources or ()}
        if not keys <= authorization.sources:
            raise PlanningHoldDenied('规划投递已暂停：来源不在授权范围内', reason='not_authorized')
    except PlanningHoldDenied as exc:
        raise DeliveryHeld(str(exc), reason=exc.reason) from None


def check_handoff(control_dir, *, run_protocol=False, command_ids=None, clock=time.time):
    """The same gate without the databases (sources are checked by the call itself): an entry point refuses with it before it
    reads anything else. DeliveryHeld or None. Changes nothing."""
    with control_lock.shared(control_dir, timeout=LOCK_TIMEOUT, refusal=DeliveryHeld):
        _require_handoff(control_dir, run_protocol=run_protocol, command_ids=command_ids, sources=None, now=clock())


def _sources(allowed_sources):
    sources = frozenset(allowed_sources)
    if not sources or any(type(s) is not Source for s in sources):
        raise CommandError('explicit trusted source allowlist required')
    return sources


def deliver_pending(inbox_path, intake_path, *, allowed_sources, enabled=False, limit=20,
                    command_ids=None, control_dir=None, run_protocol=False, clock=time.time):
    if enabled is not True:
        raise CommandError('first module delivery disabled')
    if type(limit) is not int or not 1 <= limit <= 100:
        raise CommandError('delivery limit must be 1 to 100')
    sources = _sources(allowed_sources)
    with control_lock.shared(control_dir, timeout=LOCK_TIMEOUT, refusal=DeliveryHeld):
        _require_handoff(control_dir, run_protocol=run_protocol, command_ids=command_ids, sources=sources, now=clock())
        return _deliver(inbox_path, intake_path, sources, limit, command_ids)


def _deliver(inbox_path, intake_path, sources, limit, command_ids):
    inbox = CommandInbox(inbox_path, verifier=_NoReceive(), allowed_sources=sources)
    try:
        intake = PlanningIntake(intake_path, allowed_sources=sources)
        try:
            # The gate admitted only an explicit selection; the whole set is validated and claimed in one transaction.
            return inbox.dispatch_selected(command_ids, intake, enabled=True, limit=limit)
        finally:
            intake.close()
    finally:
        inbox.close()


def recover_pending(inbox_path, intake_path, *, allowed_sources, enabled=False, command_ids, limit=20, control_dir=None,
                    run_protocol=False, clock=time.time):
    """Finish claimed-but-unfinished hand-offs for exactly these command IDs (docs/delivery-outbox.md).

    Explicit and opt-in like delivery itself: nothing runs automatically. Uses the intake's idempotent
    accept_intent, so a command that already reached the intake is confirmed, not duplicated. Gated by the
    control state exactly like deliver_pending (module docstring).
    """
    if enabled is not True:
        raise CommandError('first module delivery disabled')
    sources = _sources(allowed_sources)
    with control_lock.shared(control_dir, timeout=LOCK_TIMEOUT, refusal=DeliveryHeld):
        _require_handoff(control_dir, run_protocol=run_protocol, command_ids=command_ids, sources=sources, now=clock())
        return _recover(inbox_path, intake_path, sources, limit, command_ids)


def _recover(inbox_path, intake_path, sources, limit, command_ids):
    inbox = CommandInbox(inbox_path, verifier=_NoReceive(), allowed_sources=sources)
    try:
        intake = PlanningIntake(intake_path, allowed_sources=sources)
        try:
            return inbox.recover_selected(command_ids, intake, enabled=True, limit=limit)
        finally:
            intake.close()
    finally:
        inbox.close()
