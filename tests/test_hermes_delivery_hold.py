"""HOLD stops the Hermes hand-off at every entry (docs/hermes-delivery-hold.md). Synthetic data only; nothing leaves the process.

Group "HOLD / entries". Each case builds a synthetic inbox with three pending commands (and, for recovery, two claimed ones whose
hand-off never finished), then runs deliver-once / recover-delivery through the command line (with --enable-listener and
--enable-delivery) and deliver_pending / recover_pending directly, under every control state that must refuse. Spies count every
claim, hand-off and outbound connection; the inbox must be byte-for-byte unchanged and the intake must not exist.
"""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import socket
import sqlite3
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock

from super_agent import command_delivery, control_lock, hermes_service
from super_agent.command_delivery import DeliveryHeld, deliver_pending, recover_pending
from super_agent.command_inbox import CommandInbox, Source, VerifiedIntent
from super_agent.first_module import PlanningIntake
from tests import lock_probe
from tests.run_control import HOLD, run_document, run_v2_document, send_grant, write_control

OWNER = Source('synthetic-tenant', 'synthetic-app', 'synthetic-chat', 'synthetic-owner')
STRANGER = Source('synthetic-tenant', 'synthetic-app', 'synthetic-chat', 'someone-else')


class Pass:
    def verify(self, envelope):
        return envelope


class Spies:
    """Counts of everything that would claim, hand off or reach the network. Every spy passes through to the real code."""

    def __init__(self, test):
        self.calls = {name: 0 for name in ('inbox_open', 'dispatch', 'dispatch_selected', 'recover_selected', 'intake_open',
                                           'accept_intent', 'connect', 'listener', 'load_config')}
        stack = contextlib.ExitStack()
        test.addCleanup(stack.close)
        for owner, name, key in ((CommandInbox, '__init__', 'inbox_open'), (CommandInbox, 'dispatch', 'dispatch'),
                                 (CommandInbox, 'dispatch_selected', 'dispatch_selected'),
                                 (CommandInbox, 'recover_selected', 'recover_selected'),
                                 (PlanningIntake, '__init__', 'intake_open'), (PlanningIntake, 'accept_intent', 'accept_intent')):
            stack.enter_context(mock.patch.object(owner, name, self.counting(key, getattr(owner, name))))

        def refuse_connect(sock, address):   # the fake sender: any outbound connection is counted and refused
            self.calls['connect'] += 1
            raise OSError('synthetic test: no network')
        stack.enter_context(mock.patch.object(socket.socket, 'connect', refuse_connect))

        def listener(*args, **kwargs):
            self.calls['listener'] += 1
        stack.enter_context(mock.patch.object(hermes_service, 'run_from_environment', listener))
        real_load = hermes_service.load_config

        def load_config(*args, **kwargs):
            self.calls['load_config'] += 1
            return {}
        self.real_load = real_load
        stack.enter_context(mock.patch.object(hermes_service, 'load_config', load_config))

    def counting(self, key, real):
        def wrapper(*args, **kwargs):
            self.calls[key] += 1
            return real(*args, **kwargs)
        return wrapper

    def touched(self):
        return {name: count for name, count in self.calls.items() if count}


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.root.chmod(0o700)
        self.inbox_path = self.root / 'command-inbox.sqlite'
        self.intake_path = self.root / 'planning-intake.sqlite'
        self.control = self.root / 'control'
        self.control.mkdir(mode=0o700)
        inbox = CommandInbox(self.inbox_path, verifier=Pass(), allowed_sources=[OWNER])
        try:
            # Three synthetic pending commands (standing in for the three real pending IDs, which these tests never read).
            self.pending = [inbox.receive(VerifiedIntent(OWNER, 'synthetic-m%d' % n, 'synthetic request %d' % n)).command_id
                            for n in range(3)]
            self.claimed = [inbox.receive(VerifiedIntent(OWNER, 'synthetic-c%d' % n, 'synthetic claimed %d' % n)).command_id
                            for n in range(2)]
        finally:
            inbox.close()
        # Two commands whose hand-off was claimed but never finished (a crash after the claim): recovery would finish them.
        write_control(self.control, run_document(self.claimed, [OWNER], granted_at=time.time() - 60))
        with mock.patch.object(PlanningIntake, 'accept_intent', side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                deliver_pending(self.inbox_path, self.intake_path, allowed_sources=[OWNER], enabled=True,
                                command_ids=self.claimed, control_dir=self.control, run_protocol=True)
        self.intake_path.unlink()   # the interrupted hand-off created an empty intake; the cases start without one
        write_control(self.control, HOLD)
        self.assertEqual(self.states(), {**{c: 'pending' for c in self.pending}, **{c: 'claimed' for c in self.claimed}})

    def states(self):
        with contextlib.closing(sqlite3.connect('file:%s?mode=ro' % self.inbox_path, uri=True)) as db:
            return dict(db.execute('SELECT command_id,state FROM command_intents'))

    def fingerprint(self):
        names = sorted(name for name in os.listdir(self.root) if name.startswith('command-inbox'))
        return names, hashlib.sha256(self.inbox_path.read_bytes()).hexdigest(), self.intake_path.exists()

    def cli(self, mode, ids, *, control_dir='default', gate=True):
        config = SimpleNamespace(inbox_path=self.inbox_path, allowed_sources=[OWNER])
        arguments = [mode, '--runtime-dir', str(self.root), '--enable-listener', '--enable-delivery']
        if control_dir is not None:
            arguments += ['--control-dir', str(self.control if control_dir == 'default' else control_dir)]
        for command_id in ids:
            arguments += ['--command-id', command_id]
        error = io.StringIO()
        with mock.patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                mock.patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', gate), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(error):
            code = hermes_service.main(arguments)
        return code, error.getvalue()

    def direct(self, mode, ids, *, control_dir='default', gate=True, sources=(OWNER,)):
        function = deliver_pending if mode == 'deliver-once' else recover_pending
        return function(self.inbox_path, self.intake_path, allowed_sources=list(sources), enabled=True, command_ids=ids,
                        control_dir=self.control if control_dir == 'default' else control_dir, run_protocol=gate)

    def ids_for(self, mode):
        return self.pending if mode == 'deliver-once' else self.claimed

    def assert_refused_everywhere(self, reason, *, control_dir='default', gate=True, sources=(OWNER,)):
        """Every entry refuses with `reason`; nothing is claimed, handed off, recovered, sent or even opened."""
        before = (self.fingerprint(), self.states())
        for mode in ('deliver-once', 'recover-delivery'):
            with self.subTest(mode=mode, entry='command line'):
                spies = Spies(self)
                if sources == (OWNER,):
                    code, error = self.cli(mode, self.ids_for(mode), control_dir=control_dir, gate=gate)
                    self.assertEqual(code, 1)
                    self.assertIn('Hand-off held (%s); nothing was claimed or delivered.' % reason, error)
                    self.assertEqual(spies.touched(), {})   # not even the configuration is read
                self.assertEqual((self.fingerprint(), self.states()), before)
            with self.subTest(mode=mode, entry='direct call'):
                spies = Spies(self)
                with self.assertRaises(DeliveryHeld) as refused:
                    self.direct(mode, self.ids_for(mode), control_dir=control_dir, gate=gate, sources=sources)
                self.assertEqual(refused.exception.reason, reason)
                self.assertEqual(spies.touched(), {})
                self.assertEqual((self.fingerprint(), self.states()), before)


def raw_control(directory, data, *, mode=0o600):
    """Put arbitrary bytes in place of the control document, under the exclusive lock (so the lock file exists)."""
    with control_lock.exclusive(directory) as fd:
        handle = os.open('control.json.new', os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        try:
            os.write(handle, data)
        finally:
            os.close(handle)
        os.chmod('control.json.new', mode, dir_fd=fd, follow_symlinks=False)
        os.replace('control.json.new', 'control.json', src_dir_fd=fd, dst_dir_fd=fd)


class HoldAndAnomalyTests(Base):
    def test_hold_refuses_every_entry_with_the_gate_on_or_off(self):
        self.assert_refused_everywhere('hold')
        self.assert_refused_everywhere('hold', gate=False)

    def test_enable_delivery_never_overrides_hold(self):
        # The command line cases all pass --enable-delivery (and --enable-listener); the direct calls pass enabled=True.
        self.assert_refused_everywhere('hold')

    def test_no_control_directory(self):
        self.assert_refused_everywhere('control_unavailable', control_dir=None)

    def test_a_missing_or_replaced_control_directory(self):
        self.assert_refused_everywhere('control_unavailable', control_dir=self.root / 'absent')
        other = self.root / 'elsewhere'
        other.mkdir(mode=0o700)
        write_control(other, run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60))
        link = self.root / 'linked'
        link.symlink_to(other)
        self.assert_refused_everywhere('control_unavailable', control_dir=link)   # a symlinked directory is never followed
        relative = os.path.relpath(self.control)
        self.assert_refused_everywhere('hold', control_dir=relative)   # any spelling of the directory finds the same HOLD

    def test_a_directory_without_the_document_or_without_the_lock(self):
        (self.control / 'control.json').unlink()
        self.assert_refused_everywhere('control_unavailable')
        bare = self.root / 'bare'
        bare.mkdir(mode=0o700)
        document = json.dumps(run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60)).encode()
        (bare / 'control.json').write_bytes(document)   # a valid RUN written outside the protocol: no lock file exists
        (bare / 'control.json').chmod(0o600)
        self.assertFalse(os.path.exists(control_lock.lock_path(bare)))
        self.assert_refused_everywhere('control_unavailable', control_dir=bare)

    def test_every_malformed_or_unknown_document(self):
        valid = run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60)
        cases = {
            'empty': b'',
            'not json': b'{"mode": "run"',
            'duplicate key': b'{"mode": "hold", "mode": "run"}',
            'unknown mode': json.dumps(dict(HOLD, mode='pause')).encode(),
            'extra key': json.dumps(dict(HOLD, note='x')).encode(),
            'NaN': json.dumps(dict(valid, hub_url=float('nan'))).encode(),
            'a list': b'[]',
            'oversized': json.dumps(dict(HOLD, padding='x' * 5000)).encode(),
            'invalid utf-8': b'{"mode": "\xff"}',
            'run with an extra key': json.dumps(dict(valid, extra=True)).encode(),
        }
        for name, data in cases.items():
            with self.subTest(document=name):
                raw_control(self.control, data)
                self.assert_refused_everywhere('control_unavailable')
        with self.subTest(document='not owner-only'):
            raw_control(self.control, json.dumps(valid).encode(), mode=0o644)
            self.assert_refused_everywhere('control_unavailable')
        with self.subTest(document='a symlink to a valid RUN'):
            target = self.root / 'valid.json'
            target.write_bytes(json.dumps(valid).encode())
            target.chmod(0o600)
            (self.control / 'control.json').unlink()
            (self.control / 'control.json').symlink_to(target)
            self.assert_refused_everywhere('control_unavailable')
        with self.subTest(document='a directory'):
            (self.control / 'control.json').unlink()
            (self.control / 'control.json').mkdir()
            self.assert_refused_everywhere('control_unavailable')

    def test_a_fifo_in_place_of_the_document_does_not_hang(self):
        (self.control / 'control.json').unlink()
        os.mkfifo(self.control / 'control.json', 0o600)
        self.assert_refused_everywhere('control_unavailable')

    def test_a_run_outside_its_window_or_of_an_unknown_protocol(self):
        everything = self.pending + self.claimed
        write_control(self.control, run_document(everything, [OWNER], granted_at=time.time() - 7200, ttl=3600))
        self.assert_refused_everywhere('authorization_expired')
        write_control(self.control, run_document(everything, [OWNER], granted_at=time.time() + 600))
        self.assert_refused_everywhere('authorization_expired')
        grant = send_grant(everything[0], 'k', '0' * 64, ('t', 'c', 'a'))
        write_control(self.control, run_v2_document(everything, [OWNER], [grant], granted_at=time.time() - 60))
        self.assert_refused_everywhere('control_unavailable')   # v2 is not read by the hand-off: invalid, like anything unknown

    def test_a_valid_run_with_the_code_gate_off_refuses(self):
        write_control(self.control, run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60))
        self.assert_refused_everywhere('control_unavailable', gate=False)

    def test_a_run_that_does_not_name_the_command_or_the_source(self):
        write_control(self.control, run_document(['synthetic-other-command'], [OWNER], granted_at=time.time() - 60))
        self.assert_refused_everywhere('not_authorized')
        # Names some of them only: the whole call is refused, the named ones included.
        write_control(self.control, run_document(self.pending[:1] + self.claimed[:1], [OWNER], granted_at=time.time() - 60))
        self.assert_refused_everywhere('not_authorized')
        write_control(self.control, run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60))
        self.assert_refused_everywhere('not_authorized', sources=(OWNER, STRANGER))

    def test_a_scan_without_named_commands_is_refused_under_hold_and_under_run(self):
        before = (self.fingerprint(), self.states())
        for document, reason in ((HOLD, 'hold'),
                                 (run_document(self.pending, [OWNER], granted_at=time.time() - 60), 'explicit_selection_required')):
            write_control(self.control, document)
            spies = Spies(self)
            with self.assertRaises(DeliveryHeld) as refused:
                self.direct('deliver-once', None)
            self.assertEqual(refused.exception.reason, reason)
            self.assertEqual(spies.touched(), {})
            self.assertEqual((self.fingerprint(), self.states()), before)

    def test_listen_and_check_never_hand_off(self):
        spies = Spies(self)
        config = SimpleNamespace(inbox_path=self.inbox_path, allowed_sources=[OWNER])
        for mode in ('check', 'listen'):
            with mock.patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(hermes_service.main([mode, '--runtime-dir', str(self.root), '--enable-listener']), 0)
        self.assertEqual({k: v for k, v in spies.touched().items() if k not in ('load_config', 'listener')}, {})
        self.assertEqual(self.states()[self.pending[0]], 'pending')


class ConcurrencyTests(Base):
    """The check and the hand-off form one critical section against an operator's control write (separate processes)."""

    def setUp(self):
        super().setUp()
        write_control(self.control, run_document(self.pending, [OWNER], granted_at=time.time() - 60))

    def test_a_writer_holding_the_lock_makes_the_hand_off_refuse_within_the_timeout(self):
        holder = lock_probe.Holder(self, self.control)
        holder.expect('held')
        before = (self.fingerprint(), self.states())
        spies = Spies(self)
        started = time.monotonic()
        with mock.patch.object(command_delivery, 'LOCK_TIMEOUT', 0.5), self.assertRaises(DeliveryHeld) as refused:
            self.direct('deliver-once', self.pending)
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(refused.exception.reason, 'control_unavailable')
        self.assertEqual(spies.touched(), {})
        self.assertEqual((self.fingerprint(), self.states()), before)
        holder.release()
        holder.expect('released')

    def test_a_hold_written_during_a_hand_off_waits_for_it_and_then_stops_the_next(self):
        entered, release = threading.Event(), threading.Event()
        real = PlanningIntake.accept_intent
        results = {}

        def paused(intake, intent):
            entered.set()
            self.assertTrue(release.wait(30))
            return real(intake, intent)

        def run():
            results['first'] = self.direct('deliver-once', self.pending[:1])
        with mock.patch.object(PlanningIntake, 'accept_intent', paused):
            worker = threading.Thread(target=run)
            worker.start()
            self.addCleanup(worker.join, 30)
            self.assertTrue(entered.wait(30))   # the hand-off holds the shared lock and is inside the intake
            writer = lock_probe.Writer(self, self.control, HOLD)
            writer.expect('started')
            writer.expect('blocked')            # a fact: the exclusive lock is held, not a timing guess
            writer.expect('waiting')
            self.assertTrue(writer.silent_for(1.0))   # still blocked while the hand-off runs
            release.set()
            worker.join(30)
            self.assertFalse(worker.is_alive())
        writer.expect('written')
        self.assertEqual(writer.finish(), 0)
        self.assertEqual(results['first'], ((self.pending[0], 'accepted'),))
        before = (self.fingerprint(), self.states())
        with self.assertRaises(DeliveryHeld) as refused:
            self.direct('deliver-once', self.pending[1:])
        self.assertEqual(refused.exception.reason, 'hold')
        self.assertEqual((self.fingerprint(), self.states()), before)
        self.assertEqual([self.states()[c] for c in self.pending], ['accepted', 'pending', 'pending'])


class LegitimatePathTests(Base):
    def test_run_and_the_code_gate_hand_off_once_and_never_claim_or_send(self):
        write_control(self.control, run_document(self.pending + self.claimed, [OWNER], granted_at=time.time() - 60))
        spies = Spies(self)
        code, _ = self.cli('deliver-once', self.pending[:2])
        self.assertEqual(code, 0)
        self.assertEqual(spies.calls['accept_intent'], 2)       # once per command: no retry
        self.assertEqual(spies.calls['connect'], 0)
        code, _ = self.cli('recover-delivery', self.claimed)
        self.assertEqual(code, 0)
        self.assertEqual(spies.calls['accept_intent'], 4)
        self.assertEqual(spies.calls['connect'], 0)
        self.assertEqual(spies.calls['listener'], 0)
        with contextlib.closing(sqlite3.connect(self.intake_path)) as db:
            rows = db.execute('SELECT state, claim_id FROM planning_intake').fetchall()
            self.assertEqual(db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 0)
        self.assertEqual(rows, [('awaiting_planning', None)] * 4)
        self.assertEqual(self.states()[self.pending[2]], 'pending')   # the one not named stays pending
        # A second hand-off of the same commands is refused by the inbox (no automatic resend), and changes nothing.
        before = (self.fingerprint(), self.states())
        code, error = self.cli('deliver-once', self.pending[:1])
        self.assertEqual(code, 1)
        self.assertIn('Command selection rejected', error)
        self.assertEqual(self.states(), before[1])

    def test_the_deployed_gate_is_off(self):
        self.assertIs(hermes_service.HANDOFF_RUN_PROTOCOL, False)
        source = (Path(hermes_service.__file__)).read_text(encoding='utf-8')
        self.assertEqual(source.count('HANDOFF_RUN_PROTOCOL = '), 1)   # assigned once, to a constant; never from input
        self.assertNotIn('environ', source.split('HANDOFF_RUN_PROTOCOL = ')[1].split('\n')[0])


if __name__ == '__main__':
    unittest.main()
