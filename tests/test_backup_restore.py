"""tools/backup_restore.py on temporary data only (docs/ops-backup-restore.md)."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import hashlib
import io
from unittest import mock
import sqlite3
import stat
import sys
import tarfile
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
        self.assertEqual(sorted(p.name for p in self.dest.iterdir()), [made.name, br.MARKER])   # no leftover .incomplete-*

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
        self.assertEqual(sorted(p.name for p in self.dest.iterdir()), [br.MARKER])   # failed attempts leave nothing behind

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
        self.assertEqual(len(br.inventory(self.dest)[0]), 3)
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=3, now=NOW + timedelta(days=365)), [])   # keep-min wins

    def test_unrelated_names_are_never_pruned(self):
        self.make(now=NOW - timedelta(days=100))
        (self.dest / 'notes').mkdir()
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

    def test_restore_without_tar_filter_support_extracts_the_data(self):
        with mock.patch.object(br, 'TAR_FILTER_SUPPORTED', False):
            made = self.make(now=NOW)
            target = self.base / 'legacy-python-restore'
            result = br.restore(made, target)
            self.assertEqual(result['restored'], ['hub', 'pairing', 'release'])
            self.assertEqual((target / 'release' / 'super_agent' / 'x.py').read_text(), 'X = 1\n')
            self.assertEqual((target / 'pairing').read_text(), self.pairing.read_text())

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


def reseal(set_dir, manifest):
    """What an attacker who can write the set does: a new manifest with a matching MANIFEST.sha256."""
    raw = json.dumps(manifest).encode()
    (set_dir / 'MANIFEST.json').write_bytes(raw)
    (set_dir / 'MANIFEST.sha256').write_text(hashlib.sha256(raw).hexdigest() + '\n')


def item_for(path, kind, **extra):
    data = path.read_bytes()
    return dict({'kind': kind, 'source': '/x', 'file': path.name, 'size': len(data),
                 'sha256': hashlib.sha256(data).hexdigest()}, **extra)


class MaliciousManifestTests(Base):
    def manifest(self, made):
        return json.loads((made / 'MANIFEST.json').read_text())

    def refused(self, made):
        drill = self.base / 'drill'
        with self.assertRaises(br.BackupError):
            br.restore(made, drill)
        self.assertFalse(drill.exists())
        self.assertFalse((self.base / 'outside').exists())

    def test_an_item_file_outside_the_set_is_refused(self):
        made = self.make()
        (self.base / 'secret').write_text('outside the set')
        manifest = self.manifest(made)
        manifest['items']['pairing'] = item_for(self.base / 'secret', 'file', mode='0o600')
        manifest['items']['pairing']['file'] = '../secret'
        (made / 'pairing.file').unlink()
        reseal(made, manifest)
        with self.assertRaises(br.BackupError):
            br.verify(made)
        self.refused(made)

    def test_an_item_name_with_a_path_is_refused(self):
        for bad in ('../outside', '/abs', 'a/b', '.hidden', 'UPPER'):
            with self.subTest(name=bad):
                made = self.make(now=NOW + timedelta(minutes=len(bad)))
                manifest = self.manifest(made)
                manifest['items'][bad] = manifest['items'].pop('pairing')
                reseal(made, manifest)
                self.refused(made)

    def test_items_cannot_swap_their_stored_files(self):
        made = self.make()
        manifest = self.manifest(made)
        hub, pairing = manifest['items']['hub'], manifest['items']['pairing']
        for key in ('file', 'size', 'sha256'):
            hub[key], pairing[key] = pairing[key], hub[key]
        reseal(made, manifest)
        self.refused(made)
        with self.assertRaises(br.BackupError):
            br.verify(made)

    def test_an_item_name_outside_the_pattern_is_refused_even_with_a_matching_file(self):
        for index, bad in enumerate(('UPPER', '.hidden', 'x' * 65)):
            with self.subTest(name=bad):
                made = self.make(now=NOW + timedelta(minutes=index))
                manifest = self.manifest(made)
                item = manifest['items'].pop('pairing')
                os.rename(made / 'pairing.file', made / (bad + '.file'))
                item['file'] = bad + '.file'
                manifest['items'][bad] = item
                reseal(made, manifest)
                with self.assertRaises(br.BackupError):
                    br.verify(made)

    def test_schema_is_exact(self):
        cases = {
            'extra field': lambda m: m['items']['hub'].update(target='/etc'),
            'missing field': lambda m: m['items']['hub'].pop('size'),
            'unknown kind': lambda m: m['items']['hub'].update(kind='script'),
            'other suffix': lambda m: m['items']['hub'].update(file='hub.file'),
            'bool size': lambda m: m['items']['hub'].update(size=True),
            'bad mode': lambda m: m['items']['pairing'].update(mode='0o4755x'),
            'no format': lambda m: m.pop('format'),
            'other format': lambda m: m.update(format='other/1'),
            'top-level extra': lambda m: m.update(note='x'),
            'no items': lambda m: m.update(items={}),
        }
        for index, (name, change) in enumerate(cases.items()):
            with self.subTest(case=name):
                made = self.make(now=NOW + timedelta(minutes=index + 1))
                manifest = self.manifest(made)
                change(manifest)
                reseal(made, manifest)
                with self.assertRaises(br.BackupError):
                    br.verify(made)

    def test_duplicate_keys_and_constants_are_refused(self):
        made = self.make()
        raw = (made / 'MANIFEST.json').read_text()
        for bad in (raw.replace('"format":', '"created": "20261114T120000Z", "format":', 1),
                    raw.replace('"created"', '"x": NaN, "created"', 1)):
            with self.subTest(raw=bad[:30]):
                (made / 'MANIFEST.json').write_text(bad)
                (made / 'MANIFEST.sha256').write_text(hashlib.sha256(bad.encode()).hexdigest() + '\n')
                with self.assertRaises(br.BackupError):
                    br.verify(made)

    def tar_case(self, add, now=NOW):
        made = self.make(now=now)
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode='w', format=tarfile.PAX_FORMAT) as archive:
            add(archive)
        (made / 'release.tar').write_bytes(buffer.getvalue())
        manifest = self.manifest(made)
        manifest['items']['release'] = item_for(made / 'release.tar', 'directory')
        reseal(made, manifest)
        br.verify(made)   # the checksums match: only the content check can stop it
        self.refused(made)

    def regular(self, name):
        def add(archive):
            info = tarfile.TarInfo(name)
            info.size = 3
            archive.addfile(info, io.BytesIO(b'bad'))
        return add

    def test_archive_members_still_checked_without_tar_filter_support(self):
        with mock.patch.object(br, 'TAR_FILTER_SUPPORTED', False):
            self.tar_case(self.regular('release/../../outside'), now=NOW + timedelta(minutes=50))
            self.tar_case(self.regular('/outside'), now=NOW + timedelta(minutes=51))

    def test_archive_members_must_stay_under_their_item(self):
        names = ('../outside', 'release/../../outside', '/outside', 'hub.sqlite', 'pairing', 'other/x', 'release/./x')
        for index, name in enumerate(names):
            with self.subTest(member=name):
                self.tar_case(self.regular(name), now=NOW + timedelta(minutes=index))

    def test_a_failed_restore_leaves_an_empty_target_as_it_was(self):
        made = self.make()
        busy = self.base / 'empty'
        busy.mkdir(mode=0o700)
        real = br._same
        br._same = lambda path, item, name: (_ for _ in ()).throw(br.BackupError('changed'))
        try:
            with self.assertRaises(br.BackupError):
                br.restore(made, busy)
        finally:
            br._same = real
        self.assertEqual(list(busy.iterdir()), [])

    def test_a_bad_archive_is_found_before_anything_is_written(self):
        written = []
        real = br._copy_exclusive
        br._copy_exclusive = lambda source, target, mode=0o600: (written.append(target), real(source, target, mode))
        try:
            self.tar_case(self.regular('../outside'))
        finally:
            br._copy_exclusive = real
        self.assertEqual(written, [])

    def test_archive_links_are_refused(self):
        def add(archive):
            info = tarfile.TarInfo('release/link')
            info.type = tarfile.SYMTYPE
            info.linkname = '../../outside'
            archive.addfile(info)
        self.tar_case(add)

    def test_the_target_may_not_be_inside_the_set_or_a_link(self):
        made = self.make()
        with self.assertRaises(br.BackupError):
            br.restore(made, made / 'inner')
        link = self.base / 'link'
        link.symlink_to(self.base / 'elsewhere')
        with self.assertRaises(br.BackupError):
            br.restore(made, link)
        self.assertFalse((self.base / 'elsewhere').exists())


def malicious_tar(member='../outside'):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w', format=tarfile.PAX_FORMAT) as archive:
        info = tarfile.TarInfo(member)
        info.size = 3
        archive.addfile(info, io.BytesIO(b'bad'))
    return buffer.getvalue()


class SwapAfterVerifyTests(Base):
    """The set is replaced after verify has looked at it: whatever restore uses must be the bytes the manifest names."""

    def swapping(self, made, name, content):
        """Patch verify so that, right after it returns, `name` in the set is replaced by `content`."""
        real = br.verify

        def verify_then_swap(set_dir):
            manifest = real(set_dir)
            path = Path(set_dir) / name
            path.unlink()
            path.write_bytes(content)
            path.chmod(0o600)
            return manifest
        return mock.patch.object(br, 'verify', verify_then_swap)

    def test_an_archive_swapped_after_verify_is_refused_and_nothing_is_written(self):
        made = self.make()
        drill = self.base / 'drill'
        with self.swapping(made, 'release.tar', malicious_tar()):
            with self.assertRaisesRegex(br.BackupError, 'changed since it was verified'):
                br.restore(made, drill)
        self.assertFalse(drill.exists())
        self.assertFalse((self.base / 'outside').exists())

    def test_a_same_size_swap_is_found_by_the_digest(self):
        made = self.make()
        original = (made / 'release.tar').read_bytes()
        flipped = bytearray(original)
        flipped[len(flipped) // 2] ^= 0xFF
        with self.swapping(made, 'release.tar', bytes(flipped)):
            with self.assertRaises(br.BackupError):
                br.restore(made, self.base / 'drill')

    def test_a_file_swapped_after_verify_is_refused_too(self):
        made = self.make()
        drill = self.base / 'drill'
        with self.swapping(made, 'pairing.file', b'{"kind": "attacker"}'):
            with self.assertRaises(br.BackupError):
                br.restore(made, drill)
        self.assertFalse(drill.exists())

    def test_a_swap_after_the_snapshot_cannot_change_what_is_extracted(self):
        made = self.make()
        real = br._snapshot

        def snapshot_then_swap(source, item, name, where, **kwargs):
            snapshot = real(source, item, name, where, **kwargs)
            (made / source).write_bytes(malicious_tar('release/evil'))   # replaced after the verified read
            return snapshot
        with mock.patch.object(br, '_snapshot', snapshot_then_swap):
            br.restore(made, self.base / 'drill')
        self.assertEqual((self.base / 'drill' / 'release' / 'super_agent' / 'x.py').read_text(), 'X = 1\n')
        self.assertFalse((self.base / 'drill' / 'release' / 'evil').exists())

    def test_a_snapshot_leaves_no_file_behind(self):
        made = self.make()
        before = sorted(os.listdir(self.base))
        br.restore(made, self.base / 'drill')
        self.assertEqual(sorted(os.listdir(self.base)), sorted(before + ['drill']))   # the temporary copy was unlinked at once
        with self.assertRaises(br.BackupError):
            br.restore(made, self.base / 'missing-parent' / 'drill')


class MalformedManifestShapeTests(Base):
    """Any JSON shape is a refusal with a message, never a crash: verify, restore, the inventory and the command line."""

    def shapes(self):
        return {
            'kind list': lambda m: m['items']['hub'].update(kind=[]), 'kind dict': lambda m: m['items']['hub'].update(kind={}),
            'kind number': lambda m: m['items']['hub'].update(kind=5), 'kind null': lambda m: m['items']['hub'].update(kind=None),
            'kind nested': lambda m: m['items']['hub'].update(kind=[[]]), 'item list': lambda m: m['items'].update(hub=[]),
            'item null': lambda m: m['items'].update(hub=None), 'items list': lambda m: m.update(items=[]),
            'created list': lambda m: m.update(created=[]), 'source list': lambda m: m['items']['hub'].update(source=[]),
            'file dict': lambda m: m['items']['hub'].update(file={}), 'sha list': lambda m: m['items']['hub'].update(sha256=[]),
            'mode list': lambda m: m['items']['pairing'].update(mode=[]), 'manifest list': lambda m: m.clear(),
        }

    def test_every_shape_is_refused_cleanly(self):
        for index, (name, change) in enumerate(self.shapes().items()):
            with self.subTest(shape=name):
                made = self.make(now=NOW + timedelta(minutes=index))
                manifest = json.loads((made / 'MANIFEST.json').read_text())
                change(manifest)
                reseal(made, manifest)
                with self.assertRaises(br.BackupError):
                    br.verify(made)
                with self.assertRaises(br.BackupError):
                    br.restore(made, self.base / ('drill%d' % index))
                self.assertIn(made.name, br.inventory(self.dest)[1])   # unrecognized, never counted, never deleted
                self.assertEqual(br.main(['verify', '--set', str(made)]), 1)
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=1, now=NOW + timedelta(days=400)), [])   # nothing was identified

    def test_a_top_level_list_and_deep_nesting_are_refused_cleanly(self):
        made = self.make()
        for raw in (b'[]', b'null', b'5', b'[' * 100000 + b']' * 100000, b'{"format": ' + b'[' * 100000 + b']' * 100000 + b'}'):
            with self.subTest(raw=raw[:20]):
                (made / 'MANIFEST.json').write_bytes(raw)
                (made / 'MANIFEST.sha256').write_text(hashlib.sha256(raw).hexdigest() + '\n')
                with self.assertRaises(br.BackupError):
                    br.verify(made)
                self.assertEqual(br.main(['verify', '--set', str(made)]), 1)
                self.assertEqual(br.inventory(self.dest)[0], [])


def bounded(function, timeout=10):
    """Run function() in a daemon thread for at most `timeout` seconds: ('ok', value), ('error', exception) or ('hung', None)."""
    outcome = []

    def run():
        try:
            outcome.append(('ok', function()))
        except BaseException as error:   # noqa: BLE001 - reported to the test
            outcome.append(('error', error))
    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(timeout)
    return outcome[0] if outcome else ('hung', None)


def unblock(fifo):
    """Release anything stuck opening `fifo` for reading (a test that failed must not leave a hung thread behind)."""
    try:
        os.close(os.open(fifo, os.O_WRONLY | os.O_NONBLOCK))
    except OSError:
        pass


class CalendarDateTests(Base):
    """Only a real date and time names a set; anything else never takes a retention slot and never crashes prune."""

    def forged(self, name, made):
        """A copy of a real set under `name`, its manifest rewritten (and resealed) to claim that creation time."""
        import shutil
        target = self.dest / name
        shutil.copytree(made, target)
        os.chmod(target, 0o700)
        manifest = json.loads((target / 'MANIFEST.json').read_text())
        manifest['created'] = name
        reseal(target, manifest)
        return target

    def test_impossible_dates_are_not_sets(self):
        real = [self.make(now=NOW - timedelta(days=100 + day)).name for day in range(2)]
        forged = ['20261399T000000Z', '20260230T120000Z', '20251131T000000Z', '20250229T000000Z', '20261114T246000Z',
                  '20261114T236099Z', '99991399T999999Z', '00000000T000000Z']
        made = self.dest / real[0]
        for name in forged:
            self.forged(name, made)
        sets, unrecognized = br.inventory(self.dest)
        self.assertEqual(sorted(sets), sorted(real))
        self.assertEqual(sorted(unrecognized), sorted(forged))
        # forged names sort after the real ones; if they counted, keep_min=2 would protect them and delete nothing real
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=1, now=NOW), [sorted(real)[0]])
        for name in forged:
            self.assertTrue((self.dest / name).exists())   # never deleted either

    def test_a_manifest_with_an_impossible_creation_time_is_refused(self):
        made = self.make()
        manifest = json.loads((made / 'MANIFEST.json').read_text())
        manifest['created'] = '20261399T000000Z'
        reseal(made, manifest)
        with self.assertRaises(br.BackupError):
            br.verify(made)

    def test_a_leap_day_is_a_real_date(self):
        made = self.make(now=datetime(2024, 2, 29, 23, 59, 59, tzinfo=timezone.utc))
        self.assertEqual(made.name, '20240229T235959Z')
        self.assertIn(made.name, br.inventory(self.dest)[0])


class SpecialFileTests(Base):
    """A FIFO or a link in a set, or swapped in after a check, can neither hang nor redirect verify or restore."""

    def swap_to_fifo(self, path):
        path.unlink()
        os.mkfifo(path, 0o600)
        self.addCleanup(unblock, path)

    def test_a_fifo_item_is_refused_without_hanging(self):
        made = self.make()
        self.swap_to_fifo(made / 'pairing.file')
        for name, call in (('verify', lambda: br.verify(made)), ('restore', lambda: br.restore(made, self.base / 'drill')),
                           ('inventory', lambda: br.inventory(self.dest))):
            with self.subTest(call=name):
                kind, value = bounded(call)
                self.assertNotEqual(kind, 'hung', '%s hung on a FIFO' % name)
                if name == 'inventory':
                    self.assertIn(made.name, value[1])   # unrecognized
                else:
                    self.assertIsInstance(value, br.BackupError)
        self.assertFalse((self.base / 'drill').exists())

    def test_a_fifo_manifest_is_refused_without_hanging(self):
        made = self.make()
        self.swap_to_fifo(made / 'MANIFEST.json')
        kind, value = bounded(lambda: br.verify(made))
        self.assertEqual(kind, 'error')
        self.assertIsInstance(value, br.BackupError)

    def test_a_directory_in_place_of_the_manifest_is_a_clean_refusal(self):
        made = self.make()
        (made / 'MANIFEST.json').unlink()
        (made / 'MANIFEST.json').mkdir()
        kind, value = bounded(lambda: br.verify(made))
        self.assertEqual(kind, 'error')
        self.assertIsInstance(value, br.BackupError)

    def test_a_symlink_item_is_refused_even_to_identical_bytes(self):
        made = self.make()
        outside = self.base / 'outside-copy'
        outside.write_bytes((made / 'pairing.file').read_bytes())
        (made / 'pairing.file').unlink()
        (made / 'pairing.file').symlink_to(outside)
        with self.assertRaises(br.BackupError):
            br.verify(made)
        with self.assertRaises(br.BackupError):
            br.restore(made, self.base / 'drill')
        self.assertFalse((self.base / 'drill').exists())

    def test_a_fifo_swapped_in_after_the_listing_check_cannot_hang_verify(self):
        """Regression: the item was checked with lstat and then opened by path; a FIFO put there in between blocked the open."""
        made = self.make()
        real = br._read_manifest

        def read_then_swap(set_dir, **kwargs):
            manifest = real(set_dir, **kwargs)
            self.swap_to_fifo(made / 'release.tar')   # after every listing check, before the item is opened
            return manifest
        with mock.patch.object(br, '_read_manifest', read_then_swap):
            kind, value = bounded(lambda: br.verify(made))
        self.assertNotEqual(kind, 'hung')
        self.assertIsInstance(value, br.BackupError)

    def test_a_directory_swapped_in_after_the_listing_check_is_a_clean_refusal(self):
        made = self.make()
        real = br._read_manifest

        def read_then_swap(set_dir, **kwargs):
            manifest = real(set_dir, **kwargs)
            (made / 'pairing.file').unlink()
            (made / 'pairing.file').mkdir()
            return manifest
        with mock.patch.object(br, '_read_manifest', read_then_swap):
            kind, value = bounded(lambda: br.verify(made))
        self.assertEqual(kind, 'error')
        self.assertIsInstance(value, br.BackupError)   # a refusal with a message, not an IsADirectoryError

    def test_a_fifo_or_link_swapped_in_after_verify_cannot_hang_or_redirect_restore(self):
        for swap in ('fifo', 'link'):
            with self.subTest(swap=swap):
                made = self.make(now=NOW + timedelta(minutes=1 if swap == 'fifo' else 2))
                drill = self.base / ('drill-' + swap)
                outside = self.base / ('outside-' + swap)
                outside.write_bytes((made / 'pairing.file').read_bytes())
                real = br.verify

                def verify_then_swap(set_dir, made=made, swap=swap, outside=outside):
                    manifest = real(set_dir)
                    target = made / 'pairing.file'
                    if swap == 'fifo':
                        self.swap_to_fifo(target)
                    else:
                        target.unlink()
                        target.symlink_to(outside)
                    return manifest
                with mock.patch.object(br, 'verify', verify_then_swap):
                    kind, value = bounded(lambda: br.restore(made, drill))
                self.assertNotEqual(kind, 'hung')
                self.assertIsInstance(value, br.BackupError)
                self.assertFalse(drill.exists())   # nothing restored, the new target removed again
                self.assertEqual([p.name for p in self.base.iterdir() if p.name.startswith('tmp')], [])   # no temporary files

    def test_a_swap_after_the_open_is_judged_by_what_was_opened(self):
        """The file is replaced right after it was opened: the digest is of the opened file, so verify still passes, and the
        replacement is never read."""
        made = self.make()
        real = br._open_regular

        def open_then_swap(name, what, *, dir_fd=None):
            fd, info = real(name, what, dir_fd=dir_fd)
            if name in ('pairing.file', 'hub.sqlite'):
                os.unlink(name, dir_fd=dir_fd)
                replacement = os.open(name, os.O_WRONLY | os.O_CREAT, 0o600, dir_fd=dir_fd)
                os.write(replacement, b'{"kind": "swapped"}' if name == 'pairing.file' else b'not a database at all' * 100)
                os.close(replacement)
            return fd, info
        with mock.patch.object(br, '_open_regular', open_then_swap):
            br.verify(made)   # the opened (original) bytes match, and SQLite checked those same bytes, not the path
        with self.assertRaises(br.BackupError):
            br.verify(made)   # the next look sees the replacement and refuses it


class PruneIdentityTests(Base):
    def old_sets(self, count=2):
        return [self.make(now=NOW - timedelta(days=100 + day)).name for day in range(count)]

    def test_a_directory_that_is_not_a_backup_destination_is_refused(self):
        wrong = self.base / 'releases'
        wrong.mkdir(mode=0o700)
        for name in ('20200101T000000Z', '20200102T000000Z', '20200103T000000Z', '20200104T000000Z'):
            (wrong / name).mkdir()
            (wrong / name / 'payload').write_text('live data')
        for dry_run in (True, False):
            with self.assertRaises(br.BackupError):
                br.prune(wrong, keep_days=1, keep_min=1, now=NOW, dry_run=dry_run)
        self.assertEqual(len(list(wrong.iterdir())), 4)
        with self.assertRaises(br.BackupError):   # and backup will not adopt a non-empty directory either
            br.backup(self.config, wrong, now=NOW)
        self.assertFalse((wrong / br.MARKER).exists())

    def test_unidentified_timestamp_directories_are_never_counted_or_deleted(self):
        real = self.old_sets(2)
        fakes = []
        for minute in range(3):   # newer than the real sets: if they counted, keep-min would let the real ones go
            name = (NOW - timedelta(minutes=minute)).strftime('%Y%m%dT%H%M%SZ')
            (self.dest / name).mkdir(mode=0o700)
            (self.dest / name / 'payload').write_text('not a backup')
            fakes.append(name)
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=2, now=NOW), [])
        sets, unrecognized = br.inventory(self.dest)
        self.assertEqual(sorted(sets), sorted(real))
        self.assertEqual(sorted(unrecognized), sorted(fakes))

    def test_a_set_whose_manifest_belongs_to_another_time_is_kept(self):
        first, second, third = self.old_sets(3)
        os.rename(self.dest / first, self.dest / '20100101T000000Z')   # copied or renamed by hand
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=1, now=NOW), [third])
        self.assertIn('20100101T000000Z', br.inventory(self.dest)[1])
        self.assertTrue((self.dest / '20100101T000000Z').exists())

    def test_a_set_with_extra_or_tampered_contents_is_kept(self):
        first, second, third = self.old_sets(3)
        (self.dest / first / 'operator-notes').write_text('keep me')
        (self.dest / second / 'MANIFEST.sha256').write_text('0' * 64 + '\n')
        self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=1, now=NOW), [])   # only `third`: it is the newest
        self.assertEqual((self.dest / first / 'operator-notes').read_text(), 'keep me')
        self.assertTrue((self.dest / second).exists())

    def test_a_set_is_deleted_file_by_file_not_as_a_tree(self):
        first, second = self.old_sets(2)
        real_rmtree = br.shutil.rmtree

        def forbidden(*args, **kwargs):
            raise AssertionError('prune must not remove a tree')
        br.shutil.rmtree = forbidden
        try:
            self.assertEqual(br.prune(self.dest, keep_days=1, keep_min=1, now=NOW), [second])
        finally:
            br.shutil.rmtree = real_rmtree
        self.assertFalse((self.dest / second).exists())


class ExampleConfigTests(unittest.TestCase):
    """deploy/backup.example.json is a template and names no hub database.

    load_config checks item names and absolute paths only. This tree has no
    forbidden-store check, so these tests do not claim a hub.db path is rejected.
    They do not open the placeholder paths in the example, and they do not call backup.
    """

    def test_the_example_parses_and_names_no_hub_database(self):
        path = ROOT / 'deploy' / 'backup.example.json'
        text = path.read_text(encoding='utf-8')
        self.assertNotIn('hub.db', text)
        self.assertNotIn('"hub"', text)
        loaded = json.loads(text)
        config = br.load_config(path)
        self.assertEqual(config, {
            'sqlite': {
                'resource-catalog': '/root/workspace/super-agent-runtime/resource-catalog/state/catalog.sqlite',
                'heracles-assets': '/root/workspace/heracles-runtime/quarantine/assets.sqlite',
            },
            'files': {
                'athena-control': '/root/workspace/athena-runtime/control/control.json',
                'athena-pairing': '/root/workspace/athena-runtime/state/owner-pairing.json',
            },
            'directories': {
                'athena-release': '/root/workspace/athena-runtime/releases/RELEASE',
            },
        })
        self.assertEqual(config, loaded)
        names = [name for kind in config.values() for name in kind]
        sources = [source for kind in config.values() for source in kind.values()]
        self.assertNotIn('hub', names)
        for source in sources:
            self.assertTrue(os.path.isabs(source))
            self.assertNotIn('hub.db', source)
            self.assertNotEqual(Path(source).name, 'hub.db')


class CommandLineTests(Base):
    def test_backup_verify_and_restore_from_the_command_line(self):
        config = self.base / 'backup.json'
        config.write_text(json.dumps(self.config))
        self.assertEqual(br.main(['backup', '--config', str(config), '--dest', str(self.dest)]), 0)
        (made,) = [p for p in self.dest.iterdir() if p.name != br.MARKER]
        self.assertEqual(br.main(['verify', '--set', str(made)]), 0)
        self.assertEqual(br.main(['restore', '--set', str(made), '--target', str(self.base / 'drill')]), 0)
        (made / 'hub.sqlite').write_bytes(b'not a database')
        self.assertEqual(br.main(['verify', '--set', str(made)]), 1)
        self.assertEqual(br.main(['prune', '--dest', str(self.base / 'drill')]), 1)   # not a backup destination


if __name__ == '__main__':
    unittest.main()
