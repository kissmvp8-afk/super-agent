"""Migration: enforce the four review statuses on an existing resource catalog (docs/resource-review-status.md).

Older catalogs created resource_candidates with a free-text `state`. This rebuilds the table with
CHECK(state IN ('pending','selected','rejected','deferred')) inside one write transaction, copying every row unchanged. It refuses if
any row has another value (nothing is guessed or rewritten), and it is idempotent. Dry run by default.

Objects that depend on the table: its own indexes and triggers are recreated from their original SQL after the rebuild and compared
with it; anything else that names the table (a view, another table's trigger or foreign key, any other schema entry) makes the
migration refuse before it changes anything. PRAGMA integrity_check and foreign_key_check run inside the transaction, before COMMIT.
"""
import os
from pathlib import Path
import sqlite3

from .resource_catalog import CANDIDATES_TABLE, REVIEW_STATUSES

COLUMNS = 'id,tenant,scope_kind,scope_id,payload,state'
TABLE = 'resource_candidates'
AUTOINDEX = 'sqlite_autoindex_resource_candidates_1'   # the PRIMARY KEY's own index, rebuilt with the table


def schema_state(db):
    """'checked' (constraint present), 'unchecked' (legacy free text) or 'missing' (no table)."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='resource_candidates'").fetchone()
    if row is None:
        return 'missing'
    return 'checked' if "CHECK(state IN ('pending','selected','rejected','deferred'))" in row[0] else 'unchecked'


def dependents(db):
    """(kept, refused): the table's own indexes and triggers [(type, name, sql)], and every other schema entry naming the table."""
    kept, refused = [], []
    for kind, name, table, sql in db.execute(
            "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name != ? ORDER BY type, name", (TABLE,)).fetchall():
        mentions = TABLE in (sql or '').lower() or table.lower() == TABLE
        if not mentions:
            continue
        if kind == 'index' and table == TABLE and sql is None and name == AUTOINDEX:
            continue
        if kind in ('index', 'trigger') and table == TABLE and sql is not None:
            kept.append((kind, name, sql))
        else:
            refused.append({'type': kind, 'name': name})
    return kept, refused


def open_readonly(path):
    """A connection for the dry run that cannot write and creates no file next to the catalog.

    mode=ro alone still creates -wal/-shm for a WAL database whose writer is gone; such a database (WAL mode, no -wal file, so no
    active writer and no unmerged changes) is opened immutable instead. With a -wal file present (a writer is or was active), mode=ro
    reads its committed changes through the existing -shm."""
    path = Path(os.path.realpath(path))
    with open(path, 'rb') as stream:
        header = stream.read(100)
    wal_mode = len(header) == 100 and header[:16] == b'SQLite format 3\x00' and header[18] == 2 and header[19] == 2
    immutable = wal_mode and not os.path.exists(str(path) + '-wal')
    return sqlite3.connect(path.as_uri() + ('?mode=ro&immutable=1' if immutable else '?mode=ro'), uri=True,
                           isolation_level=None, timeout=30)


def migrate(db, *, apply=False):
    """Report (and with apply=True, perform) the migration on an open sqlite3 connection that the caller owns."""
    if db.in_transaction:
        raise ValueError('the migration owns its transaction')
    before = schema_state(db)
    report = {'schema_before': before, 'counts': {}, 'invalid': {}, 'kept_objects': [], 'refused_objects': [], 'applied': False}
    if before == 'missing':
        return report
    rows = db.execute('SELECT state,count(*) FROM resource_candidates GROUP BY state').fetchall()
    report['counts'] = {state: count for state, count in rows if state in REVIEW_STATUSES}
    report['invalid'] = {repr(state): count for state, count in rows if state not in REVIEW_STATUSES}
    kept, refused = dependents(db)
    report['kept_objects'] = [{'type': kind, 'name': name} for kind, name, _ in kept]
    report['refused_objects'] = refused
    if before == 'checked' or report['invalid'] or refused or not apply:
        return report
    total = sum(count for _, count in rows)
    db.execute('BEGIN IMMEDIATE')
    try:
        if schema_state(db) != 'unchecked' or dependents(db) != (kept, refused):   # someone else changed it in between
            db.execute('ROLLBACK')
            return report
        db.execute('ALTER TABLE resource_candidates RENAME TO resource_candidates_legacy')   # its indexes and triggers move along
        db.execute(CANDIDATES_TABLE)
        db.execute('INSERT INTO resource_candidates (%s) SELECT %s FROM resource_candidates_legacy' % (COLUMNS, COLUMNS))
        copied = db.execute('SELECT count(*) FROM resource_candidates').fetchone()[0]
        same = db.execute('SELECT count(*) FROM resource_candidates n JOIN resource_candidates_legacy o USING (%s)' % COLUMNS).fetchone()[0]
        if copied != total or same != total:
            raise sqlite3.DatabaseError('copy differs from the original rows')
        db.execute('DROP TABLE resource_candidates_legacy')   # with the moved indexes and triggers
        for kind, name, sql in sorted(kept, key=lambda item: item[0] != 'index'):   # indexes first, then triggers, as they were
            db.execute(sql)
        if dependents(db) != (kept, []):
            raise sqlite3.DatabaseError('indexes or triggers differ from the original ones')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or db.execute('PRAGMA foreign_key_check').fetchall():
            raise sqlite3.DatabaseError('integrity check failed inside the migration')
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    report['applied'] = True
    report['schema_after'] = schema_state(db)
    return report
