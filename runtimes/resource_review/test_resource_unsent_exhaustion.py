"""When the unsent retries run out, an operator can close the attempt, and the
exhaustion survives a restart.

An attempt is 'unsent' when its question is published but the card was never sent
(no send record, binding or answer). The supervisor retries that a bounded number
of times. The count must live with the attempt, not in the supervisor's memory:
a restarted supervisor must not get fresh retries, and the operator must be able to
close an attempt whose retries are spent. Closing still needs the supervisor and
sender locks, so it cannot skip a send that is in flight. No directory is ever
deleted to send again.
"""
import fcntl
import re
import unittest

import rehearsal_support as support
from rehearsal_support import Rehearsal

needs_node = unittest.skipUnless(support.node_ready(), 'Node 24+ and git required for the pinned hub kernel')
FAILED = 'CARD_NOT_SELECTED_UNSENT'


def failure_markers(r, candidate):
    return sorted(path.name for path in r.attempt(candidate).iterdir() if re.fullmatch(r'unsent-failure-\d+\.json', path.name))


@needs_node
class ExhaustedRetriesTests(unittest.TestCase):
    def exhausted(self, candidates=1):
        r = Rehearsal(self, candidates=candidates)
        first = r.candidates[0]
        run = r.supervisor(cycles=7, interval=0.05, listen=1, fault='projection-change-always')
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(run.stdout.count(FAILED), 4)   # the first send and three retries
        return r, first

    def test_three_failed_retries_make_the_attempt_blocked(self):
        r, first = self.exhausted()
        self.assertEqual((r.phase(first), r.send_states(first), r.sent()), ('question_acknowledged', [], []))
        self.assertEqual(r.read_classification(first), 'blocked')

    def test_the_failures_are_recorded_inside_the_attempt(self):
        r, first = self.exhausted()
        self.assertEqual(len(failure_markers(r, first)), 3)

    def test_the_operator_can_close_the_exhausted_attempt_and_the_queue_moves_on(self):
        r, first = self.exhausted(candidates=2)
        second = r.candidates[1]
        closed = r.retire(first)
        self.assertEqual(closed.returncode, 0, closed.stdout + closed.stderr)
        self.assertTrue((r.attempt(first) / 'retired.json').exists())
        self.assertEqual(r.read_classification(first), 'retired')
        r.click(0)
        run = r.supervisor(cycles=2, listen=20)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual((r.catalog_state(second), r.catalog_state(first)), ('selected', 'pending'))
        self.assertEqual(len(r.sent()), 1)   # the closed attempt never sent anything

    def test_a_restarted_supervisor_does_not_retry_an_exhausted_attempt(self):
        r, first = self.exhausted()
        again = r.supervisor(cycles=3, interval=0.05, listen=1, fault='projection-change-always')
        self.assertEqual(again.stdout.count(FAILED), 0, again.stdout)
        self.assertIn('RESOURCE_QUEUE_BLOCKED', again.stdout)
        # Not even once the cause is gone: only a human closure ends the attempt.
        r.click(0)
        later = r.supervisor(cycles=3, listen=20)
        self.assertEqual(later.stdout.count(FAILED), 0)
        self.assertEqual((r.sent(), r.catalog_state(first)), ([], 'pending'))
        self.assertEqual(r.read_classification(first), 'blocked')
        self.assertEqual(len(failure_markers(r, first)), 3)   # restarting did not add or reset anything

    def test_closing_still_waits_for_a_send_that_may_be_in_flight(self):
        r, first = self.exhausted()
        with open(r.root / 'state' / 'listener.lock', 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            refused = r.retire(first)
        self.assertEqual(refused.returncode, 1)
        self.assertFalse((r.attempt(first) / 'retired.json').exists())
        with open(r.reviews / 'supervisor.lock', 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(r.retire(first).returncode, 1)
        self.assertEqual(r.retire(first).returncode, 0)


@needs_node
class EarlyClosureTests(unittest.TestCase):
    def test_an_attempt_that_provably_never_sent_can_be_closed_before_the_retries_run_out(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        stopped = r.driver(first, listen=5, fault='projection-change-always')
        self.assertEqual(stopped.returncode, 3, stopped.stdout + stopped.stderr)
        self.assertEqual(r.read_classification(first), 'unsent')
        closed = r.retire(first)
        self.assertEqual(closed.returncode, 0, closed.stdout + closed.stderr)
        self.assertEqual(r.read_classification(first), 'retired')
        self.assertEqual(r.driver(first, '--send-unsent', listen=5).returncode, 1)   # closed means closed
        self.assertEqual(r.sent(), [])

    def test_closing_is_refused_for_an_unsent_looking_attempt_whose_ledger_shows_a_send(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        r.driver(first, listen=5, fault='projection-change-always')
        database = r.planning(first)
        with database:
            database.execute("INSERT INTO planning_card_send_attempts VALUES (?,?,?,?,?)",
                             ('c', 'k', 1, 'attempted', None))
        database.close()
        # No longer provably unsent: it is an unknown send, which is blocked, not retried.
        self.assertEqual(r.read_classification(first), 'blocked')
        self.assertEqual(r.driver(first, '--send-unsent', listen=5).returncode, 1)
        self.assertEqual(r.sent(), [])


if __name__ == '__main__':
    unittest.main()
