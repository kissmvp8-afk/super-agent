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
    def test_secret_like_names_are_withheld_but_source_is_not(self):
        for name in ('.env', 'prod.env', 'roles.json', 'pairing.json', 'app_secret.txt',
                     'api-key.txt', 'hermes.token', 'server.pem', 'id_ed25519', '.netrc',
                     'ROLES.JSON'):
            self.assertTrue(server_inventory.is_secret_name(name), name)
        for name in ('credentials.ts', 'planning_identity.py', 'rules.json', 'README.md',
                     'approved.json', 'environment.txt', 'monkey.txt', 'keyboard.json'):
            self.assertFalse(server_inventory.is_secret_name(name), name)

    def test_database_names_include_companion_files(self):
        for name in ('inbox.sqlite3', 'hub.db', 'hub.db-wal', 'x.sqlite3-shm', 'A.SQLITE-journal'):
            self.assertTrue(server_inventory.is_database_name(name), name)
        self.assertFalse(server_inventory.is_database_name('dbtools.py'))

    def test_arguments_keep_program_identity_and_drop_values(self):
        redacted = server_inventory.redact_arguments([
            '/usr/bin/python3', '-m', 'super_agent.lark_ws_runtime', 'LARK_APP_SECRET=' + SECRET,
            '--token', 'abcdefghijklmnopqrstuvwxyz0123456789', 'has space', '/srv/app/run.py'])
        self.assertEqual(redacted, [
            '/usr/bin/python3', '-m', 'super_agent.lark_ws_runtime', 'LARK_APP_SECRET=<redacted>',
            '--token', '<redacted>', '<redacted>', '/srv/app/run.py'])
        self.assertNotIn(SECRET, json.dumps(redacted))

    def test_remote_url_user_information_is_removed(self):
        self.assertEqual(server_inventory.redact_url('https://user:' + SECRET + '@github.com/a/b.git?x=1'),
                         'https://<redacted>@github.com/a/b.git')
        self.assertEqual(server_inventory.redact_url('https://github.com/a/b'), 'https://github.com/a/b')

    def test_crontab_keeps_schedule_and_drops_values_and_comments(self):
        lines = server_inventory.redact_crontab(
            '# note ' + SECRET + '\nAPI_TOKEN=' + SECRET + '\n'
            '17 3 * * 1 /srv/bin/weekly --key=' + SECRET + ' run\n@reboot /srv/bin/start\n')
        self.assertEqual(lines, ['API_TOKEN=<redacted>',
                                 '17 3 * * 1 /srv/bin/weekly --key=<redacted> run',
                                 '@reboot /srv/bin/start'])


class ServiceTests(unittest.TestCase):
    SHOW = ('Id=hermes-ws.service\nLoadState=loaded\nActiveState=active\nSubState=running\n'
            'UnitFileState=enabled\nMainPID=4242\nNRestarts=3\nRestart=on-failure\n'
            'FragmentPath=/etc/systemd/system/hermes-ws.service\nWorkingDirectory=/srv/hermes/current\n'
            'User=agent\n'
            'ExecStart={ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 -m super_agent.lark_ws_runtime '
            '--secret=' + SECRET + ' ; ignore_errors=no ; start_time=[n/a] ; pid=4242 }\n'
            'EnvironmentFiles=/etc/hermes/hermes.env (ignore_errors=no)\n'
            'Environment=LARK_APP_SECRET=' + SECRET + '\n')

    def _fake_run(self, arguments, timeout=15):
        self.calls.append(arguments)
        if '--user' in arguments:
            return None
        if 'list-units' in arguments:
            return ('hermes-ws.service loaded active running Hermes ingress\n'
                    'cron.service loaded active running Regular jobs\n')
        if 'list-unit-files' in arguments:
            return 'athena-planning.service disabled enabled\nssh.service enabled enabled\n'
        if 'list-timers' in arguments:
            return 'Mon 2026-11-16 03:00:00 UTC  6 days  -  -  resource-weekly.timer  resource-weekly.service\n'
        if 'show' in arguments:
            return self.SHOW.replace('hermes-ws', arguments[arguments.index('show') + 1][:-8])
        return None

    def test_units_are_selected_by_pattern_with_values_removed(self):
        import re
        from unittest import mock
        self.calls = []
        with mock.patch.object(server_inventory, '_run', self._fake_run):
            services = server_inventory.collect_services(re.compile(server_inventory.DEFAULT_PATTERN, re.I))
        self.assertEqual(services['user'], {'error': 'systemd_unavailable'})
        units = {unit['Id']: unit for unit in services['system']['matching_units']}
        self.assertEqual(sorted(units), ['athena-planning.service', 'hermes-ws.service'])
        hermes = units['hermes-ws.service']
        self.assertEqual(hermes['ExecStart'], ['/usr/bin/python3', '-m', 'super_agent.lark_ws_runtime',
                                               '--secret=<redacted>'])
        self.assertEqual(hermes['EnvironmentFiles'], ['/etc/hermes/hermes.env'])
        self.assertEqual((hermes['ActiveState'], hermes['NRestarts']), ('active', '3'))
        self.assertNotIn('Environment', hermes)
        self.assertEqual(len(services['system']['timers']), 1)
        self.assertNotIn(SECRET, json.dumps(services))
        # Only query verbs are ever issued, and Environment= is never requested.
        for call in self.calls:
            self.assertEqual(call[0], 'systemctl')
            self.assertTrue({'list-units', 'list-unit-files', 'list-timers', 'show'} & set(call), call)
            self.assertFalse(any(part == 'Environment' or ',Environment,' in part
                                 or part.endswith(',Environment') for part in call), call)


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name) / 'release'
        (self.root / 'pkg').mkdir(parents=True)
        (self.root / 'pkg' / 'module.py').write_bytes(b'print(1)\n')
        (self.root / '.env').write_text('APP_SECRET=' + SECRET)
        (self.root / 'roles.json').write_text(json.dumps({'token': SECRET}))
        (self.root / 'big.bin').write_bytes(b'x' * 2048)
        (self.root / '__pycache__').mkdir()
        (self.root / '__pycache__' / 'module.pyc').write_bytes(b'cache')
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

    def test_manifest_hashes_ordinary_files_only(self):
        entries = _entries(server_inventory.collect_root(self.root, max_hash_bytes=1024))
        self.assertEqual(entries['pkg/module.py']['sha256'], hashlib.sha256(b'print(1)\n').hexdigest())
        self.assertEqual(entries['.env']['sha256_withheld'], 'secret_like_name')
        self.assertEqual(entries['roles.json']['sha256_withheld'], 'secret_like_name')
        self.assertEqual(entries['ledger.sqlite3']['sha256_withheld'], 'database')
        self.assertEqual(entries['big.bin']['sha256_withheld'], 'too_large')
        for name in ('.env', 'roles.json', 'ledger.sqlite3', 'big.bin'):
            self.assertNotIn('sha256', entries[name])
        self.assertNotIn('schema', entries['ledger.sqlite3'])

    def test_symlinks_are_reported_and_never_followed(self):
        manifest = server_inventory.collect_root(self.root)
        entries = _entries(manifest)
        self.assertEqual(entries['current'], {**entries['current'], 'kind': 'symlink', 'target': 'pkg'})
        self.assertEqual(entries['pkg/outside']['kind'], 'symlink')
        self.assertNotIn('sha256', entries['pkg/outside'])
        self.assertNotIn('current/module.py', entries)
        self.assertEqual(manifest['skipped_directories'], ['__pycache__'])

    def test_collection_changes_nothing_and_leaks_no_secret(self):
        before = self._snapshot()
        document = json.dumps(server_inventory.build_inventory(
            [self.root], system=False, db_schema=True))
        self.assertEqual(before, self._snapshot())
        self.assertNotIn(SECRET, document)

    def test_database_schema_is_opt_in_and_has_counts_only(self):
        entries = _entries(server_inventory.collect_root(self.root, db_schema=True))
        self.assertEqual(entries['ledger.sqlite3']['schema'], {'tables': {'decisions': 1}})

    def test_missing_root_is_reported_not_raised(self):
        manifest = server_inventory.collect_root(self.root / 'absent')
        self.assertEqual(manifest['error'], 'missing_or_unreadable')
        self.assertEqual(manifest['files'], [])

    def test_command_line_writes_json_and_never_overwrites(self):
        output = Path(self.directory.name) / 'inventory.json'
        command = [sys.executable, str(REPOSITORY / 'tools' / 'server_inventory.py'),
                   '--root', str(self.root), '--skip-system', '--output', str(output)]
        first = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        text = output.read_text(encoding='utf-8')
        self.assertNotIn(SECRET, text)
        self.assertEqual(json.loads(text)['schema_version'], 1)
        self.assertNotIn('services', json.loads(text))
        second = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(second.returncode, 2)
        self.assertEqual(output.read_text(encoding='utf-8'), text)

    def test_system_sections_tolerate_missing_tools_and_stay_redacted(self):
        # Whatever this machine offers, collection must not raise or leak values.
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)',
                                  'inventory-probe', 'PASSWORD=' + SECRET])
        try:
            inventory = server_inventory.build_inventory([], pattern='inventory-probe')
        finally:
            child.kill()
            child.wait()
        self.assertNotIn(SECRET, json.dumps(inventory))
        for section in ('services', 'processes', 'schedules', 'listeners'):
            self.assertIn(section, inventory)
        matched = [item for item in inventory['processes'] if item['pid'] == child.pid]
        self.assertEqual(len(matched), 1)
        self.assertIn('PASSWORD=<redacted>', matched[0]['arguments'])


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
        inventory = server_inventory.build_inventory([self.server], system=False)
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
        self._write({'notes.txt': b'unrelated\n'}, self.server)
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
        inventory.write_text(json.dumps(server_inventory.build_inventory([self.server], system=False)))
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
