"""Explicit-key decision lookup and offline hub ask outbox; no semantic planner.

Trusted configuration defines exact titles/scopes and permitted question topics.
Knowledge evidence is never itself execution authorization. No transport is used.
"""
from .confined_sqlite import connect as connect_database
from dataclasses import dataclass
import hashlib
import json
import os
import sqlite3
from uuid import uuid4

from .first_module import PlanningError, PlanningIntake, _text
from .knowledge import AccessContext, KnowledgeStore, Scope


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
        self.db = connect_database(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_questions (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL, decision_key TEXT NOT NULL,
            fingerprint TEXT NOT NULL, ask_json TEXT NOT NULL,
            state TEXT NOT NULL CHECK(state IN ('pending','claimed','suppressed')),
            UNIQUE(task_id,decision_key))''')
        self.db.commit()

    def close(self):
        self.db.close()

    def _evidence(self, command_id, key, context, *, shared=False):
        intake, knowledge = self.intake, self.knowledge
        if shared:
            # Read-only views of the concrete existing stores on OUR transaction
            # connection. Do not reuse another connection's WAL read snapshot.
            intake = object.__new__(PlanningIntake)
            intake.db, intake.allowed = self.db, self.intake.allowed
            knowledge = object.__new__(KnowledgeStore)
            knowledge._db = self.db
        request = intake.get(command_id)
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
        entries = [e for e in knowledge.list_entries(context, spec.scope, kind='decision')
                   if e['status'] == 'confirmed' and e['title'] == key]
        refs = [{field: e[field] for field in ('id', 'root_id', 'version', 'content', 'source')}
                for e in entries]
        refs.sort(key=lambda e: e['id'])
        snapshot = {'scope': [spec.scope.kind, spec.scope.identifier], 'evidence': refs,
                    'question': spec.question, 'options': spec.options}
        fingerprint = hashlib.sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        return request, spec, refs, fingerprint

    def _check_connections(self, *, require_shared=False):
        connections = (self.db, self.knowledge._db, self.intake.db)
        if any(connection.in_transaction for connection in connections):
            raise PlanningError('owned connections must have no active transaction')
        paths = []
        for connection in connections:
            rows = connection.execute('PRAGMA database_list').fetchall()
            path = next((row[2] for row in rows if row[1] == 'main'), '')
            # Memory databases and separate files cannot share this lock.
            # Compare canonical paths, not inode equality: SQLite hard-link
            # aliases can have separate journal/locking identities.
            paths.append(os.path.realpath(path) if path else None)
        shared = None not in paths and len(set(paths)) == 1
        if require_shared and not shared:
            raise PlanningError('hub claim requires one shared file database')
        return shared

    def inspect(self, command_id, key, *, context):
        """Resolve a configured requirement or persist one offline question draft.

        On a shared file, acquire the write lock BEFORE reading knowledge. On
        separate files this remains a snapshot and cannot authorize a hub claim.
        """
        shared = self._check_connections()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return self._inspect_locked(command_id, key, context, shared=shared)

    def _inspect_locked(self, command_id, key, context, *, shared=False):
        request, spec, refs, fingerprint = self._evidence(command_id, key, context, shared=shared)
        values = {ref['content'] for ref in refs}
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
        """Atomically recheck knowledge and claim once in a shared file database.

        The shared write lock serializes knowledge writers until claim commit.
        This guarantees consistency at that commit, NOT at eventual delivery.
        A later knowledge update can still invalidate an already claimed ask.
        Crash/lost result requires independent reconciliation, never a resend.

        Refused before any read or write unless a RUN authorization is in force (HOLD, a revocation or an expiry stop it).
        """
        self.intake.require_run_authorization()
        self._check_connections(require_shared=True)
        ask = None
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            result = self._inspect_locked(command_id, key, context, shared=True)
            if result['status'] == 'needs_input':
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
        # Commit a newly suppressed pending question even when there is no ask.
        if ask is None:
            raise PlanningError('no permitted unresolved question to send')
        return ask
