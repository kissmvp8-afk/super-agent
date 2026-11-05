from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from super_agent.repositories import RepositoryBinding
from super_agent.workspaces import WorkspaceError, WorkspaceManager


@unittest.skipUnless(Path('/usr/bin/git').is_file() and Path('/proc/self/fd').is_dir(),
                     'workspace implementation currently supports Linux with /usr/bin/git')
class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.manager = WorkspaceManager(self.base)
        self.binding = RepositoryBinding('request-1', 'example-org', 'new-app',
                                         'operation-1', 'ready', '123',
                                         'https://github.com/example-org/new-app')

    def prepare(self, binding=None, task_id='task-1'):
        return self.manager.prepare(binding or self.binding, task_id=task_id)

    def test_initialization_and_idempotence_preserve_work(self):
        first = self.prepare()
        self.assertTrue(first.created)
        self.assertEqual(first.path.parent, self.base)
        (first.path / 'work.txt').write_text('keep me')
        second = self.prepare()
        self.assertFalse(second.created)
        self.assertEqual(first.path, second.path)
        self.assertEqual((second.path / 'work.txt').read_text(), 'keep me')
        config = (first.path / '.git/config').read_text()
        self.assertIn('url = https://github.com/example-org/new-app\n', config)
        self.assertIn('hooksPath = /dev/null', config)
        self.assertIn('allow = never', config)
        self.assertFalse((first.path / '.git/hooks').exists())
        self.assertEqual((first.path / '.git/HEAD').read_text(), 'ref: refs/heads/main\n')

    def test_different_tasks_and_repositories_are_isolated(self):
        first = self.prepare()
        second = self.prepare(task_id='task-2')
        third = self.prepare(replace(self.binding, repository_id='456'))
        self.assertEqual(len({first.path, second.path, third.path}), 3)

    def test_identity_changes_collide(self):
        self.prepare()
        for values in [dict(request_id='other'), dict(operation_id='different'),
                       dict(name='other', url='https://github.com/example-org/other')]:
            with self.subTest(values=values), self.assertRaises(WorkspaceError):
                self.prepare(replace(self.binding, **values))

    def test_unmarked_existing_directory_not_adopted(self):
        first = self.prepare()
        (first.path / '.super-agent-workspace.json').unlink()
        with self.assertRaises(WorkspaceError):
            self.prepare()
        self.assertTrue((first.path / '.git').exists())

    def test_ready_and_valid_id_required_even_with_matching_marker(self):
        self.prepare()
        for values in [dict(status='unknown'), dict(repository_id='0'),
                       dict(repository_id='../escape'), dict(repository_id=True),
                       dict(url='https://token@github.com/example-org/new-app'),
                       dict(owner='../bad'), dict(name='x\n[include]'),
                       dict(operation_id='../bad')]:
            with self.subTest(values=values), self.assertRaises(WorkspaceError):
                self.prepare(replace(self.binding, **values))

    def test_bad_task_ids_do_not_create_paths(self):
        for task in ['../escape', '/tmp/path', '-argument', 'a\ninclude', '', 'a/b']:
            with self.subTest(task=task), self.assertRaises(WorkspaceError):
                self.prepare(task_id=task)
        self.assertEqual(list(self.base.iterdir()), [])

    def test_base_must_exist_absolute_and_not_symlinked(self):
        (self.base / 'real').mkdir()
        (self.base / 'alias').symlink_to(self.base / 'real', target_is_directory=True)
        for value in ['relative', self.base / 'missing', self.base / 'alias',
                      self.base / 'real' / '..', '/']:
            with self.subTest(value=value), self.assertRaises(WorkspaceError):
                WorkspaceManager(value)

    def test_workspace_symlink_rejected(self):
        first = self.prepare()
        target = self.base / 'target'
        first.path.rename(target)
        first.path.symlink_to(target, target_is_directory=True)
        with self.assertRaises(WorkspaceError):
            self.prepare()
        self.assertTrue((target / '.git/config').exists())

    def test_git_symlinks_and_hardlinks_rejected(self):
        first = self.prepare()
        config = first.path / '.git/config'
        saved = self.base / 'saved'
        config.rename(saved)
        config.symlink_to(saved)
        with self.assertRaises(WorkspaceError):
            self.prepare()
        config.unlink()
        os.link(saved, config)
        with self.assertRaises(WorkspaceError):
            self.prepare()

    def test_regular_git_redirection_metadata_rejected(self):
        first = self.prepare()
        git = first.path / '.git'
        for relative in ('commondir', 'gitdir', 'config.worktree',
                         'objects/info/alternates', 'objects/info/http-alternates',
                         'worktrees', 'modules', 'remotes', 'branches'):
            with self.subTest(relative=relative):
                redirect = git / relative
                redirect.parent.mkdir(parents=True, exist_ok=True)
                redirect.write_text('/outside/workspace\n')
                with patch('super_agent.workspaces.subprocess.run') as run:
                    with self.assertRaises(WorkspaceError):
                        self.prepare()
                    run.assert_not_called()
                self.assertEqual(redirect.read_text(), '/outside/workspace\n')
                redirect.unlink()
        self.assertFalse(self.prepare().created)

    def test_git_redirection_directories_also_rejected(self):
        first = self.prepare()
        for relative in ('worktrees', 'modules', 'remotes', 'branches'):
            with self.subTest(relative=relative):
                redirect = first.path / '.git' / relative
                redirect.mkdir()
                with self.assertRaises(WorkspaceError):
                    self.prepare()
                redirect.rmdir()

    def test_modified_config_rejected_without_running_git(self):
        first = self.prepare()
        with (first.path / '.git/config').open('a') as output:
            output.write('[include]\npath = /tmp/unsafe\n')
        with patch('super_agent.workspaces.subprocess.run') as run:
            with self.assertRaises(WorkspaceError):
                self.prepare()
            run.assert_not_called()

    def test_subprocess_has_clean_environment_and_no_shell_or_network(self):
        real_run = subprocess.run
        calls = []
        def capture(command, **kwargs):
            calls.append((command, kwargs))
            return real_run(command, **kwargs)
        with patch.dict(os.environ, {'GIT_CONFIG_COUNT': '1',
                                     'GIT_CONFIG_KEY_0': 'init.templateDir',
                                     'GIT_CONFIG_VALUE_0': '/does/not/exist',
                                     'GIT_DIR': '/does/not/exist',
                                     'GITHUB_TOKEN': 'synthetic-test-value',
                                     'LD_PRELOAD': '/does/not/exist'}), \
                patch('super_agent.workspaces.subprocess.run', side_effect=capture):
            self.prepare()
        self.assertEqual(len(calls), 1)
        command, kwargs = calls[0]
        self.assertEqual(command[0], '/usr/bin/git')
        self.assertIn('init', command)
        self.assertIn('--template=', command)
        self.assertFalse(kwargs['shell'])
        for key in ['GITHUB_TOKEN', 'GIT_DIR', 'GIT_CONFIG_KEY_0', 'LD_PRELOAD']:
            self.assertNotIn(key, kwargs['env'])
        self.assertEqual(kwargs['env']['GIT_CONFIG_GLOBAL'], '/dev/null')
        self.assertEqual(kwargs['env']['GIT_CONFIG_NOSYSTEM'], '1')

    def test_concurrent_calls_initialize_only_once(self):
        with ThreadPoolExecutor(max_workers=6) as pool:
            workspaces = list(pool.map(lambda _: self.prepare(), range(12)))
        self.assertEqual(sum(item.created for item in workspaces), 1)
        self.assertEqual(len({item.path for item in workspaces}), 1)

    def test_base_symlink_replacement_rejected_after_manager_creation(self):
        base = self.base / 'base'
        base.mkdir()
        manager = WorkspaceManager(base)
        moved = self.base / 'moved'
        base.rename(moved)
        base.symlink_to(moved, target_is_directory=True)
        with self.assertRaises(WorkspaceError):
            manager.prepare(self.binding, task_id='task-1')
        self.assertEqual(list(moved.iterdir()), [])

    def test_marker_alone_does_not_authorize_or_validate_workspace(self):
        first = self.prepare()
        (first.path / '.git/HEAD').unlink()
        with self.assertRaises(WorkspaceError):
            self.prepare()
        with self.assertRaises(WorkspaceError):
            self.prepare(replace(self.binding, status='blocked'))

    def test_failed_initialization_is_preserved_not_retried(self):
        with patch('super_agent.workspaces.subprocess.run', side_effect=subprocess.TimeoutExpired('git', 30)):
            with self.assertRaises(WorkspaceError):
                self.prepare()
        self.assertEqual(len(list(self.base.iterdir())), 1)
        with patch('super_agent.workspaces.subprocess.run') as run:
            with self.assertRaises(WorkspaceError):
                self.prepare()
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
