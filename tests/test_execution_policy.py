import hashlib
import json
import os
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from super_agent.execution_contracts import (
    ActionSpec, CapabilityEvidence, ExecutionDenied, ExecutorProfile,
)
from super_agent.execution_policy import (
    ExecutionPolicy, protected_root, read_private, verify_executable,
)


@unittest.skipUnless(os.name == "posix", "protected storage requires POSIX")
class ExecutionPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.program = self.root / "codex-test"
        self.program.write_bytes(b"synthetic executable; never run\n")
        self.program.chmod(0o700)
        evidence = CapabilityEvidence(
            "filesystem.write", "enforced", "a" * 64, 1000000, sys.platform,
        )
        # Explicitly enabled synthetic test profile; no program is executed.
        self.profile = ExecutorProfile(
            schema_version=1,
            profile_id="codex-test",
            provider="codex",
            model="test-model",
            enabled=True,
            executable_path=str(self.program),
            executable_sha256=hashlib.sha256(self.program.read_bytes()).hexdigest(),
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
            platform=sys.platform,
            capabilities=(evidence,),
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

    def policy_document(self, enabled=True):
        return {
            "schema_version": 1, "version": 1,
            "execution": {"enabled": enabled},
            "allowed_profiles": [self.profile.digest],
            "maximum_grant_seconds": 120,
        }

    def write_policy(self, document):
        path = self.root / "execution-control.json"
        path.write_text(json.dumps(document), encoding="utf-8")
        path.chmod(0o600)
        return path

    def check_profile(self, profile, *, now=100):
        document = self.policy_document()
        document["allowed_profiles"] = [profile.digest]
        policy = ExecutionPolicy.from_dict(document)
        policy.check(
            profile, replace(self.action, profile_digest=profile.digest),
            code_gate=True, now=now,
        )

    def test_missing_and_disabled_policy(self):
        with self.assertRaises(ExecutionDenied):
            ExecutionPolicy.load(self.root)
        self.write_policy(self.policy_document(False))
        policy = ExecutionPolicy.load(self.root)
        with self.assertRaisesRegex(ExecutionDenied, "^execution_disabled$"):
            policy.check(self.profile, self.action, code_gate=True, now=100)

    def test_code_gate_defaults_false(self):
        policy = ExecutionPolicy.from_dict(self.policy_document())
        with self.assertRaisesRegex(ExecutionDenied, "^code_gate_disabled$"):
            policy.check(self.profile, self.action, now=100)
        policy.check(self.profile, self.action, code_gate=True, now=100)

    def test_disabled_profile_denies_even_when_allowlisted(self):
        with self.assertRaisesRegex(ExecutionDenied, "^profile_disabled$"):
            self.check_profile(replace(self.profile, enabled=False))

    def test_authoritative_profile_identity_bindings(self):
        policy = ExecutionPolicy.from_dict(self.policy_document())
        for field, value in (
            ("profile_digest", "f" * 64), ("provider", "other"),
            ("model", "other"), ("profile_id", "other"),
            ("argv_template_id", "codex.read-only.v1"),
        ):
            with self.subTest(field=field):
                with self.assertRaisesRegex(ExecutionDenied, "^profile_changed$"):
                    policy.check(
                        self.profile, replace(self.action, **{field: value}),
                        code_gate=True, now=100,
                    )

    def test_unknown_duplicate_and_insecure_policy(self):
        document = self.policy_document()
        document["extra"] = True
        self.write_policy(document)
        with self.assertRaises(ExecutionDenied):
            ExecutionPolicy.load(self.root)
        path = self.write_policy(self.policy_document())
        path.write_text('{"version":1,"version":2}', encoding="utf-8")
        with self.assertRaises(ExecutionDenied):
            ExecutionPolicy.load(self.root)
        self.write_policy(self.policy_document()).chmod(0o644)
        with self.assertRaisesRegex(ExecutionDenied, "^unsafe_permissions$"):
            ExecutionPolicy.load(self.root)

    def test_policy_file_aliases_denied(self):
        path = self.write_policy(self.policy_document())
        other = self.root / "other"
        os.link(path, other)
        with self.assertRaises(ExecutionDenied):
            ExecutionPolicy.load(self.root)
        other.unlink()
        path.unlink()
        path.symlink_to(self.program)
        with self.assertRaises(ExecutionDenied):
            ExecutionPolicy.load(self.root)

    def test_root_alias_and_permissions_denied(self):
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ExecutionDenied):
            protected_root(alias)
        self.root.chmod(0o755)
        with self.assertRaises(ExecutionDenied):
            protected_root(self.root)

    def test_millisecond_expiry_boundaries(self):
        self.check_profile(self.profile, now=999)
        with self.assertRaisesRegex(ExecutionDenied, "^capability_evidence_expired$"):
            self.check_profile(self.profile, now=1000)
        # One millisecond after now is current; equality is expired.
        self.check_profile(replace(
            self.profile, verification_expires_at_ms=100001,
            capabilities=(replace(self.profile.capabilities[0],
                                  expires_at_ms=100001),),
        ))
        for changed in (
            replace(self.profile, verification_expires_at_ms=100000),
            replace(self.profile, capabilities=(
                replace(self.profile.capabilities[0], expires_at_ms=100000),
            )),
        ):
            with self.subTest(profile=changed):
                with self.assertRaisesRegex(
                    ExecutionDenied, "^capability_evidence_expired$",
                ):
                    self.check_profile(changed)

    def test_capability_status_platform_and_presence(self):
        evidence = self.profile.capabilities[0]
        for capabilities in (
            (),
            (replace(evidence, status="observational"),),
            (replace(evidence, status="unsupported"),),
            (replace(evidence, platform="other-platform"),),
        ):
            with self.subTest(capabilities=capabilities):
                with self.assertRaisesRegex(ExecutionDenied, "^capability_unsupported$"):
                    self.check_profile(replace(self.profile, capabilities=capabilities))

    def test_executable_integrity_without_execution(self):
        verify_executable(self.profile)
        self.program.write_bytes(b"changed")
        with self.assertRaisesRegex(ExecutionDenied, "^executable_changed$"):
            verify_executable(self.profile)

    def test_no_retry_or_unsupported_environment_policy(self):
        with self.assertRaises(ExecutionDenied):
            replace(self.profile, retry_limit=1)
        with self.assertRaises(ExecutionDenied):
            replace(self.profile, environment_policy="inherit_everything")

    def test_private_read_is_bounded(self):
        path = self.write_policy(self.policy_document())
        with self.assertRaises(ExecutionDenied):
            read_private(path, 1)

    def test_profile_round_trip(self):
        self.assertEqual(ExecutorProfile.from_dict(self.profile.to_dict()), self.profile)


if __name__ == "__main__":
    unittest.main()
