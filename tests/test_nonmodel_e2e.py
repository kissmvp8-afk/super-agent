"""Offline integration: real SQLite/Git/files, simulated provider and review.

No model, credentials, external network, customer content, or package installs.
The orchestration below is test-owned; it is not a production coordinator.
"""
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from super_agent.artifacts import ArtifactStore
from super_agent.bootstrap import ProjectBootstrap
from super_agent.handoffs import HandoffQueue
from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
from super_agent.lineage import LineageError, LineageLedger
from super_agent.modules import ModuleCatalog
from super_agent.repositories import CreationReceipt, RemoteRepository, RepositoryRegistry
from super_agent.revisions import RevisionError, verify_revision
from super_agent.workflow import Workflow, WorkflowError
from super_agent.workspaces import WorkspaceManager


class OfflineProvider:
    """In-memory repository identity, never an actual GitHub repository."""
    def __init__(self):
        self.remote = None
        self.receipt = None
        self.calls = 0

    def lookup(self, owner, name):
        return self.remote

    def create_private(self, owner, name, operation_id):
        self.calls += 1
        self.remote = RemoteRepository('501', owner, name,
                                       f'https://github.com/{owner}/{name}', True)
        self.receipt = CreationReceipt(operation_id, self.remote)
        return self.receipt

    def resolve_creation(self, operation_id):
        return self.receipt


@unittest.skipUnless(shutil.which('git') and Path('/proc/self/fd').exists(),
                     'local Git and Linux workspace support required')
class NonModelIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='nonmodel-e2e-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        # Fail closed if an accidentally added Python networking path is used.
        network = patch('socket.socket', side_effect=AssertionError('network forbidden'))
        network.start()
        self.addCleanup(network.stop)
        self.provider = OfflineProvider()
        self.registry = RepositoryRegistry(self.root / 'repos.db', owner='synthetic-owner',
                                           provider=self.provider, enabled=True)
        self.modules = ModuleCatalog(self.root / 'modules.db')
        self.addCleanup(self.modules.close)
        self.workflow = Workflow(self.root / 'workflow.db')
        self.addCleanup(lambda: self.workflow.close())
        self.knowledge = KnowledgeStore(self.root / 'knowledge.db')
        self.addCleanup(self.knowledge.close)
        self.scope = Scope('project', 'synthetic-project')
        self.context = AccessContext('synthetic-tenant', 'test-operator', {self.scope})
        base = self.root / 'workspaces'
        base.mkdir()
        self.manager = WorkspaceManager(base)
        self.queue = HandoffQueue(self.root / 'handoffs.db')
        self.lineage = LineageLedger(self.root / 'lineage.db', allow_root_creation=True)
        self.artifacts = ArtifactStore(self.root / 'artifacts', allowed_scopes={'synthetic-project'})

    def bootstrap(self, checkpoint=None):
        return ProjectBootstrap(self.root / 'bootstrap.db', repositories=self.registry,
                                modules=self.modules, workflow=self.workflow,
                                workspace_manager=self.manager, checkpoint=checkpoint)

    def start(self, bootstrap=None):
        return (bootstrap or self.bootstrap()).start(self.context, self.scope,
            request_id='synthetic-request', task_id='synthetic-task',
            repository_name='offline-test', project_id='synthetic-project',
            raw_request='  Synthetic requirement\r\nPreserve exact wording.  ',
            plan={'purpose': 'Synthetic parser', 'modules': [
                {'purpose': 'Synthetic parsing', 'interface': 'parse(text) -> text',
                 'version': '1.0.0', 'dependencies': {}}]}, authorized=True)

    def git(self, repo, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_TERMINAL_PROMPT='0', GIT_ALLOW_PROTOCOL='')
        return subprocess.run(['git', '-C', str(repo), '-c', 'core.hooksPath=/dev/null',
                               '-c', 'user.name=Synthetic Test',
                               '-c', 'user.email=test@example.invalid', *args],
                              env=env, check=True, capture_output=True, text=True,
                              timeout=10).stdout.strip()

    def commit(self, result, content='synthetic fixture\n'):
        repo = Path(result['workspace']['path'])
        (repo / 'fixture.txt').write_text(content)
        self.git(repo, 'add', 'fixture.txt')
        self.git(repo, 'commit', '-qm', 'Synthetic offline fixture')
        revision = self.git(repo, 'rev-parse', 'HEAD')
        self.assertTrue(verify_revision(repo, revision).clean_tracked)
        # Origin is metadata only; no fetch/clone/push is performed.
        self.assertEqual(self.git(repo, 'remote', 'get-url', 'origin'),
                         'https://github.com/synthetic-owner/offline-test')
        self.assertEqual(self.git(repo, 'for-each-ref', 'refs/remotes'), '')
        return repo, revision

    def test_bootstrap_to_review_artifact_catalog_and_audits(self):
        result = self.start()
        self.assertEqual(result['status'], 'ready')
        repo, sha = self.commit(result)
        self.assertEqual(self.workflow.task('synthetic-task')['objective'], result['raw_request'])
        plan = self.modules.get_plan(self.context, self.scope, result['plan_id'])
        self.assertEqual(plan['modules'][0]['maturity'], 'candidate')
        self.assertEqual(self.modules.search(self.context, self.scope, 'Synthetic'), [])
        self.workflow.submit_revision('synthetic-task', sha)
        raw = 'SIMULATED review only\r\n字节保持\x00\n'.encode()
        ref = self.artifacts.put('synthetic-project', raw)
        self.queue.ingest('review-result', 'synthetic-task', sha, 'reviewer', 'developer', raw)
        claimed = self.queue.claim(task_id='synthetic-task', code_revision=sha,
                                   destination_role='developer', worker_id='simulated-worker')
        self.assertEqual(claimed.message, self.artifacts.get(ref))
        self.workflow.review('synthetic-task', sha, 'pass', claimed.message, 'synthetic-review')
        self.queue.acknowledge('review-result', task_id='synthetic-task', code_revision=sha,
                               claim_token=claimed.claim_token)
        verified = self.modules.verify_module(self.context, self.scope, plan['modules'][0]['id'],
            revision=sha, evidence=['synthetic-artifact:' + ref.sha256])
        self.assertEqual(verified['revision'], sha)
        self.assertEqual(len(self.modules.search(self.context, self.scope, 'Synthetic')), 1)
        decision = self.knowledge.add(self.context, self.scope, kind='knowledge',
            title='Synthetic test evidence', content='Offline fixture passed; no model was run.',
            source='synthetic-artifact:' + ref.sha256, status='confirmed')
        self.knowledge.add(self.context, self.scope, kind='knowledge', title='Synthetic draft',
                           content='Synthetic unverified idea', source='synthetic:unverified')
        self.assertEqual(self.knowledge.search(self.context, self.scope, 'Synthetic'), [decision])
        self.assertEqual(self.knowledge.audit(self.context, self.scope)[0]['actor_id'], 'test-operator')
        self.assertEqual(self.modules.audit(self.context, self.scope)[-1]['action'], 'verified')
        review = self.workflow.reviews('synthetic-task')[0]
        self.assertEqual((review['report'], review['sha256']), (raw, hashlib.sha256(raw).hexdigest()))
        self.workflow.close()
        self.workflow = Workflow(self.root / 'workflow.db')
        self.assertEqual(self.workflow.task('synthetic-task')['state'], 'review_passed')
        self.assertTrue(self.workflow.review('synthetic-task', sha, 'pass', raw,
                                             'synthetic-review')['duplicate'])
        self.assertEqual(self.start()['workspace']['path'], str(repo))
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(self.workflow.task('synthetic-task')['review_count'], 1)

    def test_cross_store_interruption_requires_explicit_reconciliation(self):
        result = self.start()
        _, sha = self.commit(result)
        self.workflow.submit_revision('synthetic-task', sha)
        self.lineage.create_root(event_id='request', payload={'task': 'synthetic-task'},
                                 authorized=True, authorization_evidence='synthetic-request')
        self.lineage.create_child(event_id='review', parent_event_id='request',
                                  destination='simulated-reviewer', payload={'revision': sha})
        nonce = self.lineage.claim_delivery('review')
        self.lineage.record_outcome('review', nonce=nonce, status='accepted')
        raw = b'SIMULATED fix request\r\n'
        self.queue.ingest('review', 'synthetic-task', sha, 'reviewer', 'developer', raw)
        claimed = self.queue.claim(task_id='synthetic-task', code_revision=sha,
                                   destination_role='developer', worker_id='simulated-worker')
        # Simulate the crash window after workflow commit but before queue ack.
        self.workflow.review('synthetic-task', sha, 'changes_requested', raw, 'review')
        self.queue.mark_unknown('review', task_id='synthetic-task', code_revision=sha,
                                claim_token=claimed.claim_token)
        self.workflow.close()
        self.workflow = Workflow(self.root / 'workflow.db')
        self.queue = HandoffQueue(self.root / 'handoffs.db')
        self.lineage = LineageLedger(self.root / 'lineage.db')
        self.assertIsNone(self.queue.claim(task_id='synthetic-task', code_revision=sha,
                                           destination_role='developer', worker_id='retry'))
        with self.assertRaises(LineageError):
            self.lineage.create_child(event_id='fix', parent_event_id='review',
                                       destination='simulated-developer', payload={})
        self.assertTrue(self.workflow.review('synthetic-task', sha, 'changes_requested',
                                             raw, 'review')['duplicate'])
        self.assertEqual(self.workflow.reviews('synthetic-task')[0]['report'], raw)
        self.queue.reconcile('review', task_id='synthetic-task', code_revision=sha,
            outcome='delivered', operator='synthetic-operator', evidence='workflow receipt:review')
        self.lineage.reconcile('review', status='completed', evidence='workflow receipt:review')
        child = self.lineage.create_child(event_id='fix', parent_event_id='review',
                                          destination='simulated-developer', payload={})
        self.assertEqual((child.depth, child.root_event_id), (2, 'request'))
        self.assertEqual(self.workflow.task('synthetic-task')['review_count'], 1)
        with sqlite3.connect(self.root / 'handoffs.db') as db:
            self.assertEqual(db.execute('SELECT outcome,operator,evidence FROM handoff_reconciliations').fetchall(),
                             [('delivered', 'synthetic-operator', 'workflow receipt:review')])

    def test_workspace_crash_resume_and_stale_revision_do_not_overwrite_work(self):
        def crash(phase):
            if phase == 'workspace':
                raise KeyboardInterrupt('synthetic crash after workspace creation')
        with self.assertRaises(KeyboardInterrupt):
            self.start(self.bootstrap(checkpoint=crash))
        dirs = list(self.manager.base.iterdir())
        self.assertEqual(len(dirs), 1)
        (dirs[0] / 'preserve.txt').write_text('synthetic unsaved work')
        result = self.bootstrap().resume(self.context, self.scope, 'synthetic-request')
        repo, old_sha = self.commit(result)
        self.workflow.submit_revision('synthetic-task', old_sha)
        self.workflow.review('synthetic-task', old_sha, 'changes_requested', b'synthetic fix', 'first')
        _, new_sha = self.commit(result, 'synthetic fixture version two\n')
        self.workflow.submit_revision('synthetic-task', new_sha)
        with self.assertRaises(RevisionError):
            verify_revision(repo, old_sha)
        with self.assertRaises(WorkflowError):
            self.workflow.review('synthetic-task', old_sha, 'pass', b'stale', 'stale')
        self.assertEqual(self.workflow.task('synthetic-task')['state'], 'awaiting_review')
        self.assertEqual(self.workflow.task('synthetic-task')['review_count'], 1)
        self.assertEqual((repo / 'preserve.txt').read_text(), 'synthetic unsaved work')
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(len(list(self.manager.base.iterdir())), 1)


if __name__ == '__main__':
    unittest.main()
