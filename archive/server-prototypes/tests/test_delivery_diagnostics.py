"""The pending-command diagnosis is read-only, shows no message text, and gives only evidence-based reason codes."""
import contextlib
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from run_control import HOLD, write_control
from super_agent import delivery_diagnostics as diagnostics
from super_agent.command_inbox import CommandInbox, Intent, Source, VerifiedIntent
from super_agent.first_module import PlanningIntake

ROOT = Path(__file__).resolve().parent.parent
OWNER = Source('tenant-secret-id', 'app-secret-id', 'chat-secret-id', 'actor-secret-id')
OUTSIDER = Source('tenant-secret-id', 'app-secret-id', 'chat-secret-id', 'someone-else')
BODY = 'SECRET-BODY-DO-NOT-PRINT-0123456789'
LEDGER = """CREATE TABLE delivery_outbox (command_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('prepared','delivered','conflict')), attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT, prepared_at TEXT NOT NULL DEFAULT '2026-11-01T00:00:00.000Z', updated_at TEXT NOT NULL DEFAULT '2026-11-01T00:00:00.000Z')"""
FIXED_NOW = datetime(2026, 11, 13, 1, 2, 3, tzinfo=timezone.utc)


class Pass:
    def verify(self, envelope):
        return envelope


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        os.chmod(self.root, 0o700)
        self.inbox_path = self.root / 'inbox.sqlite'
        self.intake_path = self.root / 'intake.sqlite'
        inbox = CommandInbox(self.inbox_path, verifier=Pass(), allowed_sources=[OWNER, OUTSIDER])
        self.inbox = inbox
        self.ids = {}

    def receive(self, name, text=None, source=OWNER):
        command = self.inbox.receive(VerifiedIntent(source, 'message-' + name, text or (BODY + ' ' + name)))
        self.ids[name] = command.command_id
        return command.command_id

    def set_state(self, name, state):
        with self.inbox.db:
            self.inbox.db.execute('UPDATE command_intents SET state=? WHERE command_id=?', (state, self.ids[name]))

    def add_ledger(self, name, phase, last_error=None, attempts=1):
        with self.inbox.db:
            self.inbox.db.execute("CREATE TABLE IF NOT EXISTS delivery_outbox" + LEDGER[len('CREATE TABLE delivery_outbox'):])
            self.inbox.db.execute('INSERT INTO delivery_outbox(command_id,batch_id,phase,attempts,last_error,prepared_at,updated_at) VALUES (?,?,?,?,?,?,?)',
                                  (self.ids[name], 'batch', phase, attempts, last_error, '2026-11-02T03:04:05.000Z', '2026-11-02T03:05:06.000Z'))

    def intake(self):
        module = PlanningIntake(self.intake_path, allowed_sources=[OWNER, OUTSIDER])
        self.addCleanup(module.close)
        return module

    def deliver_to_target(self, name, text=None, source=OWNER, message=None):
        row = self.inbox.db.execute('SELECT * FROM command_intents WHERE command_id=?', (self.ids[name],)).fetchone()
        self.intake().accept_intent(Intent(self.ids[name], source, message or row['message_id'], text or row['text']))

    def run_report(self, **options):
        self.inbox.db.commit()
        options.setdefault('clock', lambda: FIXED_NOW)
        return diagnostics.diagnose(self.inbox_path, options.pop('intake_path', None), **options)

    def by_name(self, report):
        names = {command_id: name for name, command_id in self.ids.items()}
        return {names[item['command_id']]: item for item in report['commands']}


class ReasonTests(Base):
    def test_pending_without_any_evidence_says_so_and_does_not_guess(self):
        self.receive('a')
        item = self.by_name(self.run_report())['a']
        self.assertEqual(item['primary_reason'], 'insufficient_evidence_target_unavailable')
        self.intake()   # an empty, existing intake database
        item = self.by_name(self.run_report(intake_path=self.intake_path))['a']
        self.assertEqual(item['reasons'], ['no_attempt_recorded'])
        self.assertEqual(item['evidence'], {'target_has_command': False, 'ledger_row': False})

    def test_policy_block_needs_the_allowlist_and_names_the_source_problem(self):
        self.receive('ok')
        self.receive('out', source=OUTSIDER)
        allowed = [(OWNER.tenant_id, OWNER.app_id, OWNER.conversation_id, OWNER.actor_id)]
        items = self.by_name(self.run_report(intake_path=None, allowed_sources=allowed))
        self.assertEqual(items['out']['primary_reason'], 'source_not_allowed')
        self.assertNotIn('source_not_allowed', items['ok']['reasons'])
        # without an allowlist nothing is claimed about policy
        self.assertNotIn('source_not_allowed', self.by_name(self.run_report())['out']['reasons'])

    def test_validation_failures_are_named_by_field(self):
        for name, text in (('blank', '   '), ('long', 'x' * 20001)):
            self.receive(name, text='placeholder ' + name)
            with self.inbox.db:
                self.inbox.db.execute('UPDATE command_intents SET text=? WHERE command_id=?', (text, self.ids[name]))
        self.receive('longid')
        with self.inbox.db:
            self.inbox.db.execute('UPDATE command_intents SET message_id=? WHERE command_id=?', ('m' * 257, self.ids['longid']))
        items = self.by_name(self.run_report())
        for name in ('blank', 'long'):
            self.assertEqual(items[name]['primary_reason'], 'invalid_text', name)
        self.assertEqual(items['longid']['primary_reason'], 'invalid_message_id')

    def test_the_target_already_having_the_command_is_reported_with_its_kind(self):
        self.receive('same')
        self.receive('conflict')
        self.receive('taken')
        self.receive('other-owner-of-message')
        self.deliver_to_target('same')
        row = self.inbox.db.execute('SELECT * FROM command_intents WHERE command_id=?', (self.ids['conflict'],)).fetchone()
        self.intake().accept_intent(Intent(self.ids['conflict'], OWNER, row['message_id'], 'a different text'))
        # another command id already owns the platform message that 'taken' carries
        taken = self.inbox.db.execute('SELECT message_id FROM command_intents WHERE command_id=?', (self.ids['taken'],)).fetchone()[0]
        self.intake().accept_intent(Intent('someone-elses-command', OWNER, taken, 'other text'))
        items = self.by_name(self.run_report(intake_path=self.intake_path))
        self.assertEqual(items['same']['reasons'], ['target_has_same_command'])
        self.assertEqual(items['conflict']['reasons'], ['target_has_conflicting_command'])
        self.assertEqual(items['taken']['primary_reason'], 'target_message_taken_by_other_command')
        self.assertEqual(items['other-owner-of-message']['primary_reason'], 'no_attempt_recorded')
        self.assertEqual(items['same']['target_state'], 'awaiting_planning')
        self.assertIsNotNone(items['same']['times']['target_accepted_at'])

    def test_claimed_and_uncertain_commands_follow_their_ledger(self):
        for name in ('c-no-ledger', 'c-prepared', 'u-error', 'u-conflict', 'u-unknown'):
            self.receive(name)
        self.set_state('c-no-ledger', 'claimed')
        self.set_state('c-prepared', 'claimed')
        self.add_ledger('c-prepared', 'prepared')
        for name, phase, code in (('u-error', 'prepared', 'module_error'), ('u-conflict', 'conflict', 'module_rejected'),
                                  ('u-unknown', 'prepared', 'Traceback: token ghp_SECRET /srv/private')):
            self.set_state(name, 'uncertain')
            self.add_ledger(name, phase, code, attempts=2)
        items = self.by_name(self.run_report(intake_path=None))
        self.assertEqual(items['c-no-ledger']['reasons'][:1], ['delivery_claimed_unfinished'])
        self.assertIn('no_delivery_ledger_row', items['c-no-ledger']['reasons'])
        self.assertEqual(items['c-prepared']['reasons'], ['delivery_claimed_unfinished'])
        self.assertIn('ledger_last_error_module_error', items['u-error']['reasons'])
        self.assertIn('delivery_conflict_recorded', items['u-conflict']['reasons'])
        self.assertIn('ledger_last_error_unknown_code', items['u-unknown']['reasons'])
        self.assertEqual(items['u-error']['delivery_attempts'], 2)
        self.assertEqual(items['u-error']['times']['delivery_prepared_at'], '2026-11-02T03:04:05.000Z')
        self.assertNotIn('ghp_SECRET', json.dumps(self.run_report(intake_path=None)))

    def test_accepted_commands_are_hidden_by_default_and_checked_against_the_target(self):
        for name in ('fine', 'lost', 'unchecked'):
            self.receive(name)
            self.set_state(name, 'accepted')
        self.receive('pending')
        self.deliver_to_target('fine')
        self.assertEqual(set(self.by_name(self.run_report(intake_path=self.intake_path))), {'pending'})
        items = self.by_name(self.run_report(intake_path=self.intake_path, include_accepted=True))
        self.assertEqual(items['fine']['primary_reason'], 'accepted_and_in_target')
        self.assertEqual(items['lost']['primary_reason'], 'accepted_but_missing_from_target')
        self.assertEqual(self.by_name(self.run_report(include_accepted=True))['unchecked']['primary_reason'],
                         'insufficient_evidence_target_unavailable')

    def test_every_emitted_reason_is_from_the_fixed_list(self):
        self.test_validation_failures_are_named_by_field()
        self.test_the_target_already_having_the_command_is_reported_with_its_kind()
        report = self.run_report(intake_path=self.intake_path, include_accepted=True,
                                 allowed_sources=[(OWNER.tenant_id, OWNER.app_id, OWNER.conversation_id, OWNER.actor_id)])
        emitted = {reason for item in report['commands'] for reason in item['reasons']}
        self.assertTrue(emitted <= set(diagnostics.REASONS), emitted - set(diagnostics.REASONS))
        self.assertEqual(len(diagnostics.REASONS), len(set(diagnostics.REASONS)))

    def test_the_two_unexplained_pending_commands_get_no_invented_cause(self):
        """Two ordinary pending commands, no ledger, nothing in the target: the report says what is missing, not why."""
        self.receive('old-1')
        self.receive('old-2')
        self.intake()
        items = self.by_name(self.run_report(intake_path=self.intake_path))
        for name in ('old-1', 'old-2'):
            self.assertEqual(items[name]['reasons'], ['no_attempt_recorded'])
        report = self.run_report()
        self.assertTrue(all(item['reasons'] == ['insufficient_evidence_target_unavailable'] for item in report['commands']))


class PrivacyTests(Base):
    def test_no_message_text_and_no_raw_identifiers_in_either_format(self):
        for name in ('a', 'b'):
            self.receive(name)
        self.deliver_to_target('a')
        report = self.run_report(intake_path=self.intake_path, control_dir=None)
        text = json.dumps(report) + diagnostics.render_text(report)
        for secret in (BODY, OWNER.tenant_id, OWNER.app_id, OWNER.conversation_id, OWNER.actor_id, 'message-a', 'message-b'):
            self.assertNotIn(secret, text)
        item = report['commands'][0]
        self.assertEqual(item['source_digest'], hashlib.sha256('\x1f'.join(
            (OWNER.tenant_id, OWNER.app_id, OWNER.conversation_id, OWNER.actor_id)).encode()).hexdigest()[:12])
        self.assertEqual(item['text_chars'], len(BODY + ' a'))
        self.assertIs(report['message_text_included'], False)


class ReadOnlyTests(Base):
    def snapshot(self):
        files = {}
        for path in sorted(self.root.iterdir()):
            files[path.name] = (hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mtime_ns)
        return files

    def test_a_diagnosis_changes_no_file_and_creates_none(self):
        self.receive('a')
        self.receive('b')
        self.set_state('b', 'claimed')
        self.add_ledger('b', 'prepared')
        self.deliver_to_target('a')
        self.inbox.db.commit()
        self.inbox.close()
        before = self.snapshot()
        report = diagnostics.diagnose(self.inbox_path, self.intake_path, include_accepted=True, clock=lambda: FIXED_NOW)
        self.assertEqual(report['listed'], 2)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(sorted(self.snapshot()), ['inbox.sqlite', 'intake.sqlite'])

    def test_a_missing_or_foreign_file_is_an_error_and_nothing_is_created(self):
        self.inbox.close()
        missing = self.root / 'missing.sqlite'
        with self.assertRaises(FileNotFoundError):
            diagnostics.diagnose(missing)
        self.assertFalse(missing.exists())
        foreign = self.root / 'foreign.sqlite'
        with contextlib.closing(sqlite3.connect(foreign)) as db, db:
            db.execute('CREATE TABLE other(x)')
        with self.assertRaises(ValueError):
            diagnostics.diagnose(foreign)
        report = diagnostics.diagnose(self.inbox_path, missing)
        self.assertTrue(report['target_database'].startswith('unavailable:'))
        self.assertFalse(missing.exists())
        self.assertEqual(sorted(path.name for path in self.root.iterdir()), ['foreign.sqlite', 'inbox.sqlite'])

    def test_the_connection_cannot_write(self):
        self.inbox.close()
        database = diagnostics._open_readonly(self.inbox_path)
        self.addCleanup(database.close)
        with self.assertRaises(sqlite3.OperationalError):
            database.execute("INSERT INTO command_intents VALUES ('x','t','a','c','u','m','t','pending')")
        with self.assertRaises(sqlite3.OperationalError):
            database.execute('CREATE TABLE intruder(x)')

    def test_it_neither_constructs_the_writing_classes_nor_creates_tables(self):
        self.receive('a')
        self.inbox.close()
        with mock.patch('super_agent.command_inbox.CommandInbox.__init__', side_effect=AssertionError('writes tables')), \
                mock.patch('super_agent.first_module.PlanningIntake.__init__', side_effect=AssertionError('writes tables')):
            self.assertEqual(diagnostics.diagnose(self.inbox_path, self.intake_path)['listed'], 1)

    def test_a_writer_holding_its_lock_is_neither_blocked_nor_disturbed(self):
        self.receive('a')
        self.inbox.db.commit()
        writer = sqlite3.connect(self.inbox_path, timeout=10)
        self.addCleanup(writer.close)
        writer.execute('BEGIN IMMEDIATE')
        writer.execute("UPDATE command_intents SET state='claimed'")
        report = diagnostics.diagnose(self.inbox_path, clock=lambda: FIXED_NOW)   # sees the committed state only
        self.assertEqual(report['commands'][0]['state'], 'pending')
        writer.commit()
        self.assertEqual(writer.execute("SELECT state FROM command_intents").fetchone()[0], 'claimed')


class ReportShapeTests(Base):
    def test_order_limit_truncation_and_bounds(self):
        for index in range(5):
            self.receive('n%d' % index)
        self.inbox.db.commit()
        report = diagnostics.diagnose(self.inbox_path, limit=3, clock=lambda: FIXED_NOW)
        self.assertEqual((report['listed'], report['truncated']), (3, True))
        self.assertEqual([item['position'] for item in report['commands']], sorted(item['position'] for item in report['commands']))
        self.assertEqual(diagnostics.diagnose(self.inbox_path, limit=5)['truncated'], False)
        for bad in (0, -1, 1001, True, '5'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                diagnostics.diagnose(self.inbox_path, limit=bad)

    def test_the_times_that_exist_are_shown_and_the_missing_one_is_explained(self):
        self.receive('a')
        self.set_state('a', 'claimed')
        self.add_ledger('a', 'prepared')
        item = self.by_name(self.run_report())['a']
        self.assertIsNone(item['times']['inbox_received_at'])
        self.assertIn('stores no receive time', item['time_note'])
        self.assertEqual(item['times']['delivery_updated_at'], '2026-11-02T03:05:06.000Z')

    def test_the_control_state_is_reported_when_a_directory_is_given(self):
        control = self.root / 'control'
        control.mkdir(mode=0o700)
        write_control(control, HOLD)
        self.receive('a')
        self.assertEqual(self.run_report(control_dir=control)['control_state'], 'hold')
        self.assertIsNone(self.run_report()['control_state'])


class CommandLineTests(Base):
    def run_cli(self, *arguments):
        self.inbox.db.commit()
        output, error = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error):
            try:
                code = diagnostics.main(list(arguments))
            except SystemExit as request:
                code = request.code
        return code, output.getvalue(), error.getvalue()

    def test_json_and_text_output(self):
        self.receive('a')
        code, out, _ = self.run_cli('--inbox', str(self.inbox_path))
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)['commands'][0]['primary_reason'], 'insufficient_evidence_target_unavailable')
        code, out, _ = self.run_cli('--inbox', str(self.inbox_path), '--format', 'text')
        self.assertEqual(code, 0)
        self.assertIn('reasons=insufficient_evidence_target_unavailable', out)

    def test_bad_arguments_and_missing_database_exit_nonzero_without_a_traceback(self):
        code, out, error = self.run_cli('--inbox', str(self.root / 'nope.sqlite'))
        self.assertEqual((code, out), (2, ''))
        self.assertIn('diagnosis unavailable', error)
        self.assertNotIn('Traceback', error)
        code, _, error = self.run_cli('--inbox', str(self.inbox_path), '--allowed-source', 'only|three|parts')
        self.assertEqual(code, 2)
        self.assertNotIn('Traceback', error)

    def test_it_runs_as_a_module_in_a_clean_process(self):
        self.receive('a')
        self.inbox.db.commit()
        done = subprocess.run([sys.executable, '-m', 'super_agent.delivery_diagnostics', '--inbox', str(self.inbox_path), '--format', 'text'],
                              cwd=ROOT, capture_output=True, text=True, env={'PYTHONPATH': str(ROOT), 'PATH': '/usr/bin:/bin'}, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn(BODY, done.stdout)


if __name__ == '__main__':
    unittest.main()
