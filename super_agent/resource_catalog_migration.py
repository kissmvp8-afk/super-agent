"""Migration: enforce the four review statuses on an existing resource catalog (docs/resource-review-status.md).

Older catalogs created resource_candidates with a free-text `state`. This rebuilds the table with
CHECK(state IN ('pending','selected','rejected','deferred')) inside one write transaction, copying every row unchanged. It refuses if
any row has another value (nothing is guessed or rewritten), and it is idempotent. Dry run by default.
"""
import sqlite3

from .resource_catalog import CANDIDATES_TABLE, REVIEW_STATUSES

COLUMNS = 'id,tenant,scope_kind,scope_id,payload,state'


def schema_state(db):
    """'checked' (constraint present), 'unchecked' (legacy free text) or 'missing' (no table)."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='resource_candidates'").fetchone()
    if row is None:
        return 'missing'
    return 'checked' if "CHECK(state IN ('pending','selected','rejected','deferred'))" in row[0] else 'unchecked'


def migrate(db, *, apply=False):
    """Report (and with apply=True, perform) the migration on an open sqlite3 connection that the caller owns."""
    if db.in_transaction:
        raise ValueError('the migration owns its transaction')
    before = schema_state(db)
    report = {'schema_before': before, 'counts': {}, 'invalid': {}, 'applied': False}
    if before == 'missing':
        return report
    rows = db.execute('SELECT state,count(*) FROM resource_candidates GROUP BY state').fetchall()
    report['counts'] = {state: count for state, count in rows if state in REVIEW_STATUSES}
    report['invalid'] = {repr(state): count for state, count in rows if state not in REVIEW_STATUSES}
    if before == 'checked' or report['invalid'] or not apply:
        return report
    total = sum(count for _, count in rows)
    db.execute('BEGIN IMMEDIATE')
    try:
        if schema_state(db) != 'unchecked':   # someone else migrated in between
            db.execute('ROLLBACK')
            return report
        db.execute('ALTER TABLE resource_candidates RENAME TO resource_candidates_legacy')
        db.execute(CANDIDATES_TABLE)
        db.execute('INSERT INTO resource_candidates (%s) SELECT %s FROM resource_candidates_legacy' % (COLUMNS, COLUMNS))
        copied = db.execute('SELECT count(*) FROM resource_candidates').fetchone()[0]
        same = db.execute('SELECT count(*) FROM resource_candidates n JOIN resource_candidates_legacy o USING (%s)' % COLUMNS).fetchone()[0]
        if copied != total or same != total:
            raise sqlite3.DatabaseError('copy differs from the original rows')
        db.execute('DROP TABLE resource_candidates_legacy')
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise
    if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
        raise sqlite3.DatabaseError('integrity check failed after the migration')
    report['applied'] = True
    report['schema_after'] = schema_state(db)
    return report
