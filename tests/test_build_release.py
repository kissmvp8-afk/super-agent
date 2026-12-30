"""tools/build_release.py: deterministic archive, verification, refusals, offline smoke (docs/release/build.md)."""
import contextlib
import gzip
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import build_release  # noqa: E402

ENV = {'GIT_AUTHOR_NAME': 'synthetic', 'GIT_AUTHOR_EMAIL': 'synthetic@example.invalid', 'GIT_COMMITTER_NAME': 'synthetic',
       'GIT_COMMITTER_EMAIL': 'synthetic@example.invalid', 'GIT_CONFIG_NOSYSTEM': '1', 'HOME': '/nonexistent',
       'GIT_AUTHOR_DATE': '2026-11-01T00:00:00Z', 'GIT_COMMITTER_DATE': '2026-11-01T00:00:00Z'}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)

    def repo(self, files, links=()):
        repo = self.base / 'repo'
        repo.mkdir()
        for path, text in files.items():
            (repo / path).parent.mkdir(parents=True, exist_ok=True)
            (repo / path).write_text(text)
        for path, target in links:
            (repo / path).parent.mkdir(parents=True, exist_ok=True)
            os.symlink(target, repo / path)
        for arguments in (('init', '-q', '-b', 'main'), ('add', '-A'), ('commit', '-q', '-m', 'synthetic')):
            subprocess.run(['git', *arguments], cwd=repo, env=dict(os.environ, **ENV), check=True, capture_output=True)
        return repo


class SyntheticRepositoryTests(Base):
    GOOD = {'README.md': 'synthetic\n', 'super_agent/__init__.py': '', 'super_agent/module.py': 'X = 1\n',
            'super_agent/test_module.py': 'raise SystemExit\n', 'tests/test_x.py': 'raise SystemExit\n',
            'tools/run_ci_tests.py': 'harness\n', 'tools/tool.py': 'print(1)\n', 'archive/notes.md': 'not shipped\n',
            'docs/secret-handling.md': 'documentation may name secrets\n',
            'knowledge/customer-data/README.md': 'structure only\n', 'knowledge/customer-data/schema.json': '{}\n'}

    def build(self, repo, name='out'):
        return build_release.build('HEAD', self.base / name, repository=repo)

    def test_the_same_commit_gives_the_same_bytes_and_only_shipped_files(self):
        repo = self.repo(self.GOOD)
        first, second = self.build(repo, 'one'), self.build(repo, 'two')
        self.assertEqual(first['archive_sha256'], second['archive_sha256'])
        archive = self.base / 'one' / first['archive']
        self.assertEqual((self.base / 'one' / first['archive']).read_bytes(), (self.base / 'two' / second['archive']).read_bytes())
        release = build_release.verify(archive)
        self.assertEqual(sorted(item['path'] for item in release['files']),
                         ['README.md', 'docs/secret-handling.md', 'knowledge/customer-data/README.md',
                          'knowledge/customer-data/schema.json', 'super_agent/__init__.py', 'super_agent/module.py', 'tools/tool.py'])
        commit = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=repo, capture_output=True, text=True).stdout.strip()
        self.assertEqual((release['commit'], first['commit']), (commit, commit))
        with tarfile.open(archive) as tar:
            self.assertTrue(all(m.uid == 0 and m.gid == 0 and m.mtime == release['commit_time'] for m in tar.getmembers()))
        with open(archive, 'rb') as stream:
            self.assertEqual(stream.read(10)[4:8], b'\0\0\0\0')   # gzip header time is 0

    def test_a_release_file_is_never_overwritten(self):
        repo = self.repo(self.GOOD)
        self.build(repo)
        with self.assertRaises(build_release.ReleaseError):
            self.build(repo)

    def test_data_state_secrets_links_and_customer_files_refuse_the_build(self):
        cases = {'a database': {'super_agent/catalog.sqlite': 'x'}, 'a journal': {'deploy/hub.db-wal': 'x'},
                 'a control document': {'deploy/control.json': '{}'}, 'a lock': {'tools/collection.lock': ''},
                 'a log': {'docs/run.log': 'x'}, 'a key': {'config/server.pem': 'x'}, 'an env file': {'deploy/.env': 'A=1'},
                 'a receipt': {'runtimes/receipts/r1.json': '{}'}, 'a Hermes secret': {'deploy/hermes-app-secret': 'x'},
                 'customer data': {'knowledge/customer-data/acme.json': '{}'}, 'a pairing file': {'config/owner-pairing.json': '{}'}}
        for name, extra in cases.items():
            with self.subTest(case=name):
                repo = self.repo(dict(self.GOOD, **extra))
                with self.assertRaises(build_release.ReleaseError) as refused:
                    self.build(repo)
                self.assertIn(next(iter(extra)), str(refused.exception))
                self.assertFalse((self.base / 'out').exists() and any((self.base / 'out').iterdir()))
                subprocess.run(['rm', '-rf', str(self.base / 'repo'), str(self.base / 'out')], check=True)
        repo = self.repo(self.GOOD, links=[('super_agent/link.py', 'module.py')])
        with self.assertRaises(build_release.ReleaseError):
            self.build(repo)

    def test_verify_detects_a_changed_extra_or_missing_file_and_a_wrong_sidecar(self):
        repo = self.repo(self.GOOD)
        sidecar = self.build(repo)
        archive = self.base / 'out' / sidecar['archive']
        _, members = build_release._members(archive)

        def rewrite(change):
            files = dict(members)
            change(files)
            buffer = io.BytesIO()
            with tarfile.open(fileobj=buffer, mode='w') as tar:
                for path, data in sorted(files.items()):
                    info = tarfile.TarInfo(sidecar['name'] + '/' + path)
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))
            target = self.base / ('tampered-%d.tar.gz' % id(change))
            target.write_bytes(gzip.compress(buffer.getvalue()))
            return target
        for name, change in (('changed', lambda f: f.__setitem__('super_agent/module.py', b'X = 2\n')),
                             ('extra', lambda f: f.__setitem__('super_agent/extra.py', b'')),
                             ('missing', lambda f: f.pop('tools/tool.py'))):
            with self.subTest(tamper=name), self.assertRaises(build_release.ReleaseError):
                build_release.verify(rewrite(change))
        archive.write_bytes(archive.read_bytes() + b'\0')   # the archive no longer matches its sidecar
        with self.assertRaises((build_release.ReleaseError, OSError, EOFError, tarfile.TarError)):
            build_release.verify(archive)


class ThisRepositoryTests(Base):
    def test_head_builds_verifies_and_passes_the_offline_smoke_test(self):
        sidecar = build_release.build('HEAD', self.base / 'out')
        archive = self.base / 'out' / sidecar['archive']
        release = build_release.verify(archive)
        paths = {item['path'] for item in release['files']}
        self.assertFalse({p for p in paths if p.startswith(('tests/', 'archive/', '.github/')) or Path(p).name.startswith('test_')})
        self.assertNotIn('tools/run_ci_tests.py', paths)
        self.assertIn('super_agent/local_backend.py', paths)
        self.assertIn('super_agent/planning_hold.py', paths)
        self.assertNotIn('super_agent/hermes_service.py', paths)
        if sys.version_info[:2] != build_release.PYTHON:
            self.skipTest('the smoke test runs on Python %d.%d' % build_release.PYTHON)
        passed = build_release.smoke(archive)
        self.assertIn('local_backend --help', passed)
        self.assertIn('a missing control is invalid', passed)
        self.assertIn('network refused', passed)
        self.assertIn('import graph --check', passed)

    def test_the_command_line_reports_and_fails_closed(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(build_release.main(['build', '--ref', 'HEAD', '--output', str(self.base / 'cli')]), 0)
        sidecar = json.loads(out.getvalue())
        self.assertIn('not deployed', sidecar['status'])
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(build_release.main(['build', '--ref', 'HEAD', '--output', str(self.base / 'cli')]), 1)
            self.assertEqual(build_release.main(['verify', '--archive', str(self.base / 'missing.tar.gz')]), 1)


if __name__ == '__main__':
    unittest.main()
