from copy import deepcopy
from types import SimpleNamespace
import unittest
from super_agent.first_module import PlanningError
from super_agent.planning_card_sender import PlanningCardSender
from tests.test_planning_card_delivery import PlanningCardDeliveryTests

class PlanningCardSenderTests(PlanningCardDeliveryTests):
    def setUp(self):
        super().setUp();self.sent=[];self.acks=[]
        def send(body):self.sent.append(deepcopy(body));return self.response
        def ack(*args):self.acks.append(args);return True
        self.sender=PlanningCardSender(self.delivery,send_sdk=send,acknowledge_delivery=ack,enabled=True)
        self.card=dict(self.ask,id=20,version=1,kind='ask')
    def test_sender_delivers_once_and_restart_does_not_resend(self):
        self.assertEqual(self.sender.send_one('cmd','os',self.card)['status'],'delivered_and_bound')
        again=PlanningCardSender(self.delivery,send_sdk=self.sender.send,acknowledge_delivery=self.sender.ack,enabled=True)
        with self.assertRaises(PlanningError):again.send_one('cmd','os',self.card)
        self.assertEqual(len(self.sent),1);self.assertEqual(self.acks,[(20,1,'om_planning')])
    def test_sender_network_unknown_never_retries(self):
        def fail(body):self.sent.append(body);raise TimeoutError()
        self.sender.send=fail
        with self.assertRaises(PlanningError):self.sender.send_one('cmd','os',self.card)
        with self.assertRaises(PlanningError):self.sender.send_one('cmd','os',self.card)
        self.assertEqual(len(self.sent),1);self.assertFalse(self.acks)
    def test_sender_ack_unknown_retains_binding_and_blocks_resend(self):
        self.sender.ack=lambda *args:None
        with self.assertRaises(PlanningError):self.sender.send_one('cmd','os',self.card)
        row=self.gate.db.execute('SELECT state FROM planning_card_send_attempts').fetchone()
        self.assertEqual(row[0],'bound')
        with self.assertRaises(PlanningError):self.sender.send_one('cmd','os',self.card)
        self.assertEqual(len(self.sent),1)
    def test_sender_wrong_hub_question_never_sends(self):
        for field in ('title','text','options','key','about'):
            bad=deepcopy(self.card);bad[field]=[] if field=='options' else 'wrong'
            with self.subTest(field=field),self.assertRaises(PlanningError):self.sender.send_one('cmd','os',bad)
        self.assertFalse(self.sent)
    def test_sender_disabled_never_sends(self):
        self.sender.enabled=False
        with self.assertRaises(PlanningError):self.sender.send_one('cmd','os',self.card)
        self.assertFalse(self.sent)
