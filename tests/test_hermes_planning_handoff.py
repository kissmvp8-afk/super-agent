from dataclasses import asdict
import os
from pathlib import Path
import tempfile
import unittest
from super_agent.command_inbox import CommandInbox,Source,VerifiedIntent
from super_agent.first_module import PlanningIntake,PlanningError
from super_agent.hermes_planning_handoff import HermesPlanningHandoff
from super_agent.planning_identity import _digest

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

    # -- expected_digest: main's addition over the live planning-v4 transfer_one(command_id) ----------
    def counts(self):
        handoffs=self.target.db.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='hermes_planning_handoffs'").fetchone()[0]
        rows=self.target.db.execute('SELECT COUNT(*) FROM hermes_planning_handoffs').fetchone()[0] if handoffs else 0
        return self.target.db.execute('SELECT COUNT(*) FROM planning_intake').fetchone()[0],rows
    def test_a_wrong_expected_digest_fails_and_imports_nothing(self):
        right=_digest(asdict(self.intent))
        # The last character is replaced by one that differs from it; a fixed '0' equals the real digest 1 time in 16
        # (the command id is random), which made this test fail intermittently on main.
        off_by_one=right[:-1]+('1' if right[-1]=='0' else '0')
        for wrong in ('0'*64,_digest({'another':'command'}),'not-a-digest','',off_by_one):
            with self.subTest(expected=wrong[:12]):
                with self.assertRaises(PlanningError) as raised:self.h.transfer_one(self.intent.command_id,expected_digest=wrong)
                self.assertIn('differs from explicitly selected policy',str(raised.exception))
        self.assertEqual(self.counts(),(0,0))   # nothing reached the planning intake or the handoff ledger
    def test_the_matching_expected_digest_imports_exactly_like_no_digest(self):
        right=_digest(asdict(self.intent))
        result=self.h.transfer_one(self.intent.command_id,expected_digest=right)
        self.assertEqual(self.h.transfer_one(self.intent.command_id),result)   # same task, same answer on repeat
        self.assertEqual(self.target.get(self.intent.command_id).intent.text,self.text)
        self.assertEqual(self.counts(),(1,1))
    def test_without_a_digest_it_behaves_exactly_like_the_live_transfer_one_command_id(self):
        # What planning-v4 (live) returns and records for transfer_one(command_id): no digest argument at all.
        result=self.h.transfer_one(self.intent.command_id)
        request=self.target.get(self.intent.command_id)
        self.assertEqual(result,{'task_id':request.task_id,'command_id':self.intent.command_id,'state':'awaiting_planning',
            'hops':1,'max_hops':8,'original_preserved':True,'question_sent':False,'execution_verified':False})
        row=self.target.db.execute('SELECT * FROM hermes_planning_handoffs').fetchone()
        source_task=self.source.db.execute('SELECT task_id FROM planning_intake').fetchone()[0]
        self.assertEqual(tuple(row),(self.intent.command_id,source_task,_digest(asdict(self.intent)),0,1,8,'authenticated_root_command'))
        self.assertEqual(request.intent,self.intent)
        # Passing None is the same as not passing it; both repeat idempotently.
        self.assertEqual(self.h.transfer_one(self.intent.command_id,expected_digest=None),result)
        self.assertEqual(self.counts(),(1,1))
    def test_a_digest_is_checked_before_anything_is_written_even_for_a_repeat(self):
        self.h.transfer_one(self.intent.command_id)
        before=self.counts()
        with self.assertRaises(PlanningError):self.h.transfer_one(self.intent.command_id,expected_digest='1'*64)
        self.assertEqual(self.counts(),before)
