"""RUN v3 (docs/planning-run-protocol-v3.md): the answer to one named card needs a document that names its digest.

Parsing of the v3 document, the three gates, the callback checks (before any durable write, and again between the attempt marker and
the hub forward), the tie of resume_once to the answer entry, and the unchanged behavior with the gates off.
"""
import json
import time
import unittest

from tests import test_athena_planning_assembly as assembly_fixture
from tests.run_control import (HOLD, allow_card_answer, answer_grant, authorize_v2, authorize_v3, run_v3_document, send_grant,
                               write_control)
from super_agent.command_inbox import Source
from super_agent.first_module import PlanningClaimPaused, PlanningError
from super_agent.planning_hold import parse_run_document

OWNER = Source('tenant', 'command-app', 'command-chat', 'ou_command_owner')
DIGEST = 'a' * 64
WHO = ('tenant', 'oc_owner', 'ou_decision_owner')


def document(sends=(), answers=None, **changes):
    answers = [answer_grant('cmd', 'os', DIGEST, WHO)] if answers is None else answers
    value = run_v3_document(['cmd'], [OWNER], list(sends), list(answers), granted_at=time.time() - 60)
    for name, change in changes.items():
        change(value) if callable(change) else value.__setitem__(name, change)
    return value


def end_after(value, seconds):
    from datetime import datetime, timezone
    start = datetime.strptime(value['authorization']['granted_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
    return datetime.fromtimestamp(start + seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class ParsingTests(unittest.TestCase):
    def test_a_valid_listen_only_document_names_the_card_and_the_operator(self):
        authorization = parse_run_document(document(), accept_v2=True, accept_v3=True)
        self.assertEqual((authorization.protocol, authorization.sends), (3, frozenset()))
        (one,) = authorization.answers
        self.assertEqual((one.command_id, one.decision_key, one.card_sha256, one.operator), ('cmd', 'os', DIGEST, WHO))

    def test_without_the_third_gate_a_v3_document_is_invalid(self):
        for kwargs in ({}, {'accept_v2': True}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                parse_run_document(document(), **kwargs)

    def test_v1_and_v2_documents_never_name_an_answer(self):
        from tests.run_control import run_document, run_v2_document
        v1 = run_document(['cmd'], [OWNER], granted_at=time.time() - 60)
        v2 = run_v2_document(['cmd'], [OWNER], [send_grant('cmd', 'os', DIGEST, WHO)], granted_at=time.time() - 60)
        for value in (v1, v2):
            self.assertEqual(parse_run_document(value, accept_v2=True, accept_v3=True).answers, frozenset())
        for value in (v1, v2):   # and an `answers` key or listen_lark true is invalid there
            for bad in (lambda d: d['authorization'].__setitem__('answers', []), lambda d: d.__setitem__('listen_lark', True)):
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    changed = json.loads(json.dumps(value))
                    bad(changed)
                    parse_run_document(changed, accept_v2=True, accept_v3=True)

    def test_windows_two_hours_with_a_send_and_a_day_listen_only(self):
        sends = [send_grant('cmd', 'os', DIGEST, WHO)]
        listen_only = document()
        listen_only['authorization']['expires_at'] = end_after(listen_only, 24 * 3600)
        self.assertEqual(parse_run_document(listen_only, accept_v2=True, accept_v3=True).protocol, 3)
        with_send = document(sends=sends)
        with_send['authorization']['expires_at'] = end_after(with_send, 2 * 3600)
        self.assertEqual(len(parse_run_document(with_send, accept_v2=True, accept_v3=True).sends), 1)
        for name, value, seconds in (('send over 2h', document(sends=sends), 3 * 3600), ('listen over a day', document(), 25 * 3600)):
            with self.subTest(case=name), self.assertRaises(ValueError):
                value['authorization']['expires_at'] = end_after(value, seconds)
                parse_run_document(value, accept_v2=True, accept_v3=True)

    def test_every_invalid_v3_document_is_refused(self):
        def answers(*items):
            return lambda d: d['authorization'].__setitem__('answers', list(items))
        cases = {
            'nothing to send or answer': lambda d: (d['authorization'].__setitem__('answers', []), d['authorization'].__setitem__('sends', [])),
            'six answers': answers(*[answer_grant('cmd', 'k%d' % i, DIGEST, WHO) for i in range(6)]),
            'duplicate pair': answers(answer_grant('cmd', 'os', DIGEST, WHO), answer_grant('cmd', 'os', DIGEST, WHO)),
            'command not authorized': answers(answer_grant('other', 'os', DIGEST, WHO)),
            'bad digest': answers(answer_grant('cmd', 'os', 'A' * 64, WHO)),
            'extra key': answers(dict(answer_grant('cmd', 'os', DIGEST, WHO), extra=1)),
            'operator with a missing field': answers(dict(answer_grant('cmd', 'os', DIGEST, WHO), operator={'tenant_id': 't'})),
            'answers missing': lambda d: d['authorization'].pop('answers'),
            'listen_lark false': lambda d: d.__setitem__('listen_lark', False),
            'send_questions false': lambda d: d.__setitem__('send_questions', False),
        }
        for name, change in cases.items():
            with self.subTest(case=name), self.assertRaises(ValueError):
                value = document()
                change(value)
                parse_run_document(value, accept_v2=True, accept_v3=True)


class AnswerFlowTests(unittest.TestCase):
    """The assembly fixture (a delivered card and its callback; borrowed, not subclassed, so its own tests do not run again), with
    the gates and the v3 document under the test's control."""
    tearDown = assembly_fixture.AssemblyTests.tearDown
    deliver = assembly_fixture.AssemblyTests.deliver
    event = assembly_fixture.AssemblyTests.event
    job = assembly_fixture.AssemblyTests.job

    def setUp(self):
        assembly_fixture.AssemblyTests.setUp(self)
        self.command = self.task.intent.command_id
        self.intake = self.a.workbench.intake
        self.deliver()
        self.db = self.a.workbench.gate.db

    def rows(self, table):
        return self.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]

    def nothing_recorded(self):
        for table in ('lark_choice_evidence', 'lark_choice_forwarding'):
            if self.db.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
                self.assertEqual(self.rows(table), 0, table)
        self.assertEqual(self.forwarded, [])

    def test_with_the_gates_off_a_click_is_dropped_and_nothing_is_recorded(self):
        for value in (HOLD, document()):
            write_control(self.control, value)
            with self.assertRaises(PlanningClaimPaused):
                self.a.consumer.receive_sdk_callback(self.event())
            self.nothing_recorded()

    def test_a_v1_or_v2_document_never_lets_a_click_through_even_with_the_gates_on(self):
        digest = allow_card_answer(self.a, self.control, self.command, 'os', [self.owner])
        authorize_v2(self.control, [self.command], [self.owner], [send_grant(self.command, 'os', digest, ('tenant', 'oc_owner', 'ou_decision_owner'))])
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.a.consumer.receive_sdk_callback(self.event())
        self.assertEqual(caught.exception.reason, 'answer_not_authorized')
        self.nothing_recorded()

    def test_the_named_card_is_accepted_once(self):
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
        self.assertEqual(self.a.consumer.receive_sdk_callback(self.event())['status'], 'accepted_by_hub')
        self.assertEqual(len(self.forwarded), 1)
        self.assertEqual(self.a.consumer.receive_sdk_callback(self.event())['status'], 'already_accepted')
        self.assertEqual(len(self.forwarded), 1)

    def test_every_other_state_drops_the_click_before_any_write(self):
        digest = allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
        other = answer_grant
        cases = {
            'hold': (lambda: write_control(self.control, HOLD), 'hold'),
            'control_unavailable': (lambda: (self.control / 'control.json').unlink(), 'control_unavailable'),
            'authorization_expired': (lambda: setattr(self.intake, 'clock', lambda: time.time() + 100000), 'authorization_expired'),
            'another card': (lambda: authorize_v3(self.control, [self.command], [self.owner], [],
                                                  [other(self.command, 'os', 'b' * 64, WHO)]), 'card_changed'),
            'another operator': (lambda: authorize_v3(self.control, [self.command], [self.owner], [],
                                                      [other(self.command, 'os', digest, ('tenant', 'oc_owner', 'someone-else'))]),
                                 'answer_not_authorized'),
            'another key': (lambda: authorize_v3(self.control, [self.command], [self.owner], [],
                                                 [other(self.command, 'other', digest, WHO)]), 'answer_not_authorized'),
        }
        for name, (stop, reason) in cases.items():
            with self.subTest(case=name):
                self.intake.clock = time.time
                allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.a.consumer.receive_sdk_callback(self.event())
                self.assertEqual(caught.exception.reason, reason)
                self.nothing_recorded()
        self.intake.clock = time.time
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
        self.assertEqual(self.a.consumer.receive_sdk_callback(self.event())['status'], 'accepted_by_hub')   # the owner may click again

    def test_a_revocation_between_the_marker_and_the_forward_forwards_nothing(self):
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
        original, calls = self.a.consumer.authorize, []

        def revoke_on_second_call(*args):
            calls.append(1)
            if len(calls) == 2:
                write_control(self.control, HOLD)
            return original(*args)
        self.a.consumer.authorize = revoke_on_second_call
        with self.assertRaises(PlanningError):
            self.a.consumer.receive_sdk_callback(self.event())
        self.assertEqual(self.forwarded, [])
        self.assertEqual(self.db.execute('SELECT state FROM lark_choice_forwarding').fetchone()[0], 'attempted')   # reconcile, never resend

    def test_a_different_authorization_between_the_two_reads_forwards_nothing(self):
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False, authorization_id='auth-first')
        original, calls = self.a.consumer.authorize, []

        def replace_on_second_call(*args):
            calls.append(1)
            if len(calls) == 2:
                allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False, authorization_id='auth-second')
            return original(*args)
        self.a.consumer.authorize = replace_on_second_call
        with self.assertRaises(PlanningError):
            self.a.consumer.receive_sdk_callback(self.event())
        self.assertEqual(self.forwarded, [])

    def test_an_unreadable_callback_is_dropped(self):
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner], with_send=False)
        with self.assertRaises(PlanningError):
            self.a.consumer.receive_sdk_callback({'event': {}})
        self.nothing_recorded()


if __name__ == '__main__':
    unittest.main()
