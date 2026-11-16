"""Durable planning intake boundary, not a planner or an execution authorization.

Only trusted in-process callers may use this API. It authenticates no platform
request; CommandInbox's verifier must do that before forwarding an Intent.
"""
from .confined_sqlite import connect as connect_database
from dataclasses import dataclass
import sqlite3
import time
from uuid import uuid4

from .command_inbox import Intent, ModuleReceipt, Source
from .planning_hold import (PlanningHoldDenied, read_control, require_answer_grant, require_planning_consumption,
                            require_run_authorization, require_send_grant)


class PlanningError(ValueError):
    pass


class PlanningClaimPaused(PlanningError):
    def __init__(self, message, *, reason):
        super().__init__(message)
        self.reason = reason


def _text(value, limit, label):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise PlanningError('invalid ' + label)
    try:
        value.encode('utf-8', errors='strict')
    except UnicodeEncodeError:
        raise PlanningError('invalid Unicode in ' + label) from None


@dataclass(frozen=True)
class PlanningRequest:
    task_id: str
    intent: Intent
    state: str
    claim_id: str | None


class PlanningIntake:
    """One connection per thread; SQLite transactions serialize competing workers.

    Claiming only returns a durable handoff record. It never launches a worker,
    calls a model, publishes a question or creates a repository. A claimed task
    is deliberately not requeued automatically after a crash.
    """
    def __init__(self, path, *, allowed_sources, control_dir=None, run_protocol=False, send_protocol=False, listen_protocol=False, clock=time.time,
                 reuse_required=False):
        self.allowed = frozenset(allowed_sources)
        if not self.allowed or any(type(s) is not Source for s in self.allowed):
            raise PlanningError('explicit trusted source allowlist required')
        self.control_dir = control_dir
        if type(run_protocol) is not bool:
            raise PlanningError('run_protocol must be boolean')
        self.run_protocol = run_protocol   # code gate of docs/planning-run-protocol.md; off unless reviewed code turns it on
        if type(send_protocol) is not bool:
            raise PlanningError('send_protocol must be boolean')
        self.send_protocol = send_protocol   # second code gate (RUN v2, docs/planning-run-protocol-v2.md); off unless reviewed code turns it on
        if type(listen_protocol) is not bool or (listen_protocol and not send_protocol):
            raise PlanningError('listen_protocol must be boolean and needs send_protocol')
        if type(reuse_required) is not bool:
            raise PlanningError('reuse_required must be boolean')
        # docs/preplanning-reuse-check.md: when on, every planning claim needs its enrolled reuse checks (modules, resources, GitHub)
        # and a complete run; off (the default) keeps today's per-task opt-in. It only adds a requirement, it never removes one.
        self.reuse_required = reuse_required
        self.listen_protocol = listen_protocol   # third code gate (RUN v3, docs/planning-run-protocol-v3.md); off unless reviewed code turns it on
        self.clock = clock
        self.db = connect_database(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
          CREATE TABLE IF NOT EXISTS planning_intake (
            task_id TEXT PRIMARY KEY, command_id TEXT NOT NULL UNIQUE,
            tenant_id TEXT NOT NULL, app_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL, actor_id TEXT NOT NULL,
            message_id TEXT NOT NULL, text TEXT NOT NULL,
            state TEXT NOT NULL CHECK(state IN ('awaiting_planning','planning_claimed')),
            claim_id TEXT,
            UNIQUE(tenant_id, app_id, message_id),
            CHECK((state='awaiting_planning' AND claim_id IS NULL) OR
                  (state='planning_claimed' AND claim_id IS NOT NULL)));
          CREATE TABLE IF NOT EXISTS planning_intake_audit (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id TEXT NOT NULL, event TEXT NOT NULL,
            occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
          CREATE TABLE IF NOT EXISTS planning_claim_authorizations (
            task_id TEXT PRIMARY KEY, command_id TEXT NOT NULL,
            authorization_id TEXT NOT NULL,
            claimed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
        ''')
        from .preflight_bindings import initialize_guards
        initialize_guards(self.db)

    def close(self):
        self.db.close()

    def _validate(self, intent):
        if type(intent) is not Intent or type(intent.source) is not Source:
            raise PlanningError('a trusted inbox intent is required')
        if intent.source not in self.allowed:
            raise PlanningError('source is not authorized')
        if intent.destination != 'first_module':
            raise PlanningError('wrong intent destination')
        _text(intent.command_id, 256, 'command identity')
        _text(intent.message_id, 256, 'message identity')
        _text(intent.text, 20000, 'intent text')

    @staticmethod
    def _request(row):
        return PlanningRequest(row['task_id'], Intent(row['command_id'],
            Source(row['tenant_id'], row['app_id'], row['conversation_id'], row['actor_id']),
            row['message_id'], row['text']), row['state'], row['claim_id'])

    def _row(self, command_id):
        _text(command_id, 256, 'command identity')
        row = self.db.execute('SELECT * FROM planning_intake WHERE command_id=?',
                              (command_id,)).fetchone()
        if row is None:
            raise PlanningError('unknown command')
        self._validate(self._request(row).intent)
        return row

    def accept_intent(self, intent):
        self._validate(intent)
        s = intent.source
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self.db.execute('SELECT * FROM planning_intake WHERE command_id=?',
                                  (intent.command_id,)).fetchone()
            if row is not None:
                if self._request(row).intent != intent:
                    raise PlanningError('command identity reused with changed intent')
                return ModuleReceipt(intent.command_id, True)
            # A second command ID must not duplicate a platform message, even if
            # a caller bypassed the upstream inbox's stable ID generation.
            if self.db.execute('SELECT 1 FROM planning_intake WHERE tenant_id=? AND app_id=? AND message_id=?',
                               (s.tenant_id, s.app_id, intent.message_id)).fetchone():
                raise PlanningError('platform message already belongs to another command')
            task_id = 'plan-' + uuid4().hex
            self.db.execute('INSERT INTO planning_intake (task_id, command_id, tenant_id, app_id, conversation_id, actor_id, '
                            'message_id, text, state, claim_id) VALUES (?,?,?,?,?,?,?,?,?,?)',   # named: a table with more columns still works
                (task_id, intent.command_id, s.tenant_id, s.app_id, s.conversation_id,
                 s.actor_id, intent.message_id, intent.text, 'awaiting_planning', None))
            self.db.execute('INSERT INTO planning_intake_audit(task_id,event) VALUES (?,?)',
                            (task_id, 'intent_accepted'))
        return ModuleReceipt(intent.command_id, True)

    def get(self, command_id):
        """Independent local evidence of acceptance, not an inbox reset API."""
        return self._request(self._row(command_id))

    def require_claim_allowed(self, command_id):
        """Pre-check before anything is done for a claim (enrolling, searching, writing an activation): the control must
        authorize this command now. Reads only and changes nothing; the claim transaction checks again, atomically."""
        try:
            return require_planning_consumption(self.control_dir, command_id=command_id,
                                                run_protocol=self.run_protocol, accept_v2=self.send_protocol, accept_v3=self.listen_protocol, now=self.clock())
        except PlanningHoldDenied as exc:
            raise PlanningClaimPaused(str(exc), reason=exc.reason) from None

    def require_run_authorization(self):
        """Pre-check before taking work that is not tied to one command yet (a hub lease): some RUN authorization must be in force."""
        try:
            return require_run_authorization(self.control_dir, run_protocol=self.run_protocol, accept_v2=self.send_protocol,
                                             accept_v3=self.listen_protocol, now=self.clock())
        except PlanningHoldDenied as exc:
            raise PlanningClaimPaused(str(exc), reason=exc.reason) from None

    def require_send_grant(self, command_id, decision_key, *, card_sha256=None, recipient=None):
        """RUN v2 pre-check before sending a card: a v2 authorization in force must name this command and decision key (and, when
        given, this card digest and recipient). Needs both gates; refuses without writing anything."""
        try:
            return require_send_grant(self.control_dir, command_id=command_id, decision_key=decision_key,
                                      run_protocol=self.run_protocol, send_protocol=self.send_protocol,
                                      listen_protocol=self.listen_protocol, card_sha256=card_sha256, recipient=recipient,
                                      now=self.clock())
        except PlanningHoldDenied as exc:
            raise PlanningClaimPaused(str(exc), reason=exc.reason) from None

    def require_answer_grant(self, command_id, decision_key, *, card_sha256=None, operator=None):
        """RUN v3 pre-check before accepting or consuming the answer to a card: a v3 authorization in force must name this command and
        decision key (and, when given, this card digest and operator). Needs all three gates; refuses without writing anything."""
        try:
            return require_answer_grant(self.control_dir, command_id=command_id, decision_key=decision_key,
                                       run_protocol=self.run_protocol, send_protocol=self.send_protocol,
                                       listen_protocol=self.listen_protocol, card_sha256=card_sha256, operator=operator,
                                       now=self.clock())
        except PlanningHoldDenied as exc:
            raise PlanningClaimPaused(str(exc), reason=exc.reason) from None

    def check_reuse(self, command_id, *, claim_id, binding):
        """Enroll exactly one waiting task, then run its three reuse checks.

        Does not claim planning, emit an event or start a worker. A failed search
        leaves the selected task waiting and its durable requirement intact.
        """
        from .preflight_bindings import ReuseCheckBinding, enroll_locked, planning_request
        _text(claim_id, 256, 'planning claim identity')
        self.require_claim_allowed(command_id)   # enrolling and searching are part of consuming the task
        if type(binding) is not ReuseCheckBinding or self.db.in_transaction:
            raise PlanningError('trusted reuse binding and idle intake required')
        binding.gate.require_shared(self.db)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            row = self._row(command_id)
            task = self._request(row)
            if task.state != 'awaiting_planning':
                raise PlanningError('cannot add a reuse requirement to planning already started')
            if (binding.context.tenant_id, binding.context.actor_id) != (task.intent.source.tenant_id, task.intent.source.actor_id):
                raise PlanningError('reuse context differs from authenticated task owner')
            request = planning_request(task, claim_id)
            enroll_locked(self.db, 'planning', command_id, binding, request)
        return binding.check(request)

    def _recheck_authorization(self, authorization, command_id, source):
        """Step 6 of the claim: the control file must still grant exactly this authorization for this command and this source."""
        try:
            kind, current = read_control(self.control_dir, accept_v2=self.send_protocol, accept_v3=self.listen_protocol)
        except (OSError, ValueError, TypeError, RecursionError):
            raise PlanningClaimPaused('规划领取已撤销：control 在领取过程中变得不可用', reason='revoked') from None
        if (kind != 'run' or current.id != authorization.id or command_id not in current.command_ids
                or source not in current.sources or not current.granted_at <= self.clock() < current.expires_at):
            raise PlanningClaimPaused('规划领取已撤销：授权在领取过程中被撤销', reason='revoked')

    def claim_for_planning(self, command_id, *, claim_id, reuse_binding=None, preflight_run_id=None):
        """Claim once using a trusted worker's durable key; same-key reads are safe.

        Refused under HOLD, and under RUN unless the code gate is on and the control file authorizes this
        command (docs/planning-run-protocol.md). Retrying this local claim does NOT authorize replaying
        downstream actions. Another key cannot take over a task whose earlier worker may still run.
        """
        _text(claim_id, 256, 'planning claim identity')
        if self.db.in_transaction:
            raise PlanningError('intake owns its claim transaction')
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            # Recheck inside each claim transaction, including same-key retries.
            # Control writers do not share this lock: no global atomic barrier, so a write is
            # checked once more just before commit (_recheck_authorization).
            try:
                authorization = require_planning_consumption(self.control_dir, command_id=command_id,
                                                             run_protocol=self.run_protocol, accept_v2=self.send_protocol,
                                                             accept_v3=self.listen_protocol, now=self.clock())
            except PlanningHoldDenied as exc:
                raise PlanningClaimPaused(str(exc), reason=exc.reason) from None
            row = self._row(command_id)
            source = (row['tenant_id'], row['app_id'], row['conversation_id'], row['actor_id'])
            if source not in authorization.sources:
                raise PlanningClaimPaused('规划领取已暂停：来源不在授权范围内', reason='not_authorized')
            if row['state'] == 'planning_claimed':
                if row['claim_id'] != claim_id:
                    raise PlanningError('task already claimed; reconcile independently')
            else:
                if self.reuse_required:   # before any write of this claim (docs/preplanning-reuse-check.md)
                    enrolled = self.db.execute("SELECT 1 FROM action_entry_guards WHERE entry_kind='planning' AND entry_id=?",
                                               (command_id,)).fetchone()
                    if enrolled is None or reuse_binding is None or preflight_run_id is None:
                        raise PlanningError('pre-planning reuse checks are required: enroll this task and run them first')
                from .preflight_bindings import claim_locked, planning_request
                claim_locked(self.db, 'planning', command_id, reuse_binding, preflight_run_id,
                             planning_request(self._request(row), claim_id))
                self.db.execute("UPDATE planning_intake SET state='planning_claimed',claim_id=? WHERE command_id=?",
                                (claim_id, command_id))
                self.db.execute('INSERT INTO planning_intake_audit(task_id,event) VALUES (?,?)',
                                (row['task_id'], 'planning_claimed'))
                self.db.execute('INSERT INTO planning_claim_authorizations(task_id,command_id,authorization_id) VALUES (?,?,?)',
                                (row['task_id'], command_id, authorization.id))
                self._recheck_authorization(authorization, command_id, source)
            result = self._request(self._row(command_id))
        return result

    def audit(self, command_id):
        row = self._row(command_id)
        return tuple(dict(event) for event in self.db.execute(
            'SELECT sequence,event,occurred_at FROM planning_intake_audit WHERE task_id=? ORDER BY sequence',
            (row['task_id'],)))
