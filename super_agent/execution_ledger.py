"""Independent, protected execution.sqlite ledger.

All transactions acquire the execution control lock BEFORE opening a SQLite
transaction. Callers must not take another control lock around transaction().
Exclusive transactions are used for issuance/revocation/policy replacement;
claims use shared control locking plus BEGIN IMMEDIATE.

Action intents survive a backend crash. No startup code converts an unresolved
intent into a retry or a definitely-not-started result.
"""

import json
import os
import sqlite3
from contextlib import ExitStack, contextmanager

from . import control_lock
from .execution_contracts import (
    ActionSpec, ExecutionDenied, ExecutionGrant, integer, require, strict_json,
)
from .execution_policy import private_file_info, protected_root

APPLICATION_ID = 0x53414558
SCHEMA_VERSION = 1

_SCHEMA = (
    """CREATE TABLE execution_meta (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
    )""",
    """CREATE TABLE execution_actions (
        action_id TEXT PRIMARY KEY,
        action_digest TEXT NOT NULL UNIQUE,
        owner_session TEXT NOT NULL,
        request_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        document TEXT NOT NULL,
        UNIQUE(request_id, task_id, attempt_id, step_id)
    )""",
    """CREATE TABLE execution_grants (
        grant_id TEXT PRIMARY KEY,
        action_id TEXT NOT NULL UNIQUE REFERENCES execution_actions(action_id),
        action_digest TEXT NOT NULL,
        policy_digest TEXT NOT NULL,
        owner_session TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        use_limit INTEGER NOT NULL CHECK(use_limit = 1),
        revoked_at INTEGER,
        document TEXT NOT NULL
    )""",
    """CREATE TABLE action_intents (
        intent_id TEXT PRIMARY KEY,
        action_id TEXT NOT NULL UNIQUE REFERENCES execution_actions(action_id),
        grant_id TEXT NOT NULL UNIQUE REFERENCES execution_grants(grant_id),
        owner_session TEXT NOT NULL,
        action_digest TEXT NOT NULL,
        token_hash TEXT UNIQUE,
        claimed_at INTEGER NOT NULL,
        launch_expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN (
            'uncertain', 'launch_checked', 'not_started', 'completed'
        )),
        final_code TEXT
    )""",
    """CREATE TABLE execution_grant_uses (
        grant_id TEXT PRIMARY KEY REFERENCES execution_grants(grant_id),
        intent_id TEXT NOT NULL UNIQUE REFERENCES action_intents(intent_id),
        used_at INTEGER NOT NULL
    )""",
    """CREATE TABLE execution_receipts (
        action_id TEXT PRIMARY KEY REFERENCES action_intents(action_id),
        receipt_digest TEXT NOT NULL UNIQUE,
        document TEXT NOT NULL,
        recorded_at INTEGER NOT NULL
    )""",
    """CREATE TABLE execution_audit (
        audit_no INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        operation TEXT NOT NULL,
        action_id TEXT,
        code TEXT NOT NULL
    )""",
    """CREATE TRIGGER execution_actions_no_update
       BEFORE UPDATE ON execution_actions
       BEGIN SELECT RAISE(ABORT, 'immutable action'); END""",
    """CREATE TRIGGER execution_actions_no_delete
       BEFORE DELETE ON execution_actions
       BEGIN SELECT RAISE(ABORT, 'immutable action'); END""",
    """CREATE TRIGGER execution_grants_immutable
       BEFORE UPDATE ON execution_grants
       WHEN NEW.grant_id IS NOT OLD.grant_id
         OR NEW.action_id IS NOT OLD.action_id
         OR NEW.action_digest IS NOT OLD.action_digest
         OR NEW.policy_digest IS NOT OLD.policy_digest
         OR NEW.owner_session IS NOT OLD.owner_session
         OR NEW.issued_at IS NOT OLD.issued_at
         OR NEW.expires_at IS NOT OLD.expires_at
         OR NEW.use_limit IS NOT OLD.use_limit
         OR NEW.document IS NOT OLD.document
         OR OLD.revoked_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'immutable grant'); END""",
    """CREATE TRIGGER execution_grants_no_delete
       BEFORE DELETE ON execution_grants
       BEGIN SELECT RAISE(ABORT, 'immutable grant'); END""",
    """CREATE TRIGGER execution_audit_no_update
       BEFORE UPDATE ON execution_audit
       BEGIN SELECT RAISE(ABORT, 'append-only audit'); END""",
    """CREATE TRIGGER execution_audit_no_delete
       BEFORE DELETE ON execution_audit
       BEGIN SELECT RAISE(ABORT, 'append-only audit'); END""",
)


def document(record):
    return json.dumps(
        record.to_dict(), ensure_ascii=False, sort_keys=True,
        separators=(",", ":"), allow_nan=False,
    )


class ExecutionLedger:
    def __init__(self, root):
        self.root = protected_root(root)
        self.path = self.root / "execution.sqlite"
        self._identity = None
        with self._locked(exclusive=True):
            self._create_file()
            connection = self._connect()
            try:
                connection.execute("BEGIN IMMEDIATE")
                application = connection.execute("PRAGMA application_id").fetchone()[0]
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                if application == 0 and version == 0:
                    existing = connection.execute(
                        "SELECT name FROM sqlite_master "
                        "WHERE name NOT LIKE 'sqlite_%'"
                    ).fetchall()
                    require(not existing, "database_identity")
                    for statement in _SCHEMA:
                        connection.execute(statement)
                    connection.execute(
                        "INSERT INTO execution_meta(key, value) VALUES('clock', 0)"
                    )
                    connection.execute("PRAGMA application_id = %d" % APPLICATION_ID)
                    connection.execute("PRAGMA user_version = %d" % SCHEMA_VERSION)
                else:
                    require(application == APPLICATION_ID, "database_identity")
                    require(version == SCHEMA_VERSION, "migration_required")
                connection.commit()
                self._validate_connection(connection)
            except BaseException:
                connection.rollback()
                raise
            finally:
                connection.close()
                self._check_identity()

    @contextmanager
    def _locked(self, *, exclusive=False):
        with ExitStack() as stack:
            try:
                protected_root(self.root)
                manager = (
                    control_lock.exclusive(self.root)
                    if exclusive
                    else control_lock.shared(self.root, refusal=ExecutionDenied)
                )
                stack.enter_context(manager)
            except ExecutionDenied:
                raise
            except Exception:
                raise ExecutionDenied("execution_lock_unavailable") from None
            protected_root(self.root)
            yield

    def _create_file(self):
        try:
            fd = os.open(
                self.path,
                os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                0o600,
            )
        except FileExistsError:
            pass
        else:
            os.fsync(fd)
            os.close(fd)
            directory = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        info = private_file_info(self.path)
        self._identity = (info.st_dev, info.st_ino)

    def _check_identity(self):
        info = private_file_info(self.path)
        require(
            (info.st_dev, info.st_ino) == self._identity,
            "database_identity",
        )
        for suffix in ("-journal", "-wal", "-shm"):
            sidecar = self.path.with_name(self.path.name + suffix)
            if os.path.lexists(sidecar):
                private_file_info(sidecar)

    def _connect(self):
        try:
            self._check_identity()
            connection = sqlite3.connect(
                str(self.path), timeout=2.0, isolation_level=None,
            )
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA busy_timeout = 2000")
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("PRAGMA trusted_schema = OFF")
            connection.execute("PRAGMA synchronous = FULL")
            mode = connection.execute("PRAGMA journal_mode = DELETE").fetchone()[0]
            require(mode.lower() == "delete", "database_settings")
            require(
                connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1,
                "database_settings",
            )
            self._check_identity()
            return connection
        except ExecutionDenied:
            if "connection" in locals():
                connection.close()
            raise
        except (sqlite3.Error, OSError):
            if "connection" in locals():
                connection.close()
            raise ExecutionDenied("ledger_unavailable") from None

    @staticmethod
    def _validate_connection(connection):
        require(
            connection.execute("PRAGMA application_id").fetchone()[0] == APPLICATION_ID,
            "database_identity",
        )
        require(
            connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION,
            "migration_required",
        )
        require(
            connection.execute("PRAGMA quick_check").fetchone()[0] == "ok",
            "ledger_corrupt",
        )
        require(not connection.execute("PRAGMA foreign_key_check").fetchall(),
                "ledger_corrupt")
        expected = {
            "execution_meta", "execution_actions", "execution_grants",
            "action_intents", "execution_grant_uses", "execution_receipts",
            "execution_audit",
        }
        found = {
            row[0] for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        require(expected <= found, "migration_required")

    @contextmanager
    def transaction(self, *, exclusive=False):
        with self._locked(exclusive=exclusive):
            connection = self._connect()
            try:
                connection.execute("BEGIN IMMEDIATE")
                self._validate_connection(connection)
                yield connection
                self._check_identity()
                connection.commit()
            except ExecutionDenied:
                connection.rollback()
                raise
            except sqlite3.Error:
                connection.rollback()
                raise ExecutionDenied("ledger_unavailable") from None
            except BaseException:
                connection.rollback()
                raise
            finally:
                connection.close()

    @staticmethod
    def check_clock(connection, now):
        integer(now, 1)
        row = connection.execute(
            "SELECT value FROM execution_meta WHERE key='clock'"
        ).fetchone()
        require(row is not None and now >= row[0], "clock_anomaly")
        connection.execute(
            "UPDATE execution_meta SET value=? WHERE key='clock'", (now,),
        )

    @staticmethod
    def audit(connection, now, operation, action_id, code):
        connection.execute(
            "INSERT INTO execution_audit(at,operation,action_id,code) "
            "VALUES(?,?,?,?)",
            (now, operation, action_id, code),
        )

    @staticmethod
    def put_action(connection, action, owner_session):
        require(type(action) is ActionSpec)
        connection.execute(
            "INSERT INTO execution_actions("
            "action_id,action_digest,owner_session,request_id,task_id,"
            "attempt_id,step_id,document) VALUES(?,?,?,?,?,?,?,?)",
            (
                action.action_id, action.digest, owner_session, action.request_id,
                action.task_id, action.attempt_id, action.step_id, document(action),
            ),
        )

    @staticmethod
    def action(connection, action_id):
        row = connection.execute(
            "SELECT * FROM execution_actions WHERE action_id=?", (action_id,),
        ).fetchone()
        require(row is not None, "action_missing")
        action = ActionSpec.from_dict(strict_json(row["document"]))
        require(
            action.action_id == row["action_id"]
            and action.digest == row["action_digest"]
            and action.request_id == row["request_id"]
            and action.task_id == row["task_id"]
            and action.attempt_id == row["attempt_id"]
            and action.step_id == row["step_id"],
            "action_corrupt",
        )
        return action, row["owner_session"]

    @staticmethod
    def put_grant(connection, grant):
        require(type(grant) is ExecutionGrant)
        connection.execute(
            "INSERT INTO execution_grants("
            "grant_id,action_id,action_digest,policy_digest,owner_session,"
            "issued_at,expires_at,use_limit,document) VALUES(?,?,?,?,?,?,?,?,?)",
            (
                grant.grant_id, grant.action_id, grant.action_digest,
                grant.policy_digest, grant.owner_session, grant.issued_at,
                grant.expires_at, grant.use_limit, document(grant),
            ),
        )

    @staticmethod
    def grant(connection, action_id):
        row = connection.execute(
            "SELECT * FROM execution_grants WHERE action_id=?", (action_id,),
        ).fetchone()
        require(row is not None, "grant_missing")
        grant = ExecutionGrant.from_dict(strict_json(row["document"]))
        for field in (
            "grant_id", "action_id", "action_digest", "policy_digest",
            "owner_session", "issued_at", "expires_at", "use_limit",
        ):
            require(getattr(grant, field) == row[field], "grant_corrupt")
        return grant, row["revoked_at"]

    @staticmethod
    def consume(connection, grant, *, intent_id, token_hash, now, launch_expires_at):
        """The caller validates current policy/bindings in this transaction."""
        require(
            connection.execute(
                "SELECT 1 FROM execution_grant_uses WHERE grant_id=?",
                (grant.grant_id,),
            ).fetchone() is None,
            "grant_consumed",
        )
        connection.execute(
            "INSERT INTO action_intents("
            "intent_id,action_id,grant_id,owner_session,action_digest,token_hash,"
            "claimed_at,launch_expires_at,state) VALUES(?,?,?,?,?,?,?,?,?)",
            (
                intent_id, grant.action_id, grant.grant_id, grant.owner_session,
                grant.action_digest, token_hash, now, launch_expires_at, "uncertain",
            ),
        )
        connection.execute(
            "INSERT INTO execution_grant_uses(grant_id,intent_id,used_at) "
            "VALUES(?,?,?)",
            (grant.grant_id, intent_id, now),
        )

    def unresolved(self):
        with self.transaction() as connection:
            return [
                dict(row) for row in connection.execute(
                    "SELECT intent_id,action_id,claimed_at,state "
                    "FROM action_intents "
                    "WHERE state IN ('uncertain','launch_checked') "
                    "ORDER BY claimed_at,intent_id"
                )
            ]
