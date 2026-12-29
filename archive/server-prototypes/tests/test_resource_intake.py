"""The collector intake (docs/gemini-resource-intake.md): batches go to the human review queue only."""
import ast
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import intake_resource_batch as tool   # noqa: E402
from super_agent.knowledge import AccessContext, Scope   # noqa: E402
from super_agent.resource_catalog import ResourceCatalog   # noqa: E402
from super_agent.resource_intake import IntakeError, ResourceIntake, ReviewQueueSink   # noqa: E402

SCOPE = Scope('project', 'super-agent')
CONTEXT = AccessContext('owner-local', 'resource-intake-gemini', frozenset([SCOPE]))


def item(n, **changes):
    value = {'repository': 'owner/tool-%d' % n, 'revision': '%040x' % (n + 1), 'summary': 'A command line tool',
             'category': 'cli', 'license_id': 'Apache-2.0'}
    value.update(changes)
    return value


def batch(items, batch_id='2026-11-14-a', **changes):
    value = {'collector': 'gemini', 'batch_id': batch_id, 'generated_at': '2026-11-14T08:00:00Z', 'items': items}
    value.update(changes)
    return json.dumps(value).encode()


class Base(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'catalog.sqlite'
        self.catalog = ResourceCatalog(self.path, decision_verifier=lambda *a: True)
        self.addCleanup(self.catalog.close)
        self.intake = ResourceIntake(ReviewQueueSink(self.catalog, CONTEXT, SCOPE), enabled=True)

    def candidates(self):
        return self.catalog.db.execute('SELECT state, count(*) FROM resource_candidates GROUP BY state').fetchall()


class IntakeTests(Base):
    def test_every_item_enters_the_review_queue_as_pending(self):
        receipt = self.intake.submit(batch([item(1), item(2, repository='https://github.com/Owner/Other.git')]))
        self.assertEqual((receipt['items'], receipt['published'], receipt['decided'], receipt['repeated']), (2, False, False, False))
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 2)])
        self.assertEqual(receipt['candidates'][1]['repository'], 'owner/other')   # URL alias normalized
        stored = self.catalog.get(CONTEXT, SCOPE, receipt['candidates'][0]['candidate_id'])
        self.assertEqual(stored['analysis_source'], 'gemini:2026-11-14-a')

    def test_the_same_batch_again_changes_nothing_and_a_reused_id_is_refused(self):
        first = self.intake.submit(batch([item(1)]))
        again = self.intake.submit(batch([item(1)]))
        self.assertEqual((again['repeated'], again['candidates']), (True, first['candidates']))
        with self.assertRaises(IntakeError):
            self.intake.submit(batch([item(2)]))   # same batch id, different content
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 1)])

    def test_an_existing_decision_is_never_changed(self):
        receipt = self.intake.submit(batch([item(1)], batch_id='one'))
        candidate = receipt['candidates'][0]['candidate_id']
        self.catalog.decide(CONTEXT, SCOPE, candidate, decision='rejected', event_id='owner-event', evidence={})
        again = self.intake.submit(batch([item(1)], batch_id='two'))
        self.assertEqual((again['candidates'][0]['state'], again['already_known']), ('rejected', 1))
        self.assertEqual(self.catalog.get(CONTEXT, SCOPE, candidate)['state'], 'rejected')

    def test_any_bad_item_refuses_the_whole_batch_and_writes_nothing(self):
        bad = {
            'a state field': item(9, state='selected'), 'a decision field': dict(item(9), decision='selected'),
            'a short revision': item(9, revision='abc'), 'an upper-case revision': item(9, revision='A' * 40),
            'not GitHub': item(9, repository='https://gitlab.com/owner/tool'), 'empty summary': item(9, summary=' '),
            'long category': item(9, category='c' * 65), 'missing license': {k: v for k, v in item(9).items() if k != 'license_id'},
        }
        for name, wrong in bad.items():
            with self.subTest(case=name), self.assertRaises((IntakeError, ValueError)):
                self.intake.submit(batch([item(1), wrong], batch_id='bad-' + str(len(name))))
        for name, raw in {'duplicate key': b'{"collector":"gemini","collector":"other"}', 'NaN': b'[NaN]',
                          'other collector': batch([item(1)], collector='someone'), 'no items': batch([]),
                          'too many items': batch([item(n) for n in range(51)]), 'same item twice': batch([item(1), item(1)]),
                          'bad time': batch([item(1)], generated_at='yesterday'), 'too large': b' ' * (256 * 1024 + 1),
                          'extra key': batch([item(1)], publish=True)}.items():
            with self.subTest(case=name), self.assertRaises(IntakeError):
                self.intake.submit(raw)
        self.assertEqual(self.candidates(), [])
        self.assertEqual(self.catalog.db.execute('SELECT count(*) FROM resource_intake_batches').fetchone()[0], 0)

    def test_off_unless_enabled(self):
        off = ResourceIntake(ReviewQueueSink(self.catalog, CONTEXT, SCOPE))
        with self.assertRaises(IntakeError):
            off.submit(batch([item(1)]))
        self.assertEqual(self.candidates(), [])


OTHER_SCOPE = Scope('project', 'other-project')
OTHER_TENANT = AccessContext('other-tenant', 'resource-intake-gemini', frozenset([SCOPE]))
BOTH_SCOPES = AccessContext('owner-local', 'resource-intake-gemini', frozenset([SCOPE, OTHER_SCOPE]))


class IsolationTests(Base):
    def ledger(self):
        return self.catalog.db.execute('SELECT tenant, scope_id, batch_id FROM resource_intake_batches ORDER BY 1, 2').fetchall()

    def test_the_same_batch_id_is_separate_per_tenant_and_scope(self):
        first = self.intake.submit(batch([item(1)]))
        other_tenant = ResourceIntake(ReviewQueueSink(self.catalog, OTHER_TENANT, SCOPE), enabled=True)
        other_scope = ResourceIntake(ReviewQueueSink(self.catalog, BOTH_SCOPES, OTHER_SCOPE), enabled=True)
        for intake in (other_tenant, other_scope):
            with self.subTest(intake=intake.sink._identity):
                receipt = intake.submit(batch([item(2)]))   # same batch id, different content: not a reuse there
                self.assertEqual((receipt['repeated'], receipt['already_known']), (False, 0))
                self.assertNotEqual(receipt['candidates'], first['candidates'])
        self.assertEqual([tuple(r) for r in self.ledger()], [('other-tenant', 'super-agent', '2026-11-14-a'),
                                                             ('owner-local', 'other-project', '2026-11-14-a'),
                                                             ('owner-local', 'super-agent', '2026-11-14-a')])
        with self.assertRaises(LookupError):   # a candidate is visible only in its own tenant and scope
            self.catalog.get(OTHER_TENANT, SCOPE, first['candidates'][0]['candidate_id'])
        with self.assertRaises(IntakeError):   # and the original tenant still refuses a reused id
            self.intake.submit(batch([item(3)]))

    def test_another_tenant_cannot_replay_a_receipt(self):
        self.intake.submit(batch([item(1)]))
        other = ResourceIntake(ReviewQueueSink(self.catalog, OTHER_TENANT, SCOPE), enabled=True)
        receipt = other.submit(batch([item(1)]))
        self.assertFalse(receipt['repeated'])   # its own candidate, not the first tenant's receipt
        self.assertEqual(other.sink._catalog.get(OTHER_TENANT, SCOPE, receipt['candidates'][0]['candidate_id'])['state'], 'pending')

    def test_a_sink_needs_a_grant_for_its_scope(self):
        with self.assertRaises(Exception):
            ReviewQueueSink(self.catalog, CONTEXT, OTHER_SCOPE)

    def test_a_ledger_without_tenant_and_scope_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            catalog = ResourceCatalog(Path(directory) / 'c.sqlite')
            try:
                catalog.db.execute('CREATE TABLE resource_intake_batches (collector TEXT, batch_id TEXT, digest TEXT, '
                                   'received_at TEXT, receipt TEXT, PRIMARY KEY(collector, batch_id))')
                catalog.db.commit()
                with self.assertRaises(IntakeError):
                    ReviewQueueSink(catalog, CONTEXT, SCOPE)
            finally:
                catalog.close()


class LedgerLayoutTests(unittest.TestCase):
    """The ledger must really be ours: constraints and triggers, not only the column names."""
    GOOD = ('tenant TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, collector TEXT NOT NULL, batch_id TEXT NOT NULL, '
            'digest TEXT NOT NULL, received_at TEXT NOT NULL, receipt TEXT NOT NULL')

    def catalog(self, table_sql=None, extra=()):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        catalog = ResourceCatalog(Path(temporary.name) / 'c.sqlite')
        self.addCleanup(catalog.close)
        if table_sql is not None:
            catalog.db.execute('CREATE TABLE resource_intake_batches (%s)' % table_sql)
        for statement in extra:
            catalog.db.execute(statement)
        catalog.db.commit()
        return catalog

    TRIGGERS = ["CREATE TRIGGER resource_intake_batches_no_update BEFORE UPDATE ON resource_intake_batches "
                "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END",
                "CREATE TRIGGER resource_intake_batches_no_delete BEFORE DELETE ON resource_intake_batches "
                "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END"]

    def refused(self, catalog):
        with self.assertRaises(IntakeError):
            ReviewQueueSink(catalog, CONTEXT, SCOPE)
        self.assertFalse(catalog.db.in_transaction)

    def test_a_fresh_ledger_is_exactly_ours_and_reopening_accepts_it(self):
        catalog = self.catalog()
        ReviewQueueSink(catalog, CONTEXT, SCOPE)
        ReviewQueueSink(catalog, CONTEXT, SCOPE)   # idempotent
        names = sorted(r[0] for r in catalog.db.execute("SELECT name FROM sqlite_master WHERE tbl_name='resource_intake_batches'"))
        self.assertEqual(names, ['resource_intake_batches', 'resource_intake_batches_no_delete', 'resource_intake_batches_no_update',
                                 'sqlite_autoindex_resource_intake_batches_1'])

    def test_the_same_column_names_with_other_constraints_are_refused(self):
        key = 'PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id)'
        cases = {
            'no primary key': self.GOOD,
            'key without the scope': self.GOOD + ', PRIMARY KEY(collector, batch_id)',
            'key in another order': self.GOOD + ', PRIMARY KEY(collector, batch_id, tenant, scope_kind, scope_id)',
            'key missing a part': self.GOOD + ', PRIMARY KEY(tenant, scope_kind, collector, batch_id)',
            'nullable tenant': self.GOOD.replace('tenant TEXT NOT NULL', 'tenant TEXT') + ', ' + key,
            'nullable digest': self.GOOD.replace('digest TEXT NOT NULL', 'digest TEXT') + ', ' + key,
            'another type': self.GOOD.replace('receipt TEXT NOT NULL', 'receipt BLOB NOT NULL') + ', ' + key,
            'a default': self.GOOD.replace('receipt TEXT NOT NULL', "receipt TEXT NOT NULL DEFAULT '{}'") + ', ' + key,
            'a check': self.GOOD + ', ' + key + ", CHECK(batch_id != '')",
            'unique that hides batches': self.GOOD + ', ' + key + ', UNIQUE(digest)',
            'without rowid': self.GOOD + ', ' + key + ') WITHOUT ROWID',
        }
        for name, table in cases.items():
            with self.subTest(case=name):
                temporary = tempfile.TemporaryDirectory()
                self.addCleanup(temporary.cleanup)
                catalog = ResourceCatalog(Path(temporary.name) / 'c.sqlite')
                self.addCleanup(catalog.close)
                sql = 'CREATE TABLE resource_intake_batches (%s%s' % (table, '' if table.endswith('ROWID') else ')')
                catalog.db.execute(sql)
                for trigger in self.TRIGGERS:   # the triggers are right: only the table's own constraints differ
                    catalog.db.execute(trigger)
                catalog.db.commit()
                self.refused(catalog)

    def test_a_ledger_created_by_another_process_between_the_look_and_the_creation_is_accepted(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        path = Path(temporary.name) / 'c.sqlite'
        catalog = ResourceCatalog(path)
        self.addCleanup(catalog.close)
        real = catalog.db

        class RacingConnection:
            done = False

            def __getattr__(self, name):
                return getattr(real, name)

            def __enter__(self):
                return real.__enter__()

            def __exit__(self, *args):
                return real.__exit__(*args)

            def execute(self, sql, *args):
                cursor = real.execute(sql, *args)
                if 'sqlite_master' in sql and not self.done:
                    self.done = True   # the look found nothing; now another service creates the ledger
                    other = ResourceCatalog(path)
                    ReviewQueueSink(other, CONTEXT, SCOPE)
                    other.close()
                return cursor
        catalog.db = RacingConnection()
        ReviewQueueSink(catalog, CONTEXT, SCOPE)   # finds it already there: no "table already exists"

    def test_lexical_look_alikes_are_refused(self):
        """Regression: the squeezed comparison took TEXTNOTNULL for TEXT NOT NULL, and a quoted identifier or a comment that hides a
        change for the original."""
        key = 'PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id)'
        cases = {
            'run-together type': self.GOOD.replace('digest TEXT NOT NULL', 'digest TEXTNOTNULL') + ', ' + key,
            'run-together column name': self.GOOD.replace('receipt TEXT NOT NULL', 'receiptTEXT NOT NULL') + ', ' + key,
        }
        for name, table in cases.items():
            with self.subTest(case=name):
                catalog = self.catalog(table, extra=self.TRIGGERS)
                self.refused(catalog)
        trigger_in_disguise = [self.TRIGGERS[0], "CREATE TRIGGER resource_intake_batches_no_delete BEFORE DELETE ON resource_intake_batches "
                               "BEGIN SELECT RAISE(ABORT, 'intake ledger is append-only'); END"]   # another message text
        self.refused(self.catalog(self.GOOD + ', ' + key, extra=trigger_in_disguise))

    def test_comments_and_layout_do_not_matter(self):
        key = 'PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id)'
        table = self.GOOD.replace(', ', ',\n  /* column */ ').lower() + ',\n  -- the key\n  ' + key
        catalog = self.catalog(table, extra=[t.replace(' BEGIN ', '\nBEGIN /* append only */ ') for t in self.TRIGGERS])
        ReviewQueueSink(catalog, CONTEXT, SCOPE)   # the same definition, written differently: accepted

    def test_a_same_named_trigger_that_does_nothing_is_refused(self):
        key = 'PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id)'
        catalog = self.catalog(self.GOOD + ', ' + key, extra=[
            'CREATE TRIGGER resource_intake_batches_no_update BEFORE UPDATE ON resource_intake_batches BEGIN SELECT 1; END',
            "CREATE TRIGGER resource_intake_batches_no_delete BEFORE DELETE ON resource_intake_batches "
            "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END"])
        self.refused(catalog)

    def test_a_missing_trigger_or_an_extra_one_or_an_index_is_refused(self):
        key = 'PRIMARY KEY(tenant, scope_kind, scope_id, collector, batch_id)'
        no_delete = ("CREATE TRIGGER resource_intake_batches_no_delete BEFORE DELETE ON resource_intake_batches "
                     "BEGIN SELECT RAISE(ABORT, 'intake ledger is append only'); END")
        no_update = no_delete.replace('no_delete', 'no_update').replace('DELETE', 'UPDATE')
        cases = {
            'no triggers': [],
            'only one trigger': [no_update],
            'an extra trigger': [no_update, no_delete, 'CREATE TRIGGER sneaky AFTER INSERT ON resource_intake_batches '
                                                       "BEGIN UPDATE resource_candidates SET state='selected'; END"],
            'an extra index': [no_update, no_delete, 'CREATE INDEX hide ON resource_intake_batches(digest)'],
            'a body that differs': [no_update, no_delete.replace('append only', 'writable')],
        }
        for name, extra in cases.items():
            with self.subTest(case=name):
                self.refused(self.catalog(self.GOOD + ', ' + key, extra=extra))

    def test_the_layout_that_passed_is_the_one_the_ledger_enforces(self):
        catalog = self.catalog()
        intake = ResourceIntake(ReviewQueueSink(catalog, CONTEXT, SCOPE), enabled=True)
        intake.submit(batch([item(1)]))
        for statement in ('DELETE FROM resource_intake_batches', "UPDATE resource_intake_batches SET digest='x'"):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError):
                catalog.db.execute(statement)


class BatchTimeAndNestingTests(Base):
    def test_only_real_dates_and_times_are_accepted(self):
        good = ('2026-11-14T08:00:00Z', '2024-02-29T23:59:59Z', '2026-12-31T00:00:00Z')
        bad = ('2026-99-99T08:00:00Z', '2026-02-30T08:00:00Z', '2025-02-29T08:00:00Z', '2026-13-01T08:00:00Z', '2026-00-10T08:00:00Z',
               '2026-11-00T08:00:00Z', '2026-11-14T24:00:00Z', '2026-11-14T08:60:00Z', '2026-11-14T08:00:60Z', '0000-01-01T00:00:00Z',
               '2026-11-14 08:00:00Z', '2026-11-14T08:00:00z', '2026-11-14T08:00:00+00:00')
        for index, stamp in enumerate(good):
            with self.subTest(good=stamp):
                self.assertEqual(self.intake.submit(batch([item(index)], batch_id='g%d' % index, generated_at=stamp))['published'], False)
        for index, stamp in enumerate(bad):
            with self.subTest(bad=stamp), self.assertRaises(IntakeError):
                self.intake.submit(batch([item(50 + index)], batch_id='b%d' % index, generated_at=stamp))

    def test_deep_nesting_is_a_refusal_not_a_crash(self):
        for raw in (b'[' * 100000 + b']' * 100000, b'{"collector": ' + b'[' * 100000 + b']' * 100000 + b'}',
                    b'{"items": [' + b'{"a": ' * 40000 + b'1' + b'}' * 40000 + b']}'):
            with self.subTest(raw=raw[:20]), self.assertRaises(IntakeError):
                self.intake.submit(raw)
        self.assertEqual(self.candidates(), [])


class AllOrNothingTests(Base):
    def counts(self):
        return (self.catalog.db.execute('SELECT count(*) FROM resource_candidates').fetchone()[0],
                self.catalog.db.execute('SELECT count(*) FROM resource_intake_batches').fetchone()[0])

    def test_a_failure_after_some_proposals_writes_nothing_and_the_batch_can_be_retried(self):
        real, calls = self.catalog._propose_locked, []

        def failing(*args, **kwargs):
            calls.append(1)
            if len(calls) == 3:
                raise sqlite3.OperationalError('disk I/O error')
            return real(*args, **kwargs)
        self.catalog._propose_locked = failing
        try:
            with self.assertRaises(sqlite3.OperationalError):
                self.intake.submit(batch([item(1), item(2), item(3), item(4)]))
        finally:
            del self.catalog._propose_locked
        self.assertEqual(self.counts(), (0, 0))
        self.assertFalse(self.catalog.db.in_transaction)
        receipt = self.intake.submit(batch([item(1), item(2), item(3), item(4)]))
        self.assertEqual((receipt['repeated'], receipt['already_known'], self.counts()), (False, 0, (4, 1)))

    def test_a_failed_ledger_entry_rolls_back_every_proposal(self):
        self.catalog.db.execute("CREATE TRIGGER fail_ledger BEFORE INSERT ON resource_intake_batches "
                                "BEGIN SELECT RAISE(ABORT, 'ledger write failed'); END")
        self.catalog.db.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            self.intake.submit(batch([item(1), item(2)]))
        self.assertEqual(self.counts(), (0, 0))

    def test_a_reused_id_with_other_content_writes_nothing(self):
        self.intake.submit(batch([item(1)]))
        with self.assertRaises(IntakeError):
            self.intake.submit(batch([item(1), item(2)]))
        self.assertEqual(self.counts(), (1, 1))

    def test_proposing_outside_a_transaction_is_refused(self):
        with self.assertRaises(RuntimeError):
            self.catalog._propose_locked(CONTEXT, SCOPE, **{k: v for k, v in item(1).items()})


class ConcurrencyTests(Base):
    def run_together(self, raws, contexts=None):
        """Each submission on its own connection, all released at once; returns results (receipt or exception)."""
        contexts = contexts or [CONTEXT] * len(raws)
        barrier, results = threading.Barrier(len(raws)), [None] * len(raws)

        def submit(index):
            catalog = ResourceCatalog(self.path)
            try:
                intake = ResourceIntake(ReviewQueueSink(catalog, contexts[index], SCOPE), enabled=True)
                barrier.wait()
                results[index] = intake.submit(raws[index])
            except Exception as error:   # noqa: BLE001 - reported to the test
                results[index] = error
            finally:
                catalog.close()
        threads = [threading.Thread(target=submit, args=(index,)) for index in range(len(raws))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        return results

    def test_the_same_batch_at_once_is_taken_exactly_once(self):
        raw = batch([item(n) for n in range(10)])
        results = self.run_together([raw] * 6)
        self.assertTrue(all(isinstance(result, dict) for result in results), results)
        self.assertEqual(sorted(result['repeated'] for result in results), [False] + [True] * 5)
        self.assertEqual(len({json.dumps(result['candidates'], sort_keys=True) for result in results}), 1)
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 10)])
        self.assertEqual(self.catalog.db.execute('SELECT count(*) FROM resource_intake_batches').fetchone()[0], 1)

    def test_one_id_with_different_contents_at_once_has_one_winner(self):
        results = self.run_together([batch([item(n)]) for n in range(5)])
        accepted = [result for result in results if isinstance(result, dict)]
        self.assertEqual(len(accepted), 1, results)
        self.assertTrue(all(isinstance(result, IntakeError) for result in results if not isinstance(result, dict)))
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 1)])

    def test_overlapping_batches_at_once_create_each_candidate_once(self):
        raws = [batch([item(n) for n in range(start, start + 5)], batch_id='b%d' % start) for start in range(0, 8, 2)]
        results = self.run_together(raws)
        self.assertTrue(all(isinstance(result, dict) for result in results), results)
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 11)])   # items 0..10, each once
        self.assertEqual(sum(result['items'] - result['already_known'] for result in results), 11)

    def test_two_tenants_at_once_each_get_their_own_batch(self):
        results = self.run_together([batch([item(1)]), batch([item(1)])], contexts=[CONTEXT, OTHER_TENANT])
        self.assertEqual([result['repeated'] for result in results], [False, False])
        self.assertEqual([tuple(r) for r in self.candidates()], [('pending', 2)])


class CapabilityTests(unittest.TestCase):
    def test_the_intake_can_reach_nothing_but_proposing(self):
        tree = ast.parse((ROOT / 'super_agent' / 'resource_intake.py').read_text(encoding='utf-8'))
        modules = {alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        modules |= {(node.module or '') for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
        roots = {name.split('.')[0] for name in modules}
        self.assertFalse(roots & {'subprocess', 'socket', 'urllib', 'requests', 'os', 'shutil', 'http', 'resource_export'}, roots)
        self.assertFalse(any('export' in name or 'sender' in name for name in modules), modules)
        calls = {node.func.attr for node in ast.walk(tree) if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)}
        self.assertFalse(calls & {'decide', 'export', 'approved_index', 'publish', 'run', 'system', 'Popen'})
        self.assertEqual(sorted(name for name in vars(ReviewQueueSink) if not name.startswith('_')), ['enqueue_batch'])

    def test_the_batch_ledger_is_append_only(self):
        with tempfile.TemporaryDirectory() as directory:
            catalog = ResourceCatalog(Path(directory) / 'c.sqlite')
            try:
                ResourceIntake(ReviewQueueSink(catalog, CONTEXT, SCOPE), enabled=True).submit(batch([item(1)]))
                for statement in ('DELETE FROM resource_intake_batches', "UPDATE resource_intake_batches SET digest='x'"):
                    with self.subTest(statement=statement), self.assertRaises(Exception):
                        with catalog.db:
                            catalog.db.execute(statement)
            finally:
                catalog.close()


class CommandLineTests(Base):
    def test_disabled_by_default_then_accepts(self):
        path = self.path.parent / 'batch.json'
        path.write_bytes(batch([item(1)]))
        self.assertEqual(tool.main(['--db', str(self.path), '--tenant', 'owner-local', '--file', str(path)]), 2)
        self.assertEqual(tool.main(['--db', str(self.path), '--tenant', 'owner-local', '--file', str(path), '--enable']), 0)
        path.write_bytes(batch([item(1, state='selected')], batch_id='x'))
        self.assertEqual(tool.main(['--db', str(self.path), '--tenant', 'owner-local', '--file', str(path), '--enable']), 1)


if __name__ == '__main__':
    unittest.main()
