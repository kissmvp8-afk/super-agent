from copy import deepcopy
from dataclasses import asdict
from types import SimpleNamespace
import unittest
from super_agent.athena_active_task import ScopedActiveTask
from super_agent.planning_identity import _digest
from super_agent.first_module import PlanningError
from tests import test_athena_planning_assembly as fixture

class ActiveTaskTests(unittest.TestCase):
    setUpBase=fixture.AssemblyTests.setUp
    tearDown=fixture.AssemblyTests.tearDown
    def setUp(self):
        self.setUpBase();self.original=self.task.intent
        self.a.workbench.intake.db.execute('DELETE FROM planning_intake');self.a.workbench.intake.db.commit()
        spec=self.a.workbench.gate.requirements['os'];self.events=[]
        self.policy=dict(activation_id='synthetic-activation',command_id=self.original.command_id,intent_digest=_digest(asdict(self.original)),question_key='os',question=spec.question,options=list(spec.options),scope=asdict(spec.scope),max_hops=8)
        outer=self
        class Handoff:
            target=outer.a.workbench.intake
            def transfer_one(self,command_id,*,expected_digest):
                assert command_id==outer.original.command_id and expected_digest==outer.policy['intent_digest']
                self.target.accept_intent(outer.original);return {'hops':1}
        self.h=Handoff()
        def emit(event):
            self.events.append(event)
            self.worker.jobs.append({'run':1,'token':'synthetic','rule':{'name':'planner'},'context':{'events':[dict(event,source='lab')],'answers':[]}})
            return True
        def next_card():return dict(self.worker.receipts[0][1]['ask'][0],id=20,version=1,kind='ask')
        self.controller=ScopedActiveTask(self.a,self.h,policy=self.policy,emit_event=emit,next_card=next_card,enabled=True)
    def allow_card(self):
        # Sending is authorized per card (RUN v2): gate on, preview the stored question, write a document naming its digest.
        from tests.run_control import allow_card_send
        allow_card_send(self.a,self.control,self.original.command_id,'os',[self.original.source])
    def test_prepare_and_publish_without_sending(self):
        result=self.controller.prepare();self.assertEqual(result['max_hops'],8)
        self.assertEqual(self.a.workbench.intake.get(self.original.command_id).intent,self.original)
        self.controller.publish_question();self.assertEqual(len(self.events),1);self.assertFalse(self.sent)
        with self.assertRaises(PlanningError):self.controller.send_one()
        self.assertFalse(self.sent)
    def test_explicit_single_send_and_no_repeat(self):
        self.controller.prepare();self.controller.publish_question();self.controller.allow_send=True;self.allow_card()
        self.controller.send_one();self.assertEqual(len(self.sent),1)
        with self.assertRaises(PlanningError):self.controller.send_one()
        self.assertEqual(len(self.sent),1)
    def test_event_uncertainty_is_not_retried(self):
        self.controller.prepare();self.controller.emit=lambda e:None
        with self.assertRaises(PlanningError):self.controller.publish_question()
        with self.assertRaises(PlanningError):self.controller.publish_question()
        self.assertFalse(self.sent)
    def test_policy_drift_and_hop_change_rejected(self):
        for key,value in [('max_hops',9),('question','invented'),('options',['other','choice']),('intent_digest','not-a-hash')]:
            policy=deepcopy(self.policy);policy[key]=value
            with self.assertRaises(PlanningError):ScopedActiveTask(self.a,self.h,policy=policy,emit_event=lambda e:True,next_card=lambda:None,enabled=True)
    def test_disabled_has_no_consumption(self):
        self.controller.enabled=False
        with self.assertRaises(PlanningError):self.controller.prepare()
        self.assertEqual(self.a.workbench.intake.db.execute('SELECT COUNT(*) FROM planning_intake').fetchone()[0],0)
    def test_restart_does_not_replay_started_activation(self):
        self.controller.prepare()
        other=ScopedActiveTask(self.a,self.h,policy=self.policy,emit_event=lambda e:True,next_card=lambda:None,enabled=True)
        with self.assertRaises(PlanningError):other.prepare()
    def test_recover_question_ack_without_second_event_or_worker_claim(self):
        self.controller.prepare();self.controller.publish_question()
        self.controller.db.execute("UPDATE athena_active_task SET phase='event_confirmed'");self.controller.db.commit()
        result=self.controller.recover_confirmed_local_phase()
        self.assertEqual(result['phase'],'question_acknowledged');self.assertFalse(result['execution_verified'])
        self.assertEqual(len(self.events),1);self.assertEqual(len(self.worker.receipts),1);self.assertFalse(self.sent)
        self.assertEqual(self.controller.recover_confirmed_local_phase()['status'],'already_consistent')
    def test_recover_sent_phase_without_resending(self):
        self.controller.prepare();self.controller.publish_question();self.controller.allow_send=True;self.allow_card();self.controller.send_one()
        self.controller.db.execute("UPDATE athena_active_task SET phase='send_attempted'");self.controller.db.commit()
        self.assertEqual(self.controller.recover_confirmed_local_phase()['phase'],'sent')
        self.assertEqual(len(self.sent),1)
        with self.assertRaises(PlanningError):self.controller.send_one()
    def test_unknown_event_and_bound_not_delivered_do_not_recover(self):
        self.controller.prepare()
        self.controller.db.execute("UPDATE athena_active_task SET phase='event_attempted'");self.controller.db.commit()
        with self.assertRaises(PlanningError):self.controller.recover_confirmed_local_phase()
        self.controller.db.execute("UPDATE athena_active_task SET phase='prepared'");self.controller.db.commit()
        self.controller.publish_question();self.controller.allow_send=True;self.allow_card();self.controller.send_one()
        self.controller.db.execute("UPDATE planning_card_send_attempts SET state='bound'")
        self.controller.db.execute("UPDATE athena_active_task SET phase='send_attempted'");self.controller.db.commit()
        with self.assertRaises(PlanningError):self.controller.recover_confirmed_local_phase()
        self.assertEqual(len(self.sent),1)
    def test_changed_policy_never_recovers(self):
        self.controller.prepare();self.controller.policy['options'][0]='changed'
        with self.assertRaises(PlanningError):self.controller.recover_confirmed_local_phase()
