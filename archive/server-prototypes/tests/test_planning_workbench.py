from tests.historical_planning_fixture import historical_control, historical_workbench
import tempfile
import unittest
from pathlib import Path

from super_agent.command_inbox import Source, VerifiedIntent, CommandError
from super_agent.first_module import PlanningError
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_workbench import LocalPlanningWorkbench


class FixtureBoundaries:
    """In-process test capabilities only; NOT production authentication."""
    def __init__(self, owner):
        self.command = object()
        self.reply = object()
        self.owner = owner
        self.answer = None
    def verify(self, envelope):
        if envelope is not self.command: raise ValueError('unauthenticated')
        return VerifiedIntent(self.owner,'message','开发本地 Agent')
    def read_answer(self, reference):
        if reference is not self.reply or self.answer is None: raise ValueError('unauthenticated hub source')
        return dict(self.answer)


class PlanningWorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name)/'shared.db'
        self.owner = Source('tenant','app','chat','owner')
        self.scope = Scope('project','work')
        self.spec = DecisionRequirement('os',self.scope,'目标操作系统？',('Windows','Linux','另行说明'))
        self.boundary = FixtureBoundaries(self.owner)
        self.w = self.open()
    def open(self):
        return LocalPlanningWorkbench(self.path,owner=self.owner,command_verifier=self.boundary,
              hub_answers=self.boundary,requirements=[self.spec],askable_keys=['os'],decision_options={'os':{0,1}},
              **historical_control(self.tmp.name,[self.owner]))
    def tearDown(self):
        self.w.close(); self.tmp.cleanup()
    def start(self):
        return historical_workbench(self.w,self.boundary.command,claim_id='planner')
    def prepare(self):
        self.request = self.start()
        packet = self.w.prepare_question(self.request.intent.command_id,'os')
        ask = packet['ask']
        self.boundary.answer = dict(card=1,title=ask['title'],options=ask['options'],choice=0,
                     text=None,about=ask['about'],by='owner',at='2026-11-05T14:00:00Z')
        return packet
    def resume(self):
        return self.w.resume_from_hub(self.request.intent.command_id,'os',self.boundary.reply)
    def test_full_real_module_composition(self):
        self.assertFalse(self.prepare()['sent'])
        resume = self.resume()
        self.assertEqual(resume['intent_text'],'开发本地 Agent')
        self.assertEqual(resume['status'],'decision_recorded')
        self.assertFalse(resume['execution_verified'])
        self.assertEqual(self.w.gate.inspect(self.request.intent.command_id,'os',context=self.w.context)['value'],'Windows')
    def test_restart_does_not_redispatch_or_resend_question(self):
        self.prepare()
        command_id = self.request.intent.command_id
        self.w.close(); self.w = self.open()
        self.assertEqual(self.start().intent.command_id,command_id)
        self.assertEqual(self.w.prepare_question(command_id,'os')['status'],'awaiting_hub_answer')
        self.assertEqual(len(self.w.intake.audit(command_id)),2)
        self.resume()
        with self.assertRaises(PlanningError): self.resume()
    def test_existing_decision_skips_question(self):
        request = self.start()
        self.w.knowledge.add(self.w.context,self.scope,kind='decision',title='os',content='Linux',source='owner',status='confirmed')
        self.assertEqual(self.w.prepare_question(request.intent.command_id,'os')['status'],'resolved')
    def test_authentication_failure_never_creates_intent(self):
        with self.assertRaises(CommandError): self.w.receive_and_start({'by':'owner'},claim_id='planner')
        self.assertEqual(self.w.intake.db.execute('SELECT count(*) FROM planning_intake').fetchone()[0],0)
    def test_untrusted_hub_reference_does_not_write(self):
        self.prepare()
        with self.assertRaises(ValueError):
            self.w.resume_from_hub(self.request.intent.command_id,'os',self.boundary.answer)
        self.assertEqual(self.w.knowledge.list_entries(self.w.context,self.scope),[])
    def test_free_text_is_draft(self):
        self.prepare(); self.boundary.answer.update(choice=None,text='请先讨论部署约束')
        self.assertEqual(self.resume()['status'],'needs_interpretation')
        self.assertEqual(self.w.knowledge.list_entries(self.w.context,self.scope)[0]['status'],'draft')
    def test_different_app_actor_does_not_gain_identity_mapping(self):
        self.prepare(); self.boundary.answer['by']='another-app-owner'
        with self.assertRaises(PlanningError): self.resume()
    def test_atomic_answer_and_resume_rollback(self):
        import sqlite3
        self.prepare()
        self.w.gate.db.execute("CREATE TEMP TRIGGER fail_resume BEFORE UPDATE ON planning_answers BEGIN SELECT RAISE(ABORT,'fail'); END")
        with self.assertRaises(sqlite3.IntegrityError): self.resume()
        self.assertEqual(self.w.knowledge.list_entries(self.w.context,self.scope),[])
        self.assertEqual(self.w.gate.db.execute('SELECT count(*) FROM planning_answers').fetchone()[0],0)
        self.w.gate.db.execute('DROP TRIGGER fail_resume')
        self.assertEqual(self.resume()['status'],'decision_recorded')
    def test_uncertain_intake_is_not_reset(self):
        intent = self.w.inbox.receive(self.boundary.command)
        with self.w.inbox.db:
            self.w.inbox.db.execute("UPDATE command_intents SET state='uncertain' WHERE command_id=?",(intent.command_id,))
        with self.assertRaisesRegex(PlanningError,'reconciliation'): self.start()
    def test_active_identity_binding_not_bypassed(self):
        self.prepare()
        self.w.gate.db.execute('CREATE TABLE planning_identity_bindings(id TEXT,question_id TEXT,state TEXT)')
        q = self.w.gate.db.execute('SELECT id FROM planning_questions').fetchone()[0]
        self.w.gate.db.execute("INSERT INTO planning_identity_bindings VALUES ('bound',?,'active')",(q,))
        self.w.gate.db.commit()
        with self.assertRaisesRegex(PlanningError,'identity bridge'): self.resume()
