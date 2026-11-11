import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from tools import compare_inventory, server_inventory

REPOSITORY = Path(__file__).resolve().parent.parent
SECRET = 'do-not-leak-this-value-9f3c1b7e'


def _entries(manifest):
    return {entry['path']: entry for entry in manifest['files']}


class RedactionTests(unittest.TestCase):
    def test_secret_and_configuration_names_are_withheld_even_for_source(self):
        for name in ('.env', 'prod.env', 'roles.json', 'pairing.json', 'app_secret.txt',
                     'api-key.txt', 'hermes.token', 'server.pem', 'id_ed25519', '.netrc',
                     'ROLES.JSON', 'credentials.ts', 'config.json', 'athena_config.py',
                     'role-credentials.json', 'settings.py'):
            self.assertTrue(server_inventory.is_secret_name(name), name)
        for name in ('planning_identity.py', 'rules.json', 'README.md', 'approved.json',
                     'environment.txt', 'monkey.txt', 'keyboard.json', 'reconfigure.py'):
            self.assertFalse(server_inventory.is_secret_name(name), name)

    def test_database_names_include_companion_files(self):
        for name in ('inbox.sqlite3', 'hub.db', 'hub.db-wal', 'x.sqlite3-shm', 'A.SQLITE-journal'):
            self.assertTrue(server_inventory.is_database_name(name), name)
        self.assertFalse(server_inventory.is_database_name('dbtools.py'))

    def test_arguments_keep_program_identity_and_drop_every_value(self):
        redacted = server_inventory.redact_arguments([
            '/usr/bin/python3', '-m', 'super_agent.athena_planning_entry', '--control-dir',
            '/srv/athena/control', '--serve', 'LARK_APP_SECRET=' + SECRET, '--token', 'abc123',
            'shortpw', 'has space', '--key=' + SECRET, '/srv/app/run.py', '/srv/app/app-secret',
            'relative/path.py'])
        self.assertEqual(redacted, [
            '/usr/bin/python3', '-m', 'super_agent.athena_planning_entry', '--control-dir',
            '/srv/athena/control', '--serve', '<redacted>=<redacted>', '--token', '<redacted>',
            '<redacted>', '<redacted>', '--key=<redacted>', '<redacted>', '<redacted>',
            '<redacted>'])
        self.assertNotIn(SECRET, json.dumps(redacted))

    def test_value_of_a_credential_option_is_hidden_whatever_it_looks_like(self):
        for value in ('/FAKEabc123', '--looks-like-an-option', '--FAKEabc123=tail', '-x', 'short', '/srv/app/real-path'):
            for option in ('--token', '--api-key', '--password', '--secret'):
                with self.subTest(option=option, value=value):
                    self.assertEqual(server_inventory.redact_arguments(['/usr/bin/worker', option, value]),
                                     ['/usr/bin/worker', option, '<redacted>'])

    def test_paths_are_kept_only_where_their_meaning_is_known(self):
        self.assertEqual(server_inventory.redact_arguments(
            ['/srv/venv/bin/python', '/srv/heracles/service.py', '--control-dir', '/srv/athena/control',
             '--unknown', '/srv/maybe/secret-looking']),
            ['/srv/venv/bin/python', '/srv/heracles/service.py', '--control-dir', '/srv/athena/control',
             '--unknown', '<redacted>'])

    def test_module_name_is_kept_only_directly_after_dash_m(self):
        self.assertEqual(server_inventory.redact_arguments(['python3', 'positional.word', '-m', 'pkg.mod', 'pkg.mod']),
                         ['python3', '<redacted>', '-m', 'pkg.mod', '<redacted>'])

    def test_remote_url_user_information_is_removed(self):
        self.assertEqual(server_inventory.redact_url('https://user:' + SECRET + '@github.com/a/b.git?x=1'),
                         'https://<redacted>@github.com/a/b.git')
        self.assertEqual(server_inventory.redact_url('https://github.com/a/b'), 'https://github.com/a/b')


class UnitTests(unittest.TestCase):
    SHOW = ('Id=athena-planning.service\nLoadState=loaded\nActiveState=active\nSubState=running\n'
            'UnitFileState=enabled\nMainPID=4242\nNRestarts=0\nRestart=on-failure\n'
            'FragmentPath=/etc/systemd/system/athena-planning.service\nWorkingDirectory=/srv/athena/current\n'
            'User=agent\n'
            'ExecStart={ path=/srv/venv/bin/python ; argv[]=/srv/venv/bin/python -m super_agent.athena_planning_entry '
            '--control-dir /srv/athena/control --serve hunter2 --secret=' + SECRET + ' ; ignore_errors=no ; pid=4242 }\n'
            'EnvironmentFiles=/etc/athena/athena.env (ignore_errors=no)\n'
            'Environment=LARK_APP_SECRET=' + SECRET + '\n')

    def _fake_run(self, arguments, timeout=15):
        self.calls.append(arguments)
        if '--user' in arguments:
            return None
        if 'show' in arguments and arguments[arguments.index('show') + 1] == 'athena-planning.service':
            return self.SHOW
        if 'show' in arguments:
            return 'Id=%s\nLoadState=not-found\nActiveState=inactive\n' % arguments[arguments.index('show') + 1]
        if 'list-timers' in arguments:
            return 'Mon 2026-11-16 03:00:00 UTC  6 days  -  -  resource-weekly.timer  resource-weekly.service\n'
        return None

    def _collect(self, function, *arguments):
        from unittest import mock
        self.calls = []
        with mock.patch.object(server_inventory, '_run', self._fake_run):
            return function(*arguments)

    def test_only_named_units_are_described_with_values_removed(self):
        units = self._collect(server_inventory.collect_units,
                              ['athena-planning.service', 'absent.service', 'bad name; rm -rf'])
        planning, absent, invalid = units
        self.assertEqual(planning['ExecStart'], [
            '/srv/venv/bin/python', '-m', 'super_agent.athena_planning_entry', '--control-dir',
            '/srv/athena/control', '--serve', '<redacted>', '--secret=<redacted>'])
        self.assertEqual(planning['EnvironmentFiles'], ['/etc/athena/athena.env'])
        self.assertEqual((planning['ActiveState'], planning['NRestarts']), ('active', '0'))
        self.assertNotIn('Environment', planning)
        self.assertEqual(absent['LoadState'], 'not-found')
        self.assertEqual(invalid, {'Id': '<redacted>', 'error': 'invalid_unit_name'})
        self.assertNotIn(SECRET, json.dumps(units))
        self.assertNotIn('hunter2', json.dumps(units))
        # Only "show" for the named units is issued, and Environment= is never requested.
        for call in self.calls:
            self.assertEqual(call[0], 'systemctl')
            self.assertIn('show', call)
            self.assertIn(call[call.index('show') + 1], ('athena-planning.service', 'absent.service'))
            self.assertFalse(any(part == 'Environment' or ',Environment,' in part
                                 or part.endswith(',Environment') for part in call), call)

    def test_timers_are_schedule_lines_only(self):
        timers = self._collect(server_inventory.collect_timers)
        self.assertEqual(len(timers['system']), 1)
        self.assertIsNone(timers['user'])

    def test_nothing_about_the_system_is_collected_unless_named(self):
        inventory = self._collect(server_inventory.build_inventory, [])
        self.assertEqual(self.calls, [])
        for section in ('units', 'timers', 'listeners', 'processes', 'schedules', 'services'):
            self.assertNotIn(section, inventory)


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name) / 'release'
        (self.root / 'pkg').mkdir(parents=True)
        (self.root / 'pkg' / 'module.py').write_bytes(b'print(1)\n')
        (self.root / 'pkg' / 'credentials.py').write_text('TOKEN = "' + SECRET + '"')
        (self.root / '.env').write_text('APP_SECRET=' + SECRET)
        (self.root / 'roles.json').write_text(json.dumps({'token': SECRET}))
        (self.root / 'service.log').write_text('started with ' + SECRET)
        for name in ('credentials', 'secrets', 'config'):
            (self.root / name).mkdir()
            (self.root / name / 'session.py').write_text('value = "' + SECRET + '"')
        (self.root / 'manifest.json').write_text(json.dumps({'runtime': SECRET}))
        (self.root / 'big.py').write_bytes(b'#' * 4096)
        for name in ('__pycache__', 'state', 'quarantine', 'hub'):
            (self.root / name).mkdir()
            (self.root / name / 'inside.py').write_text('x = "' + SECRET + '"')
        os.symlink('pkg', self.root / 'current')
        os.symlink('/etc/hostname', self.root / 'pkg' / 'outside')
        database = sqlite3.connect(self.root / 'ledger.sqlite3')
        database.execute('CREATE TABLE decisions (value TEXT)')
        database.execute('INSERT INTO decisions VALUES (?)', (SECRET,))
        database.commit()
        database.close()

    def tearDown(self):
        self.directory.cleanup()

    def _snapshot(self):
        return {path.relative_to(self.root).as_posix(): (path.lstat().st_mtime_ns, path.lstat().st_size)
                for path in self.root.rglob('*')}

    def test_only_allowlisted_source_files_are_hashed(self):
        entries = _entries(server_inventory.collect_root(self.root, max_hash_bytes=1024))
        self.assertEqual(entries['pkg/module.py']['sha256'], hashlib.sha256(b'print(1)\n').hexdigest())
        expected = {'.env': 'secret_like_name', 'roles.json': 'secret_like_name',
                    'pkg/credentials.py': 'secret_like_name', 'ledger.sqlite3': 'database',
                    'service.log': 'suffix_not_allowlisted', 'manifest.json': 'suffix_not_allowlisted',
                    'big.py': 'too_large'}
        for name, reason in expected.items():
            self.assertEqual(entries[name]['sha256_withheld'], reason, name)
            self.assertNotIn('sha256', entries[name])
        self.assertEqual([name for name, entry in entries.items() if 'sha256' in entry], ['pkg/module.py'])

    def test_files_inside_a_sensitive_directory_are_neither_listed_nor_hashed(self):
        entries = _entries(server_inventory.collect_root(self.root))
        self.assertEqual([name for name in entries if name.split('/')[0] in ('credentials', 'secrets', 'config')], [])

    def test_sensitive_roots_and_their_aliases_are_not_opened(self):
        from unittest.mock import patch
        alias = self.root / 'alias'
        alias.symlink_to(self.root / 'credentials')
        for root in (self.root / 'credentials', self.root / 'state', alias):
            with patch.object(server_inventory, '_sha256', side_effect=AssertionError('must not hash')):
                result = server_inventory.collect_root(root)
            self.assertEqual(result['files'], [])
            self.assertEqual(result['error'], 'sensitive_root')

    def test_hard_link_with_an_innocent_name_is_never_hashed(self):
        os.link(self.root / 'credentials' / 'session.py', self.root / 'ordinary.py')
        entries = _entries(server_inventory.collect_root(self.root))
        self.assertEqual(entries['ordinary.py']['sha256_withheld'], 'multiple_links')

    def test_git_probe_never_runs_a_repository_configured_command(self):
        marker = Path(self.directory.name) / 'EXECUTED'
        hook = Path(self.directory.name) / 'fake-fsmonitor'
        hook.write_text('#!/bin/sh\ntouch "' + str(marker) + '"\nprintf "v1\\000"\n')
        hook.chmod(0o700)
        repository = self.root / 'checkout'
        repository.mkdir()
        (repository / 'a.py').write_text('a = 1\n')
        subprocess.run(['git', 'init', '-q', str(repository)], check=True)
        subprocess.run(['git', '-C', str(repository), 'config', 'core.fsmonitor', str(hook)], check=True)
        subprocess.run(['git', '-C', str(repository), 'remote', 'add', 'origin',
                        'https://user:' + SECRET + '@example.invalid/x.git'], check=True)
        manifest = server_inventory.collect_root(repository)
        self.assertFalse(marker.exists(), 'inventory ran the repository fsmonitor command')
        self.assertEqual(manifest['git']['remotes'], {'origin': 'https://<redacted>@example.invalid/x.git'})
        self.assertNotIn(SECRET, json.dumps(manifest))
        self.assertNotIn('changed_or_untracked', manifest['git'])

    def test_hash_suffix_list_can_be_replaced(self):
        entries = _entries(server_inventory.collect_root(self.root, hash_suffixes=('.json',)))
        self.assertIn('sha256', entries['manifest.json'])
        self.assertEqual(entries['roles.json']['sha256_withheld'], 'secret_like_name')
        self.assertEqual(entries['pkg/module.py']['sha256_withheld'], 'suffix_not_allowlisted')

    def test_runtime_directories_and_symlinks_are_never_entered(self):
        manifest = server_inventory.collect_root(self.root)
        entries = _entries(manifest)
        self.assertEqual(entries['current'], {**entries['current'], 'kind': 'symlink', 'target': 'pkg'})
        self.assertEqual(entries['pkg/outside']['kind'], 'symlink')
        self.assertNotIn('sha256', entries['pkg/outside'])
        self.assertNotIn('current/module.py', entries)
        self.assertEqual(manifest['skipped_directories'],
                         ['__pycache__', 'config', 'credentials', 'hub', 'quarantine', 'secrets', 'state'])
        self.assertFalse([name for name in entries if name.endswith('inside.py')])

    def test_collection_changes_nothing_and_leaks_no_secret(self):
        before = self._snapshot()
        document = json.dumps(server_inventory.build_inventory([self.root], hash_suffixes=('.py', '.json', '.log')))
        self.assertEqual(before, self._snapshot())
        self.assertNotIn(SECRET, document)

    def test_missing_root_is_reported_not_raised(self):
        manifest = server_inventory.collect_root(self.root / 'absent')
        self.assertEqual(manifest['error'], 'missing_or_unreadable')
        self.assertEqual(manifest['files'], [])

    def test_command_line_writes_json_and_never_overwrites(self):
        output = Path(self.directory.name) / 'inventory.json'
        command = [sys.executable, str(REPOSITORY / 'tools' / 'server_inventory.py'),
                   '--root', str(self.root), '--output', str(output)]
        first = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        text = output.read_text(encoding='utf-8')
        self.assertNotIn(SECRET, text)
        document = json.loads(text)
        self.assertEqual(document['schema_version'], 1)
        self.assertEqual(sorted(set(document) & {'units', 'timers', 'listeners'}), [])
        second = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(second.returncode, 2)
        self.assertEqual(output.read_text(encoding='utf-8'), text)

    def test_command_line_requires_something_named(self):
        done = subprocess.run([sys.executable, str(REPOSITORY / 'tools' / 'server_inventory.py')],
                              capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        bad = subprocess.run([sys.executable, str(REPOSITORY / 'tools' / 'server_inventory.py'),
                              '--root', str(self.root), '--hash-suffix', 'env'], capture_output=True, text=True)
        self.assertEqual(bad.returncode, 2)


class CompareTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        base = Path(self.directory.name)
        self.repository = base / 'repository'
        (self.repository / 'super_agent').mkdir(parents=True)
        (self.repository / 'docs').mkdir()
        self._git('init', '-q', '-b', 'main')
        self._write({'super_agent/a.py': b'a = 1\n', 'super_agent/b.py': b'b = 1\n',
                     'super_agent/c.py': b'c = 1\n', 'docs/guide.md': b'guide\n'})
        self.first = self._commit('first')
        self._write({'super_agent/a.py': b'a = 2\n', 'super_agent/d.py': b'd = 1\n'})
        self.second = self._commit('second')
        self.server = base / 'server'

    def tearDown(self):
        self.directory.cleanup()

    def _git(self, *arguments):
        done = subprocess.run(
            ['git', '-C', str(self.repository), '-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
             '-c', 'commit.gpgsign=false', *arguments], capture_output=True, text=True, check=True)
        return done.stdout.strip()

    def _write(self, files, root=None):
        for name, data in files.items():
            path = (root or self.repository) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

    def _commit(self, message):
        self._git('add', '-A')
        self._git('commit', '-q', '-m', message)
        return self._git('rev-parse', 'HEAD')

    def _report(self, *refs):
        inventory = server_inventory.build_inventory([self.server], hash_suffixes=('.py', '.md'))
        return compare_inventory.compare(inventory, self.repository, refs)['roots'][0]

    def test_package_directory_is_aligned_and_classified(self):
        # The server holds only the package directory, at the first commit, with
        # one local edit, one renamed copy, one private file and one file missing.
        self._write({'a.py': b'a = 1\n', 'b.py': b'b = local edit\n', 'renamed.py': b'c = 1\n',
                     'roles.json': b'{}'}, self.server)
        root = self._report(self.first, self.second)
        first, second = root['refs']
        self.assertEqual(first['commit'], self.first)
        self.assertEqual(first['alignment'], {'strip_components': 0, 'ref_prefix': 'super_agent/'})
        self.assertEqual(first['counts'], {'identical': 1, 'modified': 1, 'server_only': 1,
                                           'ref_only': 1, 'unhashed': 1})
        self.assertEqual(first['identical'], [{'path': 'a.py', 'ref_path': 'super_agent/a.py'}])
        self.assertEqual(first['modified'], [{'path': 'b.py', 'ref_path': 'super_agent/b.py'}])
        self.assertEqual(first['server_only'], [{'path': 'renamed.py', 'moved_from': 'super_agent/c.py'}])
        self.assertEqual(first['ref_only'], [{'ref_path': 'super_agent/c.py'}])
        self.assertEqual(first['unhashed'], [{'path': 'roles.json', 'reason': 'secret_like_name'}])
        self.assertEqual(second['counts']['identical'], 0)
        self.assertEqual(root['closest_ref'], self.first)

    def test_full_checkout_matches_its_own_commit(self):
        self._write({'super_agent/a.py': b'a = 2\n', 'super_agent/b.py': b'b = 1\n',
                     'super_agent/c.py': b'c = 1\n', 'super_agent/d.py': b'd = 1\n',
                     'docs/guide.md': b'guide\n'}, self.server)
        root = self._report(self.first, 'main')
        self.assertEqual(root['closest_ref'], 'main')
        self.assertEqual(root['refs'][1]['counts'], {'identical': 5, 'modified': 0, 'server_only': 0,
                                                     'ref_only': 0, 'unhashed': 0})
        self.assertEqual(root['refs'][0]['counts']['modified'], 1)

    def test_wrapped_checkout_is_aligned_by_stripping_one_directory(self):
        self._write({'release-1/super_agent/a.py': b'a = 2\n',
                     'release-1/docs/guide.md': b'guide\n'}, self.server)
        item = self._report('main')['refs'][0]
        self.assertEqual(item['alignment'], {'strip_components': 1, 'ref_prefix': ''})
        self.assertEqual(item['counts']['identical'], 2)

    def test_unrelated_directory_has_no_closest_ref(self):
        self._write({'notes.py': b'unrelated\n'}, self.server)
        root = self._report('main')
        self.assertIsNone(root['closest_ref'])
        self.assertEqual(root['refs'][0]['counts']['server_only'], 1)

    def test_unknown_ref_and_bad_document_fail_cleanly(self):
        self._write({'a.py': b'a = 1\n'}, self.server)
        with self.assertRaises(compare_inventory.CompareError):
            self._report('no-such-ref')
        with self.assertRaises(compare_inventory.CompareError):
            compare_inventory.compare({'schema_version': 99}, self.repository, ['main'])

    def test_command_line_renders_text_report(self):
        self._write({'a.py': b'a = 1\n', 'b.py': b'changed\n'}, self.server)
        inventory = Path(self.directory.name) / 'inventory.json'
        inventory.write_text(json.dumps(server_inventory.build_inventory([self.server], hash_suffixes=('.py', '.md'))))
        done = subprocess.run(
            [sys.executable, str(REPOSITORY / 'tools' / 'compare_inventory.py'), str(inventory),
             '--repository', str(self.repository), '--ref', self.first], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('identical=1  modified=1', done.stdout)
        self.assertIn('modified    b.py', done.stdout)
        missing = subprocess.run(
            [sys.executable, str(REPOSITORY / 'tools' / 'compare_inventory.py'), str(inventory),
             '--repository', str(self.repository), '--ref', 'no-such-ref'], capture_output=True, text=True)
        self.assertEqual(missing.returncode, 2)
        self.assertNotIn('Traceback', missing.stderr)


if __name__ == '__main__':
    unittest.main()
