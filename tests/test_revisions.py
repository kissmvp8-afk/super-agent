import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from super_agent.revisions import RevisionError, inspect_revision, verify_revision


@unittest.skipUnless(shutil.which('git'), 'local Git is required')
class RevisionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / 'repository with spaces'
        self.repo.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.email', 'fake@example.invalid')
        self.git('config', 'user.name', 'Local Test')
        self.file = self.repo / 'example.txt'
        self.file.write_text('first\n')
        self.git('add', 'example.txt')
        self.git('commit', '-qm', 'first')
        self.sha = self.git('rev-parse', 'HEAD').strip()

    def git(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_TERMINAL_PROMPT='0')
        return subprocess.run(['git', '-C', str(self.repo), *args], check=True,
                              capture_output=True, text=True, env=env,
                              timeout=10).stdout

    def test_clean_commit_and_no_index_mutation(self):
        index = self.repo / '.git' / 'index'
        before = (index.read_bytes(), index.stat().st_mtime_ns)
        result = verify_revision(self.repo, self.sha)
        self.assertEqual(result.code_revision, self.sha)
        self.assertTrue(result.head_matches)
        self.assertTrue(result.clean_tracked)
        self.assertEqual(before, (index.read_bytes(), index.stat().st_mtime_ns))

    def test_untracked_files_excluded(self):
        (self.repo / 'untracked').write_text('not part of tracked tree')
        self.assertTrue(verify_revision(self.repo, self.sha).clean_tracked)

    def test_modified_staged_and_deleted_are_not_clean(self):
        self.file.write_text('changed\n')
        self.assertFalse(inspect_revision(self.repo, self.sha).clean_tracked)
        with self.assertRaises(RevisionError):
            verify_revision(self.repo, self.sha)
        self.git('add', 'example.txt')
        self.assertFalse(inspect_revision(self.repo, self.sha).clean_tracked)
        self.file.unlink()
        self.assertFalse(inspect_revision(self.repo, self.sha).clean_tracked)

    def test_other_commit_inspected_but_not_verified(self):
        self.file.write_text('second\n')
        self.git('commit', '-qam', 'second')
        result = inspect_revision(self.repo, self.sha)
        self.assertFalse(result.head_matches)
        self.assertTrue(result.clean_tracked)
        with self.assertRaisesRegex(RevisionError, 'HEAD'):
            verify_revision(self.repo, self.sha)

    def test_exact_full_hash_only(self):
        for value in [None, 4, '', 'HEAD', self.sha[:12], self.sha.upper(),
                      self.sha + '\n', '--help', self.sha + '^{commit}', 'g' * 40]:
            with self.subTest(value=value), self.assertRaises(RevisionError):
                inspect_revision(self.repo, value)
        with self.assertRaises(RevisionError):
            inspect_revision(self.repo, '0' * 40)
        with self.assertRaises(RevisionError):
            inspect_revision(self.repo, '0' * 64)

    def test_blob_tree_and_annotated_tag_not_commit(self):
        self.git('tag', '-am', 'tag', 'example')
        for expression in ['HEAD:example.txt', 'HEAD^{tree}', 'example']:
            sha = self.git('rev-parse', expression).strip()
            with self.subTest(expression=expression), self.assertRaisesRegex(RevisionError, 'commit'):
                inspect_revision(self.repo, sha)

    def test_root_nonrepo_missing_bare_and_unborn_rejected(self):
        nested = self.repo / 'nested'
        nested.mkdir()
        unborn = self.root / 'unborn'
        subprocess.run(['git', 'init', '-q', str(unborn)], check=True, timeout=10)
        bare = self.root / 'bare'
        subprocess.run(['git', 'init', '-q', '--bare', str(bare)], check=True, timeout=10)
        for path in [nested, self.root, self.root / 'missing', self.file, unborn, bare]:
            with self.subTest(path=path), self.assertRaises(RevisionError):
                inspect_revision(path, self.sha)

    def test_hook_and_fsmonitor_are_not_executed(self):
        marker = self.root / 'executed'
        script = self.root / 'hook'
        script.write_text('#!/bin/sh\ntouch "' + str(marker) + '"\n')
        script.chmod(0o700)
        self.git('config', 'core.fsmonitor', str(script))
        self.git('config', 'core.hooksPath', str(self.root))
        hook = self.root / 'post-index-change'
        shutil.copyfile(script, hook)
        hook.chmod(0o700)
        verify_revision(self.repo, self.sha)
        self.assertFalse(marker.exists())

    def test_clean_filters_refused_without_execution(self):
        marker = self.root / 'filter-executed'
        self.git('config', 'filter.danger.clean', 'touch "' + str(marker) + '"')
        with self.assertRaisesRegex(RevisionError, 'filters'):
            inspect_revision(self.repo, self.sha)
        self.assertFalse(marker.exists())

    def test_gitlink_is_refused_without_submodule_execution(self):
        self.git('update-index', '--add', '--cacheinfo', '160000,' + self.sha + ',sub')
        with self.assertRaisesRegex(RevisionError, 'submodule'):
            inspect_revision(self.repo, self.sha)

    def test_hidden_index_changes_are_refused(self):
        for flag, undo in [('--assume-unchanged', '--no-assume-unchanged'),
                           ('--skip-worktree', '--no-skip-worktree')]:
            self.git('update-index', flag, 'example.txt')
            self.file.write_text('hidden change\n')
            with self.assertRaisesRegex(RevisionError, 'index flags'):
                inspect_revision(self.repo, self.sha)
            self.git('update-index', undo, 'example.txt')
            self.file.write_text('first\n')

    def test_environment_cannot_redirect_repository(self):
        with patch.dict(os.environ, {'GIT_DIR': '/does/not/exist',
                                     'GIT_WORK_TREE': '/does/not/exist',
                                     'GIT_CONFIG_COUNT': '1',
                                     'GIT_CONFIG_KEY_0': 'core.fsmonitor',
                                     'GIT_CONFIG_VALUE_0': '/does/not/exist'}):
            self.assertTrue(verify_revision(self.repo, self.sha).head_matches)

    def test_timeout_and_missing_git_fail_closed(self):
        for exception in [subprocess.TimeoutExpired(['git'], 1), FileNotFoundError()]:
            with patch('super_agent.revisions.subprocess.run', side_effect=exception):
                with self.assertRaises(RevisionError):
                    inspect_revision(self.repo, self.sha)
        for timeout in [0, -1, float('nan'), float('inf'), True, '10']:
            with self.assertRaises(RevisionError):
                inspect_revision(self.repo, self.sha, timeout=timeout)

    def test_subprocess_safety_options(self):
        real_run = subprocess.run
        with patch('super_agent.revisions.subprocess.run', wraps=real_run) as run:
            verify_revision(self.repo, self.sha, timeout=3)
        for call in run.call_args_list:
            argv = call.args[0]
            self.assertIsInstance(argv, list)
            self.assertFalse(call.kwargs['shell'])
            self.assertEqual(call.kwargs['timeout'], 3)
            self.assertEqual(call.kwargs['stdin'], subprocess.DEVNULL)
            self.assertEqual(call.kwargs['env']['GIT_TERMINAL_PROMPT'], '0')
            self.assertEqual(call.kwargs['env']['GIT_NO_LAZY_FETCH'], '1')
            self.assertEqual(call.kwargs['env']['GIT_ALLOW_PROTOCOL'], '')
            self.assertIn('protocol.allow=never', argv)

    def test_sha256_repository(self):
        other = self.root / 'sha256'
        result = subprocess.run(['git', 'init', '-q', '--object-format=sha256', str(other)],
                                capture_output=True, timeout=10)
        if result.returncode:
            self.skipTest('Git lacks SHA-256 support')
        self.repo = other
        self.git('config', 'user.email', 'fake@example.invalid')
        self.git('config', 'user.name', 'Local Test')
        self.git('commit', '--allow-empty', '-qm', 'sha256')
        sha = self.git('rev-parse', 'HEAD').strip()
        self.assertEqual(len(sha), 64)
        self.assertTrue(verify_revision(other, sha).head_matches)


if __name__ == '__main__':
    unittest.main()
