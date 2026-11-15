import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from super_agent import athena_planning_entry as entry
from super_agent.command_inbox import CommandInbox, Intent, Source
from super_agent.first_module import PlanningClaimPaused, PlanningIntake
from super_agent.planning_hold import load_control
from super_agent.planning_workbench import LocalPlanningWorkbench


HOLD = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False,
        'listen_lark': False, 'hub_url': 'http://127.0.0.1:3350'}


class PlanningHoldGuardTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        os.chmod(self.root, 0o700)
        self.control = self.root / 'control.json'
        self.write_control(HOLD)
        self.source = Source('tenant', 'app', 'chat', 'actor')
        self.intake = PlanningIntake(self.root / 'intake.sqlite',
                                     allowed_sources=[self.source], control_dir=self.root)
        self.addCleanup(self.intake.close)
        self.intent = Intent('command', self.source, 'message', 'synthetic task')
        self.intake.accept_intent(self.intent)

    def write_control(self, value):
        self.control.write_text(json.dumps(value), encoding='utf-8')
        self.control.chmod(0o600)

    def snapshot(self):
        return (tuple(tuple(r) for r in self.intake.db.execute('SELECT * FROM planning_intake')),
                tuple(tuple(r) for r in self.intake.db.execute('SELECT * FROM planning_intake_audit')))

    def denied(self, reason):
        before = self.snapshot()
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.intake.claim_for_planning('command', claim_id='worker')
        self.assertEqual(caught.exception.reason, reason)
        self.assertIn('规划领取已暂停', str(caught.exception))
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.intake.db.in_transaction)

    def test_hold_and_shared_validator(self):
        self.assertIs(entry.load_control, load_control)
        self.assertEqual(load_control(self.root), HOLD)
        self.denied('hold')

    def test_missing_or_unspecified_control(self):
        self.control.unlink()
        self.denied('control_unavailable')
        self.intake.control_dir = None
        self.denied('control_unavailable')

    def test_unreadable_and_bad_permissions(self):
        with patch('super_agent.planning_hold.os.open', side_effect=PermissionError):
            self.denied('control_unavailable')
        self.control.chmod(0o644)
        self.denied('control_unavailable')

    def test_corrupt_and_invalid_protocol(self):
        self.control.write_text('{broken', encoding='utf-8')
        self.denied('control_unavailable')
        for value in ({}, [], dict(HOLD, consume_real_tasks=0),
                      dict(HOLD, mode='run', consume_real_tasks=True),
                      dict(HOLD, send_questions=True), dict(HOLD, extra=True)):
            with self.subTest(value=value):
                self.write_control(value)
                self.denied('control_unavailable')

    def test_rereads_control_every_call(self):
        self.denied('hold')
        self.control.unlink()
        self.denied('control_unavailable')
        self.write_control(HOLD)
        self.denied('hold')

    def test_workbench_reports_pause_after_handoff(self):
        # Only exercise receive_and_start; no knowledge/question subsystem.
        bench = object.__new__(LocalPlanningWorkbench)
        bench.intake = self.intake
        bench.inbox = CommandInbox(self.root / 'inbox.sqlite',
                                  verifier=None, allowed_sources=[self.source])
        self.addCleanup(bench.inbox.close)
        with patch.object(bench.inbox, 'receive', return_value=self.intent), \
                patch.object(bench.inbox, 'state', return_value='accepted'):
            with self.assertRaises(PlanningClaimPaused) as caught:
                bench.receive_and_start(None, claim_id='worker')
        self.assertEqual(caught.exception.reason, 'hold')
        self.assertIn('已入库', str(caught.exception))
        self.assertEqual(self.intake.get('command').state, 'awaiting_planning')
        self.assertIsNone(self.intake.get('command').claim_id)

    def test_entry_invalid_control_exits_nonzero(self):
        self.control.unlink()
        with patch('sys.argv', ['athena-planning', '--control-dir', str(self.root)]), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(entry.main(), 1)

    def test_same_claim_key_reentry_is_also_denied(self):
        # Synthetic historical row: never a claimed-success protocol test.
        with self.intake.db:
            self.intake.db.execute("UPDATE planning_intake SET state='planning_claimed',claim_id='worker' WHERE command_id='command'")
        self.denied('hold')

    def test_workbench_constructor_passes_exact_trusted_path(self):
        from super_agent.planning_workbench import LocalPlanningWorkbench
        with patch('super_agent.planning_workbench.PlanningIntake') as intake, \
             patch('super_agent.planning_workbench.CommandInbox'), \
             patch('super_agent.planning_workbench.KnowledgeStore'), \
             patch('super_agent.planning_workbench.PlanningDecisionGate'), \
             patch('super_agent.planning_workbench.PlanningAnswers'):
            LocalPlanningWorkbench(':memory:',owner=self.source,command_verifier=None,
                hub_answers=None,requirements=(),askable_keys=(),decision_options={},control_dir=self.root)
            intake.assert_called_once_with(':memory:',allowed_sources=[self.source],control_dir=self.root,run_protocol=False,send_protocol=False,listen_protocol=False,reuse_required=False)

    def test_root_or_control_symlinks_fail_closed(self):
        linked=self.root/'linked.json';linked.symlink_to(self.control)
        self.control.unlink();self.control.symlink_to(linked)
        self.denied('control_unavailable')

    def test_fifo_is_rejected_without_blocking_claim_transaction(self):
        import subprocess, sys
        self.control.unlink();os.mkfifo(self.control,0o600)
        script="""
import sys
from super_agent.command_inbox import Source
from super_agent.first_module import PlanningIntake, PlanningClaimPaused
p=PlanningIntake(sys.argv[1],allowed_sources=[Source('tenant','app','chat','actor')],control_dir=sys.argv[2])
try:
    p.claim_for_planning('command',claim_id='fifo-worker')
except PlanningClaimPaused as e:
    assert e.reason=='control_unavailable'
    assert not p.db.in_transaction
else:raise AssertionError('FIFO accepted')
finally:p.close()
"""
        before=self.snapshot()
        result=subprocess.run([sys.executable,'-c',script,str(self.root/'intake.sqlite'),str(self.root)],capture_output=True,text=True,timeout=5)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.snapshot(),before)

    def test_excessively_nested_json_is_clear_refusal(self):
        self.control.write_text('['*1500+']'*1500,encoding='utf-8')
        self.denied('control_unavailable')

    def test_real_workbench_handoff_then_hold_and_reentry(self):
        from super_agent.command_inbox import VerifiedIntent
        from super_agent.knowledge import Scope
        from super_agent.planning_decisions import DecisionRequirement
        class SyntheticVerifier:
            def verify(_,envelope):return envelope
        bench=LocalPlanningWorkbench(self.root/'bench.sqlite',owner=self.source,
            command_verifier=SyntheticVerifier(),hub_answers=None,
            requirements=[DecisionRequirement('os',Scope('project','fixture'),'OS?',('Linux','Windows'))],
            askable_keys=['os'],decision_options={'os':{0,1}},control_dir=self.root)
        self.addCleanup(bench.close)
        envelope=VerifiedIntent(self.source,'synthetic-message','synthetic task')
        for _ in range(2):
            with self.assertRaises(PlanningClaimPaused) as error:
                bench.receive_and_start(envelope,claim_id='worker')
            self.assertEqual(error.exception.reason,'hold')
        row=bench.inbox.db.execute('SELECT command_id,state FROM command_intents').fetchone()
        self.assertEqual(row['state'],'accepted')
        request=bench.intake.get(row['command_id'])
        self.assertEqual(request.state,'awaiting_planning')
        self.assertIsNone(request.claim_id)
        self.assertEqual(len(bench.intake.audit(row['command_id'])),1)


if __name__ == '__main__':
    unittest.main()
