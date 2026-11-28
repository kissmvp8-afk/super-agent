import copy
import hashlib
import hmac
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import contextmanager
from dataclasses import FrozenInstanceError, replace
from pathlib import Path
from unittest.mock import Mock, patch

from super_agent.execution_boundary import ExecutionBoundary, PrivateSession
from super_agent.execution_contracts import (
    ActionSpec, CapabilityEvidence, ExecutionDenied, ExecutorProfile,
    canonical_execution_bytes, execution_digest,
)

from super_agent.execution_ledger import ExecutionLedger

KEY = b"synthetic-session-key-for-tests!"
WIRE_ID = "0123456789abcdef0123456789abcdef0123456789abcdef"
REQUEST_PREFIX = b"super-agent/execution-session/v1/request\0"
RESPONSE_PREFIX = b"super-agent/execution-session/v1/response\0"
RESPONSE_KEYS = {
    "session_id", "sequence", "operation", "request_digest",
    "ok", "code", "payload", "payload_digest", "mac",
}
FIXTURE = Path(__file__).parent / "fixtures" / "execution-boundary-v1.json"


def sign_message(key, session_id, sequence, operation, payload):
    signed = {
        "session_id": session_id, "sequence": sequence, "operation": operation,
        "payload_digest": execution_digest("message", payload),
        "payload": payload,
    }
    return dict(signed, mac=hmac.new(
        key, REQUEST_PREFIX + canonical_execution_bytes(signed), hashlib.sha256,
    ).hexdigest())


def assert_response(test, request, response, *, key=KEY, ok=True):
    """Independent verification, without calling PrivateSession.sign_response."""
    test.assertIs(type(response), dict)
    test.assertEqual(set(response), RESPONSE_KEYS)
    for name in ("session_id", "sequence", "operation"):
        test.assertEqual(response[name], request[name])
    test.assertEqual(response["request_digest"], request["payload_digest"])
    test.assertIs(type(response["sequence"]), int)
    test.assertIs(type(response["ok"]), bool)
    test.assertIs(response["ok"], ok)
    test.assertEqual(response["code"], "OK" if ok else "EXECUTION_DENIED")
    test.assertIs(type(response["payload"]), dict)
    if not ok:
        test.assertEqual(response["payload"], {})
    test.assertEqual(
        response["payload_digest"], execution_digest("message", response["payload"]),
    )
    body = {name: value for name, value in response.items() if name != "mac"}
    expected = hmac.new(
        key, RESPONSE_PREFIX + canonical_execution_bytes(body), hashlib.sha256,
    ).hexdigest()
    test.assertEqual(response["mac"], expected)


class PrivateSessionTests(unittest.TestCase):
    def test_key_must_be_exactly_32_bytes(self):
        self.assertEqual(len(KEY), 32)
        for key in (None, "", b"", b"x" * 31, b"x" * 33, bytearray(KEY)):
            with self.subTest(key_type=type(key).__name__):
                with self.assertRaisesRegex(ExecutionDenied, "^invalid_session$"):
                    PrivateSession(key)

    def test_authenticated_message_and_replay_denial(self):
        session = PrivateSession(KEY)
        owner = session.session_id
        self.assertRegex(owner, r"^session:[0-9a-f]{48}$")
        self.assertIsNone(session.bound_session_id)
        payload = {"action_id": "action:one"}
        envelope = sign_message(KEY, WIRE_ID, 1, "execution.admit", payload)
        self.assertEqual(len(envelope), 6)
        operation, verified, context = session.verify(envelope)
        self.assertEqual((operation, verified), ("execution.admit", payload))
        self.assertEqual(session.bound_session_id, WIRE_ID)
        self.assertEqual(session.session_id, owner)
        self.assertEqual(context.payload_digest, envelope["payload_digest"])
        with self.assertRaises(FrozenInstanceError):
            context.sequence = 2
        with self.assertRaisesRegex(ExecutionDenied, "^session_sequence$"):
            session.verify(envelope)
        self.assertTrue(session.failed)
        self.assertEqual(session.bound_session_id, WIRE_ID)

    def test_failed_mac_does_not_advance_sequence(self):
        session = PrivateSession(KEY)
        envelope = sign_message(KEY, WIRE_ID, 1, "execution.admit", {})
        broken = dict(envelope, mac="0" * 64)
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(broken)
        self.assertIsNone(session.bound_session_id)
        self.assertTrue(session.failed)
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(envelope)
        # Only a new session can accept sequence 1; no reset/reopen exists.
        fresh = PrivateSession(KEY)
        self.assertEqual(fresh.verify(envelope)[0], "execution.admit")

    def test_wrong_session_and_out_of_order_messages_are_denied(self):
        for sequence in (1, 3, 2):
            with self.subTest(sequence=sequence):
                session = PrivateSession(KEY)
                session.verify(sign_message(KEY, WIRE_ID, 1, "execution.admit", {}))
                if sequence == 2:
                    session.verify(sign_message(KEY, WIRE_ID, 2, "execution.admit", {}))
                with self.assertRaisesRegex(ExecutionDenied, "^session_sequence$"):
                    session.verify(sign_message(
                        KEY, WIRE_ID, sequence, "execution.admit", {},
                    ))
                self.assertTrue(session.failed)
        session = PrivateSession(KEY)
        session.verify(sign_message(KEY, WIRE_ID, 1, "execution.admit", {}))
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(sign_message(KEY, "f" * 48, 2, "execution.admit", {}))
        self.assertEqual(session.bound_session_id, WIRE_ID)

    def test_first_non_one_sequence_never_binds_and_invalidates(self):
        session = PrivateSession(KEY)
        with self.assertRaisesRegex(ExecutionDenied, "^session_sequence$"):
            session.verify(sign_message(KEY, WIRE_ID, 2, "execution.revoke", {}))
        self.assertIsNone(session.bound_session_id)
        with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
            session.verify(sign_message(KEY, WIRE_ID, 1, "execution.revoke", {}))
        fresh = PrivateSession(KEY)
        fresh.verify(sign_message(KEY, WIRE_ID, 1, "execution.revoke", {}))
        self.assertEqual(fresh.bound_session_id, WIRE_ID)

    def test_plain_json_and_extra_fields_are_not_authority(self):
        valid = sign_message(KEY, WIRE_ID, 1, "execution.admit", {})
        four = {name: valid[name] for name in ("sequence", "operation", "payload", "mac")}
        for envelope in (
            {"operation": "execution.claim", "payload": {}},
            four, dict(valid, trusted=True), dict(valid, id=1),
        ):
            with self.subTest(keys=set(envelope)):
                session = PrivateSession(KEY)
                with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_message$"):
                    session.verify(envelope)
                self.assertTrue(session.failed)
                self.assertIsNone(session.bound_session_id)

    def test_old_prefix_digest_tampering_and_invalid_ids_are_rejected(self):
        valid = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {"action_id": "action:one"})
        body = {name: value for name, value in valid.items() if name != "mac"}
        old = dict(valid, mac=hmac.new(
            KEY, b"super-agent/execution-session/v1\0"
            + canonical_execution_bytes(body), hashlib.sha256,
        ).hexdigest())
        for envelope in (
            old,
            dict(valid, payload_digest="0" * 64),
            dict(valid, payload={"action_id": "action:two"}),
        ):
            session = PrivateSession(KEY)
            with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
                session.verify(envelope)
            self.assertTrue(session.failed)
        for session_id in ("session:" + WIRE_ID, WIRE_ID.upper(), "f" * 47, "g" * 48, None):
            with self.subTest(session_id=session_id):
                session = PrivateSession(KEY)
                with self.assertRaisesRegex(ExecutionDenied, "^invalid_session_message$"):
                    session.verify(dict(valid, session_id=session_id))
                self.assertIsNone(session.bound_session_id)

    def test_type_format_and_canonical_failures_invalidate(self):
        valid = sign_message(KEY, WIRE_ID, 1, "execution.admit", {})
        for changes in (
            {"sequence": True}, {"sequence": 0}, {"sequence": 1.0},
            {"operation": "ordinary"}, {"operation": None},
            {"payload": []}, {"mac": "A" * 64}, {"payload_digest": "f" * 63},
            {"payload": {"nested": 1.5}},
        ):
            with self.subTest(changes=changes):
                session = PrivateSession(KEY)
                with self.assertRaises(ExecutionDenied):
                    session.verify(dict(valid, **changes))
                self.assertTrue(session.failed)
                self.assertIsNone(session.bound_session_id)

    def test_response_context_is_not_reread_from_mutated_request(self):
        session = PrivateSession(KEY)
        request = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        original = copy.deepcopy(request)
        _, _, context = session.verify(request)
        request.update(session_id="f" * 48, sequence=99, payload_digest="0" * 64)
        response = session.sign_response(context, True, "OK", {"revoked": True})
        assert_response(self, original, response)

    def test_response_tampering_is_detected_independently(self):
        session = PrivateSession(KEY)
        request = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        _, _, context = session.verify(request)
        response = session.sign_response(context, True, "OK", {"revoked": True})
        assert_response(self, request, response)
        for changes in (
            {"payload_digest": "0" * 64}, {"request_digest": "0" * 64},
            {"sequence": 2}, {"payload": {"revoked": False}},
            {"mac": "0" * 64}, {"operation": "execution.claim"},
        ):
            with self.subTest(changes=changes):
                with self.assertRaises(AssertionError):
                    assert_response(self, request, dict(response, **changes))

    def test_fixture_envelope_vectors(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        vectors = fixture["envelope_vectors"]
        self.assertEqual(
            [item["name"] for item in vectors],
            ["revoke-success", "revoke-denied", "revoke-tampered-payload"],
        )
        for vector in vectors:
            with self.subTest(name=vector["name"]):
                key = bytes.fromhex(vector["key_hex"])
                self.assertEqual(key, KEY)
                self.assertEqual(vector["request_prefix_utf8"].encode(), REQUEST_PREFIX)
                self.assertEqual(vector["response_prefix_utf8"].encode(), RESPONSE_PREFIX)
                request = vector["request"]
                digest = execution_digest("message", request["payload"])
                if vector["response"] is None:
                    self.assertEqual(vector["expected_code"], "session_authentication")
                    self.assertEqual(digest, vector["actual_payload_digest"])
                    self.assertNotEqual(digest, request["payload_digest"])
                    with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
                        PrivateSession(key).verify(request)
                    continue
                self.assertEqual(digest, request["payload_digest"])
                body = {name: value for name, value in request.items() if name != "mac"}
                self.assertEqual(request["mac"], hmac.new(
                    key, REQUEST_PREFIX + canonical_execution_bytes(body), hashlib.sha256,
                ).hexdigest())
                assert_response(
                    self, request, vector["response"], key=key,
                    ok=vector["name"] == "revoke-success",
                )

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
            KEY, WIRE_ID, 1, "execution.admit", {},
        ))[:2], ("execution.admit", {}))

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
        self.expect_denial = False
        self.last_response = None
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
        request = sign_message(
            KEY, WIRE_ID, self.sequence, "execution." + operation, payload,
        )
        response = self.boundary.handle(request)
        assert_response(self, request, response, ok=not self.expect_denial)
        self.last_response = response
        return response["payload"]

    @contextmanager
    def denied(self, code):
        """Check signed B denial and retain the original internal-code assertion."""
        original = self.boundary._handle_authenticated
        observed = []

        def observe(operation, payload):
            try:
                return original(operation, payload)
            except ExecutionDenied as error:
                observed.append(error.code)
                raise

        self.expect_denial = True
        self.last_response = None
        try:
            with patch.object(self.boundary, "_handle_authenticated", side_effect=observe):
                yield
            self.assertEqual(observed, [code])
            self.assertIsNotNone(self.last_response)
            self.assertIs(self.last_response["ok"], False)
            self.assertEqual(self.last_response["payload"], {})
            self.assertFalse(self.session.failed)
        finally:
            self.expect_denial = False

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
        with self.denied("code_gate_disabled"):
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
        with self.denied("grant_missing"):
            self.call("admit")

    def test_declined_challenge_is_consumed(self):
        prepared = self.prepare()
        payload = {
            "action_id": self.action.action_id,
            "challenge": prepared["challenge"], "confirmed": False,
        }
        with self.denied("confirmation_declined"):
            self.call("issue_grant", payload)
        payload["confirmed"] = True
        with self.denied("challenge_missing"):
            self.call("issue_grant", payload)

    def test_new_confirmation_invalidates_old_challenge(self):
        first, second = self.prepare(), self.prepare()
        self.assertNotEqual(first["challenge"], second["challenge"])
        with self.denied("challenge_missing"):
            self.call("issue_grant", {
                "action_id": self.action.action_id,
                "challenge": first["challenge"], "confirmed": True,
            })

    def test_confirmation_expires_at_deadline(self):
        prepared = self.prepare()
        self.now = prepared["expires_at"]
        with self.denied("challenge_expired"):
            self.call("issue_grant", {
                "action_id": self.action.action_id,
                "challenge": prepared["challenge"], "confirmed": True,
            })

    def test_policy_change_invalidates_confirmation(self):
        prepared = self.prepare()
        self.policy["version"] = 2
        self.write_policy()
        with self.denied("policy_changed"):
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
                with self.denied("grant_consumed"):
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
        with self.denied("launch_authority_consumed"):
            self.call("launch_check", payload)
        self.assertEqual(self.intent()["state"], "launch_checked")

    def test_wrong_launch_token_does_not_destroy_correct_authority(self):
        claimed = self.claim()
        wrong = "0" * 64 if claimed["launch_token"] != "0" * 64 else "1" * 64
        with self.denied("launch_authority_invalid"):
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
        with self.denied("launch_authority_expired"):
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
        with self.denied("grant_revoked"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
            })
        self.assertEqual(self.intent()["state"], "not_started")

    def test_grant_expires_at_deadline(self):
        issued = self.issue()
        self.now = issued["expires_at"]
        with self.denied("grant_expired"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_current_policy_is_rechecked_at_claim(self):
        self.issue()
        self.policy["version"] = 2
        self.write_policy()
        with self.denied("policy_changed"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_bindings_are_rechecked_before_launch(self):
        claimed = self.claim()
        self.boundary.binding_resolver = lambda action: replace(
            action, workspace_baseline_digest="9" * 64,
        )
        with self.denied("bindings_changed"):
            self.call("launch_check", {
                "action_id": self.action.action_id, "launch_token": claimed["launch_token"],
            })
        self.assertEqual(self.intent()["state"], "not_started")

    def test_executable_mutation_prevents_claim(self):
        self.issue()
        self.program.write_bytes(b"changed; still never executed\n")
        with self.denied("executable_changed"):
            self.call("claim")
        self.assertIsNone(self.intent())

    def test_missing_or_failing_binding_resolver_denies_safely(self):
        self.boundary.binding_resolver = None
        with self.denied("bindings_unavailable"):
            self.prepare()

        def failing_resolver(action):
            raise RuntimeError("synthetic secret must not escape")

        self.boundary.binding_resolver = failing_resolver
        with self.denied("bindings_unavailable"):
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
        with self.denied("owner_mismatch"):
            self.call("claim")

    def test_authenticated_extra_fields_are_denied_and_audited(self):
        with self.denied("invalid_message"):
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
        with self.denied("clock_anomaly"):
            self.call("claim")
        self.now = 100
        self.assertIn("launch_token", self.call("claim"))

    def test_success_requires_evidence_and_launch_check(self):
        self.claim()
        with self.denied("evidence_required"):
            self.receipt("succeeded")
        with self.denied("launch_not_checked"):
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
        with self.denied("receipt_exists"):
            self.receipt("succeeded", "e" * 64)

    def test_missing_mismatched_and_truncated_evidence_fail_closed(self):
        self.launch()
        with self.denied("evidence_unavailable"):
            self.receipt("succeeded", "e" * 64)
        for evidence, code in (
            ({"action_id": "action:other", "verified": True}, "evidence_mismatch"),
            ({"action_id": self.action.action_id, "verified": False}, "evidence_invalid"),
            ({"action_id": self.action.action_id, "verified": True, "truncated": True},
             "evidence_truncated"),
        ):
            with self.subTest(code=code):
                self.boundary.evidence_verifier = lambda digest, saved=evidence: saved
                with self.denied(code):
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
        with self.denied("outcome_ambiguous"):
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
        with self.denied("grant_consumed"):
            self.call("claim")

    def test_business_denial_consumes_sequence_and_session_continues(self):
        with self.denied("grant_missing"):
            self.call("admit")
        self.assertEqual(self.sequence, 1)
        self.assertEqual(self.session.bound_session_id, WIRE_ID)
        self.assertIn("challenge", self.prepare())
        self.assertEqual(self.last_response["sequence"], 2)

    def test_authenticated_unknown_operation_is_audited_business_denial(self):
        with self.denied("invalid_operation"):
            self.call("unknown")
        with self.ledger.transaction() as connection:
            row = connection.execute(
                "SELECT operation,code FROM execution_audit ORDER BY audit_no DESC LIMIT 1"
            ).fetchone()
        self.assertEqual(tuple(row), ("execution.unknown", "invalid_operation"))
        self.assertIn("challenge", self.prepare())

    def test_successful_revoke_has_signed_nine_key_response(self):
        self.issue()
        owner = self.session.session_id
        self.assertEqual(self.call("revoke"), {"revoked": True})
        self.assertEqual(self.last_response["session_id"], WIRE_ID)
        self.assertNotEqual(self.last_response["session_id"], owner)
        self.assertNotIn("id", self.last_response)

    def test_protocol_failure_does_not_dispatch_and_is_permanent(self):
        request = sign_message(KEY, WIRE_ID, 1, "execution.claim", {})
        request["mac"] = "0" * 64
        with patch.object(self.boundary, "_dispatch") as dispatch:
            with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
                self.boundary.handle(request)
            dispatch.assert_not_called()
            with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
                self.boundary.handle(sign_message(KEY, WIRE_ID, 1, "execution.claim", {}))
            dispatch.assert_not_called()

    def test_internal_failure_invalidates_without_authenticated_denial(self):
        for error in (
            RuntimeError("synthetic secret must not escape"),
            ExecutionDenied("operation_failed"),
        ):
            with self.subTest(error=type(error).__name__):
                self.session = PrivateSession(KEY)
                self.boundary.session = self.session
                with patch.object(self.boundary, "_dispatch", side_effect=error):
                    with self.assertRaisesRegex(ExecutionDenied, "^operation_failed$"):
                        self.boundary.handle(sign_message(
                            KEY, WIRE_ID, 1, "execution.revoke", {},
                        ))
                self.assertTrue(self.session.failed)
                with self.assertRaisesRegex(ExecutionDenied, "^session_authentication$"):
                    self.boundary.handle(sign_message(
                        KEY, WIRE_ID, 2, "execution.revoke", {},
                    ))

    def test_signing_failure_is_f_even_for_execution_denied(self):
        for error in (ExecutionDenied("invalid_type"), UnicodeError("synthetic")):
            with self.subTest(error=type(error).__name__):
                self.session = PrivateSession(KEY)
                self.boundary.session = self.session
                with patch.object(self.session, "sign_response", side_effect=error):
                    with self.assertRaisesRegex(ExecutionDenied, "^operation_failed$"):
                        self.boundary.handle(sign_message(
                            KEY, WIRE_ID, 1, "execution.prepare_confirmation",
                            {"action_id": self.action.action_id},
                        ))
                self.assertTrue(self.session.failed)


class LocalBackendEnvelopeTests(unittest.TestCase):
    def test_u_p_f_are_bare_and_b_is_returned_directly(self):
        from super_agent import local_backend

        request = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        self.assertEqual(local_backend.handle(None, request), {
            "error": {"code": "session_required"},
        })
        boundary = ExecutionBoundary(None, session=PrivateSession(KEY))
        broken = dict(request, mac="0" * 64)
        self.assertEqual(local_backend.handle(None, broken, boundary), {
            "error": {"code": "session_authentication"},
        })
        boundary = ExecutionBoundary(None, session=PrivateSession(KEY))
        with patch.object(boundary, "_handle_authenticated", side_effect=RuntimeError("secret")):
            self.assertEqual(local_backend.handle(None, request, boundary), {
                "error": {"code": "operation_failed"},
            })
        self.assertTrue(boundary.session.failed)
        boundary = ExecutionBoundary(None, session=PrivateSession(KEY))
        with patch.object(boundary, "_handle_authenticated", side_effect=ExecutionDenied("grant_missing")):
            reply = local_backend.handle(None, request, boundary)
        assert_response(self, request, reply, ok=False)
        self.assertFalse(boundary.session.failed)

    def test_unexpected_backend_exception_logs_type_only(self):
        from super_agent import local_backend

        boundary = Mock()
        boundary.handle.side_effect = RuntimeError("synthetic secret")
        request = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        stderr = io.StringIO()
        with patch("sys.stderr", stderr):
            self.assertEqual(local_backend.handle(None, request, boundary), {
                "error": {"code": "operation_failed"},
            })
        self.assertEqual(stderr.getvalue(), "local_backend: RuntimeError in execution.revoke\n")
        boundary.session.invalidate.assert_called_once_with()

    def test_malformed_envelopes_do_not_fall_back_to_ordinary_dispatch(self):
        from super_agent import local_backend

        valid = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        for request in (
            dict(valid, id=1, method="status"),
            {name: valid[name] for name in ("sequence", "operation", "payload", "mac")},
            {"id": 1, "method": "status", "session_id": WIRE_ID},
            dict(valid, operation=12),
        ):
            with self.subTest(keys=set(request)):
                channel = Mock()
                boundary = ExecutionBoundary(None, session=PrivateSession(KEY))
                self.assertEqual(local_backend.handle(channel, request, boundary), {
                    "error": {"code": "invalid_session_message"},
                })
                channel.status.assert_not_called()
                self.assertTrue(boundary.session.failed)

    def test_serve_uses_strict_parser_for_privileged_and_ordinary_requests(self):
        from super_agent import local_backend

        valid = sign_message(KEY, WIRE_ID, 1, "execution.revoke", {})
        duplicate_envelope = json.dumps(valid)[:-1] + ',"sequence":1}'
        for line in (
            duplicate_envelope,
            '{"id":1,"id":2,"method":"status"}',
            '{"id":1,"method":"status","params":{"x":-0}}',
            '{"id":1,"method":"status","params":{"x":1.0}}',
        ):
            with self.subTest(line=line):
                channel = Mock()
                boundary = ExecutionBoundary(None, session=PrivateSession(KEY))
                stdout = io.StringIO()
                self.assertEqual(local_backend.serve(
                    channel, io.StringIO(line + "\n"), stdout, boundary,
                ), 0)
                self.assertEqual(json.loads(stdout.getvalue()), {
                    "id": None, "error": {"message": "请求格式不对"},
                })
                channel.status.assert_not_called()
                self.assertFalse(boundary.session.failed)

    def test_ordinary_valid_request_still_dispatches(self):
        from super_agent import local_backend

        channel = Mock()
        channel.status.return_value = {"paused": True}
        stdout = io.StringIO()
        local_backend.serve(
            channel, io.StringIO('{"id":1,"method":"status"}\n'), stdout,
        )
        self.assertEqual(json.loads(stdout.getvalue()), {
            "id": 1, "result": {"paused": True},
        })
        channel.status.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
