"""Pick the one open hub card for a queued review, from complete evidence.

The pinned upstream /v1/state view (cardView) does not carry a card's "about"
field and never reports a message ref, so the state alone cannot tie a card to
its planning question. This reuses the repository's ExactTaskCardReader and
ProtectedHubCardReads, which cross-check that state against the hub's own
projection (run, task lane, source, rule, version, question and every delivery
record) and take "about" only from that verified projection. It never claims
from the global card queue and never sends.

hub_db must be the verified local hub database of the same hub that answers
read_state, readable only by the service user. It is supplied by the installer.
"""
from super_agent.first_module import PlanningError
from super_agent.hub_card_evidence import ProtectedHubCardReads


def exact_card_selector(assembly, *, command_id, question_key, rule_name, hub_db, read_state, runtime=None):
    """Return a no-argument callable for ScopedActiveTask(next_card=...).

    The hub database is opened only when a card is actually selected, so a
    process that only listens for an answer does not need it.
    """
    def select():
        try:
            reads = ProtectedHubCardReads(hub_db, read_authenticated_state=read_state, enabled=True,
                open_snapshot=(lambda: runtime.readonly_database(hub_db)) if runtime and runtime.rehearsal else None)
        except PlanningError:
            raise
        except Exception:
            # Missing, replaced or unreadable database: no card, never a guess.
            raise PlanningError('protected hub database unavailable; no send') from None
        return reads.exact_reader().select(assembly, command_id=command_id,
                                           question_key=question_key, rule_name=rule_name)
    return select
