"""Only local databases and simulated providers; no remote service or executor."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
import sqlite3
import hashlib
import tempfile
import unittest

from super_agent.bootstrap import BootstrapError, ProjectBootstrap
from super_agent.knowledge import AccessContext, AccessDenied, EntryNotFound, Scope
from super_agent.modules import ModuleCatalog
from super_agent.repositories import CreationReceipt, RemoteRepository, RepositoryRegistry
from super_agent.workflow import Workflow, WorkflowError
from super_agent.workspaces import WorkspaceManager


class SimulatedProvider:
    def __init__(self):
        self.remote = None
        self.receipt = None
        self.calls = 0
        self.unknown = False
        self.resolve = True

    def lookup(self, owner, name):
        return self.remote

    def create_private(self, owner, name, operation_id):
        self.calls += 1
        self.remote = RemoteRepository(str(40 + self.calls), owner, name, f'https://github.com/{owner}/{name}', True)
        self.receipt = CreationReceipt(operation_id, self.remote)
        if self.unknown:
            raise TimeoutError('must never persist arbitrary provider diagnostics')
        return self.receipt

    def resolve_creation(self, operation_id):
        return self.receipt if self.resolve else None


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.provider = SimulatedProvider()
        self.registry = RepositoryRegistry(self.path / 'repos.db', owner='example',
                                           provider=self.provider, enabled=True)
        self.catalog = ModuleCatalog(self.path / 'modules.db')
        self.addCleanup(self.catalog.close)
        self.workflow = Workflow(self.path / 'workflow.db')
        self.addCleanup(self.workflow.close)
        self.scope = Scope('project', 'project-a')
        self.context = AccessContext('tenant-a', 'actor', frozenset({self.scope}))
        self.plan = {'purpose': 'Build sample application', 'modules': [
            {'purpose': 'Parse sample input', 'interface': 'parse(text) -> items',
             'version': '1.0.0', 'dependencies': {}},
            {'purpose': 'Render sample items', 'interface': 'render(items) -> text',
             'version': '1.0.0', 'dependencies': {}}]}
        self.bootstrap = self.reopen()

    def reopen(self, **kwargs):
        return ProjectBootstrap(self.path / 'bootstrap.db', repositories=self.registry,
            modules=self.catalog, workflow=self.workflow, **kwargs)

    def start(self, **kwargs):
        args = dict(request_id='req-a', task_id='task-a', repository_name='app-a',
            project_id='project-a', raw_request='  Build a sample app.\nKeep requirements intact.  ',
            plan=self.plan, authorized=True)
        args.update(kwargs)
        return self.bootstrap.start(self.context, self.scope, **args)

    def test_ready_is_only_plan_and_workflow_registration_and_replay_is_exact(self):
        result = self.start()
        self.assertEqual((result['phase'], result['status']), ('ready', 'ready'))
        self.assertEqual(self.workflow.task('task-a')['objective'], result['raw_request'])
        self.assertEqual(self.workflow.task('task-a')['state'], 'building')
        self.bootstrap = self.reopen()
        self.assertEqual(self.start(), result)
        self.assertEqual(self.provider.calls, 1)
        plan = self.catalog.get_plan(self.context, self.scope, result['plan_id'])
        self.assertEqual(len(plan['modules']), 2)
        self.assertTrue(all(m['revision'] is None and m['maturity'] == 'candidate' for m in plan['modules']))
        self.assertEqual(self.catalog.search(self.context, self.scope, 'sample'), [])
        module = plan['modules'][0]
        self.catalog.verify_module(self.context, self.scope, module['id'], revision='a' * 40,
                                   evidence=['simulation-test-report'])
        self.assertEqual(len(self.catalog.search(self.context, self.scope, 'sample')), 1)
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'ready')

    def test_crash_after_each_downstream_commit_recovers_without_duplicates(self):
        for phase in ('repository', 'plan', 'module', 'workflow'):
            with self.subTest(phase=phase):
                request = 'req-' + phase
                task = 'task-' + phase
                # Each isolated fixture has a fresh simulated remote.
                self.provider.remote = None
                def crash(current):
                    if current == phase:
                        raise KeyboardInterrupt('simulated process death')
                self.bootstrap = self.reopen(checkpoint=crash)
                with self.assertRaises(KeyboardInterrupt):
                    self.start(request_id=request, task_id=task, repository_name='app-' + phase)
                self.bootstrap = self.reopen()
                result = self.bootstrap.resume(self.context, self.scope, request)
                self.assertEqual(result['status'], 'ready')
                self.assertEqual(len(self.catalog.get_plan(self.context, self.scope,
                                                          result['plan_id'])['modules']), 2)

    def test_injected_failure_is_blocked_and_error_text_not_saved(self):
        def fail(phase):
            if phase == 'module':
                raise RuntimeError('private diagnostic text')
        self.bootstrap = self.reopen(checkpoint=fail)
        result = self.start()
        self.assertEqual((result['phase'], result['blocked_reason']), ('modules', 'modules_failed'))
        self.assertNotIn(b'private diagnostic text', (self.path / 'bootstrap.db').read_bytes())
        self.bootstrap = self.reopen()
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'ready')
        self.assertEqual(len(self.catalog.get_plan(self.context, self.scope, result['plan_id'])['modules']), 2)

    def test_unknown_repository_never_creates_plan_or_workflow_until_receipt(self):
        self.provider.unknown, self.provider.resolve = True, False
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'repository_unknown')
        self.assertEqual(self.start()['status'], 'blocked')
        self.assertEqual(self.provider.calls, 1)
        with self.assertRaises(EntryNotFound):
            self.catalog.get_plan(self.context, self.scope, result['plan_id'])
        with self.assertRaises(WorkflowError):
            self.workflow.task('task-a')
        self.provider.resolve = True
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'ready')

    def test_existing_repository_is_not_adopted(self):
        self.provider.remote = RemoteRepository('42', 'example', 'app-a',
                                                'https://github.com/example/app-a', True)
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'repository_blocked')
        self.assertEqual(self.provider.calls, 0)

    def test_ready_replay_detects_repository_replacement_or_public_visibility(self):
        self.start()
        original = self.provider.remote
        for changes in ({'repository_id': '43'}, {'private': False}, {'owner': 'other'}):
            self.provider.remote = replace(original, **changes)
            self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'blocked')
        self.provider.remote = original
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'ready')

    def test_identity_raw_request_plan_and_task_are_immutable(self):
        self.start()
        for changes in ({'task_id': 'other'}, {'repository_name': 'other'},
                        {'raw_request': 'different'}, {'project_id': 'different'},
                        {'plan': dict(self.plan, purpose='different')}):
            with self.subTest(changes=changes), self.assertRaises(BootstrapError):
                self.start(**changes)
        with self.assertRaises(BootstrapError):
            self.start(request_id='different', repository_name='different')
        with sqlite3.connect(self.path / 'bootstrap.db') as db:
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE bootstraps SET task_id='other'")
        self.assertEqual(self.provider.calls, 1)

    def test_absent_plan_blocks_and_can_be_supplied_once(self):
        result = self.start(plan=None)
        self.assertEqual(result['blocked_reason'], 'plan_required')
        with self.assertRaises(WorkflowError):
            self.workflow.task('task-a')
        with self.assertRaises(BootstrapError):
            self.bootstrap.supply_plan(self.context, self.scope, 'req-a', {'purpose': 'x', 'modules': []})
        self.assertEqual(self.bootstrap.supply_plan(self.context, self.scope, 'req-a', self.plan)['status'], 'ready')
        self.assertEqual(self.start(plan=None)['status'], 'ready')
        self.assertEqual(self.start()['status'], 'ready')
        with self.assertRaises(BootstrapError):
            self.bootstrap.supply_plan(self.context, self.scope, 'req-a', dict(self.plan, purpose='changed'))

    def test_invalid_plan_and_authorization_make_no_remote_calls(self):
        for plan in ({}, {'purpose': 'x', 'modules': []}, {'purpose': 'x', 'modules': [{}]}):
            with self.assertRaises(BootstrapError):
                self.start(plan=plan)
        for authorized in (False, 1, 'true'):
            with self.assertRaises(BootstrapError):
                self.start(authorized=authorized)
        self.assertEqual(self.provider.calls, 0)

    def test_scopes_and_tenants_do_not_leak_bootstrap_or_catalog(self):
        result = self.start()
        for scope, tenant in ((Scope('project', 'other'), 'tenant-a'),
                              (self.scope, 'tenant-b'), (Scope('client', 'client-a'), 'tenant-a')):
            context = AccessContext(tenant, 'actor', frozenset({scope}))
            with self.assertRaises(EntryNotFound):
                self.bootstrap.get(context, scope, 'req-a')
            with self.assertRaises(EntryNotFound):
                self.catalog.get_plan(context, scope, result['plan_id'])
        with self.assertRaises(AccessDenied):
            self.bootstrap.resume(AccessContext('tenant-a', 'actor'), self.scope, 'req-a')

    def test_client_scope_is_explicit_and_not_global(self):
        self.scope = Scope('client', 'sample-client')
        self.context = AccessContext('tenant-a', 'actor', frozenset({self.scope}))
        result = self.start()
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['scope_kind'], 'client')
        self.assertEqual(self.catalog.search(self.context, self.scope, 'sample'), [])

    def test_existing_conflicting_module_never_reports_ready(self):
        def stop(phase):
            if phase == 'plan':
                raise RuntimeError('injected stop')
        self.bootstrap = self.reopen(checkpoint=stop)
        result = self.start()
        self.catalog.add_module(self.context, self.scope, result['plan_id'],
            module_id=result['plan_id'] + '-module-1', purpose='Unrelated purpose',
            interface='other()', version='1', dependencies={})
        self.bootstrap = self.reopen()
        result = self.bootstrap.resume(self.context, self.scope, 'req-a')
        self.assertEqual(result['blocked_reason'], 'modules_failed')
        with self.assertRaises(WorkflowError):
            self.workflow.task('task-a')

    def test_unresolved_wrong_receipt_never_creates_plan(self):
        self.provider.unknown, self.provider.resolve = True, False
        result = self.start()
        self.provider.receipt = replace(self.provider.receipt, operation_id='unrelated')
        self.provider.resolve = True
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'blocked')
        with self.assertRaises(EntryNotFound):
            self.catalog.get_plan(self.context, self.scope, result['plan_id'])
        self.assertEqual(self.provider.calls, 1)

    def test_durable_stores_required(self):
        with ModuleCatalog() as transient:
            with self.assertRaises(BootstrapError):
                ProjectBootstrap(self.path / 'other.db', repositories=self.registry,
                                 modules=transient, workflow=self.workflow)

    def test_schema_failure_rolls_back_tables_triggers_and_version(self):
        path = self.path / 'interrupted.db'
        def crash(phase):
            if phase == 'schema':
                raise KeyboardInterrupt('simulated failure after DDL and version write')
        with self.assertRaises(KeyboardInterrupt):
            ProjectBootstrap(path, repositories=self.registry, modules=self.catalog,
                             workflow=self.workflow, checkpoint=crash)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE type IN ('table','trigger')").fetchall(), [])
        recovered = ProjectBootstrap(path, repositories=self.registry, modules=self.catalog,
                                     workflow=self.workflow)
        with sqlite3.connect(recovered.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2)
            self.assertEqual(len(db.execute('PRAGMA table_info(bootstraps)').fetchall()), 16)

    def test_concurrent_initializers_observe_complete_schema(self):
        target = self.path / 'concurrent.db'
        def initialize(_):
            # Each thread owns its own downstream handles. Only the bootstrap
            # file is fresh, so this checks bootstrap initialization directly.
            with ModuleCatalog(self.path / 'modules.db') as catalog:
                workflow = Workflow(self.path / 'workflow.db')
                try:
                    ProjectBootstrap(target, repositories=self.registry,
                                     modules=catalog, workflow=workflow)
                finally:
                    workflow.close()
            with sqlite3.connect(target) as db:
                return (db.execute('PRAGMA user_version').fetchone()[0],
                        len(db.execute('PRAGMA table_info(bootstraps)').fetchall()))
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(initialize, range(8)))
        self.assertEqual(results, [(2, 16)] * 8)
        self.assertEqual(self.provider.calls, 0)

    def test_legacy_schema_fails_before_any_migration_or_remote_operation(self):
        path = self.path / 'legacy.db'
        with sqlite3.connect(path) as db:
            db.execute("""CREATE TABLE bootstraps (
                request_id TEXT PRIMARY KEY, tenant_id TEXT, scope_kind TEXT,
                scope_id TEXT, task_id TEXT, owner TEXT, repository_name TEXT,
                project_id TEXT, raw_request TEXT, plan_id TEXT, plan TEXT,
                phase TEXT, status TEXT, blocked_reason TEXT)""")
            db.execute("INSERT INTO bootstraps (request_id, raw_request) VALUES ('old', 'Preserve original')")
        original = path.read_bytes()
        with self.assertRaisesRegex(BootstrapError, 'unsupported bootstrap schema'):
            ProjectBootstrap(path, repositories=self.registry, modules=self.catalog,
                             workflow=self.workflow)
        self.assertEqual(path.read_bytes(), original)
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT raw_request FROM bootstraps').fetchone()[0], 'Preserve original')
            self.assertEqual(len(db.execute('PRAGMA table_info(bootstraps)').fetchall()), 14)
        self.assertEqual(self.provider.calls, 0)

    def test_unknown_schema_version_is_rejected_without_rewriting(self):
        with sqlite3.connect(self.path / 'bootstrap.db') as db:
            db.execute('PRAGMA user_version=99')
        with self.assertRaisesRegex(BootstrapError, 'unsupported bootstrap schema'):
            self.reopen()
        with sqlite3.connect(self.path / 'bootstrap.db') as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 99)

    def workspace_manager(self, name='workspaces'):
        base = self.path / name
        base.mkdir(exist_ok=True)
        return WorkspaceManager(base)

    def test_workspace_is_opt_in_and_never_means_build_complete(self):
        result = self.start()
        self.assertIsNone(result['workspace'])
        self.assertIsNone(result['workspace_base'])
        manager = self.workspace_manager()
        self.bootstrap = self.reopen(workspace_manager=manager)
        result = self.bootstrap.resume(self.context, self.scope, 'req-a')
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['workspace']['kind'], 'local_git')
        path = Path(result['workspace']['path'])
        self.assertTrue((path / '.git').is_dir())
        self.assertEqual(self.workflow.task('task-a')['state'], 'building')
        (path / 'development.txt').write_text('preserve developer changes')
        self.bootstrap = self.reopen(workspace_manager=manager)
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a'), result)
        self.assertEqual((path / 'development.txt').read_text(), 'preserve developer changes')
        self.assertEqual(self.provider.calls, 1)

    def test_workspace_crash_replays_same_directory_and_durable_target(self):
        manager = self.workspace_manager()
        def crash(phase):
            if phase == 'workspace':
                raise KeyboardInterrupt('after filesystem success, before checkpoint')
        self.bootstrap = self.reopen(workspace_manager=manager, checkpoint=crash)
        with self.assertRaises(KeyboardInterrupt):
            self.start()
        recorded = self.bootstrap.get(self.context, self.scope, 'req-a')
        self.assertEqual(recorded['workspace_base'], str(manager.base))
        self.assertIsNone(recorded['workspace'])
        children = list(manager.base.iterdir())
        self.assertEqual(len(children), 1)
        (children[0] / 'keep.txt').write_text('keep')
        self.bootstrap = self.reopen(workspace_manager=self.workspace_manager('different'))
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['blocked_reason'], 'workspace_target_changed')
        self.bootstrap = self.reopen(workspace_manager=manager)
        result = self.bootstrap.resume(self.context, self.scope, 'req-a')
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['workspace']['path'], str(children[0]))
        self.assertEqual((children[0] / 'keep.txt').read_text(), 'keep')
        self.assertEqual(len(list(manager.base.iterdir())), 1)

    def test_workspace_path_collision_blocks_without_overwriting(self):
        manager = self.workspace_manager()
        child = manager.base / ('repo-41-task-' + hashlib.sha256(b'task-a').hexdigest())
        child.mkdir()
        (child / 'keep.txt').write_text('unrelated')
        self.bootstrap = self.reopen(workspace_manager=manager)
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'workspace_failed')
        self.assertIsNone(result['workspace'])
        self.assertEqual((child / 'keep.txt').read_text(), 'unrelated')
        self.assertFalse((child / '.git').exists())

    def test_workspace_requires_fresh_remote_verification(self):
        manager = self.workspace_manager()
        def replace_remote(phase):
            if phase == 'workflow':
                self.provider.remote = replace(self.provider.remote, private=False)
        self.bootstrap = self.reopen(workspace_manager=manager, checkpoint=replace_remote)
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'workspace_failed')
        self.assertIsNone(result['workspace'])
        self.assertEqual(list(manager.base.iterdir()), [])

    def test_workspace_replay_without_manager_is_blocked(self):
        self.bootstrap = self.reopen(workspace_manager=self.workspace_manager())
        result = self.start()
        self.bootstrap = self.reopen()
        replay = self.bootstrap.resume(self.context, self.scope, 'req-a')
        self.assertEqual(replay['blocked_reason'], 'workspace_manager_required')
        # Historical record remains available, but current state is not ready.
        self.assertEqual(replay['workspace'], result['workspace'])

    def test_v1_additive_migration_preserves_provenance_without_claiming_workspace(self):
        original = self.start()
        with sqlite3.connect(self.path / 'bootstrap.db') as db:
            db.execute('DROP TABLE bootstrap_workspaces')
            db.execute('PRAGMA user_version=1')
        self.bootstrap = self.reopen()
        current = self.bootstrap.get(self.context, self.scope, 'req-a')
        self.assertEqual(current, original)
        self.assertIsNone(current['workspace'])
        self.assertEqual(current['provenance_id'], original['provenance_id'])

    def test_shared_database_paths_are_rejected_before_work(self):
        with ModuleCatalog(self.path / 'shared.db') as modules:
            with self.assertRaises(BootstrapError):
                ProjectBootstrap(self.path / 'nested' / '..' / 'shared.db',
                    repositories=self.registry, modules=modules, workflow=self.workflow)
        with self.assertRaises(BootstrapError):
            ProjectBootstrap(self.path / 'workflow.db', repositories=self.registry,
                             modules=self.catalog, workflow=self.workflow)
        self.assertEqual(self.provider.calls, 0)

    def test_external_task_created_between_start_and_resume_is_never_adopted(self):
        other_writer = Workflow(self.path / 'workflow.db')
        self.addCleanup(other_writer.close)
        def interleave(phase):
            if phase == 'plan':
                other_writer.create('task-a', '  Build a sample app.\nKeep requirements intact.  ')
        self.bootstrap = self.reopen(checkpoint=interleave)
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'workflow_failed')
        self.assertEqual(other_writer.db.execute('SELECT COUNT(*) FROM bootstrap_task_owners').fetchone()[0], 0)
        self.assertEqual(other_writer.db.execute('SELECT COUNT(*) FROM events').fetchone()[0], 1)
        self.bootstrap = self.reopen()
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'blocked')

    def test_task_and_provenance_rollback_atomically_and_retry(self):
        original = self.workflow._event
        def fail(*args):
            raise RuntimeError('simulated local write failure')
        self.workflow._event = fail
        result = self.start()
        self.assertEqual(result['blocked_reason'], 'workflow_failed')
        self.assertEqual(self.workflow.db.execute('SELECT COUNT(*) FROM bootstrap_task_owners').fetchone()[0], 0)
        with self.assertRaises(WorkflowError):
            self.workflow.task('task-a')
        self.workflow._event = original
        self.assertEqual(self.bootstrap.resume(self.context, self.scope, 'req-a')['status'], 'ready')
        owner = self.workflow.db.execute('SELECT provenance_id FROM bootstrap_task_owners').fetchone()[0]
        self.assertEqual(owner, result['provenance_id'])
        with self.assertRaises(sqlite3.IntegrityError):
            self.workflow.db.execute("UPDATE bootstrap_task_owners SET provenance_id='different'")

    def test_unrelated_existing_workflow_not_adopted_even_if_objective_matches(self):
        self.workflow.create('task-a', '  Build a sample app.\nKeep requirements intact.  ')
        with self.assertRaises(BootstrapError):
            self.start()
        self.assertEqual(self.provider.calls, 0)


if __name__ == '__main__':
    unittest.main()
