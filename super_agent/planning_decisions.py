"""Explicit-key decision lookup and offline hub ask outbox; no semantic planner.

Trusted configuration defines exact titles/scopes and permitted question topics.
Knowledge evidence is never itself execution authorization. No transport is used.
"""
from dataclasses import dataclass
import hashlib
import json
import sqlite3
from uuid import uuid4

from .first_module import PlanningError, _text
from .knowledge import AccessContext, Scope


# Fixed upstream protocol/validate.ts uses [...value].length (code points),
# not UTF-16 code units. Its trim() uses ECMAScript whitespace semantics.
_JS_TRIM = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def _hub_text(value, limit, label):
    _text(value, limit, label)
    if not value.strip(_JS_TRIM):
        raise PlanningError('invalid ' + label)


def _validate_hub_ask(ask):
    # The generated subset intentionally omits optional recommend.
    if type(ask) is not dict or set(ask) != {'title', 'text', 'options', 'key', 'about'}:
        raise PlanningError('invalid stored hub ask')
    for field, limit in (('title', 200), ('text', 4000), ('key', 100), ('about', 4000)):
        _hub_text(ask[field], limit, 'hub ask ' + field)
    if type(ask['options']) is not list or not 2 <= len(ask['options']) <= 5:
        raise PlanningError('hub ask requires two to five options')
    for option in ask['options']:
        _hub_text(option, 200, 'hub ask option')


@dataclass(frozen=True)
class DecisionRequirement:
    key: str
    scope: Scope
    question: str
    options: tuple[str, ...]

    def __post_init__(self):
        _text(self.key, 256, 'decision key')
        _text(self.question, 2000, 'question')
        if type(self.scope) is not Scope:
            raise PlanningError('explicit decision scope required')
        if type(self.options) is not tuple or not 2 <= len(self.options) <= 5:
            raise PlanningError('two to five explicit hub options required')
        for option in self.options:
            _hub_text(option, 200, 'option')
        if len(set(self.options)) != len(self.options):
            raise PlanningError('duplicate question options')


class PlanningDecisionGate:
    """One connection per thread; only trusted planning integrations may call.

    requirements and askable_keys are trusted project policy, not request fields.
    Exact decision titles are a deliberate structured convention. Arbitrary prose
    must first be classified by a separately implemented trusted planning layer.
    """
    def __init__(self, path, *, intake, knowledge, requirements, askable_keys):
        self.intake, self.knowledge = intake, knowledge
        specs = tuple(requirements)
        if not specs or any(type(spec) is not DecisionRequirement for spec in specs):
            raise PlanningError('explicit decision requirements required')
        self.requirements = {spec.key: spec for spec in specs}
        if len(self.requirements) != len(specs):
            raise PlanningError('duplicate decision key')
        self.askable = frozenset(askable_keys)
        if not self.askable <= self.requirements.keys():
            raise PlanningError('unknown permitted question key')
        self.db = sqlite3.connect(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_questions (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL, decision_key TEXT NOT NULL,
            fingerprint TEXT NOT NULL, ask_json TEXT NOT NULL,
            state TEXT NOT NULL CHECK(state IN ('pending','claimed','suppressed')),
            UNIQUE(task_id,decision_key))''')
        self.db.commit()

    def close(self):
        self.db.close()

    def _evidence(self, command_id, key, context):
        request = self.intake.get(command_id)
        if request.state != 'planning_claimed':
            raise PlanningError('planning task must be claimed first')
        if type(context) is not AccessContext or (
                context.tenant_id != request.intent.source.tenant_id or
                context.actor_id != request.intent.source.actor_id):
            raise PlanningError('trusted context must match original intent owner')
        if not isinstance(key, str) or key not in self.requirements:
            raise PlanningError('unknown decision key')
        spec = self.requirements[key]
        # No implicit global/project/client inheritance and no substring match.
        entries = [e for e in self.knowledge.list_entries(context, spec.scope, kind='decision')
                   if e['status'] == 'confirmed' and e['title'] == key]
        refs = [{field: e[field] for field in ('id', 'root_id', 'version', 'content', 'source')}
                for e in entries]
        refs.sort(key=lambda e: e['id'])
        snapshot = {'scope': [spec.scope.kind, spec.scope.identifier], 'evidence': refs,
                    'question': spec.question, 'options': spec.options}
        fingerprint = hashlib.sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        return request, spec, refs, fingerprint

    def inspect(self, command_id, key, *, context):
        """Resolve one configured requirement or persist one hub question draft.

        Conflicts mean multiple distinct exact contents, not semantic inference.
        This check is a snapshot, not a lock on later knowledge-store updates.
        """
        request, spec, refs, fingerprint = self._evidence(command_id, key, context)
        values = {ref['content'] for ref in refs}
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self.db.execute('SELECT * FROM planning_questions WHERE task_id=? AND decision_key=?',
                                  (request.task_id, key)).fetchone()
            if len(values) == 1:
                if row is not None and row['state'] == 'pending':
                    self.db.execute("UPDATE planning_questions SET state='suppressed' WHERE id=?", (row['id'],))
                return {'status': 'resolved', 'task_id': request.task_id, 'value': next(iter(values)),
                        'references': refs, 'previous_question_claimed': bool(row and row['state'] == 'claimed')}
            reason = 'missing' if not refs else 'conflicting'
            if key not in self.askable:
                return {'status': 'blocked_by_question_policy', 'reason': reason,
                        'task_id': request.task_id, 'references': refs}
            if row is not None:
                if row['fingerprint'] != fingerprint or row['state'] == 'suppressed':
                    raise PlanningError('decision context changed; explicit reconciliation required')
            else:
                question_id = uuid4().hex
                evidence_text = '\n'.join(f"{ref['id']} v{ref['version']} | {ref['content']} | 来源：{ref['source']}" for ref in refs)
                ask = {'title': '开发规划确认',
                       'text': f'任务：{request.task_id}\n事项：{key}\n原因：{reason}\n{spec.question}\n已有依据：\n{evidence_text or "无已确认决定"}\n此处仅澄清规划，不批准执行。',
                       'options': list(spec.options), 'key': 'sa-planning-' + question_id,
                       'about': 'super-agent:planning:' + question_id}
                _validate_hub_ask(ask)
                self.db.execute('INSERT INTO planning_questions VALUES (?,?,?,?,?,?)',
                                (question_id, request.task_id, key, fingerprint,
                                 json.dumps(ask, ensure_ascii=False), 'pending'))
                row = self.db.execute('SELECT * FROM planning_questions WHERE id=?', (question_id,)).fetchone()
            return {'status': 'needs_input', 'reason': reason, 'task_id': request.task_id,
                    'references': refs, 'question_id': row['id'], 'question_state': row['state']}

    def claim_hub_ask(self, command_id, key, *, context):
        """Return Result.ask entry exactly once, for an authenticated hub worker.

        Claim is durable before returning. Crash or lost result needs independent
        reconciliation, never an automatic resend. This is not proof of delivery.
        """
        result = self.inspect(command_id, key, context=context)
        if result['status'] != 'needs_input':
            raise PlanningError('no permitted unresolved question to send')
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self.db.execute('SELECT * FROM planning_questions WHERE id=?', (result['question_id'],)).fetchone()
            if row['state'] != 'pending':
                raise PlanningError('question already claimed or suppressed; no resend')
            try:
                ask = json.loads(row['ask_json'])
            except (TypeError, ValueError):
                raise PlanningError('invalid stored hub ask JSON') from None
            _validate_hub_ask(ask)
            changed = self.db.execute("UPDATE planning_questions SET state='claimed' WHERE id=? AND state='pending'", (row['id'],)).rowcount
            if changed != 1:
                raise PlanningError('question already claimed; no resend')
        return ask
