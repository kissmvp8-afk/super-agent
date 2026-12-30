"""Regression witnesses from the independent 4505 review, using real ledgers/CLI."""
from dataclasses import asdict
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import unittest
from unittest.mock import patch

import rehearsal_support as support
from rehearsal_support import Rehearsal, REPOSITORY
from test_resource_review_recovery import Fixture
import resource_review_commit as commit
import resource_review_runtime as rt
import resource_review_supervisor as supervisor


class RetryJournalTests(Fixture):
    def unsent(self):
        candidate = self.propose('owner/project')
        directory = self.attempt(candidate, phase='question_acknowledged', send=None)
        with sqlite3.connect(directory / 'planning.db') as db:
            db.execute('DELETE FROM planning_identity_bindings')
        runtime = rt.Runtime(self.root.parent, self.catalog_path, 'http://127.0.0.1:1', None, True)
        return candidate, directory, runtime

    def test_gaps_forged_content_and_aliases_block(self):
        for kind in ('gap', 'forged', 'wrong-candidate', 'directory', 'fifo', 'symlink', 'hardlink'):
            with self.subTest(kind=kind):
                self.setUp()
                candidate, directory, runtime = self.unsent()
                name = directory / 'unsent-failure-1.json'
                if kind == 'gap':
                    commit.publish_marker(directory, 'unsent-failure-3.json',
                        {'candidate_id': candidate, 'failure': 3, 'exit_code': 3})
                elif kind in ('forged', 'wrong-candidate'):
                    commit.publish_marker(directory, name.name, {} if kind == 'forged' else
                        {'candidate_id': 'f' * 64, 'failure': 1, 'exit_code': 3})
                elif kind == 'directory': name.mkdir()
                elif kind == 'fifo': os.mkfifo(name, 0o600)
                elif kind == 'symlink': name.symlink_to(directory / 'planning.db')
                elif kind == 'hardlink': os.link(directory / 'planning.db', name)
                self.assertEqual(self.status(candidate), 'blocked')
                with self.assertRaises((ValueError, OSError)):
                    supervisor.reserve_retry(runtime, candidate, 'unsent')
                self.assertEqual(self.action(failures={}), ('blocked', candidate))

    def test_reservation_survives_restart_without_any_child_result(self):
        candidate, directory, runtime = self.unsent()
        for number in range(3):
            self.assertEqual(supervisor.reserve_retry(runtime, candidate, 'unsent'), number + 1)
        self.assertEqual(self.action(failures={}), ('blocked', candidate))
        with self.assertRaises(ValueError):
            supervisor.reserve_retry(runtime, candidate, 'unsent')
        self.assertEqual(len(list(directory.glob('unsent-failure-*.json'))), 3)

    def test_operator_can_close_corrupt_journal_without_changing_its_evidence(self):
        from resource_review_retire import retire
        for kind in ('directory', 'fifo', 'invalid-json'):
            with self.subTest(kind=kind):
                self.setUp()
                candidate, directory, runtime = self.unsent()
                runtime.path('state', create=True)
                bad = directory / 'unsent-failure-1.json'
                if kind == 'directory': bad.mkdir()
                elif kind == 'fifo': os.mkfifo(bad, 0o600)
                else: bad.write_text('not json')
                before, ledger = bad.lstat(), (directory / 'planning.db').read_bytes()
                self.assertEqual(self.status(candidate), 'blocked')
                value = self.read(lambda catalog: retire(catalog, self.context, self.scope, self.root, candidate,
                    operator='local operator', evidence='manually checked and closing corrupt attempt', runtime=runtime))
                self.assertIsNone(value['unsent_failures'])
                self.assertEqual(value['unsent_journal'], 'unreadable_or_invalid')
                after = bad.lstat()
                self.assertEqual((after.st_ino, after.st_mode, after.st_size, after.st_mtime_ns),
                                 (before.st_ino, before.st_mode, before.st_size, before.st_mtime_ns))
                self.assertEqual((directory / 'planning.db').read_bytes(), ledger)
                self.assertEqual(self.status(candidate), 'retired')

    def test_retry_publication_is_exclusive_even_with_identical_json(self):
        candidate, directory, runtime = self.unsent()
        supervisor.reserve_retry(runtime, candidate, 'unsent')
        value = commit.read_marker(directory, 'unsent-failure-1.json')
        with self.assertRaises(ValueError):
            commit.publish_marker(directory, 'unsent-failure-1.json', value, exclusive=True)

    def test_commit_budget_is_durable_and_the_blocked_attempt_can_be_closed(self):
        candidate = self.propose('owner/project')
        directory = self.attempt(candidate, phase='completed', choice=0)
        runtime = rt.Runtime(self.root.parent, self.catalog_path, 'http://127.0.0.1:1', None, True)
        runtime.path('state', create=True)
        permission = self.commit_runtime(candidate)
        # Real protected pairing and confined I/O; only the gate values are test fixtures.
        pairing = runtime.path('state') / 'owner-pairing.json'
        pairing.write_text(json.dumps({
            'kind': 'user_confirmed_installation',
            'platform_cross_app_user_id_verified': False,
            'owner': asdict(self.owner),
        }), encoding='utf-8')
        pairing.chmod(0o600)
        permission.read_protected = runtime.read_protected
        permission.directory = runtime.directory
        permission.reviews = runtime.reviews
        before = (directory / 'planning.db').read_bytes()
        supervisor.reserve_retry(permission, candidate, 'commit')
        self.assertEqual(self.action(failures={}), ('blocked', candidate))
        from resource_review_retire import retire
        self.read(lambda catalog: retire(catalog, self.context, self.scope, self.root, candidate,
            operator='local operator', evidence='verified local commit needs manual reconciliation', runtime=runtime))
        self.assertEqual(self.status(candidate), 'retired')
        self.assertEqual((directory / 'planning.db').read_bytes(), before)

    def test_recover_commit_keeps_marker_on_original_directory_after_parent_swap(self):
        candidate = self.propose('owner/project')
        directory = self.attempt(candidate, phase='completed', choice=0)
        outside = self.root.parent / 'outside'
        outside.mkdir(mode=0o700)
        shutil.copytree(directory, outside / candidate)
        original = commit.commit_decision
        def swap():
            self.root.rename(self.root.parent / 'original')
            self.root.symlink_to(outside)
        def intercepted(*args, **options):
            return original(*args, **options, after_catalog=swap)
        with patch.object(commit, 'commit_decision', intercepted):
            self.assertEqual(self.recover(candidate)['state'], 'selected')
        self.assertFalse((outside / candidate / 'completion.json').exists())
        self.assertTrue((self.root.parent / 'original' / candidate / 'completion.json').exists())


@unittest.skipUnless(support.node_ready(), 'Node 24+ and git required')
class CLIRegressionTests(unittest.TestCase):
    def test_damaged_completion_is_not_reported_as_successfully_retired(self):
        r = Rehearsal(self)
        candidate = r.candidates[0]
        self.assertEqual(r.driver(candidate, fault='projection-change-always').returncode, 3)
        completion = r.attempt(candidate) / 'completion.json'
        completion.write_text('incomplete terminal evidence')
        ledger = (r.attempt(candidate) / 'planning.db').read_bytes()
        done = r.retire(candidate)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('completion evidence exists', done.stderr)
        self.assertNotIn('RESOURCE_REVIEW_RETIRED_NO_RESEND', done.stdout)
        self.assertFalse((r.attempt(candidate) / 'retired.json').exists())
        self.assertEqual(completion.read_text(), 'incomplete terminal evidence')
        self.assertEqual((r.attempt(candidate) / 'planning.db').read_bytes(), ledger)
        self.assertEqual(r.read_classification(candidate), 'blocked')

    def test_two_sequential_direct_drivers_cannot_leave_two_cards_waiting(self):
        r = Rehearsal(self, candidates=2)
        first = r.driver(r.candidates[0], listen=1)
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        second = r.driver(r.candidates[1], listen=1)
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(len(r.sent()), 1)
        self.assertFalse(r.attempt(r.candidates[1]).exists())

    def test_recovery_works_without_sdk_roles_config_or_app_secret(self):
        r = Rehearsal(self)
        candidate = r.candidates[0]
        r.click(0)
        crashed = r.driver(candidate, listen=10, fault='before-catalog')
        self.assertEqual(crashed.returncode, 70, crashed.stdout + crashed.stderr)
        for path in (r.roles, r.root / 'state' / 'app-secret', r.root / 'state' / 'config.json'):
            path.unlink()
        recovered = r.driver(candidate, '--recover-commit', hub_db=False)
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        self.assertEqual(r.catalog_state(candidate), 'selected')
        self.assertEqual(len(r.sent()), 1)

    def test_leaf_sqlite_link_never_initializes_an_external_database(self):
        r = Rehearsal(self)
        candidate = r.candidates[0]
        self.assertEqual(r.driver(candidate, fault='projection-change-always').returncode, 3)
        ledger = r.attempt(candidate) / 'planning.db'
        ledger.rename(ledger.with_name('original.db'))
        outside = r.base / 'outside'
        outside.mkdir(mode=0o700)
        ledger.symlink_to(outside / 'escaped.sqlite')
        self.assertNotEqual(r.driver(candidate, '--send-unsent').returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertEqual(r.sent(), [])

    def test_no_proc_refuses_before_creating_an_attempt_or_opening_sdk(self):
        r = Rehearsal(self, hub=False)
        code = ("import os,sys,runpy; original=os.path.isdir; "
                "os.path.isdir=lambda p:False if str(p)=='/proc/self/fd' else original(p); "
                "sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0],run_name='__main__')")
        driver = REPOSITORY / 'runtimes/resource_review/resource_queue_card_review.py'
        done = subprocess.run([sys.executable, '-c', code, str(driver), '--candidate', r.candidates[0],
                               *r.arguments(listen=1)], capture_output=True, text=True, env=r.environment(), timeout=15)
        self.assertNotEqual(done.returncode, 0)
        self.assertNotIn('LISTENER_STARTING', done.stdout)
        self.assertFalse(r.reviews.exists())

    def test_corrupt_retry_marker_remains_blocked_across_real_supervisor_restarts(self):
        r = Rehearsal(self)
        candidate = r.candidates[0]
        self.assertEqual(r.driver(candidate, fault='projection-change-always').returncode, 3)
        (r.attempt(candidate) / 'unsent-failure-1.json').mkdir()
        for _ in range(2):
            run = r.supervisor(cycles=2, interval=0.01, fault='projection-change-always')
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertIn('RESOURCE_QUEUE_BLOCKED', run.stdout)
            self.assertNotIn('LISTENER_STARTING', run.stdout)
        self.assertEqual(r.sent(), [])


if __name__ == '__main__':
    unittest.main()
