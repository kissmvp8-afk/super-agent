#!/usr/bin/env python3
"""Enforce the four review statuses on an existing resource catalog. Dry run unless --apply (docs/resource-review-status.md).

    python tools/migrate_resource_catalog.py --db catalog.sqlite            # report only
    python tools/migrate_resource_catalog.py --db catalog.sqlite --apply    # after a backup, with the review services stopped

Exit 0: already checked, migrated, or (dry run) migratable; 1: rows with another status, or objects depending on the table that
the migration cannot carry over (nothing changed); 2: error. The dry run opens the catalog read-only and creates no file.
"""
import argparse
import json
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from super_agent.resource_catalog_migration import migrate, open_readonly   # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--db', required=True)
    parser.add_argument('--apply', action='store_true')
    arguments = parser.parse_args(argv)
    if not Path(arguments.db).is_file():
        print('migrate_resource_catalog: no such catalog', file=sys.stderr)
        return 2
    try:   # the dry run cannot write and creates no file; only --apply opens the catalog for writing
        db = sqlite3.connect(arguments.db, isolation_level=None, timeout=30) if arguments.apply else open_readonly(arguments.db)
    except (sqlite3.Error, OSError) as error:
        print('migrate_resource_catalog: %s' % type(error).__name__, file=sys.stderr)
        return 2
    try:
        report = migrate(db, apply=arguments.apply)
    except (sqlite3.Error, ValueError) as error:
        print('migrate_resource_catalog: %s' % type(error).__name__, file=sys.stderr)
        return 2
    finally:
        db.close()
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 1 if report['invalid'] or report['refused_objects'] else 0


if __name__ == '__main__':
    sys.exit(main())
