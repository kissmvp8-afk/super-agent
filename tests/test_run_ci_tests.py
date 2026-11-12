"""The CI runner must fail on failures, errors, unlisted skips and stale skip entries, and show skips."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
RUNNER = ROOT / 'tools/run_ci_tests.py'
SAMPLE = '''import unittest
class Sample(unittest.TestCase):
    def test_pass(self): pass
%s
'''


class RunnerTests(unittest.TestCase):
    def run_runner(self, extra, expected):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'test_sample.py').write_text(SAMPLE % extra)
            (root / 'expected.json').write_text(json.dumps(expected))
            summary = root / 'summary.md'
            done = subprocess.run([sys.executable, str(RUNNER), '--start-directory', str(root),
                                   '--expected', str(root / 'expected.json')], capture_output=True, text=True,
                                  env={'PATH': '/usr/bin:/bin', 'GITHUB_STEP_SUMMARY': str(summary)}, timeout=120)
            return done, summary.read_text() if summary.exists() else ''

    skip = "    @unittest.skip('why not')\n    def test_skipped(self): pass"
    entry = {'test': 'test_sample.Sample.test_skipped', 'reason': 'why not'}

    def test_all_pass_exits_zero_and_reports_counts(self):
        done, summary = self.run_runner('', [])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn('| 1 | 1 | 0 | 0 | 0 |', summary)

    def test_a_failure_blocks(self):
        done, _ = self.run_runner("    def test_fails(self): self.assertTrue(False)", [])
        self.assertEqual(done.returncode, 1)

    def test_an_error_blocks(self):
        done, _ = self.run_runner("    def test_errors(self): raise RuntimeError('boom')", [])
        self.assertEqual(done.returncode, 1)

    def test_a_module_that_cannot_be_imported_blocks(self):
        done, _ = self.run_runner("import definitely_not_installed_module", [])
        self.assertEqual(done.returncode, 1)

    def test_an_unlisted_skip_blocks_and_is_shown(self):
        done, summary = self.run_runner(self.skip, [])
        self.assertEqual(done.returncode, 1)
        self.assertIn('UNEXPECTED', summary)
        self.assertIn('test_sample.Sample.test_skipped', summary)

    def test_a_listed_skip_passes_and_is_shown_with_its_count(self):
        done, summary = self.run_runner(self.skip, [self.entry])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn('| 2 | 1 | 0 | 0 | 1 |', summary)
        self.assertIn('expected: why not', summary)

    def test_a_listed_skip_that_no_longer_skips_blocks(self):
        done, summary = self.run_runner('    def test_skipped(self): pass', [self.entry])
        self.assertEqual(done.returncode, 1)
        self.assertIn('no longer skip', summary)

    def test_the_repository_list_is_well_formed_and_names_real_tests(self):
        entries = json.loads((ROOT / 'ci/expected_skips.json').read_text())
        for entry in entries:
            self.assertEqual(set(entry), {'test', 'reason'})
            module, _, rest = entry['test'].rpartition('.')
            self.assertTrue((ROOT / (module.rsplit('.', 1)[0].replace('.', '/') + '.py')).is_file(), entry)


class WorkflowPinTests(unittest.TestCase):
    def test_every_action_in_every_workflow_is_pinned_to_a_full_commit_sha_with_a_version_comment(self):
        import re
        found = 0
        for workflow in sorted((ROOT / '.github/workflows').glob('*.y*ml')):
            for number, line in enumerate(workflow.read_text(encoding='utf-8').splitlines(), 1):
                match = re.match(r'\s*-?\s*uses:\s*(\S+)(.*)$', line)
                if not match:
                    continue
                found += 1
                reference, rest = match.groups()
                where = '%s:%d' % (workflow.name, number)
                if reference.startswith('./'):
                    continue
                self.assertRegex(reference, r'^[\w.-]+/[\w./-]+@[0-9a-f]{40}$', where)
                self.assertRegex(rest, r'^\s+#\s*v\d+(\.\d+){0,2}\s*$', where)
        self.assertGreaterEqual(found, 3)


if __name__ == '__main__':
    unittest.main()
