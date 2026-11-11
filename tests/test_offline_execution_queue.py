from pathlib import Path
import tempfile
import unittest
from dataclasses import replace
from super_agent.executors import ExecutionAdapter,ExecutionRequest,ExecutionResult,FakeExecutor,Role,Outcome,ContractError
from super_agent.workflow import Workflow
from super_agent.offline_execution_queue import OfflineExecutionQueue

class OfflineQueueTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);r=Path(self.tmp.name)
        self.w=Workflow(r/'workflow');self.addCleanup(self.w.close);self.w.create('task','原始需求')
        self.w.submit_revision('task','a'*40)
        self.q=OfflineExecutionQueue(r/'workflow',workflow=self.w);self.addCleanup(self.q.close)
        self.req=ExecutionRequest('attempt',Role.REVIEWER,b'raw instructions','a'*40)
        self.adapter=ExecutionAdapter(Role.REVIEWER,'user-selected-profile',FakeExecutor(ExecutionResult('attempt',Role.REVIEWER,'a'*40,Outcome.PASS,b'raw review')))
    def enqueue(self):return self.q.enqueue('task',self.req,adapter=self.adapter,route_ref='existing-mac-ssh-route',enabled=True)
    def run_fake(self,**kw):return self.q.simulate(self.req,adapter=self.adapter,route_ref='existing-mac-ssh-route',enabled=True,**kw)
    def test_offline_mac_waits_without_consuming(self):
        self.enqueue();self.assertEqual(self.run_fake(route_verified=True)['state'],'queued')
        self.assertEqual(self.q.inspect('attempt')['state'],'queued')
    def test_route_missing_waits(self):
        self.enqueue();self.assertEqual(self.run_fake(mac_online=True)['state'],'queued')
    def test_pass_never_updates_workflow_or_isolation(self):
        self.enqueue();result=self.run_fake(mac_online=True,route_verified=True)
        self.assertEqual(result['state'],'completed');self.assertFalse(result['isolation_enforced'])
        self.assertEqual(self.w.task('task')['state'],'awaiting_review')
        self.assertEqual(self.q.inspect('attempt')['report'],b'raw review')
    def test_no_replay_after_restart(self):
        self.enqueue();self.run_fake(mac_online=True,route_verified=True)
        other=OfflineExecutionQueue(Path(self.tmp.name)/'workflow',workflow=self.w)
        try:
            with self.assertRaises(ContractError):other.simulate(self.req,adapter=self.adapter,route_ref='existing-mac-ssh-route',mac_online=True,route_verified=True,enabled=True)
        finally:other.close()
    def test_profile_change_rejected(self):
        self.enqueue()
        with self.assertRaises(ContractError):self.q.simulate(self.req,adapter=replace(self.adapter,profile_ref='changed'),route_ref='existing-mac-ssh-route',enabled=True)
    def test_stale_revision_rejected(self):
        self.enqueue();self.w.review('task','a'*40,'changes_requested',b'raw','review-1');self.w.submit_revision('task','b'*40)
        with self.assertRaises(ContractError):self.run_fake(mac_online=True,route_verified=True)
        self.assertEqual(self.q.inspect('attempt')['state'],'queued')
    def test_claimed_crash_not_requeued(self):
        self.enqueue()
        with self.q.db:self.q.db.execute("UPDATE offline_execution_queue SET state='claimed'")
        with self.assertRaises(ContractError):self.run_fake(mac_online=True,route_verified=True)
    def test_transport_error_quarantined(self):
        self.adapter=replace(self.adapter,executor=FakeExecutor(TimeoutError('synthetic')))
        self.enqueue();self.assertEqual(self.run_fake(mac_online=True,route_verified=True)['state'],'uncertain')
        with self.assertRaises(ContractError):self.run_fake(mac_online=True,route_verified=True)
    def test_cancel_before_start(self):
        self.enqueue();self.q.cancel_queued('attempt')
        with self.assertRaises(ContractError):self.run_fake(mac_online=True,route_verified=True)
    def test_disabled_default(self):
        with self.assertRaises(ContractError):self.q.enqueue('task',self.req,adapter=self.adapter,route_ref='route')

    def test_eight_round_limit_before_queueing_more_work(self):
        for round_number in range(8):
            revision=format(round_number+1,'040x')
            if round_number==0:
                revision='a'*40
            else:self.w.submit_revision('task',revision)
            self.w.review('task',revision,'changes_requested',b'unchanged raw report','round-'+str(round_number))
        self.assertEqual(self.w.task('task')['state'],'awaiting_owner')
        with self.assertRaises(ContractError):self.enqueue()

    def test_changed_instruction_cannot_reuse_attempt_identity(self):
        self.enqueue()
        with self.assertRaises(ContractError):
            self.q.enqueue('task',replace(self.req,instruction=b'changed instructions'),adapter=self.adapter,route_ref='existing-mac-ssh-route',enabled=True)

    def test_reviewer_request_cannot_use_developer_role(self):
        adapter=ExecutionAdapter(Role.DEVELOPER,'unchanged-developer-profile')
        with self.assertRaises(ContractError):self.q.enqueue('task',self.req,adapter=adapter,route_ref='route',enabled=True)

    def test_separate_stores_cannot_claim_from_stale_preflight(self):
        other=OfflineExecutionQueue(Path(self.tmp.name)/'separate',workflow=self.w)
        try:
            other.enqueue('task',self.req,adapter=self.adapter,route_ref='existing-mac-ssh-route',enabled=True)
            with self.assertRaises(ContractError):
                other.simulate(self.req,adapter=self.adapter,route_ref='existing-mac-ssh-route',mac_online=True,route_verified=True,enabled=True)
            self.assertEqual(other.inspect('attempt')['state'],'queued')
        finally:other.close()

    def test_ambient_transaction_cannot_be_committed_by_claim(self):
        self.enqueue()
        self.w.db.execute('BEGIN IMMEDIATE')
        try:
            with self.assertRaises(ContractError):self.run_fake(mac_online=True,route_verified=True)
            self.assertTrue(self.w.db.in_transaction)
        finally:self.w.db.rollback()

    def test_claim_uses_queue_transaction_not_stale_workflow_reader(self):
        from unittest.mock import patch
        self.enqueue()
        with patch.object(self.w,'task',side_effect=AssertionError('must read shared transaction')):
            result=self.run_fake(mac_online=True,route_verified=True)
        self.assertEqual(result['state'],'completed')
