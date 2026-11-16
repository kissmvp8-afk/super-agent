"""tools/release_provenance.py on a throwaway git repository (synthetic files only)."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import release_provenance  # noqa: E402

ENV = {'GIT_AUTHOR_NAME': 'synthetic', 'GIT_AUTHOR_EMAIL': 'synthetic@example.invalid', 'GIT_COMMITTER_NAME': 'synthetic',
       'GIT_COMMITTER_EMAIL': 'synthetic@example.invalid', 'GIT_CONFIG_NOSYSTEM': '1', 'HOME': '/nonexistent'}


class ProvenanceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        self.git('init', '-q', '-b', 'main')
        self.commits = []
        for version in ('one', 'two'):
            (self.repo / 'a.py').write_text('a ' + version + '\n')
            (self.repo / 'b.py').write_text('b stays\n')
            self.git('add', '-A')
            self.git('commit', '-q', '-m', version)
            self.commits.append(self.git('rev-parse', 'HEAD').strip())
        old = os.getcwd()
        os.chdir(self.repo)
        self.addCleanup(os.chdir, old)

    def git(self, *arguments):
        return subprocess.run(['git', *arguments], cwd=self.repo, env=dict(os.environ, **ENV), capture_output=True, text=True,
                              check=True).stdout

    def run_tool(self, manifest):
        path = self.repo.parent / ('manifest-%d.json' % id(manifest))
        path.write_text(json.dumps(manifest))
        self.addCleanup(path.unlink)
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = release_provenance.main(['--manifest', str(path)])
        return code, (json.loads(out.getvalue()) if code == 0 else None)

    @staticmethod
    def digest(text):
        return hashlib.sha256(text.encode()).hexdigest()

    def test_a_full_match_names_the_commit_and_its_tree(self):
        code, report = self.run_tool({'a.py': self.digest('a one\n'), 'b.py': self.digest('b stays\n')})
        self.assertEqual(code, 0)
        tree = self.git('rev-parse', self.commits[0] + '^{tree}').strip()
        self.assertEqual(report['full_matches'], [{'commit': self.commits[0], 'tree': tree}])
        self.assertEqual(report['files'], 2)

    def test_no_full_match_reports_the_closest_and_what_differs(self):
        code, report = self.run_tool({'a.py': self.digest('a three\n'), 'b.py': self.digest('b stays\n'),
                                      'missing.py': self.digest('x')})
        self.assertEqual(code, 0)
        self.assertEqual(report['full_matches'], [])
        self.assertEqual({row['commit'] for row in report['closest']}, set(self.commits))
        self.assertTrue(all(row['identical'] == 1 and row['different_or_missing'] == ['a.py', 'missing.py']
                            for row in report['closest']))

    def test_a_malformed_manifest_is_refused(self):
        for manifest in ({}, {'a.py': 'short'}, ['a.py']):
            with self.subTest(manifest=manifest):
                self.assertEqual(self.run_tool(manifest)[0], 2)


if __name__ == '__main__':
    unittest.main()
