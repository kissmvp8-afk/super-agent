import dataclasses
import hashlib
import json
import os
import unittest
from pathlib import Path

from super_agent.execution_contracts import (
    MAX_DOCUMENT, MAX_INTEGER, MAX_STRING,
    ActionSpec, CapabilityEvidence, DenialRecord, ExecutionDenied,
    ExecutionResult, ExecutorProfile, canonical_execution_bytes,
    execution_digest, strict_json,
)


def action():
    return ActionSpec(
        schema_version=1,
        action_id="action:one",
        requester_ref="local:user",
        request_id="request:one",
        task_id="task:one",
        attempt_id="attempt:one",
        step_id="step:one",
        kind="write",
        outline_version=1,
        outline_digest="1" * 64,
        approval_ref="outline-approval:one",
        workspace_id="workspace:one",
        workspace_baseline_digest="2" * 64,
        input_artifact_digest="3" * 64,
        profile_digest="4" * 64,
        argv_template_id="codex.workspace-write.v1",
        requested_capabilities=("filesystem.write",),
        expected_output_class="text",
        credential_ref=None,
        provider="codex",
        model="test-model",
        profile_id="codex-test",
    )


def profile():
    return ExecutorProfile(
        schema_version=1,
        profile_id="codex-test",
        provider="codex",
        model="test-model",
        enabled=False,
        executable_path=os.path.abspath("synthetic-never-run"),
        executable_sha256="a" * 64,
        declared_version="test-v1",
        verified_version="test-v1",
        argv_template_id="codex.workspace-write.v1",
        argv=("exec", "-"),
        environment_names=("PATH",),
        environment_policy="minimal-v1",
        cwd_rule="bound-workspace",
        timeout_ms=60000,
        output_limit_bytes=4096,
        retry_limit=0,
        stop_policy="process-group-best-effort",
        platform="test-platform",
        capabilities=(),
        verification_expires_at_ms=1000000,
    )


class ExecutionContractsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parent / "fixtures" / "execution-boundary-v1.json"
        with path.open(encoding="utf-8") as stream:
            cls.fixture = json.load(stream)

    def test_every_positive_fixture_vector(self):
        vectors = self.fixture["positive"]
        self.assertIs(type(vectors), list)
        self.assertGreater(len(vectors), 0)
        executed = 0
        for index, vector in enumerate(vectors):
            with self.subTest(index=index):
                value = strict_json(vector["json"])
                self.assertRegex(vector["canonical_hex"], r"^(?:[0-9a-f]{2})+$")
                self.assertRegex(vector["digest_hex"], r"^[0-9a-f]{64}$")
                self.assertEqual(
                    canonical_execution_bytes(value).hex(),
                    vector["canonical_hex"],
                )
                self.assertEqual(
                    execution_digest(vector["domain"], value),
                    vector["digest_hex"],
                )
                executed += 1
        self.assertEqual(executed, len(vectors))

    def test_fixture_negative_json(self):
        vectors = self.fixture["negative_json"]
        self.assertGreater(len(vectors), 0)
        for index, vector in enumerate(vectors):
            raw = vector if type(vector) is str else vector["json"]
            self.assertIs(type(raw), str)
            with self.subTest(index=index):
                with self.assertRaises(ExecutionDenied):
                    strict_json(raw)

    def test_fixture_action_and_invalid_patches(self):
        document = self.fixture["action"]
        self.assertEqual(ActionSpec.from_dict(document).to_dict(), document)
        vectors = self.fixture["negative_action_patches"]
        self.assertGreater(len(vectors), 0)
        for index, vector in enumerate(vectors):
            patch = vector["patch"]
            self.assertIs(type(patch), dict)
            with self.subTest(index=index):
                with self.assertRaises(ExecutionDenied):
                    ActionSpec.from_dict(dict(document, **patch))

    def test_canonical_vector_and_digest_framing(self):
        value = {"b": [True, None, -2], "a": "é"}
        expected = b"o2:s1:as2:\xc3\xa9s1:ba3:tni-2;"
        self.assertEqual(canonical_execution_bytes(value), expected)
        self.assertEqual(
            execution_digest("action", value),
            hashlib.sha256(
                b"super-agent/execution-boundary/v1\0action\0" + expected
            ).hexdigest(),
        )
        self.assertEqual(canonical_execution_bytes([]), b"a0:")
        self.assertEqual(canonical_execution_bytes({}), b"o0:")

    def test_closed_domains_and_mandatory_parameter_order(self):
        domains = (
            "action", "profile", "policy", "message", "evidence",
            "capability", "grant", "denial", "result", "challenge",
        )
        self.assertEqual(len({execution_digest(d, None) for d in domains}), 10)
        for domain in ("payload", "Action", "", "unknown", None, [], {}):
            with self.subTest(domain=domain):
                with self.assertRaises(ExecutionDenied):
                    execution_digest(domain, None)
        with self.assertRaises(ExecutionDenied):
            execution_digest({}, "action")
        with self.assertRaises(TypeError):
            execution_digest("action")

    def test_types_are_distinct_and_arrays_ordered(self):
        values = [None, False, True, 0, "0", [], {}]
        self.assertEqual(
            len({canonical_execution_bytes(value) for value in values}),
            len(values),
        )
        self.assertNotEqual(
            canonical_execution_bytes([1, 2]),
            canonical_execution_bytes([2, 1]),
        )
        self.assertEqual(
            canonical_execution_bytes({"b": 1, "a": 2}),
            canonical_execution_bytes({"a": 2, "b": 1}),
        )

    def test_invalid_types_numbers_keys_and_unicode(self):
        invalid = [
            1.0, float("nan"), float("inf"), 1 << 53, -(1 << 53),
            "\ud800", {1: "x"}, {"é": 1}, {"": 1}, {"line\n": 1},
            b"bytes", {1, 2},
        ]
        invalid.extend({key: 1} for key in (
            "__proto__", "constructor", "prototype",
        ))
        for value in invalid:
            with self.subTest(value=repr(value)):
                with self.assertRaises(ExecutionDenied):
                    canonical_execution_bytes(value)
        for value in (-MAX_INTEGER, MAX_INTEGER):
            self.assertEqual(strict_json(str(value)), value)
        for key in ("codex.read-only.v1", "codex.workspace-write.v1", "0", "!~"):
            self.assertEqual(strict_json(json.dumps({key: 1})), {key: 1})

    def test_no_unicode_normalization(self):
        self.assertNotEqual(
            canonical_execution_bytes("é"),
            canonical_execution_bytes("e\u0301"),
        )
        self.assertEqual(canonical_execution_bytes("😀"), b"s4:\xf0\x9f\x98\x80")

    def test_strict_json_and_nested_negative_zero(self):
        for token in ("-0", "-0.0", "-0e0", "1.0", "1e0", "NaN", "Infinity"):
            for raw in (token, "[" + token + "]", '{"x":[{"y":' + token + "}]}"):
                with self.subTest(raw=raw):
                    with self.assertRaises(ExecutionDenied):
                        strict_json(raw)
        for raw in (
            '{"a":1,"a":2}', '{"x":9007199254740992}',
            '{"x":"\\ud800"}', '{"constructor":1}',
        ):
            with self.subTest(raw=raw):
                with self.assertRaises(ExecutionDenied):
                    strict_json(raw)
        self.assertEqual(strict_json('{"x":["-0",0]}'), {"x": ["-0", 0]})
        self.assertEqual(strict_json(b'{"a":[true,null,1]}'), {"a": [True, None, 1]})

    def test_exact_string_and_key_limits(self):
        for value in ("x" * MAX_STRING, "é" * (MAX_STRING // 2)):
            self.assertTrue(canonical_execution_bytes(value))
            self.assertEqual(strict_json(json.dumps(value, ensure_ascii=False)), value)
        self.assertTrue(canonical_execution_bytes({"k" * MAX_STRING: None}))
        for value in ("x" * (MAX_STRING + 1), "é" * (MAX_STRING // 2) + "x"):
            with self.assertRaises(ExecutionDenied):
                canonical_execution_bytes(value)
            with self.assertRaises(ExecutionDenied):
                strict_json(json.dumps(value, ensure_ascii=False))
        with self.assertRaises(ExecutionDenied):
            canonical_execution_bytes({"k" * (MAX_STRING + 1): None})

    def test_exact_document_and_canonical_limits(self):
        raw = b"0" + b" " * (MAX_DOCUMENT - 1)
        self.assertEqual(strict_json(raw), 0)
        with self.assertRaises(ExecutionDenied):
            strict_json(raw + b" ")
        # a2: + s1048576: + first string + s1048555: + second string
        value = ["x" * MAX_STRING, "y" * (MAX_STRING - 21)]
        self.assertEqual(len(canonical_execution_bytes(value)), MAX_DOCUMENT)
        value[1] += "y"
        with self.assertRaises(ExecutionDenied):
            canonical_execution_bytes(value)

    def test_round_trip_immutability_and_identity(self):
        original = action()
        self.assertEqual(ActionSpec.from_dict(original.to_dict()), original)
        with self.assertRaises(dataclasses.FrozenInstanceError):
            original.action_id = "action:changed"
        for field, value in (
            ("outline_digest", "5" * 64),
            ("input_artifact_digest", "6" * 64),
            ("profile_digest", "7" * 64),
            ("workspace_baseline_digest", "8" * 64),
            ("attempt_id", "attempt:two"),
            ("provider", "other"),
            ("model", "other"),
            ("profile_id", "other"),
            ("expected_output_class", "patch"),
        ):
            with self.subTest(field=field):
                self.assertNotEqual(
                    original.digest,
                    dataclasses.replace(original, **{field: value}).digest,
                )

    def test_action_schema_and_diagnostics(self):
        original = action()
        for field in (
            "executor_profile_digest", "expected_outputs",
            "workspace_baseline", "credential",
        ):
            with self.subTest(field=field):
                with self.assertRaises(ExecutionDenied):
                    ActionSpec.from_dict(dict(original.to_dict(), **{field: "x"}))
        for field in (
            "provider", "model", "profile_id", "profile_digest",
            "requester_ref", "expected_output_class",
        ):
            for value in ("", None):
                with self.subTest(field=field, value=value):
                    with self.assertRaises(ExecutionDenied):
                        dataclasses.replace(original, **{field: value})
            document = original.to_dict()
            del document[field]
            with self.assertRaises(ExecutionDenied):
                ActionSpec.from_dict(document)
        with self.assertRaises(ExecutionDenied):
            dataclasses.replace(original, approval_ref=None)
        diagnostic = dataclasses.replace(original, kind="diagnostic", approval_ref=None)
        self.assertIsNone(ActionSpec.from_dict(diagnostic.to_dict()).approval_ref)
        for template in ("codex.read-only.v1", "codex.workspace-write.v1"):
            self.assertEqual(
                dataclasses.replace(original, argv_template_id=template).argv_template_id,
                template,
            )
        with self.assertRaises(ExecutionDenied):
            dataclasses.replace(original, credential_ref="synthetic-secret")
        self.assertEqual(
            dataclasses.replace(
                original, credential_ref="credential:local-codex",
            ).credential_ref,
            "credential:local-codex",
        )

    def test_requested_capability_ordering(self):
        for value in (("z", "a"), ("a", "a"), ["a"], ("UPPER",)):
            with self.subTest(value=value):
                with self.assertRaises(ExecutionDenied):
                    dataclasses.replace(action(), requested_capabilities=value)

    def test_profile_and_capability_schema(self):
        original = profile()
        self.assertIs(original.enabled, False)
        self.assertEqual(ExecutorProfile.from_dict(original.to_dict()), original)
        evidence = CapabilityEvidence("é", "unsupported", "b" * 64, 0, "test platform")
        other = dataclasses.replace(evidence, name="z")
        ordered = dataclasses.replace(original, capabilities=(other, evidence))
        self.assertEqual(ExecutorProfile.from_dict(ordered.to_dict()), ordered)
        for capabilities in ((evidence, other), (other, other), [other]):
            with self.subTest(capabilities=capabilities):
                with self.assertRaises(ExecutionDenied):
                    dataclasses.replace(original, capabilities=capabilities)
        for field in ("disposition", "expires_at"):
            with self.assertRaises(ExecutionDenied):
                CapabilityEvidence.from_dict(dict(evidence.to_dict(), **{field: 0}))
        for field in ("name", "status", "evidence_digest", "expires_at_ms", "platform"):
            document = evidence.to_dict()
            del document[field]
            with self.assertRaises(ExecutionDenied):
                CapabilityEvidence.from_dict(document)
            document = evidence.to_dict()
            document[field] = None
            with self.assertRaises(ExecutionDenied):
                CapabilityEvidence.from_dict(document)
        for field in (
            "mode", "executable_digest", "working_directory_policy",
            "timeout_seconds", "evidence_expires_at",
        ):
            with self.assertRaises(ExecutionDenied):
                ExecutorProfile.from_dict(dict(original.to_dict(), **{field: 1}))
        for field, value in (
            ("enabled", 1), ("timeout_ms", 0), ("timeout_ms", True),
            ("timeout_ms", MAX_INTEGER + 1), ("verification_expires_at_ms", -1),
            ("cwd_rule", "bound_workspace"),
            ("stop_policy", "best_effort_process_group"),
            ("environment_policy", "explicit_allowlist"),
        ):
            with self.subTest(field=field, value=value):
                with self.assertRaises(ExecutionDenied):
                    dataclasses.replace(original, **{field: value})
        self.assertEqual(
            dataclasses.replace(
                original, timeout_ms=MAX_INTEGER, verification_expires_at_ms=0,
            ).timeout_ms,
            MAX_INTEGER,
        )

    def test_safe_denial_and_result_records(self):
        self.assertEqual(DenialRecord("grant_expired", "action:one", 100).code,
                         "grant_expired")
        self.assertEqual(str(ExecutionDenied("raw secret message")), "execution_denied")
        with self.assertRaises(ExecutionDenied):
            ExecutionResult("action:one", "succeeded", None, 100)
        self.assertEqual(
            ExecutionResult("action:one", "uncertain", None, 100).outcome,
            "uncertain",
        )


if __name__ == "__main__":
    unittest.main()
