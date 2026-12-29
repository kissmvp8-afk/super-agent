"""Real process death/concurrency, own Python code and synthetic transport only."""
import json
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import Mock

import test_planning_hub_reconciliation as fixtures
from super_agent.first_module import PlanningError
from super_agent.planning_hub_reconciliation import VerifiedHubTerminal


CHILD = r'''
import json,os,sys,time
from pathlib import Path
from super_agent.command_inbox import Source
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_workbench import LocalPlanningWorkbench
from super_agent.planning_hub_worker import HubJobAnswers,PlanningHubWorker
path,mode,marker,job_json,control=sys.argv[1:]
source=HubJobAnswers()
w=LocalPlanningWorkbench(path,owner=Source('tenant','app','chat','owner'),command_verifier=None,
 hub_answers=source,requirements=[DecisionRequirement('os',Scope('project','p'),'目标系统？',('Windows','Linux'))],
 askable_keys=['os'],decision_options={'os':{0,1}},control_dir=control,run_protocol=True)
class Client:
 def work(self,**kwargs):return {'job':json.loads(job_json),'cancel':[]}
 def result(self,*args):
  Path(marker).write_text('inside result')
  if mode=='crash':os._exit(41)
  while True:time.sleep(0.05)
bridge=PlanningHubWorker(w,Client(),source,rule_name='planner',source_name='lab',
 initial_event_types=('planning.start',),enabled=True)
bridge.step(claim_id='claim-1')
'''


class CrashTests(unittest.TestCase):
    setUp=fixtures.ReconciliationTests.setUp
    tearDown=fixtures.ReconciliationTests.tearDown
    job=fixtures.ReconciliationTests.job
    step=fixtures.ReconciliationTests.step
    state=fixtures.ReconciliationTests.state

    def start_child(self,mode):
        marker=Path(self.tmp.name)/'result-entered'
        process=subprocess.Popen([sys.executable,'-c',CHILD,str(self.path),mode,str(marker),json.dumps(self.job()),str(self.control)],
            cwd=Path(__file__).resolve().parents[1],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        deadline=time.monotonic()+10
        while not marker.exists() and process.poll() is None and time.monotonic()<deadline:
            time.sleep(.02)
        if not marker.exists():
            process.kill(); out,err=process.communicate()
            self.fail('child did not enter result: '+err)
        return process

    def proof(self):
        row=self.bridge.db.execute('SELECT * FROM planning_hub_runs').fetchone()
        return VerifiedHubTerminal('claim-1',1,'planner','lab',self.task.intent.command_id,
            'done',json.loads(row['result_json']),(),'test-operator','synthetic:terminal-run-1')

    def test_process_death_in_result_is_reconcilable_without_resend(self):
        process=self.start_child('crash')
        _,err=process.communicate(timeout=10)
        self.assertEqual(process.returncode,41,err)
        self.assertEqual(self.state(),'submitting')
        self.bridge.reconciliation_verifier=Mock(verify_terminal=Mock(return_value=self.proof()))
        with self.assertRaises(PlanningError):self.step(claim='before-proof')
        result=self.bridge.reconcile(claim_id='claim-1',reference=object())
        self.assertEqual(result['status'],'reconciled_done')
        self.assertEqual(self.client.receipts,[])
        self.assertEqual(self.step(claim='after-proof')['status'],'idle')
        self.assertEqual(self.bridge.db.execute('SELECT state FROM planning_questions').fetchone()[0],'claimed')

    def test_live_process_cannot_be_reconciled_even_with_terminal_attestation(self):
        process=self.start_child('live')
        try:
            verifier=Mock(verify_terminal=Mock(return_value=self.proof()))
            self.bridge.reconciliation_verifier=verifier
            with self.assertRaises(PlanningError):
                self.bridge.reconcile(claim_id='claim-1',reference=object())
            with self.assertRaises(PlanningError):self.step(claim='other-worker')
            verifier.verify_terminal.assert_not_called()
            self.assertEqual(self.state(),'submitting')
            self.assertEqual(self.client.calls,0)
        finally:
            process.kill(); process.communicate(timeout=10)
        self.assertEqual(self.bridge.reconcile(claim_id='claim-1',reference=object())['status'],'reconciled_done')

    def test_hardlinked_database_alias_cannot_bypass_live_process_lock(self):
        import os
        process=self.start_child('live')
        alias=Path(self.tmp.name)/'alias.db'
        try:
            os.link(self.path,alias)
            marker=Path(self.tmp.name)/'alias-result-entered'
            other=subprocess.run([sys.executable,'-c',CHILD,str(alias),'crash',str(marker),json.dumps(self.job()),str(self.control)],
                cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True,timeout=10)
            self.assertNotEqual(other.returncode,0)
            self.assertIn('database identity changed or has hard links',other.stderr)
            self.assertFalse(marker.exists())
            self.assertEqual(self.state(),'submitting')
            self.bridge.reconciliation_verifier=Mock(verify_terminal=Mock(return_value=self.proof()))
            with self.assertRaises(PlanningError):
                self.bridge.reconcile(claim_id='claim-1',reference=object())
        finally:
            process.kill(); process.communicate(timeout=10)
            alias.unlink(missing_ok=True)
        self.assertEqual(self.bridge.reconcile(claim_id='claim-1',reference=object())['status'],'reconciled_done')
