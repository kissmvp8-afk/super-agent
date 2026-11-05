import dataclasses
import unittest
from unittest.mock import patch

from super_agent.executors import (
    ContractError, ExecutionAdapter, ExecutionRequest, ExecutionResult,
    FakeExecutor, Outcome, RawArtifact, Role,
)

SHA = 'a' * 40


class ExecutorTests(unittest.TestCase):
    def request(self, role=Role.REVIEWER, revision=SHA):
        return ExecutionRequest('request-1', role, b'review\r\n\xff', revision)

    def result(self, outcome=Outcome.PASS, **changes):
        fields = dict(request_id='request-1', role=Role.REVIEWER, revision=SHA,
                      outcome=outcome, raw_report=b'\x00\xff\r\n  ')
        fields.update(changes)
        return ExecutionResult(**fields)

    def test_default_disabled_without_external_actions(self):
        with patch('subprocess.Popen', side_effect=AssertionError('process')), \
                patch('socket.socket', side_effect=AssertionError('network')), \
                patch('os.getenv', side_effect=AssertionError('credentials')):
            result = ExecutionAdapter(Role.REVIEWER, 'operator-profile').execute(self.request())
        self.assertEqual(result.outcome, Outcome.DISABLED)
        self.assertFalse(result.passed)
        self.assertFalse(result.isolation_enforced)
        self.assertTrue(result.simulated)

    def test_raw_bytes_unchanged(self):
        artifact = RawArtifact('report', b'\xef\xbb\xbf\xff\x00\r\n  ')
        expected = self.result(artifacts=(artifact,))
        adapter = ExecutionAdapter(Role.REVIEWER, 'opaque', FakeExecutor(expected))
        actual = adapter.execute(self.request())
        self.assertIs(actual, expected)
        self.assertEqual(actual.artifacts[0].data, artifact.data)
        self.assertEqual(actual.raw_report, b'\x00\xff\r\n  ')
        self.assertTrue(actual.passed)
        self.assertFalse(adapter.isolation_enforced)

    def test_roles_and_binding_are_immutable(self):
        adapter = ExecutionAdapter(Role.REVIEWER, 'opaque')
        with self.assertRaises(dataclasses.FrozenInstanceError):
            adapter.role = Role.DEVELOPER
        with self.assertRaises(dataclasses.FrozenInstanceError):
            adapter.profile_ref = 'changed'
        with self.assertRaises(ContractError):
            adapter.execute(self.request(role=Role.DEVELOPER))

    def test_reviews_require_fixed_revision(self):
        for role in (Role.REVIEWER, Role.VISUAL):
            for revision in (None, '', 'main', 'HEAD', 'abc123', 'A' * 40, '../foo'):
                with self.subTest(role=role, revision=revision), self.assertRaises(ContractError):
                    self.request(role, revision)
            self.request(role, 'b' * 64)
        self.request(Role.DEVELOPER, None)

    def test_unknown_error_and_failure_never_pass(self):
        for outcome in (Outcome.FAIL, Outcome.UNKNOWN, Outcome.ERROR, Outcome.DISABLED):
            result = self.result(outcome)
            self.assertFalse(ExecutionAdapter(Role.REVIEWER, 'p', FakeExecutor(result))
                             .execute(self.request()).passed)
        with self.assertRaises(ContractError):
            self.result(outcome='pass')
        with self.assertRaises(ContractError):
            self.result(error='transport failed')

    def test_stale_or_wrong_binding_fails_closed(self):
        for changes in ({'revision': 'b' * 40}, {'request_id': 'other'},
                        {'role': Role.DEVELOPER}):
            result = ExecutionAdapter(Role.REVIEWER, 'p', FakeExecutor(self.result(**changes)))
            self.assertEqual(result.execute(self.request()).outcome, Outcome.ERROR)

    def test_exception_is_error_not_leaked(self):
        fake = FakeExecutor(RuntimeError('secret should not be shown'))
        result = ExecutionAdapter(Role.REVIEWER, 'p', fake).execute(self.request())
        self.assertEqual(result.outcome, Outcome.ERROR)
        self.assertEqual(result.error, 'RuntimeError')
        self.assertFalse(result.passed)

    def test_only_fake_can_be_injected(self):
        with self.assertRaises(ContractError):
            ExecutionAdapter(Role.DEVELOPER, 'p', lambda request: None)
        class OtherFake(FakeExecutor):
            pass
        with self.assertRaises(ContractError):
            ExecutionAdapter(Role.REVIEWER, 'p', OtherFake(self.result()))
        malformed = ExecutionAdapter(Role.REVIEWER, 'p', FakeExecutor(None))
        self.assertEqual(malformed.execute(self.request()).outcome, Outcome.ERROR)

    def test_byte_and_tuple_contracts(self):
        with self.assertRaises(ContractError):
            RawArtifact('x', bytearray(b'x'))
        with self.assertRaises(ContractError):
            ExecutionRequest('r', Role.DEVELOPER, 'text')
        with self.assertRaises(ContractError):
            self.result(raw_report='text')
        with self.assertRaises(ContractError):
            self.result(artifacts=[])
        a = RawArtifact('x', b'x')
        with self.assertRaises(ContractError):
            self.result(artifacts=(a, a))
        with self.assertRaises(ContractError):
            ExecutionAdapter('reviewer', 'p')
        with self.assertRaises(ContractError):
            ExecutionAdapter(Role.REVIEWER, '')


if __name__ == '__main__':
    unittest.main()
