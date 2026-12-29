"""RUN v2 (docs/planning-run-protocol-v2.md): the send of one named card needs a document that names its digest.

Parsing of the v2 document, the two gates, the early check in ScopedActiveTask.send_one, the sender's checks before and after the
attempt is recorded, the single-use ledger, and the read-only preview. With the send gate off (the default everywhere) nothing here
applies; the existing sender and active-task tests cover that unchanged behavior.
"""
import hashlib
import io
import json
import os
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
import time
import unittest

from tests import test_athena_active_task as active_fixture
from tests.run_control import HOLD, authorize, authorize_v2, run_v2_document, write_control
from super_agent import planning_card_preview
from super_agent.first_module import PlanningClaimPaused, PlanningError
from super_agent.planning_card_digest import card_digest
from super_agent.planning_card_preview import preview
from super_agent.planning_card_sender import PlanningCardSender
from super_agent.planning_hold import parse_run_document
from super_agent.command_inbox import Source

OWNER = Source('tenant', 'command-app', 'command-chat', 'ou_command_owner')
DIGEST = 'a' * 64


def grant(command='cmd', key='os', digest=DIGEST, recipient=('tenant', 'command-chat', 'ou_command_owner')):
    return {'command_id': command, 'decision_key': key, 'card_sha256': digest,
            'recipient': dict(zip(('tenant_id', 'chat_id', 'actor_id'), recipient))}


def document(**changes):
    value = run_v2_document(['cmd'], [OWNER], [grant()], granted_at=time.time() - 60)
    for name, change in changes.items():
        change(value) if callable(change) else value.__setitem__(name, change)
    return value


def time_after(value, seconds):
    from datetime import datetime, timezone
    start = datetime.strptime(value['authorization']['granted_at'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()
    return datetime.fromtimestamp(start + seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class ParsingTests(unittest.TestCase):
    def test_a_valid_document_names_the_card_and_the_recipient(self):
        authorization = parse_run_document(document(), accept_v2=True)
        self.assertEqual(authorization.protocol, 2)
        (one,) = authorization.sends
        self.assertEqual((one.command_id, one.decision_key, one.card_sha256), ('cmd', 'os', DIGEST))
        self.assertEqual(one.recipient, ('tenant', 'command-chat', 'ou_command_owner'))

    def test_the_recipient_is_the_decision_chat_not_necessarily_a_command_source(self):
        # In the real installation the card goes to the decision chat and operator, a different conversation from the command's.
        value = document()
        value['authorization']['sends'] = [grant(recipient=('tenant', 'oc_owner', 'ou_decision_owner'))]
        self.assertEqual(next(iter(parse_run_document(value, accept_v2=True).sends)).recipient, ('tenant', 'oc_owner', 'ou_decision_owner'))

    def test_the_window_may_be_exactly_two_hours(self):
        value = document()
        value['authorization']['expires_at'] = time_after(value, 2 * 3600)
        self.assertEqual(parse_run_document(value, accept_v2=True).expires_at - parse_run_document(value, accept_v2=True).granted_at, 7200)

    def test_without_the_second_gate_a_v2_document_is_invalid_like_any_other(self):
        with self.assertRaises(ValueError):
            parse_run_document(document())

    def test_v1_is_unchanged_and_never_names_a_card(self):
        from tests.run_control import run_document
        v1 = run_document(['cmd'], [OWNER], granted_at=time.time() - 60)
        self.assertEqual(parse_run_document(v1, accept_v2=True).sends, frozenset())
        self.assertEqual(parse_run_document(v1).protocol, 1)
        for bad in (lambda d: d['authorization'].__setitem__('sends', [grant()]), lambda d: d.__setitem__('send_questions', True)):
            with self.subTest(bad=bad):
                changed = run_document(['cmd'], [OWNER], granted_at=time.time() - 60)
                bad(changed)
                with self.assertRaises(ValueError):
                    parse_run_document(changed, accept_v2=True)

    def test_every_invalid_v2_document_is_refused(self):
        def sends(*items):
            return lambda d: d['authorization'].__setitem__('sends', list(items))
        long_window = lambda d: d['authorization'].__setitem__('expires_at', '2099-01-01T00:00:00Z')
        cases = {
            'no sends': sends(), 'six sends': sends(*[grant(key='k%d' % i) for i in range(6)]),
            'duplicate pair': sends(grant(), grant()),
            'command not authorized': sends(grant(command='other')),
            'bad digest': sends(grant(digest='A' * 64)), 'short digest': sends(grant(digest='a' * 63)),
            'extra key in a send': sends(dict(grant(), extra=1)), 'missing key': sends({k: v for k, v in grant().items() if k != 'recipient'}),
            'window over two hours': lambda d: d['authorization'].__setitem__('expires_at', time_after(d, 3 * 3600)),
            'window over a day': long_window,
            'questions off': lambda d: d.__setitem__('send_questions', False),
            'lark listening on': lambda d: d.__setitem__('listen_lark', True),
            'protocol 3': lambda d: d.__setitem__('protocol', 3),
            'protocol true': lambda d: d.__setitem__('protocol', True),
        }
        for name, change in cases.items():
            with self.subTest(case=name):
                value = document()
                change(value)
                with self.assertRaises(ValueError):
                    parse_run_document(value, accept_v2=True)


class SendFlowTests(unittest.TestCase):
    """The active-task fixture (borrowed, not subclassed, so its own tests do not run again), with the second gate on and a sender
    that knows its fixed recipient."""
    setUpBase = active_fixture.ActiveTaskTests.setUpBase
    tearDown = active_fixture.ActiveTaskTests.tearDown

    def setUp(self):
        active_fixture.ActiveTaskTests.setUp(self)
        self.command = self.original.command_id
        self.intake = self.a.workbench.intake
        self.recipient = ('tenant', 'oc_owner', 'ou_decision_owner')   # the decision chat and operator, not the command's conversation
        self.intake.send_protocol = True
        old = self.a.sender
        self.assembly_recipient = old.recipient   # what the assembly itself configured, before this fixture replaces the sender
        self.a.sender = PlanningCardSender(self.a.delivery, send_sdk=old.send, acknowledge_delivery=old.ack, enabled=True,
                                           recipient=self.recipient)
        self.controller.allow_send = True
        self.db = self.a.workbench.gate.db

    def ready(self):
        """Claimed and published: the question exists, so its digest can be computed."""
        self.controller.prepare()
        self.controller.publish_question()
        return preview(str(self.a.path), self.command, 'os')['card_sha256']

    def authorize(self, digest, **changes):
        sends = [grant(self.command, 'os', digest, changes.get('recipient', self.recipient))]
        authorize_v2(self.control, [self.command], [self.owner], sends, **{k: v for k, v in changes.items() if k == 'authorization_id'})

    def phase(self):
        return self.db.execute('SELECT phase FROM athena_active_task').fetchone()[0]

    def count(self, table):
        return self.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]

    def nothing_happened(self, phase='question_acknowledged'):
        self.assertEqual((self.phase(), self.sent, self.count('planning_card_send_attempts'),
                          self.count('planning_send_authorizations')), (phase, [], 0, 0))

    def test_the_assembly_configures_the_sender_with_the_decision_chat_and_operator(self):
        self.assertEqual(self.assembly_recipient, self.recipient)

    # -- the gates ---------------------------------------------------------------------------------------
    def test_a_v1_authorization_is_no_longer_enough_to_send_when_the_gate_is_on(self):
        self.ready()   # the v1 document from the fixture covers the claim and the question
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.send_one()
        self.assertEqual(caught.exception.reason, 'send_not_authorized')
        self.nothing_happened()

    def test_the_gate_off_refuses_a_valid_v2_document_even_for_the_claim_steps(self):
        digest = self.ready()
        self.authorize(digest)
        self.intake.send_protocol = False
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.send_one()   # a v2 document is invalid while the gate is off, so nothing is authorized at all
        self.assertEqual(caught.exception.reason, 'control_unavailable')
        self.nothing_happened()

    def test_hold_and_a_missing_or_expired_control_refuse_before_any_phase_change(self):
        digest = self.ready()
        cases = {'hold': (lambda: write_control(self.control, HOLD)),
                 'control_unavailable': (lambda: (self.control / 'control.json').unlink()),
                 'authorization_expired': (lambda: setattr(self.intake, 'clock', lambda: time.time() + 7200))}
        for reason, stop in cases.items():
            with self.subTest(reason=reason):
                self.intake.clock = time.time
                self.authorize(digest)
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.controller.send_one()
                self.assertEqual(caught.exception.reason, reason)
                self.nothing_happened()

    # -- the exact card ----------------------------------------------------------------------------------
    def test_the_named_card_is_sent_once_and_recorded_against_its_authorization(self):
        digest = self.ready()
        self.authorize(digest, authorization_id='auth-send-1')
        result = self.controller.send_one()
        self.assertEqual(result['status'], 'delivered_and_bound')
        self.assertEqual(len(self.sent), 1)
        row = self.db.execute('SELECT * FROM planning_send_authorizations').fetchone()
        self.assertEqual((row['command_id'], row['decision_key'], row['authorization_id'], row['card_sha256']),
                         (self.command, 'os', 'auth-send-1', digest))
        with self.assertRaises(PlanningError):
            self.controller.send_one()   # no second send: the phase, the attempt row and the ledger all say it happened
        self.assertEqual((len(self.sent), self.count('planning_send_authorizations')), (1, 1))

    def test_a_card_whose_content_differs_from_the_authorized_one_is_refused_before_anything_changes(self):
        self.ready()
        self.authorize('b' * 64)   # an authorization for some other card text
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.send_one()
        self.assertEqual(caught.exception.reason, 'card_changed')
        self.nothing_happened()

    def test_a_question_that_changes_after_the_authorization_is_refused(self):
        digest = self.ready()
        self.authorize(digest)
        with self.db:
            ask = json.loads(self.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
            ask['text'] += ' (edited)'
            self.db.execute('UPDATE planning_questions SET ask_json=?', (json.dumps(ask, ensure_ascii=False),))
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.send_one()
        self.assertEqual(caught.exception.reason, 'card_changed')
        self.nothing_happened()

    def test_another_recipient_another_key_and_another_command_are_not_authorized(self):
        digest = self.ready()
        other_chat = ('tenant', 'elsewhere', 'ou_decision_owner')
        for name, sends in (('recipient', [grant(self.command, 'os', digest, other_chat)]),
                            ('key', [grant(self.command, 'other-key', digest, self.recipient)])):
            with self.subTest(case=name):
                authorize_v2(self.control, [self.command], [self.owner], sends)
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.controller.send_one()
                self.assertEqual(caught.exception.reason, 'send_not_authorized')
                self.nothing_happened()

    # -- between the record and the network call ---------------------------------------------------------
    def intercept(self, on_call):
        """Run `on_call(n)` just before the n-th require_send_grant of this send: 1 task, 2 sender, 3 sender again."""
        original, calls = self.intake.require_send_grant, []

        def wrapped(*args, **kwargs):
            calls.append(1)
            on_call(len(calls))
            return original(*args, **kwargs)
        self.intake.require_send_grant = wrapped
        return calls

    def test_a_revocation_after_the_attempt_is_recorded_and_before_the_network_call_sends_nothing(self):
        digest = self.ready()
        self.authorize(digest)
        self.intercept(lambda n: write_control(self.control, HOLD) if n == 3 else None)
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.send_one()
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertEqual(self.sent, [])   # nothing went out
        self.assertEqual(self.db.execute('SELECT state FROM planning_card_send_attempts').fetchone()[0], 'attempted')
        self.assertEqual(self.count('planning_send_authorizations'), 1)   # recorded: reconcile, never resend
        with self.assertRaises(PlanningError):
            self.a.sender.send_one(self.command, 'os', dict(self.worker.receipts[0][1]['ask'][0], id=20, version=1, kind='ask'))
        self.assertEqual(self.sent, [])

    def test_a_different_authorization_appearing_between_the_two_reads_sends_nothing(self):
        digest = self.ready()
        self.authorize(digest, authorization_id='auth-first')
        self.intercept(lambda n: self.authorize(digest, authorization_id='auth-second') if n == 3 else None)
        with self.assertRaises(PlanningError):
            self.controller.send_one()
        self.assertEqual(self.sent, [])

    def test_the_sender_needs_its_fixed_recipient_when_the_gate_is_on(self):
        old = self.a.sender
        with self.assertRaises(PlanningError):
            PlanningCardSender(self.a.delivery, send_sdk=old.send, acknowledge_delivery=old.ack, enabled=True)
        with self.assertRaises(PlanningError):
            PlanningCardSender(self.a.delivery, send_sdk=old.send, acknowledge_delivery=old.ack, enabled=True, recipient=('a', 'b'))

    # -- the preview -------------------------------------------------------------------------------------
    def snapshot(self):
        root = Path(self.a.path).parent
        return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}

    def test_the_preview_is_read_only_and_prints_the_digest_the_sender_checks(self):
        digest = self.ready()
        before = self.snapshot()
        shown = preview(str(self.a.path), self.command, 'os')
        self.assertEqual(self.snapshot(), before)   # no file created or changed (database, journal, control)
        ask = json.loads(self.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
        self.assertEqual(shown['card_sha256'], digest)
        self.assertEqual(digest, card_digest(self.command, 'os', ask))
        self.assertEqual((shown['title'], shown['options']), (ask['title'], ask['options']))
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(planning_card_preview.main(['--db', str(self.a.path), '--command-id', self.command, '--decision-key', 'os']), 0)
        self.assertEqual(json.loads(out.getvalue())['card_sha256'], digest)
        self.assertEqual(self.snapshot(), before)

    def test_the_preview_of_a_question_that_does_not_exist_yet_fails_without_writing(self):
        before = self.snapshot()
        err = io.StringIO()
        with redirect_stderr(err):
            self.assertEqual(planning_card_preview.main(['--db', str(self.a.path), '--command-id', self.command, '--decision-key', 'os']), 1)
        self.assertEqual(self.snapshot(), before)


if __name__ == '__main__':
    unittest.main()
