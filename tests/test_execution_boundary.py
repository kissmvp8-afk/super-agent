import hashlib
import hmac
import json
import os
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from super_agent.execution_boundary import ExecutionBoundary, PrivateSession
from super_agent.execution_contracts import (
    ActionSpec, CapabilityEvidence, ExecutionDenied, ExecutorProfile,
    canonical_execution_bytes, execution_digest,
)
from super_agent.execution_ledger import ExecutionLedger

KEY = b"synthetic-session-key-for-tests!"


def sign_message(key, session_id, sequence, operation, payload):
    signed = {
        "session_id": session_id, "sequence": sequence, "operation": operation,
        "payload_digest": execution_digest("message", payload),
    }
    return {
        "sequence": sequence, "operation": operation, "payload": payload,
        "mac": hmac.new(
            key,
            b"super-agent/execution-session/v1\0" + canonical_execution_bytes(signed),
            hashlib.sha256,
        ).hexdigest(),
    }


class PrivateSessionTests(unittest.TestCase):
    def test_key_must_be_exactly_32_bytes(self):
        self.assertEqual(len(KEY), 32)
        for key in (None, "", b"", b"x" * 31, b"x" * 33, bytearray(KEY)):
            with self.subTest(key_type=type(key).__name__):
                with self.assertRaisesRegex(ExecutionDenied, "^invalid_session$"):
                    PrivateSession(key)

    def test_authenticated_message_and_replay_denial(self):
        session = PrivateSession(KEY)
        payload = {"action_id": "action:one"}
        envelope = sign_message(KEY, session.session_id, 1, "execution.admit", payload)
        self.assertEqual(session.verify(envelope), ("execution.admit", payload))
        with self.assertRaisesRegex(ExecutionDenied, "^session_sequence$"):
            session.verify(envelope)

    def test_failed_mac_does_not_advance_sequence(self):
        session = PrivateSession(KEY)
        envelope = sign_message(
            KEY, session.session_id, 1, "execution.admit", {"action_id": "action:one"},
        )
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(dict(envelope, payload={"action_id": "action:two"}))
        self.assertEqual(session.verify(envelope)[0], "execution.admit")

    def test_wrong_session_and_out_of_order_messages_are_denied(self):
        session = PrivateSession(KEY)
        other = PrivateSession(KEY)
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(sign_message(KEY, other.session_id, 1, "execution.admit", {}))
        with self.assertRaisesRegex(ExecutionDenied, "^session_sequence$"):
            session.verify(sign_message(KEY, session.session_id, 2, "execution.admit", {}))

    def test_plain_json_and_extra_fields_are_not_authority(self):
        session = PrivateSession(KEY)
        with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_message$"):
            session.verify({"operation": "execution.claim", "payload": {}})
        envelope = sign_message(KEY, session.session_id, 1, "execution.admit", {})
        envelope["trusted"] = True
        with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_message$"):
            session.verify(envelope)

    @unittest.skipUnless(os.name == "posix", "FIFO descriptors require POSIX")
    def test_from_pipe_reads_key_and_closes_descriptor(self):
        read_fd, write_fd = os.pipe()
        try:
            self.assertEqual(os.write(write_fd, KEY), 32)
        finally:
            os.close(write_fd)
        session = PrivateSession.from_pipe(read_fd)
        with self.assertRaises(OSError):
            os.fstat(read_fd)
        self.assertEqual(session.verify(sign_message(
            KEY, session.session_id, 1, "execution.admit", {},
        )), ("execution.admit", {}))

    @unittest.skipUnless(os.name == "posix", "FIFO descriptors require POSIX")
    def test_short_pipe_and_regular_file_are_rejected_and_closed(self):
        read_fd, write_fd = os.pipe()
        try:
            os.write(write_fd, b"short")
        finally:
            os.close(write_fd)
        with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_pipe$"):
            PrivateSession.from_pipe(read_fd)
        with self.assertRaises(OSError):
            os.fstat(read_fd)
        with tempfile.TemporaryFile() as stream:
            duplicate = os.dup(stream.fileno())
            with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_pipe$"):
                PrivateSession.from_pipe(duplicate)
            with self.assertRaises(OSError):
                os.fstat(duplicate)


@unittest.skipUnless(os.name == "posix", "protected storage requires POSIX")
class ExecutionBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.program = self.root / "codex-test"
        self.program.write_bytes(b"synthetic executable; never run\n")
        self.program.chmod(0o700)
        capability = CapabilityEvidence(
            "filesystem.write", "enforced", "a" * 64, 1000000, sys.platform,
        )
        # Synthetic test-only opt-in; the executable is never launched.
        self.profile = ExecutorProfile(
            schema_version=1, profile_id="codex-test", provider="codex",
            model="test-model", enabled=True, executable_path=str(self.program),
            executable_sha256=hashlib.sha256(self.program.read_bytes()).hexdigest(),
            declared_version="test-v1", verified_version="test-v1",
            argv_template_id="codex.workspace-write.v1", argv=("exec", "-"),
            environment_names=("PATH",), environment_policy="minimal-v1",
            cwd_rule="bound-workspace", timeout_ms=60000, output_limit_bytes=4096,
            retry_limit=0, stop_policy="process-group-best-effort",
            platform=sys.platform, capabilities=(capability,),
            verification_expires_at_ms=1000000,
        )
        self.action = ActionSpec(
            schema_version=1, action_id="action:one", requester_ref="local:user",
            request_id="request:one", task_id="task:one", attempt_id="attempt:one",
            step_id="step:one", kind="write", outline_version=1,
            outline_digest="1" * 64, approval_ref="approval:one",
            workspace_id="workspace:one", workspace_baseline_digest="2" * 64,
            input_artifact_digest="3" * 64, profile_digest=self.profile.digest,
            argv_template_id=self.profile.argv_template_id,
            requested_capabilities=("filesystem.write",),
            expected_output_class="text", credential_ref=None,
            provider=self.profile.provider, model=self.profile.model,
            profile_id=self.profile.profile_id,
        )
        self.policy = {
            "schema_version": 1, "version": 1, "execution": {"enabled": True},
            "allowed_profiles": [self.profile.digest], "maximum_grant_seconds": 120,
        }
        self.write_policy()
        self.now = 100
        self.sequence = 0
        self.session = PrivateSession(KEY)
        self.ledger = ExecutionLedger(self.root)
        self.boundary = ExecutionBoundary(
            self.ledger, session=self.session,
            profiles={self.profile.digest: self.profile},
            binding_resolver=lambda action: action, code_gate=True,
            clock=lambda: self.now,
        )
        self.boundary.register_action(self.action)

    def write_policy(self):
        path = self.root / "execution-control.json"
        path.write_text(json.dumps(self.policy), encoding="utf-8")
        path.chmod(0o600)

    def call(self, operation, payload=None):
        self.sequence += 1
        if payload is None:
            payload = {"action_id": self.action.action_id}
        return self.boundary.handle(sign_message(
            KEY, self.session.session_id, self.sequence,
            "execution." + operation, payload,
        ))

    def prepare(self):
        return self.call("prepare_confirmation")

    def issue(self):
        prepared = self.prepare()
        return self.call("issue_grant", {
            "action_id": self.action.action_id,
            "challenge": prepared["challenge"], "confirmed": True,
        })

    def claim(self):
        self.issue()
        return self.call("claim")

    def launch(self):
        claimed = self.claim()
        self.call("launch_check", {
            "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
        })
        return claimed

    def intent(self):
        with self.ledger.transaction() as connection:
            row = connection.execute(
                "SELECT * FROM action_intents WHERE action_id=?",
                (self.action.action_id,),
            ).fetchone()
        return dict(row) if row else None

    def receipt(self, outcome, evidence_digest=None):
        return self.call("receipt", {
            "action_id": self.action.action_id, "outcome": outcome,
            "evidence_digest": evidence_digest,
        })

    def test_session_and_code_gate_default_to_denial(self):
        boundary = ExecutionBoundary(self.ledger)
        with self.assertRaisesRegex(ExecutionDenied, "^session_required$"):
            boundary.handle({})
        with self.assertRaisesRegex(ExecutionDenied, "^session_required$"):
            boundary.register_action(self.action)
        self.boundary = ExecutionBoundary(
            self.ledger, session=self.session,
            profiles={self.profile.digest: self.profile},
            binding_resolver=lambda action: action, clock=lambda: self.now,
        )
        self.assertIs(self.boundary.code_gate, False)
        with self.assertRaisesRegex(ExecutionDenied, "^code_gate_disabled$"):
            self.prepare()

    def test_confirmation_discloses_frozen_scope_without_granting(self):
        prepared = self.prepare()
        self.assertEqual(prepared["scope"], "one_action_one_use")
        self.assertEqual(prepared["action"], self.action.to_dict())
        self.assertEqual(prepared["action_digest"], self.action.digest)
        self.assertEqual(prepared["profile"], self.profile.to_dict())
        self.assertEqual(prepared["expires_at"], 160)
        self.assertEqual(prepared["grant_seconds"], 120)
        self.assertEqual(len(prepared["challenge"]), 64)
        with self.assertRaisesRegex(ExecutionDenied, "^grant_missing$"):
            self.call("admit")

    def test_declined_challenge_is_consumed(self):
        prepared = self.prepare()
        payload = {
            "action_id": self.action.action_id,
            "challenge": prepared["challenge"], "confirmed": False,
        }
        with self.assertRaisesRegex(ExecutionDenied, "^confirmation_declined$"):
            self.call("issue_grant", payload)
        payload["confirmed"] = True
        with self.assertRaisesRegex(ExecutionDenied, "^challenge_missing$"):
            self.call("issue_grant", payload)

    def test_new_confirmation_invalidates_old_challenge(self):
        first, second = self.prepare(), self.prepare()
        self.assertNotEqual(first["challenge"], second["challenge"])
        with self.assertRaisesRegex(ExecutionDenied, "^challenge_missing$"):
            self.call("issue_grant", {
                "action_id": self.action.action_id,
                "challenge": first["challenge"], "confirmed": True,
            })

    def test_confirmation_expires_at_deadline(self):
        prepared = self.prepare()
        self.now = prepared["expires_at"]
        with self.assertRaisesRegex(ExecutionDenied, "^challenge_expired$"):
            self.call("issue_grant", {
                "action_id": self.action.action_id,
                "challenge": prepared["challenge"], "confirmed": True,
            })

    def test_policy_change_invalidates_confirmation(self):
        prepared = self.prepare()
        self.policy["version"] = 2
        self.write_policy()
        with self.assertRaisesRegex(ExecutionDenied, "^policy_changed$"):
            self.call("issue_grant", {
                "action_id": self.action.action_id,
                "challenge": prepared["challenge"], "confirmed": True,
            })

    def test_admission_is_not_launch_authority_or_consumption(self):
        issued = self.issue()
        self.assertEqual(issued["expires_at"], 220)
        for _ in range(2):
            self.assertEqual(self.call("admit"),
                             {"admitted": True, "launch_allowed": False})
        self.assertIsNone(self.intent())
        claimed = self.call("claim")
        self.assertNotIn("launch_allowed", claimed)
        self.assertEqual(claimed["expires_at"], 115)
        self.assertEqual(self.intent()["state"], "uncertain")
        self.assertEqual(self.intent()["token_hash"], hashlib.sha256(
            claimed["launch_token"].encode("ascii")
        ).hexdigest())
        self.assertNotEqual(self.intent()["token_hash"], claimed["launch_token"])
        for operation in ("claim", "admit"):
            with self.subTest(operation=operation):
                with self.assertRaisesRegex(ExecutionDenied, "^grant_consumed$"):
                    self.call(operation)

    def test_launch_check_consumes_token_exactly_once(self):
        claimed = self.claim()
        payload = {
            "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
        }
        self.assertEqual(self.call("launch_check", payload), {
            "launch_allowed": True, "action_id": self.action.action_id,
            "action_digest": self.action.digest,
        })
        self.assertEqual(self.intent()["state"], "launch_checked")
        self.assertIsNone(self.intent()["token_hash"])
        with self.assertRaisesRegex(ExecutionDenied, "^launch_authority_consumed$"):
            self.call("launch_check", payload)
        self.assertEqual(self.intent()["state"], "launch_checked")

    def test_wrong_launch_token_does_not_destroy_correct_authority(self):
        claimed = self.claim()
        wrong = "0" * 64 if claimed["launch_token"] != "0" * 64 else "1" * 64
        with self.assertRaisesRegex(ExecutionDenied, "^launch_authority_invalid$"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": wrong,
            })
        self.assertEqual(self.intent()["state"], "uncertain")
        self.assertIsNotNone(self.intent()["token_hash"])
        self.assertTrue(self.call("launch_check", {
            "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
        })["launch_allowed"])

    def test_expired_owned_launch_token_is_recorded_not_started(self):
        claimed = self.claim()
        self.now = claimed["expires_at"]
        with self.assertRaisesRegex(ExecutionDenied, "^launch_authority_expired$"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
            })
        self.assertEqual(self.intent()["state"], "not_started")
        self.assertEqual(self.intent()["final_code"], "launch_authority_expired")
        self.assertIsNone(self.intent()["token_hash"])
        self.assertEqual(self.ledger.unresolved(), [])

    def test_revocation_is_idempotent_and_prevents_launch(self):
        claimed = self.claim()
        self.assertEqual(self.call("revoke"), {"revoked": True})
        self.assertEqual(self.call("revoke"), {"revoked": True})
        with self.assertRaisesRegex(ExecutionDenied, "^grant_revoked$"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
            })
        self.assertEqual(self.intent()["state"], "not_started")

    def test_grant_expires_at_deadline(self):
        issued = self.issue()
        self.now = issued["expires_at"]
        with self.assertRaisesRegex(ExecutionDenied, "^grant_expired$"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_current_policy_is_rechecked_at_claim(self):
        self.issue()
        self.policy["version"] = 2
        self.write_policy()
        with self.assertRaisesRegex(ExecutionDenied, "^policy_changed$"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_bindings_are_rechecked_before_launch(self):
        claimed = self.claim()
        self.boundary.binding_resolver = lambda action: replace(
            action, workspace_baseline_digest="9" * 64,
        )
        with self.assertRaisesRegex(ExecutionDenied, "^bindings_changed$"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
            })
        self.assertEqual(self.intent()["state"], "not_started")

    def test_executable_mutation_prevents_claim(self):
        self.issue()
        self.program.write_bytes(b"changed; still never executed\n")
        with self.assertRaisesRegex(ExecutionDenied, "^executable_changed$"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_missing_or_failing_binding_resolver_denies_safely(self):
        self.boundary.binding_resolver = None
        with self.assertRaisesRegex(ExecutionDenied, "^bindings_unavailable$"):
            self.prepare()

        def failing_resolver(action):
            raise RuntimeError("synthetic secret must not escape")

        self.boundary.binding_resolver = failing_resolver
        with self.assertRaisesRegex(ExecutionDenied, "^bindings_unavailable$"):
            self.prepare()

    def test_new_backend_session_cannot_use_old_action(self):
        self.issue()
        self.session = PrivateSession(KEY)
        self.sequence = 0
        self.boundary = ExecutionBoundary(
            ExecutionLedger(self.root), session=self.session,
            profiles={self.profile.digest: self.profile},
            binding_resolver=lambda action: action, code_gate=True,
            clock=lambda: self.now,
        )
        with self.assertRaisesRegex(ExecutionDenied, "^owner_mismatch$"):
            self.call("claim")

    def test_authenticated_extra_fields_are_denied_and_audited(self):
        with self.assertRaisesRegex(ExecutionDenied, "^invalid_message$"):
            self.call("prepare_confirmation", {
                "action_id": self.action.action_id, "approved": True,
            })
        with self.ledger.transaction() as connection:
            row = connection.execute(
                "SELECT operation,code FROM execution_audit ORDER BY audit_no DESC LIMIT 1"
            ).fetchone()
        self.assertEqual(tuple(row), ("execution.prepare_confirmation", "invalid_message"))
        self.assertEqual(self.boundary._challenges, {})

    def test_clock_rollback_denies_without_consuming_grant(self):
        self.issue()
        self.now = 99
        with self.assertRaisesRegex(ExecutionDenied, "^clock_anomaly$"):
            self.call("claim")
        self.now = 100
        self.assertIn("launch_token", self.call("claim"))

    def test_success_requires_evidence_and_launch_check(self):
        self.claim()
        with self.assertRaisesRegex(ExecutionDenied, "^evidence_required$"):
            self.receipt("succeeded")
        with self.assertRaisesRegex(ExecutionDenied, "^launch_not_checked$"):
            self.receipt("succeeded", "e" * 64)
        self.assertEqual(self.intent()["state"], "uncertain")

    def test_verified_success_completes_intent_and_cannot_be_repeated(self):
        self.launch()
        observed = []

        def verify(digest):
            observed.append(digest)
            return {
                "action_id": self.action.action_id, "verified": True, "truncated": False,
            }

        self.boundary.evidence_verifier = verify
        result = self.receipt("succeeded", "e" * 64)
        self.assertEqual(result["outcome"], "succeeded")
        self.assertEqual(len(result["receipt_digest"]), 64)
        self.assertEqual(observed, ["e" * 64])
        self.assertEqual(self.intent()["state"], "completed")
        self.assertEqual(self.ledger.unresolved(), [])
        with self.assertRaisesRegex(ExecutionDenied, "^receipt_exists$"):
            self.receipt("succeeded", "e" * 64)

    def test_missing_mismatched_and_truncated_evidence_fail_closed(self):
        self.launch()
        with self.assertRaisesRegex(ExecutionDenied, "^evidence_unavailable$"):
            self.receipt("succeeded", "e" * 64)
        for evidence, code in (
            ({"action_id": "action:other", "verified": True}, "evidence_mismatch"),
            ({"action_id": self.action.action_id, "verified": False}, "evidence_invalid"),
            ({"action_id": self.action.action_id, "verified": True, "truncated": True},
             "evidence_truncated"),
        ):
            with self.subTest(code=code):
                self.boundary.evidence_verifier = lambda digest, saved=evidence: saved
                with self.assertRaisesRegex(ExecutionDenied, "^" + code + "$"):
                    self.receipt("succeeded", "e" * 64)
        self.assertEqual(self.intent()["state"], "launch_checked")
        self.assertEqual(self.receipt("truncated", "e" * 64)["outcome"], "truncated")
        self.assertEqual(self.intent()["state"], "completed")

    def test_not_started_receipt_clears_unspent_token(self):
        self.claim()
        self.assertEqual(self.receipt("not_started")["outcome"], "not_started")
        self.assertEqual(self.intent()["state"], "not_started")
        self.assertIsNone(self.intent()["token_hash"])
        self.assertEqual(self.ledger.unresolved(), [])

    def test_not_started_after_launch_check_is_ambiguous(self):
        self.launch()
        with self.assertRaisesRegex(ExecutionDenied, "^outcome_ambiguous$"):
            self.receipt("not_started")
        self.assertEqual(self.intent()["state"], "launch_checked")

    def test_uncertain_receipt_remains_unresolved_after_reopen(self):
        self.claim()
        self.assertEqual(self.receipt("uncertain")["outcome"], "uncertain")
        self.assertIsNone(self.intent()["token_hash"])
        unresolved = ExecutionLedger(self.root).unresolved()
        self.assertEqual(len(unresolved), 1)
        self.assertEqual(unresolved[0]["action_id"], self.action.action_id)
        self.assertEqual(unresolved[0]["state"], "uncertain")
        with self.assertRaisesRegex(ExecutionDenied, "^grant_consumed$"):
            self.call("claim")


if __name__ == "__main__":
    unittest.main()
