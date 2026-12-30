import concurrent.futures
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from super_agent.knowledge import AccessContext, AccessDenied, EntryNotFound, Scope
from super_agent.modules import ModuleCatalog


class ModuleCatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'modules.sqlite3'
        self.catalog = ModuleCatalog(self.path)
        self.addCleanup(self.catalog.close)
        self.scope = Scope('client', 'customer-a')
        self.other = Scope('client', 'customer-b')
        self.global_scope = Scope('global')
        self.context = AccessContext('tenant-a', 'developer', frozenset([self.scope, self.other, self.global_scope]))
        self.sha = 'a' * 40
        self.catalog.create_plan(self.context, self.scope, project_id='project-a', purpose='Build system', plan_id='plan')

    def add(self, module_id='parser', **changes):
        fields = dict(purpose='Parse invoices', interface='parse(bytes) -> Invoice',
                      version='1.0', dependencies={'stdlib': '3.10'}, revision=self.sha,
                      module_id=module_id)
        fields.update(changes)
        return self.catalog.add_module(self.context, self.scope, 'plan', **fields)

    def verify(self, module_id='parser'):
        return self.catalog.verify_module(self.context, self.scope, module_id,
                                           revision=self.sha, evidence=['test-report:42'])

    def test_plan_before_code_then_bind_verified_revision(self):
        candidate = self.catalog.add_module(
            self.context, self.scope, 'plan', module_id='future',
            purpose='Future parser', interface='parse(bytes)', version='1', dependencies={})
        self.assertIsNone(candidate['revision'])
        self.assertEqual(candidate['maturity'], 'candidate')
        self.assertEqual(self.catalog.search(self.context, self.scope, 'Future'), [])
        with self.assertRaises(ValueError):
            self.catalog.verify_module(self.context, self.scope, 'future', revision=None, evidence=['tests:1'])
        with self.assertRaises(ValueError):
            self.catalog.verify_module(self.context, self.scope, 'future', revision=self.sha, evidence=[])
        verified = self.catalog.verify_module(self.context, self.scope, 'future',
                                              revision=self.sha, evidence=['tests:1'])
        self.assertEqual(verified['revision'], self.sha)
        self.assertEqual(verified['maturity'], 'verified')
        rows = self.catalog._db.execute(
            'SELECT maturity,revision FROM module_versions WHERE module_id=? ORDER BY sequence',
            ('future',)).fetchall()
        self.assertEqual([tuple(row) for row in rows], [('candidate', None), ('verified', self.sha)])
        audit = self.catalog.audit(self.context, self.scope)
        self.assertIsNone(audit[1]['detail']['revision'])
        self.assertEqual(audit[2]['detail']['revision'], self.sha)
        with ModuleCatalog(self.path) as reopened:
            self.assertEqual(reopened.get_module(self.context, self.scope, 'future')['revision'], self.sha)
        retired = self.catalog.retire_module(self.context, self.scope, 'future', reason='replacement')
        self.assertEqual(retired['revision'], self.sha)

    def test_unpinned_candidate_can_retire_without_fabricated_revision(self):
        self.add(revision=None)
        retired = self.catalog.retire_module(self.context, self.scope, 'parser', reason='plan changed')
        self.assertIsNone(retired['revision'])
        self.assertEqual(retired['evidence'], [])

    def test_project_scope_must_match_originating_project(self):
        scope = Scope('project', 'project-a')
        context = AccessContext('tenant-a', 'developer', frozenset([scope]))
        with self.assertRaises(AccessDenied):
            self.catalog.create_plan(context, scope, project_id='project-b', purpose='wrong project')
        self.assertEqual(self.catalog.audit(context, scope), [])
        plan = self.catalog.create_plan(context, scope, project_id='project-a', purpose='right project')
        self.assertEqual(plan['scope_id'], plan['project_id'])

    def test_client_scope_shares_multiple_projects(self):
        second = self.catalog.create_plan(self.context, self.scope, project_id='project-b',
                                          purpose='same customer shared scope')
        self.assertEqual(second['scope_id'], 'customer-a')
        self.assertEqual(self.catalog.get_plan(self.context, self.scope, 'plan')['project_id'], 'project-a')
        self.assertEqual(self.catalog.get_plan(self.context, self.scope, second['id'])['project_id'], 'project-b')

    def test_dependency_metadata_is_unverified_declaration(self):
        dependencies = {'package': '>=1', 'other': '*', 'third': 'release-label'}
        self.add(dependencies=dependencies)
        verified = self.verify()
        # Maturity records caller evidence, not resolver execution or a lockfile guarantee.
        self.assertEqual(verified['dependencies'], dependencies)
        self.assertEqual(verified['evidence'], ['test-report:42'])

    def test_old_database_revision_migration_preserves_pinned_history(self):
        path = Path(self.tmp.name) / 'old.sqlite3'
        with sqlite3.connect(path) as db:
            db.executescript("""
                CREATE TABLE module_plans (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
                    scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
                    project_id TEXT NOT NULL, purpose TEXT NOT NULL);
                CREATE TABLE planned_modules (id TEXT PRIMARY KEY,
                    plan_id TEXT NOT NULL REFERENCES module_plans(id),
                    position INTEGER NOT NULL, revision TEXT NOT NULL,
                    metadata TEXT NOT NULL, UNIQUE(plan_id,position));
                CREATE TABLE module_versions (module_id TEXT NOT NULL REFERENCES planned_modules(id),
                    sequence INTEGER NOT NULL, maturity TEXT NOT NULL,
                    evidence TEXT NOT NULL, PRIMARY KEY(module_id,sequence));
            """)
            db.execute('INSERT INTO module_plans VALUES (?,?,?,?,?,?)',
                       ('old-plan', 'tenant-a', 'client', 'customer-a', 'project-a', 'Old plan'))
            db.execute('INSERT INTO planned_modules VALUES (?,?,?,?,?)',
                       ('old-module', 'old-plan', 1, self.sha,
                        json.dumps(dict(purpose='Parser', interface='parse()', version='1', dependencies={}))))
            db.execute('INSERT INTO module_versions VALUES (?,?,?,?)', ('old-module', 1, 'candidate', '[]'))
            db.execute('INSERT INTO module_versions VALUES (?,?,?,?)', ('old-module', 2, 'verified', '["old:test"]'))
        with ModuleCatalog(path) as migrated:
            module = migrated.get_module(self.context, self.scope, 'old-module')
            self.assertEqual(module['revision'], self.sha)
            self.assertEqual(module['evidence'], ['old:test'])
            self.assertEqual(module['maturity'], 'verified')
            rows = migrated._db.execute('SELECT sequence,revision FROM module_versions ORDER BY sequence').fetchall()
            self.assertEqual([tuple(row) for row in rows], [(1, None), (2, None)])
            retired = migrated.retire_module(self.context, self.scope, 'old-module', reason='old code replaced')
            self.assertEqual(retired['revision'], self.sha)
        with ModuleCatalog(path) as reopened:
            self.assertEqual(reopened.get_module(self.context, self.scope, 'old-module')['revision'], self.sha)

    def test_order_persistence_and_metadata(self):
        self.add('first')
        self.add('second')
        with ModuleCatalog(self.path) as reopened:
            plan = reopened.get_plan(self.context, self.scope, 'plan')
            self.assertEqual([m['id'] for m in plan['modules']], ['first', 'second'])
            self.assertEqual([m['position'] for m in plan['modules']], [1, 2])
            self.assertEqual(plan['modules'][0]['dependencies'], {'stdlib': '3.10'})
            self.assertEqual(plan['modules'][0]['project_id'], 'project-a')
            self.assertEqual(plan['modules'][0]['scope_id'], 'customer-a')

    def test_search_only_verified_and_retirement(self):
        self.add()
        self.assertEqual(self.catalog.search(self.context, self.scope, 'PARSE'), [])
        result = self.verify()
        self.assertEqual(result['maturity'], 'verified')
        self.assertEqual(len(self.catalog.search(self.context, self.scope, 'PARSE')), 1)
        retired = self.catalog.retire_module(self.context, self.scope, 'parser', reason='superseded')
        self.assertEqual(retired['evidence'], ['test-report:42'])
        self.assertEqual(self.catalog.search(self.context, self.scope, 'parse'), [])
        with self.assertRaises(ValueError):
            self.verify()

    def test_verification_requires_exact_revision_and_evidence(self):
        self.add()
        for evidence in ([], '', None, [''], ['x', 'x'], [7]):
            with self.subTest(evidence=evidence), self.assertRaises(ValueError):
                self.catalog.verify_module(self.context, self.scope, 'parser', revision=self.sha, evidence=evidence)
        for sha in ('main', 'abc123', 'A' * 40, 'b' * 40, self.sha + '\n'):
            with self.subTest(sha=sha), self.assertRaises(ValueError):
                self.catalog.verify_module(self.context, self.scope, 'parser', revision=sha, evidence=['tests:1'])
        self.assertEqual(self.catalog.get_module(self.context, self.scope, 'parser')['sequence'], 1)
        self.assertEqual(len(self.catalog.audit(self.context, self.scope)), 2)

    def test_sha256_and_invalid_candidate_revision(self):
        self.assertEqual(self.add(revision='b' * 64)['revision'], 'b' * 64)
        with self.assertRaises(ValueError):
            self.add('invalid', revision='HEAD')

    def test_exact_scope_and_tenant(self):
        self.add()
        self.verify()
        for scope in (self.other, self.global_scope):
            self.assertEqual(self.catalog.search(self.context, scope, 'parse'), [])
            self.assertEqual(self.catalog.audit(self.context, scope), [])
            with self.assertRaises(EntryNotFound):
                self.catalog.get_module(self.context, scope, 'parser')
            with self.assertRaises(EntryNotFound):
                self.catalog.get_plan(self.context, scope, 'plan')
        other_tenant = AccessContext('tenant-b', 'developer', frozenset([self.scope]))
        self.assertEqual(self.catalog.search(other_tenant, self.scope, 'parse'), [])
        denied = AccessContext('tenant-a', 'developer')
        with self.assertRaises(AccessDenied):
            self.catalog.search(denied, self.scope, 'parse')

    def test_cannot_add_to_plan_from_wrong_scope(self):
        with self.assertRaises(EntryNotFound):
            self.catalog.add_module(self.context, self.other, 'plan', purpose='x', interface='y',
                                    version='1', dependencies={}, revision=self.sha)
        self.assertEqual(self.catalog.get_plan(self.context, self.scope, 'plan')['modules'], [])

    def test_all_persisted_tables_immutable(self):
        self.add()
        self.verify()
        for table in ('module_plans', 'planned_modules', 'module_versions', 'module_audit'):
            for statement in (f'DELETE FROM {table}', f'UPDATE {table} SET rowid=rowid'):
                with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                    with self.catalog._db:
                        self.catalog._db.execute(statement)
        self.assertEqual(self.catalog.get_module(self.context, self.scope, 'parser')['sequence'], 2)

    def promotion(self, **changes):
        fields = dict(global_plan_id='global-plan', purpose='Generic parsing', interface='parse(bytes)',
                      version='1', dependencies={}, evidence=['public-test:1'],
                      promotion_authorized=True, data_authorized=True, new_module_id='shared-parser')
        fields.update(changes)
        return self.catalog.promote_global(self.context, self.scope, 'parser', **fields)

    def global_plan(self):
        self.catalog.create_plan(self.context, self.global_scope, project_id='shared', purpose='Reusable modules', plan_id='global-plan')

    def test_promotion_requires_literal_flags_and_verified_source(self):
        self.add()
        self.global_plan()
        with self.assertRaises(ValueError):
            self.promotion()
        self.verify()
        for changes in ({'promotion_authorized': False}, {'data_authorized': False},
                        {'promotion_authorized': 1}, {'data_authorized': 'yes'}):
            with self.subTest(changes=changes), self.assertRaises(AccessDenied):
                self.promotion(**changes)
        self.assertEqual(self.catalog.get_plan(self.context, self.global_scope, 'global-plan')['modules'], [])

    def test_promotion_only_copies_explicitly_approved_payload(self):
        self.add(interface='PRIVATE_CUSTOMER_INTERFACE')
        self.verify()
        self.global_plan()
        shared = self.promotion()
        self.assertEqual(shared['maturity'], 'verified')
        self.assertEqual(shared['revision'], self.sha)
        self.assertEqual(shared['evidence'], ['public-test:1'])
        serialized = json.dumps([shared, self.catalog.audit(self.context, self.global_scope)])
        for secret in ('PRIVATE_CUSTOMER_INTERFACE', 'customer-a', 'project-a', 'test-report:42'):
            self.assertNotIn(secret, serialized)
        self.assertEqual(self.catalog.search(self.context, self.other, 'Generic'), [])
        self.assertEqual(len(self.catalog.search(self.context, self.global_scope, 'Generic')), 1)

    def test_global_cannot_bypass_promotion(self):
        self.global_plan()
        with self.assertRaises(AccessDenied):
            self.catalog.add_module(self.context, self.global_scope, 'global-plan', purpose='x',
                                    interface='y', version='1', dependencies={}, revision=self.sha)

    def test_failed_promotion_atomic(self):
        self.add()
        self.verify()
        before = self.catalog.audit(self.context, self.scope)
        with self.assertRaises(EntryNotFound):
            self.promotion()
        self.assertEqual(self.catalog.audit(self.context, self.scope), before)
        self.assertEqual(self.catalog.audit(self.context, self.global_scope), [])

    def test_duplicate_id_rolls_back(self):
        self.add()
        before = self.catalog.audit(self.context, self.scope)
        with self.assertRaises(sqlite3.IntegrityError):
            self.add()
        self.assertEqual(self.catalog.audit(self.context, self.scope), before)
        self.assertEqual(len(self.catalog.get_plan(self.context, self.scope, 'plan')['modules']), 1)

    def test_concurrent_ordered_insert(self):
        def insert(index):
            with ModuleCatalog(self.path) as store:
                return store.add_module(self.context, self.scope, 'plan', module_id=f'm-{index}',
                                        purpose='Parse', interface='parse()', version='1',
                                        dependencies={}, revision=self.sha)['position']
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            positions = list(pool.map(insert, range(12)))
        self.assertEqual(sorted(positions), list(range(1, 13)))
        self.assertEqual(len(self.catalog.audit(self.context, self.scope)), 13)

    def test_concurrent_verification_single_transition(self):
        self.add()
        def verify(_):
            with ModuleCatalog(self.path) as store:
                try:
                    store.verify_module(self.context, self.scope, 'parser', revision=self.sha, evidence=['tests:1'])
                    return True
                except ValueError:
                    return False
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(verify, range(2))), [False, True])
        self.assertEqual(len(self.catalog.audit(self.context, self.scope)), 3)

    def test_credentials_and_literal_search(self):
        with self.assertRaises(ValueError):
            self.add(interface='api_key=secret')
        self.add()
        self.verify()
        self.assertEqual(self.catalog.search(self.context, self.scope, '%'), [])
        for limit in (True, 0, 101, '1'):
            with self.assertRaises(ValueError):
                self.catalog.search(self.context, self.scope, 'parse', limit=limit)
        with self.assertRaises(ValueError):
            self.add('bad', dependencies=['unpinned'])


if __name__ == '__main__':
    unittest.main()
