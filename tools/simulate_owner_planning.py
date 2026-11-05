"""OFFLINE SYNTHETIC FIXTURE ONLY. Not a production authentication adapter.

Exercises the original hub's documented owner whitelist/message-ref contract
with first_module/planning_answers. No CLI fork, credentials, network or models.
Objects used as session capabilities simulate authentication, never real identity.
Do not expose these helpers to HTTP, callbacks, model tools or production code.
"""
from copy import deepcopy
from dataclasses import dataclass

from super_agent.command_inbox import Source
from super_agent.first_module import PlanningError
from super_agent.planning_decisions import _JS_TRIM, _validate_hub_ask


@dataclass(frozen=True)
class SyntheticOwnerConfig:
    command_source: Source
    hub_owner_open_id: str


class SyntheticHub:
    """One owner, one hub app, one channel and worker, entirely in memory.

    Unlike raw by/ref strings, possession of fixture-issued session objects is
    required even in this test model. Real sessions must come from verified hub
    authentication, not these objects. This fake is not upstream security proof.
    """
    def __init__(self, config):
        self.config = config
        self.channel_session = object()
        self.worker_session = object()
        self.cards = {}

    def add_ask(self, session, ask):
        if session is not self.worker_session:
            raise PlanningError('unauthenticated synthetic worker')
        _validate_hub_ask(ask)
        card = len(self.cards) + 1
        self.cards[card] = dict(ask=deepcopy(ask),version=1,delivery_version=0,ref=None,answer=None)
        return card

    def delivered(self, session, card, version, ref):
        if session is not self.channel_session:
            raise PlanningError('unauthenticated synthetic channel')
        row = self.cards[card]
        if type(version) is not int or version < 1:
            raise PlanningError('invalid delivery version')
        if ref is not None and (not isinstance(ref,str) or len(ref)>500):
            raise PlanningError('invalid delivery ref')
        row['delivery_version'] = max(row['delivery_version'], version)
        if row['ref'] is None:
            row['ref'] = ref  # Original hub keeps the first non-null ref.

    def answer(self, session, card, *, by, ref, choice=None, text=None):
        if session is not self.channel_session:
            raise PlanningError('unauthenticated synthetic channel')
        row = self.cards[card]
        if by != self.config.hub_owner_open_id or not row['ref'] or ref != row['ref']:
            raise PlanningError('owner or delivered card ref mismatch')
        # The real hub authenticates first, then ignores later answer contents.
        if row['answer'] is not None:
            return {'changed':False}
        if choice is not None and (type(choice) is not int or not 0 <= choice < len(row['ask']['options'])):
            raise PlanningError('invalid option')
        if text is not None and not isinstance(text,str):
            raise PlanningError('invalid text')
        text = (text.strip(_JS_TRIM) or None) if text is not None else None
        if text is not None and len(text)>4000:
            raise PlanningError('invalid text')
        if choice is None and not text:
            raise PlanningError('empty answer')
        ask = row['ask']
        row['version'] += 1
        row['answer'] = dict(card=card,title=ask['title'],options=deepcopy(ask['options']),
                            about=ask['about'],choice=choice,text=text,by=by,at='2026-11-05T14:00:00Z')
        return {'changed':True}

    def context_answer(self, session, card):
        if session is not self.worker_session:
            raise PlanningError('unauthenticated synthetic worker')
        if self.cards[card]['answer'] is None:
            raise PlanningError('card has no confirmed hub answer')
        return deepcopy(self.cards[card]['answer'])


def consume_synthetic_answer(answers, hub, worker_session, card, command_id, key, *, context):
    """Test-only fixed owner mapping. No mapping taken from the answer/model.

    This fixture deliberately exercises existing transaction joins; it does not
    disable identity-binding/revocation guards. Bound questions still require
    their existing trusted bridge, so this shortcut fails closed for those.
    """
    answer = hub.context_answer(worker_session,card)
    gate = answers.gate
    gate._check_connections(require_shared=True)
    with gate.db:
        gate.db.execute('BEGIN IMMEDIATE')
        request = gate.intake.get(command_id)
        if request.intent.source != hub.config.command_source:
            raise PlanningError('command source differs from fixed installation owner')
        # Source and hub actor can be distinct app-scoped open_ids; never infer
        # equivalence from display name, textual equality, or event payload.
        return answers._accept_answer_locked(command_id,key,answer,context=context,
                    expected_actor=hub.config.hub_owner_open_id)
