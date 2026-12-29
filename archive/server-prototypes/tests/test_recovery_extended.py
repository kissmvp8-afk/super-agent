"""Offline recovery regressions: only temporary SQLite files and fake providers.

Child processes intentionally exit at precise crash windows. No models, network,
credentials, remote accounts, or production databases are used.
"""
import multiprocessing
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from super_agent.handoffs import HandoffError, HandoffQueue
from super_agent.lineage import DuplicateEvent, EventConflict, LineageError, LineageLedger
from super_agent.repositories import CreationReceipt, RemoteRepository, RepositoryRegistry
from super_agent.workflow import Workflow, WorkflowError


class DurableFakeGitHub:
    """Local SQLite simulation retains remote creation proof across process death."""

    def __init__(self, path, crash=False):
        self.path = str(path)
        self.crash = crash
        with sqlite3.connect(self.path) as db:
            db.execute('CREATE TABLE IF NOT EXISTS receipts (operation TEXT, owner TEXT, name TEXT)')

    def lookup(self, owner, name):
        with sqlite3.connect(self.path) as db:
            row = db.execute('SELECT operation FROM receipts WHERE owner=? AND name=?',
                             (owner, name)).fetchone()
        return self._remote(owner, name) if row else None

    @staticmethod
    def _remote(owner, name):
        return RemoteRepository('123', owner, name, f'https://github.com/{owner}/{name}', True)

    def create_private(self, owner, name, operation_id):
        with sqlite3.connect(self.path) as db:
            db.execute('INSERT INTO receipts VALUES (?,?,?)', (operation_id, owner, name))
        if self.crash:
            os._exit(31)
        return CreationReceipt(operation_id, self._remote(owner, name))

    def resolve_creation(self, operation_id):
        with sqlite3.connect(self.path) as db:
            row = db.execute('SELECT owner,name FROM receipts WHERE operation=?',
                             (operation_id,)).fetchone()
        return CreationReceipt(operation_id, self._remote(*row)) if row else None

    def count(self):
        with sqlite3.connect(self.path) as db:
            return db.execute('SELECT count(*) FROM receipts').fetchone()[0]


def _crash_repository(registry_path, remote_path):
    registry = RepositoryRegistry(registry_path, owner='offline-test',
                                  provider=DurableFakeGitHub(remote_path, crash=True), enabled=True)
    registry.provision('request', 'sample', authorized=True)


def _crash_review(path, after_commit):
    workflow = Workflow(path)
    if not after_commit:
        workflow._event = lambda *args: os._exit(32)
    workflow.review('task', 'a' * 40, 'changes_requested', b'raw\x00\xff\r\n', 'receipt')
    os._exit(33)


def _crash_handoff(path):
    HandoffQueue(path).claim(task_id='task', code_revision='a' * 40,
                             destination_role='reviewer', worker_id='crashed-worker')
    os._exit(34)


class RecoveryExtendedTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='offline-recovery-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        # Fail immediately if an unexpected network path is introduced later.
        for target in ('socket.create_connection', 'socket.socket.connect', 'socket.socket.connect_ex'):
            guard = patch(target, side_effect=AssertionError('network forbidden in offline tests'))
            guard.start()
            self.addCleanup(guard.stop)

    def run_crash(self, function, *args, expected):
        process = multiprocessing.get_context('spawn').Process(target=function, args=args)
        process.start()
        try:
            process.join(20)
            self.assertFalse(process.is_alive(), 'crash simulation failed to exit')
            self.assertEqual(process.exitcode, expected)
        finally:
            if process.is_alive():
                process.terminate()
                process.join(5)
            process.close()

    def make_lineage(self):
        path = self.base / 'lineage.sqlite'
        ledger = LineageLedger(path, allow_root_creation=True)
        root = ledger.create_root(event_id='root', payload={'job': 'offline'}, authorized=True,
                                  authorization_evidence='synthetic-request')
        return path, ledger, root

    def make_workflow(self):
        path = self.base / 'workflow.sqlite'
        workflow = Workflow(path)
        workflow.create('task', 'offline crash test')
        workflow.submit_revision('task', 'a' * 40)
        workflow.close()
        return path

    def make_handoff(self):
        path = self.base / 'handoff.sqlite'
        HandoffQueue(path).ingest('event', 'task', 'a' * 40, 'developer', 'reviewer', b'\x00\xff\r\n')
        return path

    def test_repository_process_dies_after_remote_creation_no_duplicate_on_restart(self):
        path, remote = self.base / 'registry.sqlite', self.base / 'fake-remote.sqlite'
        self.run_crash(_crash_repository, path, remote, expected=31)
        provider = DurableFakeGitHub(remote)
        registry = RepositoryRegistry(path, owner='offline-test', provider=provider, enabled=True)
        before = registry.get('request')
        self.assertEqual(before.status, 'creating')
        for _ in range(5):
            self.assertEqual(registry.provision('request', 'sample', authorized=True), before)
        self.assertEqual(provider.count(), 1)
        resolved = registry.reconcile('request')
        self.assertEqual(resolved.status, 'ready')
        self.assertEqual(resolved.operation_id, before.operation_id)
        self.assertEqual(registry.verify_for_workspace('request'), resolved)
        self.assertEqual(provider.count(), 1)

    def test_repository_missing_remote_proof_never_resends_after_restart(self):
        path, remote = self.base / 'registry.sqlite', self.base / 'fake-remote.sqlite'
        self.run_crash(_crash_repository, path, remote, expected=31)
        provider = DurableFakeGitHub(remote)
        # A new provider cannot prove provenance; mere existence is insufficient.
        provider.resolve_creation = lambda _: None
        registry = RepositoryRegistry(path, owner='offline-test', provider=provider, enabled=True)
        self.assertEqual(registry.reconcile('request').status, 'unknown')
        self.assertEqual(registry.provision('request', 'sample', authorized=True).status, 'unknown')
        self.assertEqual(provider.count(), 1)

    def test_workflow_process_death_before_commit_rolls_back_entire_review(self):
        path = self.make_workflow()
        self.run_crash(_crash_review, path, False, expected=32)
        workflow = Workflow(path)
        try:
            self.assertEqual(workflow.task('task')['state'], 'awaiting_review')
            self.assertEqual(workflow.task('task')['review_count'], 0)
            self.assertEqual(workflow.reviews('task'), [])
            self.assertEqual(workflow.db.execute("SELECT count(*) FROM events WHERE kind='review_completed'").fetchone()[0], 0)
            self.assertFalse(workflow.review('task', 'a' * 40, 'pass', b'ok', 'receipt')['duplicate'])
        finally:
            workflow.close()

    def test_workflow_process_death_after_commit_replay_is_read_only(self):
        path = self.make_workflow()
        self.run_crash(_crash_review, path, True, expected=33)
        workflow = Workflow(path)
        try:
            result = workflow.review('task', 'a' * 40, 'changes_requested', b'raw\x00\xff\r\n', 'receipt')
            self.assertEqual(result, {'duplicate': True, 'round': 1})
            self.assertEqual(workflow.task('task')['review_count'], 1)
            self.assertEqual(workflow.reviews('task')[0]['report'], b'raw\x00\xff\r\n')
            self.assertEqual(workflow.db.execute("SELECT count(*) FROM events WHERE kind='review_completed'").fetchone()[0], 1)
        finally:
            workflow.close()

    def test_old_review_replay_cannot_mutate_new_pending_revision(self):
        path = self.make_workflow()
        workflow = Workflow(path)
        workflow.review('task', 'a' * 40, 'changes_requested', b'first', 'receipt')
        workflow.submit_revision('task', 'b' * 40)
        workflow.close()
        workflow = Workflow(path)
        try:
            before = workflow.task('task')
            self.assertTrue(workflow.review('task', 'a' * 40, 'changes_requested', b'first', 'receipt')['duplicate'])
            with self.assertRaises(WorkflowError):
                workflow.review('task', 'a' * 40, 'pass', b'first', 'receipt')
            self.assertEqual(workflow.task('task'), before)
            self.assertEqual(len(workflow.reviews('task')), 1)
        finally:
            workflow.close()

    def test_handoff_real_process_crash_requires_evidence_before_retry(self):
        path = self.make_handoff()
        self.run_crash(_crash_handoff, path, expected=34)
        queue = HandoffQueue(path)
        scope = {'task_id': 'task', 'code_revision': 'a' * 40}
        original = queue.get('event', **scope)
        self.assertEqual(original.status, 'claimed')
        self.assertIsNone(queue.claim(**scope, destination_role='reviewer', worker_id='new-worker'))
        queue.mark_unknown('event', **scope, claim_token=original.claim_token)
        queue.reconcile('event', **scope, outcome='not_delivered', operator='simulated-operator',
                        evidence='synthetic recipient confirms no execution')
        queue = HandoffQueue(path)
        retry = queue.claim(**scope, destination_role='reviewer', worker_id='new-worker')
        self.assertNotEqual(original.claim_token, retry.claim_token)
        with self.assertRaises(HandoffError):
            queue.acknowledge('event', **scope, claim_token=original.claim_token)
        queue.acknowledge('event', **scope, claim_token=retry.claim_token)
        self.assertIsNone(HandoffQueue(path).claim(**scope, destination_role='reviewer', worker_id='third'))

    def test_eight_hops_replay_every_ancestor_preserves_audit_and_depth(self):
        path, ledger, root = self.make_lineage()
        parent = 'root'
        for depth in range(1, 9):
            ledger = LineageLedger(path)
            ledger.create_child(event_id=str(depth), parent_event_id=parent, destination='worker', payload={'depth': depth})
            nonce = ledger.claim_delivery(str(depth))
            ledger.record_outcome(str(depth), nonce=nonce, status='completed', evidence=f'synthetic-execution:{depth}')
            parent = str(depth)
        with sqlite3.connect(path) as db:
            before = db.execute('SELECT * FROM lineage_audit ORDER BY seq').fetchall()
        for depth in range(1, 9):
            ledger = LineageLedger(path)
            with self.assertRaises(DuplicateEvent):
                ledger.create_child(event_id=str(depth), parent_event_id='root' if depth == 1 else str(depth-1),
                                    destination='worker', payload={'depth': depth})
            with self.assertRaises(LineageError):
                ledger.claim_delivery(str(depth))
            self.assertEqual(ledger.get(str(depth)).depth, depth)
            self.assertEqual(ledger.get(str(depth)).chain_id, root.chain_id)
        with self.assertRaisesRegex(LineageError, 'MAX_HOPS'):
            ledger.create_child(event_id='9', parent_event_id='8', destination='worker', payload={})
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute('SELECT * FROM lineage_audit ORDER BY seq').fetchall(), before)
            self.assertEqual(db.execute('SELECT count(*) FROM lineage_events').fetchone()[0], 9)

    def test_root_and_child_identity_cannot_be_recast_after_restart(self):
        path, ledger, root = self.make_lineage()
        ledger.create_child(event_id='child', parent_event_id='root', destination='worker', payload={})
        ledger = LineageLedger(path, allow_root_creation=True)
        with self.assertRaises(DuplicateEvent):
            ledger.create_root(event_id='root', payload={'job': 'offline'}, authorized=True, authorization_evidence='replayed')
        with self.assertRaises(EventConflict):
            ledger.create_root(event_id='child', payload={}, authorized=True, authorization_evidence='relabel')
        with self.assertRaises(EventConflict):
            ledger.create_child(event_id='root', parent_event_id='child', destination='worker', payload={})
        self.assertEqual(ledger.get('root'), root)
        self.assertEqual(ledger.get('child').depth, 1)

    def test_quarantined_chain_does_not_pause_independent_chain(self):
        path, ledger, _ = self.make_lineage()
        ledger.create_root(event_id='independent', payload={}, authorized=True, authorization_evidence='another-request')
        ledger.create_child(event_id='uncertain', parent_event_id='root', destination='worker', payload={})
        ledger.claim_delivery('uncertain')
        ledger = LineageLedger(path)
        with self.assertRaises(LineageError):
            ledger.create_child(event_id='blocked', parent_event_id='root', destination='worker', payload={})
        child = ledger.create_child(event_id='unrelated', parent_event_id='independent', destination='worker', payload={})
        nonce = ledger.claim_delivery(child.event_id)
        self.assertTrue(ledger.record_outcome(child.event_id, nonce=nonce, status='completed', evidence='synthetic').completed)
        self.assertEqual(ledger.get('uncertain').status, 'claimed')

    def test_stale_delivery_nonce_cannot_override_reconciled_outcome(self):
        path, ledger, _ = self.make_lineage()
        ledger.create_child(event_id='child', parent_event_id='root', destination='worker', payload={})
        nonce = ledger.claim_delivery('child')
        ledger = LineageLedger(path)
        resolved = ledger.reconcile('child', status='completed', evidence='verified synthetic receipt')
        with self.assertRaises(LineageError):
            ledger.record_outcome('child', nonce=nonce, status='error')
        self.assertEqual(ledger.get('child'), resolved)


if __name__ == '__main__':
    unittest.main()
