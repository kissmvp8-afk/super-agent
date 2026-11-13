from tests.historical_planning_fixture import historical_claim, historical_workbench
import tempfile
import unittest
from pathlib import Path
from copy import deepcopy

from super_agent.command_inbox import Source, VerifiedIntent
from super_agent.first_module import PlanningError
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_workbench import LocalPlanningWorkbench
from super_agent.planning_hub_worker import HubJobAnswers, PlanningHubWorker


class FakeProtocolClient:
    def __init__(self):
        self.jobs=[]; self.receipts=[]; self.calls=0; self.fail=False
    def work(self, **parameters):
        self.calls+=1
        return {'job':self.jobs.pop(0) if self.jobs else None,'cancel':[]}
    def result(self, run, token, body):
        self.receipts.append((run,deepcopy(body)))
        if self.fail: raise RuntimeError('secret-token-must-not-leak')
        return {'rejected':[]}


class HubWorkerTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/'work.db'
        owner=Source('tenant','app','chat','owner')
        envelope=object()
        class Verifier:
            def verify(self, value):
                if value is not envelope: raise ValueError()
                return VerifiedIntent(owner,'msg','开发一个模块')
        self.source=HubJobAnswers()
        spec=DecisionRequirement('os',Scope('project','p'),'目标系统？',('Windows','Linux'))
        # The hub lease needs a RUN authorization in force (docs/planning-run-protocol.md); the task itself is seeded as a historical claim.
        from tests.run_control import authorize
        self.control=Path(self.tmp.name)/'control'
        authorize(self.control,['seeded-by-a-historical-claim'],[owner])
        self.w=LocalPlanningWorkbench(self.path,owner=owner,command_verifier=Verifier(),hub_answers=self.source,
                   requirements=[spec],askable_keys=['os'],decision_options={'os':{0,1}},control_dir=self.control,run_protocol=True)
        self.task=historical_workbench(self.w,envelope,claim_id='local-planner')
        self.client=FakeProtocolClient()
        self.bridge=PlanningHubWorker(self.w,self.client,self.source,rule_name='planner',source_name='lab',initial_event_types=('planning.start',),enabled=True)
    def tearDown(self):
        self.w.close(); self.tmp.cleanup()
    def job(self,run=1,answers=None):
        return {'run':run,'token':'synthetic-run-token','rule':{'name':'planner'},
                'context':{'events':[{'subject':self.task.task_id,'source':'lab','type':'card.answered' if answers else 'planning.start'}],'answers':answers or []}}
    def step(self,phase='question',claim='claim-1'):
        return self.bridge.step(claim_id=claim)
    def ask(self):
        self.client.jobs.append(self.job())
        self.step()
        return self.client.receipts[0][1]['ask'][0]
    def test_protocol_question_answer_resume(self):
        ask=self.ask()
        answer=dict(card=1,title=ask['title'],options=ask['options'],about=ask['about'],by='owner',
                    choice=0,text=None,at='2026-11-05T15:00:00Z')
        self.client.jobs.append(self.job(2,[answer]))
        result=self.step('answer','claim-2')
        self.assertEqual(result['resume']['status'],'decision_recorded')
        self.assertFalse(result['execution_verified'])
        self.assertEqual(len(self.client.receipts),2)
        self.assertEqual(self.source._items,{})
    def test_disabled_never_calls_client(self):
        self.bridge.enabled=False
        with self.assertRaises(PlanningError): self.step()
        self.assertEqual(self.client.calls,0)
    def test_idle_can_poll_with_new_claim(self):
        self.assertEqual(self.step()['status'],'idle')
        self.client.jobs.append(self.job())
        self.assertEqual(self.step(claim='claim-2')['status'],'acknowledged')
    def test_duplicate_claim_or_changed_claim_cannot_replay(self):
        self.ask()
        with self.assertRaises(PlanningError): self.step(claim='claim-1')
        self.client.jobs.append(self.job())
        with self.assertRaises(PlanningError): self.step(claim='different-claim')
        self.assertEqual(self.client.calls,2)
        self.assertEqual(len(self.client.receipts),1)
    def test_timeout_after_submit_is_durable_and_redacted(self):
        self.client.jobs.append(self.job()); self.client.fail=True
        with self.assertRaises(PlanningError) as caught:self.step()
        self.assertNotIn('secret-token',str(caught.exception))
        row=self.bridge.db.execute('SELECT state,result_json FROM planning_hub_runs').fetchone()
        self.assertEqual(row['state'],'uncertain'); self.assertIn('ask',row['result_json'])
        with self.assertRaises(PlanningError):self.step(claim='new-claim')
        self.assertEqual(len(self.client.receipts),1)
    def test_wrong_rule_or_task_rejected_before_receipt(self):
        job=self.job(); job['rule']['name']='other'
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.receipts,[])
    def test_task_subject_mismatch_is_not_accepted(self):
        job=self.job(); job['context']['events'][0]['subject']='another-task'
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.receipts,[])
    def test_raw_answer_dictionary_has_no_reference_capability(self):
        with self.assertRaises(PlanningError):self.source.read_answer({'by':'owner'})
    def test_multiple_answers_never_implicitly_choose_one(self):
        self.ask()
        self.client.jobs.append(self.job(2,[{},{}]))
        with self.assertRaises(PlanningError): self.step('answer','claim-2')
        self.assertEqual(len(self.client.receipts),1)
    def test_reopen_keeps_uncertain_guard(self):
        self.client.jobs.append(self.job()); self.client.fail=True
        with self.assertRaises(PlanningError):self.step()
        new=PlanningHubWorker(self.w,self.client,self.source,rule_name='planner',source_name='lab',initial_event_types=('planning.start',),enabled=True)
        with self.assertRaises(PlanningError):
            new.step(claim_id='new')

    def test_unfiltered_hub_routes_out_of_order_tasks(self):
        from super_agent.command_inbox import Intent
        other_intent=Intent('other-command',self.task.intent.source,'other-message','另一个开发任务')
        self.w.intake.accept_intent(other_intent)
        other=historical_claim(self.w.intake,'other-command',claim_id='other-local-claim')
        otherjob=self.job(2); otherjob['context']['events'][0]['subject']=other.task_id
        self.client.jobs.extend([otherjob,self.job(1)])
        first=self.bridge.step(claim_id='order-b')
        second=self.bridge.step(claim_id='order-a')
        self.assertEqual(first['command_id'],'other-command')
        self.assertEqual(second['command_id'],self.task.intent.command_id)
        self.assertEqual(len(self.client.receipts),2)
    def test_answer_order_routes_by_exact_about_not_first_key(self):
        spec=DecisionRequirement('runtime',Scope('project','p'),'运行方式？',('本地','服务'))
        self.w.gate.requirements['runtime']=spec
        self.w.gate.askable=frozenset(['os','runtime'])
        self.w.answers.decision_options['runtime']=frozenset([0,1])
        # Prepare both through local authoritative outbox before fake hub jobs.
        ask_os=self.w.prepare_question(self.task.intent.command_id,'os')['ask']
        ask_runtime=self.w.prepare_question(self.task.intent.command_id,'runtime')['ask']
        def answer(ask,card):
            return dict(card=card,title=ask['title'],options=ask['options'],about=ask['about'],by='owner',choice=0,text=None,at='2026-11-05T15:00:00Z')
        self.client.jobs.extend([self.job(2,[answer(ask_runtime,2)]),self.job(3,[answer(ask_os,1)])])
        first=self.bridge.step(claim_id='runtime-first')
        second=self.bridge.step(claim_id='os-second')
        self.assertEqual(first['decision_key'],'runtime')
        self.assertEqual(second['decision_key'],'os')
        self.assertEqual(len(self.client.receipts),2)

    def test_event_source_and_type_must_match_trusted_route(self):
        for field,value in [('source','forged-source'),('type','unexpected.event')]:
            job=self.job(); job['context']['events'][0][field]=value
            self.client.jobs.append(job)
            with self.assertRaises(PlanningError):self.bridge.step(claim_id=field)
            self.assertEqual(self.client.receipts,[])
            # A separate installation/test transaction is needed after unknown
            # leased work; do not clear the production uncertainty guard.
            break
    def test_wrong_type_is_rejected_even_with_matching_subject(self):
        job=self.job(); job['context']['events'][0]['type']='unexpected.event'
        self.client.jobs.append(job)
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.client.receipts,[])
    def test_malformed_claim_is_rejected_before_work(self):
        for claim in ([],{},None,True):
            with self.assertRaises(PlanningError):self.bridge.step(claim_id=claim)
        self.assertEqual(self.client.calls,0)

    def batch(self):
        spec=DecisionRequirement('runtime',Scope('project','p'),'运行方式？',('本地','服务'))
        self.w.gate.requirements['runtime']=spec
        self.w.gate.askable=frozenset(['os','runtime'])
        self.w.answers.decision_options['runtime']=frozenset([0,1])
        answers=[]
        for card,key in enumerate(['runtime','os'],1):
            ask=self.w.prepare_question(self.task.intent.command_id,key)['ask']
            answers.append(dict(card=card,title=ask['title'],options=ask['options'],about=ask['about'],
                                by='owner',choice=0,text=None,at='2026-11-05T15:00:00Z'))
        return answers

    def test_batch_records_all_answers_and_handoffs(self):
        self.client.jobs.append(self.job(1,self.batch()))
        result=self.step()
        self.assertEqual(result['decision_keys'],['runtime','os'])
        self.assertIsNone(result['decision_key'])
        self.assertIsNone(result['resume'])
        self.assertEqual(len(result['resumes']),2)
        self.assertEqual([r['status'] for r in result['resumes']],['decision_recorded']*2)
        self.assertEqual(self.bridge.db.execute("SELECT COUNT(*) FROM planning_answers WHERE resume_state='claimed'").fetchone()[0],2)
        self.assertEqual(len(self.client.receipts),1)
        self.assertEqual(self.source._items,{})

    def test_invalid_second_answer_rolls_back_whole_batch(self):
        answers=self.batch(); answers[1]['by']='not-owner'
        self.client.jobs.append(self.job(1,answers))
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.w.gate.inspect(self.task.intent.command_id,'runtime',context=self.w.context)['status'],'needs_input')
        self.assertEqual(self.client.receipts,[])
        self.assertEqual(self.source._items,{})
        with self.assertRaises(PlanningError):self.step(claim='new-claim')
        self.assertEqual(self.client.calls,1)

    def test_duplicate_question_and_card_rejected_atomically(self):
        answers=self.batch(); answers[1]['card']=answers[0]['card']
        self.client.jobs.append(self.job(1,answers))
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.client.receipts,[])

    def test_duplicate_question_in_batch_rejected_before_writes(self):
        answers=self.batch()
        self.client.jobs.append(self.job(1,[answers[0],deepcopy(answers[0])]))
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.client.receipts,[])

    def test_batch_timeout_preserves_all_handoffs_without_replay(self):
        self.client.jobs.append(self.job(1,self.batch())); self.client.fail=True
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute("SELECT COUNT(*) FROM planning_answers WHERE resume_state='claimed'").fetchone()[0],2)
        self.assertEqual(self.bridge.db.execute('SELECT state FROM planning_hub_runs').fetchone()[0],'uncertain')
        with self.assertRaises(PlanningError):self.step(claim='other')
        self.assertEqual(self.client.calls,1)
        self.assertEqual(len(self.client.receipts),1)

    def test_resume_failure_rolls_back_answers_and_prior_resume(self):
        original=self.w.answers._claim_resume_locked
        count=0
        def fail_second(*args,**kwargs):
            nonlocal count
            count+=1
            if count==2: raise PlanningError('synthetic resume failure')
            return original(*args,**kwargs)
        self.w.answers._claim_resume_locked=fail_second
        self.client.jobs.append(self.job(1,self.batch()))
        with self.assertRaises(PlanningError):self.step()
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.client.receipts,[])
        self.assertEqual(self.source._items,{})

    def test_batch_reference_failure_writes_nothing(self):
        answers=self.batch()
        ref=self.source._stage(answers[0])
        try:
            with self.assertRaises(PlanningError):
                self.w.resume_batch_from_hub(self.task.intent.command_id,
                    [('runtime',ref),('os',object())])
        finally:
            self.source._forget(ref)
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)

    def test_mixed_new_and_consumed_answer_rolls_back_new_answer(self):
        answers=self.batch()
        self.client.jobs.append(self.job(1,[answers[1]]))
        self.step()
        self.client.jobs.append(self.job(2,answers))
        with self.assertRaises(PlanningError):self.step(claim='batch-replay')
        rows=self.bridge.db.execute('SELECT card,resume_state FROM planning_answers').fetchall()
        self.assertEqual([(r['card'],r['resume_state']) for r in rows],[(2,'claimed')])
        self.assertEqual(self.w.gate.inspect(self.task.intent.command_id,'runtime',context=self.w.context)['status'],'needs_input')
        self.assertEqual(len(self.client.receipts),1)

    def collision_answer(self):
        key='batch:["os", "runtime"]'
        self.w.gate.requirements[key]=DecisionRequirement(key,Scope('project','p'),'另一个问题？',('甲','乙'))
        self.w.gate.askable=frozenset([*self.w.gate.askable,key])
        self.w.answers.decision_options[key]=frozenset([0,1])
        ask=self.w.prepare_question(self.task.intent.command_id,key)['ask']
        answer=dict(card=3,title=ask['title'],options=ask['options'],about=ask['about'],
                    by='owner',choice=0,text=None,at='2026-11-05T15:00:00Z')
        return key,answer

    def test_literal_batch_label_key_does_not_collide(self):
        answers=self.batch()
        key,answer=self.collision_answer()
        self.client.jobs.extend([self.job(1,answers),self.job(2,[answer])])
        self.step()
        result=self.step(claim='literal-key')
        self.assertEqual(result['decision_key'],key)
        rows=self.bridge.db.execute('SELECT decision_key,phase FROM planning_hub_runs').fetchall()
        self.assertEqual(len({r['decision_key'] for r in rows}),2)
        self.assertEqual({r['phase'] for r in rows},{'answer_v2'})

    def test_legacy_batch_label_does_not_block_distinct_literal_key(self):
        answers=self.batch()
        key,answer=self.collision_answer()
        self.client.jobs.append(self.job(1,answers)); self.step()
        with self.bridge.db:
            self.bridge.db.execute("UPDATE planning_hub_runs SET phase='answer',decision_key=?",(key,))
        self.client.jobs.append(self.job(2,[answer]))
        self.assertEqual(self.step(claim='new-format')['status'],'acknowledged')
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],3)

    def test_legacy_single_answer_still_cannot_replay(self):
        answers=self.batch()
        self.client.jobs.append(self.job(1,[answers[0]])); self.step()
        with self.bridge.db:
            self.bridge.db.execute("UPDATE planning_hub_runs SET phase='answer',decision_key='runtime'")
        self.client.jobs.append(self.job(2,[answers[0]]))
        with self.assertRaises(PlanningError):self.step(claim='replay-v2')
        self.assertEqual(len(self.client.receipts),1)
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],1)
