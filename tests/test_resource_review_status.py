"""Review status of resource catalog candidates and its migration (docs/resource-review-status.md)."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import migrate_resource_catalog as tool   # noqa: E402
from super_agent.knowledge import AccessContext, Scope   # noqa: E402
from super_agent.resource_catalog import REVIEW_LABELS, REVIEW_STATUSES, ResourceCatalog   # noqa: E402
from super_agent.resource_catalog_migration import migrate, open_readonly, schema_state   # noqa: E402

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
        self.assertEqual(tool.main(['--db', str(self.path), '--apply']), 0)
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
                self.assertEqual(tool.main(['--db', str(self.path), '--apply']), 1)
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
        db = open_readonly(self.path)
        try:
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
        self.assertEqual(tool.main(['--db', str(self.path), '--apply']), 0)
        self.assertEqual(schema_state(sqlite3.connect(self.path)), 'checked')
        self.assertEqual(len(self.rows()), 3)


if __name__ == '__main__':
    unittest.main()
