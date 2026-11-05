import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from super_agent.command_inbox import CommandError, CommandInbox, ModuleReceipt, Source, VerifiedIntent


class Verifier:
    """Test double only; never wire to HTTP or platform events."""
    def verify(self, envelope):
        return envelope


class Module:
    def __init__(self):
        self.calls = []
    def accept_intent(self, intent):
        self.calls.append(intent)
        return ModuleReceipt(intent.command_id, True)


class InboxTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'inbox.db'
        self.source = Source('tenant', 'command-bot', 'chat', 'owner')
        self.event = VerifiedIntent(self.source, 'message-1', '  做一个订单 Agent\n保留我的原话。  ')
        self.inbox = self.open()
        self.module = Module()
    def open(self):
        return CommandInbox(self.path, verifier=Verifier(), allowed_sources=[self.source])
    def tearDown(self):
        self.inbox.close()
        self.tmp.cleanup()
    def test_original_text_and_pending_are_preserved(self):
        intent = self.inbox.receive(self.event)
        self.assertEqual(intent.text, self.event.text)
        self.assertEqual(intent.destination, 'first_module')
        self.assertEqual(self.inbox.state(intent.command_id), 'pending')
    def test_restart_deduplication(self):
        intent = self.inbox.receive(self.event)
        self.inbox.close()
        self.inbox = self.open()
        self.assertEqual(self.inbox.receive(self.event), intent)
    def test_changed_body_conflict(self):
        intent = self.inbox.receive(self.event)
        with self.assertRaises(CommandError):
            self.inbox.receive(replace(self.event, text='different'))
        self.assertEqual(self.inbox.receive(self.event), intent)
    def test_source_conflict_even_if_both_authorized(self):
        other = replace(self.source, actor_id='other')
        self.inbox.allowed = frozenset([self.source, other])
        self.inbox.receive(self.event)
        with self.assertRaises(CommandError):
            self.inbox.receive(replace(self.event, source=other))
    def test_every_source_dimension_authorized(self):
        for field in ('tenant_id','app_id','conversation_id','actor_id'):
            with self.subTest(field=field), self.assertRaises(CommandError):
                self.inbox.receive(replace(self.event, source=replace(self.source, **{field:'untrusted'})))
    def test_payload_cannot_self_assert_verification(self):
        with self.assertRaises(CommandError):
            self.inbox.receive({'verified':True, 'actor_id':'owner','text':'build'})
    def test_authentication_error_is_sanitized(self):
        class Broken:
            def verify(self, _):
                raise RuntimeError('secret-token')
        self.inbox.verifier = Broken()
        with self.assertRaisesRegex(CommandError, '^event authentication failed$'):
            self.inbox.receive(self.event)
    def test_reject_answers_and_callbacks(self):
        for kind in ('planning_answer','card.action.trigger','bot_message'):
            with self.subTest(kind=kind), self.assertRaises(CommandError):
                self.inbox.receive(replace(self.event, kind=kind))
    def test_invalid_text(self):
        for value in ('', ' \n', None, 1, 'x'*20001):
            with self.subTest(value=str(value)[:20]), self.assertRaises(CommandError):
                self.inbox.receive(replace(self.event, text=value))
    def test_invalid_identity(self):
        for value in ('', ' ', None, 1, 'x'*257):
            with self.subTest(value=value), self.assertRaises(CommandError):
                self.inbox.receive(replace(self.event, message_id=value))
    def test_disabled_by_default(self):
        intent = self.inbox.receive(self.event)
        with self.assertRaises(CommandError):
            self.inbox.dispatch(intent.command_id, self.module)
        self.assertEqual(self.module.calls, [])
        self.assertEqual(self.inbox.state(intent.command_id), 'pending')
    def test_dispatch_exact_original_once(self):
        intent = self.inbox.receive(self.event)
        self.inbox.dispatch(intent.command_id, self.module, enabled=True)
        self.assertEqual(self.module.calls, [intent])
        self.assertEqual(self.inbox.state(intent.command_id), 'accepted')
        with self.assertRaises(CommandError):
            self.inbox.dispatch(intent.command_id, self.module, enabled=True)
    def test_unknown_outcome_never_retries(self):
        class Broken:
            def accept_intent(self, _):
                raise TimeoutError('secret')
        intent = self.inbox.receive(self.event)
        with self.assertRaisesRegex(CommandError, 'outcome unknown'):
            self.inbox.dispatch(intent.command_id, Broken(), enabled=True)
        self.inbox.close()
        self.inbox = self.open()
        self.assertEqual(self.inbox.state(intent.command_id), 'uncertain')
        with self.assertRaises(CommandError):
            self.inbox.dispatch(intent.command_id, self.module, enabled=True)
        self.assertEqual(self.module.calls, [])
    def test_invalid_receipts_are_uncertain(self):
        for index, response in enumerate((None, {'accepted':True}, ModuleReceipt('wrong', True), ModuleReceipt('wrong', False))):
            class Invalid:
                def accept_intent(self, _):
                    return response
            intent = self.inbox.receive(replace(self.event, message_id=str(index)))
            with self.assertRaises(CommandError):
                self.inbox.dispatch(intent.command_id, Invalid(), enabled=True)
            self.assertEqual(self.inbox.state(intent.command_id), 'uncertain')
    def test_crash_claim_not_resent(self):
        intent = self.inbox.receive(self.event)
        with self.inbox.db:
            self.inbox.db.execute("UPDATE command_intents SET state='claimed'")
        with self.assertRaises(CommandError):
            self.inbox.dispatch(intent.command_id, self.module, enabled=True)
    def test_concurrent_receivers_deduplicate(self):
        def receive(_):
            box = self.open()
            try:
                return box.receive(self.event).command_id
            finally:
                box.close()
        with ThreadPoolExecutor(max_workers=4) as pool:
            ids = list(pool.map(receive, range(12)))
        self.assertEqual(len(set(ids)), 1)
    def test_concurrent_dispatchers_call_once(self):
        intent = self.inbox.receive(self.event)
        def dispatch(_):
            box = self.open()
            try:
                try:
                    box.dispatch(intent.command_id, self.module, enabled=True)
                    return True
                except CommandError:
                    return False
            finally:
                box.close()
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(dispatch, range(8)))
        self.assertEqual(sum(results), 1)
        self.assertEqual(self.module.calls, [intent])
    def test_revoked_source_cannot_dispatch(self):
        intent = self.inbox.receive(self.event)
        self.inbox.close()
        self.inbox = CommandInbox(self.path, verifier=Verifier(), allowed_sources=[replace(self.source, actor_id='new')])
        with self.assertRaises(CommandError):
            self.inbox.dispatch(intent.command_id, self.module, enabled=True)
    def test_unknown_command(self):
        with self.assertRaises(CommandError):
            self.inbox.state('missing')
    def test_surrogate_in_text_or_message_identity_rejected(self):
        for field in ('text', 'message_id'):
            for value in ('\ud800', 'before\udfffafter'):
                with self.subTest(field=field, value=repr(value)), self.assertRaises(CommandError):
                    self.inbox.receive(replace(self.event, **{field: value}))
        self.assertEqual(self.inbox.db.execute('SELECT COUNT(*) FROM command_intents').fetchone()[0], 0)
    def test_surrogate_in_each_source_identifier_rejected(self):
        for field in ('tenant_id', 'app_id', 'conversation_id', 'actor_id'):
            with self.subTest(field=field), self.assertRaises(CommandError):
                replace(self.source, **{field: '\ud800'})
    def test_surrogate_in_lookup_identity_rejected(self):
        with self.assertRaises(CommandError):
            self.inbox.state('\ud800')
        with self.assertRaises(CommandError):
            self.inbox.dispatch('\udfff', self.module, enabled=True)
        self.assertEqual(self.module.calls, [])
    def test_valid_non_bmp_unicode_preserved(self):
        event = replace(self.event, text='构建 🏗️ Agent 🚀', message_id='id-🚀')
        self.assertEqual(self.inbox.receive(event).text, event.text)
    def test_empty_allowlist_rejected(self):
        with self.assertRaises(CommandError):
            CommandInbox(self.path, verifier=Verifier(), allowed_sources=[])


if __name__ == '__main__':
    unittest.main()
