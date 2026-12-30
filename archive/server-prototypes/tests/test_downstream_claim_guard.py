"""The question claim and the resume claim check the control before any read or write (docs/hold-proof.md, section 6).

PlanningDecisionGate.claim_hub_ask, LocalPlanningWorkbench.prepare_question, the resume claim of PlanningAnswers (and so of the
identity bridge and the identity workbench) and resume_batch_from_hub: under HOLD, with the code gate off, or with a missing or
expired authorization, nothing is claimed, read from the hub or written; the same call works once an authorization is in force.
The fixtures here authorize DOWNSTREAM stages only (tests/historical_planning_fixture.py): they name no real command, so they
never permit the claim of a task itself.
"""
import time
import unittest

from tests import test_planning_workbench as workbench_fixture
from tests.run_control import HOLD, authorize, write_control
from super_agent.command_inbox import Source
from super_agent.first_module import PlanningClaimPaused


class DownstreamClaimGuardTests(unittest.TestCase):
    setUp = workbench_fixture.PlanningWorkbenchTests.setUp
    open = workbench_fixture.PlanningWorkbenchTests.open
    start = workbench_fixture.PlanningWorkbenchTests.start
    prepare = workbench_fixture.PlanningWorkbenchTests.prepare
    resume = workbench_fixture.PlanningWorkbenchTests.resume

    def tearDown(self):
        self.w.close()
        self.tmp.cleanup()

    # -- helpers ---------------------------------------------------------------------------------------------
    @property
    def control(self):
        return self.w.intake.control_dir

    def count(self, table, where='1=1'):
        return self.w.gate.db.execute(f'SELECT count(*) FROM {table} WHERE {where}').fetchone()[0]

    def authorize_again(self):
        authorize(self.control, ['seeded-by-a-historical-claim'], [self.owner])

    def refusals(self):
        """Every way the control can stop a step, as (reason, make-it-so, restore) triples."""
        gate_on = lambda: setattr(self.w.intake, 'run_protocol', True)
        return {
            'hold': (lambda: write_control(self.control, HOLD), self.authorize_again),
            'control_unavailable': (lambda: (self.control / 'control.json').unlink(), self.authorize_again),
            'authorization_expired': (lambda: authorize(self.control, ['seeded-by-a-historical-claim'], [self.owner], ttl=1)
                                      or setattr(self.w.intake, 'clock', lambda: time.time() + 7200), lambda: (
                                          setattr(self.w.intake, 'clock', time.time), self.authorize_again())),
            'code gate off': (lambda: setattr(self.w.intake, 'run_protocol', False), gate_on),
        }

    # -- the question claim ----------------------------------------------------------------------------------
    def test_prepare_question_claims_nothing_when_the_control_refuses(self):
        request = self.start()
        command = request.intent.command_id
        for reason, (stop, restore) in self.refusals().items():
            with self.subTest(reason=reason):
                stop()
                with self.assertRaises(PlanningClaimPaused):
                    self.w.prepare_question(command, 'os')
                self.assertEqual((self.count('planning_questions'), self.count('planning_questions', "state='claimed'")), (0, 0))
                restore()
        self.assertEqual(self.w.prepare_question(command, 'os')['status'], 'question_prepared')
        self.assertEqual(self.count('planning_questions', "state='claimed'"), 1)

    def test_claim_hub_ask_claims_nothing_when_the_control_refuses(self):
        command = self.start().intent.command_id
        for reason, (stop, restore) in self.refusals().items():
            with self.subTest(reason=reason):
                stop()
                with self.assertRaises(PlanningClaimPaused):
                    self.w.gate.claim_hub_ask(command, 'os', context=self.w.context)
                self.assertEqual(self.count('planning_questions'), 0)
                restore()
        self.assertEqual(self.w.gate.claim_hub_ask(command, 'os', context=self.w.context)['key'][:12], 'sa-planning-')

    def test_a_refused_question_claim_does_not_burn_the_question(self):
        command = self.start().intent.command_id
        write_control(self.control, HOLD)
        with self.assertRaises(PlanningClaimPaused):
            self.w.prepare_question(command, 'os')
        self.authorize_again()
        self.assertEqual(self.w.prepare_question(command, 'os')['status'], 'question_prepared')

    # -- the resume claim ------------------------------------------------------------------------------------
    def accepted_but_not_claimed(self):
        self.prepare()
        command = self.request.intent.command_id
        self.w.answers.accept_answer(command, 'os', dict(self.boundary.answer), context=self.w.context)
        self.assertEqual(self.count('planning_answers', "resume_state='pending'"), 1)
        return command

    def test_the_resume_claim_leaves_the_answer_pending_when_the_control_refuses(self):
        command = self.accepted_but_not_claimed()
        for reason, (stop, restore) in self.refusals().items():
            with self.subTest(reason=reason):
                stop()
                with self.assertRaises(PlanningClaimPaused):
                    self.w.answers.claim_resume(command, 'os', context=self.w.context)
                self.assertEqual(self.count('planning_answers', "resume_state='pending'"), 1)
                restore()
        self.assertEqual(self.w.answers.claim_resume(command, 'os', context=self.w.context)['command_id'], command)
        self.assertEqual(self.count('planning_answers', "resume_state='claimed'"), 1)

    def test_resume_from_hub_reads_nothing_and_writes_nothing_when_the_control_refuses(self):
        self.prepare()
        reads = []
        original = self.boundary.read_answer
        self.boundary.read_answer = lambda reference: reads.append(reference) or original(reference)
        for reason, (stop, restore) in self.refusals().items():
            with self.subTest(reason=reason):
                stop()
                with self.assertRaises(PlanningClaimPaused):
                    self.resume()
                self.assertEqual((reads, self.count('planning_answers')), ([], 0))
                restore()
        self.assertEqual(self.resume()['status'], 'decision_recorded')
        self.assertEqual(len(reads), 1)

    def test_a_revocation_between_reading_the_answer_and_claiming_it_rolls_everything_back(self):
        """The early check passes, the hub is read, then the control goes to HOLD: the transaction itself refuses."""
        self.prepare()
        original = self.boundary.read_answer

        def read_then_revoke(reference):
            answer = original(reference)
            write_control(self.control, HOLD)
            return answer
        self.boundary.read_answer = read_then_revoke
        with self.assertRaises(PlanningClaimPaused):
            self.resume()
        self.assertEqual((self.count('planning_answers'), len(self.w.knowledge.list_entries(self.w.context, self.scope))), (0, 0))
        self.boundary.read_answer = original
        self.authorize_again()
        self.assertEqual(self.resume()['status'], 'decision_recorded')


if __name__ == '__main__':
    unittest.main()
