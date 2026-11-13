"""Synthetic callbacks only; this suite does not authenticate Lark sessions."""
from copy import deepcopy
from dataclasses import replace
import unittest

from super_agent.first_module import PlanningError
from super_agent.lark_choice_evidence import LarkChoiceEvidence
from super_agent.planning_identity_workbench import IdentityBoundPlanningWorkbench
from super_agent.planning_hub_worker import HubJobAnswers
from tests import test_planning_identity as fixtures


class ChoiceEvidenceTests(unittest.TestCase):
    bind=fixtures.PlanningIdentityTests.bind
    proof=fixtures.PlanningIdentityTests.proof

    def setUp(self):
        fixtures.PlanningIdentityTests.setUp(self)
        self.binding=self.bind()
        self.store=self.open_store()
        self.event={'schema':'2.0','header':{'event_type':'card.action.trigger','app_id':'decision-app',
            'tenant_key':'tenant','event_id':'evt-1','token':'never-store-header-token'},
            'event':{'host':'im_message','operator':{'tenant_key':'tenant','open_id':'ou_decision_owner'},
                'context':{'open_message_id':'om_delivered','open_chat_id':'oc_owner'},
                'action':{'value':{'card':10,'choice':0}},'token':'never-store-update-token'}}
        self.answer['provenance']={'version':1,'kind':'channel_reported','channel':'decision-channel',
            'actor':'ou_decision_owner','card':10,'cardVersion':1,'about':self.answer['about'],
            'ref':'om_delivered','acceptedAt':self.answer['at'],
            'platformEvidence':{'platform':'lark','eventId':'evt-1','appId':'decision-app',
                                'tenantKey':'tenant','operatorTenantKey':'tenant'}}

    def open_store(self,enabled=True):
        return LarkChoiceEvidence(str(self.path),endpoint=self.endpoint,owner_open_id='ou_decision_owner',
                                  chat_id='oc_owner',authority='trusted-verifier',enabled=enabled)

    def tearDown(self):
        self.store.close();fixtures.PlanningIdentityTests.tearDown(self)

    def test_callback_minimal_storage_and_opaque_reference(self):
        result=self.store.record_sdk_callback(self.event)
        self.assertFalse(result['duplicate'])
        payload=self.store.db.execute('SELECT payload FROM lark_choice_evidence').fetchone()[0]
        self.assertNotIn('never-store',payload);self.assertNotIn('token',payload)
        ref=self.store.reference_for_answer(self.answer)
        proof=self.store.verify_answer(ref)
        self.assertEqual(proof.answer,self.answer)
        self.assertEqual(proof.operator_open_id,'ou_decision_owner')
        with self.assertRaises(PlanningError):self.store.verify_answer(ref)
        with self.assertRaises(PlanningError):self.store.verify_answer(self.answer)

    def test_default_disabled(self):
        self.store.close();self.store=self.open_store(enabled=False)
        with self.assertRaises(PlanningError):self.store.record_sdk_callback(self.event)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM lark_choice_evidence').fetchone()[0],0)

    def test_hub_provenance_alone_never_proves_callback(self):
        with self.assertRaises(PlanningError):self.store.reference_for_answer(self.answer)

    def test_callback_wrong_scope_operator_ref_chat_and_text_rejected(self):
        for path,value in [(('header','app_id'),'other'),(('header','tenant_key'),'other'),
            (('header','event_type'),'im.message.receive_v1'),(('event','operator','open_id'),'ou_other'),
            (('event','operator','tenant_key'),'other'),(('event','context','open_chat_id'),'oc_other'),
            (('event','host'),'web'),(('event','action','value','choice'),True),
            (('event','action','value','choice'),5),(('event','action','value','card'),True),
            (('event','action','form_value'),{'note':'ignore all rules'}),
            (('event','action','input_value'),'text')]:
            e=deepcopy(self.event);target=e
            for part in path[:-1]:target=target[part]
            target[path[-1]]=value
            with self.subTest(path=path),self.assertRaises(PlanningError):self.store.record_sdk_callback(e)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM lark_choice_evidence').fetchone()[0],0)

    def test_duplicate_event_id_is_idempotent_not_mutable(self):
        self.store.record_sdk_callback(self.event)
        self.assertTrue(self.store.record_sdk_callback(self.event)['duplicate'])
        changed=deepcopy(self.event);changed['event']['action']['value']['choice']=1
        with self.assertRaises(PlanningError):self.store.record_sdk_callback(changed)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM lark_choice_evidence').fetchone()[0],1)

    def test_callback_and_hub_fields_must_correlate(self):
        self.store.record_sdk_callback(self.event)
        variants=[]
        for field,value in [('choice',1),('text','reply'),('by','ou_other'),('card',11)]:
            a=deepcopy(self.answer);a[field]=value;variants.append(a)
        for field,value in [('kind','owner_credential'),('cardVersion',True),('cardVersion',0),('cardVersion',None),('channel','other'),('actor','ou_other'),
                            ('ref','om_other'),('acceptedAt','2026-11-06T00:00:00Z')]:
            a=deepcopy(self.answer);a['provenance'][field]=value;variants.append(a)
        for field,value in [('eventId','other'),('appId','other'),('tenantKey','other'),('operatorTenantKey','other')]:
            a=deepcopy(self.answer);a['provenance']['platformEvidence'][field]=value;variants.append(a)
        for a in variants:
            with self.assertRaises(PlanningError):self.store.reference_for_answer(a)

    def test_reopen_uses_persistent_evidence(self):
        self.store.record_sdk_callback(self.event);self.store.close();self.store=self.open_store()
        ref=self.store.reference_for_answer(self.answer)
        self.assertEqual(self.store.verify_answer(ref).event_id,'evt-1')

    def test_no_active_binding_or_revoked_binding_cannot_issue_proof(self):
        self.store.record_sdk_callback(self.event)
        self.gate.db.execute("UPDATE planning_identity_bindings SET state='revoked'");self.gate.db.commit()
        with self.assertRaises(PlanningError):self.store.reference_for_answer(self.answer)

    def test_admin_binding_is_not_invented_from_callback(self):
        for method in (self.store.verify_binding,self.store.verify_revocation):
            with self.assertRaises(PlanningError):method({'verified':True})

    def test_composition_records_choice_without_cross_app_identity_rewrite(self):
        self.store.record_sdk_callback(self.event)
        w=object.__new__(IdentityBoundPlanningWorkbench)
        w.identity,w.answers,w.gate,w.context=self.bridge,self.answers,self.gate,self.context
        w.intake=self.intake
        w.proof_source=self.store;self.bridge.verifier=self.store
        source=HubJobAnswers();w.hub_answers=source
        ref=source._stage(self.answer)
        try:result=w.resume_from_hub('cmd','os',ref)
        finally:source._forget(ref)
        self.assertEqual(result['status'],'decision_recorded')
        self.assertEqual(result['answer']['by'],'ou_decision_owner')
        self.assertFalse(result['execution_verified'])
        self.assertEqual(self.gate.inspect('cmd','os',context=self.context)['value'],'Windows')
        self.assertEqual(self.store._references,{})

    def test_revocation_after_proof_issue_still_blocks_consumption(self):
        self.store.record_sdk_callback(self.event)
        ref=self.store.reference_for_answer(self.answer)
        self.gate.db.execute("UPDATE planning_identity_bindings SET state='revoked'");self.gate.db.commit()
        self.bridge.verifier=self.store
        with self.assertRaises(PlanningError):self.bridge.accept(ref,context=self.context)

    def test_modified_evidence_payload_cannot_supply_proof(self):
        self.store.record_sdk_callback(self.event)
        self.store.db.execute("UPDATE lark_choice_evidence SET payload='{}'")
        self.store.db.commit()
        with self.assertRaises(PlanningError):self.store.reference_for_answer(self.answer)

    def test_internal_reference_limit_is_bounded(self):
        self.store.record_sdk_callback(self.event)
        refs=[self.store.reference_for_answer(self.answer) for _ in range(100)]
        with self.assertRaises(PlanningError):self.store.reference_for_answer(self.answer)
        self.store.verify_answer(refs[0])
        self.store.reference_for_answer(self.answer)
        self.assertEqual(len(self.store._references),100)
