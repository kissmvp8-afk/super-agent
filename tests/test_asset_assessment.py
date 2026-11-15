"""Scan, assessment and release of quarantined attachments (docs/quarantine-scan-release.md). Temporary directories only; no real file
is scanned or released, and the 'clamd' here is a fake daemon on a temporary Unix socket."""
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import os
from pathlib import Path
import socketserver
import sqlite3
import stat
import struct
import tempfile
import threading
import time
import unittest

from super_agent.asset_assessment import AssessmentError, AssetAssessment, ClamdScanner, ScanVerdict, type_check
from super_agent.asset_quarantine import AssetQuarantine, VerifiedAsset
from super_agent.command_inbox import Source

SOURCE = Source('tenant', 'app', 'chat', 'owner')
PNG = (b'\x89PNG\r\n\x1a\n' + b'\x00\x00\x00\rIHDR' + b'\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00' + b'\x90wS\xde'
       + b'\x00\x00\x00\x00IEND\xaeB`\x82')
JPEG = b'\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9'
PDF = b'%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'
NOW = 1_800_000_000.0


class Verifier:
    def __init__(self):
        self.event = None

    def verify(self, envelope):
        return self.event


class FakeScanner:
    def __init__(self):
        self.verdict = ScanVerdict('ClamAV 1.0.3', 27101, NOW - 3600, True, None)
        self.error = None
        self.seen = []

    def scan(self, data):
        self.seen.append(data)
        if self.error:
            raise self.error
        return self.verdict


class Base(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name).resolve()
        self.quarantine_root, self.release_root = base / 'quarantine', base / 'released'
        self.quarantine_root.mkdir(mode=0o700)
        self.release_root.mkdir(mode=0o700)
        self.clock = lambda: NOW
        self.verifier = Verifier()
        self.q = AssetQuarantine(self.quarantine_root, verifier=self.verifier, allowed_sources=[SOURCE], clock=self.clock)
        self.addCleanup(self.q.close)
        self.scanner = FakeScanner()
        self.a = self.open(enabled=True)

    def open(self, *, enabled, scanner=None):
        assessment = AssetAssessment(self.q, scanner=scanner or self.scanner, release_root=self.release_root,
                                     approvers=['owner-reviewer'], enabled=enabled, clock=lambda: self.clock())
        self.addCleanup(assessment.close)
        return assessment

    def store(self, data, media_type='image/png', name='a'):
        self.q.request('request-' + name, task_id='task', source=SOURCE, media_type=media_type, max_bytes=1 << 20, expires=NOW + 600)
        self.verifier.event = VerifiedAsset(SOURCE, 'request-' + name, 'message-' + name, 'key-' + name, name + '.bin', media_type)
        return self.q.receive(object(), [data], enabled=True)['asset_id']

    def released(self):
        return sorted(p.name for p in self.release_root.iterdir())


class TypeRuleTests(unittest.TestCase):
    def test_valid_files_pass(self):
        for media_type, data in (('image/png', PNG), ('image/jpeg', JPEG)):
            with self.subTest(media_type=media_type):
                self.assertEqual(type_check(media_type, data), (True, ''))

    def test_structure_is_checked_not_only_the_first_bytes(self):
        cases = [('image/png', PNG[:-12], 'png_end'), ('image/png', PNG + b'tail', 'png_end'),
                 ('image/png', PNG[:8] + b'\x00\x00\x00\rIDAT' + PNG[16:], 'png_header'),
                 ('image/jpeg', JPEG[:-2], 'jpeg_markers'), ('image/gif', b'GIF89a', 'type_not_allowed'),
                 ('image/png', b'', 'size')]
        for media_type, data, reason in cases:
            with self.subTest(reason=reason, media_type=media_type):
                self.assertEqual(type_check(media_type, data), (False, reason))

    def test_no_pdf_is_releasable_including_the_byte_search_bypasses(self):
        bypasses = {
            'plain': PDF,
            'hex-escaped name': PDF.replace(b'/Type /Catalog', b'/Type /Catalog /OpenAction << /S /Java#53cript /J#53 (x) >>'),
            'object stream': (b'%PDF-1.5\n1 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 20 >>\nstream\n'
                              + b'x\x9c' + b'\x00' * 18 + b'\nendstream endobj\n%%EOF\n'),
        }
        for name, data in bypasses.items():
            with self.subTest(case=name):
                self.assertEqual(type_check('application/pdf', data), (False, 'pdf_release_not_supported'))


class AssessmentTests(Base):
    def test_off_by_default(self):
        asset = self.store(PNG)
        off = self.open(enabled=False)
        for call in (lambda: off.assess(asset), lambda: off.release(asset, approver='owner-reviewer', reason='checked')):
            with self.assertRaises(AssessmentError):
                call()
        self.assertEqual((self.scanner.seen, self.released()), ([], []))
        self.a.assess(asset)   # a fresh clean assessment exists now; only the switch stands between it and a release
        with self.assertRaisesRegex(AssessmentError, 'release disabled'):
            off.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual(self.released(), [])

    def test_verdicts(self):
        cases = {'clean': lambda: None,
                 'infected': lambda: setattr(self.scanner, 'verdict', ScanVerdict('ClamAV 1.0.3', 27101, NOW - 60, False, 'Eicar-Test')),
                 'error': lambda: setattr(self.scanner, 'error', TimeoutError('fixture')),
                 'stale': lambda: setattr(self.scanner, 'verdict', ScanVerdict('ClamAV 1.0.3', 1, NOW - 3 * 86400, True, None))}
        expected = {'clean': ('clean', ''), 'infected': ('infected', 'Eicar-Test'), 'error': ('error', 'scanner_unavailable'),
                    'stale': ('error', 'stale_signatures')}
        for name, make in cases.items():
            with self.subTest(case=name):
                self.scanner.__init__()
                make()
                record = self.a.assess(self.store(PNG, name=name))
                self.assertEqual((record['verdict'], record['reason']), expected[name])

    def test_a_type_rejected_file_is_not_even_sent_to_the_scanner(self):
        record = self.a.assess(self.store(PDF, 'application/pdf'))
        self.assertEqual((record['verdict'], record['reason'], self.scanner.seen), ('type_rejected', 'pdf_release_not_supported', []))
        with self.assertRaises(AssessmentError):
            self.a.release(record['asset_id'], approver='owner-reviewer', reason='checked')   # a PDF stays in quarantine

    def test_the_scanner_sees_exactly_the_stored_bytes_and_a_changed_file_is_refused(self):
        asset = self.store(PNG)
        self.a.assess(asset)
        self.assertEqual(self.scanner.seen, [PNG])
        path = self.quarantine_root / (asset + '.quarantine')
        os.chmod(path, 0o600)
        path.write_bytes(PNG.replace(b'\x08\x02', b'\x08\x06'))   # same size, different bytes
        with self.assertRaises(AssessmentError):
            self.a.assess(asset)
        with self.assertRaises(AssessmentError):
            self.a.release(asset, approver='owner-reviewer', reason='checked')

    def test_records_are_append_only(self):
        self.a.assess(self.store(PNG))
        for statement in ('UPDATE assessments SET verdict=\'clean\'', 'DELETE FROM assessments'):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                with self.a.db:
                    self.a.db.execute(statement)


class ReleaseTests(Base):
    def test_a_fresh_clean_file_is_released_once_read_only_and_identical(self):
        asset = self.store(PNG)
        self.a.assess(asset)
        result = self.a.release(asset, approver='owner-reviewer', reason='looked at it')
        self.assertEqual((result['released_name'], result['executed']), (asset + '.png', False))
        released = self.release_root / result['released_name']
        self.assertEqual(released.read_bytes(), PNG)
        self.assertEqual(stat.S_IMODE(released.stat().st_mode), 0o400)
        self.assertTrue((self.quarantine_root / (asset + '.quarantine')).exists())   # the quarantine copy stays
        with self.assertRaises(AssessmentError):
            self.a.release(asset, approver='owner-reviewer', reason='again')
        with self.assertRaises(sqlite3.IntegrityError), self.a.db:
            self.a.db.execute('DELETE FROM releases')

    def test_every_missing_condition_refuses_and_releases_nothing(self):
        asset = self.store(PNG)
        self.assertRaises(AssessmentError, self.a.release, asset, approver='owner-reviewer', reason='x')   # never assessed
        self.a.assess(asset)
        self.assertRaises(AssessmentError, self.a.release, asset, approver='someone-else', reason='x')
        self.assertRaises(AssessmentError, self.a.release, asset, approver='owner-reviewer', reason=' ')
        self.clock = lambda: NOW + 7200                                                                  # assessment too old
        self.assertRaises(AssessmentError, self.a.release, asset, approver='owner-reviewer', reason='x')
        self.clock = lambda: NOW
        self.scanner.verdict = ScanVerdict('ClamAV 1.0.3', 27102, NOW - 60, False, 'Found-Later')
        self.a.assess(asset)                                                                             # a newer infected verdict counts
        self.assertRaises(AssessmentError, self.a.release, asset, approver='owner-reviewer', reason='x')
        self.assertEqual(self.released(), [])



class ReleaseStateMachineTests(Base):
    def ready(self):
        asset = self.store(PNG)
        self.a.assess(asset)
        return asset

    def test_a_completed_release_is_recorded_released(self):
        asset = self.ready()
        self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual(self.a.release_state(asset), 'released')
        self.assertEqual(self.released(), [asset + '.png'])   # no temporary file left

    def test_concurrent_releases_of_one_asset_make_exactly_one_copy(self):
        import threading
        asset = self.ready()
        results, barrier = [], threading.Barrier(4)

        def attempt():
            other = AssetAssessment(self.q.__class__(self.quarantine_root, verifier=self.verifier, allowed_sources=[SOURCE], clock=self.clock),
                                    scanner=self.scanner, release_root=self.release_root, approvers=['owner-reviewer'], enabled=True,
                                    clock=lambda: NOW)
            try:
                barrier.wait(5)
                results.append(other.release(asset, approver='owner-reviewer', reason='checked')['released_name'])
            except AssessmentError:
                results.append('refused')
            finally:
                other.q.close()
                other.close()
        threads = [threading.Thread(target=attempt) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(sorted(results), sorted(['refused'] * 3 + [asset + '.png']))
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual(self.a.db.execute('SELECT count(*) FROM releases').fetchone()[0], 1)

    def test_a_crash_before_the_file_is_finished_by_recovery(self):
        from unittest import mock
        asset = self.ready()
        with mock.patch('super_agent.asset_assessment.os.rename', side_effect=OSError('power loss')):
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual(self.a.release_state(asset), 'releasing')
        self.assertEqual(self.released(), ['.' + asset + '.png.partial'])   # a partial file only, never under the final name
        self.assertEqual(self.a.recover_release(asset), 'released')
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual((self.release_root / (asset + '.png')).read_bytes(), PNG)
        self.assertEqual(self.a.recover_release(asset), 'released')   # idempotent

    def test_a_crash_after_the_file_before_the_record_is_finished_without_rewriting(self):
        from unittest import mock
        asset = self.ready()
        with mock.patch.object(AssetAssessment, '_mark', side_effect=OSError('power loss')):
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual(self.a.release_state(asset), 'releasing')
        before = (self.release_root / (asset + '.png')).stat().st_ino
        with mock.patch.object(AssetAssessment, '_write_release', side_effect=AssertionError('no second write')):
            self.assertEqual(self.a.recover_release(asset), 'released')
        self.assertEqual((self.release_root / (asset + '.png')).stat().st_ino, before)

    def test_recovery_refuses_a_final_name_with_other_bytes(self):
        from unittest import mock
        asset = self.ready()
        with mock.patch.object(AssetAssessment, '_mark', side_effect=OSError('power loss')):
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        path = self.release_root / (asset + '.png')
        os.chmod(path, 0o600)
        path.write_bytes(b'something else')
        with self.assertRaises(AssessmentError):
            self.a.recover_release(asset)
        self.assertEqual(self.a.release_state(asset), 'releasing')

    def test_a_newer_infected_verdict_racing_the_release_is_seen_inside_its_transaction(self):
        asset = self.ready()
        self.scanner.verdict = ScanVerdict('ClamAV 1.0.3', 27102, NOW - 60, False, 'Found-Later')
        self.a.assess(asset)
        with self.assertRaises(AssessmentError):
            self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual((self.a.release_state(asset), self.released()), (None, []))

class ReleaseLockTests(Base):
    """Release and recovery of one asset are serialized by a per-asset lock: real threads on separate connections (and a real second
    process for the lock itself), not calls made one after the other."""

    def ready(self):
        asset = self.store(PNG)
        self.a.assess(asset)
        return asset

    @contextmanager
    def instance(self):
        """Its own quarantine and assessment connections, opened and closed in the calling thread."""
        q = AssetQuarantine(self.quarantine_root, verifier=self.verifier, allowed_sources=[SOURCE], clock=self.clock)
        other = AssetAssessment(q, scanner=self.scanner, release_root=self.release_root, approvers=['owner-reviewer'], enabled=True,
                                clock=lambda: NOW)
        try:
            yield other
        finally:
            other.close()
            q.close()

    def states(self, asset):
        return [row[0] for row in self.a.db.execute('SELECT state FROM release_states WHERE asset_id=? ORDER BY rowid', (asset,))]

    def crashed_after_the_record(self, asset):
        """A release that died right after recording `releasing`: no file, no partial."""
        from unittest import mock
        with mock.patch.object(AssetAssessment, '_write_release', side_effect=OSError('power loss')):
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual((self.a.release_state(asset), self.released()), ('releasing', []))

    def test_a_recovery_that_starts_while_a_release_is_between_its_temporary_file_and_its_rename_waits(self):
        from unittest import mock
        asset = self.ready()
        in_rename, proceed, outcome = threading.Event(), threading.Event(), {}
        real_rename, releaser = os.rename, {}

        def slow_rename(*args, **kwargs):
            if threading.current_thread() is releaser.get('thread'):
                in_rename.set()
                proceed.wait(10)
            return real_rename(*args, **kwargs)

        def release():
            try:
                with self.instance() as other:
                    outcome['release'] = other.release(asset, approver='owner-reviewer', reason='checked')['released_name']
            except Exception as error:   # noqa: BLE001
                outcome['release'] = error

        def recover():
            try:
                with self.instance() as other:
                    outcome['recover'] = other.recover_release(asset)
                outcome['recovered_at'] = time.monotonic()
            except Exception as error:   # noqa: BLE001
                outcome['recover'] = error
        with mock.patch('super_agent.asset_assessment.os.rename', slow_rename):
            first = threading.Thread(target=release)
            releaser['thread'] = first
            first.start()
            self.assertTrue(in_rename.wait(10))
            self.assertEqual(self.released(), ['.' + asset + '.png.partial'])   # the releaser's file, half way
            self.assertEqual(self.a.release_state(asset), 'releasing')
            second = threading.Thread(target=recover)
            second.start()
            time.sleep(0.5)
            self.assertTrue(second.is_alive())                                   # waiting, not unlinking the releaser's file
            self.assertEqual(self.released(), ['.' + asset + '.png.partial'])
            released_at = time.monotonic()
            proceed.set()
            first.join(10)
            second.join(10)
        self.assertEqual(outcome['release'], asset + '.png')
        self.assertEqual(outcome['recover'], 'released')
        self.assertGreaterEqual(outcome['recovered_at'], released_at)
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual((self.release_root / (asset + '.png')).read_bytes(), PNG)
        self.assertEqual(stat.S_IMODE((self.release_root / (asset + '.png')).stat().st_mode), 0o400)
        self.assertEqual(self.states(asset), ['releasing', 'released'])

    def test_simultaneous_recoveries_finish_once(self):
        from unittest import mock
        asset = self.ready()
        self.crashed_after_the_record(asset)
        real_rename = os.rename
        barrier, results = threading.Barrier(4), []

        def slow_rename(*args, **kwargs):
            time.sleep(0.3)   # a wide window between the temporary file and the rename
            return real_rename(*args, **kwargs)

        def recover():
            try:
                with self.instance() as other:
                    barrier.wait(10)
                    results.append(other.recover_release(asset))
            except Exception as error:   # noqa: BLE001
                results.append(error)
        with mock.patch('super_agent.asset_assessment.os.rename', slow_rename):
            threads = [threading.Thread(target=recover) for _ in range(4)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(30)
        self.assertEqual(results, ['released'] * 4)
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual(self.states(asset), ['releasing', 'released'])   # recorded once, not once per recovery
        self.assertEqual((self.release_root / (asset + '.png')).read_bytes(), PNG)

    def test_a_release_and_recoveries_started_together_agree(self):
        from unittest import mock
        asset = self.ready()
        real_rename = os.rename
        barrier, results = threading.Barrier(5), []

        def slow_rename(*args, **kwargs):
            time.sleep(0.2)
            return real_rename(*args, **kwargs)

        def work(kind):
            try:
                with self.instance() as other:
                    barrier.wait(10)
                    if kind == 'release':
                        results.append(('release', other.release(asset, approver='owner-reviewer', reason='checked')['released_name']))
                    else:
                        results.append(('recover', other.recover_release(asset)))
            except AssessmentError as error:
                results.append((kind, 'refused: %s' % error))
        with mock.patch('super_agent.asset_assessment.os.rename', slow_rename):
            threads = [threading.Thread(target=work, args=(kind,)) for kind in ('release',) * 2 + ('recover',) * 3]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(30)
        self.assertEqual(len(results), 5)
        self.assertEqual(sum(1 for kind, value in results if kind == 'release' and value == asset + '.png'), 1)   # exactly one release
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual(self.a.release_state(asset), 'released')
        self.assertEqual(self.states(asset).count('released'), 1)
        self.assertEqual(self.a.db.execute('SELECT count(*) FROM releases').fetchone()[0], 1)

    def test_the_lock_excludes_another_process(self):
        import subprocess
        import sys
        asset = self.ready()
        probe = ('import fcntl, os, sys\nfd = os.open(sys.argv[1], os.O_RDWR)\n'
                 'try:\n    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n    print("free")\n'
                 'except BlockingIOError:\n    print("blocked")\n')
        from super_agent import stable_lock
        lock = stable_lock.lock_path(self.quarantine_root, 'release')
        self.assertEqual(os.path.dirname(lock), str(self.quarantine_root.parent))   # outside the quarantine directory
        with self.a._asset_lock(asset):
            held = subprocess.run([sys.executable, '-c', probe, lock], capture_output=True, text=True, timeout=30)
        free = subprocess.run([sys.executable, '-c', probe, lock], capture_output=True, text=True, timeout=30)
        self.assertEqual((held.stdout.strip(), free.stdout.strip()), ('blocked', 'free'))
        self.assertEqual(stat.S_IMODE(os.stat(lock).st_mode), 0o600)

    def test_a_lock_that_stays_held_refuses_instead_of_waiting_forever(self):
        from unittest import mock
        import super_agent.asset_assessment as module
        asset = self.ready()
        outcome = {}
        with mock.patch.object(module, 'LOCK_TIMEOUT', 0.3), self.a._asset_lock(asset):
            def attempt():
                try:
                    with self.instance() as other:
                        other.release(asset, approver='owner-reviewer', reason='checked')
                except AssessmentError as error:
                    outcome['error'] = str(error)
            thread = threading.Thread(target=attempt)
            thread.start()
            thread.join(10)
        self.assertIn('in progress', outcome['error'])
        self.assertEqual((self.a.release_state(asset), self.released()), (None, []))   # nothing was recorded or written

    def test_an_asset_id_is_checked_before_it_becomes_a_file_name(self):
        for bad in ('../x', 'a' * 31, 'A' * 32, '', None, 5, 'x/' + 'a' * 30):
            with self.subTest(asset=bad), self.assertRaises(AssessmentError):
                self.a.recover_release(bad)
            with self.subTest(release=bad), self.assertRaises(AssessmentError):
                self.a.release(bad, approver='owner-reviewer', reason='checked')
        self.assertEqual([p.name for p in self.quarantine_root.parent.iterdir() if p.name.endswith('.lock')], [])

    def test_the_lock_stays_the_same_when_the_quarantine_directory_is_replaced(self):
        """Regression (fails with the lock file inside the quarantine): another process holds the release lock; the quarantine
        directory is renamed away and recreated; a release must still be excluded, because the lock is in the parent."""
        from unittest import mock
        import super_agent.asset_assessment as module
        from tests import lock_probe
        asset = self.ready()
        holder = lock_probe.Holder(self, self.quarantine_root, purpose='release')
        holder.expect('held')
        moved = self.quarantine_root.parent / 'quarantine-moved'
        os.rename(self.quarantine_root, moved)
        self.quarantine_root.mkdir(mode=0o700)
        try:
            with mock.patch.object(module, 'LOCK_TIMEOUT', 0.5):
                with self.assertRaisesRegex(AssessmentError, 'in progress'):
                    self.a.release(asset, approver='owner-reviewer', reason='checked')
        finally:
            os.rmdir(self.quarantine_root)
            os.rename(moved, self.quarantine_root)
        holder.release()
        holder.expect('released')
        self.assertEqual(self.a.release(asset, approver='owner-reviewer', reason='checked')['released_name'], asset + '.png')

    # -- directory durability (fault injection: a failing fsync, not a power cut) ------------------------------
    def directory_fsync_fails(self):
        """os.fsync that raises for a directory descriptor (the call that makes a rename durable), and works for files."""
        from unittest import mock
        real = os.fsync

        def fsync(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError(5, 'injected: directory fsync failed')
            return real(fd)
        return mock.patch('super_agent.asset_assessment.os.fsync', fsync)

    def test_a_failed_directory_fsync_in_release_leaves_a_recoverable_releasing_state(self):
        asset = self.ready()
        with self.directory_fsync_fails():
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        self.assertEqual(self.a.release_state(asset), 'releasing')   # never recorded released before the rename was durable
        self.assertEqual(self.released(), [asset + '.png'])
        self.assertEqual(self.a.recover_release(asset), 'released')

    def test_recovery_fsyncs_the_directory_before_recording_released(self):
        from unittest import mock
        asset, final = self.interrupted_after_the_file()
        with self.directory_fsync_fails():
            with self.assertRaises(OSError):
                self.a.recover_release(asset)   # the file is there, but its rename cannot be made durable: not recorded
        self.assertEqual(self.a.release_state(asset), 'releasing')
        calls, real_fsync, real_mark = [], os.fsync, AssetAssessment._mark

        def fsync(fd):
            calls.append('fsync-dir' if stat.S_ISDIR(os.fstat(fd).st_mode) else 'fsync-file')
            return real_fsync(fd)

        def mark(instance, asset_id, state):
            calls.append('mark-' + state)
            return real_mark(instance, asset_id, state)
        with mock.patch('super_agent.asset_assessment.os.fsync', fsync), mock.patch.object(AssetAssessment, '_mark', mark):
            self.assertEqual(self.a.recover_release(asset), 'released')
        self.assertEqual(calls, ['fsync-dir', 'mark-released'])   # the directory first, then the record

    def test_recovery_removes_a_stale_partial_next_to_a_good_final_file(self):
        asset, final = self.interrupted_after_the_file()
        stale = self.release_root / ('.' + final.name + '.partial')
        stale.write_bytes(b'half')
        self.assertEqual(self.a.recover_release(asset), 'released')
        self.assertEqual(self.released(), [final.name])

    def test_a_rewrite_during_recovery_also_ends_with_a_directory_fsync(self):
        from unittest import mock
        asset = self.ready()
        self.crashed_after_the_record(asset)   # no file at all: recovery writes it
        with self.directory_fsync_fails():
            with self.assertRaises(OSError):
                self.a.recover_release(asset)
        self.assertEqual(self.a.release_state(asset), 'releasing')
        self.assertEqual(self.a.recover_release(asset), 'released')
        self.assertEqual((self.release_root / (asset + '.png')).read_bytes(), PNG)

    # -- what recovery accepts as "already released" -----------------------------------------------------------
    def interrupted_after_the_file(self):
        from unittest import mock
        asset = self.ready()
        with mock.patch.object(AssetAssessment, '_mark', side_effect=OSError('power loss')):
            with self.assertRaises(OSError):
                self.a.release(asset, approver='owner-reviewer', reason='checked')
        return asset, self.release_root / (asset + '.png')

    def test_recovery_accepts_only_a_private_read_only_regular_file_with_the_recorded_bytes(self):
        asset, final = self.interrupted_after_the_file()
        self.assertEqual(self.a.recover_release(asset), 'released')   # the file as release() wrote it is accepted
        self.assertEqual(self.states(asset), ['releasing', 'released'])

    def test_recovery_refuses_a_final_name_that_is_not_the_file_release_wrote(self):
        from unittest import mock
        base_asset = self.ready()
        results = {}
        for name in ('writable', 'executable', 'symlink', 'directory', 'hard link', 'empty', 'fifo'):
            with self.subTest(case=name):
                asset = self.store(PNG, name=name)
                self.a.assess(asset)
                with mock.patch.object(AssetAssessment, '_mark', side_effect=OSError('power loss')):
                    with self.assertRaises(OSError):
                        self.a.release(asset, approver='owner-reviewer', reason='checked')
                final = self.release_root / (asset + '.png')
                data = final.read_bytes()
                final.unlink()
                if name == 'writable':
                    final.write_bytes(data)
                    final.chmod(0o600)
                elif name == 'executable':
                    final.write_bytes(data)
                    final.chmod(0o500)
                elif name == 'symlink':
                    target = self.release_root.parent / 'elsewhere'
                    target.write_bytes(data)
                    target.chmod(0o400)
                    final.symlink_to(target)
                elif name == 'directory':
                    final.mkdir()
                elif name == 'hard link':
                    final.write_bytes(data)
                    final.chmod(0o400)
                    os.link(final, self.release_root.parent / 'alias')
                elif name == 'empty':
                    final.write_bytes(b'')
                    final.chmod(0o400)
                else:
                    os.mkfifo(final, 0o400)
                with self.assertRaises(AssessmentError):
                    self.a.recover_release(asset)
                self.assertEqual(self.a.release_state(asset), 'releasing')   # nothing was recorded for a file nobody checked
                results[name] = True
        self.assertEqual(len(results), 7)
        self.assertIsNotNone(base_asset)

    def test_recovery_refuses_a_file_owned_by_someone_else(self):
        from unittest import mock
        asset, final = self.interrupted_after_the_file()
        row = self.a.db.execute('SELECT * FROM releases WHERE asset_id=?', (asset,)).fetchone()
        with mock.patch('super_agent.asset_assessment.os.geteuid', return_value=os.geteuid() + 1):
            with self.assertRaises(AssessmentError):
                self.a._final_file_is_the_release(row)
        self.assertTrue(self.a._final_file_is_the_release(row))


class ClamdProtocolTests(unittest.TestCase):
    def daemon(self, reply):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        path = os.path.join(temporary.name, 'clamd.sock')
        received = []

        class Handler(socketserver.BaseRequestHandler):
            def handle(self):
                command = b''
                while not command.endswith(b'\0'):
                    command += self.request.recv(1)
                if command == b'zVERSION\0':
                    self.request.sendall(b'ClamAV 1.0.3/27101/Mon Nov 13 09:38:43 2026\0')
                    return
                data = b''
                while True:
                    size = struct.unpack('>I', self.request.recv(4, 0x100))[0]
                    if size == 0:
                        break
                    block = b''
                    while len(block) < size:
                        block += self.request.recv(size - len(block))
                    data += block
                received.append(data)
                self.request.sendall(reply + b'\0')
        server = socketserver.UnixStreamServer(path, Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return ClamdScanner(path, timeout=5), received

    def test_ok_found_and_error_replies(self):
        expected_date = datetime(2026, 11, 13, 9, 38, 43, tzinfo=timezone.utc).timestamp()
        scanner, received = self.daemon(b'stream: OK')
        verdict = scanner.scan(PNG * 5000)   # more than one 64 KiB chunk
        self.assertEqual(verdict, ScanVerdict('ClamAV 1.0.3', 27101, expected_date, True, None))
        self.assertEqual(received, [PNG * 5000])
        scanner, _ = self.daemon(b'stream: Win.Test.EICAR_HDB-1 FOUND')
        self.assertEqual((scanner.scan(b'x').clean, scanner.scan(b'x').finding), (False, 'Win.Test.EICAR_HDB-1'))
        scanner, _ = self.daemon(b'INSTREAM size limit exceeded. ERROR')
        with self.assertRaises(AssessmentError):
            scanner.scan(b'x')

    def test_relative_socket_paths_and_unbounded_timeouts_are_refused(self):
        for kwargs in ({'socket_path': 'clamd.sock'}, {'socket_path': '/run/clamd.sock', 'timeout': 0}):
            with self.subTest(kwargs=kwargs), self.assertRaises(AssessmentError):
                ClamdScanner(**kwargs)


if __name__ == '__main__':
    unittest.main()
