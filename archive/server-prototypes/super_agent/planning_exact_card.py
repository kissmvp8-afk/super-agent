"""Opt-in task selection from installer-owned, authenticated read-only evidence.

No credentials, HTTP, discovery, queue claims or writes live here. Callbacks are
trusted installation code, not model tools or user-provided JSON. The installer
must bind both reads to the same hub and protect them against partial results.
read_card_proof(id) returns {'card': raw projection, 'deliveries': ALL delivery
projection records for that card across channels}. Missing/filtered evidence
must raise, never masquerade as an empty list. Any delivery record is quarantined,
including an unacknowledged attempt. This intentionally favors false negatives.
"""
from copy import deepcopy
import json
from .first_module import PlanningError


class ExactTaskCardReader:
    def __init__(self, *, read_state, read_card_proof, enabled=False):
        if type(enabled) is not bool or not callable(read_state) or not callable(read_card_proof):
            raise PlanningError('explicit read-only card dependencies required')
        self.read_state, self.read_card_proof = read_state, read_card_proof
        self.enabled = enabled

    def select(self, assembly, *, command_id, question_key, rule_name):
        if not self.enabled:
            raise PlanningError('exact task card reader disabled')
        try:
            return self._select(assembly, command_id, question_key, rule_name)
        except PlanningError:
            raise
        except Exception:
            raise PlanningError('complete exact card evidence unavailable; no send') from None

    def _select(self, a, command, key, rule):
        db = a.workbench.gate.db
        task = a.workbench.intake.get(command)
        questions = db.execute('SELECT * FROM planning_questions').fetchall()
        jobs = db.execute("SELECT * FROM planning_hub_runs WHERE phase='question'").fetchall()
        if (len(questions) != 1 or questions[0]['task_id'] != task.task_id
            or questions[0]['decision_key'] != key or questions[0]['state'] != 'claimed'
            or len(jobs) != 1 or jobs[0]['command_id'] != command
            or jobs[0]['decision_key'] != key or jobs[0]['state'] != 'acknowledged'
            or jobs[0]['rule_name'] != rule or jobs[0]['source_name'] != a.worker.source_name
            or type(jobs[0]['run']) is not int or jobs[0]['run'] < 1):
            raise PlanningError('unique current acknowledged task/question required')
        if (db.execute('SELECT 1 FROM planning_card_send_attempts LIMIT 1').fetchone()
            or db.execute('SELECT 1 FROM planning_identity_bindings LIMIT 1').fetchone()
            or db.execute('SELECT 1 FROM planning_answers LIMIT 1').fetchone()
            or a.sender.delivery.pending):
            raise PlanningError('prior or unknown delivery/answer requires reconciliation')
        ask = json.loads(questions[0]['ask_json'])
        state = self.read_state()
        if type(state) is not dict or type(state.get('cards')) is not list:
            raise PlanningError('complete authenticated card state required')
        matches = [c for c in state['cards'] if type(c) is dict
                   and c.get('kind') == 'ask' and c.get('state') == 'open'
                   and c.get('rule') == rule
                   and all(c.get(k) == ask[k] for k in ('title', 'text', 'options'))
                   and ('about' not in c or c['about'] == ask['about'])]
        if len(matches) != 1:
            raise PlanningError('unique exact current ask required')
        card = matches[0]
        if (type(card.get('id')) is not int or not 1 <= card['id'] <= 9007199254740991
            or type(card.get('version')) is not int or card['version'] != 1
            or card['id'] in a.sender.delivery.excluded_cards or 'key' in card
            or any(k not in card for k in ('ref', 'choice', 'answer', 'by'))
            or card['ref'] is not None or card['choice'] is not None
            or card['answer'] not in (None, '') or card['by'] not in (None, '')):
            raise PlanningError('fresh canonical unexcluded ask required')
        proof = self.read_card_proof(card['id'])
        if (type(proof) is not dict or set(proof) != {'card', 'deliveries'}
            or type(proof['card']) is not dict or type(proof['deliveries']) is not list
            or proof['deliveries']):
            raise PlanningError('complete provenance and absent delivery records required')
        raw = proof['card']
        options = json.loads(raw['options']) if type(raw.get('options')) is str else raw.get('options')
        if (type(raw.get('id')) is not int or raw['id'] != card['id']
            or type(raw.get('version')) is not int or raw['version'] != card['version']
            or type(raw.get('run_id')) is not int or raw['run_id'] != jobs[0]['run']
            or raw.get('lane') != task.task_id or raw.get('source') != a.worker.source_name
            or raw.get('rule') != rule or raw.get('kind') != 'ask' or raw.get('state') != 'open'
            or options != ask['options']
            or any(raw.get(k) != ask[k] for k in ('title', 'text', 'about'))
            or any(k not in raw for k in ('choice', 'answer', 'by'))
            or any(raw.get(k) not in (None, '') for k in ('ref', 'answer', 'by'))
            or raw.get('choice') is not None):
            raise PlanningError('hub run/task/source/version provenance differs')
        # Pinned upstream cardView omits about and raw cards omit ref. The
        # mandatory raw provenance proves about; absence of delivery is proved
        # by the complete deliveries list, not by inventing a raw ref field.
        selected = deepcopy(card)
        selected['about'] = raw['about']
        return selected
