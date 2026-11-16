"""Review status of resource catalog candidates and its migration (docs/resource-review-status.md)."""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import migrate_resource_catalog as tool   # noqa: E402
from super_agent.knowledge import AccessContext, Scope   # noqa: E402
from super_agent.resource_catalog import REVIEW_LABELS, REVIEW_STATUSES, ResourceCatalog   # noqa: E402
from super_agent.resource_catalog_migration import UnsafeCatalog, dry_run, migrate, open_readonly, schema_state   # noqa: E402

SCOPE = Scope('project', 'super-agent')
CONTEXT = AccessContext('owner-local', 'installation-owner', frozenset([SCOPE]))
LEGACY = '''CREATE TABLE resource_candidates (
  id TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope_kind TEXT NOT NULL,
  scope_id TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL)'''


class Base(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'catalog.sqlite'

    def legacy(self, states):
        db = sqlite3.connect(self.path)
        db.execute(LEGACY)
        for number, state in enumerate(states):
            db.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)',
                       ('%064x' % number, 'owner-local', 'project', 'super-agent', json.dumps({'n': number}), state))
        db.commit()
        db.close()

    def rows(self):
        db = sqlite3.connect(self.path)
        try:
            return db.execute('SELECT * FROM resource_candidates ORDER BY id').fetchall()
        finally:
            db.close()

    def connection(self):
        db = sqlite3.connect(self.path, isolation_level=None)
        self.addCleanup(db.close)
        return db


class NewCatalogTests(Base):
    def test_a_new_catalog_enforces_the_four_statuses(self):
        catalog = ResourceCatalog(self.path)
        self.addCleanup(catalog.close)
        self.assertEqual(schema_state(catalog.db), 'checked')
        with self.assertRaises(sqlite3.IntegrityError):
            catalog.db.execute("INSERT INTO resource_candidates VALUES ('x','t','project','s','{}','approved')")
        catalog.db.rollback()   # the refused statement left Python's implicit transaction open
        item = catalog.propose(CONTEXT, SCOPE, repository='owner/tool', revision='a' * 40, summary='s', category='c')
        self.assertEqual(item['state'], 'pending')

    def test_counts_with_labels(self):
        catalog = ResourceCatalog(self.path, decision_verifier=lambda *a: True)
        self.addCleanup(catalog.close)
        ids = [catalog.propose(CONTEXT, SCOPE, repository='owner/tool-%d' % n, revision='%040x' % n, summary='s', category='c')['id']
               for n in range(4)]
        for candidate, decision in zip(ids, ('selected', 'rejected', 'deferred')):
            catalog.decide(CONTEXT, SCOPE, candidate, decision=decision, event_id='event-' + candidate[:8], evidence={})
        self.assertEqual(catalog.review_counts(CONTEXT, SCOPE), {
            'pending': {'label': '待审', 'count': 1}, 'selected': {'label': '入库', 'count': 1},
            'rejected': {'label': '拒绝', 'count': 1}, 'deferred': {'label': '稍后看', 'count': 1}})
        self.assertEqual(tuple(REVIEW_LABELS), REVIEW_STATUSES)


class MigrationTests(Base):
    def test_dry_run_reports_and_changes_nothing(self):
        self.legacy(['pending', 'selected', 'selected', 'deferred'])
        before = self.path.read_bytes()
        report = migrate(self.connection())
        self.assertEqual((report['schema_before'], report['applied'], report['invalid']), ('unchecked', False, {}))
        self.assertEqual(report['counts'], {'pending': 1, 'selected': 2, 'deferred': 1})
        self.assertEqual(self.path.read_bytes(), before)

    def test_apply_keeps_every_row_and_adds_the_constraint_once(self):
        self.legacy(['pending', 'selected', 'rejected', 'deferred'])
        before = self.rows()
        report = migrate(self.connection(), apply=True)
        self.assertEqual((report['applied'], report['schema_after']), (True, 'checked'))
        self.assertEqual(self.rows(), before)
        again = migrate(self.connection(), apply=True)
        self.assertEqual((again['schema_before'], again['applied']), ('checked', False))
        catalog = ResourceCatalog(self.path)   # the existing code works on the migrated file
        self.addCleanup(catalog.close)
        with self.assertRaises(sqlite3.IntegrityError):
            catalog.db.execute("UPDATE resource_candidates SET state='approved'")

    def test_a_short_copy_rolls_everything_back(self):
        """Defense in depth: if the copy ever differs from the original rows, the migration aborts and the old table stays."""
        self.legacy(['pending', 'selected', 'rejected'])
        before = self.rows()
        real = self.connection()

        class ShortCopy:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                if sql.startswith('INSERT INTO resource_candidates'):
                    sql += ' LIMIT 1'   # simulate a copy that loses rows
                return real.execute(sql, *args)
        with self.assertRaises(sqlite3.DatabaseError):
            migrate(ShortCopy(), apply=True)
        self.assertEqual((schema_state(real), self.rows()), ('unchecked', before))

    def test_an_unknown_status_refuses_and_nothing_changes(self):
        self.legacy(['pending', 'approved', 'Selected'])
        before = self.path.read_bytes()
        report = migrate(self.connection(), apply=True)
        self.assertEqual((report['applied'], report['invalid']), (False, {"'approved'": 1, "'Selected'": 1}))
        self.assertEqual(self.path.read_bytes(), before)

    def test_a_catalog_without_the_table_is_left_alone(self):
        sqlite3.connect(self.path).close()
        self.assertEqual(migrate(self.connection(), apply=True)['schema_before'], 'missing')

    def test_command_line(self):
        self.legacy(['pending'])
        self.assertEqual(tool.main(['--db', str(self.path)]), 0)
        self.assertEqual(schema_state(sqlite3.connect(self.path)), 'unchecked')
        self.assertEqual(tool.main(['--db', str(self.path), '--apply', '--collection-lock', str(self.path) + '.collection.lock']), 0)
        self.assertEqual(schema_state(sqlite3.connect(self.path)), 'checked')
        self.assertEqual(tool.main(['--db', str(self.path) + '-missing']), 2)


def master(path):
    db = sqlite3.connect(path)
    try:
        return db.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name != 'resource_candidates' "
                          "ORDER BY type, name").fetchall()
    finally:
        db.close()


class DependentObjectTests(Base):
    def run_sql(self, *statements):
        db = sqlite3.connect(self.path)
        for statement in statements:
            db.execute(statement)
        db.commit()
        db.close()

    def test_the_tables_own_indexes_and_triggers_are_kept_exactly(self):
        self.legacy(['pending', 'selected', 'rejected'])
        self.run_sql('CREATE TABLE audit (id TEXT)',
                     'CREATE INDEX resource_candidates_state ON resource_candidates(state)',
                     'CREATE UNIQUE INDEX resource_candidates_payload ON resource_candidates(payload)',
                     "CREATE TRIGGER resource_candidates_no_delete BEFORE DELETE ON resource_candidates "
                     "BEGIN SELECT RAISE(ABORT, 'append only'); END",
                     'CREATE TRIGGER resource_candidates_audit AFTER INSERT ON resource_candidates '
                     'BEGIN INSERT INTO audit VALUES (new.id); END')
        before, rows = master(self.path), self.rows()
        report = migrate(self.connection(), apply=True)
        self.assertTrue(report['applied'])
        self.assertEqual(sorted(item['name'] for item in report['kept_objects']),
                         ['resource_candidates_audit', 'resource_candidates_no_delete', 'resource_candidates_payload',
                          'resource_candidates_state'])
        self.assertEqual(master(self.path), before)   # every index and trigger, with its exact SQL
        self.assertEqual(self.rows(), rows)
        db = sqlite3.connect(self.path)
        try:
            self.assertEqual(db.execute('SELECT count(*) FROM audit').fetchone()[0], 0)   # the copy fired no trigger
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('DELETE FROM resource_candidates')   # the trigger works on the new table
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("INSERT INTO resource_candidates VALUES ('x','t','project','s',?, 'pending')", (rows[0][4],))
        finally:
            db.close()

    def test_a_recreated_trigger_that_differs_rolls_everything_back(self):
        self.legacy(['pending'])
        self.run_sql("CREATE TRIGGER resource_candidates_no_delete BEFORE DELETE ON resource_candidates "
                     "BEGIN SELECT RAISE(ABORT, 'append only'); END")
        before, rows = master(self.path), self.rows()
        real = self.connection()

        class Altering:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                if sql.startswith('CREATE TRIGGER resource_candidates_no_delete'):
                    sql = sql.replace('BEFORE DELETE', 'AFTER DELETE')   # as if a different trigger came back
                return real.execute(sql, *args)
        with self.assertRaises(sqlite3.DatabaseError):
            migrate(Altering(), apply=True)
        self.assertEqual((schema_state(real), master(self.path), self.rows()), ('unchecked', before, rows))

    def test_other_objects_naming_the_table_refuse_with_no_change(self):
        cases = {
            'view': ["CREATE VIEW chosen AS SELECT * FROM resource_candidates WHERE state='selected'"],
            'trigger on another table': ['CREATE TABLE other (id TEXT)',
                                         "CREATE TRIGGER other_copy AFTER INSERT ON other BEGIN "
                                         "UPDATE resource_candidates SET payload = payload WHERE id = new.id; END"],
            'foreign key': ['CREATE TABLE notes (candidate TEXT REFERENCES resource_candidates(id))'],
            'look-alike table': ['CREATE TABLE resource_candidates_archive (id TEXT)'],
        }
        for name, statements in cases.items():
            with self.subTest(case=name):
                if self.path.exists():
                    self.path.unlink()
                self.legacy(['pending', 'selected'])
                self.run_sql(*statements)
                before = self.path.read_bytes()
                report = migrate(self.connection(), apply=True)
                self.assertFalse(report['applied'])
                self.assertTrue(report['refused_objects'], report)
                self.assertEqual(self.path.read_bytes(), before)
                self.assertEqual(tool.main(['--db', str(self.path), '--apply', '--collection-lock', str(self.path) + '.collection.lock']), 1)
                self.assertEqual(schema_state(sqlite3.connect(self.path)), 'unchecked')


class CheckedBeforeCommitTests(Base):
    def broken(self, pragma, result):
        real = self.connection()

        class Wrapper:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                if sql == pragma:
                    return real.execute(result)
                return real.execute(sql, *args)
        return real, Wrapper()

    def test_a_failed_integrity_or_foreign_key_check_rolls_back(self):
        for pragma, result in (('PRAGMA integrity_check', "SELECT 'row 3 missing from index'"),
                               ('PRAGMA foreign_key_check', "SELECT 'notes', 1, 'resource_candidates', 0")):
            with self.subTest(pragma=pragma):
                if self.path.exists():
                    self.path.unlink()
                self.legacy(['pending', 'selected'])
                before = self.rows()
                real, wrapper = self.broken(pragma, result)
                with self.assertRaises(sqlite3.DatabaseError):
                    migrate(wrapper, apply=True)
                self.assertFalse(real.in_transaction)
                self.assertEqual((schema_state(real), self.rows()), ('unchecked', before))   # checked before COMMIT


class ReadOnlyDryRunTests(Base):
    def listing(self):
        return sorted(os.listdir(self.path.parent))

    def wal_catalog(self, keep_writer):
        self.legacy([])
        writer = sqlite3.connect(self.path)
        writer.execute('PRAGMA journal_mode=WAL')
        writer.execute('PRAGMA wal_autocheckpoint=0')
        for number, state in enumerate(['pending', 'selected', 'selected']):
            writer.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)',
                           ('%064x' % number, 'owner-local', 'project', 'super-agent', '{}', state))
        writer.commit()
        if keep_writer:
            self.addCleanup(writer.close)
        else:
            writer.close()
        return writer

    def dry_run(self):
        from contextlib import redirect_stdout
        import io
        out = io.StringIO()
        with redirect_stdout(out):
            code = tool.main(['--db', str(self.path)])
        return code, json.loads(out.getvalue())

    def test_the_dry_run_opens_only_read_only_connections(self):
        self.wal_catalog(keep_writer=False)
        opened, real = [], sqlite3.connect

        def spy(target, *args, **kwargs):
            opened.append(str(target))
            return real(target, *args, **kwargs)
        sqlite3.connect = spy
        try:
            self.assertEqual(self.dry_run()[0], 0)
        finally:
            sqlite3.connect = real
        self.assertTrue(opened)
        self.assertTrue(all('mode=ro' in target for target in opened), opened)

    def test_rollback_journal_catalog(self):
        self.legacy(['pending', 'selected'])
        listing, data = self.listing(), self.path.read_bytes()
        code, report = self.dry_run()
        self.assertEqual((code, report['counts']), (0, {'pending': 1, 'selected': 1}))
        self.assertEqual((self.listing(), self.path.read_bytes()), (listing, data))
        db, kind = open_readonly(self.path)
        try:
            self.assertEqual(kind, 'readonly')
            with self.assertRaises(sqlite3.OperationalError):
                db.execute("UPDATE resource_candidates SET state='pending'")
        finally:
            db.close()

    def test_wal_catalog_with_an_active_writer_sees_its_unmerged_changes(self):
        self.wal_catalog(keep_writer=True)
        self.assertIn(self.path.name + '-wal', self.listing())
        listing, data = self.listing(), self.path.read_bytes()
        code, report = self.dry_run()
        self.assertEqual((code, report['counts']), (0, {'pending': 1, 'selected': 2}))   # rows still only in the WAL
        self.assertEqual((self.listing(), self.path.read_bytes()), (listing, data))

    def test_wal_catalog_without_a_writer_creates_no_file(self):
        self.wal_catalog(keep_writer=False)
        listing, data = self.listing(), self.path.read_bytes()
        self.assertEqual(listing, [self.path.name])
        code, report = self.dry_run()
        self.assertEqual((code, report['counts']), (0, {'pending': 1, 'selected': 2}))
        self.assertEqual((self.listing(), self.path.read_bytes()), (listing, data))   # no -wal, no -shm appeared

    def test_apply_on_a_wal_catalog(self):
        self.wal_catalog(keep_writer=False)
        self.assertEqual(tool.main(['--db', str(self.path), '--apply', '--collection-lock', str(self.path) + '.collection.lock']), 0)
        self.assertEqual(schema_state(sqlite3.connect(self.path)), 'checked')
        self.assertEqual(len(self.rows()), 3)


class ExactLegacySchemaTests(Base):
    """The rebuild copies six columns; any other table would lose something silently, so it is refused before any change."""
    BASE = ('id TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, '
            'payload TEXT NOT NULL, state TEXT NOT NULL')

    def table(self, definition, row='(?,?,?,?,?,?%s)', extra=''):
        db = sqlite3.connect(self.path)
        db.execute('CREATE TABLE resource_candidates (%s)' % definition)
        db.execute('INSERT INTO resource_candidates VALUES ' + (row % extra), ('a' * 64, 'owner-local', 'project', 'super-agent', '{}', 'pending')
                   + ((1,) if extra else ()))
        db.commit()
        db.close()

    def test_the_known_legacy_table_is_accepted_in_any_spelling(self):
        for number, definition in enumerate((
                self.BASE, self.BASE.lower(), self.BASE.replace(', ', ',\n   '), '\n  ' + self.BASE.upper())):
            with self.subTest(spelling=number):
                if self.path.exists():
                    self.path.unlink()
                self.table(definition)
                report = migrate(self.connection(), apply=True)
                self.assertEqual((report['schema_problem'], report['applied']), (None, True))

    def test_any_other_table_is_refused_with_no_change(self):
        cases = {
            'extra column': (self.BASE + ', notes TEXT', ',?'),
            'extra column with default': (self.BASE + ", reviewed INTEGER DEFAULT 0", ',?'),
            'generated column': (self.BASE + ', upper_state TEXT GENERATED ALWAYS AS (upper(state)) VIRTUAL', ''),
            'table check': (self.BASE + ", CHECK(length(payload) < 100)", ''),
            'column check': (self.BASE.replace('payload TEXT NOT NULL', "payload TEXT NOT NULL CHECK(payload != '')"), ''),
            'unique': (self.BASE + ', UNIQUE(tenant, payload)', ''),
            'composite key': (self.BASE.replace('id TEXT PRIMARY KEY', 'id TEXT').replace('state TEXT NOT NULL', 'state TEXT NOT NULL, '
                                                                                  'PRIMARY KEY(id, tenant)'), ''),
            'foreign key': (self.BASE + ', FOREIGN KEY(tenant) REFERENCES tenants(id)', ''),
            'nullable column': (self.BASE.replace('payload TEXT NOT NULL', 'payload TEXT'), ''),
            'column default': (self.BASE.replace("state TEXT NOT NULL", "state TEXT NOT NULL DEFAULT 'pending'"), ''),
            'collation': (self.BASE.replace('tenant TEXT NOT NULL', 'tenant TEXT NOT NULL COLLATE NOCASE'), ''),
            'without rowid': (self.BASE + ') WITHOUT ROWID', ''),
            'strict': (self.BASE + ') STRICT', ''),
            'another type': (self.BASE.replace('payload TEXT', 'payload BLOB'), ''),
            'renamed column': (self.BASE.replace('scope_id', 'scope_identifier'), ''),
        }
        for name, (definition, extra) in cases.items():
            with self.subTest(case=name):
                if self.path.exists():
                    self.path.unlink()
                definition = definition[:-1] if definition.endswith(')') and 'WITHOUT' in definition or definition.endswith(') STRICT') \
                    else definition
                db = sqlite3.connect(self.path)
                try:
                    db.execute('CREATE TABLE resource_candidates (%s' % (definition if definition.rstrip().endswith(('ROWID', 'STRICT'))
                                                                          else definition + ')'))
                except sqlite3.Error:
                    db.close()
                    continue   # SQLite itself does not accept this spelling: nothing to refuse
                db.close()
                before = self.path.read_bytes()
                report = migrate(self.connection(), apply=True)
                self.assertFalse(report['applied'], name)
                self.assertTrue(report['schema_problem'], name)
                self.assertEqual(self.path.read_bytes(), before)
                self.assertEqual(tool.main(['--db', str(self.path), '--apply', '--collection-lock', str(self.path) + '.collection.lock']), 1)
                self.assertEqual(tool.main(['--db', str(self.path)]), 1)   # the dry run says so too
                self.assertEqual(self.path.read_bytes(), before)

    def test_a_refused_schema_never_takes_the_write_lock(self):
        db = sqlite3.connect(self.path)
        db.execute('CREATE TABLE resource_candidates (%s, notes TEXT)' % self.BASE)
        db.commit()
        db.close()
        real, statements = self.connection(), []

        class Recording:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                statements.append(sql)
                return real.execute(sql, *args)
        report = migrate(Recording(), apply=True)
        self.assertTrue(report['schema_problem'])
        self.assertNotIn('BEGIN IMMEDIATE', statements)   # decided from reads alone

    def test_the_refusal_happens_inside_the_transaction_too(self):
        """If the table changes between the dry look and the write transaction, the rebuild still refuses."""
        self.legacy(['pending'])
        real = self.connection()
        other = sqlite3.connect(self.path, isolation_level=None)
        self.addCleanup(other.close)

        class Racing:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                if sql == 'BEGIN IMMEDIATE':
                    other.execute('ALTER TABLE resource_candidates ADD COLUMN notes TEXT')   # lands just before the write lock
                return real.execute(sql, *args)
        report = migrate(Racing(), apply=True)
        self.assertFalse(report['applied'])
        self.assertIn('notes', [row[1] for row in real.execute('PRAGMA table_info(resource_candidates)')])   # nothing was dropped


class UnsafeFileSetTests(Base):
    """A WAL catalog with only one of -wal and -shm, or a leftover journal, cannot be opened without SQLite creating or changing files:
    the dry run refuses (exit 2) and leaves the directory exactly as it was."""

    def wal_copy(self, keep):
        """Copies of a WAL catalog made while its writer is active; `keep` is the subset of ('-wal', '-shm') copied along."""
        source_dir = self.path.parent / 'live'
        source_dir.mkdir()
        live = source_dir / 'catalog.sqlite'
        self.legacy([])
        shutil.move(self.path, live)
        writer = sqlite3.connect(live)
        self.addCleanup(writer.close)
        writer.execute('PRAGMA journal_mode=WAL')
        writer.execute('PRAGMA wal_autocheckpoint=0')
        for number, state in enumerate(['pending', 'selected']):
            writer.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)', ('%064x' % number, 'owner-local', 'project', 'x', '{}', state))
        writer.commit()
        target_dir = self.path.parent / 'copy'
        target_dir.mkdir()
        copy = target_dir / 'catalog.sqlite'
        shutil.copy(live, copy)
        for suffix in keep:
            shutil.copy(str(live) + suffix, str(copy) + suffix)
        return copy

    def refused(self, copy):
        listing, data = sorted(os.listdir(copy.parent)), copy.read_bytes()
        from contextlib import redirect_stderr
        import io
        err = io.StringIO()
        with redirect_stderr(err):
            code = tool.main(['--db', str(copy)])
        self.assertEqual(code, 2, err.getvalue())
        self.assertIn('stop the writers', err.getvalue())
        self.assertEqual((sorted(os.listdir(copy.parent)), copy.read_bytes()), (listing, data))   # nothing created, nothing changed
        with self.assertRaises(UnsafeCatalog):
            dry_run(copy)
        with self.assertRaises(UnsafeCatalog):
            open_readonly(copy)
        self.assertEqual(sorted(os.listdir(copy.parent)), listing)

    def test_a_wal_file_without_its_shm_is_refused(self):
        copy = self.wal_copy(('-wal',))
        self.assertEqual(sorted(os.listdir(copy.parent)), ['catalog.sqlite', 'catalog.sqlite-wal'])
        self.refused(copy)

    def test_a_shm_file_without_its_wal_is_refused(self):
        copy = self.wal_copy(('-shm',))
        self.assertEqual(sorted(os.listdir(copy.parent)), ['catalog.sqlite', 'catalog.sqlite-shm'])
        self.refused(copy)

    def test_both_files_are_read_without_creating_anything(self):
        copy = self.wal_copy(('-wal', '-shm'))
        listing = sorted(os.listdir(copy.parent))
        self.assertEqual(dry_run(copy)['counts'], {'pending': 1, 'selected': 1})
        self.assertEqual(sorted(os.listdir(copy.parent)), listing)

    def test_a_leftover_journal_is_refused(self):
        self.legacy(['pending'])
        Path(str(self.path) + '-journal').write_bytes(b'hot journal of a writer that died')
        self.refused(self.path)

    def test_a_rollback_catalog_with_stray_wal_files_is_refused(self):
        self.legacy(['pending'])
        Path(str(self.path) + '-wal').write_bytes(b'')
        self.refused(self.path)

    def test_something_that_is_not_a_database_is_refused(self):
        self.path.write_bytes(b'not a database' * 20)
        with self.assertRaises(UnsafeCatalog):
            open_readonly(self.path)
        self.assertEqual(tool.main(['--db', str(self.path)]), 2)

    def idle_wal_catalog_and_a_writer_that_starts_late(self):
        """An idle WAL catalog (no -wal, no -shm: opened immutable, which ignores locks) and a patched look during which a service
        starts, creates -wal/-shm and writes."""
        from unittest import mock
        self.legacy([])
        writer = sqlite3.connect(self.path)
        writer.execute('PRAGMA journal_mode=WAL')
        writer.close()
        self.assertEqual(os.listdir(self.path.parent), ['catalog.sqlite'])
        real_migrate, late = migrate, []

        def migrate_while_a_writer_starts(db, **kwargs):
            late.append(sqlite3.connect(self.path))
            late[-1].execute('PRAGMA journal_mode=WAL')
            late[-1].execute("INSERT INTO resource_candidates VALUES (?,'t','project','s','{}','pending')", ('late%d' % len(late),))
            late[-1].commit()
            return real_migrate(db, **kwargs)
        self.addCleanup(lambda: [c.close() for c in late])
        return mock.patch('super_agent.resource_catalog_migration.migrate', migrate_while_a_writer_starts)

    def test_a_writer_that_starts_during_the_look_at_an_idle_wal_catalog_voids_the_report(self):
        with self.idle_wal_catalog_and_a_writer_that_starts_late():
            with self.assertRaises(UnsafeCatalog):
                dry_run(self.path)

    def test_a_writer_that_finishes_during_the_look_leaves_no_new_file_but_still_voids_the_report(self):
        """It started and stopped inside the look: its -wal/-shm are gone again, but the database file was checkpointed under us."""
        from unittest import mock
        self.legacy([])
        writer = sqlite3.connect(self.path)
        writer.execute('PRAGMA journal_mode=WAL')
        writer.close()
        real_migrate = migrate

        def migrate_while_a_short_writer_runs(db, **kwargs):
            quick = sqlite3.connect(self.path)
            quick.execute("INSERT INTO resource_candidates VALUES ('quick','t','project','s','{}','pending')")
            quick.commit()
            quick.close()   # the last connection checkpoints into the main file and removes -wal and -shm
            return real_migrate(db, **kwargs)
        with mock.patch('super_agent.resource_catalog_migration.migrate', migrate_while_a_short_writer_runs):
            with self.assertRaisesRegex(UnsafeCatalog, 'changed during the dry run'):
                dry_run(self.path)
        self.assertEqual(os.listdir(self.path.parent), ['catalog.sqlite'])

    def test_the_command_line_refuses_such_a_report_too(self):
        from contextlib import redirect_stderr
        import io
        err = io.StringIO()
        with self.idle_wal_catalog_and_a_writer_that_starts_late(), redirect_stderr(err):
            self.assertEqual(tool.main(['--db', str(self.path)]), 2)
        self.assertIn('files appeared or vanished', err.getvalue())   # the refusal itself, not an unrelated error

    def test_the_apply_step_is_not_affected_by_the_dry_run_rules(self):
        copy = self.wal_copy(('-wal',))   # a file set the dry run refuses: --apply opens the catalog normally, as a writer
        self.assertEqual(tool.main(['--db', str(copy), '--apply', '--collection-lock', str(copy) + '.collection.lock']), 0)
        self.assertEqual(schema_state(sqlite3.connect(copy)), 'checked')



class SqlTokenTests(unittest.TestCase):
    """super_agent/sql_tokens.py: definitions are compared token by token, never with white space squeezed out."""

    def test_run_together_words_are_not_separate_keywords(self):
        from super_agent import sql_tokens
        self.assertFalse(sql_tokens.same_definition('CREATE TABLE t (a TEXTNOTNULL)', 'CREATE TABLE t (a TEXT NOT NULL)'))
        self.assertFalse(sql_tokens.same_definition('CREATE TABLE t (a TEXT NOTNULL)', 'CREATE TABLE t (a TEXT NOT NULL)'))
        self.assertFalse(sql_tokens.same_definition('CREATE TABLE t (aTEXT NOT NULL)', 'CREATE TABLE t (a TEXT NOT NULL)'))

    def test_case_spacing_and_comments_do_not_matter_but_strings_and_quotes_do(self):
        from super_agent import sql_tokens
        base = "CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT 'x')"
        same = ["create   table t(a text not null,b text default 'x')", "CREATE TABLE IF NOT EXISTS t (a TEXT NOT NULL, b TEXT DEFAULT 'x')",
                "CREATE TABLE t (a TEXT /* note */ NOT NULL, -- line\n b TEXT DEFAULT 'x')"]
        different = ["CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT 'X')", "CREATE TABLE t (\"a\" TEXT NOT NULL, b TEXT DEFAULT 'x')",
                     "CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT 'x', c TEXT)", "CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT x)",
                     "CREATE TABLE t (a TEXT NOT NULL, b TEXT DEFAULT 'x' /* unterminated"]
        for text in same:
            with self.subTest(same=text):
                self.assertTrue(sql_tokens.same_definition(text, base))
        for text in different:
            with self.subTest(different=text):
                self.assertFalse(sql_tokens.same_definition(text, base))

    def test_a_constraint_inside_a_comment_or_a_string_is_not_a_constraint(self):
        from super_agent import sql_tokens
        fragment = "CHECK(state IN ('pending','selected'))"
        self.assertTrue(sql_tokens.contains("CREATE TABLE t (state TEXT CHECK ( state in ('pending' , 'selected') ))", fragment))
        for text in ("CREATE TABLE t (state TEXT /* CHECK(state IN ('pending','selected')) */)",
                     "CREATE TABLE t (state TEXT -- CHECK(state IN ('pending','selected'))\n)",
                     "CREATE TABLE t (state TEXT DEFAULT 'CHECK(state IN (''pending'',''selected''))')",
                     "CREATE TABLE t (state TEXT CHECK(state IN ('PENDING','selected')))"):
            with self.subTest(text=text):
                self.assertFalse(sql_tokens.contains(text, fragment))

    def test_quoting_rules(self):
        from super_agent import sql_tokens
        self.assertEqual(sql_tokens.tokens("'it''s' \"a\"\"b\" [c d] `e`"),
                         [('string', "it's"), ('ident', 'a"b'), ('ident', 'c d'), ('ident', 'e')])
        for bad in ("'open", '"open', '[open', '/* open', 'a @ b'):
            with self.subTest(bad=bad), self.assertRaises(sql_tokens.SQLTokenError):
                sql_tokens.tokens(bad)


class LexicalSchemaTests(Base):
    """Regression: the squeezed comparison accepted TEXTNOTNULL and a CHECK inside a comment."""

    def table(self, sql, rows=('pending', 'selected')):
        db = sqlite3.connect(self.path)
        db.execute(sql)
        for number, state in enumerate(rows):
            db.execute('INSERT INTO resource_candidates VALUES (?,?,?,?,?,?)',
                       ('%064x' % number, 'owner-local', 'project', 'super-agent', '{}', state))
        db.commit()
        db.close()

    def test_a_run_together_type_is_not_the_legacy_table(self):
        self.table(LEGACY.replace('payload TEXT NOT NULL', 'payload TEXTNOTNULL'))   # SQLite takes TEXTNOTNULL as a type name
        before = self.path.read_bytes()
        report = migrate(self.connection(), apply=True)
        self.assertFalse(report['applied'])
        self.assertTrue(report['schema_problem'])
        self.assertEqual(self.path.read_bytes(), before)

    def test_a_check_in_a_comment_does_not_make_the_table_checked(self):
        self.table(LEGACY.replace("state TEXT NOT NULL)",
                                  "state TEXT NOT NULL /* CHECK(state IN ('pending','selected','rejected','deferred')) */)"))
        self.assertEqual(schema_state(self.connection()), 'unchecked')
        report = migrate(self.connection(), apply=True)   # it is the legacy table (the comment is not part of it): migrated
        self.assertEqual((report['schema_problem'], report['applied'], report['schema_after']), (None, True, 'checked'))

    def test_a_check_in_a_string_default_does_not_make_the_table_checked(self):
        self.table(LEGACY.replace("payload TEXT NOT NULL",
                                  "payload TEXT NOT NULL DEFAULT 'CHECK(state IN (''pending'',''selected'',''rejected'',''deferred''))'"))
        self.assertEqual(schema_state(self.connection()), 'unchecked')
        report = migrate(self.connection(), apply=True)
        self.assertFalse(report['applied'])   # the default would be lost: not the legacy table
        self.assertTrue(report['schema_problem'])

    def test_keywords_in_another_case_and_layout_are_the_legacy_table(self):
        self.table(LEGACY.lower().replace(', ', ',\n\t').replace('(', ' (  '))
        report = migrate(self.connection(), apply=True)
        self.assertEqual((report['schema_problem'], report['applied']), (None, True))


class ConsistentReportTests(Base):
    """The report is read in one transaction: a writer between its reads cannot make its fields disagree."""

    def test_a_write_between_the_reports_reads_is_not_half_seen(self):
        self.legacy(['pending', 'selected'])
        setup = sqlite3.connect(self.path)
        setup.execute('PRAGMA journal_mode=WAL')   # so the writer is not blocked by the reader and really interleaves
        setup.close()
        writer = sqlite3.connect(self.path)
        self.addCleanup(writer.close)
        real = self.connection()
        state = {'done': False}

        class Interleaving:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                cursor = real.execute(sql, *args)
                if sql.startswith('SELECT state,count(*)') and not state['done']:
                    state['done'] = True   # right after the counts were read, another service writes rows and an index
                    writer.execute("INSERT INTO resource_candidates VALUES ('late','owner-local','project','super-agent','{}','approved')")
                    writer.execute('CREATE INDEX late_index ON resource_candidates(state)')
                    writer.commit()
                return cursor
        report = migrate(Interleaving())
        self.assertTrue(state['done'])
        self.assertEqual((report['counts'], report['invalid'], report['kept_objects']),
                         ({'pending': 1, 'selected': 1}, {}, []))   # all from the snapshot before the write
        later = migrate(self.connection())
        self.assertEqual((later['invalid'], [item['name'] for item in later['kept_objects']]), ({"'approved'": 1}, ['late_index']))

    def test_apply_reads_everything_again_inside_its_write_transaction(self):
        self.legacy(['pending'])
        writer = sqlite3.connect(self.path)
        self.addCleanup(writer.close)
        real = self.connection()

        class Racing:
            in_transaction = property(lambda self: real.in_transaction)

            def execute(self, sql, *args):
                if sql == 'BEGIN IMMEDIATE':   # between the report and the write lock, a row with another status appears
                    writer.execute("INSERT INTO resource_candidates VALUES ('late','owner-local','project','super-agent','{}','approved')")
                    writer.commit()
                return real.execute(sql, *args)
        report = migrate(Racing(), apply=True)
        self.assertFalse(report['applied'])
        self.assertEqual(report['invalid'], {"'approved'": 1})
        self.assertEqual(schema_state(real), 'unchecked')


if __name__ == '__main__':
    unittest.main()
