import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from super_agent.execution_contracts import ExecutionDenied, execution_digest
from super_agent.execution_evidence import ArtifactStore, ExecutionEvidenceStore


@unittest.skipUnless(os.name == "posix", "protected storage requires POSIX")
class ExecutionEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)

        # The production integration intentionally leaves ArtifactStore's
        # constructor and storage methods to adapters. A spec-backed mock
        # supplies its required type identity without inventing either API.
        self.artifact_store = Mock(spec=ArtifactStore)
        self.assertIsInstance(self.artifact_store, ArtifactStore)
        self.artifacts = {}
        self.put_calls = []
        self.get_calls = []
        self.store = self.make_store()

    @staticmethod
    def digest(data):
        return hashlib.sha256(data).hexdigest()

    def put(self, store, data):
        self.assertIs(store, self.artifact_store)
        self.assertIs(type(data), bytes)
        self.put_calls.append(data)
        self.artifacts[self.digest(data)] = data

    def get(self, store, digest):
        self.assertIs(store, self.artifact_store)
        self.get_calls.append(digest)
        return self.artifacts[digest]

    def make_store(self, **overrides):
        options = {
            "artifact_store": self.artifact_store,
            "artifact_put": self.put,
            "artifact_get": self.get,
            "sanitizer": lambda value: value,
        }
        options.update(overrides)
        return ExecutionEvidenceStore(self.root, **options)

    def manifest(self, digest):
        return json.loads(
            (self.store.manifest_root / digest).read_text(encoding="utf-8")
        )

    def publish_manifest(self, manifest):
        digest = execution_digest("evidence", manifest)
        path = self.store.manifest_root / digest
        path.write_text(
            json.dumps(manifest, sort_keys=True, separators=(",", ":")),
            encoding="utf-8",
        )
        path.chmod(0o600)
        return digest

    def test_raw_is_private_and_only_sanitized_bytes_reach_adapter(self):
        self.store = self.make_store(
            sanitizer=lambda value: value.replace(
                "private detail", "[SCRUBBED]",
            ),
        )
        raw = b"private detail; credential=synthetic-secret"
        digest = self.store.ingest(
            "action:one", raw, secret_values=("synthetic-secret",),
        )
        expected = b"[SCRUBBED]; credential=[REDACTED]"
        self.assertEqual(self.put_calls, [expected])
        self.assertNotIn(raw, self.put_calls)
        self.assertEqual(
            self.store.export_text(digest), expected.decode("utf-8"),
        )
        manifest = self.manifest(digest)
        raw_path = self.store.raw_root / manifest["raw_digest"]
        manifest_path = self.store.manifest_root / digest
        self.assertEqual(raw_path.read_bytes(), raw)
        self.assertEqual(manifest["raw_digest"], self.digest(raw))
        self.assertEqual(manifest["sanitized_digest"], self.digest(expected))
        self.assertEqual(raw_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(manifest_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.store.raw_root.stat().st_mode & 0o777, 0o700)
        self.assertEqual(
            self.store.manifest_root.stat().st_mode & 0o777, 0o700,
        )
        self.assertEqual(self.store.verify(digest), {
            "action_id": "action:one",
            "verified": True,
            "truncated": False,
            "representation": "text",
            "sanitized_digest": self.digest(expected),
        })

    def test_missing_sanitizer_and_adapters_deny_before_raw_persistence(self):
        cases = (
            ({"sanitizer": None}, "sanitizer_unavailable"),
            ({"artifact_put": None}, "artifact_adapter_unavailable"),
            ({"artifact_get": None}, "artifact_adapter_unavailable"),
        )
        for options, code in cases:
            with self.subTest(code=code, options=tuple(options)):
                store = self.make_store(**options)
                with self.assertRaisesRegex(
                    ExecutionDenied, "^" + code + "$",
                ):
                    store.ingest("action:one", b"synthetic raw")
                self.assertEqual(list(store.raw_root.iterdir()), [])
                self.assertEqual(list(store.manifest_root.iterdir()), [])
        self.assertEqual(self.put_calls, [])

    def test_wrong_artifact_store_type_is_rejected(self):
        with self.assertRaisesRegex(
            ExecutionDenied, "^artifact_store_required$",
        ):
            self.make_store(artifact_store=object())

    def test_ingest_rejects_invalid_inputs_and_unsafe_representations(self):
        cases = (
            (("action:one", "not bytes"), {}, "invalid_evidence"),
            (("action:one", b"x"), {"truncated": 1}, "invalid_evidence"),
            (
                ("action:one", b"x"),
                {"representation": "html"},
                "unsafe_export_representation",
            ),
            (
                ("action:one", b"x"),
                {"secret_values": ["secret"]},
                "invalid_secret_configuration",
            ),
            (
                ("action:one", b"x"),
                {"secret_values": ("",)},
                "invalid_secret_configuration",
            ),
        )
        for args, kwargs, code in cases:
            with self.subTest(kwargs=kwargs, code=code):
                with self.assertRaisesRegex(
                    ExecutionDenied, "^" + code + "$",
                ):
                    self.store.ingest(*args, **kwargs)
        self.assertEqual(self.put_calls, [])
        self.assertEqual(list(self.store.raw_root.iterdir()), [])

    def test_exact_secret_suppression_runs_before_and_after_sanitizer(self):
        observed = []

        def sanitizer(value):
            observed.append(value)
            return value + " synthetic-secret"

        self.store = self.make_store(sanitizer=sanitizer)
        digest = self.store.ingest(
            "action:one", b"synthetic-secret",
            secret_values=("synthetic-secret",),
        )
        self.assertEqual(observed, ["[REDACTED]"])
        self.assertEqual(
            self.store.export_text(digest), "[REDACTED] [REDACTED]",
        )

    def test_overlapping_secrets_are_suppressed_longest_first(self):
        digest = self.store.ingest(
            "action:one", b"token-long token",
            secret_values=("token", "token-long"),
        )
        self.assertEqual(
            self.store.export_text(digest), "[REDACTED] [REDACTED]",
        )

    def test_common_bearer_credential_is_suppressed(self):
        digest = self.store.ingest(
            "action:one",
            b"Authorization: Bearer synthetic-token\npublic",
        )
        self.assertEqual(
            self.store.export_text(digest),
            "Authorization: Bearer [REDACTED]\npublic",
        )

    def test_invalid_utf8_is_replaced_in_sanitized_derivative_only(self):
        raw = b"before\xffafter"
        digest = self.store.ingest("action:one", raw)
        self.assertEqual(
            self.store.export_text(digest), "before\ufffdafter",
        )
        manifest = self.manifest(digest)
        self.assertEqual(
            (self.store.raw_root / manifest["raw_digest"]).read_bytes(),
            raw,
        )

    def test_empty_evidence_is_valid(self):
        digest = self.store.ingest("action:one", b"")
        self.assertEqual(self.store.export_text(digest), "")
        manifest = self.manifest(digest)
        self.assertEqual(manifest["raw_size"], 0)
        self.assertEqual(manifest["sanitized_size"], 0)
        self.assertIs(manifest["truncated"], False)

    def test_output_limit_bounds_raw_and_marks_truncation(self):
        self.store = self.make_store(output_limit=16)
        raw = b"0123456789abcdefghijkl"
        digest = self.store.ingest("action:one", raw)
        manifest = self.manifest(digest)
        self.assertEqual(manifest["raw_size"], 16)
        self.assertEqual(manifest["sanitized_size"], 16)
        self.assertIs(manifest["truncated"], True)
        self.assertEqual(manifest["withheld_bytes"], 0)
        self.assertEqual(self.store.export_text(digest), "0123456789abcdef")
        self.assertEqual(
            (self.store.raw_root / manifest["raw_digest"]).read_bytes(),
            raw[:16],
        )
        self.assertIs(self.store.verify(digest)["truncated"], True)

    def test_secret_crossing_output_boundary_is_withheld(self):
        self.store = self.make_store(output_limit=32)
        secret = "SECRET"
        raw = b"x" * 29 + secret.encode("ascii") + b"tail"
        digest = self.store.ingest(
            "action:one", raw, secret_values=(secret,),
        )
        manifest = self.manifest(digest)
        self.assertEqual(manifest["raw_size"], 32)
        self.assertEqual(manifest["withheld_bytes"], 6)
        self.assertIs(manifest["truncated"], True)
        self.assertEqual(self.store.export_text(digest), "x" * 26)
        self.assertNotIn(b"SEC", self.put_calls[0])

    def test_upstream_truncation_is_preserved_and_withholds_utf8_byte_length(self):
        self.store = self.make_store(output_limit=32)
        digest = self.store.ingest(
            "action:one", b"abcdefgh",
            secret_values=("é",), truncated=True,
        )
        manifest = self.manifest(digest)
        self.assertIs(manifest["truncated"], True)
        self.assertEqual(manifest["withheld_bytes"], 2)
        self.assertEqual(self.store.export_text(digest), "abcdef")

    def test_sanitizer_failure_is_classified_and_publishes_no_manifest(self):
        def failing_sanitizer(value):
            raise RuntimeError("synthetic secret must not escape")

        self.store = self.make_store(sanitizer=failing_sanitizer)
        with self.assertRaisesRegex(ExecutionDenied, "^sanitization_failed$"):
            self.store.ingest("action:one", b"raw")
        self.assertEqual(self.put_calls, [])
        self.assertEqual(list(self.store.manifest_root.iterdir()), [])

    def test_sanitizer_may_not_expand_past_output_limit(self):
        self.store = self.make_store(
            output_limit=16, sanitizer=lambda value: "x" * 17,
        )
        with self.assertRaisesRegex(
            ExecutionDenied, "^sanitized_output_too_large$",
        ):
            self.store.ingest("action:one", b"raw")
        self.assertEqual(self.put_calls, [])
        self.assertEqual(list(self.store.manifest_root.iterdir()), [])

    def test_adapter_write_failure_is_classified(self):
        def failing_put(store, data):
            raise RuntimeError("synthetic adapter details")

        self.store = self.make_store(artifact_put=failing_put)
        with self.assertRaisesRegex(
            ExecutionDenied, "^artifact_storage_unavailable$",
        ):
            self.store.ingest("action:one", b"raw")
        self.assertEqual(list(self.store.manifest_root.iterdir()), [])

    def test_adapter_readback_is_required_and_must_match_exact_bytes(self):
        for recovered in (b"wrong", "raw", bytearray(b"raw")):
            with self.subTest(recovered_type=type(recovered).__name__):
                self.store = self.make_store(
                    artifact_get=lambda store, digest: recovered,
                )
                with self.assertRaisesRegex(
                    ExecutionDenied, "^evidence_integrity$",
                ):
                    self.store.ingest("action:one", b"raw")
                self.assertEqual(
                    list(self.store.manifest_root.iterdir()), [],
                )

    def test_repeat_ingest_is_content_addressed_and_leaves_no_pending_files(self):
        first = self.store.ingest("action:one", b"public")
        second = self.store.ingest("action:one", b"public")
        self.assertEqual(first, second)
        self.assertEqual(len(list(self.store.raw_root.iterdir())), 1)
        self.assertEqual(len(list(self.store.manifest_root.iterdir())), 1)
        for directory in (self.store.raw_root, self.store.manifest_root):
            self.assertFalse(any(
                path.name.startswith(".pending-")
                for path in directory.iterdir()
            ))

    def test_action_identity_is_bound_into_manifest_digest(self):
        first = self.store.ingest("action:one", b"public")
        second = self.store.ingest("action:two", b"public")
        self.assertNotEqual(first, second)
        self.assertEqual(self.store.verify(first)["action_id"], "action:one")
        self.assertEqual(self.store.verify(second)["action_id"], "action:two")
        self.assertEqual(len(list(self.store.raw_root.iterdir())), 1)

    def test_raw_tampering_blocks_verify_export_and_reingestion(self):
        digest = self.store.ingest("action:one", b"public")
        manifest = self.manifest(digest)
        raw_path = self.store.raw_root / manifest["raw_digest"]
        raw_path.write_bytes(b"PUBLIC")
        for operation in (
            lambda: self.store.verify(digest),
            lambda: self.store.export_text(digest),
            lambda: self.store.ingest("action:one", b"public"),
        ):
            with self.subTest(operation=operation):
                with self.assertRaisesRegex(
                    ExecutionDenied, "^evidence_integrity$",
                ):
                    operation()

    def test_sanitized_artifact_tampering_blocks_verify_and_export(self):
        digest = self.store.ingest("action:one", b"public")
        manifest = self.manifest(digest)
        self.artifacts[manifest["sanitized_digest"]] = b"PUBLIC"
        for operation in (self.store.verify, self.store.export_text):
            with self.subTest(operation=operation.__name__):
                with self.assertRaisesRegex(
                    ExecutionDenied, "^evidence_integrity$",
                ):
                    operation(digest)

    def test_missing_artifact_is_classified(self):
        digest = self.store.ingest("action:one", b"public")
        self.artifacts.clear()
        with self.assertRaisesRegex(
            ExecutionDenied, "^artifact_storage_unavailable$",
        ):
            self.store.verify(digest)

    def test_manifest_tampering_cannot_reuse_original_digest(self):
        digest = self.store.ingest("action:one", b"public")
        manifest = self.manifest(digest)
        manifest["action_id"] = "action:other"
        (self.store.manifest_root / digest).write_text(
            json.dumps(manifest), encoding="utf-8",
        )
        with self.assertRaisesRegex(ExecutionDenied, "^evidence_integrity$"):
            self.store.verify(digest)

    def test_rehashed_manifest_still_requires_exact_schema_and_sizes(self):
        original_digest = self.store.ingest("action:one", b"public")
        original = self.manifest(original_digest)
        variants = []
        extra = dict(original, extra=True)
        variants.append(extra)
        variants.append(dict(original, raw_size=5))
        variants.append(dict(original, sanitized_size=5))
        variants.append(dict(original, representation="html"))
        variants.append(dict(original, schema_version=True))
        for manifest in variants:
            with self.subTest(manifest=manifest):
                digest = self.publish_manifest(manifest)
                with self.assertRaisesRegex(
                    ExecutionDenied, "^evidence_integrity$",
                ):
                    self.store.verify(digest)

    def test_raw_aliases_are_rejected(self):
        digest = self.store.ingest("action:one", b"public")
        manifest = self.manifest(digest)
        raw_path = self.store.raw_root / manifest["raw_digest"]
        alias = self.root / "raw-alias"
        os.link(raw_path, alias)
        with self.assertRaisesRegex(ExecutionDenied, "^storage_alias$"):
            self.store.verify(digest)
        alias.unlink()
        raw_path.unlink()
        raw_path.symlink_to(
            self.store.manifest_root / digest,
        )
        with self.assertRaisesRegex(ExecutionDenied, "^storage_alias$"):
            self.store.verify(digest)

    def test_insecure_manifest_permissions_are_rejected(self):
        digest = self.store.ingest("action:one", b"public")
        (self.store.manifest_root / digest).chmod(0o644)
        with self.assertRaisesRegex(ExecutionDenied, "^unsafe_permissions$"):
            self.store.verify(digest)

    def test_insecure_spool_directory_is_rejected(self):
        digest = self.store.ingest("action:one", b"public")
        self.store.raw_root.chmod(0o755)
        with self.assertRaisesRegex(ExecutionDenied, "^unsafe_permissions$"):
            self.store.verify(digest)

    def test_export_rechecks_artifact_after_verification(self):
        digest = self.store.ingest("action:one", b"public")
        manifest = self.manifest(digest)
        calls = []

        def changing_get(store, requested_digest):
            self.assertIs(store, self.artifact_store)
            self.assertEqual(requested_digest, manifest["sanitized_digest"])
            calls.append(requested_digest)
            return b"public" if len(calls) == 1 else b"PUBLIC"

        self.store.artifact_get = changing_get
        with self.assertRaisesRegex(ExecutionDenied, "^evidence_integrity$"):
            self.store.export_text(digest)
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
