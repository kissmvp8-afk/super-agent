import os
from pathlib import Path
import tempfile
import unittest
from super_agent.command_inbox import CommandInbox,Source,VerifiedIntent
from super_agent.first_module import PlanningIntake,PlanningError
from super_agent.hermes_planning_handoff import HermesPlanningHandoff

class HandoffTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.owner=Source('tenant','command-app','chat','ou_owner');self.envelope=object();outer=self
        self.text='  请保持我的原话\n代码与选项：A/B。  '
        class Verifier:
            def verify(self,e):
                if e is not outer.envelope:raise ValueError()
                return VerifiedIntent(outer.owner,'message',outer.text)
        self.inbox=CommandInbox(self.root/'inbox.db',verifier=Verifier(),allowed_sources=[self.owner])
        self.source=PlanningIntake(self.root/'source.db',allowed_sources=[self.owner])
        self.target=PlanningIntake(self.root/'target.db',allowed_sources=[self.owner])
        for p in self.root.glob('*.db'):os.chmod(p,0o600)
        self.intent=self.inbox.receive(self.envelope);self.inbox.dispatch(self.intent.command_id,self.source,enabled=True)
        self.h=HermesPlanningHandoff(self.root/'inbox.db',self.root/'source.db',owner=self.owner,target=self.target,enabled=True)
    def tearDown(self):self.inbox.close();self.source.close();self.target.close();self.tmp.cleanup()
    def test_preserves_original_and_root_hop_without_claim_or_question(self):
        before=(self.root/'inbox.db').read_bytes(),(self.root/'source.db').read_bytes()
        result=self.h.transfer_one(self.intent.command_id)
        self.assertEqual(self.target.get(self.intent.command_id).intent.text,self.text)
        self.assertEqual((result['hops'],result['max_hops']),(1,8));self.assertFalse(result['question_sent'])
        self.assertEqual(result['state'],'awaiting_planning');self.assertFalse(result['execution_verified'])
        self.assertEqual(before,((self.root/'inbox.db').read_bytes(),(self.root/'source.db').read_bytes()))
        self.assertEqual(self.h.transfer_one(self.intent.command_id)['task_id'],result['task_id'])
    def test_pending_or_uncertain_not_imported(self):
        for state in ('pending','claimed','uncertain'):
            self.inbox.db.execute('UPDATE command_intents SET state=?',(state,));self.inbox.db.commit()
            with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
        self.assertEqual(self.target.db.execute('SELECT COUNT(*) FROM planning_intake').fetchone()[0],0)
    def test_mismatch_and_foreign_owner_rejected(self):
        self.source.db.execute("UPDATE planning_intake SET text='changed'");self.source.db.commit()
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
    def test_no_unknown_command_or_test_marker(self):
        with self.assertRaises(PlanningError):self.h.transfer_one('unknown')
        for db,table in [(self.inbox.db,'command_intents'),(self.source.db,'planning_intake')]:
            db.execute('UPDATE '+table+' SET text=?',('HERMES-INTAKE-20261106-A',));db.commit()
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
    def test_public_source_or_symlink_rejected(self):
        os.chmod(self.root/'source.db',0o644)
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
        os.chmod(self.root/'source.db',0o600);(self.root/'link.db').symlink_to(self.root/'source.db')
        h=HermesPlanningHandoff(self.root/'inbox.db',self.root/'link.db',owner=self.owner,target=self.target,enabled=True)
        with self.assertRaises(PlanningError):h.transfer_one(self.intent.command_id)
    def test_cannot_repurpose_source_as_target(self):
        with self.assertRaises(PlanningError):HermesPlanningHandoff(self.root/'inbox.db',self.root/'source.db',owner=self.owner,target=self.source,enabled=True)
    def test_disabled_and_exclusion(self):
        self.h.enabled=False
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
        self.h.enabled=True;self.h.excluded={self.intent.command_id}
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id)
