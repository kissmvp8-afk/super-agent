"""Storage compatibility and rollback between the code production runs and this candidate (docs/release/storage-compatibility.md).

Group "storage / rollback". Synthetic data only; never a real catalog, hub.db or production path; no network.

Old code under test is vendored in tests/fixtures and verified byte for byte here:
  * catalog_20261109_v2: the resource-catalog release 20261109-v2 as handed off (handoff/server-sources-20261110,
    source_sha256.json "catalog"): the old tools/resource_weekly.py and the modules it imports. That the server's Monday 09:00 cron
    runs exactly this release is NOT verified from the repository (it is what the handoff inventory names).
  * resource_catalog_939e873: super_agent/resource_catalog.py and its imports at commit 939e873 (the short SHA in the production
    resource-review release name resource-review-20261112-pr7-939e873; that the release is exactly that commit is not verified).
The old weekly runs as a real process with its real collector; only urllib's opener is replaced, in that process, by a synthetic
GitHub that serves fixed metadata (sitecustomize); any non-local socket connection raises.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
WEEKLY_FIXTURE = ROOT / 'tests/fixtures/catalog_20261109_v2'
CATALOG_939 = ROOT / 'tests/fixtures/resource_catalog_939e873'
# sha256 recorded by the handoff (origin/handoff/server-sources-20261110:handoff/server-20261110/source_sha256.json, "catalog").
WEEKLY_SHA256 = {
    'super_agent/__init__.py': '9e8fd9d7f82b2bc23d57351471cbb0d223e2c6db8677ece7a0a03422491b3467',
    'super_agent/knowledge.py': '245d042d589c660089de8fddc7158e2ef9470c3b0a64c6fa522b4410d4493efc',
    'super_agent/resource_catalog.py': '2cad0618027ed9039b759f2466be5160f9b25f8860e22dfeadabed65bcbeb5d8',
    'super_agent/resource_collector.py': '1a8d8fcd5390d387e1a25ad2dad5796dd536115336a3315de9615bb3e7514df7',
    'tools/collect_resource_candidates.py': 'c22af665d687d182b3a483a33fa0ca6f7e8a258f2291f4bcdd2445dd49d90d93',
    'tools/resource_weekly.py': 'f671e5a7b2d6dcb6bb8e6b41de796ce959c57183b16878ed574b44cec96eb61e',
}
# git blob ids at commit 939e873939e873f8b4c56dea0dc0af325ae56ffca70f705 (git rev-parse 939e873:super_agent/<file>).
CATALOG_939_BLOBS = {
    'super_agent/__init__.py': '6688ee9876ea70d006c48a9b2d3a2baf8db0e471',
    'super_agent/knowledge.py': 'e37ce257597f92f7e944d373760281bda232aa57',
    'super_agent/resource_catalog.py': 'e85dfa76eda24686c7b09004a24d58ff1a3bf985',
    'super_agent/confined_sqlite.py': '5ba6b8faa96209fe979be923e703d6a0d026aa6f',
}

SITECUSTOMIZE = r'''
# Test-only: a synthetic GitHub for the old collector, and no network. Written into a temporary copy of the old tree.
import io, json, os, socket, urllib.request
_real_connect = socket.socket.connect
def _connect(sock, address):
    if sock.family != socket.AF_UNIX:
        raise OSError('synthetic test: no network')
    return _real_connect(sock, address)
socket.socket.connect = _connect
_SEEDS = json.loads(os.environ.get('SYNTHETIC_GITHUB', '{}'))
_PAUSE = os.environ.get('SYNTHETIC_PAUSE')
class _Response(io.BytesIO):
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        self.close()
class _Opener:
    def open(self, request, timeout=None):
        global _PAUSE
        path = request.full_url[len('https://api.github.com/repos/'):]
        if _PAUSE:   # tell the test the collector is running inside the weekly's lock, then wait for "go" (bounded)
            channel = socket.socket(socket.AF_UNIX)
            channel.settimeout(30)
            channel.connect(_PAUSE)
            channel.sendall(b'paused\n')
            if channel.recv(16) != b'go\n':
                raise SystemExit(70)
            channel.close()
            _PAUSE = None
        if '/git/ref/heads/' in path:
            body = {'object': {'sha': _SEEDS[path.split('/git/ref/heads/')[0]]['sha']}}
        else:
            body = {'id': _SEEDS[path]['id'], 'full_name': path, 'visibility': 'public', 'default_branch': 'main',
                    'license': {'spdx_id': 'MIT'}}
        return _Response(json.dumps(body).encode())
urllib.request.build_opener = lambda *handlers: _Opener()
'''


def git_blob_id(data):
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def seeds(*names):
    return {name: {'id': 1000 + index, 'sha': hashlib.sha1(name.encode()).hexdigest()} for index, name in enumerate(names)}


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.old_weekly = base / 'old-weekly'
        shutil.copytree(WEEKLY_FIXTURE, self.old_weekly)
        (self.old_weekly / 'sitecustomize.py').write_text(SITECUSTOMIZE)
        self.old_review = base / 'old-review'
        shutil.copytree(CATALOG_939, self.old_review)
        self.runtime = base / 'runtime'
        self.runtime.mkdir(mode=0o700)
        self.catalog = self.runtime / 'catalog.sqlite'
        self.lock = self.runtime / 'collection.lock'

    def env(self, tree, **extra):
        return {'PATH': '/usr/bin:/bin', 'PYTHONPATH': str(tree), 'PYTHONDONTWRITEBYTECODE': '1', 'HOME': str(self.tmp.name),
                **extra}

    def weekly(self, *repositories, pause=None, timeout=120):
        """The old weekly (as the cron runs it: --runtime and seeds) as a real process; returns (exit code, its JSON result)."""
        env = self.env(self.old_weekly, SYNTHETIC_GITHUB=json.dumps(seeds(*repositories)), **({'SYNTHETIC_PAUSE': pause} if pause else {}))
        command = [sys.executable, str(self.old_weekly / 'tools/resource_weekly.py'), '--runtime', str(self.runtime), *repositories]
        if pause:
            return subprocess.Popen(command, cwd=str(self.old_weekly), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        done = subprocess.run(command, cwd=str(self.old_weekly), env=env, capture_output=True, text=True, timeout=timeout)
        return done.returncode, json.loads(done.stdout.strip().splitlines()[-1]) if done.stdout.strip() else done.stderr

    def old_review_code(self, body):
        """Run `body` with the 939e873 ResourceCatalog in a separate process; it prints one JSON value."""
        program = textwrap.dedent('''
            import json, sys
            from super_agent.resource_catalog import ResourceCatalog
            from super_agent.knowledge import AccessContext, Scope
            scope = Scope('project', 'super-agent')
            context = AccessContext('owner-local', 'installation-owner', frozenset([scope]))
            catalog = ResourceCatalog(sys.argv[1], decision_verifier=lambda *args: True)
        ''') + textwrap.dedent(body)
        done = subprocess.run([sys.executable, '-c', program, str(self.catalog)], cwd=str(self.old_review),
                              env=self.env(self.old_review), capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def schema(self):
        with contextlib.closing(sqlite3.connect('file:%s?mode=ro' % self.catalog, uri=True)) as db:
            return db.execute('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').fetchall()

    def rows(self):
        with contextlib.closing(sqlite3.connect('file:%s?mode=ro' % self.catalog, uri=True)) as db:
            assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
            return sorted((json.loads(payload)['repository'], state) for payload, state in
                          db.execute('SELECT payload, state FROM resource_candidates'))

    def new_catalog(self):
        sys.path.insert(0, str(ROOT))
        from super_agent.resource_catalog import ResourceCatalog
        from super_agent.knowledge import AccessContext, Scope
        scope = Scope('project', 'super-agent')
        context = AccessContext('owner-local', 'installation-owner', frozenset([scope]))
        catalog = ResourceCatalog(self.catalog, decision_verifier=lambda *args: True)
        self.addCleanup(catalog.close)
        return catalog, context, scope

    def migrate(self, *extra):
        return subprocess.run([sys.executable, str(ROOT / 'tools/migrate_resource_catalog.py'), '--db', str(self.catalog), *extra],
                              env={'PATH': '/usr/bin:/bin', 'PYTHONDONTWRITEBYTECODE': '1'}, capture_output=True, text=True,
                              timeout=60)


class FixtureIdentityTests(unittest.TestCase):
    def test_the_old_weekly_is_the_handed_off_release_byte_for_byte(self):
        found = {str(p.relative_to(WEEKLY_FIXTURE)): hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in WEEKLY_FIXTURE.rglob('*') if p.is_file() and '__pycache__' not in p.parts}
        self.assertEqual(found, WEEKLY_SHA256)

    def test_the_old_review_catalog_is_commit_939e873_byte_for_byte(self):
        found = {str(p.relative_to(CATALOG_939)): git_blob_id(p.read_bytes())
                 for p in CATALOG_939.rglob('*') if p.is_file() and '__pycache__' not in p.parts}
        self.assertEqual(found, CATALOG_939_BLOBS)


class OldNewOldTests(Base):
    def test_old_weekly_then_new_code_then_old_code_again_before_and_after_the_migration(self):
        # 1. The old weekly creates the catalog and collects two synthetic repositories (pending).
        self.assertEqual(self.weekly('synthetic-org/alpha', 'synthetic-org/beta')[0], 0)
        self.assertEqual(self.rows(), [('synthetic-org/alpha', 'pending'), ('synthetic-org/beta', 'pending')])
        # 2. The production resource-review code (939e873) decides one.
        alpha = self.old_review_code('''
            item = next(i for i in catalog.search(context, scope, state='pending') if i['repository'] == 'synthetic-org/alpha')
            catalog.decide(context, scope, item['id'], decision='deferred', event_id='synthetic-1', evidence={})
            print(json.dumps(item['id']))''')
        # 3. New code opens it: nothing about the schema changes (no migration at start-up), and it reads and writes.
        before = self.schema()
        catalog, context, scope = self.new_catalog()
        self.assertEqual(self.schema(), before)
        self.assertEqual(catalog.review_counts(context, scope)['deferred']['count'], 1)
        beta = next(i for i in catalog.search(context, scope, state='pending'))
        catalog.decide(context, scope, beta['id'], decision='selected', event_id='synthetic-2', evidence={})
        catalog.propose(context, scope, repository='synthetic-org/gamma', revision='c' * 40, summary='synthetic', category='tool')
        catalog.close()
        self.assertEqual(self.schema(), before)
        # 4. Old code again: the 939e873 catalog reads everything and decides; the old weekly collects again (a known one and a new one).
        states = self.old_review_code('''
            gamma = next(i for i in catalog.search(context, scope, state='pending') if i['repository'] == 'synthetic-org/gamma')
            catalog.decide(context, scope, gamma['id'], decision='rejected', event_id='synthetic-3', evidence={})
            print(json.dumps(sorted((i['repository'], s) for s in ('pending', 'selected', 'rejected', 'deferred')
                                    for i in catalog.search(context, scope, state=s))))''')
        self.assertEqual(states, [['synthetic-org/alpha', 'deferred'], ['synthetic-org/beta', 'selected'],
                                  ['synthetic-org/gamma', 'rejected']])
        code, result = self.weekly('synthetic-org/alpha', 'synthetic-org/delta')
        self.assertEqual((code, result['status']), (0, 'completed'))
        # 5. The explicit migration (with the weekly's lock), then old code once more: both old writers still work.
        migrated = self.migrate('--apply', '--collection-lock', str(self.lock))
        self.assertEqual(migrated.returncode, 0, migrated.stderr)
        self.assertEqual(json.loads(migrated.stdout)['schema_after'], 'checked')
        code, result = self.weekly('synthetic-org/epsilon')
        self.assertEqual((code, result['status']), (0, 'completed'))
        self.old_review_code('''
            item = next(i for i in catalog.search(context, scope, state='pending') if i['repository'] == 'synthetic-org/epsilon')
            catalog.decide(context, scope, item['id'], decision='deferred', event_id='synthetic-4', evidence={})
            print(json.dumps(True))''')
        self.assertIn(('synthetic-org/epsilon', 'deferred'), self.rows())
        # alpha, beta, gamma, delta, epsilon: alpha's second collection is the same revision, so the old collector keeps one row
        self.assertEqual([name for name, _ in self.rows()], ['synthetic-org/' + n for n in ('alpha', 'beta', 'delta', 'epsilon', 'gamma')])
        # 6. New code on the migrated catalog, and the dry run reports it as done.
        catalog, context, scope = self.new_catalog()
        self.assertEqual(sum(v['count'] for v in catalog.review_counts(context, scope).values()), 5)
        catalog.close()
        dry = self.migrate()
        self.assertEqual((dry.returncode, json.loads(dry.stdout)['schema_before']), (0, 'checked'))
        self.assertTrue(alpha)

    def test_the_review_intake_tables_do_not_disturb_old_code_or_the_migration(self):
        self.assertEqual(self.weekly('synthetic-org/alpha')[0], 0)
        batch = self.runtime / 'batch.json'
        batch.write_text(json.dumps({'collector': 'gemini', 'batch_id': 'synthetic-batch-1', 'generated_at': '2026-11-10T08:00:00Z',
                                     'items': [{'repository': 'synthetic-org/zeta', 'revision': 'd' * 40, 'summary': 'synthetic',
                                                'category': 'tool', 'license_id': 'MIT'}]}))
        done = subprocess.run([sys.executable, str(ROOT / 'tools/intake_resource_batch.py'), '--db', str(self.catalog), '--tenant',
                               'owner-local', '--file', str(batch), '--enable'], env={'PATH': '/usr/bin:/bin',
                               'PYTHONDONTWRITEBYTECODE': '1'}, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.weekly('synthetic-org/beta')[1]['status'], 'completed')
        count = self.old_review_code('print(json.dumps(len(catalog.search(context, scope, state="pending"))))')
        self.assertEqual(count, 3)
        self.assertEqual(self.migrate('--apply', '--collection-lock', str(self.lock)).returncode, 0)
        self.assertEqual(self.weekly('synthetic-org/gamma')[1]['status'], 'completed')


class LockCompatibilityTests(Base):
    def test_a_running_old_weekly_makes_the_migration_refuse_and_new_writes_interleave_safely(self):
        self.assertEqual(self.weekly('synthetic-org/alpha')[0], 0)
        server = socket.socket(socket.AF_UNIX)
        address = str(Path(self.tmp.name) / 'pause.sock')
        server.bind(address)
        server.listen(1)
        server.settimeout(60)
        self.addCleanup(server.close)
        process = self.weekly('synthetic-org/beta', pause=address)
        self.addCleanup(lambda: process.poll() is None and process.kill())
        channel, _ = server.accept()   # bounded by the timeout above
        channel.settimeout(60)
        self.addCleanup(channel.close)
        self.assertEqual(channel.recv(16), b'paused\n')   # the old collector runs, inside the weekly's collection lock
        before = self.schema()
        refused = self.migrate('--apply', '--collection-lock', str(self.lock))
        self.assertEqual(refused.returncode, 2)
        self.assertIn('the weekly collection is running', refused.stderr)
        self.assertEqual(self.schema(), before)   # nothing changed
        catalog, context, scope = self.new_catalog()   # new code writes meanwhile: SQLite serializes it with the old collector
        catalog.propose(context, scope, repository='synthetic-org/new-side', revision='e' * 40, summary='synthetic', category='tool')
        catalog.close()
        channel.sendall(b'go\n')
        out, err = process.communicate(timeout=120)
        self.assertEqual(process.returncode, 0, err)
        self.assertEqual(json.loads(out.strip().splitlines()[-1])['status'], 'completed')
        self.assertEqual([name for name, _ in self.rows()], ['synthetic-org/alpha', 'synthetic-org/beta', 'synthetic-org/new-side'])
        migrated = self.migrate('--apply', '--collection-lock', str(self.lock))   # once the weekly is done, it goes through
        self.assertEqual(migrated.returncode, 0, migrated.stderr)

    def test_a_weekly_started_while_the_lock_is_held_reports_already_running_and_writes_nothing(self):
        self.assertEqual(self.weekly('synthetic-org/alpha')[0], 0)
        sys.path.insert(0, str(ROOT / 'tools'))
        import migrate_resource_catalog as tool
        held = tool.hold_collection_lock(str(self.lock))   # what --apply holds for the whole migration
        try:
            before = (self.schema(), self.rows())
            code, result = self.weekly('synthetic-org/beta')
            self.assertEqual((code, result['status']), (0, 'already_running'))
            self.assertEqual((self.schema(), self.rows()), before)
            with self.assertRaises(ValueError):
                tool.hold_collection_lock(str(self.lock))   # a second holder is refused, not queued
        finally:
            os.close(held)
        self.assertEqual(self.weekly('synthetic-org/beta')[1]['status'], 'completed')

    def test_apply_without_the_collection_lock_is_a_usage_error_and_changes_nothing(self):
        self.assertEqual(self.weekly('synthetic-org/alpha')[0], 0)
        before = self.schema()
        done = self.migrate('--apply')
        self.assertEqual(done.returncode, 2)
        self.assertIn('--collection-lock', done.stderr)
        self.assertEqual(self.schema(), before)


class IntakeColumnTests(unittest.TestCase):
    """first_module names its INSERT columns: an intake table with an additional column (a later version's) still takes rows."""

    def test_an_intake_table_with_an_extra_column_still_accepts(self):
        sys.path.insert(0, str(ROOT))
        from super_agent.command_inbox import Intent, Source
        from super_agent.first_module import PlanningIntake
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'intake.sqlite'
            source = Source('synthetic-tenant', 'synthetic-app', 'synthetic-chat', 'synthetic-owner')
            PlanningIntake(path, allowed_sources=[source]).close()
            with contextlib.closing(sqlite3.connect(path)) as db, db:
                db.execute('ALTER TABLE planning_intake ADD COLUMN later_note TEXT')
            intake = PlanningIntake(path, allowed_sources=[source])
            try:
                receipt = intake.accept_intent(Intent('synthetic-command', source, 'synthetic-message', 'synthetic request'))
                self.assertTrue(receipt.accepted)
                self.assertEqual(intake.get('synthetic-command').state, 'awaiting_planning')
            finally:
                intake.close()


HUB_CHILD = r'''
import socket, sys
from super_agent.command_inbox import Source
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_workbench import LocalPlanningWorkbench
from super_agent.planning_hub_worker import HubJobAnswers, PlanningHubWorker
path, address, fail_alter = sys.argv[1], sys.argv[2], sys.argv[3] == '1'
if address != '-':   # start barrier: report ready, wait for go (bounded)
    channel = socket.socket(socket.AF_UNIX); channel.settimeout(30); channel.connect(address)
    channel.sendall(b'ready\n'); assert channel.recv(16) == b'go\n'
source = HubJobAnswers()
w = LocalPlanningWorkbench(path, owner=Source('t', 'a', 'c', 'o'), command_verifier=None, hub_answers=source,
    requirements=[DecisionRequirement('os', Scope('project', 'p'), 'question?', ('A', 'B'))], askable_keys=['os'],
    decision_options={'os': {0, 1}})
if fail_alter:   # fault injection: the second ALTER of this start fails
    seen = []
    def authorizer(action, table, column, database, trigger):
        if action == 26:   # SQLITE_ALTER_TABLE
            seen.append(table)
            if len(seen) == 2:
                return 1   # SQLITE_DENY
        return 0
    w.gate.db.set_authorizer(authorizer)
try:
    PlanningHubWorker(w, object(), source, rule_name='r', source_name='s', initial_event_types=('planning.start',), enabled=False)
except Exception as error:
    print('failed ' + type(error).__name__); sys.exit(3)
print('started')
'''


class HubWorkerStartTests(unittest.TestCase):
    """planning_hub_worker adds three columns to an older planning_hub_runs at start: repeated, concurrent and failing starts."""
    OLD_TABLE = '''CREATE TABLE planning_hub_runs(claim TEXT PRIMARY KEY, command_id TEXT NOT NULL, decision_key TEXT NOT NULL,
                   phase TEXT NOT NULL, state TEXT NOT NULL, run INTEGER UNIQUE, result_json TEXT)'''

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'planning.sqlite'
        with contextlib.closing(sqlite3.connect(self.path)) as db, db:
            db.execute(self.OLD_TABLE)
            db.execute("INSERT INTO planning_hub_runs VALUES ('synthetic-claim','synthetic-command','os','ask','idle',NULL,NULL)")

    def columns(self):
        with contextlib.closing(sqlite3.connect(self.path)) as db:
            return [row[1] for row in db.execute('PRAGMA table_info(planning_hub_runs)')]

    def start(self, address='-', fail=False):
        return subprocess.Popen([sys.executable, '-c', HUB_CHILD, str(self.path), address, '1' if fail else '0'], cwd=str(ROOT),
                                env={'PATH': '/usr/bin:/bin', 'PYTHONPATH': str(ROOT), 'PYTHONDONTWRITEBYTECODE': '1'},
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

    def finish(self, process):
        out, err = process.communicate(timeout=60)
        return process.returncode, out.strip(), err

    EXPECTED = ['claim', 'command_id', 'decision_key', 'phase', 'state', 'run', 'result_json', 'rule_name', 'source_name',
                'operation_lock']

    def test_repeated_starts_add_each_column_once_and_keep_the_rows(self):
        for _ in range(3):
            self.assertEqual(self.finish(self.start())[:2], (0, 'started'))
        self.assertEqual(self.columns(), self.EXPECTED)
        with contextlib.closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT claim, state FROM planning_hub_runs').fetchall(), [('synthetic-claim', 'idle')])

    def test_concurrent_starts_in_separate_processes_agree(self):
        server = socket.socket(socket.AF_UNIX)
        address = str(Path(self.tmp.name) / 'start.sock')
        server.bind(address)
        server.listen(4)
        server.settimeout(60)
        self.addCleanup(server.close)
        processes = [self.start(address) for _ in range(3)]
        channels = []
        for _ in processes:
            channel, _ = server.accept()
            channel.settimeout(60)
            self.assertEqual(channel.recv(16), b'ready\n')
            channels.append(channel)
        for channel in channels:   # all three are past their imports and start together
            channel.sendall(b'go\n')
        results = [self.finish(process) for process in processes]
        for channel in channels:
            channel.close()
        self.assertEqual([r[:2] for r in results], [(0, 'started')] * 3, [r[2] for r in results])
        self.assertEqual(self.columns(), self.EXPECTED)

    def test_a_start_failing_between_two_alters_changes_nothing_and_the_next_start_completes(self):
        code, out, err = self.finish(self.start(fail=True))
        self.assertEqual((code, out), (3, 'failed DatabaseError'), err)
        self.assertEqual(self.columns(), self.EXPECTED[:7])   # the first ALTER was rolled back with the transaction
        self.assertEqual(self.finish(self.start())[:2], (0, 'started'))
        self.assertEqual(self.columns(), self.EXPECTED)


if __name__ == '__main__':
    unittest.main()
