import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from super_agent.command_inbox import CommandInbox, Intent, Source, VerifiedIntent
from super_agent.first_module import PlanningError, PlanningIntake
from run_control import run_document, write_control


class Verifier:
    def verify(self, event):
        return event


class PlanningIntakeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'planning.db'
        self.source = Source('tenant', 'app', 'chat', 'owner')
        self.intent = Intent('command-1', self.source, 'message-1', ' \r\n开发意向\x00e\u0301😀\u202e ')
        self.module = self.open()

    def open(self):
        return PlanningIntake(self.path, allowed_sources=[self.source])

    def open_run(self):
        """The same module with the RUN code gate on and a control file that authorizes command-1 now."""
        control = Path(self.tmp.name) / 'control'
        control.mkdir(mode=0o700, exist_ok=True)
        write_control(control, run_document(['command-1'], [self.source], granted_at=time.time() - 60))
        return PlanningIntake(self.path, allowed_sources=[self.source], control_dir=control, run_protocol=True)

    def tearDown(self):
        self.module.close()
        self.tmp.cleanup()

    def test_raw_text_and_stable_task_after_restart(self):
        receipt = self.module.accept_intent(self.intent)
        request = self.module.get(self.intent.command_id)
        self.assertTrue(receipt.accepted)
        self.assertEqual(request.intent, self.intent)
        self.assertEqual(request.state, 'awaiting_planning')
        self.assertIsNone(request.claim_id)
        self.module.close()
        self.module = self.open()
        self.assertEqual(self.module.accept_intent(self.intent), receipt)
        self.assertEqual(self.module.get(self.intent.command_id), request)
        self.assertEqual(len(self.module.audit(self.intent.command_id)), 1)

    def test_command_collision_rejects_each_changed_field(self):
        self.module.accept_intent(self.intent)
        for changed in (replace(self.intent, text='changed'),
                        replace(self.intent, message_id='other'),
                        replace(self.intent, source=replace(self.source, actor_id='other'))):
            with self.subTest(changed=changed), self.assertRaises(PlanningError):
                self.module.accept_intent(changed)
        self.assertEqual(self.module.get(self.intent.command_id).intent, self.intent)
        self.assertEqual(len(self.module.audit(self.intent.command_id)), 1)

    def test_same_platform_message_different_command_rejected(self):
        self.module.accept_intent(self.intent)
        with self.assertRaises(PlanningError):
            self.module.accept_intent(replace(self.intent, command_id='other-command'))
        with self.assertRaises(PlanningError):
            self.module.get('other-command')

    def test_invalid_intents(self):
        cases = [None, {}, replace(self.intent, destination='bootstrap')]
        for field, values in [('command_id', ['', ' ', 5, 'a'*257, '\ud800']),
                              ('message_id', ['', None, 'a'*257, '\ud800']),
                              ('text', ['', ' \n', 5, 'a'*20001, '\ud800'])]:
            cases.extend(replace(self.intent, **{field: value}) for value in values)
        for intent in cases:
            with self.subTest(intent=repr(intent)), self.assertRaises(PlanningError):
                self.module.accept_intent(intent)
        self.assertEqual(self.module.db.execute('SELECT count(*) FROM planning_intake').fetchone()[0], 0)

    def test_allowlist_every_dimension_and_revocation(self):
        for field in ('tenant_id', 'app_id', 'conversation_id', 'actor_id'):
            with self.subTest(field=field), self.assertRaises(PlanningError):
                self.module.accept_intent(replace(self.intent, source=replace(self.source, **{field:'other'})))
        self.module.accept_intent(self.intent)
        self.module.close()
        self.module = PlanningIntake(self.path, allowed_sources=[replace(self.source, actor_id='other')])
        for action in (lambda: self.module.get('command-1'), lambda: self.module.audit('command-1'),
                       lambda: self.module.claim_for_planning('command-1', claim_id='worker'),
                       lambda: self.module.accept_intent(self.intent)):
            with self.assertRaises(PlanningError):
                action()

    def test_claim_persists_is_idempotent_and_no_takeover(self):
        self.module.close()
        self.module = self.open_run()
        self.module.accept_intent(self.intent)
        request = self.module.claim_for_planning('command-1', claim_id='claim-1')
        self.assertEqual(request.state, 'planning_claimed')
        self.module.close()
        self.module = self.open_run()
        self.assertEqual(self.module.claim_for_planning('command-1', claim_id='claim-1'), request)
        self.module.accept_intent(self.intent)
        self.assertEqual(self.module.get('command-1'), request)
        with self.assertRaises(PlanningError):
            self.module.claim_for_planning('command-1', claim_id='claim-2')
        audit = self.module.audit('command-1')
        self.assertEqual([event['event'] for event in audit], ['intent_accepted', 'planning_claimed'])
        self.assertTrue(all(event['occurred_at'].endswith('Z') for event in audit))

    def test_invalid_claim_does_not_mutate(self):
        self.module.accept_intent(self.intent)
        for claim in ('', ' ', None, 5, '\ud800', 'x'*257):
            with self.subTest(claim=repr(claim)), self.assertRaises(PlanningError):
                self.module.claim_for_planning('command-1', claim_id=claim)
        with self.assertRaises(PlanningError):
            self.module.claim_for_planning('unknown', claim_id='valid')
        self.assertEqual(self.module.get('command-1').state, 'awaiting_planning')
        self.assertEqual(len(self.module.audit('command-1')), 1)

    def test_concurrent_accept_creates_one_task_and_event(self):
        def accept(_):
            module = self.open()
            try:
                module.accept_intent(self.intent)
                return module.get('command-1').task_id
            finally:
                module.close()
        with ThreadPoolExecutor(max_workers=8) as pool:
            ids = list(pool.map(accept, range(20)))
        self.assertEqual(len(set(ids)), 1)
        self.assertEqual(len(self.module.audit('command-1')), 1)

    def test_competing_claims_without_control_all_refused(self):
        self.module.accept_intent(self.intent)
        def claim(n):
            module = self.open()
            try:
                return module.claim_for_planning('command-1', claim_id=str(n)).claim_id
            except PlanningError:
                return None
            finally:
                module.close()
        with ThreadPoolExecutor(max_workers=8) as pool:
            claims = list(pool.map(claim, range(20)))
        self.assertEqual(sum(claim is not None for claim in claims), 0)
        self.assertEqual(len(self.module.audit('command-1')), 1)

    def test_transaction_failure_rolls_back_task_and_audit(self):
        self.module.db.execute("CREATE TRIGGER fail_audit BEFORE INSERT ON planning_intake_audit BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError):
            self.module.accept_intent(self.intent)
        with self.assertRaises(PlanningError):
            self.module.get('command-1')
        self.module.db.execute('DROP TRIGGER fail_audit')
        self.module.accept_intent(self.intent)
        self.assertEqual(len(self.module.audit('command-1')), 1)

    def test_real_inbox_dispatch_uses_durable_module(self):
        inbox = CommandInbox(Path(self.tmp.name) / 'inbox.db', verifier=Verifier(), allowed_sources=[self.source])
        try:
            intent = inbox.receive(VerifiedIntent(self.source, 'msg', self.intent.text))
            inbox.dispatch(intent.command_id, self.module, enabled=True)
            self.assertEqual(inbox.state(intent.command_id), 'accepted')
            self.assertEqual(self.module.get(intent.command_id).intent, intent)
            self.assertEqual(self.module.get(intent.command_id).state, 'awaiting_planning')
        finally:
            inbox.close()

    def test_lost_receipt_has_independent_evidence_but_no_resend(self):
        from super_agent.command_inbox import CommandError
        module = self.module
        class LostReceipt:
            def accept_intent(self, intent):
                module.accept_intent(intent)
                raise TimeoutError()
        inbox = CommandInbox(Path(self.tmp.name) / 'inbox.db', verifier=Verifier(), allowed_sources=[self.source])
        try:
            intent = inbox.receive(VerifiedIntent(self.source, 'msg', self.intent.text))
            with self.assertRaises(CommandError):
                inbox.dispatch(intent.command_id, LostReceipt(), enabled=True)
            self.assertEqual(inbox.state(intent.command_id), 'uncertain')
            self.assertEqual(module.get(intent.command_id).intent, intent)
            with self.assertRaises(CommandError):
                inbox.dispatch(intent.command_id, module, enabled=True)
            self.assertEqual(len(module.audit(intent.command_id)), 1)
        finally:
            inbox.close()

    def _run_child(self, code, *arguments):
        import subprocess
        import sys
        return subprocess.run([sys.executable, '-c', code, str(self.path), *arguments],
                              cwd=Path(__file__).resolve().parents[1],
                              capture_output=True, text=True, timeout=20)

    def test_process_exit_mid_accept_transaction_rolls_back(self):
        child = self._run_child('''
import os
import sys
from super_agent.command_inbox import Intent, Source
from super_agent.first_module import PlanningIntake
source = Source('tenant', 'app', 'chat', 'owner')
module = PlanningIntake(sys.argv[1], allowed_sources=[source])
module.db.create_function('exit_now', 0, lambda: os._exit(71))
module.db.execute("CREATE TEMP TRIGGER exit_before_audit BEFORE INSERT ON planning_intake_audit BEGIN SELECT exit_now(); END")
module.accept_intent(Intent('command-1', source, 'message-1', 'original intent'))
raise AssertionError('crash trigger was not reached')
''')
        self.assertEqual(child.returncode, 71, child.stderr)
        # Opening a fresh connection also exercises SQLite journal recovery.
        self.module.close()
        self.module = self.open()
        with self.assertRaises(PlanningError):
            self.module.get('command-1')
        self.assertEqual(self.module.db.execute('SELECT count(*) FROM planning_intake_audit').fetchone()[0], 0)
        self.module.accept_intent(self.intent)
        self.assertEqual(self.module.get('command-1').intent, self.intent)
        self.assertEqual(len(self.module.audit('command-1')), 1)

    def test_claim_audit_failure_rolls_back_state_and_claim(self):
        import sqlite3
        self.module.close()
        self.module = self.open_run()
        self.module.accept_intent(self.intent)
        before = self.module.get('command-1')
        self.module.db.execute("CREATE TEMP TRIGGER fail_claim_audit BEFORE INSERT ON planning_intake_audit WHEN NEW.event='planning_claimed' BEGIN SELECT RAISE(ABORT, 'test claim failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.module.claim_for_planning('command-1', claim_id='failed-claim')
        self.assertEqual(self.module.get('command-1'), before)
        self.assertEqual([event['event'] for event in self.module.audit('command-1')], ['intent_accepted'])
        self.module.db.execute('DROP TRIGGER fail_claim_audit')
        result = self.module.claim_for_planning('command-1', claim_id='new-claim')
        self.assertEqual(result.claim_id, 'new-claim')
        self.assertEqual(len(self.module.audit('command-1')), 2)

    def test_process_exit_after_claim_commit_does_not_requeue(self):
        self.module.close()
        self.module = self.open_run()
        self.module.accept_intent(self.intent)
        task_id = self.module.get('command-1').task_id
        child = self._run_child('''
import os
import sys
from super_agent.command_inbox import Source
from super_agent.first_module import PlanningIntake
source = Source('tenant', 'app', 'chat', 'owner')
module = PlanningIntake(sys.argv[1], allowed_sources=[source], control_dir=sys.argv[2], run_protocol=True)
module.claim_for_planning('command-1', claim_id='crashed-worker')
os._exit(72)
''', str(Path(self.tmp.name) / 'control'))
        self.assertEqual(child.returncode, 72, child.stderr)
        self.module.close()
        self.module = self.open_run()
        request = self.module.get('command-1')
        self.assertEqual(request.task_id, task_id)
        self.assertEqual(request.intent, self.intent)
        self.assertEqual(request.state, 'planning_claimed')
        self.assertEqual(request.claim_id, 'crashed-worker')
        with self.assertRaises(PlanningError):
            self.module.claim_for_planning('command-1', claim_id='replacement-worker')
        self.assertEqual(self.module.claim_for_planning('command-1', claim_id='crashed-worker'), request)
        self.assertEqual([event['event'] for event in self.module.audit('command-1')],
                         ['intent_accepted', 'planning_claimed'])
