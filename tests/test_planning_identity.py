from tests.historical_planning_fixture import historical_answer_control, historical_claim, historical_intake
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningIntake, PlanningError
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate
from super_agent.planning_answers import PlanningAnswers
from super_agent.planning_identity import (DecisionEndpoint, VerifiedBinding, VerifiedAnswerEvidence,
                                         VerifiedRevocation, PlanningIdentityBridge)


class TestOnlyVerifier:
    """Synthetic test double, never connect to HTTP, CLI or real events."""
    def verify_binding(self, evidence): return evidence
    def verify_answer(self, evidence): return evidence
    def verify_revocation(self, evidence): return evidence


class PlanningIdentityTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/'shared.db'
        self.source=Source('tenant','command-app','command-chat','ou_command_owner')
        self.scope=Scope('project','project')
        self.context=AccessContext('tenant',self.source.actor_id,frozenset([self.scope]))
        self.intake=historical_intake(self.path,allowed_sources=[self.source])
        self.intake.accept_intent(Intent('cmd',self.source,'msg','原文需求'))
        request=historical_claim(self.intake,'cmd',claim_id='planner')
        self.knowledge=KnowledgeStore(self.path)
        self.spec=DecisionRequirement('os',self.scope,'选择系统',('Windows','Linux'))
        self.gate=PlanningDecisionGate(self.path,intake=self.intake,knowledge=self.knowledge,
                                      requirements=[self.spec],askable_keys=['os'])
        self.answers=PlanningAnswers(self.gate,decision_options={'os':{0,1}})
        self.ask=self.gate.claim_hub_ask('cmd','os',context=self.context)
        # Consuming the answer needs a RUN v3 entry naming this card for the decision operator (checked inside the transaction).
        historical_answer_control(self.intake,'cmd','os',('tenant','decision-chat','ou_decision_owner'))
        question=self.gate.db.execute('SELECT * FROM planning_questions').fetchone()
        self.endpoint=DecisionEndpoint('hub','decision-channel','tenant','decision-app')
        self.bridge=PlanningIdentityBridge(self.answers,verifier=TestOnlyVerifier(),decision_endpoint=self.endpoint,
                                           authorities=['trusted-verifier'],decision_chat='decision-chat')
        self.grant=VerifiedBinding('trusted-verifier','grant-1','evidence:identity-and-delivery',
                                  'cmd','os',request.task_id,request.claim_id,question['id'],question['fingerprint'],
                                  self.source,self.endpoint,'ou_decision_owner',10,'om_delivered')
        self.answer=dict(card=10,title=self.ask['title'],options=self.ask['options'],choice=0,text=None,
                         about=self.ask['about'],by='ou_decision_owner',at='2026-11-05T13:00:00Z')

    def tearDown(self):
        self.gate.close();self.knowledge.close();self.intake.close();self.tmp.cleanup()

    def bind(self,grant=None):
        return self.bridge.establish(self.grant if grant is None else grant,context=self.context)

    def proof(self,binding,**changes):
        p=VerifiedAnswerEvidence('trusted-verifier','evidence:authenticated-callback','event-1',
                                binding['binding_id'],binding['version'],self.endpoint,self.grant.task_id,
                                self.grant.revision,'ou_decision_owner','om_delivered',self.answer)
        return replace(p,**changes)

    def revoke(self,binding):
        return self.bridge.revoke(VerifiedRevocation('trusted-verifier','evidence:revoke',binding['binding_id'],binding['version']))

    def test_cross_app_owner_binding_preserves_actual_operator(self):
        binding=self.bind()
        receipt=self.bridge.accept(self.proof(binding),context=self.context)
        self.assertEqual(receipt['status'],'decision_recorded')
        resume=self.bridge.claim_resume(binding['binding_id'],binding['version'],context=self.context)
        self.assertEqual(resume['answer']['by'],'ou_decision_owner')
        self.assertEqual(resume['intent_text'],'原文需求')
        self.assertNotEqual(resume['answer']['by'],self.source.actor_id)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_audit').fetchone()[0],2)

    def test_bare_context_cannot_bypass_binding_or_resume(self):
        binding=self.bind()
        for by in ('ou_decision_owner',self.source.actor_id,'本人','链接'):
            with self.subTest(by=by),self.assertRaises(PlanningError):
                self.answers.accept_answer('cmd','os',dict(self.answer,by=by),context=self.context)
        self.bridge.accept(self.proof(binding),context=self.context)
        with self.assertRaises(PlanningError):
            self.answers.claim_resume('cmd','os',context=self.context)

    def test_unverified_json_or_wrong_authority_is_rejected(self):
        for grant in ({'verified':True},replace(self.grant,authority='channel-token-holder')):
            with self.assertRaises(PlanningError):self.bind(grant)
        binding=self.bind()
        for proof in ({'verified':True,'by':'ou_decision_owner'},replace(self.proof(binding),authority='unknown')):
            with self.assertRaises(PlanningError):self.bridge.accept(proof,context=self.context)

    def test_role_labels_and_nicknames_never_bind(self):
        for actor in ('本人','链接','通道','Alice','owner'):
            with self.subTest(actor=actor),self.assertRaises(PlanningError):
                self.bind(replace(self.grant,operator_open_id=actor))

    def test_wrong_robot_owner_scope_task_revision_and_delivery_refused(self):
        variants=[replace(self.grant,endpoint=replace(self.endpoint,app_id='command-app')),
                  replace(self.grant,endpoint=replace(self.endpoint,channel_id='other')),
                  replace(self.grant,owner=replace(self.source,actor_id='ou_someone_else')),
                  replace(self.grant,owner=replace(self.source,tenant_id='other')),
                  replace(self.grant,task_id='other'),replace(self.grant,claim_id='other'),
                  replace(self.grant,question_id='other'),replace(self.grant,revision='stale'),
                  replace(self.grant,card=True),replace(self.grant,message_ref='')]
        for grant in variants:
            with self.subTest(grant=grant),self.assertRaises(PlanningError):self.bind(grant)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0],0)

    def test_binding_idempotent_conflict_and_revoked_version(self):
        binding=self.bind()
        self.assertEqual(self.bind(),binding)
        with self.assertRaises(PlanningError):self.bind(replace(self.grant,message_ref='om_changed'))
        with self.assertRaises(PlanningError):self.bind(replace(self.grant,grant_id='other'))
        self.revoke(binding)
        with self.assertRaises(PlanningError):self.bind()
        new=self.bind(replace(self.grant,grant_id='grant-2',source_ref='evidence:new-binding'))
        self.assertEqual(new['version'],2)
        with self.assertRaises(PlanningError):self.bridge.accept(self.proof(binding),context=self.context)
        self.assertEqual(self.bridge.accept(self.proof(new),context=self.context)['status'],'decision_recorded')

    def test_answer_fields_must_match_entire_binding(self):
        binding=self.bind()
        variants=[dict(binding_version=2),dict(task_id='other'),dict(revision='other'),dict(message_ref='om_other'),
                  dict(operator_open_id='ou_other'),dict(endpoint=replace(self.endpoint,app_id='other')),
                  dict(answer=dict(self.answer,card=11)),dict(answer=dict(self.answer,by='本人')),
                  dict(answer=dict(self.answer,about='wrong'))]
        for change in variants:
            with self.subTest(change=change),self.assertRaises(PlanningError):
                self.bridge.accept(self.proof(binding,**change),context=self.context)
        self.assertEqual(self.knowledge.list_entries(self.context,self.scope),[])

    def test_revoke_blocks_accept_duplicate_and_pending_resume(self):
        binding=self.bind()
        proof=self.proof(binding)
        self.bridge.accept(proof,context=self.context)
        self.revoke(binding)
        for action in (lambda:self.bridge.accept(proof,context=self.context),
                       lambda:self.bridge.claim_resume(binding['binding_id'],binding['version'],context=self.context),
                       lambda:self.answers.claim_resume('cmd','os',context=self.context)):
            with self.assertRaises(PlanningError):action()
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0],'pending')

    def test_event_replay_idempotent_changed_event_rejected(self):
        binding=self.bind();proof=self.proof(binding)
        self.assertFalse(self.bridge.accept(proof,context=self.context)['duplicate'])
        self.assertTrue(self.bridge.accept(proof,context=self.context)['duplicate'])
        with self.assertRaises(PlanningError):
            self.bridge.accept(replace(proof,answer=dict(self.answer,choice=1)),context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_events').fetchone()[0],1)
        self.assertEqual(len(self.knowledge.list_entries(self.context,self.scope)),1)

    def test_event_write_failure_rolls_back_answer_memory_and_audit(self):
        import sqlite3
        binding=self.bind()
        self.gate.db.execute("CREATE TEMP TRIGGER fail_event BEFORE INSERT ON planning_identity_events BEGIN SELECT RAISE(ABORT,'fail'); END")
        with self.assertRaises(sqlite3.IntegrityError):self.bridge.accept(self.proof(binding),context=self.context)
        self.assertEqual(self.knowledge.list_entries(self.context,self.scope),[])
        self.assertEqual(self.knowledge.audit(self.context,self.scope),[])
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_answers').fetchone()[0],0)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_audit').fetchone()[0],1)
        self.gate.db.execute('DROP TRIGGER fail_event')
        self.assertFalse(self.bridge.accept(self.proof(binding),context=self.context)['duplicate'])

    def test_restart_persists_binding_revocation_and_events(self):
        binding=self.bind();proof=self.proof(binding)
        self.bridge.accept(proof,context=self.context)
        self.gate.close()
        self.gate=PlanningDecisionGate(self.path,intake=self.intake,knowledge=self.knowledge,
                                      requirements=[self.spec],askable_keys=['os'])
        self.answers=PlanningAnswers(self.gate,decision_options={'os':{0,1}})
        self.bridge=PlanningIdentityBridge(self.answers,verifier=TestOnlyVerifier(),decision_endpoint=self.endpoint,
                                           authorities=['trusted-verifier'],decision_chat='decision-chat')
        self.assertTrue(self.bridge.accept(proof,context=self.context)['duplicate'])
        self.revoke(binding)
        self.assertEqual(self.gate.db.execute('SELECT state FROM planning_identity_bindings').fetchone()[0],'revoked')
        with self.assertRaises(PlanningError):self.bridge.accept(proof,context=self.context)

    def test_concurrent_duplicate_events_have_single_answer_and_evidence(self):
        from concurrent.futures import ThreadPoolExecutor
        binding=self.bind();proof=self.proof(binding)
        def consume(_):
            intake=historical_intake(self.path,allowed_sources=[self.source])
            intake.send_protocol=intake.listen_protocol=True   # the v3 document written in setUp is shared; each intake needs the gates
            knowledge=KnowledgeStore(self.path)
            gate=PlanningDecisionGate(self.path,intake=intake,knowledge=knowledge,requirements=[self.spec],askable_keys=['os'])
            answers=PlanningAnswers(gate,decision_options={'os':{0,1}})
            bridge=PlanningIdentityBridge(answers,verifier=TestOnlyVerifier(),decision_endpoint=self.endpoint,authorities=['trusted-verifier'],decision_chat='decision-chat')
            try:return bridge.accept(proof,context=self.context)
            finally:gate.close();knowledge.close();intake.close()
        with ThreadPoolExecutor(max_workers=5) as pool:
            results=list(pool.map(consume,range(10)))
        self.assertEqual(sum(not r['duplicate'] for r in results),1)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_events').fetchone()[0],1)
        self.assertEqual(len(self.knowledge.audit(self.context,self.scope)),1)

    def test_authenticator_error_is_sanitized(self):
        class Broken:
            def verify_binding(self,_):raise RuntimeError('do-not-expose-secret')
        self.bridge.verifier=Broken()
        with self.assertRaisesRegex(PlanningError,'^identity evidence authentication failed$'):
            self.bind()

    def test_other_endpoint_cannot_revoke_or_resume_binding(self):
        binding=self.bind()
        self.bridge.accept(self.proof(binding),context=self.context)
        for field in ('hub_id','channel_id','tenant_id','app_id'):
            other=PlanningIdentityBridge(self.answers,verifier=TestOnlyVerifier(),
                    decision_endpoint=replace(self.endpoint,**{field:'different'}),authorities=['trusted-verifier'],decision_chat='decision-chat')
            with self.subTest(field=field):
                with self.assertRaisesRegex(PlanningError,'another decision robot'):
                    other.revoke(VerifiedRevocation('trusted-verifier','evidence:revoke',binding['binding_id'],binding['version']))
                with self.assertRaisesRegex(PlanningError,'another decision robot'):
                    other.claim_resume(binding['binding_id'],binding['version'],context=self.context)
                self.assertEqual(self.gate.db.execute('SELECT state FROM planning_identity_bindings').fetchone()[0],'active')
                self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0],'pending')
        self.assertEqual(self.bridge.claim_resume(binding['binding_id'],binding['version'],context=self.context)['status'],'decision_recorded')

    def test_grant_retry_after_decision_is_stale_not_reauthorization(self):
        binding=self.bind()
        self.assertEqual(self.bind(),binding)
        proof=self.proof(binding)
        self.bridge.accept(proof,context=self.context)
        with self.assertRaisesRegex(PlanningError,'current task and question revision'):
            self.bind()
        self.assertTrue(self.bridge.accept(proof,context=self.context)['duplicate'])
        self.revoke(binding)
        with self.assertRaises(PlanningError):self.bind()
        with self.assertRaises(PlanningError):self.bridge.accept(proof,context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0],1)
        self.assertEqual(self.gate.db.execute('SELECT state FROM planning_identity_bindings').fetchone()[0],'revoked')
