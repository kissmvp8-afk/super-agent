"""Control documents are parsed as strict JSON, command_ids is validated before anything uses it, and the final claim re-check also
re-checks the source (docs/planning-run-protocol.md, sections 3 and 5)."""
import json
import os
from pathlib import Path
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_planning_run_protocol import Base, NOW, OWNER, OTHER   # noqa: E402
from run_control import HOLD, run_document, write_control   # noqa: E402
from super_agent import planning_hold   # noqa: E402
from super_agent.planning_hold import parse_run_document, strict_json   # noqa: E402


def raw_control(root, text):
    """Write control.json bytes as given (owner-only), bypassing json.dumps."""
    root = Path(root)
    os.chmod(root, 0o700)
    path = root / 'control.json.new'
    path.write_bytes(text if type(text) is bytes else text.encode('utf-8'))
    path.chmod(0o600)
    os.replace(path, root / 'control.json')


class StrictJSONTests(Base):
    def valid_text(self):
        return json.dumps(run_document(['command-1'], [OWNER], granted_at=NOW - 60))

    def test_a_valid_document_still_claims(self):
        raw_control(self.control, self.valid_text())
        self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')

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
            'byte order mark': '﻿' + valid,
            'invalid UTF-8': valid.encode('utf-8').replace(b'"owner"', b'"\xff"', 1),
        }
        for name, text in cases.items():
            with self.subTest(case=name):
                raw_control(self.control, text)
                self.refused('control_unavailable')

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


class CommandIdsFirstTests(Base):
    def test_unhashable_or_wrong_command_ids_are_a_validation_failure_not_a_crash(self):
        for accept in ({}, {'accept_v2': True, 'accept_v3': True}):
            for bad in ([{'a': 1}], [['x']], 'command-1', None, [], ['x'] * 21, ['x', 'x'], [1]):
                with self.subTest(accept=accept, bad=bad):
                    value = run_document(['command-1'], [OWNER], granted_at=NOW - 60)
                    value['authorization']['command_ids'] = bad
                    with self.assertRaises(ValueError):   # ValueError from validation, never TypeError from set()
                        parse_run_document(value, **accept)

    def test_a_v3_document_with_unhashable_command_ids_fails_validation_before_its_answers_are_read(self):
        from run_control import answer_grant, run_v3_document
        value = run_v3_document(['command-1'], [OWNER], [], [answer_grant('command-1', 'k', 'a' * 64, ('t', 'c', 'a'))],
                                granted_at=NOW - 60)
        value['authorization']['command_ids'] = [{'unhashable': True}]
        with mock.patch.object(planning_hold, '_answer_grants', side_effect=AssertionError('read before command_ids')):
            with self.assertRaises(ValueError):
                parse_run_document(value, accept_v2=True, accept_v3=True)


class SourceRecheckTests(Base):
    def test_a_source_removed_under_the_same_authorization_id_mid_claim_refuses(self):
        """Step 6 now re-checks the source too: same id, same command, window still open, but this source was taken out."""
        self.grant(sources=(OWNER, OTHER))
        before = self.snapshot()
        from super_agent import preflight_bindings
        original = preflight_bindings.claim_locked

        def rewrite_then_claim(*args, **kwargs):
            write_control(self.control, run_document(['command-1'], [OTHER], granted_at=NOW - 60))   # same default id 'auth-1'
            return original(*args, **kwargs)
        with mock.patch.object(preflight_bindings, 'claim_locked', side_effect=rewrite_then_claim):
            from super_agent.first_module import PlanningClaimPaused
            with self.assertRaises(PlanningClaimPaused) as caught:
                self.intake.claim_for_planning('command-1', claim_id='worker')
        self.assertEqual(caught.exception.reason, 'revoked')
        self.assertEqual(self.snapshot(), before)

    def test_the_same_rewrite_that_keeps_the_source_still_claims(self):
        self.grant(sources=(OWNER, OTHER))
        from super_agent import preflight_bindings
        original = preflight_bindings.claim_locked

        def rewrite_then_claim(*args, **kwargs):
            write_control(self.control, run_document(['command-1'], [OWNER], granted_at=NOW - 60))
            return original(*args, **kwargs)
        with mock.patch.object(preflight_bindings, 'claim_locked', side_effect=rewrite_then_claim):
            self.assertEqual(self.intake.claim_for_planning('command-1', claim_id='worker').state, 'planning_claimed')


if __name__ == '__main__':
    unittest.main()
