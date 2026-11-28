import hashlib
import os
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from super_agent.execution_contracts import (
    ActionSpec, ExecutionDenied, ExecutionGrant,
)
from super_agent.execution_ledger import (
    APPLICATION_ID, SCHEMA_VERSION, ExecutionLedger,
)


def make_action():
    return ActionSpec(
        schema_version=1, action_id="action:one", requester_ref="local:user",
        request_id="request:one", task_id="task:one", attempt_id="attempt:one",
        step_id="step:one", kind="write", outline_version=1,
        outline_digest="1" * 64, approval_ref="approval:one",
        workspace_id="workspace:one", workspace_baseline_digest="2" * 64,
        input_artifact_digest="3" * 64, profile_digest="4" * 64,
        argv_template_id="codex.workspace-write.v1",
        requested_capabilities=(), expected_output_class="text",
        credential_ref=None, provider="codex", model="test-model",
        profile_id="codex-test",
    )


def make_grant(action):
    return ExecutionGrant(
        1, "grant:one", action.action_id, action.digest,
        action.profile_digest, "5" * 64, "session:one",
        "local-main:one", 100, 200, 1,
    )


@unittest.skipUnless(os.name == "posix", "protected storage requires POSIX")
class ExecutionLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.ledger = ExecutionLedger(self.root)
        self.action = make_action()
        self.grant = make_grant(self.action)

    def seed(self):
        with self.ledger.transaction(exclusive=True) as connection:
            self.ledger.put_action(connection, self.action, "session:one")
            self.ledger.put_grant(connection, self.grant)

    def consume(self, connection, intent_id="intent:one"):
        self.ledger.consume(
            connection, self.grant, intent_id=intent_id,
            token_hash=hashlib.sha256(intent_id.encode("ascii")).hexdigest(),
            now=100, launch_expires_at=115,
        )

    def test_database_identity_permissions_and_connection_settings(self):
        self.assertEqual(self.ledger.path, self.root / "execution.sqlite")
        self.assertEqual(self.ledger.path.stat().st_mode & 0o777, 0o600)
        with self.ledger.transaction() as connection:
            for pragma, expected in (
                ("application_id", APPLICATION_ID), ("user_version", SCHEMA_VERSION),
                ("foreign_keys", 1), ("journal_mode", "delete"), ("quick_check", "ok"),
            ):
                with self.subTest(pragma=pragma):
                    self.assertEqual(
                        connection.execute("PRAGMA " + pragma).fetchone()[0],
                        expected,
                    )
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_action_and_grant_round_trip_survive_reopen(self):
        self.seed()
        reopened = ExecutionLedger(self.root)
        with reopened.transaction() as connection:
            action, owner = reopened.action(connection, self.action.action_id)
            grant, revoked = reopened.grant(connection, self.action.action_id)
        self.assertEqual(action, self.action)
        self.assertEqual(owner, "session:one")
        self.assertEqual(grant, self.grant)
        self.assertEqual(grant.executor_profile_digest, action.profile_digest)
        self.assertIsNone(revoked)

    def test_missing_records_are_classified(self):
        for method, code in (
            (self.ledger.action, "action_missing"),
            (self.ledger.grant, "grant_missing"),
        ):
            with self.subTest(code=code):
                with self.assertRaisesRegex(ExecutionDenied, "^" + code + "$"):
                    with self.ledger.transaction() as connection:
                        method(connection, "action:missing")

    def test_action_and_step_uniqueness(self):
        self.seed()
        for action in (self.action, replace(self.action, action_id="action:two")):
            with self.subTest(action_id=action.action_id):
                with self.assertRaisesRegex(ExecutionDenied, "^ledger_unavailable$"):
                    with self.ledger.transaction() as connection:
                        self.ledger.put_action(connection, action, "session:one")
        with self.ledger.transaction() as connection:
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM execution_actions"
            ).fetchone()[0], 1)

    def test_only_one_grant_per_action(self):
        self.seed()
        with self.assertRaisesRegex(ExecutionDenied, "^ledger_unavailable$"):
            with self.ledger.transaction() as connection:
                self.ledger.put_grant(connection, replace(self.grant, grant_id="grant:two"))

    def test_action_and_grant_immutability(self):
        self.seed()
        for sql, parameters in (
            ("UPDATE execution_actions SET owner_session=? WHERE action_id=?",
             ("session:other", self.action.action_id)),
            ("DELETE FROM execution_actions WHERE action_id=?", (self.action.action_id,)),
            ("UPDATE execution_grants SET expires_at=? WHERE grant_id=?",
             (201, self.grant.grant_id)),
            ("DELETE FROM execution_grants WHERE grant_id=?", (self.grant.grant_id,)),
        ):
            with self.subTest(sql=sql):
                with self.assertRaisesRegex(ExecutionDenied, "^ledger_unavailable$"):
                    with self.ledger.transaction() as connection:
                        connection.execute(sql, parameters)
        with self.ledger.transaction() as connection:
            self.assertEqual(self.ledger.action(connection, self.action.action_id)[0],
                             self.action)
            self.assertEqual(self.ledger.grant(connection, self.action.action_id)[0],
                             self.grant)

    def test_revocation_is_permitted_once_and_cannot_be_undone(self):
        self.seed()
        with self.ledger.transaction(exclusive=True) as connection:
            connection.execute(
                "UPDATE execution_grants SET revoked_at=? WHERE grant_id=?",
                (110, self.grant.grant_id),
            )
        with self.ledger.transaction() as connection:
            self.assertEqual(self.ledger.grant(connection, self.action.action_id)[1], 110)
        for value in (None, 120):
            with self.subTest(value=value):
                with self.assertRaisesRegex(ExecutionDenied, "^ledger_unavailable$"):
                    with self.ledger.transaction() as connection:
                        connection.execute(
                            "UPDATE execution_grants SET revoked_at=? WHERE grant_id=?",
                            (value, self.grant.grant_id),
                        )

    def test_transaction_rolls_back_actions_and_clock(self):
        with self.assertRaisesRegex(ExecutionDenied, "^test_denied$"):
            with self.ledger.transaction() as connection:
                self.ledger.check_clock(connection, 100)
                self.ledger.put_action(connection, self.action, "session:one")
                raise ExecutionDenied("test_denied")
        with self.ledger.transaction() as connection:
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM execution_actions"
            ).fetchone()[0], 0)
            self.assertEqual(connection.execute(
                "SELECT value FROM execution_meta WHERE key='clock'"
            ).fetchone()[0], 0)

    def test_non_sqlite_exception_rolls_back(self):
        with self.assertRaisesRegex(RuntimeError, "^synthetic failure$"):
            with self.ledger.transaction() as connection:
                self.ledger.put_action(connection, self.action, "session:one")
                raise RuntimeError("synthetic failure")
        with self.ledger.transaction() as connection:
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM execution_actions"
            ).fetchone()[0], 0)

    def test_clock_is_monotonic_and_equal_values_are_allowed(self):
        with self.ledger.transaction() as connection:
            self.ledger.check_clock(connection, 100)
            self.ledger.check_clock(connection, 100)
        with self.assertRaisesRegex(ExecutionDenied, "^clock_anomaly$"):
            with self.ledger.transaction() as connection:
                self.ledger.check_clock(connection, 99)
        with self.ledger.transaction() as connection:
            self.ledger.check_clock(connection, 101)

    def test_audit_is_append_only(self):
        with self.ledger.transaction() as connection:
            self.ledger.audit(connection, 100, "execution.claim", self.action.action_id,
                              "accepted")
        for sql in (
            "UPDATE execution_audit SET code='changed'", "DELETE FROM execution_audit",
        ):
            with self.subTest(sql=sql):
                with self.assertRaisesRegex(ExecutionDenied, "^ledger_unavailable$"):
                    with self.ledger.transaction() as connection:
                        connection.execute(sql)
        with self.ledger.transaction() as connection:
            rows = connection.execute(
                "SELECT at,operation,action_id,code FROM execution_audit"
            ).fetchall()
        self.assertEqual([tuple(row) for row in rows], [
            (100, "execution.claim", self.action.action_id, "accepted"),
        ])

    def test_consumption_is_one_use_and_persists_uncertainty(self):
        self.seed()
        with self.ledger.transaction() as connection:
            self.consume(connection)
        with self.assertRaisesRegex(ExecutionDenied, "^grant_consumed$"):
            with self.ledger.transaction() as connection:
                self.consume(connection, "intent:two")
        reopened = ExecutionLedger(self.root)
        self.assertEqual(reopened.unresolved(), [{
            "intent_id": "intent:one", "action_id": self.action.action_id,
            "claimed_at": 100, "state": "uncertain",
        }])
        with reopened.transaction() as connection:
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM execution_grant_uses"
            ).fetchone()[0], 1)

    def test_failed_consumption_transaction_does_not_spend_grant(self):
        self.seed()
        with self.assertRaisesRegex(ExecutionDenied, "^test_denied$"):
            with self.ledger.transaction() as connection:
                self.consume(connection)
                raise ExecutionDenied("test_denied")
        self.assertEqual(self.ledger.unresolved(), [])
        with self.ledger.transaction() as connection:
            self.consume(connection, "intent:retry-after-rollback")
        self.assertEqual(len(self.ledger.unresolved()), 1)

    def test_concurrent_connections_only_consume_once(self):
        self.seed()
        other = ExecutionLedger(self.root)
        barrier = threading.Barrier(2)

        def claim(ledger, number):
            barrier.wait(timeout=10)
            try:
                with ledger.transaction() as connection:
                    ledger.consume(
                        connection, self.grant, intent_id="intent:race-%d" % number,
                        token_hash=hashlib.sha256(str(number).encode("ascii")).hexdigest(),
                        now=100, launch_expires_at=115,
                    )
                return "accepted"
            except ExecutionDenied as error:
                return error.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(claim, ledger, number)
                for number, ledger in enumerate((self.ledger, other))
            ]
            outcomes = [future.result(timeout=20) for future in futures]
        self.assertCountEqual(outcomes, ["accepted", "grant_consumed"])
        self.assertEqual(len(self.ledger.unresolved()), 1)

    def test_unresolved_includes_launch_checked_but_not_final_states(self):
        self.seed()
        with self.ledger.transaction() as connection:
            self.consume(connection)
        for state, count in (("launch_checked", 1), ("not_started", 0), ("completed", 0)):
            with self.subTest(state=state):
                with self.ledger.transaction() as connection:
                    connection.execute(
                        "UPDATE action_intents SET state=? WHERE intent_id=?",
                        (state, "intent:one"),
                    )
                self.assertEqual(len(self.ledger.unresolved()), count)

    def test_replaced_database_inode_is_denied(self):
        displaced = self.root / "displaced.sqlite"
        self.ledger.path.rename(displaced)
        self.ledger.path.write_bytes(displaced.read_bytes())
        self.ledger.path.chmod(0o600)
        with self.assertRaisesRegex(ExecutionDenied, "^database_identity$"):
            with self.ledger.transaction():
                self.fail("replaced database must not be opened")

    def test_insecure_database_permissions_are_denied(self):
        self.ledger.path.chmod(0o644)
        with self.assertRaisesRegex(ExecutionDenied, "^unsafe_permissions$"):
            with self.ledger.transaction():
                self.fail("insecure database must not be opened")

    def test_unrelated_database_is_not_adopted(self):
        other_root = self.root / "unrelated"
        other_root.mkdir(mode=0o700)
        path = other_root / "execution.sqlite"
        connection = sqlite3.connect(str(path))
        try:
            connection.execute("CREATE TABLE unrelated(value TEXT)")
            connection.commit()
        finally:
            connection.close()
        path.chmod(0o600)
        with self.assertRaisesRegex(ExecutionDenied, "^database_identity$"):
            ExecutionLedger(other_root)

    def test_unsupported_schema_version_is_denied(self):
        connection = sqlite3.connect(str(self.ledger.path))
        try:
            connection.execute("PRAGMA user_version = %d" % (SCHEMA_VERSION + 1))
            connection.commit()
        finally:
            connection.close()
        with self.assertRaisesRegex(ExecutionDenied, "^migration_required$"):
            ExecutionLedger(self.root)


if __name__ == "__main__":
    unittest.main()
