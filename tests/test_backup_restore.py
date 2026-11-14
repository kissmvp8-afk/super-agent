"""tools/backup_restore.py on temporary data only (docs/ops-backup-restore.md)."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import backup_restore as br   # noqa: E402

NOW = datetime(2026, 11, 14, 12, 0, 0, tzinfo=timezone.utc)


class Base(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.dest = self.base / 'backups'
        self.dest.mkdir(mode=0o700)
        live = self.base / 'live'
        live.mkdir()
        self.db = live / 'hub.db'
        db = sqlite3.connect(self.db)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('CREATE TABLE t (x INTEGER)')
        db.executemany('INSERT INTO t VALUES (?)', [(i,) for i in range(500)])
        db.commit()
        self.live_db = db   # kept open: the backup must work while a writer holds the database
        self.addCleanup(db.close)
        self.pairing = live / 'owner-pairing.json'
        self.pairing.write_text('{"kind": "fixture"}')
        self.pairing.chmod(0o600)
        self.release = live / 'release'
        (self.release / 'super_agent').mkdir(parents=True)
        (self.release / 'super_agent' / 'x.py').write_text('X = 1\n')
        self.config = {'sqlite': {'hub': str(self.db)}, 'files': {'pairing': str(self.pairing)},
                       'directories': {'release': str(self.release)}}

    def make(self, now=NOW):
        return br.backup(self.config, self.dest, now=now)


class BackupTests(Base):
    def test_a_set_is_complete_private_and_verifiable(self):
        made = self.make()
        self.assertEqual(made.name, '20261114T120000Z')
        self.assertEqual(stat.S_IMODE(made.stat().st_mode), 0o700)
        for path in made.iterdir():
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, path.name)
        manifest = br.verify(made)
        self.assertEqual(sorted(manifest['items']), ['hub', 'pairing', 'release'])
        copy = sqlite3.connect(made / 'hub.sqlite')
        self.assertEqual(copy.execute('SELECT count(*) FROM t').fetchone()[0], 500)
        copy.close()
        self.assertEqual([p.name for p in self.dest.iterdir()], [made.name])   # no leftover .incomplete-* directory

    def test_a_concurrent_writer_does_not_produce_a_torn_copy(self):
        stop = threading.Event()

        def write():
            writer = sqlite3.connect(self.db)
            while not stop.is_set():
                writer.execute('INSERT INTO t VALUES (1)')
                writer.commit()
            writer.close()
        thread = threading.Thread(target=write)
        thread.start()
        try:
            made = self.make()
        finally:
            stop.set()
            thread.join()
        self.assertIn('hub', br.verify(made)['items'])

    def test_tampering_is_detected(self):
        cases = {
            'changed item': lambda s: (s / 'pairing.file').write_text('{"kind": "changed"}'),
            'changed manifest': lambda s: (s / 'MANIFEST.json').write_text((s / 'MANIFEST.json').read_text().replace('hub', 'hub ')),
            'extra file': lambda s: (s / 'extra').write_text('x'),
            'missing file': lambda s: (s / 'release.tar').unlink(),
        }
        for index, (name, tamper) in enumerate(cases.items()):
            with self.subTest(case=name):
                made = self.make(now=NOW + timedelta(minutes=index + 1))
                tamper(made)
                with self.assertRaises((br.BackupError, OSError)):
                    br.verify(made)

    def test_symlinks_and_non_private_destinations_are_refused(self):
        link = self.base / 'link.db'
        link.symlink_to(self.db)
        with self.assertRaises(br.BackupError):
            br.backup({'sqlite': {'hub': str(link)}}, self.dest, now=NOW)
        (self.release / 'escape').symlink_to('/etc/passwd')
        with self.assertRaises(br.BackupError):
            self.make(now=NOW + timedelta(seconds=1))
        open_dest = self.base / 'open'
        open_dest.mkdir(mode=0o755)
        os.chmod(open_dest, 0o755)
        with self.assertRaises(br.BackupError):
            br.backup({'files': {'pairing': str(self.pairing)}}, open_dest, now=NOW)
        self.assertEqual(sorted(p.name for p in self.dest.iterdir()), [])   # failed attempts leave nothing behind

    def test_the_config_holds_only_names_and_absolute_paths(self):
        for bad in ({'secret': {'x': '/a'}}, {'files': {'X': '/a'}}, {'files': {'x': 'relative'}}, {}, {'files': {'x': 1}}):
            with self.subTest(bad=bad), tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
                json.dump(bad, handle)
            self.addCleanup(os.unlink, handle.name)
            with self.assertRaises(br.BackupError):
                br.load_config(handle.name)


class RetentionTests(Base):
    def test_old_sets_go_but_the_newest_stay(self):
        for days in (40, 30, 20, 10, 1):
            self.make(now=NOW - timedelta(days=days))
        self.assertEqual(br.prune(self.dest, keep_days=14, keep_min=3, now=NOW, dry_run=True),
                         ['20261005T120000Z', '20261015T120000Z'])
        removed = br.prune(self.dest, keep_days=14, keep_min=3, now=NOW)
        self.assertEqual(len(removed), 2)
        remaining = sorted(p.name for p in self.dest.iterdir())
        self.assertEqual(len(remaining), 3)
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=3, now=NOW + timedelta(days=365)), [])   # keep-min wins

    def test_unrelated_names_are_never_pruned(self):
        (self.dest / 'notes').mkdir()
        self.make(now=NOW - timedelta(days=100))
        br.prune(self.dest, keep_days=1, keep_min=1, now=NOW)
        self.assertIn('notes', [p.name for p in self.dest.iterdir()])


class RestoreTests(Base):
    def test_restore_into_a_new_directory_reproduces_the_data(self):
        made = self.make()
        target = self.base / 'restore-drill'
        result = br.restore(made, target)
        self.assertEqual(result['restored'], ['hub', 'pairing', 'release'])
        copy = sqlite3.connect(target / 'hub.sqlite')
        self.assertEqual(copy.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        self.assertEqual(copy.execute('SELECT count(*) FROM t').fetchone()[0], 500)
        copy.close()
        self.assertEqual((target / 'pairing').read_text(), self.pairing.read_text())
        self.assertEqual((target / 'release' / 'super_agent' / 'x.py').read_text(), 'X = 1\n')
        self.assertEqual(self.pairing.read_text(), '{"kind": "fixture"}')   # the live file is untouched

    def test_restore_never_overwrites(self):
        made = self.make()
        busy = self.base / 'busy'
        busy.mkdir(mode=0o700)
        (busy / 'existing').write_text('keep')
        with self.assertRaises(br.BackupError):
            br.restore(made, busy)
        self.assertEqual((busy / 'existing').read_text(), 'keep')

    def test_a_tampered_set_is_not_restored(self):
        made = self.make()
        (made / 'pairing.file').write_text('{}')
        with self.assertRaises(br.BackupError):
            br.restore(made, self.base / 'restore-drill')
        self.assertFalse((self.base / 'restore-drill').exists())


class CommandLineTests(Base):
    def test_backup_verify_and_restore_from_the_command_line(self):
        config = self.base / 'backup.json'
        config.write_text(json.dumps(self.config))
        self.assertEqual(br.main(['backup', '--config', str(config), '--dest', str(self.dest)]), 0)
        (made,) = list(self.dest.iterdir())
        self.assertEqual(br.main(['verify', '--set', str(made)]), 0)
        self.assertEqual(br.main(['restore', '--set', str(made), '--target', str(self.base / 'drill')]), 0)
        (made / 'hub.sqlite').write_bytes(b'not a database')
        self.assertEqual(br.main(['verify', '--set', str(made)]), 1)


if __name__ == '__main__':
    unittest.main()
