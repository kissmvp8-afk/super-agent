from dataclasses import replace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from super_agent.action_preflight import ActionPreflight, PreflightError
from super_agent.command_inbox import Intent, Source
from super_agent.executors import ExecutionAdapter, ExecutionRequest, ExecutionResult, FakeExecutor, Role, Outcome
from super_agent.first_module import PlanningIntake, PlanningError
from super_agent.knowledge import AccessContext, Scope
from super_agent.offline_execution_queue import OfflineExecutionQueue
from super_agent.preflight_bindings import ReuseCheckBinding
from super_agent.workflow import Workflow
from tests.test_action_preflight import FixtureGitHub
from tests.test_planning_workbench import FixtureBoundaries
from super_agent.planning_workbench import LocalPlanningWorkbench
from super_agent.planning_decisions import DecisionRequirement


class EntryPreflightTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/'shared.db'
        self.clock = lambda: 1000
        self.github = FixtureGitHub(self.clock)
        self.gate = ActionPreflight(self.path,github_search=self.github,clock=self.clock)
        self.addCleanup(self.gate.close)
        self.scope = Scope('project','selected')
        self.owner = Source('tenant','app','chat','owner')
        self.ctx = AccessContext('tenant','owner',{self.scope})
        self.binding = ReuseCheckBinding(self.gate,self.ctx,self.scope,'sqlite')
        self.intake = PlanningIntake(self.path,allowed_sources=[self.owner])
        self.addCleanup(self.intake.close)
        self.intake.accept_intent(Intent('cmd',self.owner,'message','Build SQLite storage'))
    def prepare(self):
        return self.intake.check_reuse('cmd',claim_id='claim',binding=self.binding)
    def claim(self,run):
        return self.intake.claim_for_planning('cmd',claim_id='claim',reuse_binding=self.binding,preflight_run_id=run['id'])
    def claims(self):
        return self.gate.db.execute('SELECT count(*) FROM action_preflight_claims').fetchone()[0]
    def test_planning_entry_blocks_missing_checks_and_then_claims_atomically(self):
        run = self.prepare()
        with self.assertRaises(PreflightError): self.intake.claim_for_planning('cmd',claim_id='claim')
        self.assertEqual(self.intake.get('cmd').state,'awaiting_planning')
        self.assertEqual(self.claims(),0)
        request = self.claim(run)
        self.assertEqual(request.state,'planning_claimed')
        self.assertEqual(self.claims(),1)
        self.assertEqual(self.intake.claim_for_planning('cmd',claim_id='claim'),request)
        self.assertEqual(len(self.github.calls),1) # readback is not another action/search
    def test_local_choice_is_bound_to_task_and_cannot_replace_old_policy(self):
        resource = self.gate.knowledge.add(self.ctx, self.scope, kind='resource', title='sqlite reference',
            content='Approved reference', source='owner:selection', status='confirmed')
        original = self.binding
        self.binding = replace(original, local_reuse=('resources', resource['id'], 'Meets storage task'))
        run = self.prepare()
        self.assertEqual(self.github.calls, [])
        with self.assertRaises(PreflightError):
            self.intake.claim_for_planning('cmd', claim_id='claim', reuse_binding=original, preflight_run_id=run['id'])
        self.assertEqual(self.claims(), 0)
        self.claim(run)
        self.assertEqual(self.claims(), 1)

    def test_local_run_cannot_satisfy_an_enrolled_external_search_policy(self):
        resource = self.gate.knowledge.add(self.ctx, self.scope, kind='resource', title='sqlite reference',
            content='Approved reference', source='owner:selection', status='confirmed')
        run = self.prepare()
        from super_agent.action_preflight import ActionRequest
        selected = self.gate.check(self.ctx, self.scope, ActionRequest(**run['request_json']), query='sqlite',
            local_reuse=dict(source='resources', id=resource['id'], reason='Suitable but not enrolled'))
        with self.assertRaisesRegex(PreflightError, 'selection differs'):
            self.claim(selected)
        self.assertEqual(self.claims(), 0)
        self.claim(run)
    def test_guard_survives_reopen_and_cannot_be_removed_by_omitting_configuration(self):
        self.prepare()
        other = PlanningIntake(self.path,allowed_sources=[self.owner])
        try:
            with self.assertRaises(PreflightError): other.claim_for_planning('cmd',claim_id='claim')
            self.assertEqual(other.get('cmd').state,'awaiting_planning')
        finally: other.close()
    def test_failed_github_does_not_consume_task_or_claim(self):
        self.github.error=TimeoutError('fixture')
        run=self.prepare()
        with self.assertRaises(PreflightError): self.claim(run)
        self.assertEqual(self.claims(),0)
        self.assertEqual(self.intake.get('cmd').state,'awaiting_planning')
        self.github.error=None
        self.claim(self.prepare())
    def test_other_task_and_already_started_task_are_untouched(self):
        self.prepare()
        self.intake.accept_intent(Intent('other',self.owner,'other-message','Unrelated authorized work'))
        self.assertEqual(self.intake.claim_for_planning('other',claim_id='other-claim').state,'planning_claimed')
        with self.assertRaises(PlanningError):
            self.intake.check_reuse('other',claim_id='other-claim',binding=self.binding)
        self.assertEqual(self.intake.get('other').state,'planning_claimed')
    def test_owner_identity_not_accepted_from_another_context(self):
        other=ReuseCheckBinding(self.gate,AccessContext('tenant','stranger',{self.scope}),self.scope,'sqlite')
        with self.assertRaises(PlanningError): self.intake.check_reuse('cmd',claim_id='claim',binding=other)
        self.assertEqual(self.github.calls,[])
    def test_cannot_change_policy_query_or_inputs(self):
        run=self.prepare()
        with self.assertRaises(PreflightError):
            self.intake.check_reuse('cmd',claim_id='changed',binding=self.binding)
        with self.assertRaises(PreflightError):
            self.intake.check_reuse('cmd',claim_id='claim',binding=replace(self.binding,query='different'))
        self.assertEqual(len(self.github.calls),1)
        self.claim(run)
    def test_task_state_failure_rolls_back_preflight_claim(self):
        run=self.prepare()
        self.intake.db.execute("CREATE TEMP TRIGGER fail_plan BEFORE UPDATE ON planning_intake BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError): self.claim(run)
        self.assertEqual(self.claims(),0)
        self.assertEqual(self.intake.get('cmd').state,'awaiting_planning')
        self.intake.db.execute('DROP TRIGGER fail_plan')
        self.claim(run)
    def test_atomic_claim_reads_shared_connection_not_stale_catalog_reader(self):
        run=self.prepare()
        with patch.object(self.gate.modules,'search',side_effect=AssertionError('use transaction view')):
            self.claim(run)
        self.assertEqual(self.claims(),1)
    def test_separate_database_cannot_enroll_or_run_search(self):
        separate=ActionPreflight(Path(self.temp.name)/'other.db',github_search=self.github,clock=self.clock)
        try:
            with self.assertRaises(PreflightError):
                self.intake.check_reuse('cmd',claim_id='claim',binding=replace(self.binding,gate=separate))
            self.assertEqual(self.github.calls,[])
        finally: separate.close()
    def test_ambient_transaction_not_committed_by_preflight(self):
        self.gate.db.execute('BEGIN IMMEDIATE')
        try:
            with self.assertRaises(PreflightError): self.prepare()
            self.assertTrue(self.gate.db.in_transaction)
        finally: self.gate.db.rollback()
    def test_workbench_public_entry_checks_before_claim_and_duplicate_read_does_not_search(self):
        boundary=FixtureBoundaries(self.owner)
        spec=DecisionRequirement('os',self.scope,'Target?',('Linux','Windows'))
        w=LocalPlanningWorkbench(self.path,owner=self.owner,command_verifier=boundary,hub_answers=boundary,
            requirements=[spec],askable_keys=['os'],decision_options={'os':{0,1}})
        try:
            # FixtureBoundaries uses message='message'; keep distinct from setup intent.
            from super_agent.command_inbox import VerifiedIntent
            boundary.verify=lambda envelope: VerifiedIntent(self.owner,'workbench-message','Build SQLite')
            result=w.receive_and_start(boundary.command,claim_id='workbench-claim',reuse_binding=self.binding)
            self.assertEqual(result.state,'planning_claimed')
            duplicate=w.receive_and_start(boundary.command,claim_id='workbench-claim',reuse_binding=self.binding)
            self.assertEqual(duplicate,result)
            self.assertEqual(len(self.github.calls),1)
        finally:w.close()
    def development(self):
        workflow=Workflow(self.path);self.addCleanup(workflow.close)
        workflow.create('dev-task','Authorized fixed development')
        queue=OfflineExecutionQueue(self.path,workflow=workflow);self.addCleanup(queue.close)
        request=ExecutionRequest('dev-attempt',Role.DEVELOPER,b'exact development inputs','a'*40)
        adapter=ExecutionAdapter(Role.DEVELOPER,'existing-profile',FakeExecutor(ExecutionResult(
            request.request_id,Role.DEVELOPER,request.revision,Outcome.PASS,b'fixture report')))
        queue.enqueue('dev-task',request,adapter=adapter,route_ref='existing-route',enabled=True)
        return workflow,queue,request,adapter
    def dev_run(self,queue,request,adapter,**kwargs):
        return queue.simulate(request,adapter=adapter,route_ref='existing-route',enabled=True,
                              mac_online=True,route_verified=True,**kwargs)
    def test_actual_development_entry_never_calls_executor_without_checks(self):
        _,queue,request,adapter=self.development()
        run=queue.check_reuse(request,adapter=adapter,route_ref='existing-route',binding=self.binding)
        with patch.object(FakeExecutor,'execute',side_effect=AssertionError('must not execute')):
            with self.assertRaises(PreflightError):self.dev_run(queue,request,adapter)
        self.assertEqual(queue.inspect(request.request_id)['state'],'queued')
        calls=[];original=FakeExecutor.execute
        def tracked(executor,req):
            self.assertEqual(self.claims(),1)
            self.assertEqual(queue.inspect(req.request_id)['state'],'claimed')
            calls.append(req.request_id)
            return original(executor,req)
        with patch.object(FakeExecutor,'execute',tracked):
            result=self.dev_run(queue,request,adapter,reuse_binding=self.binding,preflight_run_id=run['id'])
        self.assertEqual(calls,[request.request_id]);self.assertEqual(result['state'],'completed')
        self.assertTrue(result['simulated'])
        with self.assertRaises(PreflightError):
            self.dev_run(queue,request,adapter,reuse_binding=self.binding,preflight_run_id=run['id'])
    def test_failed_development_search_keeps_task_queued(self):
        _,queue,request,adapter=self.development();self.github.error=TimeoutError('fixture')
        run=queue.check_reuse(request,adapter=adapter,route_ref='existing-route',binding=self.binding)
        with patch.object(FakeExecutor,'execute',side_effect=AssertionError('must not execute')):
            with self.assertRaises(PreflightError):
                self.dev_run(queue,request,adapter,reuse_binding=self.binding,preflight_run_id=run['id'])
        self.assertEqual(queue.inspect(request.request_id)['state'],'queued');self.assertEqual(self.claims(),0)
    def test_development_state_failure_rolls_back_preflight_claim(self):
        _,queue,request,adapter=self.development()
        run=queue.check_reuse(request,adapter=adapter,route_ref='existing-route',binding=self.binding)
        queue.db.execute("CREATE TEMP TRIGGER fail_claim BEFORE UPDATE ON offline_execution_queue BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError):
            self.dev_run(queue,request,adapter,reuse_binding=self.binding,preflight_run_id=run['id'])
        self.assertEqual(self.claims(),0)
        self.assertEqual(queue.inspect(request.request_id)['state'],'queued')
        queue.db.execute('DROP TRIGGER fail_claim')
        self.assertEqual(self.dev_run(queue,request,adapter,reuse_binding=self.binding,preflight_run_id=run['id'])['state'],'completed')
    def test_unconfigured_development_and_review_still_use_old_path(self):
        workflow,queue,request,adapter=self.development()
        self.assertEqual(self.dev_run(queue,request,adapter)['state'],'completed')
        workflow.submit_revision('dev-task','a'*40)
        request=ExecutionRequest('review-attempt',Role.REVIEWER,b'review','a'*40)
        adapter=ExecutionAdapter(Role.REVIEWER,'existing-review-profile',FakeExecutor(ExecutionResult(
            request.request_id,Role.REVIEWER,request.revision,Outcome.PASS,b'review fixture')))
        queue.enqueue('dev-task',request,adapter=adapter,route_ref='existing-route',enabled=True)
        self.assertEqual(self.dev_run(queue,request,adapter)['state'],'completed')
        self.assertEqual(self.claims(),0)
    def test_queue_guard_survives_restart(self):
        workflow,queue,request,adapter=self.development()
        queue.check_reuse(request,adapter=adapter,route_ref='existing-route',binding=self.binding)
        other=OfflineExecutionQueue(self.path,workflow=workflow)
        try:
            with self.assertRaises(PreflightError):self.dev_run(other,request,adapter)
            self.assertEqual(other.inspect(request.request_id)['state'],'queued')
        finally:other.close()


if __name__=='__main__':unittest.main()
