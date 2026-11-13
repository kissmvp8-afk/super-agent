"""Explicit local handoff pump: verified command inbox -> durable planning intake.

No network, model, execution worker or automatic retries of ambiguous outcomes.
Disabled by default. Database files must be protected from untrusted writers.
"""
from .command_inbox import CommandError, CommandInbox, Source
from .first_module import PlanningIntake


class _NoReceive:
    def verify(self, envelope):
        raise CommandError('delivery pump cannot authenticate new events')


def deliver_pending(inbox_path, intake_path, *, allowed_sources, enabled=False, limit=20,
                    command_ids=None):
    if enabled is not True:
        raise CommandError('first module delivery disabled')
    if type(limit) is not int or not 1 <= limit <= 100:
        raise CommandError('delivery limit must be 1 to 100')
    sources = frozenset(allowed_sources)
    if not sources or any(type(s) is not Source for s in sources):
        raise CommandError('explicit trusted source allowlist required')
    inbox = CommandInbox(inbox_path, verifier=_NoReceive(), allowed_sources=sources)
    try:
        intake = PlanningIntake(intake_path, allowed_sources=sources)
        try:
            if command_ids is not None:
                return inbox.dispatch_selected(command_ids, intake, enabled=True, limit=limit)
            # Snapshot is bounded per source. Source authorization is checked
            # again by both inbox.dispatch and intake.accept_intent.
            ids = []
            for s in sorted(sources, key=lambda s: (s.tenant_id,s.app_id,s.conversation_id,s.actor_id)):
                remaining = limit-len(ids)
                if remaining <= 0: break
                rows = inbox.db.execute('''SELECT command_id FROM command_intents
                    WHERE state='pending' AND tenant_id=? AND app_id=?
                    AND conversation_id=? AND actor_id=? ORDER BY rowid LIMIT ?''',
                    (s.tenant_id,s.app_id,s.conversation_id,s.actor_id,remaining)).fetchall()
                ids.extend(row['command_id'] for row in rows)
            results = []
            for command_id in ids:
                try:
                    inbox.dispatch(command_id,intake,enabled=True)
                    results.append((command_id,'accepted'))
                except CommandError:
                    # A racing worker may own it, or outcome may be uncertain.
                    # Never reset state or resend to recover automatically.
                    results.append((command_id,'not_retried'))
            return tuple(results)
        finally:
            intake.close()
    finally:
        inbox.close()



def recover_pending(inbox_path, intake_path, *, allowed_sources, enabled=False, command_ids, limit=20):
    """Finish claimed-but-unfinished hand-offs for exactly these command IDs (docs/delivery-outbox.md).

    Explicit and opt-in like delivery itself: nothing runs automatically. Uses the intake's idempotent
    accept_intent, so a command that already reached the intake is confirmed, not duplicated.
    """
    if enabled is not True:
        raise CommandError('first module delivery disabled')
    sources = frozenset(allowed_sources)
    if not sources or any(type(s) is not Source for s in sources):
        raise CommandError('explicit trusted source allowlist required')
    inbox = CommandInbox(inbox_path, verifier=_NoReceive(), allowed_sources=sources)
    try:
        intake = PlanningIntake(intake_path, allowed_sources=sources)
        try:
            return inbox.recover_selected(command_ids, intake, enabled=True, limit=limit)
        finally:
            intake.close()
    finally:
        inbox.close()
