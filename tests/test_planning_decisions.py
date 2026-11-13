from tests.historical_planning_fixture import historical_claim, historical_intake
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningIntake, PlanningError
from super_agent.knowledge import AccessContext, AccessDenied, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate


class DecisionGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.scope = Scope('project', 'project-1')
        self.context = AccessContext('tenant', 'owner', frozenset([self.scope]))
        self.source = Source('tenant', 'app', 'chat', 'owner')
        self.intake = historical_intake(self.root/'shared.db', allowed_sources=[self.source])
        self.intake.accept_intent(Intent('cmd', self.source, 'msg', '开发订单助手'))
        historical_claim(self.intake,'cmd', claim_id='worker')
        self.knowledge = KnowledgeStore(self.root/'shared.db')
        self.spec = DecisionRequirement('deployment.os', self.scope, '目标系统是什么？', ('Windows', 'Linux', '另行说明'))
        self.gate = self.open()

    def open(self, *, askable=('deployment.os',)):
        return PlanningDecisionGate(self.root/'shared.db', intake=self.intake, knowledge=self.knowledge,
                                    requirements=[self.spec], askable_keys=askable)

    def tearDown(self):
        self.gate.close()
        self.knowledge.close()
        self.intake.close()
        self.tmp.cleanup()

    def add(self, content='Windows', **kw):
        return self.knowledge.add(self.context, self.scope, kind=kw.pop('kind','decision'),
                                  title=kw.pop('title',self.spec.key), content=content,
                                  source=kw.pop('source','message:decision-1'), status=kw.pop('status','confirmed'), **kw)

    def inspect(self):
        return self.gate.inspect('cmd', self.spec.key, context=self.context)

    def claim(self):
        return self.gate.claim_hub_ask('cmd', self.spec.key, context=self.context)

    def test_confirmed_exact_decision_reused_with_source(self):
        entry = self.add()
        result = self.inspect()
        self.assertEqual(result['status'], 'resolved')
        self.assertEqual(result['value'], 'Windows')
        self.assertEqual(result['references'][0]['id'], entry['id'])
        self.assertEqual(result['references'][0]['source'], 'message:decision-1')
        with self.assertRaises(PlanningError):
            self.claim()
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_questions').fetchone()[0], 0)

    def test_identical_confirmed_values_are_not_conflict(self):
        self.add()
        self.add(source='message:decision-2')
        result = self.inspect()
        self.assertEqual(result['status'], 'resolved')
        self.assertEqual(len(result['references']), 2)

    def test_draft_rejected_knowledge_and_substring_are_not_decisions(self):
        self.add(status='draft')
        self.add(status='rejected')
        self.add(kind='knowledge')
        self.add(title='prefix ' + self.spec.key)
        self.assertEqual(self.inspect()['reason'], 'missing')

    def test_latest_version_replaces_old(self):
        old = self.add()
        new = self.knowledge.supersede(self.context, self.scope, old['id'], content='Linux', source='message:new')
        result = self.inspect()
        self.assertEqual(result['value'], 'Linux')
        self.assertEqual([ref['id'] for ref in result['references']], [new['id']])

    def test_conflicting_values_prepare_hub_ask_with_evidence(self):
        a, b = self.add(), self.add('Linux', source='message:second')
        self.assertEqual(self.inspect()['reason'], 'conflicting')
        ask = self.claim()
        self.assertEqual(set(ask), {'title','text','options','key','about'})
        self.assertIn(a['id'], ask['text'])
        self.assertIn(b['source'], ask['text'])
        self.assertIn(self.intake.get('cmd').task_id, ask['text'])
        self.assertEqual(ask['options'], list(self.spec.options))
        self.assertTrue(ask['about'].startswith('super-agent:planning:'))

    def test_repeat_missing_question_reuses_id_across_restart(self):
        first = self.inspect()
        self.gate.close()
        self.gate = self.open()
        self.assertEqual(self.inspect(), first)
        ask = self.claim()
        self.gate.close()
        self.gate = self.open()
        self.assertEqual(self.inspect()['question_state'], 'claimed')
        with self.assertRaises(PlanningError):
            self.claim()
        self.assertTrue(ask['key'].startswith('sa-planning-'))

    def test_new_decision_suppresses_pending_question(self):
        self.inspect()
        self.add()
        self.assertEqual(self.inspect()['status'], 'resolved')
        with self.assertRaises(PlanningError):
            self.claim()
        self.assertEqual(self.gate.db.execute('SELECT state FROM planning_questions').fetchone()[0], 'suppressed')

    def test_changed_conflict_requires_reconciliation_not_another_question(self):
        self.add()
        self.add('Linux')
        self.inspect()
        self.add('macOS')
        with self.assertRaisesRegex(PlanningError, 'context changed'):
            self.claim()
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_questions').fetchone()[0], 1)

    def test_prior_claim_cannot_be_unsent_by_new_decision(self):
        self.claim()
        self.add()
        result = self.inspect()
        self.assertTrue(result['previous_question_claimed'])
        self.assertEqual(result['status'], 'resolved')
        with self.assertRaises(PlanningError):
            self.claim()

    def test_question_policy_denies_missing_and_conflicting(self):
        self.gate.close()
        self.gate = self.open(askable=())
        self.assertEqual(self.inspect()['status'], 'blocked_by_question_policy')
        with self.assertRaises(PlanningError):
            self.claim()
        self.add()
        self.assertEqual(self.inspect()['status'], 'resolved')
        self.add('Linux')
        self.assertEqual(self.inspect()['status'], 'blocked_by_question_policy')
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_questions').fetchone()[0], 0)

    def test_access_and_owner_boundaries(self):
        for context in (replace(self.context, tenant_id='other'), replace(self.context, actor_id='other'), None):
            with self.subTest(context=context), self.assertRaises(PlanningError):
                self.gate.inspect('cmd', self.spec.key, context=context)
        with self.assertRaises(AccessDenied):
            self.gate.inspect('cmd', self.spec.key, context=replace(self.context, allowed_scopes=frozenset()))
        with self.assertRaises(PlanningError):
            self.gate.inspect('cmd','unknown',context=self.context)

    def test_no_implicit_scope_inheritance(self):
        scope = Scope('global')
        context = replace(self.context, allowed_scopes=frozenset([scope,self.scope]))
        self.knowledge.add(context,scope,kind='decision',title=self.spec.key,content='Linux',source='message:global',status='confirmed')
        result = self.gate.inspect('cmd',self.spec.key,context=context)
        self.assertEqual(result['reason'],'missing')
        self.assertEqual(result['references'],[])

    def test_unclaimed_planning_task_refused(self):
        self.intake.accept_intent(Intent('other', self.source, 'msg-other', '意向'))
        with self.assertRaises(PlanningError):
            self.gate.inspect('other',self.spec.key,context=self.context)

    def test_invalid_requirements(self):
        for update in ({'key':''},{'scope':None},{'question':''},{'options':[]},{'options':('a','a')},{'options':('a',)}, {'options':('a','\ud800')}):
            with self.subTest(update=update), self.assertRaises(PlanningError):
                replace(self.spec,**update)

    def test_concurrent_question_claim_returns_only_once(self):
        from concurrent.futures import ThreadPoolExecutor
        self.inspect()
        def claim(_):
            intake = historical_intake(self.root/'shared.db', allowed_sources=[self.source])
            knowledge = KnowledgeStore(self.root/'shared.db')
            gate = PlanningDecisionGate(self.root/'shared.db', intake=intake, knowledge=knowledge,
                                        requirements=[self.spec], askable_keys=[self.spec.key])
            try:
                return gate.claim_hub_ask('cmd',self.spec.key,context=self.context)
            except PlanningError:
                return None
            finally:
                gate.close()
                knowledge.close()
                intake.close()
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(claim,range(10)))
        self.assertEqual(sum(result is not None for result in results),1)
        self.assertEqual(self.gate.db.execute('SELECT count(*) FROM planning_questions').fetchone()[0],1)

    def test_upstream_option_boundaries_and_unicode(self):
        replace(self.spec, options=('😀'*200, 'b', 'c', 'd', 'e'))
        for options in (tuple(str(n) for n in range(6)), ('a'*201, 'b'), ('😀'*201, 'b'), ('\ufeff', 'b')):
            with self.subTest(options=options), self.assertRaises(PlanningError):
                replace(self.spec, options=options)

    def test_full_evidence_text_4000_passes_and_4001_not_persisted(self):
        import json
        first = self.add('x')
        self.add('y')
        self.inspect()
        baseline = json.loads(self.gate.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
        padding = 4000 - len(baseline['text'])
        # Replace a one-character value with a measured boundary payload. UUIDs
        # and single-digit versions have fixed lengths; use the same source.
        updated = self.knowledge.supersede(self.context,self.scope,first['id'],content='x'*(padding+1),source='message:decision-1')
        self.intake.accept_intent(Intent('boundary',self.source,'msg-boundary','边界'))
        historical_claim(self.intake,'boundary',claim_id='boundary-worker')
        ask = self.gate.claim_hub_ask('boundary',self.spec.key,context=self.context)
        self.assertEqual(len(ask['text']),4000)
        self.knowledge.supersede(self.context,self.scope,updated['id'],content='x'*(padding+2),source='message:decision-1')
        self.intake.accept_intent(Intent('oversized',self.source,'msg-oversized','超界'))
        historical_claim(self.intake,'oversized',claim_id='oversized-worker')
        task_id = self.intake.get('oversized').task_id
        with self.assertRaisesRegex(PlanningError,'hub ask text'):
            self.gate.claim_hub_ask('oversized',self.spec.key,context=self.context)
        self.assertIsNone(self.gate.db.execute('SELECT 1 FROM planning_questions WHERE task_id=?',(task_id,)).fetchone())

    def test_legacy_invalid_payload_refused_before_claim(self):
        import json
        self.inspect()
        original = json.loads(self.gate.db.execute('SELECT ask_json FROM planning_questions').fetchone()[0])
        for update in ({'text':'x'*4001},{'title':'x'*201},{'key':'x'*101},{'about':'x'*4001},
                       {'options':['a','b','c','d','e','f']},{'options':['x'*201,'b']},
                       {'options':['\ufeff','b']}):
            ask = dict(original,**update)
            with self.gate.db:
                self.gate.db.execute('UPDATE planning_questions SET ask_json=?',(json.dumps(ask),))
            with self.subTest(update=update), self.assertRaises(PlanningError):
                self.claim()
            self.assertEqual(self.gate.db.execute('SELECT state FROM planning_questions').fetchone()[0],'pending')

    def test_separate_database_can_inspect_but_cannot_claim(self):
        gate = PlanningDecisionGate(self.root/'separate.db',intake=self.intake,knowledge=self.knowledge,
                                    requirements=[self.spec],askable_keys=[self.spec.key])
        try:
            result = gate.inspect('cmd',self.spec.key,context=self.context)
            self.assertEqual(result['question_state'],'pending')
            with self.assertRaisesRegex(PlanningError,'shared file database'):
                gate.claim_hub_ask('cmd',self.spec.key,context=self.context)
            self.assertEqual(gate.db.execute('SELECT state FROM planning_questions').fetchone()[0],'pending')
        finally:
            gate.close()

    def test_active_external_transaction_is_refused_without_rollback(self):
        self.knowledge._db.execute('BEGIN')
        try:
            with self.assertRaisesRegex(PlanningError,'no active transaction'):
                self.claim()
            self.assertTrue(self.knowledge._db.in_transaction)
        finally:
            self.knowledge._db.rollback()

    def test_decision_committed_before_claim_suppresses_without_intermediate_inspect(self):
        self.inspect()
        self.add()
        with self.assertRaisesRegex(PlanningError,'no permitted unresolved'):
            self.claim()
        self.assertEqual(self.gate.db.execute('SELECT state FROM planning_questions').fetchone()[0],'suppressed')

    def test_shared_write_lock_prevents_update_between_read_and_claim(self):
        import sqlite3
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event
        ready, start, attempted, release = (Event() for _ in range(4))
        def update_decision():
            store = KnowledgeStore(self.root/'shared.db')
            store._db.execute('PRAGMA busy_timeout=100')
            try:
                ready.set()
                if not start.wait(5):
                    raise AssertionError('snapshot never reached')
                try:
                    store._db.execute('BEGIN IMMEDIATE')
                except sqlite3.OperationalError as exc:
                    if 'locked' not in str(exc):
                        raise
                else:
                    store._db.rollback()
                    raise AssertionError('writer acquired lock during claim snapshot')
                finally:
                    attempted.set()
                if not release.wait(5):
                    raise AssertionError('claim did not release writer')
                return store.add(self.context,self.scope,kind='decision',title=self.spec.key,
                                 content='Windows',source='message:after-claim',status='confirmed')
            finally:
                store.close()
        original = self.gate._evidence
        def observe_snapshot(*args,**kwargs):
            result = original(*args,**kwargs)
            start.set()
            if not attempted.wait(5):
                raise AssertionError('concurrent write was not attempted')
            return result
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(update_decision)
            self.assertTrue(ready.wait(5))
            self.gate._evidence = observe_snapshot
            try:
                ask = self.claim()
            finally:
                self.gate._evidence = original
                release.set()
            future.result(timeout=5)
        self.assertIn('无已确认决定',ask['text'])
        # A later update is valid and demonstrates the exact guarantee boundary:
        # claim commit was consistent, eventual delivery is not locked forever.
        result = self.inspect()
        self.assertEqual(result['status'],'resolved')
        self.assertTrue(result['previous_question_claimed'])
        with self.assertRaises(PlanningError):
            self.claim()

    def _claim_child(self, *, mid_transaction):
        import subprocess
        import sys
        code = '''
import os, sys
from super_agent.command_inbox import Source
from tests.historical_planning_fixture import historical_intake
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.planning_decisions import DecisionRequirement, PlanningDecisionGate
path = sys.argv[1]
source = Source('tenant','app','chat','owner')
scope = Scope('project','project-1')
context = AccessContext('tenant','owner',frozenset([scope]))
intake = historical_intake(path,allowed_sources=[source])
knowledge = KnowledgeStore(path)
spec = DecisionRequirement('deployment.os',scope,'目标系统是什么？',('Windows','Linux','另行说明'))
gate = PlanningDecisionGate(path,intake=intake,knowledge=knowledge,requirements=[spec],askable_keys=[spec.key])
if sys.argv[2] == 'mid':
    gate.db.create_function('exit_now',0,lambda: os._exit(81))
    gate.db.execute("CREATE TEMP TRIGGER exit_at_claim BEFORE UPDATE ON planning_questions WHEN NEW.state='claimed' BEGIN SELECT exit_now(); END")
gate.claim_hub_ask('cmd',spec.key,context=context)
os._exit(82)
'''
        return subprocess.run([sys.executable,'-c',code,str(self.root/'shared.db'),
                               'mid' if mid_transaction else 'after'],
                              cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True,timeout=20)

    def test_process_exit_during_claim_rolls_back_and_allows_first_handoff(self):
        self.inspect()
        child = self._claim_child(mid_transaction=True)
        self.assertEqual(child.returncode,81,child.stderr)
        self.gate.close()
        self.gate = self.open()
        self.assertEqual(self.inspect()['question_state'],'pending')
        self.assertTrue(self.claim()['key'].startswith('sa-planning-'))
        with self.assertRaises(PlanningError):
            self.claim()

    def test_process_exit_after_claim_commit_never_resends(self):
        child = self._claim_child(mid_transaction=False)
        self.assertEqual(child.returncode,82,child.stderr)
        self.gate.close()
        self.gate = self.open()
        self.assertEqual(self.inspect()['question_state'],'claimed')
        with self.assertRaises(PlanningError):
            self.claim()

    def test_shared_transaction_ignores_other_connection_stale_wal_cursor(self):
        self.gate.db.execute('PRAGMA journal_mode=WAL').fetchone()
        for number in range(3):
            self.add(title='unrelated-' + str(number))
        self.inspect()
        cursor = self.knowledge._db.execute('SELECT * FROM knowledge_entries ORDER BY id')
        self.assertIsNotNone(cursor.fetchone())
        self.assertFalse(self.knowledge._db.in_transaction)
        writer = KnowledgeStore(self.root/'shared.db')
        try:
            writer.add(self.context,self.scope,kind='decision',title=self.spec.key,
                       content='Windows',source='message:committed-after-cursor',status='confirmed')
            with self.assertRaisesRegex(PlanningError,'no permitted unresolved'):
                self.claim()
            self.assertEqual(self.gate.db.execute('SELECT state FROM planning_questions').fetchone()[0],'suppressed')
        finally:
            cursor.close()
            writer.close()
