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
        self.intake = PlanningIntake(self.root/'intake.db', allowed_sources=[self.source])
        self.intake.accept_intent(Intent('cmd', self.source, 'msg', '开发订单助手'))
        self.intake.claim_for_planning('cmd', claim_id='worker')
        self.knowledge = KnowledgeStore(self.root/'knowledge.db')
        self.spec = DecisionRequirement('deployment.os', self.scope, '目标系统是什么？', ('Windows', 'Linux', '另行说明'))
        self.gate = self.open()

    def open(self, *, askable=('deployment.os',)):
        return PlanningDecisionGate(self.root/'questions.db', intake=self.intake, knowledge=self.knowledge,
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
            intake = PlanningIntake(self.root/'intake.db', allowed_sources=[self.source])
            knowledge = KnowledgeStore(self.root/'knowledge.db')
            gate = PlanningDecisionGate(self.root/'questions.db', intake=intake, knowledge=knowledge,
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
        self.intake.claim_for_planning('boundary',claim_id='boundary-worker')
        ask = self.gate.claim_hub_ask('boundary',self.spec.key,context=self.context)
        self.assertEqual(len(ask['text']),4000)
        self.knowledge.supersede(self.context,self.scope,updated['id'],content='x'*(padding+2),source='message:decision-1')
        self.intake.accept_intent(Intent('oversized',self.source,'msg-oversized','超界'))
        self.intake.claim_for_planning('oversized',claim_id='oversized-worker')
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
