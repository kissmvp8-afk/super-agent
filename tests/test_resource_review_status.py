"""Review status of resource catalog candidates and its migration (docs/resource-review-status.md)."""
import json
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
from super_agent.resource_catalog_migration import migrate, schema_state   # noqa: E402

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


if __name__ == '__main__':
    unittest.main()
