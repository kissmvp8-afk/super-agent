"""Scan, assess and release quarantined attachments (docs/quarantine-scan-release.md). Default off.

Nothing here executes, opens, converts or unpacks a file. Bytes go only to a local clamd over its Unix socket. The quarantine
(asset_quarantine.py) is not changed: its records stay 'quarantined'; assessments and releases are separate append-only records.
"""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import re
import socket
import sqlite3
import stat
import struct
import time

from . import stable_lock
from .asset_quarantine import AssetError, AssetQuarantine

MAX_BYTES = 20 * 1024 * 1024
_ASSET_ID = re.compile(r'[0-9a-f]{32}\Z')
LOCK_TIMEOUT = 30   # seconds a release or recovery waits for another one
LOCK_PURPOSE = 'release'   # the lock file is <parent>/.<quarantine name>.release.lock (super_agent/stable_lock.py)
EXTENSIONS = {'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf'}
VERDICTS = ('clean', 'infected', 'type_rejected', 'error')


class AssessmentError(AssetError):
    pass


@dataclass(frozen=True)
class ScanVerdict:
    engine: str
    signature_version: int
    signature_date: float    # epoch seconds of the signature database
    clean: bool
    finding: str | None      # signature name when not clean


def type_check(media_type, data):
    """(True, '') when `data` is a structurally plausible file of `media_type` without PDF active content; else (False, reason)."""
    if type(data) is not bytes or not 0 < len(data) <= MAX_BYTES:
        return False, 'size'
    if media_type == 'image/png':
        if not data.startswith(b'\x89PNG\r\n\x1a\n') or data[8:16] != b'\x00\x00\x00\rIHDR':
            return False, 'png_header'
        if not data.endswith(b'\x00\x00\x00\x00IEND\xaeB`\x82'):
            return False, 'png_end'
        return True, ''
    if media_type == 'image/jpeg':
        if not data.startswith(b'\xff\xd8\xff') or not data.endswith(b'\xff\xd9'):
            return False, 'jpeg_markers'
        return True, ''
    if media_type == 'application/pdf':
        # PDF names can be hex-escaped (/Java#53cript) and objects can sit compressed in object streams, so a byte search cannot
        # tell what a PDF contains. Without a parser that decodes and normalizes the whole file, no PDF is releasable: it stays in
        # quarantine (docs/quarantine-scan-release.md, section 2).
        return False, 'pdf_release_not_supported'
    return False, 'type_not_allowed'


class ClamdScanner:
    """A running clamd over its local Unix socket: zVERSION and zINSTREAM. No subprocess, no TCP, no file path sent."""

    def __init__(self, socket_path, *, timeout=30):
        path = Path(socket_path)
        if not path.is_absolute():
            raise AssessmentError('absolute clamd socket path required')
        if type(timeout) not in (int, float) or not 0 < timeout <= 300:
            raise AssessmentError('bounded timeout required')
        self.socket_path, self.timeout = str(path), timeout

    def _exchange(self, command, payload=None):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(self.timeout)
            connection.connect(self.socket_path)
            connection.sendall(command)
            if payload is not None:
                for start in range(0, len(payload), 65536):
                    block = payload[start:start + 65536]
                    connection.sendall(struct.pack('>I', len(block)) + block)
                connection.sendall(struct.pack('>I', 0))
            reply = b''
            while not reply.endswith(b'\0'):
                part = connection.recv(4096)
                if not part or len(reply) > 4096:
                    raise AssessmentError('incomplete clamd reply')
                reply += part
        return reply[:-1].decode('utf-8', 'strict')

    def version(self):
        """('ClamAV x.y.z', signature version, signature date as epoch seconds)."""
        text = self._exchange(b'zVERSION\0')
        parts = text.split('/')
        if len(parts) != 3 or not parts[0].startswith('ClamAV ') or not parts[1].isdigit():
            raise AssessmentError('unexpected clamd version reply')
        date = datetime.strptime(parts[2].strip(), '%a %b %d %H:%M:%S %Y').replace(tzinfo=timezone.utc).timestamp()
        return parts[0], int(parts[1]), date

    def scan(self, data):
        engine, version, date = self.version()
        text = self._exchange(b'zINSTREAM\0', data)
        if text == 'stream: OK':
            return ScanVerdict(engine, version, date, True, None)
        if text.startswith('stream: ') and text.endswith(' FOUND'):
            return ScanVerdict(engine, version, date, False, text[len('stream: '):-len(' FOUND')][:200])
        raise AssessmentError('clamd did not return OK or FOUND')


class AssetAssessment:
    """Append-only assessments and releases for one quarantine. Off unless constructed with enabled=True (reviewed code)."""

    def __init__(self, quarantine, *, scanner, release_root, approvers, enabled=False, max_signature_age=86400,
                 max_assessment_age=3600, clock=time.time):
        if type(quarantine) is not AssetQuarantine or type(enabled) is not bool:
            raise AssessmentError('quarantine and explicit enablement required')
        release = Path(release_root)
        if not release.is_absolute() or release.is_symlink():
            raise AssessmentError('private absolute release directory required')
        meta = release.stat()
        if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) & 0o077:
            raise AssessmentError('private release directory required')
        if release.resolve() == quarantine.root.resolve():
            raise AssessmentError('release directory must differ from the quarantine')
        self.approvers = frozenset(approvers)
        if not self.approvers or any(type(a) is not str or not a.strip() for a in self.approvers):
            raise AssessmentError('explicit approver allowlist required')
        self.q, self.scanner, self.release_root, self.enabled = quarantine, scanner, release, enabled
        self.max_signature_age, self.max_assessment_age, self.clock = max_signature_age, max_assessment_age, clock
        path = quarantine.root / 'assessments.sqlite'
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            meta = os.fstat(fd)
            if not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o600:
                raise AssessmentError('private assessment file required')
        finally:
            os.close(fd)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS assessments (
          sequence INTEGER PRIMARY KEY, asset_id TEXT NOT NULL, sha256 TEXT NOT NULL,
          verdict TEXT NOT NULL CHECK(verdict IN ('clean','infected','type_rejected','error')), reason TEXT NOT NULL,
          engine TEXT, signature_version INTEGER, signature_date REAL, assessed_at REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS releases (
          asset_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, assessment INTEGER NOT NULL REFERENCES assessments(sequence),
          approver TEXT NOT NULL, reason TEXT NOT NULL, released_name TEXT NOT NULL, released_at REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS release_states (
          asset_id TEXT NOT NULL REFERENCES releases(asset_id), state TEXT NOT NULL CHECK(state IN ('releasing','released')),
          recorded_at REAL NOT NULL);
        CREATE TRIGGER IF NOT EXISTS release_states_no_update BEFORE UPDATE ON release_states BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS release_states_no_delete BEFORE DELETE ON release_states BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS assessments_no_update BEFORE UPDATE ON assessments BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS assessments_no_delete BEFORE DELETE ON assessments BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS releases_no_update BEFORE UPDATE ON releases BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS releases_no_delete BEFORE DELETE ON releases BEGIN SELECT RAISE(ABORT,'append only'); END;
        ''')

    def close(self):
        self.db.close()

    def _stored(self, asset_id):
        """(quarantine record, bytes): one O_NOFOLLOW read, checked against the record's size and sha256."""
        record = self.q.db.execute('SELECT * FROM assets WHERE asset_id=?', (asset_id,)).fetchone()
        if record is None:
            raise AssessmentError('unknown asset')
        fd = os.open(self.q.root / (record['asset_id'] + '.quarantine'), os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            meta = os.fstat(fd)
            if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o600
                    or meta.st_size != record['size'] or meta.st_size > MAX_BYTES):
                raise AssessmentError('quarantine integrity check failed')
            chunks, total = [], 0
            while block := os.read(fd, 65536):
                chunks.append(block)
                total += len(block)
                if total > MAX_BYTES:
                    raise AssessmentError('quarantine integrity check failed')
        finally:
            os.close(fd)
        data = b''.join(chunks)
        if hashlib.sha256(data).hexdigest() != record['sha256']:
            raise AssessmentError('quarantine digest mismatch')
        return record, data

    def _record(self, record, verdict, reason, scan=None):
        with self.db:
            cursor = self.db.execute(
                'INSERT INTO assessments(asset_id,sha256,verdict,reason,engine,signature_version,signature_date,assessed_at) '
                'VALUES (?,?,?,?,?,?,?,?)',
                (record['asset_id'], record['sha256'], verdict, reason, scan.engine if scan else None,
                 scan.signature_version if scan else None, scan.signature_date if scan else None, self.clock()))
        return dict(self.db.execute('SELECT * FROM assessments WHERE sequence=?', (cursor.lastrowid,)).fetchone())

    def assess(self, asset_id):
        """Type rules, then the scan, on one read of the stored bytes. Records and returns the verdict; never raises for a bad file."""
        if self.enabled is not True:
            raise AssessmentError('assessment disabled')
        record, data = self._stored(asset_id)
        ok, reason = type_check(record['media_type'], data)
        if not ok:
            return self._record(record, 'type_rejected', reason)
        try:
            scan = self.scanner.scan(data)
            if type(scan) is not ScanVerdict:
                raise AssessmentError('scanner verdict required')
        except Exception:
            return self._record(record, 'error', 'scanner_unavailable')
        if not 0 <= self.clock() - scan.signature_date <= self.max_signature_age:
            return self._record(record, 'error', 'stale_signatures', scan)
        if not scan.clean:
            return self._record(record, 'infected', scan.finding or 'found', scan)
        return self._record(record, 'clean', '', scan)

    def release(self, asset_id, *, approver, reason):
        """Human-approved copy of a freshly assessed clean file to the release directory (0400). Never automatic, never executable.

        A recoverable state machine (releasing -> released), so a crash never leaves a file without a record or a record without
        its file: 1) in ONE write transaction (serialized against every other release and assessment of this quarantine) check the
        latest assessment and record `releasing`; 2) write the bytes to a temporary name, fsync, rename to the final name, fsync the
        directory; 3) record `released`. recover_release() finishes or cleans an interrupted 2) or 3)."""
        if self.enabled is not True:
            raise AssessmentError('release disabled')
        if approver not in self.approvers:
            raise AssessmentError('approver not allowed')
        if type(reason) is not str or not reason.strip() or len(reason) > 1000:
            raise AssessmentError('release reason required')
        with self._asset_lock(asset_id):   # one release or recovery of this asset at a time, from the first read to the last record
            record, data = self._stored(asset_id)
            if not type_check(record['media_type'], data)[0]:
                raise AssessmentError('type rules do not allow releasing this file')
            name = '%s.%s' % (asset_id, EXTENSIONS[record['media_type']])
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')   # serializes the decision against concurrent assessments
                latest = self.db.execute('SELECT * FROM assessments WHERE asset_id=? ORDER BY sequence DESC LIMIT 1', (asset_id,)).fetchone()
                if (latest is None or latest['verdict'] != 'clean' or latest['sha256'] != record['sha256']
                        or not 0 <= self.clock() - latest['assessed_at'] <= self.max_assessment_age):
                    raise AssessmentError('a fresh clean assessment of these exact bytes is required')
                if self.db.execute('SELECT 1 FROM releases WHERE asset_id=?', (asset_id,)).fetchone():
                    raise AssessmentError('already released or being released')
                self.db.execute('INSERT INTO releases VALUES (?,?,?,?,?,?,?)',
                                (asset_id, record['sha256'], latest['sequence'], approver, reason, name, self.clock()))
                self.db.execute("INSERT INTO release_states VALUES (?, 'releasing', ?)", (asset_id, self.clock()))
            self._write_release(name, data)
            self._mark(asset_id, 'released')
        return {'asset_id': asset_id, 'released_name': name, 'sha256': record['sha256'], 'executed': False}

    @contextmanager
    def _asset_lock(self, asset_id):
        """The release lock of this quarantine (super_agent/stable_lock.py): an exclusive flock on the file
        `<parent of the quarantine>/.<quarantine name>.release.lock`, OUTSIDE the quarantine directory, so replacing that directory
        cannot give two releases two different locks. Held for a whole release or recovery (from the first read to the last record);
        it serializes release/recover and recover/recover across threads, connections and processes. Waits up to LOCK_TIMEOUT
        seconds, then refuses. The asset id is checked before anything else."""
        if type(asset_id) is not str or not _ASSET_ID.match(asset_id):
            raise AssessmentError('unknown asset')
        with ExitStack() as stack:
            try:
                stack.enter_context(stable_lock.held(self.q.root, purpose=LOCK_PURPOSE, exclusive=True, timeout=LOCK_TIMEOUT,
                                                     create=True))
            except stable_lock.LockUnavailable as error:
                if 'held by someone else' in str(error):
                    raise AssessmentError('another release of this asset is in progress') from None
                raise AssessmentError('the release lock is not usable: %s' % error) from None
            yield

    @contextmanager
    def _release_directory(self):
        """The release directory, reached from / with O_NOFOLLOW at every level, as one descriptor for a whole step."""
        try:
            directory, _ = stable_lock.pin(stable_lock.key(self.release_root))
        except OSError:
            raise AssessmentError('release directory not usable') from None
        try:
            yield directory
        finally:
            os.close(directory)

    def _write_release(self, name, data):
        """Temporary file, fsync, rename, then fsync the directory: the final name is complete, and durable, before it is recorded."""
        with self._release_directory() as directory:
            temporary = '.%s.partial' % name
            try:
                os.unlink(temporary, dir_fd=directory)   # a leftover from an interrupted attempt: never trusted
            except FileNotFoundError:
                pass
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o400, dir_fd=directory)
            try:
                view = memoryview(data)
                while view:
                    view = view[os.write(fd, view):]
                os.fsync(fd)
            finally:
                os.close(fd)
            os.rename(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)   # appears complete or not at all
            os.fsync(directory)   # the rename itself is durable before `released` can be recorded

    def _settle_directory(self, name):
        """Recovery found the final file already there: remove a stale temporary file and fsync the directory, so the earlier rename
        (which may not have been made durable before the crash) is durable before `released` is recorded."""
        with self._release_directory() as directory:
            try:
                os.unlink('.%s.partial' % name, dir_fd=directory)
            except FileNotFoundError:
                pass
            os.fsync(directory)

    def _mark(self, asset_id, state):
        with self.db:
            self.db.execute('INSERT INTO release_states VALUES (?, ?, ?)', (asset_id, state, self.clock()))

    def release_state(self, asset_id):
        row = self.db.execute('SELECT state FROM release_states WHERE asset_id=? ORDER BY rowid DESC LIMIT 1', (asset_id,)).fetchone()
        return None if row is None else row[0]

    def recover_release(self, asset_id):
        """Finish an interrupted release idempotently, under the same per-asset lock as release(). `releasing` with the final file
        holding the recorded bytes -> `released`; without it (or with a partial file) -> the bytes are re-read from quarantine, checked
        against the recorded sha256 and written again, then `released`. A released asset is left alone. The final file counts only if
        it is a regular file, owned by this user, mode 0400, with one link and the recorded sha256; anything else is refused for
        reconciliation by hand. Needs the switch, like release()."""
        if self.enabled is not True:
            raise AssessmentError('release disabled')
        with self._asset_lock(asset_id):
            state = self.release_state(asset_id)   # read under the lock: another recovery may just have finished
            if state != 'releasing':
                return state
            row = self.db.execute('SELECT * FROM releases WHERE asset_id=?', (asset_id,)).fetchone()
            if self._final_file_is_the_release(row):
                self._settle_directory(row['released_name'])   # its rename may not have been durable yet
            else:
                record, data = self._stored(asset_id)
                if record['sha256'] != row['sha256']:
                    raise AssessmentError('quarantine bytes differ from the release record')
                self._write_release(row['released_name'], data)   # ends with the directory fsync
            self._mark(asset_id, 'released')   # only after the directory entry is durable
            return 'released'

    def _final_file_is_the_release(self, row):
        """True when the final name holds exactly the released file; False when it is absent; refuses anything else."""
        with self._release_directory() as directory:
            try:
                fd = os.open(row['released_name'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory)
            except FileNotFoundError:
                return False
            except OSError:
                raise AssessmentError('the released name is not a plain file; reconcile by hand') from None
            try:
                meta = os.fstat(fd)
                if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o400
                        or meta.st_nlink != 1 or meta.st_size > MAX_BYTES):
                    raise AssessmentError('the released name is not a private read-only regular file; reconcile by hand')
                digest = hashlib.sha256()
                while block := os.read(fd, 65536):
                    digest.update(block)
            finally:
                os.close(fd)
            if digest.hexdigest() != row['sha256']:
                raise AssessmentError('the released name holds other bytes; reconcile by hand')
            return True
