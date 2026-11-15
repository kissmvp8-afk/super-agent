#!/usr/bin/env python3
"""Enforce the four review statuses on an existing resource catalog. Dry run unless --apply (docs/resource-review-status.md).

    python tools/migrate_resource_catalog.py --db catalog.sqlite            # report only
    python tools/migrate_resource_catalog.py --db catalog.sqlite --apply --collection-lock RUNTIME/collection.lock
                                                                            # after a backup, with the review services stopped

Exit 0: already checked, migrated, or (dry run) migratable; 1: rows with another status, a table that is not the exact legacy
definition, or objects depending on the table that the migration cannot carry over (nothing changed); 2: error, including a catalog
whose file set cannot be looked at without risk (stop the writers first). The dry run opens the catalog read-only, creates no file,
and fails (2) rather than report if a file appeared or, for a catalog with no writer, the files changed meanwhile.

--apply needs --collection-lock: the lock file the weekly collection (tools/resource_weekly.py, also the older weekly release the
server's cron runs) holds with flock(LOCK_EX) while it writes the catalog. The migration takes the same lock without waiting and
holds it until it is done, so the two never run at once: a running weekly makes the migration refuse (2, nothing changed), and a
weekly started during the migration finds the lock held and reports already_running. SQLite's own locking would also serialize
their transactions; the lock keeps the weekly from starting on a half-migrated run and from failing on a busy database.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from super_agent.resource_catalog_migration import UnsafeCatalog, dry_run, migrate   # noqa: E402


def hold_collection_lock(path):
    """The weekly's collection lock, taken exclusively without waiting; the open descriptor, or UnsafeCatalog if it is held."""
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise UnsafeCatalog('the collection lock is not a regular file')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise UnsafeCatalog('the weekly collection is running (its lock is held); repeat after it finished') from None
    except BaseException:
        os.close(fd)
        raise
    return fd


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--db', required=True)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--collection-lock', help='with --apply (required): the weekly collection lock file, e.g. RUNTIME/collection.lock')
    arguments = parser.parse_args(argv)
    if arguments.apply and not arguments.collection_lock:
        parser.error('--apply needs --collection-lock (the weekly collection must not run during the migration)')
    if not Path(arguments.db).is_file():
        print('migrate_resource_catalog: no such catalog', file=sys.stderr)
        return 2
    try:
        if arguments.apply:   # only --apply opens the catalog for writing, and only while it holds the weekly's lock
            lock = hold_collection_lock(arguments.collection_lock)
            try:
                db = sqlite3.connect(arguments.db, isolation_level=None, timeout=30)
                try:
                    report = migrate(db, apply=True)
                finally:
                    db.close()
            finally:
                os.close(lock)
        else:   # read-only, creates no file, and refuses a file set it cannot open without risk (UnsafeCatalog)
            report = dry_run(arguments.db)
    except (sqlite3.Error, OSError, ValueError) as error:   # UnsafeCatalog is a ValueError
        print('migrate_resource_catalog: %s' % (error if isinstance(error, UnsafeCatalog) else type(error).__name__), file=sys.stderr)
        return 2
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 1 if report['invalid'] or report['refused_objects'] or report['schema_problem'] else 0


if __name__ == '__main__':
    sys.exit(main())
