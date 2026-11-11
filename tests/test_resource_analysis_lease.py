"""Leases and ownership of an analysis attempt.

The holder of an attempt decides how long it may hold it, and the row remembers that
(lease_expires_at). Nobody else's timeout says whether the holder is still within it.
A lease that has run out only lets another caller claim the row again; it does not
prove the old process died, so every update an attempt makes is a compare-and-swap
on its own claim token, and an attempt that lost the row learns so ('superseded')
and writes nothing.

Time is a controllable clock (resource_analysis._now is replaced), and concurrent
callers are real threads held at gates inside the fake metadata fetch or the fake
CLI, so nothing here waits for a real lease to run out. The CLI is a fake, GitHub is
a fake and every database is a temporary file; the process-group tests start real
but harmless child processes of their own.
"""
import json
import os
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from super_agent import resource_analysis
from super_agent.knowledge import AccessContext, Scope
from super_agent.resource_analysis import analyze, ensure_schema, select_for_analysis
from super_agent.resource_catalog import ResourceCatalog
from tests import test_resource_analysis as base

A_RESULT = {'response': 'A的完整分析', 'can_do': 'A的功能', 'advantages': 'A的优势'}
B_RESULT = {'response': 'B的完整分析', 'can_do': 'B的功能', 'advantages': 'B的优势'}
COLUMNS = 'status,attempts,result,failure_reason,lease_token,lease_expires_at,updated_at'


class FakeClock:
    """The only source of time for the analysis module while a test runs."""

    def __init__(self):
        self.now = datetime(2026, 11, 12, 3, 0, 0, tzinfo=timezone.utc)

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += timedelta(seconds=seconds)


class Gate:
    """Holds a fake at a point until the test lets it go."""

    def __init__(self):
        self.entered, self.release, self.calls = threading.Event(), threading.Event(), 0

    def hold(self):
        self.calls += 1
        self.entered.set()
        if not self.release.wait(30):
            raise AssertionError('test gate was never released')


def cli(outcome, structured=None, gate=None):
    """A fake CLI. outcome: success | failure | timeout."""
    def execute(command, **options):
        if gate is not None:
            gate.hold()
        if outcome == 'success':
            return subprocess.CompletedProcess(command, 0, json.dumps({'status': 'SUCCESS', 'structured_output': structured or A_RESULT}), '')
        if outcome == 'failure':
            return subprocess.CompletedProcess(command, 1, '', '')
        raise subprocess.TimeoutExpired(command, 1)
    return Mock(side_effect=execute)


def fetch(gate=None, advance=None, clock=None):
    def fetcher(repository, revision):
        if gate is not None:
            gate.hold()
        if advance:
            clock.advance(advance)
        return {'repository': base.public_record(repository), 'readme': None, 'errors': []}
    return Mock(side_effect=fetcher)


class LeaseCase(base.Case):
    migrated = True   # the table exists from the start; MigrationTests build their own old tables

    def setUp(self):
        super().setUp()
        if self.migrated:
            ensure_schema(self.c.db)
        self.clock = FakeClock()
        patcher = patch.object(resource_analysis, '_now', self.clock)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.threads = []
        self.addCleanup(self.finish_threads)

    def finish_threads(self):
        for thread in self.threads:
            thread.join(10)

    def spawn(self, candidate=None, **options):
        """analyze() in its own thread with its own connection, as a separate process would."""
        candidate = candidate or self.i
        options.setdefault('environ', base.HOME)
        box = {}

        def target():
            catalog = ResourceCatalog(self.path)
            try:
                box['report'] = analyze(catalog, self.x, self.s, candidate['id'], binary='/path/agy', cwd='/empty', **options)
            except BaseException as error:   # surfaced by the test that joins
                box['error'] = error
            finally:
                catalog.close()
        thread = threading.Thread(target=target, daemon=True)
        thread.start()
        self.threads.append(thread)
        return thread, box

    def join(self, thread, box):
        thread.join(30)
        self.assertFalse(thread.is_alive(), 'the attempt did not finish')
        self.assertNotIn('error', box, box.get('error'))
        return box['report']

    def row(self, candidate=None):
        return tuple(self.c.db.execute('SELECT %s FROM resource_analysis_runs WHERE candidate_id=?' % COLUMNS,
                                       ((candidate or self.i)['id'],)).fetchone())

    def whole_row(self, candidate=None):
        return tuple(self.c.db.execute('SELECT * FROM resource_analysis_runs WHERE candidate_id=?',
                                       ((candidate or self.i)['id'],)).fetchone())

    def lease_of(self, seconds_timeout):
        return resource_analysis.lease_seconds(seconds_timeout, resource_analysis.METADATA_BUDGET_S)

    def refused(self, candidate=None, previous='started', attempts=1, reason='in_progress'):
        return {'status': 'already_attempted', 'candidate_id': (candidate or self.i)['id'], 'previous_status': previous,
                'attempts': attempts, 'reason': reason}

    def superseded(self, attempts):
        return {'candidate_id': self.i['id'], 'status': 'superseded', 'attempts': attempts, 'reason': 'lease_superseded'}


class LeaseTermTests(LeaseCase):
    """The holder fixes the term, and a caller with a short timeout cannot shorten it."""

    def test_a_short_timeout_cannot_take_over_while_the_holders_own_lease_is_valid_during_the_metadata_request(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(gate), execute=cli('success'))
        self.assertTrue(gate.entered.wait(30))                 # A has claimed and is inside the metadata request
        claimed = self.row()
        self.assertEqual(claimed[1], 1)
        self.clock.advance(142)                                # the moment the old inference gave B the row
        before = self.whole_row()
        b_execute = cli('success', B_RESULT)
        self.assertEqual(self.call(b_execute, print_timeout_s=1), self.refused())
        b_execute.assert_not_called()
        self.assertEqual(self.whole_row(), before)             # not a field of the row moved
        self.assertEqual(select_for_analysis(self.c, self.x, self.s, max_attempts=3), [])
        gate.release.set()
        report = self.join(thread, box)
        self.assertEqual(report, {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 1})
        row = self.row()
        self.assertEqual((row[0], row[1], json.loads(row[2])['can_do'], row[3], row[4]), ('completed', 1, A_RESULT['can_do'], None, None))

    def test_a_short_timeout_cannot_take_over_while_the_holders_own_lease_is_valid_during_the_cli_run(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        expires = self.row()[5]
        for moment in (142, 300, self.lease_of(300) - 1):
            with self.subTest(seconds_after_claim=moment):
                self.clock.now = FakeClock().now + timedelta(seconds=moment)
                self.assertEqual(self.call(cli('success', B_RESULT), print_timeout_s=1), self.refused())
        self.assertEqual(self.row()[5], expires)               # B's calls changed nothing about A's lease
        gate.release.set()
        self.assertEqual(self.join(thread, box)['status'], 'completed')

    def test_the_lease_is_the_holders_and_is_stored_with_a_claim_token(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        status, attempts, result, reason, token, expires, updated = self.row()
        self.assertEqual((status, attempts, result, reason), ('started', 1, None, None))
        self.assertRegex(token, r'^[0-9a-f]{32}$')
        self.assertEqual(expires, (self.clock() + timedelta(seconds=self.lease_of(300))).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        self.assertGreater(self.lease_of(300), 300 + resource_analysis.SUBPROCESS_MARGIN_S)   # covers the holder's own run
        gate.release.set()
        self.join(thread, box)
        short, other_gate = self.observed('o/short', revision='b' * 40), Gate()
        thread, box = self.spawn(short, print_timeout_s=1, execute=cli('success', gate=other_gate), fetch_metadata=fetch())
        self.assertTrue(other_gate.entered.wait(30))
        self.assertEqual(self.row(short)[5], (self.clock() + timedelta(seconds=self.lease_of(1))).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        other_gate.release.set()
        self.join(thread, box)

    def test_the_lease_only_lets_a_caller_claim_again_after_it_has_run_out(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        claimed_at = self.clock()
        self.clock.now = claimed_at + timedelta(seconds=self.lease_of(300))   # exactly the end of the lease: still the holder's
        self.assertEqual(self.call(cli('success', B_RESULT), print_timeout_s=1)['reason'], 'in_progress')
        self.clock.advance(1)
        self.assertEqual(self.call(cli('success', B_RESULT), print_timeout_s=1), {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 2})
        gate.release.set()
        self.assertEqual(self.join(thread, box), self.superseded(1))

    def test_selection_follows_the_stored_lease_not_any_callers_timeout(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        self.clock.advance(400)
        self.assertEqual(select_for_analysis(self.c, self.x, self.s), [])
        self.clock.advance(100)                                # past the holder's lease
        self.assertEqual(select_for_analysis(self.c, self.x, self.s), [self.i['id']])
        gate.release.set()
        self.join(thread, box)

    def test_a_lease_that_ran_out_but_was_not_taken_still_belongs_to_its_holder(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        self.clock.advance(self.lease_of(300) + 5000)          # long overdue, yet nobody claimed
        gate.release.set()
        self.assertEqual(self.join(thread, box), {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 1})
        self.assertEqual(self.row()[0], 'completed')


class MetadataBudgetTests(LeaseCase):
    """The metadata phase has a wall-clock budget: a socket timeout only bounds one network operation."""

    def test_a_request_that_overruns_the_budget_is_abandoned_and_its_late_answer_is_ignored(self):
        gate = Gate()
        execute = cli('success')
        started = time.monotonic()
        report = self.call(execute, fetch_metadata=fetch(gate), metadata_budget_s=0.2)
        self.assertLess(time.monotonic() - started, 10)        # it did not wait for the stuck request
        self.assertEqual(report, {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 1})
        prompt = self.prompt(execute)
        self.assertIn('EXTERNAL_PUBLIC_TEXT: {} END_EXTERNAL_PUBLIC_TEXT.', prompt)   # catalog evidence only, nothing from the stuck call
        self.assertTrue(gate.entered.is_set())
        gate.release.set()                                     # the abandoned call ends on its own and touches nothing
        time.sleep(0.05)
        self.assertEqual(self.row()[0], 'completed')

    def test_an_overrun_for_a_repository_the_catalog_cannot_vouch_for_is_unconfirmed(self):
        candidate = self.proposed('typed/by-hand')
        gate = Gate()
        execute = cli('success')
        report = self.call(execute, candidate, fetch_metadata=fetch(gate), metadata_budget_s=0.2)
        self.assertEqual((report['status'], report['reason']), ('uncertain', 'public_unconfirmed'))
        execute.assert_not_called()
        gate.release.set()

    def test_the_lease_covers_the_budget_and_a_bad_budget_is_refused_before_anything_is_counted(self):
        gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, metadata_budget_s=90, fetch_metadata=fetch(gate), execute=cli('success'))
        self.assertTrue(gate.entered.wait(30))
        self.assertEqual(self.row()[5], (self.clock() + timedelta(seconds=resource_analysis.lease_seconds(300, 90))).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        gate.release.set()
        self.join(thread, box)
        for bad in (0, -1, '60', None, True, float('nan'), float('inf')):
            with self.subTest(bad=bad):
                other = self.observed('o/bad%s' % abs(hash(str(bad))), revision='%040x' % (abs(hash(str(bad))) % 10 ** 12 + 1))
                with self.assertRaises(ValueError):
                    self.call(cli('success'), other, metadata_budget_s=bad)
                self.assertIsNone(self.c.db.execute('SELECT 1 FROM resource_analysis_runs WHERE candidate_id=?', (other['id'],)).fetchone())


class RenewalTests(LeaseCase):
    def test_the_lease_is_extended_when_the_cli_starts_after_a_slow_metadata_phase(self):
        gate = Gate()
        started = self.clock()
        thread, box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(advance=200, clock=self.clock),
                                 execute=cli('success', gate=gate))
        self.assertTrue(gate.entered.wait(30))
        window = resource_analysis.lease_seconds(300, 0)       # the CLI phase alone, measured from its own start
        self.assertEqual(self.row()[5], (started + timedelta(seconds=200 + window)).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        gate.release.set()
        self.join(thread, box)

    def test_an_attempt_that_lost_the_row_during_metadata_does_not_run_the_cli(self):
        gate = Gate()
        a_execute = cli('success', A_RESULT)
        thread, box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(gate), execute=a_execute)
        self.assertTrue(gate.entered.wait(30))
        self.clock.advance(self.lease_of(300) + 1)
        self.assertEqual(self.call(cli('success', B_RESULT), print_timeout_s=1)['status'], 'completed')
        done = self.whole_row()
        gate.release.set()
        self.assertEqual(self.join(thread, box), self.superseded(1))
        a_execute.assert_not_called()                          # no second model run for a row it no longer owns
        self.assertEqual(self.whole_row(), done)


class RenewalByTheLoserTests(LeaseCase):
    def test_an_attempt_that_lost_the_row_to_a_running_holder_cannot_extend_that_holders_lease(self):
        a_gate, b_gate = Gate(), Gate()
        a_execute = cli('success', A_RESULT)
        a_thread, a_box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(a_gate), execute=a_execute)
        self.assertTrue(a_gate.entered.wait(30))
        self.clock.advance(self.lease_of(300) + 1)
        b_thread, b_box = self.spawn(print_timeout_s=1, fetch_metadata=fetch(), execute=cli('success', B_RESULT, b_gate))
        self.assertTrue(b_gate.entered.wait(30))
        held = self.whole_row()                                # B holds the row and is running
        self.assertEqual((held[1], held[4]), ("started", 2))
        self.clock.advance(1000)                               # a renewal by A would visibly move B's lease and timestamp
        a_gate.release.set()
        self.assertEqual(self.join(a_thread, a_box), self.superseded(1))
        a_execute.assert_not_called()
        self.assertEqual(self.whole_row(), held)
        b_gate.release.set()
        self.assertEqual(self.join(b_thread, b_box), {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 2})


class TakeoverTests(LeaseCase):
    """A's lease ran out and B owns the row; then A finishes late, in each way, with B in each state."""

    def late(self, a_outcome, b_state):
        with self.c.db:
            self.c.db.execute('DELETE FROM resource_analysis_runs')
        self.clock.now = FakeClock().now
        a_gate, b_gate = Gate(), Gate()
        a_structured = A_RESULT
        a_thread, a_box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(), execute=cli(a_outcome, a_structured, a_gate))
        self.assertTrue(a_gate.entered.wait(30))
        a_token = self.row()[4]
        self.clock.advance(self.lease_of(300) + 1)
        if b_state == 'running':
            b_thread, b_box = self.spawn(print_timeout_s=1, fetch_metadata=fetch(), execute=cli('success', B_RESULT, b_gate))
            self.assertTrue(b_gate.entered.wait(30))
        else:
            outcome = {'completed': 'success', 'uncertain': 'timeout'}[b_state]
            report = self.call(cli(outcome, B_RESULT), print_timeout_s=1, fetch_metadata=fetch())
            self.assertEqual(report['attempts'], 2)
            b_thread = b_box = None
        owner = self.row()
        self.assertEqual((owner[1], owner[4] != a_token), (2, True))   # B holds it: second attempt, its own token
        snapshot = self.whole_row()
        a_gate.release.set()                                   # A finishes late
        a_report = self.join(a_thread, a_box)
        return a_report, snapshot, b_gate, b_thread, b_box

    def test_a_late_result_of_any_kind_is_superseded_and_changes_nothing(self):
        for a_outcome in ('success', 'failure', 'timeout'):
            for b_state in ('running', 'completed', 'uncertain'):
                with self.subTest(a=a_outcome, b=b_state):
                    a_report, snapshot, _gate, _thread, _box = self.late(a_outcome, b_state)
                    self.assertEqual(a_report, self.superseded(1))
                    self.assertEqual(self.whole_row(), snapshot)       # status, result, reason, token, lease, attempts, time
                    self.assertEqual(self.run_row()['attempts'], 2)    # one claim each: the limit is not used up by the loser
                    _gate.release.set()
                    if _thread:
                        self.assertEqual(self.join(_thread, _box)['status'], 'completed')

    def test_a_late_success_does_not_complete_or_overwrite_the_new_holders_row(self):
        a_report, snapshot, b_gate, b_thread, b_box = self.late('success', 'running')
        self.assertEqual(a_report, self.superseded(1))
        row = self.row()
        self.assertEqual((row[0], row[1], row[2], row[3]), ('started', 2, None, None))   # B is still running, nothing completed
        b_gate.release.set()
        self.assertEqual(self.join(b_thread, b_box), {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 2})
        final = self.row()
        self.assertEqual((final[0], final[1], json.loads(final[2])['can_do'], final[3], final[4]), ('completed', 2, B_RESULT['can_do'], None, None))

    def test_a_late_failure_does_not_overwrite_status_result_or_reason_of_the_new_holder(self):
        a_report, snapshot, b_gate, b_thread, b_box = self.late('failure', 'completed')
        self.assertEqual(a_report, self.superseded(1))
        final = self.row()
        self.assertEqual((final[0], final[1], json.loads(final[2])['can_do'], final[3]), ('completed', 2, B_RESULT['can_do'], None))
        a_report, snapshot, b_gate, b_thread, b_box = self.late('failure', 'uncertain')
        self.assertEqual(a_report, self.superseded(1))
        row = self.row(self.i)
        self.assertEqual((row[0], row[1], row[2], row[3]), ('uncertain', 2, None, 'timeout'))   # B's own code, not A's cli_failed

    def test_the_new_holder_can_still_finish_and_a_still_later_caller_sees_the_final_state(self):
        a_report, snapshot, b_gate, b_thread, b_box = self.late('timeout', 'running')
        b_gate.release.set()
        self.join(b_thread, b_box)
        self.assertEqual(self.call(cli('success'), max_attempts=10), self.refused(previous='completed', attempts=2, reason='completed'))


class OwnershipUpdateTests(LeaseCase):
    """Every way an attempt can end is a compare-and-swap on its own token."""

    def claimed(self, **options):
        claimed, attempt, token = resource_analysis._claim(self.c.db, self.i['id'], 3, **options)[:3]
        self.assertTrue(claimed)
        return attempt, token

    def test_only_the_owner_may_record_success_failure_or_uncertainty(self):
        for status, reason in (('completed', None), ('failed', 'cli_failed'), ('uncertain', 'timeout')):
            with self.subTest(status=status):
                self.tearDown_database()
                attempt, token = self.claimed()
                before = self.whole_row()
                result = json.dumps(B_RESULT) if status == 'completed' else None
                self.assertFalse(resource_analysis._finish(self.c.db, self.i['id'], 'f' * 32, status, reason, result))
                self.assertEqual(self.whole_row(), before)
                self.assertTrue(resource_analysis._finish(self.c.db, self.i['id'], token, status, reason, result))
                self.assertEqual(self.row()[0], status)
                self.assertFalse(resource_analysis._finish(self.c.db, self.i['id'], token, 'failed', 'cli_failed', None),
                                 'a finished attempt cannot record a second outcome')
                self.assertEqual(self.row()[0], status)

    def test_a_finished_row_is_never_reopened_by_a_stale_token(self):
        attempt, token = self.claimed()
        resource_analysis._finish(self.c.db, self.i['id'], token, 'completed', None, json.dumps(A_RESULT))
        done = self.whole_row()
        for status, reason in (('failed', 'cli_failed'), ('uncertain', 'timeout'), ('completed', None)):
            self.assertFalse(resource_analysis._finish(self.c.db, self.i['id'], token, status, reason, json.dumps(B_RESULT)))
        self.assertEqual(self.whole_row(), done)

    def tearDown_database(self):
        with self.c.db:
            self.c.db.execute('DELETE FROM resource_analysis_runs')


class ReasonCodeTests(LeaseCase):
    LEAKS = ('SECRET-PATH-IN-ERROR', 'TOKEN=abc123', 'SECRETLEAK', 'ghp_SYNTHETIC')

    def stored(self, candidate=None):
        return self.row(candidate)[3]

    def dump(self):
        return json.dumps([list(map(str, row)) for row in self.c.db.execute('SELECT * FROM resource_analysis_runs')])

    def test_every_failure_path_stores_a_fixed_code_and_never_raw_text(self):
        garbage = subprocess.CompletedProcess([], 0, 'SECRETLEAK not json', 'TOKEN=abc123')
        cases = [
            ('home_missing', dict(environ={}), cli('success')),
            ('public_unconfirmed', dict(fetch_metadata=Mock(return_value={'repository': base.public_record('x/y', private=True), 'readme': None, 'errors': []})), cli('success')),
            ('timeout', {}, Mock(side_effect=subprocess.TimeoutExpired(['agy', 'SECRET-PATH-IN-ERROR'], 1))),
            ('cli_unavailable', {}, Mock(side_effect=OSError('SECRET-PATH-IN-ERROR ghp_SYNTHETIC'))),
            ('cli_failed', {}, Mock(return_value=subprocess.CompletedProcess([], 2, 'TOKEN=abc123', 'SECRET-PATH-IN-ERROR'))),
            ('invalid_output', {}, Mock(return_value=garbage)),
        ]
        for index, (code, options, execute) in enumerate(cases):
            with self.subTest(code=code):
                candidate = self.observed('o/c%d' % index, revision='%040x' % (index + 1))
                report = self.call(execute, candidate, **options)
                self.assertEqual(report['reason'], code)
                self.assertEqual(self.stored(candidate), code)
                self.assertIn(code, resource_analysis.REASON_CODES)
        for leak in self.LEAKS:
            self.assertNotIn(leak, self.dump())
        self.assertEqual({row[0] for row in self.c.db.execute('SELECT failure_reason FROM resource_analysis_runs')} - {None},
                         {code for code, _o, _e in cases})

    def test_success_and_a_new_claim_clear_the_reason(self):
        self.call(Mock(return_value=subprocess.CompletedProcess([], 1, '', '')))
        self.assertEqual(self.stored(), 'cli_failed')
        self.assertEqual(self.call(cli('success'))['status'], 'completed')
        self.assertEqual(self.stored(), None)
        other = self.observed('o/retry', revision='c' * 40)
        self.call(Mock(return_value=subprocess.CompletedProcess([], 1, '', '')), other)
        gate = Gate()
        thread, box = self.spawn(other, execute=cli('success', gate=gate), fetch_metadata=fetch())
        self.assertTrue(gate.entered.wait(30))
        self.assertEqual(self.stored(other), None)             # the new attempt starts with no reason
        gate.release.set()
        self.join(thread, box)

    def test_an_unknown_reason_is_never_stored_as_given(self):
        attempt, token = resource_analysis._claim(self.c.db, self.i['id'], 3)[1:3]
        resource_analysis._finish(self.c.db, self.i['id'], token, 'failed', 'free text: SECRET-PATH-IN-ERROR', None)
        self.assertEqual(self.stored(), 'internal_error')
        self.assertNotIn('SECRET-PATH', self.dump())

    def test_a_failure_by_a_superseded_attempt_stores_no_code(self):
        a_gate = Gate()
        thread, box = self.spawn(print_timeout_s=300, fetch_metadata=fetch(), execute=cli('failure', gate=a_gate))
        self.assertTrue(a_gate.entered.wait(30))
        self.clock.advance(self.lease_of(300) + 1)
        self.call(cli('timeout'), print_timeout_s=1)
        a_gate.release.set()
        self.assertEqual(self.join(thread, box)['status'], 'superseded')
        self.assertEqual(self.row()[3], 'timeout')


class MigrationTests(LeaseCase):
    migrated = False
    PR5_TABLE = '''CREATE TABLE resource_analysis_runs
        (candidate_id TEXT PRIMARY KEY, status TEXT NOT NULL, result TEXT, updated_at TEXT NOT NULL,
         attempts INTEGER NOT NULL DEFAULT 0)'''
    OLD_TABLE = base.OLD_TABLE
    ANCIENT = '2026-11-01T00:00:00+00:00'

    def table(self, ddl, rows):
        with self.c.db:
            self.c.db.execute(ddl)
            marks = ','.join('?' * len(rows[0]))
            self.c.db.executemany('INSERT INTO resource_analysis_runs VALUES (%s)' % marks, rows)

    def columns(self):
        return [row[1] for row in self.c.db.execute('PRAGMA table_info(resource_analysis_runs)')]

    def test_a_database_from_before_attempts_gets_every_new_column(self):
        self.table(self.OLD_TABLE, [('p', 'pending', None, self.ANCIENT), ('f', 'failed', None, self.ANCIENT),
                                    ('c', 'completed', '{}', self.ANCIENT), ('s', 'started', None, self.ANCIENT)])
        ensure_schema(self.c.db)
        self.assertEqual(self.columns(), ['candidate_id', 'status', 'result', 'updated_at', 'attempts',
                                          'lease_token', 'lease_expires_at', 'failure_reason'])
        rows = {row[0]: row for row in self.c.db.execute('SELECT candidate_id,status,attempts,failure_reason,lease_token FROM resource_analysis_runs')}
        self.assertEqual((rows['p'][2], rows['f'][2], rows['c'][2], rows['s'][2]), (0, 1, 1, 1))
        self.assertEqual({row[3] for row in rows.values()}, {None})
        self.assertEqual({row[4] for row in rows.values()}, {None})

    def test_a_database_from_the_earlier_attempts_version_keeps_counts_and_gains_the_new_columns(self):
        self.table(self.PR5_TABLE, [('f', 'failed', None, self.ANCIENT, 2), ('c', 'completed', '{}', self.ANCIENT, 1),
                                    ('s', 'started', None, self.ANCIENT, 2)])
        ensure_schema(self.c.db)
        self.assertEqual(self.columns()[-3:], ['lease_token', 'lease_expires_at', 'failure_reason'])
        self.assertEqual({row[0]: row[1] for row in self.c.db.execute('SELECT candidate_id,attempts FROM resource_analysis_runs')},
                         {'f': 2, 'c': 1, 's': 2})

    def test_an_old_started_row_is_not_taken_over_just_because_its_timestamp_is_old(self):
        for index, (ddl, row) in enumerate(((self.OLD_TABLE, ('x', 'started', None, self.ANCIENT)),
                                           (self.PR5_TABLE, ('x', 'started', None, self.ANCIENT, 1)))):
            with self.subTest(origin=['original', 'earlier attempts version'][index]):
                with self.c.db:
                    self.c.db.execute('DROP TABLE IF EXISTS resource_analysis_runs')
                    self.c.db.execute(ddl)
                    self.c.db.execute('INSERT INTO resource_analysis_runs VALUES (%s)' % ','.join('?' * len(row)), row)
                    self.c.db.execute("UPDATE resource_analysis_runs SET candidate_id=?", (self.i['id'],))
                ensure_schema(self.c.db)
                seen_at = self.clock()
                lease = self.c.db.execute('SELECT lease_expires_at FROM resource_analysis_runs').fetchone()[0]
                self.assertEqual(lease, (seen_at + timedelta(seconds=resource_analysis.LEGACY_LEASE_S)).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
                self.assertEqual(select_for_analysis(self.c, self.x, self.s), [])
                self.assertEqual(self.call(cli('success'))['reason'], 'in_progress')
                self.clock.advance(resource_analysis.LEGACY_LEASE_S - 1)
                self.assertEqual(self.call(cli('success'))['reason'], 'in_progress')
                self.clock.advance(2)
                self.assertEqual(select_for_analysis(self.c, self.x, self.s), [self.i['id']])
                self.assertEqual(self.call(cli('success'))['status'], 'completed')
                self.clock.now = FakeClock().now

    def test_repeating_the_migration_neither_extends_leases_nor_resets_counts(self):
        self.table(self.PR5_TABLE, [(self.i['id'], 'started', None, self.ANCIENT, 2)])
        ensure_schema(self.c.db)
        first = self.whole_row()
        self.clock.advance(100)
        for _ in range(3):
            ensure_schema(self.c.db)
        other = ResourceCatalog(self.path)
        self.addCleanup(other.close)
        ensure_schema(other.db)
        self.assertEqual(self.whole_row(), first)
        self.assertEqual(len(self.columns()), 8)

    def test_a_started_row_that_older_code_left_without_a_lease_is_given_one_on_sight(self):
        ensure_schema(self.c.db)
        with self.c.db:
            self.c.db.execute("INSERT INTO resource_analysis_runs(candidate_id,status,result,updated_at,attempts) VALUES (?,?,?,?,?)",
                              (self.i['id'], 'started', None, self.ANCIENT, 1))
        self.assertEqual(select_for_analysis(self.c, self.x, self.s), [])       # given a lease on sight, so not claimable
        seen_at = self.clock()
        self.assertEqual(self.row()[5], (seen_at + timedelta(seconds=resource_analysis.LEGACY_LEASE_S)).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        self.assertEqual(self.call(cli('success'))['reason'], 'in_progress')

    def test_a_new_database_is_created_complete_and_other_rows_are_left_alone(self):
        ensure_schema(self.c.db)
        self.assertEqual(self.columns(), ['candidate_id', 'status', 'result', 'updated_at', 'attempts',
                                          'lease_token', 'lease_expires_at', 'failure_reason'])
        with self.assertRaises(sqlite3.IntegrityError):
            with self.c.db:
                self.c.db.execute("INSERT INTO resource_analysis_runs(candidate_id,status,updated_at) VALUES ('a','started','t')")
                self.c.db.execute("INSERT INTO resource_analysis_runs(candidate_id,status,updated_at) VALUES ('a','started','t')")


def alive(pid):
    try:
        with open('/proc/%d/stat' % pid) as stream:
            return stream.read().rsplit(')', 1)[1].split()[0] != 'Z'     # a zombie is already dead
    except OSError:
        return False


FAKE_AGY_TREE = '''#!{python}
# A stand-in CLI that starts a child of its own and then hangs, like a CLI that spawns helpers.
import os, signal, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__))
ignore = os.path.exists(os.path.join(here, 'ignore-sigterm'))
if ignore:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
child_code = ("import os, signal, sys, time\\n"
              "ignore = %r\\n"
              "if ignore: signal.signal(signal.SIGTERM, signal.SIG_IGN)\\n"
              "open(%r, 'w').write(str(os.getpid()))\\n"
              "time.sleep(120)\\n") % (ignore, os.path.join(here, 'child.pid'))
child = subprocess.Popen([sys.executable, '-c', child_code])
open(os.path.join(here, 'leader.pid'), 'w').write(str(os.getpid()))
time.sleep(120)
'''

FAKE_AGY_OK = '''#!{python}
import json, sys
print(json.dumps({{'status': 'SUCCESS', 'structured_output': {{'response': 'r', 'can_do': 'x', 'advantages': 'y'}}}}))
'''


class ProcessGroupTests(base.Case):
    def setUp(self):
        super().setUp()
        self.tools = os.path.join(self.temporary.name, 'tools')
        os.mkdir(self.tools)
        self.agy = os.path.join(self.tools, 'agy')
        self.addCleanup(self.kill_leftovers)

    def script(self, text):
        with open(self.agy, 'w') as stream:
            stream.write(text.format(python=sys.executable))
        os.chmod(self.agy, 0o700)

    def pid(self, name):
        deadline = time.monotonic() + 10
        path = os.path.join(self.tools, name)
        while time.monotonic() < deadline:
            if os.path.exists(path) and open(path).read().strip():
                return int(open(path).read())
            time.sleep(0.02)
        self.fail(name + ' was never written')

    def kill_leftovers(self):
        for name in ('child.pid', 'leader.pid'):
            path = os.path.join(self.tools, name)
            if os.path.exists(path) and open(path).read().strip():
                try:
                    os.kill(int(open(path).read()), signal.SIGKILL)
                except OSError:
                    pass

    def gone(self, pid, within=10):
        deadline = time.monotonic() + within
        while time.monotonic() < deadline:
            if not alive(pid):
                return True
            time.sleep(0.02)
        return False

    def run_tree(self, **options):
        started = time.monotonic()
        with patch.object(resource_analysis, 'SUBPROCESS_MARGIN_S', 0):
            report = analyze(self.c, self.x, self.s, self.i['id'], binary=self.agy, cwd=self.tools, environ=base.HOME,
                             print_timeout_s=1, **options)
        return report, time.monotonic() - started

    def test_a_timeout_reclaims_the_whole_process_group_and_waits_for_it(self):
        self.script(FAKE_AGY_TREE)
        report, elapsed = self.run_tree()
        self.assertEqual((report['status'], report['reason']), ('uncertain', 'timeout'))
        leader, child = self.pid('leader.pid'), self.pid('child.pid')
        self.assertFalse(alive(leader), 'the leader is still running')
        self.assertFalse(alive(child), 'a child of the CLI survived the timeout')   # nothing left behind when analyze() returned
        self.assertLess(elapsed, 15)

    def test_children_that_ignore_the_polite_signal_are_killed_too(self):
        self.script(FAKE_AGY_TREE)
        open(os.path.join(self.tools, 'ignore-sigterm'), 'w').close()
        with patch.object(resource_analysis, 'TERMINATE_GRACE_S', 0.3):
            report, elapsed = self.run_tree()
        self.assertEqual(report['reason'], 'timeout')
        self.assertFalse(alive(self.pid('leader.pid')))
        self.assertFalse(alive(self.pid('child.pid')))

    def test_the_runner_itself_reaps_the_group_and_raises_the_timeout(self):
        self.script(FAKE_AGY_TREE)
        with patch.object(resource_analysis, 'TERMINATE_GRACE_S', 0.3):
            with self.assertRaises(subprocess.TimeoutExpired):
                resource_analysis.run_in_process_group([self.agy], cwd=self.tools, env=dict(os.environ), timeout=0.5)
        self.assertFalse(alive(self.pid('child.pid')))
        self.assertFalse(alive(self.pid('leader.pid')))

    def test_the_group_gets_the_polite_stop_and_its_grace_before_anything_is_killed(self):
        self.script('''#!{python}
import os, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__))
child = ("import os, signal, sys, time\\n"
         "def stop(*_):\\n"
         "    time.sleep(0.3)\\n"
         "    open(%r, 'w').write('finished a polite stop')\\n"
         "    sys.exit(0)\\n"
         "signal.signal(signal.SIGTERM, stop)\\n"
         "open(%r, 'w').write(str(os.getpid()))\\n"
         "time.sleep(120)\\n") % (os.path.join(here, 'polite.marker'), os.path.join(here, 'child.pid'))
subprocess.Popen([sys.executable, '-c', child])
time.sleep(120)
''')
        with patch.object(resource_analysis, 'TERMINATE_GRACE_S', 5):
            with self.assertRaises(subprocess.TimeoutExpired):
                resource_analysis.run_in_process_group([self.agy], cwd=self.tools, env=dict(os.environ), timeout=1)
        marker = os.path.join(self.tools, 'polite.marker')
        self.assertTrue(os.path.exists(marker), 'the helper was killed instead of being allowed to stop')
        self.assertEqual(open(marker).read(), 'finished a polite stop')
        self.assertFalse(alive(self.pid('child.pid')))

    def test_the_runner_polls_until_the_group_is_empty_before_it_returns(self):
        sleeper = [sys.executable, '-c', 'import time; time.sleep(60)']
        polls = Mock(side_effect=[0, 2, 1, 0])
        with patch.object(resource_analysis, '_group_members', polls):
            with self.assertRaises(subprocess.TimeoutExpired):
                resource_analysis.run_in_process_group(sleeper, cwd=self.tools, env=dict(os.environ), timeout=0.2)
        self.assertEqual(polls.call_count, 4)                  # the last two polls are the wait for the group to empty

    def test_normal_completion_behaves_as_before(self):
        self.script(FAKE_AGY_OK)
        with patch.object(resource_analysis, 'SUBPROCESS_MARGIN_S', 0):
            report = analyze(self.c, self.x, self.s, self.i['id'], binary=self.agy, cwd=self.tools, environ=base.HOME,
                             print_timeout_s=5)
        self.assertEqual(report, {'candidate_id': self.i['id'], 'status': 'completed', 'attempts': 1})
        completed = resource_analysis.run_in_process_group([self.agy], cwd=self.tools, env={**os.environ, 'X': '1'}, timeout=10)
        self.assertEqual((completed.returncode, completed.stderr, json.loads(completed.stdout)['status']), (0, '', 'SUCCESS'))
        self.assertEqual(completed.args, [self.agy])
        failing = resource_analysis.run_in_process_group([sys.executable, '-c', 'import sys; sys.stderr.write("e"); sys.exit(3)'],
                                                         cwd=self.tools, env=dict(os.environ), timeout=10)
        self.assertEqual((failing.returncode, failing.stderr), (3, 'e'))

    def test_the_cli_runs_in_a_group_of_its_own_with_the_callers_environment_and_no_stdin(self):
        self.script('''#!{python}
import json, os, sys
print(json.dumps({{'pgid': os.getpgid(0), 'pid': os.getpid(), 'home': os.environ.get('HOME'), 'stdin': sys.stdin.read(), 'cwd': os.getcwd()}}))
''')
        completed = resource_analysis.run_in_process_group([self.agy], cwd=self.tools, env={**os.environ, 'HOME': '/srv/h'}, timeout=10)
        seen = json.loads(completed.stdout)
        self.assertEqual((seen['home'], seen['stdin'], os.path.realpath(seen['cwd'])), ('/srv/h', '', os.path.realpath(self.tools)))
        self.assertEqual(seen['pgid'], seen['pid'])            # its own session and group, so one signal reaches all of it
        self.assertNotEqual(seen['pgid'], os.getpgid(0))


if __name__ == '__main__':
    unittest.main()
