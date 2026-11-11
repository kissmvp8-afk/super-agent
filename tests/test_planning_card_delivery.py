from copy import deepcopy
from types import SimpleNamespace
import unittest
from super_agent.first_module import PlanningError
from super_agent.planning_card_delivery import PlanningCardDelivery
from tests import test_planning_identity as fixtures

class TestReceiptVerifier:
    """Local fixture only, never a production authentication verifier."""
    def record_successful_send(self,grant,**kwargs):self.grant=grant
    def reference_for_binding(self,grant):return grant

class PlanningCardDeliveryTests(unittest.TestCase):
    setUpBase=fixtures.PlanningIdentityTests.setUp
    tearDown=fixtures.PlanningIdentityTests.tearDown
    def setUp(self):
        self.setUpBase();self.evidence=TestReceiptVerifier()
        w=SimpleNamespace(gate=self.gate,answers=self.answers,identity=self.bridge,context=self.context)
        self.delivery=PlanningCardDelivery(w,evidence=self.evidence,operator_open_id='ou_decision_owner',
            authority='trusted-verifier',excluded_cards=[10],excluded_messages=['om_smoke'],enabled=True)
        self.response=SimpleNamespace(data=SimpleNamespace(message_id='om_planning'))
    def test_card_title_is_the_ask_title_as_the_live_release_shows_it(self):
        # The live planning release shows ask['title'] (always the same fixed title) as the card
        # header, and planning_answers binds answers to ask['title']. The question text is NOT the title.
        ref,body=self.delivery.prepare('cmd','os',20)
        title=body['header']['title']['content']
        self.assertEqual(title,self.ask['title'])
        self.assertEqual(title,'开发规划确认')
        question=self.delivery.w.gate.requirements['os'].question
        self.assertNotEqual(question,self.ask['title'])   # otherwise this test could not tell them apart
        self.assertNotEqual(title,question)
        self.assertEqual(body['header'],{'title':{'tag':'plain_text','content':'开发规划确认'}})
    def test_the_question_text_never_appears_in_the_card_header(self):
        ref,body=self.delivery.prepare('cmd','os',20)
        self.assertNotIn(self.delivery.w.gate.requirements['os'].question,body['header']['title']['content'])
        result=self.delivery.accept_successful_send(ref,sent_card=body,sdk_response=self.response)
        self.assertEqual(result['version'],1)   # and the exact-body check still binds the delivery
    def test_new_question_card_has_exact_choices_and_binds(self):
        ref,body=self.delivery.prepare('cmd','os',20)
        self.assertEqual([b['text']['content'] for b in body['elements'][0]['actions']],self.ask['options'])
        result=self.delivery.accept_successful_send(ref,sent_card=body,sdk_response=self.response)
        self.assertEqual(result['version'],1)
        self.assertEqual(self.evidence.grant.card,20)
        self.assertEqual(self.evidence.grant.message_ref,'om_planning')
        with self.assertRaises(PlanningError):self.delivery.prepare('cmd','os',21)
    def test_smoke_card_and_receipt_never_reused(self):
        with self.assertRaises(PlanningError):self.delivery.prepare('cmd','os',10)
        ref,body=self.delivery.prepare('cmd','os',20)
        self.response.data.message_id='om_smoke'
        with self.assertRaises(PlanningError):self.delivery.accept_successful_send(ref,sent_card=body,sdk_response=self.response)
    def test_changed_card_or_untrusted_reference_rejected(self):
        ref,body=self.delivery.prepare('cmd','os',20)
        changed=deepcopy(body);changed['elements'][0]['actions'][0]['text']['content']='different'
        with self.assertRaises(PlanningError):self.delivery.accept_successful_send(ref,sent_card=changed,sdk_response=self.response)
        with self.assertRaises(PlanningError):self.delivery.accept_successful_send(ref,sent_card=body,sdk_response=self.response)
        with self.assertRaises(PlanningError):self.delivery.accept_successful_send({},sent_card=body,sdk_response=self.response)
    def test_pending_question_not_repeated(self):
        self.delivery.prepare('cmd','os',20)
        with self.assertRaises(PlanningError):self.delivery.prepare('cmd','os',21)
    def test_disabled_does_not_prepare(self):
        self.delivery.enabled=False
        with self.assertRaises(PlanningError):self.delivery.prepare('cmd','os',20)
    def test_revision_change_after_send_does_not_bind_or_answer(self):
        ref,body=self.delivery.prepare('cmd','os',20)
        self.gate.db.execute("UPDATE planning_questions SET fingerprint='changed'");self.gate.db.commit()
        with self.assertRaises(PlanningError):self.delivery.accept_successful_send(ref,sent_card=body,sdk_response=self.response)
        self.assertEqual(self.gate.db.execute('SELECT COUNT(*) FROM planning_identity_bindings').fetchone()[0],0)
        self.assertEqual(self.gate.db.execute('SELECT COUNT(*) FROM planning_answers').fetchone()[0],0)
