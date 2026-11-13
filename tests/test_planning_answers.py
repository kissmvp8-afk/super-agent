from tests.historical_planning_fixture import historical_claim, historical_intake
import tempfile
import unittest
from copy import deepcopy
from dataclasses import replace
from pathlib import Path

from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningIntake, PlanningError
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate
from super_agent.planning_answers import PlanningAnswers


class PlanningAnswersTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name)/'shared.db'
        self.source = Source('tenant','app','chat','owner')
        self.scope = Scope('project','project-1')
        self.context = AccessContext('tenant','owner',frozenset([self.scope]))
        self.intake = historical_intake(self.path,allowed_sources=[self.source])
        self.intake.accept_intent(Intent('cmd',self.source,'msg','  开发原文\n'))
        historical_claim(self.intake,'cmd',claim_id='planner')
        self.knowledge = KnowledgeStore(self.path)
        self.spec = DecisionRequirement('deployment.os',self.scope,'目标系统？',('Windows','Linux','另行说明'))
        self.gate = PlanningDecisionGate(self.path,intake=self.intake,knowledge=self.knowledge,
                                        requirements=[self.spec],askable_keys=[self.spec.key])
        self.answers = PlanningAnswers(self.gate,decision_options={self.spec.key:{0,1}})
        self.ask = self.gate.claim_hub_ask('cmd',self.spec.key,context=self.context)
        self.answer = dict(card=10,title=self.ask['title'],options=self.ask['options'],choice=0,
                           text=None,about=self.ask['about'],by='owner',at='2026-11-05T12:00:00Z')

    def tearDown(self):
        self.gate.close()
        self.knowledge.close()
        self.intake.close()
        self.tmp.cleanup()

    def accept(self, answer=None):
        return self.answers.accept_answer('cmd',self.spec.key,self.answer if answer is None else answer,context=self.context)

    def entries(self):
        return self.knowledge.list_entries(self.context,self.scope)

    def test_button_decision_is_confirmed_with_source_and_one_resume(self):
        receipt = self.accept()
        self.assertEqual(receipt['status'],'decision_recorded')
        entry = self.entries()[0]
        self.assertEqual((entry['kind'],entry['status'],entry['content']),('decision','confirmed','Windows'))
        self.assertIn('hub:card:10:question:',entry['source'])
        result = self.gate.inspect('cmd',self.spec.key,context=self.context)
        self.assertEqual(result['value'],'Windows')
        resume = self.answers.claim_resume('cmd',self.spec.key,context=self.context)
        self.assertEqual(resume['intent_text'],'  开发原文\n')
        self.assertEqual(resume['task_id'],self.intake.get('cmd').task_id)
        self.assertFalse(resume['execution_verified'])
        with self.assertRaises(PlanningError):
            self.answers.claim_resume('cmd',self.spec.key,context=self.context)

    def test_duplicate_answer_across_reopen_has_no_extra_knowledge(self):
        first = self.accept()
        self.gate.close()
        self.gate = PlanningDecisionGate(self.path,intake=self.intake,knowledge=self.knowledge,
                                        requirements=[self.spec],askable_keys=[self.spec.key])
        self.answers = PlanningAnswers(self.gate,decision_options={self.spec.key:{0,1}})
        repeated = self.accept(dict(self.answer,at='2026-11-05T13:00:00Z'))
        self.assertTrue(repeated['duplicate'])
        self.assertEqual(repeated['entry_ids'],first['entry_ids'])
        self.assertEqual(len(self.entries()),1)
        with self.assertRaises(PlanningError):
            self.accept(dict(self.answer,choice=1))
        with self.assertRaises(PlanningError):
            self.accept(dict(self.answer,card=11))

    def test_free_text_is_draft_not_confirmed_decision(self):
        result = self.accept(dict(self.answer,choice=None,text='具体要求请先讨论'))
        self.assertEqual(result['status'],'needs_interpretation')
        self.assertEqual(self.entries()[0]['status'],'draft')
        self.assertEqual(self.entries()[0]['kind'],'knowledge')
        self.assertEqual(self.answers.claim_resume('cmd',self.spec.key,context=self.context)['answer']['text'],'具体要求请先讨论')
        with self.assertRaises(PlanningError):
            self.gate.claim_hub_ask('cmd',self.spec.key,context=self.context)

    def test_nonconcrete_choice_and_button_with_comment_require_interpretation(self):
        for choice,text in ((2,None),(0,'不是这个，我要别的')):
            with self.subTest(choice=choice):
                # Separate tasks preserve the one-answer-per-question rule.
                cmd = 'cmd-' + str(choice)
                self.intake.accept_intent(Intent(cmd,self.source,'msg-' + str(choice),'意向'))
                historical_claim(self.intake,cmd,claim_id='planner-' + str(choice))
                ask = self.gate.claim_hub_ask(cmd,self.spec.key,context=self.context)
                answer = dict(self.answer,card=20+choice,about=ask['about'],choice=choice,text=text)
                result = self.answers.accept_answer(cmd,self.spec.key,answer,context=self.context)
                self.assertEqual(result['status'],'needs_interpretation')
        self.assertTrue(all(e['status']=='draft' for e in self.entries()))

    def test_wrong_binding_and_malformed_answers_do_not_write(self):
        updates = ({'by':'other'},{'about':'different'},{'title':'different'},{'options':['a','b']},
                   {'card':True},{'card':0},{'choice':True},{'choice':3},{'choice':None,'text':None},
                   {'text':'x'*4001},{'text':'\ud800'},{'at':'bad'},{'at':'2026-11-05T12:00:00'})
        for update in updates:
            with self.subTest(update=repr(update)),self.assertRaises(PlanningError):
                self.accept(dict(self.answer,**update))
        self.assertEqual(self.entries(),[])
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_answers').fetchone()[0],0)

    def test_stale_answer_refused_after_new_decision(self):
        self.knowledge.add(self.context,self.scope,kind='decision',title=self.spec.key,content='Linux',source='message:new',status='confirmed')
        with self.assertRaisesRegex(PlanningError,'stale answer'):
            self.accept()
        self.assertEqual(len(self.entries()),1)

    def test_later_decision_change_blocks_resume(self):
        self.accept()
        entry = self.entries()[0]
        self.knowledge.supersede(self.context,self.scope,entry['id'],content='Linux',source='message:later')
        with self.assertRaisesRegex(PlanningError,'context changed'):
            self.answers.claim_resume('cmd',self.spec.key,context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0],'pending')

    def test_ledger_failure_rolls_back_knowledge_and_audit(self):
        import sqlite3
        self.gate.db.execute("CREATE TEMP TRIGGER fail_answer BEFORE INSERT ON planning_answers BEGIN SELECT RAISE(ABORT,'fail'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.accept()
        self.assertEqual(self.entries(),[])
        self.assertEqual(self.knowledge.audit(self.context,self.scope),[])
        self.gate.db.execute('DROP TRIGGER fail_answer')
        self.assertEqual(self.accept()['status'],'decision_recorded')

    def test_credential_like_free_text_not_archived(self):
        with self.assertRaises(ValueError):
            self.accept(dict(self.answer,choice=None,text='password=do-not-store'))
        self.assertEqual(self.entries(),[])
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_answers').fetchone()[0],0)

    def test_extra_fields_are_not_archived(self):
        self.accept(dict(self.answer,unrelated='do-not-archive'))
        result = self.answers.claim_resume('cmd',self.spec.key,context=self.context)
        self.assertNotIn('unrelated',result['answer'])

    def test_conflict_answer_supersedes_only_displayed_current_tips(self):
        originals = [self.knowledge.add(self.context,self.scope,kind='decision',title=self.spec.key,
                    content=value,source='message:'+value,status='confirmed') for value in ('Windows','Linux')]
        self.intake.accept_intent(Intent('conflict',self.source,'msg-conflict','冲突确认'))
        historical_claim(self.intake,'conflict',claim_id='conflict-planner')
        ask = self.gate.claim_hub_ask('conflict',self.spec.key,context=self.context)
        answer = dict(self.answer,card=30,about=ask['about'],choice=1)
        receipt = self.answers.accept_answer('conflict',self.spec.key,answer,context=self.context)
        self.assertEqual(len(receipt['entry_ids']),2)
        self.assertEqual({e['content'] for e in self.entries()},{'Linux'})
        for entry in originals:
            history = self.knowledge.history(self.context,self.scope,entry['id'])
            self.assertEqual(len(history),2)
            self.assertEqual(history[0]['content'],entry['content'])
        self.assertEqual(self.gate.inspect('conflict',self.spec.key,context=self.context)['value'],'Linux')

    def test_card_cannot_be_rebound_to_another_question(self):
        self.accept(dict(self.answer,choice=2))
        self.intake.accept_intent(Intent('other',self.source,'msg-other','意向'))
        historical_claim(self.intake,'other',claim_id='other-planner')
        ask = self.gate.claim_hub_ask('other',self.spec.key,context=self.context)
        with self.assertRaisesRegex(PlanningError,'card already bound'):
            self.answers.accept_answer('other',self.spec.key,dict(self.answer,about=ask['about'],choice=2),context=self.context)
        self.assertEqual(len(self.entries()),1)

    def test_different_owner_context_rejected(self):
        with self.assertRaises(PlanningError):
            self.answers.accept_answer('cmd',self.spec.key,self.answer,context=replace(self.context,actor_id='other'))
        with self.assertRaises(PlanningError):
            self.answers.accept_answer('cmd',self.spec.key,self.answer,context=replace(self.context,tenant_id='other'))

    def test_concurrent_answer_delivery_writes_one_memory(self):
        from concurrent.futures import ThreadPoolExecutor
        def accept(_):
            intake = historical_intake(self.path,allowed_sources=[self.source])
            knowledge = KnowledgeStore(self.path)
            gate = PlanningDecisionGate(self.path,intake=intake,knowledge=knowledge,
                                        requirements=[self.spec],askable_keys=[self.spec.key])
            answers = PlanningAnswers(gate,decision_options={self.spec.key:{0,1}})
            try:
                return answers.accept_answer('cmd',self.spec.key,self.answer,context=self.context)
            finally:
                gate.close()
                knowledge.close()
                intake.close()
        with ThreadPoolExecutor(max_workers=5) as pool:
            receipts = list(pool.map(accept,range(10)))
        self.assertEqual(sum(not receipt['duplicate'] for receipt in receipts),1)
        self.assertEqual(len(self.entries()),1)
        self.assertEqual(len(self.knowledge.audit(self.context,self.scope)),1)

    def _answer_child(self, mode):
        import subprocess
        import sys
        code = '''
import json, os, sys
from super_agent.command_inbox import Source
from tests.historical_planning_fixture import historical_intake
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate
from super_agent.planning_answers import PlanningAnswers
path,mode=sys.argv[1:]
source=Source('tenant','app','chat','owner')
scope=Scope('project','project-1')
context=AccessContext('tenant','owner',frozenset([scope]))
intake=historical_intake(path,allowed_sources=[source])
knowledge=KnowledgeStore(path)
spec=DecisionRequirement('deployment.os',scope,'目标系统？',('Windows','Linux','另行说明'))
gate=PlanningDecisionGate(path,intake=intake,knowledge=knowledge,requirements=[spec],askable_keys=[spec.key])
answers=PlanningAnswers(gate,decision_options={spec.key:{0,1}})
ask=json.loads(gate.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
answer=dict(card=10,title=ask['title'],options=ask['options'],choice=0,text=None,about=ask['about'],by='owner',at='2026-11-05T12:00:00Z')
if mode=='mid':
    gate.db.create_function('exit_now',0,lambda:os._exit(91))
    gate.db.execute("CREATE TEMP TRIGGER exit_answer BEFORE INSERT ON planning_answers BEGIN SELECT exit_now(); END")
answers.accept_answer('cmd',spec.key,answer,context=context)
if mode=='resume':
    answers.claim_resume('cmd',spec.key,context=context)
    os._exit(93)
os._exit(92)
'''
        return subprocess.run([sys.executable,'-c',code,str(self.path),mode],
                              cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True,timeout=20)

    def test_process_exit_mid_answer_rolls_back_memory_and_audit(self):
        child=self._answer_child('mid')
        self.assertEqual(child.returncode,91,child.stderr)
        self.assertEqual(self.entries(),[])
        self.assertEqual(self.knowledge.audit(self.context,self.scope),[])
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_answers').fetchone()[0],0)
        self.assertFalse(self.accept()['duplicate'])

    def test_process_exit_after_answer_commit_preserves_single_resume(self):
        child=self._answer_child('answer')
        self.assertEqual(child.returncode,92,child.stderr)
        self.assertTrue(self.accept()['duplicate'])
        self.assertEqual(len(self.entries()),1)
        self.assertEqual(self.answers.claim_resume('cmd',self.spec.key,context=self.context)['status'],'decision_recorded')

    def test_process_exit_after_resume_commit_does_not_replay(self):
        child=self._answer_child('resume')
        self.assertEqual(child.returncode,93,child.stderr)
        self.assertTrue(self.accept()['duplicate'])
        with self.assertRaises(PlanningError):
            self.answers.claim_resume('cmd',self.spec.key,context=self.context)
        self.assertEqual(len(self.entries()),1)
