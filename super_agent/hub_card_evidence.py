"""Installation-owned complete card reads from one protected local hub.

The caller supplies an already authenticated state reader and the verified hub
database path. No credentials, permissions, HTTP endpoint or listener is created.
The installer still owns same-hub identity and exclusive sender verification.
All projection reads are read-only snapshots; malformed, truncated or changing
evidence fails closed. No channel /next call or delivery mutation occurs.
"""
from copy import deepcopy
from contextlib import closing
import json
from pathlib import Path

from .autoloop_http import _unique_object
from .first_module import PlanningError
from .hermes_planning_handoff import _private, _read
from .planning_exact_card import ExactTaskCardReader


def _invalid_constant(_):
    raise ValueError()


class ProtectedHubCardReads:
    LIMIT = 10000

    def __init__(self, hub_db, *, read_authenticated_state, enabled=False, open_snapshot=None):
        if type(enabled) is not bool or not callable(read_authenticated_state):
            raise PlanningError('explicit protected hub read dependencies required')
        self.path = Path(hub_db).absolute()
        self.read_authenticated_state = read_authenticated_state
        self.enabled = enabled
        self._identity = _private(self.path)
        self._sequence = None
        self.open_snapshot = open_snapshot or (lambda: closing(_read(self.path)))

    def exact_reader(self):
        return ExactTaskCardReader(read_state=self.read_state,
                                   read_card_proof=self.read_card_proof,
                                   enabled=self.enabled)

    def _snapshot(self):
        if self.enabled is not True or _private(self.path) != self._identity:
            raise PlanningError('protected hub identity changed or reads disabled')
        with self.open_snapshot() as db:
            meta = db.execute('SELECT seq FROM projection_meta WHERE id=1').fetchone()
            latest = db.execute('SELECT COALESCE(MAX(seq),0) FROM facts').fetchone()[0]
            if meta is None or type(meta['seq']) is not int or meta['seq'] != latest:
                raise ValueError()
            tables = {}
            for name in ('cards', 'deliveries'):
                rows = db.execute('SELECT key,data FROM projections WHERE collection=? LIMIT ?',
                                  (name, self.LIMIT + 1)).fetchall()
                if len(rows) > self.LIMIT:
                    raise ValueError()
                values = []
                for row in rows:
                    value = json.loads(row['data'], object_pairs_hook=_unique_object,
                                       parse_constant=_invalid_constant)
                    if type(value) is not dict:
                        raise ValueError()
                    if name == 'cards':
                        if (type(value.get('id')) is not int or value['id'] < 1 or row['key'] != str(value['id'])
                            or value.get('kind') not in ('ask', 'notice')
                            or value.get('state') not in ('open', 'decided', 'done', 'closed')
                            or type(value.get('version')) is not int or value['version'] < 1):
                            raise ValueError()
                    else:
                        if (type(value.get('card_id')) is not int or value['card_id'] < 1
                            or type(value.get('channel')) is not str or not value['channel']
                            or row['key'] != str(value['card_id']) + ':' + value['channel']):
                            raise ValueError()
                    values.append(value)
                tables[name] = values
            if _private(self.path) != self._identity:
                raise ValueError()
            return meta['seq'], tables

    def read_state(self):
        self._sequence = None
        try:
            sequence, tables = self._snapshot()
            state = self.read_authenticated_state()
            if type(state) is not dict or type(state.get('cards')) is not list:
                raise ValueError()
            ids = set()
            canonical = {}
            for card in state['cards']:
                if (type(card) is not dict or type(card.get('id')) is not int
                    or card['id'] < 1 or card['id'] in ids):
                    raise ValueError()
                ids.add(card['id'])
                if card.get('kind') == 'ask' and card.get('state') == 'open':
                    canonical[card['id']] = card
            raw = {c['id']: c for c in tables['cards'] if c.get('kind') == 'ask' and c.get('state') == 'open'}
            # A partial state page cannot masquerade as the complete set of asks.
            if set(canonical) != set(raw):
                raise ValueError()
            for card_id, card in canonical.items():
                proof = raw[card_id]
                options = json.loads(proof['options']) if type(proof.get('options')) is str else proof.get('options')
                if (any(card.get(k) != proof.get(k) for k in ('version', 'kind', 'state', 'rule', 'title', 'text', 'choice', 'answer', 'by'))
                    or card.get('options') != options
                    or ('about' in card and card['about'] != proof.get('about'))):
                    raise ValueError()
            if self._snapshot()[0] != sequence:
                raise ValueError()
            self._sequence = sequence
            return deepcopy(state)
        except Exception:
            raise PlanningError('complete same-version hub card state unavailable; no send') from None

    def read_card_proof(self, card_id):
        sequence, self._sequence = self._sequence, None
        try:
            if sequence is None or type(card_id) is not int or card_id < 1:
                raise ValueError()
            current, tables = self._snapshot()
            if current != sequence:
                raise ValueError()
            cards = [c for c in tables['cards'] if c['id'] == card_id]
            if len(cards) != 1:
                raise ValueError()
            return {'card': deepcopy(cards[0]),
                    'deliveries': deepcopy([d for d in tables['deliveries'] if d['card_id'] == card_id])}
        except Exception:
            raise PlanningError('complete same-version card projection unavailable; no send') from None
