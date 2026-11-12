from tests.historical_planning_fixture import historical_claim
"""Only own code, synthetic proofs and an injected in-process verifier."""
import json
import unittest
from dataclasses import replace
from unittest.mock import Mock

import test_planning_hub_worker as fixtures
from super_agent.first_module import PlanningError
from super_agent.planning_hub_reconciliation import VerifiedHubTerminal
from super_agent.planning_hub_worker import PlanningHubWorker


class ReconciliationTests(unittest.TestCase):
    setUp=fixtures.HubWorkerTests.setUp
    tearDown=fixtures.HubWorkerTests.tearDown
    job=fixtures.HubWorkerTests.job
    step=fixtures.HubWorkerTests.step

    def uncertain(self):
        self.client.jobs.append(self.job()); self.client.fail=True
        with self.assertRaises(PlanningError): self.step()
        self.client.fail=False
        row=self.bridge.db.execute('SELECT * FROM planning_hub_runs').fetchone()
        self.proof=VerifiedHubTerminal('claim-1',1,'planner','lab',self.task.intent.command_id,
            'done',json.loads(row['result_json']),(),'test-operator','synthetic:evidence:1')
        self.reference=object()
        class Verifier:
            def verify_terminal(inner,ref):
                if ref is not self.reference: raise RuntimeError('secret-must-not-leak')
                return self.proof
        self.bridge.reconciliation_verifier=Verifier()

    def reconcile(self):
        return self.bridge.reconcile(claim_id='claim-1',reference=self.reference)

    def state(self):
        return self.bridge.db.execute("SELECT state FROM planning_hub_runs WHERE claim='claim-1'").fetchone()[0]

    def test_matching_done_evidence_retires_lease_without_replay(self):
        self.uncertain()
        self.assertEqual(self.reconcile()['status'],'reconciled_done')
        self.assertEqual(len(self.client.receipts),1)
        self.assertEqual(self.client.calls,1)
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],1)
        self.assertEqual(self.step(claim='independent-poll')['status'],'idle')
        with self.assertRaises(PlanningError):self.step(claim='claim-1')
        with self.assertRaises(PlanningError):self.reconcile()

    def test_verified_terminal_cancellation_does_not_reset_questions(self):
        self.uncertain()
        self.proof=replace(self.proof,terminal='cancelled',result_body=None)
        self.assertEqual(self.reconcile()['status'],'reconciled_cancelled')
        self.assertEqual(self.bridge.db.execute('SELECT state FROM planning_questions').fetchone()[0],'claimed')
        self.assertEqual(len(self.client.receipts),1)
        self.assertEqual(self.step(claim='next')['status'],'idle')

    def test_unknown_run_does_not_even_query_verifier(self):
        self.client.work=Mock(side_effect=RuntimeError('lost work response'))
        with self.assertRaises(PlanningError):self.step()
        verifier=Mock(); self.bridge.reconciliation_verifier=verifier
        with self.assertRaises(PlanningError):self.bridge.reconcile(claim_id='claim-1',reference=object())
        verifier.verify_terminal.assert_not_called()
        self.assertEqual(self.state(),'uncertain')

    def test_legacy_unbound_row_remains_isolated(self):
        self.uncertain()
        with self.bridge.db:self.bridge.db.execute('UPDATE planning_hub_runs SET rule_name=NULL,source_name=NULL')
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')

    def test_no_default_verifier_or_raw_dictionary_authentication(self):
        self.uncertain()
        self.bridge.reconciliation_verifier=None
        with self.assertRaises(PlanningError):self.reconcile()
        self.bridge.reconciliation_verifier=Mock(verify_terminal=Mock(return_value={'verified':True}))
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')

    def test_wrong_reference_errors_are_redacted(self):
        self.uncertain()
        with self.assertRaises(PlanningError) as caught:
            self.bridge.reconcile(claim_id='claim-1',reference={})
        self.assertNotIn('secret',str(caught.exception))
        self.assertEqual(self.state(),'uncertain')

    def test_mismatched_evidence_never_unlocks(self):
        self.uncertain(); original=self.proof
        changes=[dict(claim_id='wrong'),dict(run=2),dict(run=True),dict(rule_name='wrong'),
            dict(source_name='wrong'),dict(command_id='wrong'),dict(terminal='claimed'),
            dict(terminal='unknown'),dict(terminal='queued'),dict(terminal='cancel_at'),
            dict(rejected=('partial rejection',)),dict(result_body={'outcome':'done'}),
            dict(result_body=None),dict(operator=''),dict(evidence_id='')]
        for change in changes:
            with self.subTest(change=change):
                self.proof=replace(original,**change)
                with self.assertRaises(PlanningError):self.reconcile()
                self.assertEqual(self.state(),'uncertain')
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],0)

    def test_known_run_without_persisted_result_cannot_prove_done(self):
        self.uncertain()
        with self.bridge.db:self.bridge.db.execute('UPDATE planning_hub_runs SET result_json=NULL')
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')

    def test_transaction_rechecks_row_after_verification(self):
        self.uncertain()
        def verify(ref):
            with self.bridge.db:self.bridge.db.execute("UPDATE planning_hub_runs SET result_json='{}'")
            return self.proof
        self.bridge.reconciliation_verifier=Mock(verify_terminal=verify)
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],0)

    def test_audit_failure_rolls_back_lease_transition(self):
        self.uncertain()
        self.bridge.db.execute("CREATE TRIGGER reject_audit BEFORE INSERT ON planning_hub_reconciliations BEGIN SELECT RAISE(ABORT,'synthetic'); END")
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')

    def test_active_lease_cannot_be_interrupted_by_reconciliation(self):
        self.uncertain()
        for state in ('claiming','working','submitting'):
            with self.bridge.db:self.bridge.db.execute('UPDATE planning_hub_runs SET state=?',(state,))
            with self.bridge._exclusive_operation():
                with self.assertRaises(PlanningError):self.reconcile()
            self.assertEqual(self.state(),state)

    def test_reopen_preserves_audit_and_never_replays_same_claim(self):
        self.uncertain(); self.reconcile()
        new=PlanningHubWorker(self.w,self.client,self.source,rule_name='planner',source_name='lab',
            initial_event_types=('planning.start',),enabled=True)
        self.assertEqual(new.step(claim_id='next')['status'],'idle')
        with self.assertRaises(PlanningError):new.step(claim_id='claim-1')
        self.assertEqual(new.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],1)

    def test_other_uncertain_lease_still_blocks(self):
        self.uncertain()
        with self.bridge.db:
            self.bridge.db.execute("""INSERT INTO planning_hub_runs
                (claim,command_id,decision_key,phase,state,run,result_json,rule_name,source_name)
                VALUES ('other','unrouted:other','','unrouted','uncertain',NULL,NULL,'planner','lab')""")
        self.reconcile()
        with self.assertRaises(PlanningError):self.step(claim='next')
        self.assertEqual(self.client.calls,1)

    def test_independent_task_can_proceed_only_after_terminal_proof(self):
        from super_agent.command_inbox import Intent
        self.uncertain()
        intent=Intent('independent',self.task.intent.source,'independent-message','独立开发任务')
        self.w.intake.accept_intent(intent)
        task=historical_claim(self.w.intake,'independent',claim_id='independent-local')
        job=self.job(2); job['context']['events'][0]['subject']=task.task_id
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step(claim='before-evidence')
        self.assertEqual(self.client.calls,1)
        self.reconcile()
        result=self.step(claim='after-evidence')
        self.assertEqual(result['command_id'],'independent')
        self.assertEqual(result['status'],'acknowledged')
        self.assertEqual(self.client.calls,2)


    def test_route_validation_failure_keeps_known_run_for_terminal_archive(self):
        job=self.job(); job['context']['events'][0]['type']='unexpected.event'
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step()
        row=self.bridge.db.execute('SELECT * FROM planning_hub_runs').fetchone()
        self.assertEqual(row['run'],1)
        self.assertEqual(row['command_id'],self.task.intent.command_id)
        proof=VerifiedHubTerminal('claim-1',1,'planner','lab',self.task.intent.command_id,
            'cancelled',None,(),'test-operator','synthetic:cancelled')
        self.bridge.reconciliation_verifier=Mock(verify_terminal=Mock(return_value=proof))
        self.assertEqual(self.bridge.reconcile(claim_id='claim-1',reference=object())['status'],'reconciled_cancelled')
        self.assertEqual(self.client.receipts,[])

    def test_unrouted_known_run_stays_isolated(self):
        job=self.job(); job['rule']['name']='other'
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute('SELECT run FROM planning_hub_runs').fetchone()[0],1)
        verifier=Mock(); self.bridge.reconciliation_verifier=verifier
        with self.assertRaises(PlanningError):self.bridge.reconcile(claim_id='claim-1',reference=object())
        verifier.verify_terminal.assert_not_called()

    def test_invalid_run_parameters_are_not_persisted(self):
        # Each malformed run gets its own isolated database: never erase guards.
        for run in (None,True,0,-1,9007199254740992,'1',{},[]):
            with self.subTest(run=run):
                self.tearDown(); self.setUp()
                job=self.job(); job['run']=run; self.client.jobs.append(job)
                with self.assertRaises(PlanningError):self.step()
                self.assertIsNone(self.bridge.db.execute('SELECT run FROM planning_hub_runs').fetchone()[0])


    def test_pre_lock_active_row_is_not_assumed_dead(self):
        self.uncertain()
        with self.bridge.db:
            self.bridge.db.execute("UPDATE planning_hub_runs SET state='submitting',operation_lock=NULL")
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'submitting')

    def test_lock_hardlinked_to_database_is_rejected(self):
        import os
        os.link(self.path,self.bridge._lock_path)
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.calls,0)

    def test_multilink_lock_file_is_rejected(self):
        import os
        from pathlib import Path
        Path(self.bridge._lock_path).write_text('')
        os.link(self.bridge._lock_path,Path(self.tmp.name)/'lock-alias')
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.calls,0)

    def test_lock_replaced_during_work_is_detected_before_result(self):
        from pathlib import Path
        def work(**kwargs):
            path=Path(self.bridge._lock_path)
            path.unlink(); path.write_text('replacement')
            return {'job':self.job(),'cancel':[]}
        self.client.work=work
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.receipts,[])
        self.assertEqual(self.state(),'claiming')

    def test_database_hardlink_created_during_work_is_detected(self):
        import os
        from pathlib import Path
        def work(**kwargs):
            os.link(self.path,Path(self.tmp.name)/'alias.db')
            return {'job':self.job(),'cancel':[]}
        self.client.work=work
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.receipts,[])
        self.assertEqual(self.state(),'claiming')

    def test_hardlink_added_during_verification_cannot_unlock(self):
        import os
        from pathlib import Path
        self.uncertain()
        def verify(reference):
            os.link(self.path,Path(self.tmp.name)/'alias.db')
            return self.proof
        self.bridge.reconciliation_verifier=Mock(verify_terminal=verify)
        with self.assertRaises(PlanningError):self.reconcile()
        self.assertEqual(self.state(),'uncertain')
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],0)
