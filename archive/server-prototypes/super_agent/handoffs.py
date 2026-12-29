"""Durable local handoff ledger, not authentication or an upstream transport.

Exactly-once *logical ingestion* does not imply exactly-once external execution.
A claimed item is never automatically retried, even after a process crash. The
caller must mark an uncertain outcome unknown and explicitly reconcile it.
Roles are routing labels supplied by a trusted caller, not verified identities.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import re
from pathlib import Path
import sqlite3
import uuid


class HandoffError(ValueError):
    """Invalid handoff, conflicting identity, or unsafe state transition."""


class HandoffConflict(HandoffError):
    """A stable event key was reused with different immutable content."""


@dataclass(frozen=True)
class Handoff:
    event_key: str
    task_id: str
    code_revision: str
    source_role: str
    destination_role: str
    message: bytes
    sha256: str
    status: str
    claim_token: str | None
    worker_id: str | None


_ALLOWED = {('developer', 'reviewer'), ('reviewer', 'developer'),
            ('visual', 'developer')}
_FIELDS = tuple(Handoff.__dataclass_fields__)


def _text(value, field):
    if not isinstance(value, str) or not value.strip():
        raise HandoffError(f'{field} must be a nonempty string')
    if field == 'code_revision' and re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', value) is None:
        raise HandoffError('code_revision must be a full lowercase 40/64-character Git SHA')
    return value


class HandoffQueue:
    """File-backed SQLite queue. Separate instances/processes may share a file.

    All delivery is mediated by this ledger; this class has no direct messaging
    or executor callback. Task and revision must match on every state change.
    Claim tokens prevent stale consumers acknowledging a reconciled retry.
    Revision validation checks SHA format only, not existence in a repository.
    """

    def __init__(self, path):
        if str(path) == ':memory:':
            raise HandoffError('a persistent database file is required')
        self.path = str(Path(path).resolve())
        with self._transaction() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS handoffs (
                event_key TEXT PRIMARY KEY,
                task_id TEXT NOT NULL, code_revision TEXT NOT NULL,
                source_role TEXT NOT NULL, destination_role TEXT NOT NULL,
                message BLOB NOT NULL, sha256 TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN
                    ('pending','claimed','acknowledged','unknown')),
                claim_token TEXT, worker_id TEXT,
                CHECK ((source_role='developer' AND destination_role='reviewer')
                    OR (source_role='reviewer' AND destination_role='developer')
                    OR (source_role='visual' AND destination_role='developer'))
            )''')
            db.execute('''CREATE TABLE IF NOT EXISTS handoff_reconciliations (
                id INTEGER PRIMARY KEY, event_key TEXT NOT NULL,
                outcome TEXT NOT NULL, operator TEXT NOT NULL,
                evidence TEXT NOT NULL, created_at TEXT NOT NULL
                    DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(event_key) REFERENCES handoffs(event_key)
            )''')
            db.execute('''CREATE TRIGGER IF NOT EXISTS handoff_immutable
                BEFORE UPDATE OF event_key, task_id, code_revision, source_role,
                    destination_role, message, sha256 ON handoffs
                BEGIN SELECT RAISE(ABORT, 'immutable handoff identity'); END''')

    @contextmanager
    def _transaction(self):
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def _record(row):
        if row is None:
            raise HandoffError('handoff not found in requested task and revision')
        record = Handoff(**{field: row[field] for field in _FIELDS})
        if hashlib.sha256(record.message).hexdigest() != record.sha256:
            raise HandoffError('stored message digest mismatch')
        return record

    def _get(self, db, event_key, task_id, code_revision):
        for field, value in [('event_key', event_key), ('task_id', task_id),
                             ('code_revision', code_revision)]:
            _text(value, field)
        return self._record(db.execute('''SELECT * FROM handoffs
            WHERE event_key=? AND task_id=? AND code_revision=?''',
            (event_key, task_id, code_revision)).fetchone())

    def ingest(self, event_key, task_id, code_revision, source_role,
               destination_role, message):
        for field, value in [('event_key', event_key), ('task_id', task_id),
                             ('code_revision', code_revision),
                             ('source_role', source_role),
                             ('destination_role', destination_role)]:
            _text(value, field)
        if (source_role, destination_role) not in _ALLOWED:
            raise HandoffError('role transition is not allowed')
        if not isinstance(message, bytes):
            raise HandoffError('message must be raw bytes; implicit encoding is forbidden')
        digest = hashlib.sha256(message).hexdigest()
        identity = (event_key, task_id, code_revision, source_role,
                    destination_role, message, digest)
        with self._transaction() as db:
            existing = db.execute('SELECT * FROM handoffs WHERE event_key=?',
                                  (event_key,)).fetchone()
            if existing is not None:
                record = self._record(existing)
                if tuple(getattr(record, name) for name in _FIELDS[:7]) != identity:
                    raise HandoffConflict('event key conflicts with immutable handoff content')
                return record
            db.execute('''INSERT INTO handoffs
                (event_key,task_id,code_revision,source_role,destination_role,message,
                 sha256,status) VALUES (?,?,?,?,?,?,?,'pending')''', identity)
            return self._get(db, event_key, task_id, code_revision)

    def get(self, event_key, *, task_id, code_revision):
        with self._transaction() as db:
            return self._get(db, event_key, task_id, code_revision)

    def claim(self, *, task_id, code_revision, destination_role, worker_id):
        for field, value in [('task_id', task_id), ('code_revision', code_revision),
                             ('destination_role', destination_role), ('worker_id', worker_id)]:
            _text(value, field)
        if destination_role not in {'developer', 'reviewer'}:
            raise HandoffError('invalid destination role')
        with self._transaction() as db:
            row = db.execute('''SELECT * FROM handoffs WHERE task_id=?
                AND code_revision=? AND destination_role=? AND status='pending'
                ORDER BY rowid LIMIT 1''', (task_id, code_revision, destination_role)).fetchone()
            if row is None:
                return None
            record = self._record(row)
            db.execute("UPDATE handoffs SET status='claimed', claim_token=?, worker_id=? WHERE event_key=?",
                       (uuid.uuid4().hex, worker_id, record.event_key))
            return self._get(db, record.event_key, task_id, code_revision)

    def _transition(self, event_key, task_id, code_revision, claim_token, target):
        _text(claim_token, 'claim_token')
        with self._transaction() as db:
            record = self._get(db, event_key, task_id, code_revision)
            if record.claim_token != claim_token:
                raise HandoffError('claim token mismatch')
            if record.status == target:
                return record
            if record.status != 'claimed':
                raise HandoffError('only a claimed handoff may transition; unknown requires reconciliation')
            db.execute('UPDATE handoffs SET status=? WHERE event_key=?', (target, event_key))
            return self._get(db, event_key, task_id, code_revision)

    def acknowledge(self, event_key, *, task_id, code_revision, claim_token):
        return self._transition(event_key, task_id, code_revision, claim_token, 'acknowledged')

    def mark_unknown(self, event_key, *, task_id, code_revision, claim_token):
        return self._transition(event_key, task_id, code_revision, claim_token, 'unknown')

    def reconcile(self, event_key, *, task_id, code_revision, outcome, operator, evidence):
        """Record a human resolution. not_delivered explicitly permits retry.

        Operator/evidence are audit assertions, not authentication. Never choose
        not_delivered solely because a timeout or missing receipt occurred.
        """
        _text(operator, 'operator')
        _text(evidence, 'evidence')
        if outcome not in {'delivered', 'not_delivered'}:
            raise HandoffError('outcome must be delivered or not_delivered')
        with self._transaction() as db:
            record = self._get(db, event_key, task_id, code_revision)
            if record.status != 'unknown':
                raise HandoffError('only unknown outcomes may be manually reconciled')
            status = 'acknowledged' if outcome == 'delivered' else 'pending'
            db.execute('''UPDATE handoffs SET status=?, claim_token=NULL,
                worker_id=NULL WHERE event_key=?''', (status, event_key))
            db.execute('''INSERT INTO handoff_reconciliations
                (event_key,outcome,operator,evidence) VALUES (?,?,?,?)''',
                (event_key, outcome, operator, evidence))
            return self._get(db, event_key, task_id, code_revision)
