"""inbox -> planning-intake delivery is recoverable (docs/delivery-outbox.md).

Real process deaths at every write boundary, concurrent and repeated recovery, conflicts, the fixed failure
codes, migration of an existing inbox, and the explicit recover-delivery command. Synthetic data only.
"""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from super_agent import hermes_service
from super_agent.command_delivery import deliver_pending, recover_pending
from super_agent.command_inbox import (CommandError, CommandInbox, CommandSelectionError, Intent,
                                       ModuleReceipt, Source, VerifiedIntent)
from super_agent.first_module import PlanningIntake
from tests.run_control import authorize

ROOT = Path(__file__).resolve().parent.parent
CODES = {None, 'module_error', 'module_rejected', 'invalid_receipt'}

CHILD = '''
import json, os, sys
from super_agent.command_inbox import CommandInbox, Source
from super_agent.first_module import PlanningIntake
inbox_path, intake_path, boundary, ids = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4])
source = Source('tenant', 'app', 'chat', 'actor')
class Verifier:
    def verify(self, envelope): raise RuntimeError('this process only delivers')
inbox = CommandInbox(inbox_path, verifier=Verifier(), allowed_sources=[source])
intake = PlanningIntake(intake_path, allowed_sources=[source])
calls = {'n': 0}
def die(): os._exit(71)
def second():
    calls['n'] += 1
    if calls['n'] == 2: os._exit(71)
    return 0
if boundary == 'claim_tx':
    inbox.db.create_function('die', 0, die)
    inbox.db.execute("CREATE TEMP TRIGGER t BEFORE INSERT ON delivery_outbox BEGIN SELECT die(); END")
elif boundary in ('before_accept', 'after_accept'):
    real = intake.accept_intent
    def wrapped(intent):
        calls['n'] += 1
        if boundary == 'before_accept' and calls['n'] == 2: die()
        receipt = real(intent)
        if boundary == 'after_accept' and calls['n'] == 2: die()
        return receipt
    intake.accept_intent = wrapped
elif boundary == 'target_tx':
    intake.db.create_function('second', 0, second)
    intake.db.execute("CREATE TEMP TRIGGER t BEFORE INSERT ON planning_intake_audit WHEN NEW.event='intent_accepted' BEGIN SELECT second(); END")
elif boundary == 'finalize_tx':
    inbox.db.create_function('second', 0, second)
    inbox.db.execute("CREATE TEMP TRIGGER t BEFORE UPDATE ON delivery_outbox WHEN NEW.phase='delivered' BEGIN SELECT second(); END")
inbox.dispatch_selected(ids, intake, enabled=True)
'''

RECOVER_CHILD = '''
import json, sys
from super_agent.command_delivery import recover_pending
from super_agent.command_inbox import Source
source = Source('tenant', 'app', 'chat', 'actor')
try:
    print(json.dumps(recover_pending(sys.argv[1], sys.argv[2], allowed_sources=[source], enabled=True, command_ids=json.loads(sys.argv[3]),
                                     control_dir=sys.argv[4], run_protocol=True)))
except Exception as error:
    print(json.dumps(type(error).__name__))
'''


class Verifier:
    def verify(self, envelope):
        return envelope


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o700)
        self.inbox_path = self.root / 'inbox.sqlite'
        self.intake_path = self.root / 'planning-intake.sqlite'
        self.source = Source('tenant', 'app', 'chat', 'actor')
        self.ids = [self.receive(str(number)) for number in range(3)]
        # The hand-off and its recovery need a RUN authorization naming the commands (docs/hermes-delivery-hold.md); these tests
        # of the outbox authorize every synthetic command. tests/test_hermes_delivery_hold.py tests the gate itself.
        self.control = self.root / 'control'
        self.control.mkdir(mode=0o700)
        self.authorize(self.ids)

    def authorize(self, ids):
        authorize(self.control, list(ids), [self.source, Source('tenant', 'app', 'chat', 'someone-else')])

    @property
    def gate(self):
        return {'control_dir': self.control, 'run_protocol': True}

    def receive(self, message):
        inbox = CommandInbox(self.inbox_path, verifier=Verifier(), allowed_sources=[self.source])
        try:
            return inbox.receive(VerifiedIntent(self.source, message, 'synthetic request ' + message)).command_id
        finally:
            inbox.close()

    def query(self, path, sql, *arguments):
        with contextlib.closing(sqlite3.connect(path)) as db:
            return db.execute(sql, arguments).fetchall()

    def states(self):
        return dict(self.query(self.inbox_path, 'SELECT command_id,state FROM command_intents'))

    def ledger(self):
        return {row[0]: row[1:] for row in self.query(self.inbox_path, 'SELECT command_id,phase,attempts,last_error FROM delivery_outbox')}

    def intake_ids(self):
        if not self.intake_path.exists():
            return []
        return sorted(row[0] for row in self.query(self.intake_path, 'SELECT command_id FROM planning_intake'))

    def deliver(self, ids, **options):
        return deliver_pending(self.inbox_path, self.intake_path, allowed_sources=[self.source], enabled=True,
                               command_ids=ids, **self.gate, **options)

    def recover(self, ids, **options):
        return recover_pending(self.inbox_path, self.intake_path, allowed_sources=[self.source], enabled=True,
                               command_ids=ids, **self.gate, **options)

    def crash(self, boundary, ids=None):
        done = subprocess.run([sys.executable, '-c', CHILD, str(self.inbox_path), str(self.intake_path), boundary,
                               json.dumps(ids or self.ids)], cwd=ROOT, capture_output=True, text=True,
                              env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}, timeout=60)
        self.assertEqual(done.returncode, 71, done.stderr)

    def assert_complete_and_unduplicated(self):
        """The invariant every recovery must reach: no loss, no duplicate, ledgers agree."""
        self.assertEqual(set(self.states().values()), {'accepted'})
        self.assertEqual(self.intake_ids(), sorted(self.ids))
        self.assertEqual({phase for phase, _, _ in self.ledger().values()}, {'delivered'})
        self.assertEqual(set(self.ledger()), set(self.ids))
        audit = self.query(self.intake_path, 'SELECT task_id,count(*) FROM planning_intake_audit WHERE event=? GROUP BY task_id', 'intent_accepted')
        self.assertEqual(len(audit), 3)
        self.assertEqual({count for _, count in audit}, {1})
        self.assertEqual(self.query(self.intake_path, 'SELECT count(*) FROM planning_intake')[0][0], 3)


class NormalDeliveryTests(Base):
    def test_a_normal_delivery_leaves_every_ledger_complete(self):
        self.assertEqual(self.deliver(self.ids), tuple((command_id, 'accepted') for command_id in self.ids))
        self.assert_complete_and_unduplicated()
        self.assertEqual({attempts for _, attempts, _ in self.ledger().values()}, {1})

    def test_the_single_command_path_also_writes_the_ledger(self):
        inbox = CommandInbox(self.inbox_path, verifier=Verifier(), allowed_sources=[self.source])
        intake = PlanningIntake(self.intake_path, allowed_sources=[self.source])
        self.addCleanup(inbox.close)
        self.addCleanup(intake.close)
        self.assertEqual(inbox.dispatch(self.ids[0], intake, enabled=True), ModuleReceipt(self.ids[0], True))
        self.assertEqual(self.ledger()[self.ids[0]], ('delivered', 1, None))

    def test_delivering_again_is_still_refused_and_changes_nothing(self):
        self.deliver(self.ids)
        before = (self.states(), self.ledger())
        with self.assertRaises(CommandSelectionError):
            self.deliver(self.ids)
        self.assertEqual((self.states(), self.ledger()), before)


class CrashAtEveryWriteBoundaryTests(Base):
    def test_a_death_inside_the_claim_transaction_leaves_nothing_claimed(self):
        self.crash('claim_tx')
        self.assertEqual(set(self.states().values()), {'pending'})
        self.assertEqual(self.ledger(), {})
        self.assertEqual(self.intake_ids(), [])
        self.assertEqual(self.deliver(self.ids), tuple((command_id, 'accepted') for command_id in self.ids))   # plain rerun works
        self.assert_complete_and_unduplicated()

    def finish_by_recovery(self, ids):
        self.assertEqual(self.recover(ids), tuple((command_id, 'accepted') for command_id in ids))
        self.assert_complete_and_unduplicated()
        self.assertEqual({self.ledger()[command_id][1] for command_id in ids}, {2})   # one prepare, one recovery

    def test_a_death_before_the_target_accepts_is_finished_by_recovery(self):
        self.crash('before_accept')
        self.assertEqual([self.states()[c] for c in self.ids], ['accepted', 'claimed', 'claimed'])
        self.assertEqual(self.intake_ids(), [self.ids[0]])
        self.assertEqual([self.ledger()[c][0] for c in self.ids], ['delivered', 'prepared', 'prepared'])
        self.finish_by_recovery(self.ids[1:])

    def test_a_death_inside_the_target_transaction_leaves_no_half_row(self):
        self.crash('target_tx')
        self.assertEqual([self.states()[c] for c in self.ids], ['accepted', 'claimed', 'claimed'])
        self.assertEqual(self.intake_ids(), [self.ids[0]])
        self.assertEqual(self.query(self.intake_path, 'SELECT count(*) FROM planning_intake_audit')[0][0], 1)
        self.finish_by_recovery(self.ids[1:])

    def test_a_death_after_the_target_committed_is_confirmed_not_duplicated(self):
        self.crash('after_accept')
        self.assertEqual([self.states()[c] for c in self.ids], ['accepted', 'claimed', 'claimed'])
        self.assertEqual(self.intake_ids(), sorted(self.ids[:2]))   # the target has the second command already
        self.assertEqual(self.ledger()[self.ids[1]][0], 'prepared')
        self.finish_by_recovery(self.ids[1:])

    def test_a_death_inside_the_finalize_transaction_is_confirmed_not_duplicated(self):
        self.crash('finalize_tx')
        self.assertEqual([self.states()[c] for c in self.ids], ['accepted', 'claimed', 'claimed'])
        self.assertEqual(self.intake_ids(), sorted(self.ids[:2]))
        self.assertEqual(self.ledger()[self.ids[1]][0], 'prepared')
        self.finish_by_recovery(self.ids[1:])

    def test_recovery_can_be_given_commands_one_at_a_time_in_any_order(self):
        self.crash('before_accept')
        self.assertEqual(self.recover([self.ids[2]]), ((self.ids[2], 'accepted'),))
        self.assertEqual(self.intake_ids(), sorted([self.ids[0], self.ids[2]]))   # partial visibility, then the rest
        self.assertEqual(self.recover([self.ids[1]]), ((self.ids[1], 'accepted'),))
        self.assert_complete_and_unduplicated()

    def test_running_recovery_again_is_refused_and_changes_nothing(self):
        self.crash('after_accept')
        self.recover(self.ids[1:])
        before = (self.states(), self.ledger(), self.intake_ids())
        with self.assertRaises(CommandSelectionError):
            self.recover(self.ids[1:])
        self.assertEqual((self.states(), self.ledger(), self.intake_ids()), before)
        with self.assertRaises(CommandSelectionError):
            self.deliver(self.ids[1:])
        self.assertEqual((self.states(), self.ledger(), self.intake_ids()), before)


class RecoverySelectionTests(Base):
    def test_a_bad_selection_changes_nothing(self):
        self.crash('before_accept')
        before = (self.states(), self.ledger(), self.intake_ids())
        for label, selection in (('pending-free but accepted', [self.ids[1], self.ids[0]]),
                                 ('unknown', [self.ids[1], 'missing']),
                                 ('empty', []), ('not a list', 'x'), ('not strings', [1])):
            with self.subTest(label=label), self.assertRaises(CommandError):
                self.recover(selection)
            self.assertEqual((self.states(), self.ledger(), self.intake_ids()), before)

    def test_a_pending_command_cannot_be_recovered(self):
        with self.assertRaises(CommandSelectionError):
            self.recover([self.ids[0]])
        self.assertEqual(set(self.states().values()), {'pending'})

    def test_the_limit_and_the_enable_flag_apply(self):
        self.crash('before_accept')
        with self.assertRaises(CommandError):
            recover_pending(self.inbox_path, self.intake_path, allowed_sources=[self.source], enabled=False, command_ids=self.ids[1:],
                            **self.gate)
        for limit in (0, 101, True):
            with self.subTest(limit=limit), self.assertRaises(CommandError):
                self.recover(self.ids[1:], limit=limit)
        with self.assertRaises(CommandSelectionError):
            self.recover(self.ids[1:], limit=1)
        self.assertEqual(self.states()[self.ids[1]], 'claimed')

    def test_a_source_outside_the_allowlist_cannot_be_recovered(self):
        self.crash('before_accept')
        stranger = Source('tenant', 'app', 'chat', 'someone-else')
        with self.assertRaises(CommandSelectionError):
            recover_pending(self.inbox_path, self.intake_path, allowed_sources=[stranger], enabled=True, command_ids=self.ids[1:],
                            **self.gate)
        self.assertEqual(self.states()[self.ids[1]], 'claimed')


class ConcurrencyTests(Base):
    def test_two_recoveries_at_once_leave_one_row_each(self):
        self.crash('before_accept')
        barrier = threading.Barrier(2)

        def work():
            barrier.wait(10)
            try:
                return self.recover(self.ids[1:])
            except CommandSelectionError:
                return 'refused'   # it validated after the other had already finished: nothing left to recover
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = [future.result(timeout=60) for future in [pool.submit(work), pool.submit(work)]]
        accepted = tuple((command_id, 'accepted') for command_id in self.ids[1:])
        self.assertTrue(all(outcome in (accepted, 'refused') for outcome in outcomes), outcomes)
        self.assertIn(accepted, outcomes)
        self.assert_complete_and_unduplicated()

    def test_recovery_between_a_delivery_and_its_finish_is_harmless(self):
        """Delivery is paused inside the target's accept; recovery completes everything; delivery then finishes."""
        entered, release = threading.Event(), threading.Event()
        real = PlanningIntake.accept_intent
        gate = {'first': True}

        def paused(intake, intent):
            if gate['first'] and intent.command_id == self.ids[0]:
                gate['first'] = False
                entered.set()
                self.assertTrue(release.wait(30))
            return real(intake, intent)
        with patch.object(PlanningIntake, 'accept_intent', paused):
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(self.deliver, self.ids)
                self.assertTrue(entered.wait(30))
                self.assertEqual(self.recover(self.ids), tuple((command_id, 'accepted') for command_id in self.ids))
                release.set()
                result = future.result(timeout=60)
        self.assertEqual(result, tuple((command_id, 'accepted') for command_id in self.ids))
        self.assert_complete_and_unduplicated()

    def test_two_processes_recovering_at_once_agree(self):
        self.crash('before_accept')
        processes = [subprocess.Popen([sys.executable, '-c', RECOVER_CHILD, str(self.inbox_path), str(self.intake_path),
                                       json.dumps(self.ids[1:]), str(self.control)], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      text=True, env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}) for _ in range(3)]
        outputs = [process.communicate(timeout=60) for process in processes]
        self.assertEqual([process.returncode for process in processes], [0, 0, 0], outputs)
        accepted = [[command_id, 'accepted'] for command_id in self.ids[1:]]
        results = [json.loads(out) for out, _ in outputs]
        self.assertTrue(all(result in (accepted, 'CommandSelectionError') for result in results), results)   # late starters find nothing left
        self.assertIn(accepted, results)
        self.assert_complete_and_unduplicated()

    def test_two_deliveries_of_one_selection_still_hand_off_once(self):
        barrier = threading.Barrier(2)

        def work():
            barrier.wait(10)
            try:
                return self.deliver([self.ids[0]])
            except CommandSelectionError:
                return 'rejected'
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [future.result(timeout=60) for future in [pool.submit(work), pool.submit(work)]]
        self.assertEqual(results.count('rejected'), 1)
        self.assertEqual(self.intake_ids(), [self.ids[0]])
        self.assertEqual(self.ledger()[self.ids[0]], ('delivered', 1, None))


class PartialVisibilityTests(Base):
    def test_a_batch_is_claimed_whole_but_becomes_visible_command_by_command(self):
        real = PlanningIntake.accept_intent
        seen_by_the_second = []

        def spy(intake, intent):
            if intent.command_id == self.ids[1]:
                seen_by_the_second.append(self.intake_ids())   # what a reader of the intake sees mid-batch
            return real(intake, intent)
        with patch.object(PlanningIntake, 'accept_intent', spy):
            self.deliver(self.ids)
        self.assertEqual(seen_by_the_second, [[self.ids[0]]])
        self.assert_complete_and_unduplicated()

    def test_a_failing_member_does_not_lose_the_others_and_is_recoverable(self):
        real = PlanningIntake.accept_intent

        def flaky(intake, intent):
            if intent.command_id == self.ids[1]:
                raise sqlite3.OperationalError('secret path /srv/private/db and token ghp_SECRET')
            return real(intake, intent)
        with patch.object(PlanningIntake, 'accept_intent', flaky):
            result = self.deliver(self.ids)
        self.assertEqual(result, ((self.ids[0], 'accepted'), (self.ids[1], 'not_retried'), (self.ids[2], 'accepted')))
        self.assertEqual(self.intake_ids(), sorted([self.ids[0], self.ids[2]]))
        self.assertEqual(self.states()[self.ids[1]], 'uncertain')
        self.assertEqual(self.ledger()[self.ids[1]], ('prepared', 1, 'module_error'))
        self.assertEqual(self.recover([self.ids[1]]), ((self.ids[1], 'accepted'),))
        self.assert_complete_and_unduplicated()


class FailureCodeAndConflictTests(Base):
    def test_only_fixed_codes_are_stored_never_the_error_text(self):
        secret = 'ghp_SECRETTOKEN /srv/private/db.sqlite'

        def broken(intake, intent):
            raise sqlite3.OperationalError(secret)
        with patch.object(PlanningIntake, 'accept_intent', broken):
            self.deliver(self.ids)
            self.assertEqual(self.recover(self.ids), tuple((command_id, 'retry_later') for command_id in self.ids))
        dump = json.dumps(self.query(self.inbox_path, 'SELECT * FROM delivery_outbox'))
        self.assertNotIn('ghp_', dump)
        self.assertNotIn('/srv/private', dump)
        self.assertEqual({row[2] for row in self.ledger().values()}, {'module_error'})
        self.assertEqual({attempts for _, attempts, _ in self.ledger().values()}, {2})
        self.assertEqual(set(self.states().values()), {'uncertain'})
        self.assertEqual(self.recover(self.ids), tuple((command_id, 'accepted') for command_id in self.ids))   # later, with the target healthy
        self.assert_complete_and_unduplicated()

    def test_a_conflicting_row_in_the_target_is_never_overwritten_and_needs_a_person(self):
        self.crash('before_accept')
        intake = PlanningIntake(self.intake_path, allowed_sources=[self.source])
        self.addCleanup(intake.close)
        intake.accept_intent(Intent(self.ids[1], self.source, 'message-other', 'a different text under the same command id'))
        before = self.query(self.intake_path, 'SELECT * FROM planning_intake ORDER BY command_id')
        self.assertEqual(self.recover([self.ids[1]]), ((self.ids[1], 'conflict'),))
        self.assertEqual(self.query(self.intake_path, 'SELECT * FROM planning_intake ORDER BY command_id'), before)
        self.assertEqual(self.ledger()[self.ids[1]][0], 'conflict')
        self.assertEqual(self.ledger()[self.ids[1]][2], 'module_rejected')
        self.assertEqual(self.states()[self.ids[1]], 'uncertain')
        with self.assertRaises(CommandSelectionError) as caught:
            self.recover([self.ids[1]])
        self.assertIn('needs a person', str(caught.exception))
        self.assertEqual(self.recover([self.ids[2]]), ((self.ids[2], 'accepted'),))   # the others are not held back

    def test_an_invalid_receipt_is_a_conflict_not_a_success(self):
        self.crash('before_accept')
        with patch.object(PlanningIntake, 'accept_intent', lambda intake, intent: ModuleReceipt(intent.command_id, False)):
            self.assertEqual(self.recover([self.ids[1]]), ((self.ids[1], 'conflict'),))
        self.assertEqual(self.ledger()[self.ids[1]][2], 'invalid_receipt')
        self.assertEqual(self.states()[self.ids[1]], 'uncertain')

    def test_every_stored_code_is_from_the_fixed_set(self):
        real = PlanningIntake.accept_intent
        outcomes = iter([ValueError('x'), sqlite3.OperationalError('y'), 'bad', None])

        def mixed(intake, intent):
            outcome = next(outcomes)
            if isinstance(outcome, Exception):
                raise outcome
            if outcome == 'bad':
                return object()
            return real(intake, intent)
        with patch.object(PlanningIntake, 'accept_intent', mixed):
            self.deliver(self.ids)
        self.assertTrue({row[2] for row in self.ledger().values()} <= CODES)


class MigrationTests(Base):
    def test_an_inbox_created_before_the_ledger_gets_it_and_keeps_its_rows(self):
        old = self.root / 'old-inbox.sqlite'
        with contextlib.closing(sqlite3.connect(old)) as db, db:
            db.execute("""CREATE TABLE command_intents (command_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, app_id TEXT NOT NULL,
              conversation_id TEXT NOT NULL, actor_id TEXT NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL,
              state TEXT NOT NULL CHECK(state IN ('pending','claimed','accepted','uncertain')),
              UNIQUE(tenant_id, app_id, message_id))""")
            db.execute("INSERT INTO command_intents VALUES ('legacy-pending','tenant','app','chat','actor','m1','text one','pending')")
            db.execute("INSERT INTO command_intents VALUES ('legacy-claimed','tenant','app','chat','actor','m2','text two','claimed')")
        inbox = CommandInbox(old, verifier=Verifier(), allowed_sources=[self.source])
        self.addCleanup(inbox.close)
        self.assertEqual(inbox.state('legacy-pending'), 'pending')
        self.assertEqual(inbox.state('legacy-claimed'), 'claimed')
        self.assertEqual(inbox.db.execute('SELECT count(*) FROM delivery_outbox').fetchone()[0], 0)
        CommandInbox(old, verifier=Verifier(), allowed_sources=[self.source]).close()   # idempotent

    def test_a_command_claimed_before_the_ledger_existed_can_be_recovered_when_named(self):
        old = self.root / 'old-inbox.sqlite'
        inbox = CommandInbox(old, verifier=Verifier(), allowed_sources=[self.source])
        command_id = inbox.receive(VerifiedIntent(self.source, 'legacy', 'legacy request')).command_id
        inbox.db.execute("UPDATE command_intents SET state='claimed' WHERE command_id=?", (command_id,))
        inbox.db.commit()
        self.assertEqual(inbox.db.execute('SELECT count(*) FROM delivery_outbox').fetchone()[0], 0)
        inbox.close()
        self.authorize([command_id])
        self.assertEqual(recover_pending(old, self.intake_path, allowed_sources=[self.source], enabled=True,
                                         command_ids=[command_id], **self.gate), ((command_id, 'accepted'),))
        with contextlib.closing(sqlite3.connect(old)) as db:
            self.assertEqual(db.execute('SELECT phase,attempts FROM delivery_outbox').fetchall(), [('delivered', 1)])
            self.assertEqual(db.execute('SELECT state FROM command_intents').fetchall(), [('accepted',)])

    def test_the_old_table_shape_is_unchanged(self):
        columns = [row[1] for row in self.query(self.inbox_path, 'PRAGMA table_info(command_intents)')]
        self.assertEqual(columns, ['command_id', 'tenant_id', 'app_id', 'conversation_id', 'actor_id', 'message_id', 'text', 'state'])


class CommandLineTests(Base):
    def cli(self, arguments):
        config = SimpleNamespace(inbox_path=self.inbox_path, allowed_sources=[self.source])
        output, error = io.StringIO(), io.StringIO()
        with patch.object(hermes_service, 'load_config', return_value={}), \
                patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', True), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(error):
            try:
                code = hermes_service.main(['recover-delivery', '--runtime-dir', str(self.root), '--enable-listener',
                                            '--control-dir', str(self.control), *arguments])
            except SystemExit as exit_request:
                code = exit_request.code
        return code, output.getvalue(), error.getvalue()

    def options(self, ids):
        return ['--enable-delivery'] + [part for command_id in ids for part in ('--command-id', command_id)]

    def test_recover_delivery_finishes_named_commands_and_reports_counts(self):
        self.crash('before_accept')
        code, out, _ = self.cli(self.options(self.ids[1:]))
        self.assertEqual((code, out.strip()), (0, 'recovery_accepted=2 recovery_conflict=0 recovery_retry_later=0'))
        self.assert_complete_and_unduplicated()

    def test_it_needs_explicit_ids_and_the_enable_flag(self):
        self.crash('before_accept')
        before = (self.states(), self.ledger(), self.intake_ids())
        self.assertEqual(self.cli(['--enable-delivery'])[0], 2)    # argparse error: no --command-id
        self.assertEqual(self.cli(['--command-id', self.ids[1]])[0], 1)   # not enabled
        self.assertEqual((self.states(), self.ledger(), self.intake_ids()), before)

    def test_a_conflict_exits_nonzero(self):
        self.crash('before_accept')
        intake = PlanningIntake(self.intake_path, allowed_sources=[self.source])
        self.addCleanup(intake.close)
        intake.accept_intent(Intent(self.ids[1], self.source, 'message-other', 'different'))
        code, out, _ = self.cli(self.options(self.ids[1:2]))
        self.assertEqual((code, out.strip()), (1, 'recovery_accepted=0 recovery_conflict=1 recovery_retry_later=0'))


if __name__ == '__main__':
    unittest.main()
