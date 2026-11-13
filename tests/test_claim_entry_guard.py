"""The claim entry points check the control file before any side effect (docs/hold-proof.md, section 5).

ScopedActiveTask.prepare, publish_question and resume_once, the reuse check, and the hub worker's lease: under HOLD, with the
code gate off, with an expired or missing authorization, nothing is written, searched, emitted or leased; and once an
authorization is in force the same task can be prepared (a refusal leaves no half-started activation behind).
"""
import json
from pathlib import Path
import unittest

from tests import test_athena_active_task as active_fixture
from tests import test_athena_planning_assembly as assembly_fixture
from tests import test_preflight_entrypoints as preflight_fixture
from tests.run_control import HOLD, authorize, write_control
from super_agent.first_module import PlanningClaimPaused, PlanningError


class ActiveTaskGuardTests(active_fixture.ActiveTaskTests):
    """Reuses the active-task fixture (assembly, controller, fake hub); only the control state differs."""

    def setUp(self):
        super().setUp()
        self.handoffs = []
        original = self.h.transfer_one

        def counted(command_id, *, expected_digest):
            self.handoffs.append(command_id)
            return original(command_id, expected_digest=expected_digest)
        self.h.transfer_one = counted
        self.command = self.original.command_id
        self.owner_source = self.original.source

    def hold(self):
        write_control(self.control, HOLD)

    def activation_rows(self):
        return self.a.workbench.gate.db.execute('SELECT count(*) FROM athena_active_task').fetchone()[0]

    def intake_rows(self):
        return self.a.workbench.intake.db.execute('SELECT count(*) FROM planning_intake').fetchone()[0]

    def test_a_refused_prepare_writes_nothing_and_does_not_even_hand_off(self):
        self.hold()
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.prepare()
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertEqual((self.activation_rows(), self.intake_rows(), self.handoffs), (0, 0, []))

    def test_every_refusal_reason_leaves_the_same_clean_state(self):
        cases = {'control_unavailable': lambda: (self.control / 'control.json').unlink(),
                 'authorization_expired': lambda: authorize(self.control, [self.command], [self.owner_source], ttl=1),
                 'not_authorized': lambda: authorize(self.control, ['some-other-command'], [self.owner_source])}
        for reason, make in cases.items():
            with self.subTest(reason=reason):
                make()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.controller.prepare()
                self.assertEqual(caught.exception.reason, reason)
                self.assertEqual((self.activation_rows(), self.intake_rows(), self.handoffs), (0, 0, []))

    def test_the_code_gate_off_refuses_a_valid_authorization(self):
        self.a.workbench.intake.run_protocol = False
        with self.assertRaises(PlanningClaimPaused):
            self.controller.prepare()
        self.assertEqual((self.activation_rows(), self.intake_rows(), self.handoffs), (0, 0, []))

    def test_after_a_refusal_the_same_task_can_be_prepared_once_authorized(self):
        self.hold()
        with self.assertRaises(PlanningClaimPaused):
            self.controller.prepare()
        authorize(self.control, [self.command], [self.owner_source])
        self.assertEqual(self.controller.prepare()['status'], 'prepared')   # no stuck 'preparing' activation to reconcile
        self.assertEqual(self.a.workbench.intake.get(self.command).state, 'planning_claimed')

    def test_send_one_is_refused_without_an_authorization_before_any_phase_change_or_card(self):
        self.controller.prepare()
        self.controller.publish_question()
        self.controller.allow_send = True
        phase = lambda: self.a.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0]
        self.assertEqual(phase(), 'question_acknowledged')
        # A v1 authorization never permits a send, whatever its state; the send gate (code) is off here as in every deployed entry.
        for label, make in (('hold', lambda: write_control(self.control, HOLD)),
                            ('missing', lambda: (self.control / 'control.json').unlink()),
                            ('expired', lambda: authorize(self.control, [self.command], [self.owner_source], ttl=1)),
                            ('valid v1', lambda: authorize(self.control, [self.command], [self.owner_source]))):
            with self.subTest(label=label):
                make()
                with self.assertRaises(PlanningClaimPaused):
                    self.controller.send_one()
                self.assertEqual((phase(), self.sent), ('question_acknowledged', []))
        from tests.run_control import allow_card_send
        allow_card_send(self.a, self.control, self.command, 'os', [self.owner_source])   # the gate on and the card named
        self.assertEqual(self.controller.send_one()['status'], 'delivered_and_bound')   # nothing was burned by the refusals
        self.assertEqual(len(self.sent), 1)

    def test_the_code_gate_off_also_refuses_the_steps_after_the_claim(self):
        self.controller.prepare()
        self.a.workbench.intake.run_protocol = False   # a valid authorization alone is not enough
        with self.assertRaises(PlanningClaimPaused):
            self.controller.publish_question()
        self.assertEqual((self.events, self.worker.calls), ([], 0))

    def test_publish_question_and_resume_once_are_refused_before_any_phase_change_or_event(self):
        self.controller.prepare()
        self.hold()
        phase_before = self.a.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0]
        with self.assertRaises(PlanningClaimPaused):
            self.controller.publish_question()
        self.assertEqual((self.events, self.worker.calls), ([], 0))
        self.assertEqual(self.a.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0], phase_before)
        authorize(self.control, [self.command], [self.owner_source])
        self.controller.publish_question()   # the refusal changed nothing, so the step can still be taken
        self.assertEqual(len(self.events), 1)
        self.controller.allow_send = True
        from tests.run_control import allow_card_send
        allow_card_send(self.a, self.control, self.command, 'os', [self.owner_source])
        self.controller.send_one()
        self.hold()
        with self.assertRaises(PlanningClaimPaused):
            self.controller.resume_once()
        self.assertEqual(self.a.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0], 'sent')

    def test_a_phase_repair_is_refused_under_hold_and_works_once_authorized(self):
        """recover_confirmed_local_phase changes an activation, so it needs a RUN authorization in force too."""
        self.controller.prepare()
        self.controller.publish_question()
        db = self.a.workbench.gate.db
        phase = lambda: db.execute('SELECT phase FROM athena_active_task').fetchone()[0]
        with db:   # the crash gap: the worker acknowledged the question but the outer phase was not advanced
            db.execute("UPDATE athena_active_task SET phase='event_confirmed'")
        audit = lambda: db.execute("SELECT count(*) FROM sqlite_master WHERE name='athena_phase_recovery_audit'").fetchone()[0]
        for reason, stop in {'hold': self.hold,
                             'control_unavailable': lambda: (self.control / 'control.json').unlink()}.items():
            with self.subTest(reason=reason):
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.controller.recover_confirmed_local_phase()
                self.assertEqual(caught.exception.reason, reason)
                self.assertEqual((phase(), audit()), ('event_confirmed', 0))
        authorize(self.control, [self.command], [self.owner_source])
        self.assertEqual(self.controller.recover_confirmed_local_phase()['phase'], 'question_acknowledged')
        self.assertEqual((phase(), audit()), ('question_acknowledged', 1))

    def test_resume_once_needs_the_answer_entry_not_just_a_send_grant(self):
        """RUN v3: consuming the answer is tied to the card; a v1 or v2 authorization (even one that sent it) is not enough."""
        self.controller.prepare()
        self.controller.publish_question()
        self.controller.allow_send = True
        from tests.run_control import allow_card_answer, allow_card_send
        allow_card_send(self.a, self.control, self.command, 'os', [self.owner_source])
        self.controller.send_one()
        phase = lambda: self.a.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0]
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.resume_once()   # the v2 document names the send, not the answer (and the third gate is off)
        self.assertEqual((caught.exception.reason, phase()), ('control_unavailable', 'sent'))
        allow_card_answer(self.a, self.control, self.command, 'os', [self.owner_source], with_send=False)
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.a.workbench.intake.listen_protocol = False
            self.controller.resume_once()
        self.assertEqual(caught.exception.reason, 'control_unavailable')   # a valid v3 document with the gate off
        self.a.workbench.intake.listen_protocol = True
        self.assertEqual(self.controller.resume_once()['status'], 'waiting_for_choice')   # entry present: the step proceeds (no click yet)
        authorize_v3_other = __import__('tests.run_control', fromlist=['x'])
        authorize_v3_other.authorize_v3(self.control, [self.command], [self.owner_source], [],
                                        [authorize_v3_other.answer_grant(self.command, 'other-key', 'a' * 64, ('tenant', 'oc_owner', 'ou_decision_owner'))])
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.controller.resume_once()
        self.assertEqual((caught.exception.reason, phase()), ('answer_not_authorized', 'sent'))


class HubLeaseGuardTests(assembly_fixture.AssemblyTests):
    def hold(self):
        write_control(self.control, HOLD)

    def lease_state(self):
        return (self.worker.calls, self.a.workbench.gate.db.execute('SELECT count(*) FROM planning_hub_runs').fetchone()[0])

    def test_no_lease_no_ledger_row_and_no_network_call_without_an_authorization_in_force(self):
        self.worker.jobs.append(self.job(1))
        for label, make in (('hold', self.hold), ('missing', lambda: (self.control / 'control.json').unlink()),
                            ('expired', lambda: authorize(self.control, [self.task.intent.command_id], [self.owner], ttl=1))):
            with self.subTest(label=label):
                make()
                with self.assertRaises(PlanningClaimPaused):
                    self.a.worker.step(claim_id='claim-' + label)
                self.assertEqual(self.lease_state(), (0, 0))
                self.assertEqual(len(self.worker.jobs), 1)   # the job was never taken from the hub

    def test_a_refused_step_does_not_even_create_the_lock_file(self):
        lock = Path(str(self.path) + '.planning-hub.lock')
        self.assertFalse(lock.exists())
        self.hold()
        with self.assertRaises(PlanningClaimPaused):
            self.a.worker.step(claim_id='no-lock')
        self.assertFalse(lock.exists())
        authorize(self.control, [self.task.intent.command_id], [self.owner])
        self.worker.jobs.append(self.job(1))
        self.a.worker.step(claim_id='with-lock')
        self.assertTrue(lock.exists())   # it is created once the check has passed

    def test_the_code_gate_off_refuses_the_lease_even_with_a_valid_authorization(self):
        self.worker.jobs.append(self.job(1))
        self.a.workbench.intake.run_protocol = False
        with self.assertRaises(PlanningClaimPaused):
            self.a.worker.step(claim_id='claim-gate')
        self.assertEqual(self.lease_state(), (0, 0))

    def test_with_an_authorization_in_force_the_lease_is_taken_as_before(self):
        self.worker.jobs.append(self.job(1))
        self.assertEqual(self.a.worker.step(claim_id='claim-ok')['status'], 'acknowledged')
        self.assertEqual(self.lease_state()[0], 1)

    def test_a_refusal_does_not_burn_the_claim_key(self):
        self.worker.jobs.append(self.job(1))
        self.hold()
        with self.assertRaises(PlanningClaimPaused):
            self.a.worker.step(claim_id='same-key')
        authorize(self.control, [self.task.intent.command_id], [self.owner])
        self.assertEqual(self.a.worker.step(claim_id='same-key')['status'], 'acknowledged')


class ReuseCheckGuardTests(preflight_fixture.EntryPreflightTests):
    def test_the_reuse_check_neither_enrolls_nor_searches_under_hold(self):
        write_control(self.control, HOLD)
        before = self.gate.db.execute('SELECT count(*) FROM action_preflight_claims').fetchone()[0]
        with self.assertRaises(PlanningClaimPaused):
            self.prepare()
        self.assertEqual(self.github.calls, [])
        self.assertEqual(self.claims(), before)
        self.assertEqual(self.intake.get('cmd').state, 'awaiting_planning')
        authorize(self.control, ['cmd', 'other'], [self.owner])
        self.assertEqual(self.claim(self.prepare()).state, 'planning_claimed')   # and it can still be claimed afterwards


# The inherited tests would be collected again here; keep only the ones defined in this module.
for _name in dir(ActiveTaskGuardTests):
    if _name.startswith('test_') and _name not in ActiveTaskGuardTests.__dict__:
        setattr(ActiveTaskGuardTests, _name, None)
for _cls in (HubLeaseGuardTests, ReuseCheckGuardTests):
    for _name in dir(_cls):
        if _name.startswith('test_') and _name not in _cls.__dict__:
            setattr(_cls, _name, None)


if __name__ == '__main__':
    unittest.main()
