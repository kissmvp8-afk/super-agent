import contextlib
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from super_agent import hermes_service
from super_agent.command_delivery import DeliveryHeld, deliver_pending
from super_agent.command_inbox import (
    CommandError, CommandInbox, CommandSelectionError, Source, VerifiedIntent)
from super_agent.first_module import PlanningClaimPaused, PlanningIntake
from tests.run_control import HOLD, authorize, write_control


class SyntheticVerifier:
    def verify(self, envelope):
        return envelope


class DeliverOnceCommandIdTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(os.umask, os.umask(0o077))
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o700)
        self.inbox_path = self.root / 'inbox.sqlite'
        self.intake_path = self.root / 'planning-intake.sqlite'
        self.source = Source('tenant', 'app', 'chat', 'actor')
        self.other = Source('tenant', 'app', 'other-chat', 'actor')
        self.ids = [self.receive(str(i)) for i in range(3)]
        # The hand-off needs a RUN authorization naming the commands (docs/hermes-delivery-hold.md); these tests of the hand-off
        # mechanics authorize exactly what each call names. tests/test_hermes_delivery_hold.py tests the gate itself.
        self.control = self.root / 'control'
        self.control.mkdir(mode=0o700)

    def authorize(self, ids):
        names = []
        for command_id in ids or ():
            if type(command_id) is str and 1 <= len(command_id) <= 256 and command_id.isprintable() \
                    and command_id not in names:
                names.append(command_id)
        authorize(self.control, names[:20] or ['none-selected'], [self.source, self.other])

    def receive(self, message, source=None):
        inbox = CommandInbox(self.inbox_path, verifier=SyntheticVerifier(),
                             allowed_sources=[self.source, self.other])
        try:
            return inbox.receive(VerifiedIntent(source or self.source, message,
                                                'synthetic ' + message)).command_id
        finally:
            inbox.close()

    def states(self):
        with contextlib.closing(sqlite3.connect(self.inbox_path)) as db:
            return dict(db.execute('SELECT command_id,state FROM command_intents'))

    def intake_rows(self):
        with contextlib.closing(sqlite3.connect(self.intake_path)) as db:
            return db.execute('SELECT command_id,state,claim_id FROM planning_intake').fetchall()

    def deliver(self, ids=None, *, authorize=True, **kwargs):
        if authorize:
            self.authorize(ids)
        return deliver_pending(self.inbox_path, self.intake_path,
                               allowed_sources=[self.source], enabled=True,
                               command_ids=ids, control_dir=self.control, run_protocol=True, **kwargs)

    def cli(self, ids, *, enabled=True):
        config = SimpleNamespace(inbox_path=self.inbox_path, allowed_sources=[self.source])
        self.authorize(ids)
        args = ['deliver-once', '--runtime-dir', str(self.root), '--enable-listener', '--control-dir', str(self.control)]
        if enabled:
            args.append('--enable-delivery')
        for command_id in ids:
            args.extend(['--command-id', command_id])
        err = io.StringIO()
        with patch.object(hermes_service, 'load_config', return_value={}), \
                patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', True), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            result = hermes_service.main(args)
        return result, err.getvalue()

    def test_single_multiple_and_duplicates(self):
        result = self.deliver([self.ids[1], self.ids[1]])
        self.assertEqual(result, ((self.ids[1], 'accepted'),))
        self.assertEqual(self.states()[self.ids[0]], 'pending')
        self.assertEqual(self.states()[self.ids[2]], 'pending')
        self.assertEqual(self.deliver([self.ids[2], self.ids[0]]),
                         ((self.ids[2], 'accepted'), (self.ids[0], 'accepted')))
        self.assertEqual(len(self.intake_rows()), 3)

    def test_invalid_selection_is_atomic_and_cli_nonzero(self):
        outsider = self.receive('outsider', self.other)
        with contextlib.closing(sqlite3.connect(self.inbox_path)) as db, db:
            db.execute("UPDATE command_intents SET state='claimed' WHERE command_id=?", (self.ids[2],))
        for invalid, reason in [('missing', 'unknown command'), (outsider, 'not authorized'),
                                (self.ids[2], 'not pending')]:
            with self.subTest(invalid=invalid):
                before = self.states()
                code, error = self.cli([self.ids[0], invalid])
                self.assertEqual(code, 1)
                self.assertIn(invalid, error)
                self.assertIn(reason, error)
                self.assertEqual(self.states(), before)
                self.assertEqual(self.intake_rows(), [])

    def test_cli_repeated_option_and_enablement(self):
        before = self.states()
        code, _ = self.cli([self.ids[0]], enabled=False)
        self.assertEqual(code, 1)
        self.assertEqual(self.states(), before)
        code, _ = self.cli([self.ids[0], self.ids[0], self.ids[1]])
        self.assertEqual(code, 0)
        self.assertEqual(len(self.intake_rows()), 2)
        self.authorize([self.ids[2]])
        with contextlib.redirect_stderr(io.StringIO()), patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', True):
            self.assertEqual(hermes_service.main([   # without --enable-listener: the configuration is refused
                'deliver-once', '--runtime-dir', str(self.root), '--control-dir', str(self.control),
                '--enable-delivery', '--command-id', self.ids[2]]), 1)
        self.assertEqual(self.states()[self.ids[2]], 'pending')

    def test_limit_after_dedup_and_no_fallback(self):
        self.ids.extend(self.receive('extra-' + str(i)) for i in range(17))
        before = self.states()
        with self.assertRaises(CommandSelectionError):   # 20 authorized, but the call's limit is 19
            self.deliver(self.ids, limit=19)
        self.assertEqual(self.states(), before)
        self.ids.append(self.receive('extra-17'))
        with self.assertRaises(DeliveryHeld):   # 21 commands: more than any authorization can name
            self.deliver(self.ids)
        self.assertEqual(self.states(), before | {self.ids[-1]: 'pending'})
        with self.assertRaises(DeliveryHeld):
            self.deliver([])
        self.assertEqual(self.states(), before | {self.ids[-1]: 'pending'})
        self.assertEqual(self.deliver([self.ids[0]] * 21), ((self.ids[0], 'accepted'),))
        for limit in (0, -1, True, 101):
            with self.subTest(limit=limit), self.assertRaises(CommandError):
                self.deliver([self.ids[1]], limit=limit)

    def test_a_scan_without_named_commands_is_refused_even_under_run(self):
        self.receive('outsider', self.other)
        self.authorize(self.ids)
        before = self.states()
        with self.assertRaises(DeliveryHeld) as refused:
            self.deliver(authorize=False)
        self.assertEqual(refused.exception.reason, 'explicit_selection_required')
        self.assertEqual(self.states(), before)
        self.assertFalse(self.intake_path.exists())

    def test_unrelated_concurrent_insert_does_not_expand_batch(self):
        accept = PlanningIntake.accept_intent
        inserted = []

        def insert_then_accept(intake, intent):
            with ThreadPoolExecutor(max_workers=1) as pool:
                inserted.append(pool.submit(self.receive, 'concurrent').result(timeout=10))
            return accept(intake, intent)

        with patch.object(PlanningIntake, 'accept_intent', insert_then_accept):
            self.assertEqual(self.deliver([self.ids[0]]), ((self.ids[0], 'accepted'),))
        self.assertEqual(self.states()[inserted[0]], 'pending')
        self.assertEqual(len(self.intake_rows()), 1)

    def test_competing_workers_cannot_double_handoff(self):
        barrier = threading.Barrier(2)
        self.authorize([self.ids[0]])

        def worker():
            barrier.wait(timeout=10)
            try:
                return self.deliver([self.ids[0]], authorize=False)
            except CommandSelectionError:
                return 'rejected'

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(worker) for _ in range(2)]
            results = [f.result(timeout=20) for f in futures]
        self.assertEqual(results.count('rejected'), 1)
        self.assertIn(((self.ids[0], 'accepted'),), results)
        self.assertEqual(len(self.intake_rows()), 1)

    def test_uncertain_is_not_reset_or_resent(self):
        accept = PlanningIntake.accept_intent
        calls = []

        def lose_receipt(intake, intent):
            calls.append(intent.command_id)
            receipt = accept(intake, intent)
            if intent.command_id == self.ids[0]:
                raise TimeoutError('synthetic receipt loss')
            return receipt

        with patch.object(PlanningIntake, 'accept_intent', lose_receipt):
            self.assertEqual(self.deliver(self.ids[:2]),
                             ((self.ids[0], 'not_retried'), (self.ids[1], 'accepted')))
            with self.assertRaises(CommandSelectionError):
                self.deliver([self.ids[0]])
        self.assertEqual(calls, self.ids[:2])
        self.assertEqual(self.states()[self.ids[0]], 'uncertain')
        self.assertEqual(len(self.intake_rows()), 2)
        self.assertEqual(self.receive('0'), self.ids[0])

    def test_hold_refuses_the_handoff_and_the_claim(self):
        # Until round 4 a HOLD let the hand-off through and stopped only the planning claim; now it stops the hand-off itself.
        write_control(self.control, HOLD)
        before = self.states()
        with self.assertRaises(DeliveryHeld) as refused:
            self.deliver([self.ids[0]], authorize=False)
        self.assertEqual(refused.exception.reason, 'hold')
        self.assertEqual(self.states(), before)
        self.assertFalse(self.intake_path.exists())
        self.deliver([self.ids[0]])   # under RUN the hand-off happens, and it still never claims planning
        self.assertEqual(self.intake_rows(), [(self.ids[0], 'awaiting_planning', None)])
        write_control(self.control, HOLD)
        intake = PlanningIntake(self.intake_path, allowed_sources=[self.source], control_dir=self.control)
        self.addCleanup(intake.close)
        with self.assertRaises(PlanningClaimPaused):
            intake.claim_for_planning(self.ids[0], claim_id='worker')
        self.assertEqual(self.intake_rows(), [(self.ids[0], 'awaiting_planning', None)])

    def test_all_nonpending_states_and_invalid_ids_roll_back(self):
        for state in ('claimed', 'accepted', 'uncertain'):
            with contextlib.closing(sqlite3.connect(self.inbox_path)) as db, db:
                db.execute('UPDATE command_intents SET state=? WHERE command_id=?',(state,self.ids[2]))
            before=self.states()
            with self.assertRaises(CommandSelectionError):self.deliver([self.ids[0],self.ids[2]])
            self.assertEqual(self.states(),before)
        for invalid in ('', ' ', 'x'*257, '\ud800', 1, None):
            before=self.states()
            # A name no authorization can contain is refused by the gate; one it can is refused by the inbox. Either way: nothing.
            with self.assertRaises(CommandError):self.deliver([self.ids[0],invalid])
            self.assertEqual(self.states(),before)

    def test_command_id_is_not_a_listener_or_check_option(self):
        for mode in ('check','listen'):
            with patch.object(hermes_service,'load_config') as load, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as error:
                    hermes_service.main([mode,'--runtime-dir',str(self.root),'--command-id',self.ids[0]])
                self.assertEqual(error.exception.code,2)
                load.assert_not_called()

    def test_crash_after_batch_claim_does_not_reset_remaining(self):
        with patch.object(PlanningIntake,'accept_intent',side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):self.deliver(self.ids[:2])
        self.assertEqual([self.states()[cid] for cid in self.ids[:2]],['claimed','claimed'])
        with self.assertRaises(CommandSelectionError):self.deliver(self.ids[:2])


if __name__ == '__main__':
    unittest.main()
