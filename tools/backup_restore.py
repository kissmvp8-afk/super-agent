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
- prune deletes whole sets older than --keep-days, but always keeps the --keep-min newest; --dry-run lists only.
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

NAME = re.compile(r'[a-z0-9][a-z0-9_-]{0,63}\Z')
SET_NAME = re.compile(r'\d{8}T\d{6}Z\Z')
KINDS = ('sqlite', 'files', 'directories')


class BackupError(ValueError):
    pass


def _digest(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        while block := stream.read(1 << 20):
            digest.update(block)
    return digest.hexdigest()


def _private_directory(path, *, create=False):
    path = Path(path)
    if create:
        path.mkdir(mode=0o700, parents=False, exist_ok=False)
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise BackupError('private directory (0700, owned by this user, not a link) required: %s' % path)
    return path


def load_config(path):
    value = json.loads(Path(path).read_text(encoding='utf-8'))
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
    dest = _private_directory(dest)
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
        manifest = json.dumps({'created': moment, 'items': items}, indent=2, sort_keys=True).encode()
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
    """Recompute every checksum and the manifest's own; SQLite copies must pass integrity_check. Returns the manifest."""
    set_dir = _private_directory(set_dir)
    raw = (set_dir / 'MANIFEST.json').read_bytes()
    if hashlib.sha256(raw).hexdigest() != (set_dir / 'MANIFEST.sha256').read_text().strip():
        raise BackupError('manifest checksum mismatch')
    manifest = json.loads(raw)
    expected = {'MANIFEST.json', 'MANIFEST.sha256'} | {item['file'] for item in manifest['items'].values()}
    if set(os.listdir(set_dir)) != expected:
        raise BackupError('the set holds files the manifest does not name, or misses some')
    for name, item in manifest['items'].items():
        path = set_dir / item['file']
        info = _no_links(path)
        if info.st_size != item['size'] or _digest(path) != item['sha256']:
            raise BackupError('checksum mismatch: %s' % name)
        if item['kind'] == 'sqlite':
            db = sqlite3.connect('file:%s?mode=ro&immutable=1' % path, uri=True)   # creates nothing beside the copy
            try:
                if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise BackupError('integrity check failed: %s' % name)
            finally:
                db.close()
    return manifest


def prune(dest, *, keep_days=14, keep_min=3, now=None, dry_run=False):
    """Whole sets older than keep_days, never the keep_min newest. Returns the names removed (or that would be)."""
    if type(keep_days) is not int or keep_days < 1 or type(keep_min) is not int or keep_min < 1:
        raise BackupError('keep-days and keep-min must be at least 1')
    dest = _private_directory(dest)
    sets = sorted(name for name in os.listdir(dest) if SET_NAME.match(name))
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=keep_days)
    removable = [name for name in sets[:-keep_min]
                 if datetime.strptime(name, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc) < cutoff]
    if not dry_run:
        for name in removable:
            shutil.rmtree(dest / name)
    return removable


def restore(set_dir, target):
    """Verify, then write every item into a NEW, EMPTY private target directory. Never touches the original paths."""
    manifest = verify(set_dir)
    target = Path(target)
    if target.exists():
        if not target.is_dir() or target.is_symlink() or any(target.iterdir()):
            raise BackupError('restore target must be a new or empty directory')
        _private_directory(target)
    else:
        _private_directory(target, create=True)
    old_umask = os.umask(0o077)
    try:
        for name, item in manifest['items'].items():
            source = Path(set_dir) / item['file']
            if item['kind'] == 'sqlite':
                shutil.copyfile(source, target / (name + '.sqlite'))
            elif item['kind'] == 'file':
                shutil.copyfile(source, target / name)
                os.chmod(target / name, int(item['mode'], 8) & 0o700)
            else:
                with tarfile.open(source) as archive:
                    archive.extractall(target, filter='data')   # no absolute paths, no '..', no links out, no devices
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
            print(json.dumps({'created': made.name, 'pruned': removed}))
        elif arguments.command == 'verify':
            print(json.dumps({'verified': sorted(verify(arguments.set)['items'])}))
        elif arguments.command == 'prune':
            print(json.dumps({'pruned' if not arguments.dry_run else 'would_prune':
                              prune(arguments.dest, keep_days=arguments.keep_days, keep_min=arguments.keep_min,
                                    dry_run=arguments.dry_run)}))
        else:
            print(json.dumps(restore(arguments.set, arguments.target)))
    except (BackupError, OSError, sqlite3.Error, tarfile.TarError, ValueError, KeyError) as error:
        print('backup_restore: %s' % error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
