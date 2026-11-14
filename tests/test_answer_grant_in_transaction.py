"""Answer consumption and revocation are linearized by the control lock (super_agent/control_lock.py).

PlanningIdentityBridge.accept / claim_resume and the identity workbench's batch hold the SHARED control lock from the RUN v3 read
until their COMMIT; a writer replaces the control document under the EXCLUSIVE lock. So a revocation either lands before the read
(the consumption refuses, nothing is written) or waits until the consumption's commit is durable (the consumption is ordered before
it). The final check names the card, the tenant, the operator AND the installation's decision chat.
"""
import threading
import time
import unittest

from tests import test_planning_identity as identity_fixture
from tests.historical_planning_fixture import historical_answer_control
from tests.run_control import HOLD, answer_grant, authorize_v3, write_control
from super_agent import control_lock
from super_agent.first_module import PlanningClaimPaused, PlanningError
from super_agent.planning_identity import PlanningIdentityBridge

OPERATOR = ('tenant', 'decision-chat', 'ou_decision_owner')


class AnswerGrantLinearizationTests(unittest.TestCase):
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

    def revoke_during(self, owner, name):
        """Right after owner.name returns (writes done, COMMIT not yet), start a revocation in another thread and record whether it
        is still waiting 0.3 s later. The consuming thread stays the database's own thread."""
        seen = {}
        original = getattr(owner, name)

        def wrapped(*args, **kwargs):
            result = original(*args, **kwargs)
            revoker = threading.Thread(target=lambda: write_control(self.intake.control_dir, HOLD))
            revoker.start()
            time.sleep(0.3)
            seen['waiting_inside_the_consumption'] = revoker.is_alive()
            seen['revoker'] = revoker
            return result
        setattr(owner, name, wrapped)
        self.addCleanup(setattr, owner, name, original)
        return seen

    # -- the linearization point ------------------------------------------------------------------------------
    def test_a_revocation_after_the_last_read_and_before_the_commit_waits_and_is_ordered_after(self):
        binding = self.bind()
        seen = self.revoke_during(self.answers, '_accept_answer_locked')
        receipt = self.bridge.accept(self.proof(binding), context=self.context)
        seen['revoker'].join(10)
        self.assertTrue(seen['waiting_inside_the_consumption'])   # the revocation could not take effect inside the consumption
        self.assertFalse(seen['revoker'].is_alive())               # and took effect right after the commit
        self.assertEqual(receipt['status'], 'decision_recorded')   # ordered before the revocation: recorded
        self.assertEqual(self.count('planning_answers'), 1)
        with self.assertRaises(PlanningClaimPaused):                # everything after the revocation refuses
            self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'pending')

    def test_a_revocation_waiting_on_a_resume_claim_is_ordered_after_it(self):
        binding = self.bind()
        self.bridge.accept(self.proof(binding), context=self.context)
        seen = self.revoke_during(self.answers, '_claim_resume_locked')
        result = self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        seen['revoker'].join(10)
        self.assertTrue(seen['waiting_inside_the_consumption'])
        self.assertEqual(result['command_id'], 'cmd')
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'claimed')

    def test_a_revocation_before_the_read_refuses_and_writes_nothing(self):
        binding = self.bind()
        write_control(self.intake.control_dir, HOLD)
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(caught.exception.reason, 'hold')
        self.nothing_consumed()
        historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)   # authorized again: the same answer is accepted once
        self.assertEqual(self.bridge.accept(self.proof(binding), context=self.context)['status'], 'decision_recorded')

    def test_the_locked_steps_refuse_without_the_shared_lock(self):
        binding = self.bind()
        with self.gate.db:
            self.gate.db.execute('BEGIN IMMEDIATE')
            with self.assertRaisesRegex(PlanningError, 'shared control lock'):
                self.bridge._accept_verified_locked(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_a_missing_lock_file_refuses(self):
        binding = self.bind()
        (self.intake.control_dir / control_lock.LOCK_NAME).unlink()
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(caught.exception.reason, 'control_unavailable')
        self.nothing_consumed()

    # -- what the final check names ---------------------------------------------------------------------------
    def test_the_same_authorization_id_for_another_chat_is_refused(self):
        binding = self.bind()
        for name, operator in (('another chat', ('tenant', 'another-chat', 'ou_decision_owner')),
                               ('another operator', ('tenant', 'decision-chat', 'someone-else')),
                               ('another tenant', ('other', 'decision-chat', 'ou_decision_owner'))):
            with self.subTest(case=name):
                historical_answer_control(self.intake, 'cmd', 'os', operator)   # same authorization id every time
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.bridge.accept(self.proof(binding), context=self.context)
                self.assertEqual(caught.exception.reason, 'answer_not_authorized')
                self.nothing_consumed()

    def test_a_bridge_without_the_installations_decision_chat_consumes_nothing(self):
        binding = self.bind()
        unbound = PlanningIdentityBridge(self.answers, verifier=identity_fixture.TestOnlyVerifier(), decision_endpoint=self.endpoint,
                                         authorities=['trusted-verifier'])
        with self.assertRaises(PlanningClaimPaused):
            unbound.accept(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_gates_off_or_another_card_refuse_before_any_write(self):
        binding = self.bind()
        for name, (stop, reason) in {
                'gates off': (lambda: setattr(self.intake, 'listen_protocol', False), 'control_unavailable'),
                'another card': (lambda: authorize_v3(self.intake.control_dir, ['cmd'], [self.source], [],
                                                      [answer_grant('cmd', 'os', 'b' * 64, OPERATOR)]), 'card_changed')}.items():
            with self.subTest(case=name):
                historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.bridge.accept(self.proof(binding), context=self.context)
                self.assertEqual(caught.exception.reason, reason)
                self.nothing_consumed()

    def test_a_writer_cannot_take_the_exclusive_lock_while_a_consumer_holds_the_shared_one(self):
        with control_lock.shared(self.intake.control_dir):
            with self.assertRaises(BlockingIOError):
                with control_lock.exclusive(self.intake.control_dir, timeout=0.2):
                    pass
        with control_lock.exclusive(self.intake.control_dir, timeout=1):   # and it can once the consumer is done
            pass


if __name__ == '__main__':
    unittest.main()
