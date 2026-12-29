"""Control documents are parsed as strict JSON, and command_ids is validated before anything uses it.

These checks stay with the desktop-packaged planning_hold reader. Claim-path tests that needed the
archived Athena intake live under archive/server-prototypes/tests/.
"""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_control import HOLD, answer_grant, run_document, run_v3_document, write_control   # noqa: E402
from super_agent import planning_hold   # noqa: E402
from super_agent.command_inbox import Source   # noqa: E402
from super_agent.planning_hold import parse_run_document, strict_json   # noqa: E402

NOW = 1_800_000_000.0
OWNER = Source('tenant', 'app', 'chat', 'owner')


def raw_control(root, text):
    """Write control.json bytes as given (owner-only), bypassing json.dumps."""
    root = Path(root)
    os.chmod(root, 0o700)
    path = root / 'control.json.new'
    path.write_bytes(text if type(text) is bytes else text.encode('utf-8'))
    path.chmod(0o600)
    os.replace(path, root / 'control.json')


class StrictJSONTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.control = Path(self.tmp.name) / 'control'
        self.control.mkdir(mode=0o700)

    def valid_text(self):
        return json.dumps(run_document(['command-1'], [OWNER], granted_at=NOW - 60))

    def test_a_valid_document_still_parses(self):
        raw_control(self.control, self.valid_text())
        kind, authorization = planning_hold.read_control(self.control)
        self.assertEqual(kind, 'run')
        self.assertEqual(authorization.command_ids, frozenset(['command-1']))

    def test_every_non_strict_document_is_control_unavailable(self):
        valid = self.valid_text()
        cases = {
            'duplicate top-level key (last would win)': valid[:-1] + ', "mode": "run"}',
            'duplicate key inside the authorization': valid.replace('"id": ', '"id": "shadow", "id": ', 1),
            'duplicate key inside a source': valid.replace('"actor_id": "owner"', '"actor_id": "other", "actor_id": "owner"', 1),
            'NaN': valid.replace('"protocol": 1', '"protocol": NaN', 1),
            'Infinity': valid.replace('"protocol": 1', '"protocol": Infinity', 1),
            'overflowing float': valid.replace('"protocol": 1', '"protocol": 1e400', 1),
            'trailing data': valid + ' {}',
            'byte order mark': '\ufeff' + valid,
            'invalid UTF-8': valid.encode('utf-8').replace(b'"owner"', b'"\xff"', 1),
        }
        for name, text in cases.items():
            with self.subTest(case=name):
                raw_control(self.control, text)
                with self.assertRaises(ValueError):
                    planning_hold.load_control(self.control)
                self.assertEqual(planning_hold.classify(self.control), 'invalid')

    def test_a_duplicate_key_in_a_hold_document_is_not_hold(self):
        raw_control(self.control, json.dumps(HOLD)[:-1] + ', "mode": "hold"}')
        with self.assertRaises(ValueError):
            planning_hold.load_control(self.control)
        self.assertEqual(planning_hold.classify(self.control), 'invalid')

    def test_strict_json_directly(self):
        self.assertEqual(strict_json(b'{"a": [1, 2.5]}'), {'a': [1, 2.5]})
        for text in (b'{"a": 1, "a": 2}', b'[NaN]', b'[-Infinity]', b'[1e999]', b'\xef\xbb\xbf{}', b'{} x'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                strict_json(text)


class CommandIdsFirstTests(unittest.TestCase):
    def test_unhashable_or_wrong_command_ids_are_a_validation_failure_not_a_crash(self):
        for accept in ({}, {'accept_v2': True, 'accept_v3': True}):
            for bad in ([{'a': 1}], [['x']], 'command-1', None, [], ['x'] * 21, ['x', 'x'], [1]):
                with self.subTest(accept=accept, bad=bad):
                    value = run_document(['command-1'], [OWNER], granted_at=NOW - 60)
                    value['authorization']['command_ids'] = bad
                    with self.assertRaises(ValueError):   # ValueError from validation, never TypeError from set()
                        parse_run_document(value, **accept)

    def test_a_v3_document_with_unhashable_command_ids_fails_validation_before_its_answers_are_read(self):
        value = run_v3_document(['command-1'], [OWNER], [], [answer_grant('command-1', 'k', 'a' * 64, ('t', 'c', 'a'))],
                                granted_at=NOW - 60)
        value['authorization']['command_ids'] = [{'unhashable': True}]
        with mock.patch.object(planning_hold, '_answer_grants', side_effect=AssertionError('read before command_ids')):
            with self.assertRaises(ValueError):
                parse_run_document(value, accept_v2=True, accept_v3=True)


if __name__ == '__main__':
    unittest.main()
