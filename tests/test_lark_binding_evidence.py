from copy import deepcopy
from types import SimpleNamespace
import unittest
from super_agent.first_module import PlanningError
from super_agent.lark_binding_evidence import LarkBindingEvidence
from tests import test_lark_choice_evidence as fixtures

class BindingEvidenceTests(unittest.TestCase):
    setUpBase=fixtures.ChoiceEvidenceTests.setUp
    tearDownBase=fixtures.ChoiceEvidenceTests.tearDown
    bind=fixtures.ChoiceEvidenceTests.bind
    proof=fixtures.ChoiceEvidenceTests.proof
    open_store=fixtures.ChoiceEvidenceTests.open_store

    def setUp(self):
        self.setUpBase()
        self.evidence=LarkBindingEvidence(str(self.path),owner=self.source,endpoint=self.endpoint,
            decision_open_id='ou_decision_owner',decision_chat='oc_owner',command_bot_open_id='ou_bot',
            authority='trusted-verifier',enabled=True)
        self.command={'schema':'2.0','header':{'app_id':'command-app','tenant_key':'tenant',
            'event_type':'im.message.receive_v1','event_id':'command-event'},'event':{
            'sender':{'sender_type':'user','tenant_key':'tenant',
                      'sender_id':{'open_id':'ou_command_owner','user_id':'tenant-person'}},
            'message':{'chat_type':'p2p','message_type':'text','chat_id':'command-chat',
                       'message_id':'command-message','content':'{"text":"synthetic"}'}}}
        self.event['event']['operator']['user_id']='tenant-person'
        self.card={'elements':[{'tag':'action','actions':[{'tag':'button',
            'value':{'card':10,'choice':i},'text':{'tag':'plain_text','content':str(i)}} for i in range(2)]}]}
        self.response=SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om_delivered',
            chat_id='oc_owner',msg_type='interactive',deleted=False))

    def tearDown(self):
        self.evidence.close();self.tearDownBase()

    def record(self):
        self.evidence.record_command_sdk_identity(self.command)
        self.store.record_sdk_callback(self.event)
        self.evidence.record_choice_sdk_identity(self.event)
        self.evidence.record_successful_send(self.grant,sent_card=self.card,sdk_response=self.response)

    def test_two_sdk_identities_and_send_required(self):
        with self.assertRaises(PlanningError):self.evidence.reference_for_binding(self.grant)
        self.record()
        ref=self.evidence.reference_for_binding(self.grant)
        proof=self.evidence.verify_binding(ref)
        self.assertEqual(proof.owner,self.source)
        self.assertEqual(proof.operator_open_id,'ou_decision_owner')
        self.assertTrue(proof.source_ref.startswith('sdk-identity-and-send:'))
        with self.assertRaises(PlanningError):self.evidence.verify_binding(ref)
        with self.assertRaises(PlanningError):self.evidence.verify_binding(self.grant)

    def test_missing_or_different_user_id_fails(self):
        self.event['event']['operator'].pop('user_id')
        with self.assertRaises(PlanningError):self.evidence.record_choice_sdk_identity(self.event)
        self.event['event']['operator']['user_id']='another-person'
        self.record()
        with self.assertRaises(PlanningError):self.evidence.reference_for_binding(self.grant)

    def test_identity_changes_do_not_overwrite(self):
        self.record();self.command['event']['sender']['sender_id']['user_id']='other'
        with self.assertRaises(PlanningError):self.evidence.record_command_sdk_identity(self.command)

    def test_wrong_receipt_never_proves_delivery(self):
        for attr,value in [('chat_id','other'),('message_id','other'),('msg_type','text'),('deleted',True)]:
            old=getattr(self.response.data,attr);setattr(self.response.data,attr,value)
            with self.assertRaises(PlanningError):self.evidence.record_successful_send(self.grant,sent_card=self.card,sdk_response=self.response)
            setattr(self.response.data,attr,old)
        self.response.success=lambda:False
        with self.assertRaises(PlanningError):self.evidence.record_successful_send(self.grant,sent_card=self.card,sdk_response=self.response)

    def test_text_forms_and_wrong_card_choices_rejected(self):
        for card in [{'elements':[{'tag':'input'}]}, {'elements':[{'tag':'form'}]},
            {'elements':[{'tag':'button','value':{'card':11,'choice':0}}]},
            {'elements':[{'tag':'button','value':{'card':10,'choice':True}}]}]:
            with self.assertRaises(PlanningError):self.evidence.record_successful_send(self.grant,sent_card=card,sdk_response=self.response)

    def test_persistent_minimal_receipt_no_raw_content(self):
        self.record()
        facts=str(self.evidence.db.execute('SELECT * FROM lark_binding_facts').fetchall())
        self.assertNotIn('synthetic',facts);self.assertNotIn('token',facts)
        self.assertNotIn('plain_text',facts)
