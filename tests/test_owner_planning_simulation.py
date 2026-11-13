from tests.historical_planning_fixture import historical_claim, historical_intake
import tempfile
import unittest
from pathlib import Path

from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningIntake, PlanningError
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate
from super_agent.planning_answers import PlanningAnswers
from tools.simulate_owner_planning import SyntheticOwnerConfig, SyntheticHub, consume_synthetic_answer


class OwnerPlanningSimulationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        path = Path(self.tmp.name)/'shared.db'
        self.source = Source('tenant','command-app','private-chat','ou_command_owner')
        self.scope = Scope('project','owner-project')
        self.context = AccessContext('tenant','ou_command_owner',frozenset([self.scope]))
        self.intake = historical_intake(path,allowed_sources=[self.source])
        self.intake.accept_intent(Intent('cmd',self.source,'message','开发一个本地 Agent'))
        historical_claim(self.intake,'cmd',claim_id='plan-claim')
        self.knowledge = KnowledgeStore(path)
        self.spec = DecisionRequirement('deployment.os',self.scope,'目标系统？',('Windows','Linux','另行说明'))
        self.gate = PlanningDecisionGate(path,intake=self.intake,knowledge=self.knowledge,
                         requirements=[self.spec],askable_keys=[self.spec.key])
        self.answers = PlanningAnswers(self.gate,decision_options={self.spec.key:{0,1}})
        self.ask = self.gate.claim_hub_ask('cmd',self.spec.key,context=self.context)
        self.hub = SyntheticHub(SyntheticOwnerConfig(self.source,'ou_hub_owner'))
        self.card = self.hub.add_ask(self.hub.worker_session,self.ask)
        self.hub.delivered(self.hub.channel_session,self.card,1,'om_card')
    def tearDown(self):
        self.gate.close(); self.knowledge.close(); self.intake.close(); self.tmp.cleanup()
    def click(self, **kwargs):
        values = dict(by='ou_hub_owner',ref='om_card',choice=0)
        values.update(kwargs)
        return self.hub.answer(self.hub.channel_session,self.card,**values)
    def consume(self):
        return consume_synthetic_answer(self.answers,self.hub,self.hub.worker_session,self.card,
                                        'cmd',self.spec.key,context=self.context)
    def test_owner_button_to_knowledge_to_single_resume(self):
        self.click()
        result = self.consume()
        self.assertEqual(result['status'],'decision_recorded')
        resume = self.answers.claim_resume('cmd',self.spec.key,context=self.context)
        self.assertEqual(resume['answer']['by'],'ou_hub_owner')
        self.assertEqual(resume['intent_text'],'开发一个本地 Agent')
        self.assertFalse(resume['execution_verified'])
        with self.assertRaises(PlanningError): self.answers.claim_resume('cmd',self.spec.key,context=self.context)
    def test_no_answer_before_confirmed_click(self):
        with self.assertRaises(PlanningError): self.consume()
        self.assertEqual(self.knowledge.list_entries(self.context,self.scope),[])
    def test_strings_alone_do_not_authenticate(self):
        with self.assertRaises(PlanningError):
            self.hub.answer(object(),self.card,by='ou_hub_owner',ref='om_card',choice=0)
        with self.assertRaises(PlanningError): self.hub.context_answer(object(),self.card)
        with self.assertRaises(PlanningError): self.consume()
    def test_wrong_owner_wrong_ref_wrong_card(self):
        for changes in ({'by':'ou_other'},{'by':'ou_command_owner'},{'ref':'om_other'}):
            with self.assertRaises(PlanningError): self.click(**changes)
        other = self.hub.add_ask(self.hub.worker_session,self.ask)
        self.hub.delivered(self.hub.channel_session,other,1,'om_other')
        with self.assertRaises(PlanningError):
            self.hub.answer(self.hub.channel_session,other,by='ou_hub_owner',ref='om_card',choice=0)
    def test_delivery_keeps_highest_version_and_first_ref(self):
        self.hub.delivered(self.hub.channel_session,self.card,3,'om_new')
        self.hub.delivered(self.hub.channel_session,self.card,1,None)
        self.assertEqual(self.hub.cards[self.card]['delivery_version'],3)
        self.assertEqual(self.hub.cards[self.card]['ref'],'om_card')
        self.assertTrue(self.click()['changed'])
        with self.assertRaises(PlanningError): self.hub.delivered(self.hub.channel_session,self.card,True,'om_card')
    def test_trim_before_length_and_blank_becomes_null(self):
        self.click(text=' '*5000 + 'Windows' + ' '*5000)
        self.assertEqual(self.hub.context_answer(self.hub.worker_session,self.card)['text'],'Windows')
        # Another card checks blank comments normalize to null, not empty strings.
        other = self.hub.add_ask(self.hub.worker_session,self.ask)
        self.hub.delivered(self.hub.channel_session,other,1,'other')
        self.hub.answer(self.hub.channel_session,other,by='ou_hub_owner',ref='other',choice=0,text=' \ufeff\n')
        self.assertIsNone(self.hub.context_answer(self.hub.worker_session,other)['text'])
    def test_decided_card_ignores_invalid_content_after_auth(self):
        self.click()
        self.assertFalse(self.click(choice=-9,text={})['changed'])
        with self.assertRaises(PlanningError): self.click(by='wrong',choice=-9,text={})
        with self.assertRaises(PlanningError): self.click(ref='wrong',choice=-9,text={})
    def test_text_is_draft_not_approval_and_hub_trim_is_visible(self):
        self.click(choice=None,text='  Windows 优先，Linux 保留接口\n')
        self.assertEqual(self.consume()['status'],'needs_interpretation')
        entries = self.knowledge.list_entries(self.context,self.scope)
        self.assertEqual(entries[0]['status'],'draft')
        self.assertEqual(entries[0]['content'],'Windows 优先，Linux 保留接口')
    def test_repeated_callback_and_context_do_not_repeat_decision(self):
        self.assertTrue(self.click()['changed'])
        self.assertFalse(self.click(choice=1)['changed'])
        self.consume()
        self.assertTrue(self.consume()['duplicate'])
        self.assertEqual(len(self.knowledge.list_entries(self.context,self.scope)),1)
    def test_wrong_question_rejected_after_hub_validation(self):
        otherask = dict(self.ask,about='different-question')
        other = self.hub.add_ask(self.hub.worker_session,otherask)
        self.hub.delivered(self.hub.channel_session,other,1,'om_other')
        self.hub.answer(self.hub.channel_session,other,by='ou_hub_owner',ref='om_other',choice=0)
        with self.assertRaises(PlanningError):
            consume_synthetic_answer(self.answers,self.hub,self.hub.worker_session,other,'cmd',self.spec.key,context=self.context)
    def test_existing_revoked_binding_is_not_bypassed(self):
        self.gate.db.execute('CREATE TABLE planning_identity_bindings(id TEXT,question_id TEXT,state TEXT)')
        question = self.gate.db.execute('SELECT id FROM planning_questions').fetchone()[0]
        self.gate.db.execute("INSERT INTO planning_identity_bindings VALUES ('binding',?,'revoked')",(question,))
        self.gate.db.commit()
        self.click()
        with self.assertRaisesRegex(PlanningError,'identity bridge'): self.consume()
        self.assertEqual(self.knowledge.list_entries(self.context,self.scope),[])
    def test_stale_context_still_rejected(self):
        self.click()
        self.knowledge.add(self.context,self.scope,kind='decision',title=self.spec.key,
                           content='Linux',source='new decision',status='confirmed')
        with self.assertRaisesRegex(PlanningError,'stale answer'): self.consume()
