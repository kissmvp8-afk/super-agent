"""The pre-planning reuse switch (docs/preplanning-reuse-check.md): PlanningIntake(reuse_required=True).

Off (the default): today's behavior, the reuse checks apply only to a task that was explicitly enrolled. On: every planning claim
needs its enrolled requirement and a complete run of the three ordered checks (mature modules, resource metadata, GitHub); a claim
without them is refused before anything is written. The switch only adds a requirement; the HOLD/RUN control is still checked first.
"""
from pathlib import Path
import unittest

from tests import test_preflight_entrypoints as entry_fixture
from tests.run_control import HOLD, write_control
from super_agent.action_preflight import PreflightError
from super_agent.command_inbox import Intent
from super_agent.first_module import PlanningClaimPaused, PlanningError, PlanningIntake


class ReuseSwitchTests(unittest.TestCase):
    setUp = entry_fixture.EntryPreflightTests.setUp
    prepare = entry_fixture.EntryPreflightTests.prepare
    claim = entry_fixture.EntryPreflightTests.claim
    claims = entry_fixture.EntryPreflightTests.claims

    def switched(self, on=True):
        intake = PlanningIntake(self.path, allowed_sources=[self.owner], control_dir=self.control, run_protocol=True,
                                reuse_required=on)
        self.addCleanup(intake.close)
        return intake

    def state(self):
        return self.intake.get('cmd').state

    def test_off_by_default_an_unenrolled_task_claims_as_before(self):
        self.assertIs(self.intake.reuse_required, False)
        self.assertEqual(self.intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')

    def test_on_an_unenrolled_task_is_refused_before_anything_is_written(self):
        intake = self.switched()
        before = intake.db.execute('SELECT count(*) FROM planning_intake_audit').fetchone()[0]
        with self.assertRaisesRegex(PlanningError, 'reuse checks are required'):
            intake.claim_for_planning('cmd', claim_id='claim')
        self.assertEqual((self.state(), self.claims()), ('awaiting_planning', 0))
        self.assertEqual(intake.db.execute('SELECT count(*) FROM planning_intake_audit').fetchone()[0], before)

    def test_on_an_enrolled_task_without_its_run_is_refused(self):
        intake = self.switched()
        intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        for kwargs in ({}, {'reuse_binding': self.binding}):
            with self.subTest(kwargs=list(kwargs)), self.assertRaises(PlanningError):
                intake.claim_for_planning('cmd', claim_id='claim', **kwargs)
        self.assertEqual(self.state(), 'awaiting_planning')

    def test_on_a_failed_github_search_cannot_be_claimed_and_a_fresh_complete_run_can(self):
        intake = self.switched()
        self.github.error = TimeoutError('fixture')
        run = intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        self.assertFalse(run['checks_complete'])
        with self.assertRaises(PreflightError):
            intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.binding, preflight_run_id=run['id'])
        self.assertEqual((self.state(), self.claims()), ('awaiting_planning', 0))
        self.github.error = None
        run = intake.check_reuse('cmd', claim_id='claim', binding=self.binding)
        self.assertEqual([check['source'] for check in run['checks']], ['modules', 'resources', 'github'])
        claimed = intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=self.binding, preflight_run_id=run['id'])
        self.assertEqual((claimed.state, self.claims()), ('planning_claimed', 1))

    def test_on_the_control_is_still_checked_first(self):
        intake = self.switched()
        write_control(self.control, HOLD)
        with self.assertRaises(PlanningClaimPaused):
            intake.claim_for_planning('cmd', claim_id='claim')   # HOLD, not the reuse requirement, is the reason
        with self.assertRaises(PlanningClaimPaused):
            intake.check_reuse('cmd', claim_id='claim', binding=self.binding)   # and the check itself does not run under HOLD
        self.assertEqual(self.github.calls, [])

    def test_an_already_claimed_task_is_read_back_without_new_checks(self):
        self.assertEqual(self.intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')
        intake = self.switched()   # the switch is turned on after this task started
        self.assertEqual(intake.claim_for_planning('cmd', claim_id='claim').state, 'planning_claimed')
        self.assertEqual(self.github.calls, [])

    def test_the_switch_is_a_boolean(self):
        for value in (1, 'yes', None):
            with self.subTest(value=value), self.assertRaises(PlanningError):
                PlanningIntake(self.path, allowed_sources=[self.owner], reuse_required=value)


if __name__ == '__main__':
    unittest.main()
