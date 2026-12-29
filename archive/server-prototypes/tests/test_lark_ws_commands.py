import json
import os
import tempfile
import threading
import unittest
from unittest.mock import patch
from super_agent.command_inbox import CommandError, Source
from super_agent.lark_ws_commands import LarkWSCommandBridge


def event():
    return {'schema': '2.0', 'header': {'app_id': 'app', 'tenant_key': 'tenant',
            'event_type': 'im.message.receive_v1', 'event_id': 'event'},
            'event': {'sender': {'sender_type': 'user', 'tenant_key': 'tenant',
                     'sender_id': {'open_id': 'human'}},
                     'message': {'chat_type': 'p2p', 'message_type': 'text',
                     'chat_id': 'chat', 'message_id': 'msg',
                     'content': json.dumps({'text': '  原话\n不要改写 😊  '})}}}


class WSCommandsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, 'inbox.sqlite')
        self.kw = dict(app_id='app', tenant_key='tenant', bot_open_id='bot',
                       allowed_sources=[Source('tenant', 'app', 'chat', 'human')])
        self.bridge = LarkWSCommandBridge(self.path, **self.kw)

    def test_preserves_original_and_first_module_destination(self):
        result = self.bridge.receive_sdk_event(event())
        self.assertEqual(result.text, '  原话\n不要改写 😊  ')
        self.assertEqual(result.destination, 'first_module')

    def test_redelivery_and_restart_deduplicate(self):
        first = self.bridge.receive_sdk_event(event())
        retry = event(); retry['header']['event_id'] = 'different-delivery'
        other = LarkWSCommandBridge(self.path, **self.kw)
        self.assertEqual(first, other.receive_sdk_event(retry))

    def test_changed_content_same_identity_rejected(self):
        self.bridge.receive_sdk_event(event())
        changed = event(); changed['event']['message']['content'] = '{"text":"other"}'
        with self.assertRaises(CommandError): self.bridge.receive_sdk_event(changed)

    def test_wrong_scopes_and_sender_rejected(self):
        cases = [('header', 'app_id', 'other'), ('header', 'tenant_key', 'other'),
                 ('header', 'event_type', 'other'), ('sender', 'sender_type', 'bot'),
                 ('sender', 'tenant_key', 'other'), ('message', 'chat_type', 'group'),
                 ('message', 'message_type', 'image'), ('message', 'chat_id', 'other')]
        for section, key, value in cases:
            with self.subTest(section=section, key=key):
                data = event(); target = data['header'] if section == 'header' else data['event'][section]
                target[key] = value
                with self.assertRaises(CommandError): self.bridge.receive_sdk_event(data)

    def test_unknown_human_and_bot_rejected(self):
        for actor in ['unknown', 'bot']:
            data = event(); data['event']['sender']['sender_id']['open_id'] = actor
            with self.assertRaises(CommandError): self.bridge.receive_sdk_event(data)

    def test_malformed_content_rejected(self):
        for content in ['{}', '{"text":"a","text":"b"}', '{"text":"  "}',
                        '{"text":NaN}', json.dumps({'text':'x'*20001})]:
            data = event(); data['event']['message']['content'] = content
            with self.assertRaises(CommandError): self.bridge.receive_sdk_event(data)

    def test_no_allowlist_no_memory_database(self):
        with self.assertRaises(CommandError): LarkWSCommandBridge(':memory:', **self.kw)
        kw = dict(self.kw); kw['allowed_sources'] = []
        with self.assertRaises(CommandError): LarkWSCommandBridge(self.path, **kw)

    def test_callback_can_run_on_another_thread(self):
        result = []
        thread = threading.Thread(target=lambda: result.append(self.bridge.receive_sdk_event(event())))
        thread.start(); thread.join(5)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0], self.bridge.receive_sdk_event(event()))

    def test_missing_sdk_fails_closed(self):
        with patch('super_agent.lark_ws_commands.version', side_effect=RuntimeError):
            with self.assertRaises(CommandError): self.bridge.build_handler()

    def test_construction_does_not_create_database(self):
        self.assertFalse(os.path.exists(self.path))

    def test_revoked_allowlist_blocks_duplicate(self):
        self.bridge.receive_sdk_event(event())
        kw = dict(self.kw); kw['allowed_sources'] = [Source('tenant', 'app', 'chat', 'new-human')]
        with self.assertRaises(CommandError):
            LarkWSCommandBridge(self.path, **kw).receive_sdk_event(event())

    def test_parallel_redelivery_deduplicates(self):
        results, failures = [], []
        def call():
            try: results.append(self.bridge.receive_sdk_event(event()))
            except Exception as error: failures.append(error)
        threads = [threading.Thread(target=call) for _ in range(5)]
        for thread in threads: thread.start()
        for thread in threads: thread.join(5)
        self.assertFalse(failures)
        self.assertEqual(len(results), 5)
        self.assertEqual(len({result.command_id for result in results}), 1)

    def test_official_sdk_dispatch_offline(self):
        try:
            from importlib.metadata import version
            if version('lark-oapi') != '1.7.5': self.skipTest('compatible SDK unavailable')
        except Exception:
            self.skipTest('optional SDK unavailable')
        handler = self.bridge.build_handler()
        # Synthetic bytes only. This SDK seam deliberately bypasses transport auth
        # and must never be used by production network handlers.
        handler._do_without_validation(json.dumps(event()).encode())
        import sqlite3
        with sqlite3.connect(self.path) as db:
            row = db.execute('SELECT text, state FROM command_intents').fetchone()
        self.assertEqual(row, ('  原话\n不要改写 😊  ', 'pending'))
