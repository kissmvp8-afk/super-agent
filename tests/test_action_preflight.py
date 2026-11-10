import hashlib
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest

from super_agent.action_preflight import ActionPreflight, ActionRequest, GitHubSearchEvidence, PreflightError
from super_agent.knowledge import AccessContext, AccessDenied, EntryNotFound, KnowledgeStore, Scope


class FixtureGitHub:
    """No network. All default results are explicitly simulated."""
    def __init__(self, clock, *, simulated=True):
        self.clock, self.simulated = clock, simulated
        self.calls = []
        self.error = None
    def search(self, query):
        self.calls.append(query)
        if self.error:
            raise self.error
        return GitHubSearchEvidence(query, 0, ('https://github.com/search?q=sqlite',),
                                    'Fixture only; no network search occurred', self.clock(), self.simulated)


class PreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'work.db'
        self.now = 1000.0
        self.clock = lambda: self.now
        self.github = FixtureGitHub(self.clock)
        self.gate = self.open()
        self.addCleanup(lambda: self.gate.close())
        self.scope = Scope('project', 'p1')
        self.other = Scope('project', 'p2')
        self.global_scope = Scope('global')
        self.context = AccessContext('tenant', 'owner', {self.scope, self.other, self.global_scope})
        self.request = ActionRequest('act-1', 'task-1', 'planning', hashlib.sha256(b'build sqlite').hexdigest())
    def open(self, **kwargs):
        return ActionPreflight(self.path, github_search=self.github, clock=self.clock, **kwargs)
    def rule(self, **kwargs):
        defaults = dict(kind='rule', title='reuse', content='Inspect existing modules before building',
                        source='owner:instruction', status='confirmed')
        defaults.update(kwargs)
        return self.gate.knowledge.add(self.context, self.scope, **defaults)
    def check(self, **kwargs):
        return self.gate.check(self.context, self.scope, self.request, query='sqlite', **kwargs)
    def claim(self, run, **kwargs):
        return self.gate.claim(self.context, self.scope, run['id'], self.request, mode=kwargs.get('mode', 'simulation'))
    def seed_catalogs(self):
        plan = self.gate.modules.create_plan(self.context, self.scope, project_id='p1', purpose='sqlite store')
        module = self.gate.modules.add_module(self.context, self.scope, plan['id'], purpose='sqlite store',
                       interface='read()', version='1', dependencies={}, revision='a'*40)
        self.gate.modules.verify_module(self.context, self.scope, module['id'], revision='a'*40, evidence=['test:passed'])
        resource = self.rule(kind='resource', title='SQLite reference', content='Metadata only', source='docs:sqlite')
        return module, resource
    def test_order_complete_evidence_and_exact_rule_snapshot(self):
        rule = self.rule()
        self.seed_catalogs()
        events = []
        original = self.gate._local
        def spy(ctx, scopes, query, source):
            events.append(source)
            return original(ctx, scopes, query, source)
        self.gate._local = spy
        search = self.github.search
        self.github.search = lambda query: (events.append('github') or search(query))
        run = self.check()
        self.assertEqual(events, ['modules', 'resources', 'github'])
        self.assertEqual([c['status'] for c in run['checks']], ['matched', 'matched', 'no_match'])
        self.assertEqual(run['rules_json'], [rule])
        self.assertTrue(run['checks_complete'])
        self.assertFalse(run['execution_verified'])
        self.assertEqual(self.claim(run)['status'], 'claimed_not_executed')
    def test_empty_catalogs_record_search_not_fabricated_matches(self):
        run = self.check()
        self.assertEqual([c['status'] for c in run['checks']], ['no_match']*3)
        self.assertTrue(run['checks'][2]['evidence_json']['simulated'])
        self.assertEqual(self.github.calls, ['sqlite'])
        self.claim(run)
    def test_suitable_local_module_avoids_external_discovery_and_survives_restart(self):
        module, _ = self.seed_catalogs()
        selection = dict(source='modules', id=module['id'], reason='Existing sqlite interface meets this task')
        run = self.check(local_reuse=selection)
        self.assertEqual(self.github.calls, [])
        self.assertEqual(run['checks'][2]['status'], 'not_needed')
        self.assertTrue(run['checks_complete'])
        self.gate.close()
        self.gate = self.open()
        self.claim(run)

    def test_local_choice_must_be_visible_and_current(self):
        module, _ = self.seed_catalogs()
        run = self.check(local_reuse=dict(source='modules', id='not-visible', reason='not a valid choice'))
        self.assertFalse(run['checks_complete'])
        self.assertEqual(self.github.calls, [])
        with self.assertRaises(PreflightError):
            self.claim(run)
        run = self.check(local_reuse=dict(source='modules', id=module['id'], reason='Suitable for sqlite'))
        self.gate.modules.retire_module(self.context, self.scope, module['id'], reason='retired after check')
        with self.assertRaisesRegex(PreflightError, 'catalog changed'):
            self.claim(run)

    def test_binding_records_exact_local_selection(self):
        from super_agent.preflight_bindings import ReuseCheckBinding
        _, resource = self.seed_catalogs()
        selection = ('resources', resource['id'], 'Use the approved sqlite reference')
        binding = ReuseCheckBinding(self.gate, self.context, self.scope, 'sqlite', local_reuse=selection)
        run = binding.check(self.request)
        self.assertEqual(run['checks'][2]['evidence_json']['local_reuse'], binding.identity()['local_reuse'])
        self.assertEqual(self.github.calls, [])
        self.claim(run)
    def test_query_only_no_private_rule_or_resource_sent_to_github(self):
        self.rule(content='Private project plan, never send to third parties')
        self.rule(kind='resource', title='sqlite', content='Internal note not sent')
        self.check()
        self.assertEqual(self.github.calls, ['sqlite'])
    def test_failure_stops_order_and_is_not_no_match(self):
        def fail(*args):
            raise RuntimeError('password=do-not-persist')
        self.gate._local = fail
        run = self.check()
        self.assertEqual(self.github.calls, [])
        self.assertEqual([c['source'] for c in run['checks']], ['modules'])
        self.assertEqual(run['checks'][0]['status'], 'error')
        self.assertNotIn('do-not-persist', str(run))
        with self.assertRaises(PreflightError):
            self.claim(run)
    def test_github_failure_is_evidenced_and_blocks_claim(self):
        self.github.error = RuntimeError('secret transport details')
        run = self.check()
        self.assertEqual([c['status'] for c in run['checks']], ['no_match','no_match','error'])
        with self.assertRaises(PreflightError):
            self.claim(run)
    def test_restart_preserves_checks_and_no_replay_claims(self):
        run = self.check()
        self.gate.close()
        self.gate = self.open()
        self.assertEqual(self.gate.get(self.context, self.scope, run['id']), run)
        self.claim(run)
        self.gate.close()
        self.gate = self.open()
        with self.assertRaisesRegex(PreflightError, 'already claimed'):
            self.claim(run)
        with self.assertRaisesRegex(PreflightError, 'already claimed'):
            self.claim(self.check())
        self.assertEqual(len(self.github.calls), 2)
    def test_project_and_tenant_isolation_and_scope_grants(self):
        run = self.check()
        for ctx, scope in [(self.context,self.other),
                           (AccessContext('other','owner',{self.scope}),self.scope)]:
            with self.assertRaises(EntryNotFound):
                self.gate.get(ctx, scope, run['id'])
        with self.assertRaises(AccessDenied):
            self.gate.get(AccessContext('tenant','owner'), self.scope, run['id'])
        for scopes in ((self.scope,self.other), (self.scope,Scope('client','c')),
                       (self.scope,self.scope), (self.global_scope,)):
            with self.assertRaises(AccessDenied):
                self.check(lookup_scopes=scopes)
        with self.assertRaises(AccessDenied):
            self.gate.check(self.context,self.global_scope,self.request,query='sqlite')
    def test_global_lookup_is_explicit_and_rules_do_not_inherit(self):
        glob = self.gate.knowledge.add(self.context,self.global_scope,kind='rule',title='Global',
                                     content='Explicit',source='owner:2',status='confirmed')
        self.assertEqual(self.check()['rules_json'], [])
        run = self.check(lookup_scopes=(self.scope,self.global_scope))
        self.assertEqual(run['rules_json'], [glob])
        self.claim(run)
    def test_changed_rule_invalidates_old_evidence_but_draft_does_not(self):
        rule = self.rule()
        run = self.check()
        self.rule(title='proposal',status='draft')
        self.gate.knowledge.supersede(self.context,self.scope,rule['id'],content='Use existing storage first',source='owner:2')
        with self.assertRaisesRegex(PreflightError, 'rules changed'):
            self.claim(run)
        self.claim(self.check())
    def test_draft_or_rejected_rules_not_treated_as_confirmed(self):
        self.rule(status='draft')
        self.rule(status='rejected')
        run = self.check()
        self.assertEqual(run['rules_json'], [])
        self.claim(run)
    def test_retired_module_or_superseded_resource_requires_fresh_check(self):
        module, resource = self.seed_catalogs()
        first = self.check()
        self.gate.modules.retire_module(self.context,self.scope,module['id'],reason='outdated')
        with self.assertRaisesRegex(PreflightError,'catalog changed'):
            self.claim(first)
        second = self.check()
        self.gate.knowledge.supersede(self.context,self.scope,resource['id'],content='updated resource',source='owner:2')
        with self.assertRaisesRegex(PreflightError,'catalog changed'):
            self.claim(second)
    def test_expiry_clock_reversal_and_stale_github_evidence(self):
        run = self.check()
        self.now = 999
        with self.assertRaises(PreflightError):
            self.claim(run)
        self.now = 1900
        with self.assertRaises(PreflightError):
            self.claim(run)
        self.github.search = lambda query: GitHubSearchEvidence(query,0,('fixture:old',),'stale', 1,True)
        self.assertEqual(self.check()['checks'][-1]['status'],'error')
    def test_simulation_cannot_claim_observed_and_mode_mismatch_is_not_success(self):
        run = self.check()
        with self.assertRaises(PreflightError):
            self.claim(run,mode='observed')
        self.github.simulated = False
        self.assertEqual(self.check()['checks'][-1]['status'],'error')
    def test_observed_mode_still_does_not_claim_execution(self):
        self.gate.close()
        self.github.simulated = False
        self.gate = self.open(mode='observed')
        run = self.check()
        self.assertFalse(run['checks'][-1]['evidence_json']['simulated'])
        self.assertFalse(self.claim(run,mode='observed')['execution_verified'])
    def test_request_and_actor_binding(self):
        run = self.check()
        for request in (ActionRequest('changed','task-1','planning','b'*64),
                        ActionRequest('act-1','task-2','planning',self.request.input_sha256),
                        ActionRequest('act-1','task-1','development',self.request.input_sha256,'a'*40)):
            with self.assertRaises(PreflightError):
                self.gate.claim(self.context,self.scope,run['id'],request,mode='simulation')
        with self.assertRaises(PreflightError):
            self.gate.claim(AccessContext('tenant','different',{self.scope}),self.scope,run['id'],self.request,mode='simulation')
    def test_development_requires_revision_and_remains_separate_phase(self):
        with self.assertRaises(PreflightError):
            ActionRequest('a','t','development','a'*64)
        self.request = ActionRequest('act-1','task-1','development','b'*64,'c'*40)
        self.assertEqual(self.claim(self.check())['phase'],'development')
    def test_evidence_validation_credentials_and_query_mismatch(self):
        for refs in ((), ('http://github.com/x',), ('https://example.com/x',), ('https://token@github.com/x',)):
            with self.assertRaises(ValueError):
                GitHubSearchEvidence('sqlite',0,refs,'empty',self.now,False)
        with self.assertRaises(ValueError):
            GitHubSearchEvidence('sqlite',0,('fixture:1',),'password=bad',self.now,True)
        self.github.search = lambda query: GitHubSearchEvidence('different',0,('fixture:1',),'empty',self.now,True)
        self.assertEqual(self.check()['checks'][-1]['status'],'error')
    def test_preflight_tables_are_immutable(self):
        run = self.check()
        self.claim(run)
        for table in ('action_preflights','action_preflight_checks','action_preflight_claims'):
            for sql in (f'DELETE FROM {table}', f'UPDATE {table} SET rowid=rowid'):
                with self.assertRaises(sqlite3.IntegrityError):
                    self.gate.db.execute(sql)
                self.gate.db.rollback()
    def test_concurrent_claim_has_exactly_one_winner(self):
        run = self.check()
        barrier = threading.Barrier(2)
        results = []
        def worker():
            gate = self.open()
            try:
                barrier.wait()
                gate.claim(self.context,self.scope,run['id'],self.request,mode='simulation')
                results.append('claimed')
            except PreflightError:
                results.append('blocked')
            finally:
                gate.close()
        workers = [threading.Thread(target=worker) for _ in range(2)]
        for worker_thread in workers: worker_thread.start()
        for worker_thread in workers: worker_thread.join(timeout=10)
        self.assertCountEqual(results,['claimed','blocked'])


class RuleStorageTests(unittest.TestCase):
    def test_rule_versions_and_resource_metadata_persist_without_overwrite(self):
        scope = Scope('project','p')
        context = AccessContext('tenant','owner',{scope})
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'knowledge.db'
            with KnowledgeStore(path) as store:
                first = store.add(context,scope,kind='rule',title='复用',content='先查成熟模块',source='user:1',status='confirmed')
                second = store.supersede(context,scope,first['id'],content='依次查成熟模块、资源和 GitHub',source='user:2')
                resource = store.add(context,scope,kind='resource',title='文档',content='引用',source='docs:1',status='confirmed')
            with KnowledgeStore(path) as store:
                self.assertEqual(store.search(context,scope,'GitHub',kind='rule'),[second])
                self.assertEqual([e['version'] for e in store.history(context,scope,second['id'])],[1,2])
                self.assertEqual(store.get(context,scope,first['id'])['content'],'先查成熟模块')
                self.assertEqual(store.list_entries(context,scope,kind='resource'),[resource])
                for table in ('knowledge_entries','knowledge_audit'):
                    for sql in (f'DELETE FROM {table}',f'UPDATE {table} SET rowid=rowid'):
                        with self.assertRaises(sqlite3.IntegrityError): store._db.execute(sql)
                        store._db.rollback()


if __name__ == '__main__':
    unittest.main()
