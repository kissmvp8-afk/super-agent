"""Integrated synthetic boundaries only. No live identities, sockets or cards."""
from copy import deepcopy
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.command_inbox import Source,VerifiedIntent
from super_agent.planning_identity import DecisionEndpoint
from super_agent.planning_decisions import DecisionRequirement
from super_agent.knowledge import Scope
from super_agent.first_module import PlanningError
from tests.test_planning_hub_worker import FakeProtocolClient
from tests.run_control import authorize

class AssemblyTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'work.db'
        self.control=Path(self.tmp.name)/'control'
        self.owner=Source('tenant','command-app','command-chat','ou_command_owner')
        self.endpoint=DecisionEndpoint('hub','athena','tenant','decision-app')
        self.envelope=object();outer=self
        class Verifier:
            def verify(self,obj):
                if obj is not outer.envelope:raise ValueError()
                return VerifiedIntent(outer.owner,'synthetic-message','synthetic planning task')
        class Channel:
            def delivered(self,*args):outer.acks.append(args);return True
            def answer_verified_choice(self,evidence):outer.forwarded.append(deepcopy(evidence));return True
        self.worker=FakeProtocolClient();self.sent=[];self.acks=[];self.forwarded=[]
        def send(body):
            self.sent.append(deepcopy(body))
            return SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om_planning',chat_id='oc_owner',msg_type='interactive',deleted=False))
        self.a=AthenaPlanningAssembly(self.path,owner=self.owner,endpoint=self.endpoint,operator='ou_decision_owner',chat='oc_owner',command_bot='ou_bot',
            confirmation_reference='synthetic-confirmed-installation',authority='test-authority',command_verifier=Verifier(),
            requirements=[DecisionRequirement('os',Scope('project','synthetic'),'目标系统？',('Windows','Linux'))],askable_keys=['os'],decision_options={'os':{0,1}},
            worker_client=self.worker,channel_client=Channel(),send_sdk=send,rule_name='planner',source_name='lab',initial_event_types=['planning.start'],excluded_cards=[10],enabled=True,
            control_dir=self.control,run_protocol=True)
        # Claims need a RUN authorization naming the exact command; its id is only known once the inbox has it.
        authorize(self.control,[self.a.workbench.inbox.receive(self.envelope).command_id],[self.owner])
        self.task=self.a.workbench.receive_and_start(self.envelope,claim_id='local')
    def tearDown(self):self.a.close();self.tmp.cleanup()
    def job(self,run,answers=None):
        return {'run':run,'token':'synthetic','rule':{'name':'planner'},'context':{'events':[{'subject':self.task.task_id,'source':'lab','type':'card.answered' if answers else 'planning.start'}],'answers':answers or []}}
    def deliver(self):
        self.worker.jobs.append(self.job(1));self.a.worker.step(claim_id='first')
        self.ask=self.worker.receipts[0][1]['ask'][0]
        self.a.sender.send_one(self.task.intent.command_id,'os',dict(self.ask,id=20,version=1,kind='ask'))
    def event(self,card=20):
        return {'schema':'2.0','header':{'event_type':'card.action.trigger','app_id':'decision-app','tenant_key':'tenant','event_id':'event'},
            'event':{'host':'im_message','operator':{'tenant_key':'tenant','open_id':'ou_decision_owner'},'context':{'open_message_id':'om_planning','open_chat_id':'oc_owner'},'action':{'value':{'card':card,'choice':1}}}}
    def test_complete_bound_choice_to_planning_resume(self):
        self.deliver();self.assertEqual(len(self.sent),1)
        from tests.run_control import allow_card_answer   # accepting the click is authorized per card (RUN v3)
        allow_card_answer(self.a,self.control,self.task.intent.command_id,'os',[self.owner],with_send=False)
        self.assertEqual(self.a.consumer.receive_sdk_callback(self.event())['status'],'accepted_by_hub')
        at='2026-11-06T00:00:00Z'
        answer=dict(card=20,title=self.ask['title'],options=self.ask['options'],about=self.ask['about'],choice=1,text=None,by='ou_decision_owner',at=at,
            provenance={'version':1,'kind':'channel_reported','card':20,'cardVersion':1,'about':self.ask['about'],'actor':'ou_decision_owner','channel':'athena','ref':'om_planning','acceptedAt':at,
                'platformEvidence':{'platform':'lark','eventId':'event','appId':'decision-app','tenantKey':'tenant','operatorTenantKey':'tenant'}})
        self.worker.jobs.append(self.job(2,[answer]));result=self.a.worker.step(claim_id='second')
        self.assertEqual(result['resume']['status'],'decision_recorded');self.assertFalse(result['execution_verified'])
        self.assertEqual(self.a.workbench.gate.inspect(self.task.intent.command_id,'os',context=self.a.workbench.context)['value'],'Linux')
        self.assertEqual(self.a.consumer.receive_sdk_callback(self.event())['status'],'already_accepted')
        self.assertEqual(len(self.forwarded),1);self.assertEqual(len(self.sent),1)
    def test_unbound_or_smoke_callback_never_forwards(self):
        with self.assertRaises(PlanningError):self.a.consumer.receive_sdk_callback(self.event(card=10))
        self.assertFalse(self.forwarded);self.assertFalse(self.sent)
    def test_constructing_and_polling_does_not_send(self):
        self.assertEqual(self.a.worker.step(claim_id='idle')['status'],'idle')
        self.assertFalse(self.sent)
    def test_foreign_operator_rejected(self):
        self.deliver();event=self.event();event['event']['operator']['open_id']='ou_other'
        with self.assertRaises(PlanningError):self.a.consumer.receive_sdk_callback(event)
        self.assertFalse(self.forwarded)
    def test_unconfirmed_delivery_not_forwarded(self):
        self.deliver();self.a.workbench.gate.db.execute("UPDATE planning_card_send_attempts SET state='bound'");self.a.workbench.gate.db.commit()
        with self.assertRaises(PlanningError):self.a.consumer.receive_sdk_callback(self.event())
        self.assertFalse(self.forwarded)
