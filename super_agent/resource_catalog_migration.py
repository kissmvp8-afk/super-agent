"""Migration: enforce the four review statuses on an existing resource catalog (docs/resource-review-status.md).

Older catalogs created resource_candidates with a free-text `state`. This rebuilds the table with
CHECK(state IN ('pending','selected','rejected','deferred')) inside one write transaction, copying every row unchanged. It refuses if
any row has another value (nothing is guessed or rewritten), and it is idempotent. Dry run by default.

Only the exact legacy table is rebuilt: its CREATE statement must be, ignoring case and white space, the one older catalogs created
(six columns, `id` the primary key, the other five NOT NULL, nothing else: no extra column, CHECK, foreign key, default, UNIQUE,
generated column, WITHOUT ROWID or STRICT). Any other table is refused before anything changes, because the rebuild copies exactly
those six columns and would silently drop anything more.

Objects that depend on the table: its own indexes and triggers are recreated from their original SQL after the rebuild and compared
with it; anything else that names the table (a view, another table's trigger or foreign key, any other schema entry) makes the
migration refuse before it changes anything. PRAGMA integrity_check and foreign_key_check run inside the transaction, before COMMIT.
"""
import os
from pathlib import Path
import sqlite3

from . import sql_tokens
from .resource_catalog import CANDIDATES_TABLE, REVIEW_STATUSES

COLUMNS = 'id,tenant,scope_kind,scope_id,payload,state'
TABLE = 'resource_candidates'
AUTOINDEX = 'sqlite_autoindex_resource_candidates_1'   # the PRIMARY KEY's own index, rebuilt with the table
LEGACY_SQL = ('CREATE TABLE resource_candidates (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope_kind TEXT NOT NULL, '
              'scope_id TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL)')


class UnsafeCatalog(ValueError):
    """The catalog's files are in a state in which a read-only look could create or change files, or it changed during the look."""


CHECK_FRAGMENT = "CHECK(state IN ('pending','selected','rejected','deferred'))"


def legacy_schema_problem(db):
    """None when resource_candidates is exactly the legacy table the rebuild knows; else why it is not (nothing is guessed)."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='resource_candidates'").fetchone()
    sql = None if row is None else row[0]
    if sql is None or not sql_tokens.same_definition(sql, LEGACY_SQL):   # token by token: TEXTNOTNULL is not TEXT NOT NULL
        return 'the table is not the exact legacy definition (an extra column, constraint or option would be lost by the rebuild)'
    return None


def schema_state(db):
    """'checked' (the CHECK constraint is part of the definition), 'unchecked' (it is not) or 'missing' (no table). The constraint
    is found among the definition's TOKENS: a comment or a string that merely contains the words is not a constraint."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='resource_candidates'").fetchone()
    if row is None:
        return 'missing'
    return 'checked' if sql_tokens.contains(row[0], CHECK_FRAGMENT) else 'unchecked'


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


def _entries(path):
    """The catalog's own files that exist next to it: -journal, -wal, -shm."""
    return {suffix for suffix in ('-journal', '-wal', '-shm') if os.path.exists(str(path) + suffix)}


def _fingerprint(path):
    result = {}
    for name in (str(path), str(path) + '-journal', str(path) + '-wal', str(path) + '-shm'):
        try:
            info = os.stat(name)
            result[name] = (info.st_ino, info.st_size, info.st_mtime_ns)
        except FileNotFoundError:
            result[name] = None
    return result


def open_readonly(path):
    """A connection for the dry run, or UnsafeCatalog. It can never write the catalog and it never creates a file.

    Only these file sets are opened: (a) a rollback-journal catalog with no -journal file (a -journal file is a hot journal that a
    reader cannot roll back); (b) a WAL catalog with neither -wal nor -shm (no writer; opened immutable, so SQLite creates nothing);
    (c) a WAL catalog with both -wal and -shm (a writer is or was active; read-only through them, which creates nothing). A WAL
    catalog with only one of -wal and -shm is refused: opening it read-only would make SQLite create the other. Stop the writers and
    check the catalog with the backup tool first (docs/resource-review-status.md). Returns (connection, kind) where kind
    'immutable' means the result is exact only if nothing changed during the look (check it with dry_run)."""
    path = Path(os.path.realpath(path))
    with open(path, 'rb') as stream:
        header = stream.read(100)
    if len(header) != 100 or header[:16] != b'SQLite format 3\x00':
        raise UnsafeCatalog('not a SQLite database')
    present = _entries(path)
    wal_mode = header[18] == 2 and header[19] == 2
    if not wal_mode:
        if '-journal' in present or '-wal' in present or '-shm' in present:
            raise UnsafeCatalog('a rollback-journal catalog with leftover journal, wal or shm files: stop the writers first')
        kind = 'readonly'
        uri = path.as_uri() + '?mode=ro'
    elif present == set():
        kind = 'immutable'
        uri = path.as_uri() + '?mode=ro&immutable=1'
    elif present == {'-wal', '-shm'}:
        kind = 'readonly'
        uri = path.as_uri() + '?mode=ro'
    else:
        raise UnsafeCatalog('a WAL catalog with %s but not both -wal and -shm: opening it would create files; stop the writers first'
                            % ' and '.join(sorted(present)) if present else 'unexpected file set')
    return sqlite3.connect(uri, uri=True, isolation_level=None, timeout=30), kind


def dry_run(path):
    """The report of migrate(apply=False) on a catalog opened by open_readonly, verified: no file appeared or vanished, and (for an
    immutable open, which ignores locking) the files did not change meanwhile. UnsafeCatalog otherwise."""
    path = Path(os.path.realpath(path))
    before_names = sorted(os.listdir(path.parent))
    before = _fingerprint(path)
    db, kind = open_readonly(path)
    try:
        report = migrate(db)
    finally:
        db.close()
    if sorted(os.listdir(path.parent)) != before_names:
        raise UnsafeCatalog('files appeared or vanished next to the catalog during the dry run; stop the writers and repeat')
    if kind == 'immutable' and _fingerprint(path) != before:
        raise UnsafeCatalog('the catalog changed during the dry run (a writer started); stop the writers and repeat')
    return report


def _look(db):
    """Everything the report says, read inside the caller's transaction (one snapshot): (report, kept, refused, total)."""
    before = schema_state(db)
    report = {'schema_before': before, 'counts': {}, 'invalid': {}, 'kept_objects': [], 'refused_objects': [], 'applied': False,
              'schema_problem': None}
    if before == 'missing':
        return report, [], [], 0
    if before == 'unchecked':
        report['schema_problem'] = legacy_schema_problem(db)
    rows = db.execute('SELECT state,count(*) FROM resource_candidates GROUP BY state').fetchall()
    report['counts'] = {state: count for state, count in rows if state in REVIEW_STATUSES}
    report['invalid'] = {repr(state): count for state, count in rows if state not in REVIEW_STATUSES}
    kept, refused = dependents(db)
    report['kept_objects'] = [{'type': kind, 'name': name} for kind, name, _ in kept]
    report['refused_objects'] = refused
    return report, kept, refused, sum(count for _, count in rows)


def migrate(db, *, apply=False):
    """Report (and with apply=True, perform) the migration on an open sqlite3 connection that the caller owns.

    The report is read in ONE read transaction, so every field (schema, counts, objects) describes the same snapshot even while
    another connection writes. The apply step reads everything again inside its write transaction and acts only on that."""
    if db.in_transaction:
        raise ValueError('the migration owns its transaction')
    db.execute('BEGIN')   # a deferred read transaction: the first read fixes the snapshot for all of them
    try:
        report, kept, refused, total = _look(db)
    finally:
        db.execute('ROLLBACK')   # nothing was written
    if (report['schema_before'] in ('missing', 'checked') or report['invalid'] or refused or report['schema_problem']
            or not apply):
        return report
    db.execute('BEGIN IMMEDIATE')
    try:
        current, current_kept, current_refused, total = _look(db)   # the state that is about to be changed
        if (current['schema_before'] != 'unchecked' or current['schema_problem'] is not None or current['invalid']
                or current_refused or current_kept != kept):   # someone else changed it in between
            db.execute('ROLLBACK')
            return current
        report = current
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
