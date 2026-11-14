"""The answer authorization is checked inside the transaction that consumes the answer (planning_identity).

PlanningIdentityBridge._accept_verified_locked and _claim_resume_locked read the RUN v3 control before any write and again after the
writes, before the transaction commits. A revocation (or a replaced authorization) that lands between the two reads rolls the whole
answer back: no answer row, no event, no knowledge entry, no claimed resume. A revocation after the commit does not undo what was
recorded (stated, not hidden), but it does stop the resume claim.
"""
import json
import unittest

from tests import test_planning_identity as identity_fixture
from tests.historical_planning_fixture import historical_answer_control
from tests.run_control import HOLD, answer_grant, authorize_v3, write_control
from super_agent.first_module import PlanningClaimPaused, PlanningError

OPERATOR = ('tenant', 'decision-chat', 'ou_decision_owner')


class AnswerGrantInTransactionTests(unittest.TestCase):
    setUp = identity_fixture.PlanningIdentityTests.setUp
    tearDown = identity_fixture.PlanningIdentityTests.tearDown
    bind = identity_fixture.PlanningIdentityTests.bind
    proof = identity_fixture.PlanningIdentityTests.proof

    def count(self, table):
        return self.gate.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]

    def nothing_consumed(self):
        self.assertEqual((self.count('planning_answers'), self.count('planning_identity_events'),
                          len(self.knowledge.list_entries(self.context, self.scope))), (0, 0, 0))
        self.assertFalse(self.gate.db.in_transaction)

    def during(self, owner, name, action):
        """Run `action` inside the transaction, just before `owner.name` (a write step) runs."""
        original = getattr(owner, name)

        def wrapped(*args, **kwargs):
            action()
            return original(*args, **kwargs)
        setattr(owner, name, wrapped)
        self.addCleanup(setattr, owner, name, original)

    def after(self, owner, name, action):
        """Run `action` inside the transaction, just after `owner.name` (a write step) returned, i.e. before the commit."""
        original = getattr(owner, name)

        def wrapped(*args, **kwargs):
            result = original(*args, **kwargs)
            action()
            return result
        setattr(owner, name, wrapped)
        self.addCleanup(setattr, owner, name, original)

    def test_a_revocation_after_the_answer_writes_and_before_the_commit_rolls_back(self):
        binding = self.bind()
        self.after(self.answers, '_accept_answer_locked', lambda: write_control(self.intake.control_dir, HOLD))
        with self.assertRaises(PlanningClaimPaused):
            self.bridge.accept(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_a_revocation_after_the_resume_writes_and_before_the_commit_rolls_back(self):
        binding = self.bind()
        self.bridge.accept(self.proof(binding), context=self.context)
        self.after(self.answers, '_claim_resume_locked', lambda: write_control(self.intake.control_dir, HOLD))
        with self.assertRaises(PlanningClaimPaused):
            self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'pending')

    def test_a_revocation_after_the_first_check_rolls_the_answer_back(self):
        binding = self.bind()
        self.during(self.answers, '_accept_answer_locked', lambda: write_control(self.intake.control_dir, HOLD))
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(caught.exception.reason, 'hold')
        self.nothing_consumed()

    def test_a_replaced_authorization_between_the_two_reads_rolls_the_answer_back(self):
        binding = self.bind()
        self.during(self.answers, '_accept_answer_locked',
                    lambda: historical_answer_control(self.intake, 'cmd', 'os', OPERATOR, authorization_id='another-one'))
        with self.assertRaises(PlanningError):
            self.bridge.accept(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_after_the_refusal_the_same_answer_is_accepted_once_authorized_again(self):
        binding = self.bind()
        write_control(self.intake.control_dir, HOLD)
        with self.assertRaises(PlanningClaimPaused):
            self.bridge.accept(self.proof(binding), context=self.context)
        self.nothing_consumed()
        historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)
        self.assertEqual(self.bridge.accept(self.proof(binding), context=self.context)['status'], 'decision_recorded')

    def test_every_other_control_state_refuses_before_any_write(self):
        binding = self.bind()
        question = json.loads(self.gate.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
        cases = {
            'gates off': (lambda: setattr(self.intake, 'listen_protocol', False), 'control_unavailable'),
            'missing': (lambda: (self.intake.control_dir / 'control.json').unlink(), 'control_unavailable'),
            'another operator': (lambda: historical_answer_control(self.intake, 'cmd', 'os', ('tenant', 'decision-chat', 'someone')),
                                 'answer_not_authorized'),
            'another tenant': (lambda: historical_answer_control(self.intake, 'cmd', 'os', ('other', 'decision-chat', 'ou_decision_owner')),
                               'answer_not_authorized'),
            'another card': (lambda: authorize_v3(self.intake.control_dir, ['cmd'], [self.source], [],
                                                  [answer_grant('cmd', 'os', 'b' * 64, OPERATOR)]), 'card_changed'),
        }
        for name, (stop, reason) in cases.items():
            with self.subTest(case=name):
                historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.bridge.accept(self.proof(binding), context=self.context)
                self.assertEqual(caught.exception.reason, reason)
                self.nothing_consumed()
        self.assertEqual(question['options'], ['Windows', 'Linux'])

    def test_a_revocation_inside_the_resume_claim_leaves_it_pending(self):
        binding = self.bind()
        self.bridge.accept(self.proof(binding), context=self.context)
        self.during(self.answers, '_claim_resume_locked', lambda: write_control(self.intake.control_dir, HOLD))
        with self.assertRaises(PlanningClaimPaused):
            self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'pending')

    def test_a_revocation_after_the_commit_does_not_undo_the_answer_but_stops_the_resume(self):
        """Counterexample stated on purpose: the control file is not part of the SQLite transaction."""
        binding = self.bind()
        self.assertEqual(self.bridge.accept(self.proof(binding), context=self.context)['status'], 'decision_recorded')
        write_control(self.intake.control_dir, HOLD)
        self.assertEqual(self.count('planning_answers'), 1)   # recorded before the revocation; not undone
        with self.assertRaises(PlanningClaimPaused):
            self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'pending')


if __name__ == '__main__':
    unittest.main()
