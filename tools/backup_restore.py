"""Backup, verification, retention and restore of databases, configuration and release directories (docs/ops-backup-restore.md).

    python tools/backup_restore.py backup  --config FILE --dest DIR [--keep-days 14] [--keep-min 3]
    python tools/backup_restore.py verify  --set DIR
    python tools/backup_restore.py prune   --dest DIR [--keep-days 14] [--keep-min 3] [--dry-run]
    python tools/backup_restore.py restore --set DIR --target NEW_EMPTY_DIR

The configuration (JSON) names what to back up; nothing is built in, and no key, token or password is in this file:
    {"sqlite": {"hub": "/abs/hub.db", ...}, "files": {"pairing": "/abs/owner-pairing.json", ...},
     "directories": {"release": "/abs/releases/2026-11-14", ...}}

- SQLite files are copied with SQLite's online backup API from a read-only connection: a consistent snapshot even while a service
  writes, never a half-written file. The copy is checked with PRAGMA integrity_check.
- Files and directories are copied as they are; a directory becomes a tar archive. Symlinks are refused (never followed).
- Every set gets MANIFEST.json (size and sha256 of each item, plus the sha256 of the manifest in MANIFEST.sha256). verify recomputes
  all of them.
- Backup sets are private: directory 0700, files 0600, because configuration can contain credentials. Copies leaving the machine must
  be encrypted by the operator's own tool and key (not in this repository).
- restore writes only into a NEW, EMPTY target directory after verify passes; it never overwrites a live path. Putting restored files
  in place is a separate, manual step with the services stopped (docs/ops-backup-restore.md).
- The manifest is parsed strictly (exact keys per kind, no duplicate keys, item files named <name>.<kind suffix> only), so a crafted
  manifest cannot point outside the set; restore writes only <target>/<item name> (exclusive create, no links followed), and an
  archive may only contain regular files and directories under its own item name.
- prune works only in a directory marked as a backup destination (BACKUP-DESTINATION, written by the first backup into an empty
  directory). It deletes whole sets older than --keep-days, but always keeps the --keep-min newest; only directories identified as
  sets (manifest checksum, schema, creation time equal to the directory name, exact file list) count and can be deleted, file by file;
  anything else is reported as unrecognized and left alone. --dry-run lists only.
"""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import sys
import tarfile
import tempfile

NAME = re.compile(r'[a-z0-9][a-z0-9_-]{0,63}\Z')
SET_NAME = re.compile(r'\d{8}T\d{6}Z\Z')
KINDS = ('sqlite', 'files', 'directories')
FORMAT = 'super-agent-backup/1'
MARKER = 'BACKUP-DESTINATION'
SUFFIX = {'sqlite': '.sqlite', 'file': '.file', 'directory': '.tar'}
# extractall(filter=...) was added in Python 3.12 and backported to 3.11.4 and 3.10.12.
TAR_FILTER_SUPPORTED = sys.version_info >= (3, 11, 4) or (3, 10, 12) <= sys.version_info[:3] < (3, 11, 0)
ITEM_KEYS = {'kind', 'source', 'file', 'size', 'sha256'}
SHA256 = re.compile(r'[0-9a-f]{64}\Z')
MODE = re.compile(r'0o[0-7]{1,4}\Z')


class BackupError(ValueError):
    pass


READ_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC   # never follows a link, never blocks on a FIFO
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
MAX_SQLITE_CHECK = 1 << 30   # SQLite copies are integrity-checked in memory, from the bytes that were digested


def _set_time(name):
    """The UTC time a set name stands for, or BackupError: the pattern AND a real calendar date and time (not 20261399T...)."""
    if type(name) is not str or not SET_NAME.match(name):
        raise BackupError('not a set name: %r' % name)
    try:
        moment = datetime.strptime(name, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc)
    except ValueError:
        raise BackupError('not a real date and time: %s' % name) from None
    if moment.strftime('%Y%m%dT%H%M%SZ') != name:
        raise BackupError('not a canonical set name: %s' % name)
    return moment


def _open_regular(name, what, *, dir_fd=None):
    """(descriptor, stat) of a regular file, opened ONCE with O_NOFOLLOW|O_NONBLOCK and checked on the descriptor: a symlink is
    refused, a FIFO or device cannot block the open, and a file replaced after any earlier check is judged by what was opened."""
    try:
        fd = os.open(name, READ_FLAGS, dir_fd=dir_fd)
    except OSError as error:
        raise BackupError('%s cannot be opened as a plain file (%s)' % (what, type(error).__name__)) from None
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode):
        os.close(fd)
        raise BackupError('only regular files belong in a set: %s' % what)
    return fd, info


def _digest_fd(fd):
    digest = hashlib.sha256()
    os.lseek(fd, 0, os.SEEK_SET)
    while block := os.read(fd, 1 << 20):
        digest.update(block)
    return digest.hexdigest()


def _digest(path):
    fd, _ = _open_regular(path, str(path))
    try:
        return _digest_fd(fd)
    finally:
        os.close(fd)


def _read_small(name, what, *, dir_fd, limit=1 << 20):
    fd, info = _open_regular(name, what, dir_fd=dir_fd)
    try:
        if info.st_size > limit:
            raise BackupError('%s is too large' % what)
        data = os.read(fd, limit + 1)
        if len(data) > limit:
            raise BackupError('%s is too large' % what)
        return data
    finally:
        os.close(fd)


def _open_set(set_dir):
    """The set directory as one descriptor (O_NOFOLLOW), checked on the descriptor: private, owned by this user."""
    try:
        fd = os.open(set_dir, DIRECTORY_FLAGS)
    except OSError:
        raise BackupError('a set must be a plain directory: %s' % set_dir) from None
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
        os.close(fd)
        raise BackupError('private directory (0700, owned by this user, not a link) required: %s' % set_dir)
    return fd


def _private_directory(path, *, create=False):
    path = Path(path)
    if create:
        path.mkdir(mode=0o700, parents=False, exist_ok=False)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise BackupError('private directory (0700, owned by this user, not a link) required: %s' % path)
    return path


def _strict_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise BackupError('duplicate key in JSON: %s' % key)
        value[key] = item
    return value


def _strict_json(raw):
    def constant(name):
        raise BackupError('non-standard JSON constant: %s' % name)
    try:
        return json.loads(raw, object_pairs_hook=_strict_object, parse_constant=constant)
    except RecursionError:
        raise BackupError('manifest: nested too deeply') from None


def _check_manifest(manifest):
    """Exact schema: nothing in a manifest may name a path; every item file name follows from the item name and kind."""
    if type(manifest) is not dict or set(manifest) != {'format', 'created', 'items'} or manifest['format'] != FORMAT:
        raise BackupError('manifest: unknown format')
    if type(manifest['created']) is not str or not SET_NAME.match(manifest['created']):
        raise BackupError('manifest: bad creation time')
    _set_time(manifest['created'])   # a real date and time
    items = manifest['items']
    if type(items) is not dict or not items:
        raise BackupError('manifest: items required')
    for name, item in items.items():
        if (not NAME.match(name) or type(item) is not dict or type(item.get('kind')) is not str   # a list or dict is unhashable
                or item['kind'] not in SUFFIX):
            raise BackupError('manifest: bad item name or kind')
        keys = ITEM_KEYS | ({'mode'} if item['kind'] == 'file' else set())
        if set(item) != keys:
            raise BackupError('manifest: unexpected or missing fields in %s' % name)
        if item['file'] != name + SUFFIX[item['kind']]:
            raise BackupError('manifest: item %s must be stored as %s' % (name, name + SUFFIX[item['kind']]))
        if type(item['source']) is not str or not os.path.isabs(item['source']):
            raise BackupError('manifest: bad source of %s' % name)
        if type(item['size']) is not int or item['size'] < 0 or type(item['sha256']) is not str \
                or not SHA256.match(item['sha256']):
            raise BackupError('manifest: bad size or checksum of %s' % name)
        if item['kind'] == 'file' and (type(item['mode']) is not str or not MODE.match(item['mode'])):
            raise BackupError('manifest: bad mode of %s' % name)
    return manifest


def _read_manifest(set_dir, *, set_fd=None):
    """The checked manifest of a set, read through the set's descriptor (links refused, FIFOs cannot block)."""
    own = set_fd is None
    fd = _open_set(set_dir) if own else set_fd
    try:
        raw = _read_small('MANIFEST.json', 'the manifest', dir_fd=fd)
        try:
            recorded = _read_small('MANIFEST.sha256', 'the manifest checksum', dir_fd=fd, limit=128).decode('ascii')
        except UnicodeError:
            raise BackupError('manifest checksum mismatch') from None
        if recorded != hashlib.sha256(raw).hexdigest() + '\n':
            raise BackupError('manifest checksum mismatch')
        try:
            manifest = _check_manifest(_strict_json(raw))
        except (TypeError, KeyError, AttributeError, UnicodeError):   # whatever shape the document has, a refusal, not a crash
            raise BackupError('manifest: malformed') from None
        expected = {'MANIFEST.json', 'MANIFEST.sha256'} | {item['file'] for item in manifest['items'].values()}
        if set(os.listdir(fd)) != expected:
            raise BackupError('the set holds files the manifest does not name, or misses some')
        for name in expected:
            if not stat.S_ISREG(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise BackupError('only regular files belong in a set: %s' % name)
        return manifest
    finally:
        if own:
            os.close(fd)


def _destination(dest, *, create_marker=False):
    """A backup destination is a private directory carrying the marker; the first backup marks an empty directory."""
    dest = _private_directory(dest)
    marker = dest / MARKER
    if not os.path.lexists(marker):
        if not create_marker or os.listdir(dest):
            raise BackupError('not a backup destination (no %s): %s' % (MARKER, dest))
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as stream:
            stream.write(FORMAT + '\n')
    info = os.lstat(marker)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or marker.read_text() != FORMAT + '\n':
        raise BackupError('backup destination marker is not trusted: %s' % marker)
    return dest


def load_config(path):
    value = _strict_json(Path(path).read_text(encoding='utf-8'))
    if type(value) is not dict or not set(value) <= set(KINDS) or not value:
        raise BackupError('config: an object with sqlite, files and/or directories is required')
    names = set()
    for kind in value:
        if type(value[kind]) is not dict:
            raise BackupError('config: %s must be an object of name -> absolute path' % kind)
        for name, source in value[kind].items():
            if not NAME.match(name) or name in names:
                raise BackupError('config: names must be unique, lowercase, [a-z0-9_-]')
            if type(source) is not str or not os.path.isabs(source):
                raise BackupError('config: %s must be an absolute path' % name)
            names.add(name)
    return value


def _no_links(path):
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode):
        raise BackupError('symlinks are not followed: %s' % path)
    return info


def _copy_sqlite(source, target):
    _no_links(source)
    reader = sqlite3.connect('file:%s?mode=ro' % source, uri=True, timeout=30)
    writer = sqlite3.connect(target)
    try:
        reader.backup(writer)
        # The copy inherits WAL mode; a single self-contained file is what a backup should be (and opening it later must not
        # create -wal/-shm files next to it).
        if writer.execute('PRAGMA journal_mode=DELETE').fetchone()[0] != 'delete':
            raise BackupError('could not make the copy self-contained: %s' % source)
        if writer.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise BackupError('integrity check failed on the copy of %s' % source)
    finally:
        writer.close()
        reader.close()


def _tar_filter(member):
    if member.issym() or member.islnk() or member.isdev() or member.isfifo():
        raise BackupError('links and special files are not archived: %s' % member.name)
    member.uid = member.gid = 0
    member.uname = member.gname = ''
    return member


def backup(config, dest, *, now=None):
    dest = _destination(dest, create_marker=True)
    moment = (now or datetime.now(timezone.utc)).strftime('%Y%m%dT%H%M%SZ')
    work = _private_directory(dest / ('.incomplete-' + moment), create=True)
    old_umask = os.umask(0o077)
    try:
        items = {}
        for name, source in config.get('sqlite', {}).items():
            target = work / (name + '.sqlite')
            _copy_sqlite(source, target)
            items[name] = {'kind': 'sqlite', 'source': source, 'file': target.name}
        for name, source in config.get('files', {}).items():
            info = _no_links(source)
            if not stat.S_ISREG(info.st_mode):
                raise BackupError('regular file required: %s' % source)
            target = work / (name + '.file')
            shutil.copyfile(source, target, follow_symlinks=False)
            items[name] = {'kind': 'file', 'source': source, 'file': target.name, 'mode': oct(stat.S_IMODE(info.st_mode))}
        for name, source in config.get('directories', {}).items():
            if not stat.S_ISDIR(_no_links(source).st_mode):
                raise BackupError('directory required: %s' % source)
            target = work / (name + '.tar')
            with tarfile.open(target, 'w', format=tarfile.PAX_FORMAT) as archive:
                archive.add(source, arcname=name, recursive=True, filter=_tar_filter)
            items[name] = {'kind': 'directory', 'source': source, 'file': target.name}
        for item in items.values():
            path = work / item['file']
            os.chmod(path, 0o600)
            item.update(size=path.stat().st_size, sha256=_digest(path))
        manifest = json.dumps({'format': FORMAT, 'created': moment, 'items': items}, indent=2, sort_keys=True).encode()
        (work / 'MANIFEST.json').write_bytes(manifest)
        (work / 'MANIFEST.sha256').write_text(hashlib.sha256(manifest).hexdigest() + '\n')
        for name in ('MANIFEST.json', 'MANIFEST.sha256'):
            os.chmod(work / name, 0o600)
        verify(work)
        final = dest / moment
        os.rename(work, final)   # the set appears complete or not at all
        return final
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    finally:
        os.umask(old_umask)


def verify(set_dir):
    """Recompute every checksum and the manifest's own; SQLite copies must pass integrity_check. Returns the manifest.
    Every file is opened once, relative to the set's descriptor, with O_NOFOLLOW|O_NONBLOCK, and judged by what was opened; the
    SQLite check runs on the very bytes that were read and digested (loaded into memory), never on the path again."""
    set_dir = _private_directory(set_dir)
    set_fd = _open_set(set_dir)
    try:
        manifest = _read_manifest(set_dir, set_fd=set_fd)
        for name, item in manifest['items'].items():
            fd, info = _open_regular(item['file'], name, dir_fd=set_fd)
            try:
                if info.st_size != item['size']:
                    raise BackupError('checksum mismatch: %s' % name)
                if item['kind'] != 'sqlite':
                    if _digest_fd(fd) != item['sha256']:
                        raise BackupError('checksum mismatch: %s' % name)
                    continue
                if info.st_size > MAX_SQLITE_CHECK:
                    raise BackupError('%s is larger than the in-memory integrity check allows (%d bytes)' % (name, MAX_SQLITE_CHECK))
                data = os.read(fd, info.st_size + 1)   # the bytes the digest covers ARE the bytes SQLite checks
                if len(data) != item['size'] or hashlib.sha256(data).hexdigest() != item['sha256']:
                    raise BackupError('checksum mismatch: %s' % name)
                db = sqlite3.connect(':memory:')
                try:
                    db.deserialize(data)   # no path at all: nothing can be swapped in between
                    if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                        raise BackupError('integrity check failed: %s' % name)
                except sqlite3.DatabaseError:
                    raise BackupError('integrity check failed: %s' % name) from None
                finally:
                    db.close()
            finally:
                os.close(fd)
        return manifest
    finally:
        os.close(set_fd)


def inventory(dest):
    """(identified sets, unrecognized names) in a backup destination. A set is identified only by its own verified manifest:
    checksum, exact schema, creation time equal to the directory name and exactly the files it names. Item checksums are not
    recomputed here (verify does that); an unidentified directory is never counted or deleted."""
    dest = _destination(dest)
    sets, unrecognized = [], []
    for name in sorted(os.listdir(dest)):
        if name == MARKER or name.startswith('.incomplete-'):
            continue
        try:
            _set_time(name)   # the pattern and a real date: anything else never takes a retention slot
            _private_directory(dest / name)
            if _read_manifest(dest / name)['created'] != name:
                raise BackupError('manifest belongs to another set')
        except (BackupError, OSError, ValueError, UnicodeError):
            unrecognized.append(name)
        else:
            sets.append(name)
    return sets, unrecognized


def _remove_set(dest, name):
    set_dir = dest / name
    manifest = _read_manifest(set_dir)   # identified again right before deletion
    if manifest['created'] != name:
        raise BackupError('manifest belongs to another set: %s' % name)
    for item in manifest['items'].values():
        os.unlink(set_dir / item['file'])
    os.unlink(set_dir / 'MANIFEST.json')
    os.unlink(set_dir / 'MANIFEST.sha256')
    os.rmdir(set_dir)   # fails, keeping the directory, if anything else appeared in it


def prune(dest, *, keep_days=14, keep_min=3, now=None, dry_run=False):
    """Identified sets older than keep_days, never the keep_min newest identified ones. Returns the names removed (or that
    would be). Unrecognized entries are neither counted nor removed (see inventory)."""
    if type(keep_days) is not int or keep_days < 1 or type(keep_min) is not int or keep_min < 1:
        raise BackupError('keep-days and keep-min must be at least 1')
    dest = _destination(dest)
    sets, _ = inventory(dest)
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=keep_days)
    removable = [name for name in sets[:-keep_min] if _set_time(name) < cutoff]
    if not dry_run:
        for name in removable:
            _remove_set(dest, name)
    return removable


def _within(path, root):
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def _copy_exclusive(source, target, mode=0o600, *, source_dir_fd=None):
    """Create target (never overwrite, never follow a link) and copy source into it; the source is opened like every set file
    (O_NOFOLLOW|O_NONBLOCK, regular files only), so a FIFO or a link swapped in cannot hang or redirect the copy."""
    source_fd, _ = _open_regular(source, str(source), dir_fd=source_dir_fd)
    try:
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
        with os.fdopen(fd, 'wb') as out:
            while block := os.read(source_fd, 1 << 20):
                out.write(block)
            out.flush()
            os.fsync(out.fileno())
    finally:
        os.close(source_fd)


def _same(path, item, name):
    if _digest(path) != item['sha256']:   # the set changed between verify and copy
        raise BackupError('restored copy of %s differs from the manifest' % name)


def _archive_members(archive, name):
    """Every member must be a regular file or a directory under this item's own name; checked before anything is written."""
    members = archive.getmembers()
    for member in members:
        parts = member.name.split('/')
        if parts[0] != name or any(part in ('', '.', '..') for part in parts) or not (member.isreg() or member.isdir()):
            raise BackupError('archive of %s holds a member outside it or of another type: %r' % (name, member.name))
    return members


def _snapshot(source, item, name, where, *, dir_fd=None):
    """The archive's bytes as ONE read, bound to the manifest: copied into an anonymous private temporary file (in `where`, unlinked
    at once) while the sha256 and size are computed, and refused unless both match. Everything after reads this copy, never the path
    again, so the set cannot be swapped between the check and the extraction."""
    fd, _ = _open_regular(source, name, dir_fd=dir_fd)   # O_NOFOLLOW|O_NONBLOCK, regular files only
    with os.fdopen(fd, 'rb') as stream:
        snapshot = tempfile.TemporaryFile(dir=where)   # 0600
        try:
            digest, size = hashlib.sha256(), 0
            while block := stream.read(1 << 20):
                digest.update(block)
                size += len(block)
                snapshot.write(block)
            if size != item['size'] or digest.hexdigest() != item['sha256']:
                raise BackupError('the archive of %s changed since it was verified' % name)
            snapshot.flush()
            snapshot.seek(0)
        except BaseException:
            snapshot.close()
            raise
    return snapshot


def restore(set_dir, target):
    """Verify, then write every item into a NEW, EMPTY private target directory. Never touches the original paths.
    Each archive is read once into a verified snapshot (see _snapshot) and every check and the extraction use that snapshot; every
    member is checked before anything is written; on any failure the target is left as it was (removed if created)."""
    manifest = verify(set_dir)
    set_dir, target = Path(set_dir), Path(target)
    if _within(target, set_dir):
        raise BackupError('restore target must not be inside the backup set')
    if target.is_symlink():
        raise BackupError('restore target must not be a link')
    where = Path(os.path.realpath(target.parent))
    if not where.is_dir():
        raise BackupError('the parent of the restore target must exist')
    snapshots, set_fd = {}, _open_set(set_dir)   # every set file is opened relative to this one descriptor
    try:
        for name, item in manifest['items'].items():
            if item['kind'] == 'directory':
                snapshots[name] = _snapshot(name + '.tar', item, name, where, dir_fd=set_fd)
                with tarfile.open(fileobj=snapshots[name], mode='r:') as archive:
                    _archive_members(archive, name)
                snapshots[name].seek(0)
        return _restore_into(manifest, set_fd, target, snapshots)
    finally:
        os.close(set_fd)
        for snapshot in snapshots.values():
            snapshot.close()


def _restore_into(manifest, set_fd, target, snapshots):
    created = not target.exists()
    if created:
        _private_directory(target, create=True)
    else:
        if not target.is_dir() or any(target.iterdir()):
            raise BackupError('restore target must be a new or empty directory')
        _private_directory(target)
    old_umask = os.umask(0o077)
    try:
        for name, item in manifest['items'].items():
            source = name + SUFFIX[item['kind']]   # the name the schema fixes, not a path from the manifest
            if item['kind'] == 'sqlite':
                _copy_exclusive(source, target / (name + '.sqlite'), source_dir_fd=set_fd)
                _same(target / (name + '.sqlite'), item, name)
            elif item['kind'] == 'file':
                _copy_exclusive(source, target / name, source_dir_fd=set_fd)
                _same(target / name, item, name)
                os.chmod(target / name, int(item['mode'], 8) & 0o700, follow_symlinks=False)
            else:
                if os.path.lexists(target / name):
                    raise BackupError('restore would overwrite %s' % name)
                snapshots[name].seek(0)
                with tarfile.open(fileobj=snapshots[name], mode='r:') as archive:
                    members = _archive_members(archive, name)   # the same bytes that were verified and checked
                    if TAR_FILTER_SUPPORTED:
                        archive.extractall(target, members=members, filter='data')   # and Python's own guard as well
                    else:
                        # Older 3.10/3.11 have no filter=: _archive_members above already restricted every
                        # member to a plain file or directory under this item's own directory (no links or '..').
                        archive.extractall(target, members=members)
    except BaseException:
        for child in os.listdir(target):   # only what this call wrote: the target was new or empty
            path = target / child
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                os.unlink(path)
        if created:
            os.rmdir(target)
        raise
    finally:
        os.umask(old_umask)
    return {'restored': sorted(manifest['items']), 'target': str(target)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    commands = parser.add_subparsers(dest='command', required=True)
    one = commands.add_parser('backup')
    one.add_argument('--config', required=True)
    one.add_argument('--dest', required=True)
    one.add_argument('--keep-days', type=int, default=14)
    one.add_argument('--keep-min', type=int, default=3)
    two = commands.add_parser('verify')
    two.add_argument('--set', required=True)
    three = commands.add_parser('prune')
    three.add_argument('--dest', required=True)
    three.add_argument('--keep-days', type=int, default=14)
    three.add_argument('--keep-min', type=int, default=3)
    three.add_argument('--dry-run', action='store_true')
    four = commands.add_parser('restore')
    four.add_argument('--set', required=True)
    four.add_argument('--target', required=True)
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == 'backup':
            made = backup(load_config(arguments.config), arguments.dest)
            removed = prune(arguments.dest, keep_days=arguments.keep_days, keep_min=arguments.keep_min)
            print(json.dumps({'created': made.name, 'pruned': removed, 'unrecognized': inventory(arguments.dest)[1]}))
        elif arguments.command == 'verify':
            print(json.dumps({'verified': sorted(verify(arguments.set)['items'])}))
        elif arguments.command == 'prune':
            removed = prune(arguments.dest, keep_days=arguments.keep_days, keep_min=arguments.keep_min,
                            dry_run=arguments.dry_run)
            print(json.dumps({'pruned' if not arguments.dry_run else 'would_prune': removed,
                              'unrecognized': inventory(arguments.dest)[1]}))
        else:
            print(json.dumps(restore(arguments.set, arguments.target)))
    except (BackupError, OSError, sqlite3.Error, tarfile.TarError, ValueError, KeyError) as error:
        print('backup_restore: %s' % error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
