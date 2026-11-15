"""A resource decision is committed linearized with revocations; a pause never uses the recovery budget (review follow-up to PR #25).

commit_decision holds the SHARED control lock (super_agent/control_lock.py) from its authorization read until the catalog COMMIT:
a revocation is ordered before the read (refused, nothing decided, explicit commit-aborted-N.json) or waits until the commit is
durable. commit-intent.json is written before the catalog transaction and the completion after it; a commit whose completion was
lost is finished idempotently. A refusal is never masked by the aborted marker. The recovery's one decision attempt is reserved
inside the lock after the authorization read (before_decision), so a pause reserves nothing and needs no refund; a completion-only
recovery reserves nothing either.
"""
import json
import os
import subprocess
import sys
import unittest
from unittest import mock

from super_agent.planning_hold import HOLD_DOCUMENT, PlanningHoldDenied
from super_agent.resource_catalog import ResourceCatalog
import rehearsal_support as support
import resource_review_commit as commit
import resource_review_supervisor as supervisor
from test_resource_review_commit_hold import CommitHoldTests
from test_resource_review_recovery import Fixture, OPERATOR

needs_node = unittest.skipUnless(support.node_ready(), 'Node 24+ and git required for the pinned hub kernel')


class AtomicCommitTests(Fixture):
    prepared = CommitHoldTests.prepared
    write_control = CommitHoldTests.write_control
    recover_with = CommitHoldTests.recover_with
    snapshot = CommitHoldTests.snapshot
    pairing_reader = CommitHoldTests.pairing_reader

    def markers(self, candidate):
        return sorted(p.name for p in (self.root / candidate).iterdir() if p.name.endswith('.json'))

    def revoke_while_deciding(self, runtime):
        """Right before the catalog write, start a revocation in ANOTHER PROCESS (tests/lock_probe.py) and synchronize on what it
        reports: its non-blocking attempt must find the lock held ('blocked'), then it waits, and it must not report 'written'
        within a bounded 1 s while the commit is still open."""
        from tests import lock_probe
        seen, original = {}, ResourceCatalog.decide

        def decide(catalog, *args, **kwargs):
            revoker = lock_probe.Writer(self, runtime.control_dir, HOLD_DOCUMENT)
            seen['first_attempt'] = revoker.expect('blocked').split()[0]
            revoker.expect('waiting')
            seen['still_blocked_inside_the_commit'] = revoker.silent_for(1.0)
            seen['revoker'] = revoker
            return original(catalog, *args, **kwargs)
        return seen, mock.patch.object(ResourceCatalog, 'decide', decide)

    def test_a_revocation_after_the_read_waits_and_is_ordered_after_the_commit(self):
        candidate, runtime = self.prepared()
        seen, patch = self.revoke_while_deciding(runtime)
        with patch:
            self.assertEqual(self.recover_with(candidate, runtime)['state'], 'selected')
        self.assertEqual(seen['first_attempt'], 'blocked')        # the lock was held between the read and the commit
        self.assertTrue(seen['still_blocked_inside_the_commit'])   # nothing was written before the commit
        seen['revoker'].expect('written')                          # and the revocation progressed right after it
        self.assertEqual(seen['revoker'].finish(), 0)
        self.assertEqual((self.status(candidate), len(self.decisions(candidate))), ('done', 1))   # decided AND completed
        with self.assertRaises(PlanningHoldDenied):           # and the revocation holds for what comes after
            commit.require_commit_authorization(candidate, owner=self.owner, runtime=runtime)

    def test_a_revocation_before_the_read_decides_nothing_and_says_so(self):
        candidate, runtime = self.prepared()
        self.write_control(runtime, HOLD_DOCUMENT)
        before = self.decisions(candidate)
        arguments, keywords = self.commit_arguments(candidate, runtime)
        with self.assertRaises(PlanningHoldDenied):
            commit.commit_decision(*arguments, **keywords)
        self.assertEqual((self.decisions(candidate), self.state(candidate)), (before, 'pending'))
        self.assertEqual(self.markers(candidate), ['commit-aborted-1.json'])   # no intent: nothing was started

    def commit_arguments(self, candidate, runtime):
        import sqlite3
        from resource_decision_bridge import ResourceDecisionVerifier
        from dataclasses import asdict
        from test_resource_review_recovery import OPERATOR
        planning = sqlite3.connect(self.root / candidate / 'planning.db')
        planning.row_factory = sqlite3.Row
        self.addCleanup(planning.close)
        verifier = ResourceDecisionVerifier(planning, owner_source=self.owner, endpoint=asdict(self.endpoint), operator_open_id=OPERATOR,
                                            catalog_actor_id='installation-owner', catalog_tenant_id=self.context.tenant_id)
        catalog = ResourceCatalog(self.catalog_path, decision_verifier=verifier)
        verifier.attach_catalog(catalog)
        self.addCleanup(catalog.close)
        return (planning, catalog, self.context, self.scope, candidate, self.root / candidate), {'owner': self.owner, 'runtime': runtime}

    def test_the_refusal_survives_a_failing_or_capped_aborted_marker(self):
        candidate, runtime = self.prepared()
        self.write_control(runtime, HOLD_DOCUMENT)
        arguments, keywords = self.commit_arguments(candidate, runtime)
        for name, setup in (('marker write fails', lambda: mock.patch.object(commit, 'record_commit_aborted', side_effect=OSError('disk'))),
                            ('marker cap reached', lambda: mock.patch.object(commit, 'MAX_ABORTS', 0))):
            with self.subTest(case=name):
                with setup():
                    with self.assertRaises(PlanningHoldDenied) as caught:
                        commit.commit_decision(*arguments, **keywords)
                self.assertEqual(caught.exception.reason, 'hold')   # the control's refusal, not the marker's error

    def test_the_intent_comes_first_and_a_lost_completion_is_finished_without_a_second_decision(self):
        candidate, runtime = self.prepared()
        original = commit.publish_marker

        def lose_the_completion(directory, name, value, **kwargs):
            if name == commit.COMPLETION:
                raise OSError('power loss')
            return original(directory, name, value, **kwargs)
        with mock.patch.object(commit, 'publish_marker', side_effect=lose_the_completion):
            with self.assertRaises(OSError):
                self.recover_with(candidate, runtime)
        self.assertEqual(self.markers(candidate), ['commit-intent.json'])
        intent = commit.read_marker(self.root / candidate, commit.INTENT)
        self.assertEqual((intent['candidate_id'], intent['decision']), (candidate, 'selected'))
        self.assertEqual((self.state(candidate), self.status(candidate)), ('selected', 'commit'))   # decided, completion pending
        with mock.patch.object(ResourceCatalog, 'decide', side_effect=AssertionError('no second decision')):
            self.recover_with(candidate, runtime)
        self.assertEqual((self.status(candidate), len(self.decisions(candidate))), ('done', 1))

    def test_aborted_records_are_bounded(self):
        candidate, _ = self.prepared()
        for number in range(1, commit.MAX_ABORTS + 1):
            self.assertEqual(commit.record_commit_aborted(self.root / candidate, candidate, 'hold'), number)
        with self.assertRaises(commit.ReviewCommitError):
            commit.record_commit_aborted(self.root / candidate, candidate, 'hold')


class ReservationTests(Fixture):
    """The recovery's decision budget (one attempt) is reserved inside the lock, after the authorization read, before the intent."""
    prepared = CommitHoldTests.prepared
    write_control = CommitHoldTests.write_control
    recover_with = CommitHoldTests.recover_with
    pairing_reader = CommitHoldTests.pairing_reader

    def ready(self):
        """The commit permission fixture plus the two runtime pieces the journal needs: the reviews root and a confined opener."""
        from contextlib import contextmanager
        candidate, runtime = self.prepared()
        runtime.read_protected = self.pairing_reader
        runtime.reviews = self.root

        @contextmanager
        def directory(*names):
            assert names[0] == 'resource-reviews'
            handle = commit._open_directory(self.root.joinpath(*names[1:]))
            try:
                yield handle
            finally:
                os.close(handle)
        runtime.directory = directory
        return candidate, runtime

    def markers(self, candidate):
        return sorted(p.name for p in (self.root / candidate).iterdir() if p.name.endswith('.json'))

    def hold(self, runtime):
        from tests.run_control import HOLD, write_control
        write_control(runtime.control_dir, HOLD)   # under the exclusive lock, like an operator

    def authorize_again(self, candidate, runtime):
        from tests.run_control import authorize
        authorize(runtime.control_dir, ['resource-review-' + candidate], [self.owner])

    def recover(self, candidate, runtime, **kwargs):
        return commit.recover_commit(
            self.root / candidate, self.catalog_path, owner=self.owner, endpoint=self.endpoint, operator=OPERATOR,
            context=self.context, scope=self.scope, candidate_id=candidate, runtime=runtime, **kwargs)

    def reserving(self, candidate, runtime):
        return lambda: supervisor.reserve_retry(runtime, candidate, 'commit')

    def test_the_reservation_runs_inside_the_lock_after_the_authorization_and_before_the_intent(self):
        from super_agent import control_lock
        candidate, runtime = self.ready()
        seen = []
        original = commit.publish_marker

        def watching(directory, name, value, **kwargs):
            seen.append(('marker', name))
            return original(directory, name, value, **kwargs)

        def hook():
            seen.append(('hook', control_lock.holding(runtime.control_dir)))
        with mock.patch.object(commit, 'publish_marker', side_effect=watching):
            self.recover(candidate, runtime, before_decision=hook)
        self.assertEqual(seen[0], ('hook', True))                                   # under the lock, before anything is written
        self.assertEqual(seen[1], ('marker', commit.INTENT))

    def test_a_pause_reserves_nothing_however_often_it_happens(self):
        candidate, runtime = self.ready()
        self.hold(runtime)
        calls = []
        for _ in range(commit.MAX_ABORTS + 5):   # more pauses than any cap that used to exist
            with self.assertRaises(PlanningHoldDenied):
                self.recover(candidate, runtime, before_decision=lambda: calls.append(1))
        self.assertEqual(calls, [])
        self.assertEqual([n for n in self.markers(candidate) if n.startswith('commit-failure')], [])
        self.assertEqual(supervisor.retry_count(self.root / candidate, 'commit'), 0)
        self.authorize_again(candidate, runtime)   # authorized again: the single attempt is still there
        self.assertEqual(self.recover(candidate, runtime, before_decision=self.reserving(candidate, runtime))['state'], 'selected')
        self.assertEqual(supervisor.retry_count(self.root / candidate, 'commit'), 1)

    def test_a_revocation_before_the_read_that_loses_the_race_reserves_nothing(self):
        candidate, runtime = self.ready()
        calls = []
        original = commit.require_commit_authorization

        def revoked_first(*args, **kwargs):
            self.hold(runtime)
            return original(*args, **kwargs)
        with mock.patch.object(commit, 'require_commit_authorization', side_effect=revoked_first):
            with self.assertRaises(PlanningHoldDenied):
                self.recover(candidate, runtime, before_decision=lambda: calls.append(1))
        self.assertEqual(calls, [])

    def test_a_completion_only_recovery_reserves_nothing_and_a_failed_completion_does_not_block_the_next(self):
        candidate, runtime = self.ready()
        original = commit.publish_marker

        def lose_the_completion(directory, name, value, **kwargs):
            if name == commit.COMPLETION:
                raise OSError('disk full')
            return original(directory, name, value, **kwargs)
        with mock.patch.object(commit, 'publish_marker', side_effect=lose_the_completion):
            with self.assertRaises(OSError):
                self.recover(candidate, runtime, before_decision=self.reserving(candidate, runtime))   # a real attempt: reserves
        self.assertEqual(supervisor.retry_count(self.root / candidate, 'commit'), 1)   # the one decision attempt is used
        self.assertEqual((self.state(candidate), self.status(candidate)), ('selected', 'commit'))   # not blocked: only the marker is missing
        for attempt in range(3):   # the completion keeps failing: still no budget spent, still not blocked
            with mock.patch.object(commit, 'publish_marker', side_effect=lose_the_completion):
                with self.assertRaises(OSError):
                    self.recover(candidate, runtime, before_decision=lambda: self.fail('completion-only reserves nothing'))
            self.assertEqual((supervisor.retry_count(self.root / candidate, 'commit'), self.status(candidate)), (1, 'commit'))
        self.recover(candidate, runtime, before_decision=lambda: self.fail('completion-only reserves nothing'))
        self.assertEqual((self.status(candidate), len(self.decisions(candidate))), ('done', 1))

    def test_the_budget_of_one_still_stops_a_second_decision_attempt(self):
        candidate, runtime = self.ready()
        supervisor.reserve_retry(runtime, candidate, 'commit')   # an earlier attempt that died after reserving
        self.assertEqual(self.status(candidate), 'blocked')
        with self.assertRaises(commit.ReviewCommitError):
            self.recover(candidate, runtime, before_decision=self.reserving(candidate, runtime))
        self.assertEqual((self.state(candidate), self.decisions(candidate)), ('pending', []))   # refused before any write


@needs_node
class RecoveryEndToEndTests(unittest.TestCase):
    """The real driver, as the program the supervisor starts."""

    def run_recovery(self, r, candidate, fault=None, *, wait_for=None):
        command = [sys.executable, str(support.HERE / 'resource_queue_card_review.py'), '--candidate', candidate, '--recover-commit',
                   *r.arguments(hub_db=False, fault=fault)]
        return subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=r.environment(),
                                cwd=support.REPOSITORY)

    def journal(self, r, candidate):
        return sorted(p.name for p in r.attempt(candidate).iterdir() if p.name.startswith('commit-'))

    def test_a_revocation_before_the_recovery_commits_reserves_nothing_and_the_retry_works(self):
        from test_resource_rehearsal import CommitInterruptionTests
        from tests.run_control import write_control
        r, first = CommitInterruptionTests.interrupted(self, 'before-catalog')
        process = self.run_recovery(r, first, 'pause-before-recovery')
        support.read_until(process, 'ATHENA_RESOURCE_REVIEW_RECOVERING', timeout=60)
        write_control(r.control, HOLD_DOCUMENT)   # revoked while the recovery is starting
        code, output, error = support.finish(process, timeout=60)
        self.assertEqual(code, commit.COMMIT_PAUSED, output + error)
        self.assertIn('ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason=hold', output)
        self.assertEqual([n for n in self.journal(r, first) if 'failure' in n or 'refund' in n], [])   # nothing reserved, nothing to refund
        self.assertEqual(supervisor.retry_count(r.attempt(first), 'commit'), 0)
        self.assertEqual((r.catalog_state(first), r.decisions(first)), ('pending', []))
        from super_agent.command_inbox import Source
        from tests.run_control import authorize
        owner = json.loads((r.root / 'state' / 'owner-pairing.json').read_text())['owner']
        authorize(r.control, ['resource-review-' + c for c in r.candidates], [Source(**owner)], authorization_id='rehearsal-test')
        # authorized again: the single attempt is intact
        process = self.run_recovery(r, first)
        code, output, error = support.finish(process, timeout=60)
        self.assertEqual(code, 0, output + error)
        self.assertEqual((r.catalog_state(first), r.read_classification(first)), ('selected', 'done'))

    def test_a_recovery_whose_completion_write_fails_can_be_repeated(self):
        from test_resource_rehearsal import CommitInterruptionTests
        r, first = CommitInterruptionTests.interrupted(self, 'before-catalog')
        code, output, error = support.finish(self.run_recovery(r, first, 'before-marker'), timeout=60)
        self.assertEqual(code, 70, output + error)   # reserved, decided, then died before the completion marker
        self.assertEqual(self.journal(r, first), ['commit-failure-1.json', 'commit-intent.json'])
        self.assertEqual((r.catalog_state(first), r.marker(first, 'completion.json')), ('selected', None))
        self.assertEqual(r.read_classification(first), 'commit')   # not blocked: the decision budget is spent, the marker is not a decision
        code, output, error = support.finish(self.run_recovery(r, first), timeout=60)
        self.assertEqual(code, 0, output + error)   # completion only: no second reservation
        self.assertIn('ATHENA_RESOURCE_REVIEW_COMMIT_RECOVERED_NO_SEND', output)
        self.assertEqual(self.journal(r, first), ['commit-failure-1.json', 'commit-intent.json'])
        self.assertEqual((r.marker(first, 'completion.json')['resource_state'], r.read_classification(first), len(r.decisions(first))),
                         ('selected', 'done', 1))
