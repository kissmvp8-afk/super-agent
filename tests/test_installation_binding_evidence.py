from dataclasses import replace
import unittest
from super_agent.first_module import PlanningError
from super_agent.installation_binding_evidence import ConfirmedInstallationBindingEvidence
from tests import test_lark_binding_evidence as fixtures

class InstallationPairingTests(unittest.TestCase):
    setUpBase=fixtures.BindingEvidenceTests.setUp
    tearDown=fixtures.BindingEvidenceTests.tearDown
    setUpChoice=fixtures.BindingEvidenceTests.setUpBase
    tearDownBase=fixtures.BindingEvidenceTests.tearDownBase
    open_store=fixtures.BindingEvidenceTests.open_store
    bind=fixtures.BindingEvidenceTests.bind
    proof=fixtures.BindingEvidenceTests.proof
    def setUp(self):
        # Reuse only synthetic app fixtures; no platform identity is claimed.
        fixtures.fixtures.ChoiceEvidenceTests.setUp(self)
        from types import SimpleNamespace
        self.evidence=ConfirmedInstallationBindingEvidence(str(self.path),owner=self.source,endpoint=self.endpoint,
            decision_open_id='ou_decision_owner',decision_chat='oc_owner',command_bot_open_id='ou_bot',
            authority='trusted-verifier',confirmation_reference='synthetic-confirmation',enabled=True)
        self.card={'elements':[{'tag':'action','actions':[{'tag':'button','value':{'card':10,'choice':i}} for i in range(2)]}]}
        self.response=SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om_delivered',chat_id='oc_owner',msg_type='interactive',deleted=False))
    def record(self):self.evidence.record_successful_send(self.grant,sent_card=self.card,sdk_response=self.response)
    def test_confirmed_pairing_plus_real_sender_hook_required(self):
        with self.assertRaises(PlanningError):self.evidence.reference_for_binding(self.grant)
        self.record();ref=self.evidence.reference_for_binding(self.grant);proof=self.evidence.verify_binding(ref)
        self.assertTrue(proof.source_ref.startswith('user-confirmed-installation-and-send:'))
        self.assertEqual(proof.owner,self.source)
        with self.assertRaises(PlanningError):self.evidence.verify_binding(ref)
    def test_other_app_or_operator_not_bound(self):
        self.record()
        for grant in (replace(self.grant,operator_open_id='ou_other'),replace(self.grant,endpoint=replace(self.endpoint,app_id='other'))):
            with self.assertRaises(PlanningError):self.evidence.reference_for_binding(grant)
    def test_no_user_id_inference_api(self):
        with self.assertRaises(PlanningError):self.evidence.record_command_sdk_identity({})
        with self.assertRaises(PlanningError):self.evidence.record_choice_sdk_identity({})
    def test_persisted_pairing_change_rejected(self):
        self.record();self.evidence.db.execute("UPDATE lark_binding_facts SET payload='{}' WHERE kind='installation_pairing'");self.evidence.db.commit()
        with self.assertRaises(PlanningError):self.evidence.reference_for_binding(self.grant)
    def test_wrong_receipt_cannot_authorize(self):
        self.response.data.chat_id='other'
        with self.assertRaises(PlanningError):self.record()
        with self.assertRaises(PlanningError):self.evidence.reference_for_binding(self.grant)
