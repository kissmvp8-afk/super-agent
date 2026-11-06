import contextlib
import io
import json
import logging
import os
import tempfile
import unittest
from unittest.mock import Mock, patch
from super_agent.command_inbox import CommandError
from super_agent.lark_ws_runtime import RuntimeConfig, run_from_environment, main


class RuntimeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.env = dict(SUPER_AGENT_LARK_WS_ENABLED='1', LARK_APP_ID='app',
                        LARK_APP_SECRET='synthetic-secret', LARK_TENANT_KEY='tenant',
                        LARK_BOT_OPEN_ID='bot', LARK_COMMAND_INBOX_PATH=os.path.join(self.tmp.name,'inbox.db'),
                        LARK_COMMAND_ALLOWED_SOURCES=json.dumps({'sources':[{'chat_id':'chat','user_open_id':'human'}]}))

    def test_disabled_before_sdk_or_secret_access(self):
        class Disabled(dict):
            def get(self, key, *args):
                if key != 'SUPER_AGENT_LARK_WS_ENABLED': raise AssertionError('secret accessed')
                return None
        with patch('super_agent.lark_ws_runtime.LarkWSCommandBridge') as bridge:
            with self.assertRaises(CommandError): run_from_environment(Disabled())
            bridge.assert_not_called()

    def test_explicit_enablement_only(self):
        for flag in ['', 'true', 'yes', '0', ' 1']:
            with self.subTest(flag=flag):
                with self.assertRaises(CommandError): RuntimeConfig.from_environment(dict(self.env,SUPER_AGENT_LARK_WS_ENABLED=flag))

    def test_no_credential_persistence_or_repr(self):
        config = RuntimeConfig.from_environment(self.env)
        self.assertNotIn('synthetic-secret', repr(config))
        self.assertFalse(os.path.exists(config.inbox_path))
        self.assertEqual(config.allowed_sources[0].actor_id,'human')

    def test_required_fields_fail_closed_without_echo(self):
        for key in self.env:
            env = dict(self.env); del env[key]
            with self.assertRaises(CommandError) as caught: RuntimeConfig.from_environment(env)
            self.assertNotIn('synthetic-secret', str(caught.exception))

    def test_strict_allowlist(self):
        for value in ['{}','{"sources":[]}', '{"sources":[],"sources":[]}',
                      '{"sources":[{"chat_id":"*","user_open_id":"human"}]}',
                      '{"sources":[{"chat_id":"chat","user_open_id":"bot"}]}',
                      '{"sources":[{"chat_id":"chat","user_open_id":"human","role":"admin"}]}']:
            with self.assertRaises(CommandError): RuntimeConfig.from_environment(dict(self.env,LARK_COMMAND_ALLOWED_SOURCES=value))

    def test_relative_path_rejected(self):
        with self.assertRaises(CommandError): RuntimeConfig.from_environment(dict(self.env,LARK_COMMAND_INBOX_PATH='relative.db'))

    def test_mock_client_start_lark_domain_and_suppressed_logs(self):
        fake = Mock(); fake.LARK_DOMAIN = 'https://open.larksuite.com'
        logger = logging.getLogger('synthetic-sdk'); logger.setLevel(logging.WARNING)
        observed = []
        fake.ws.Client.return_value.start.side_effect = lambda: observed.append(len(logger.filters))
        with patch.dict('sys.modules', {'lark_oapi':fake, 'lark_oapi.core.log':Mock(logger=logger)}), \
             patch('super_agent.lark_ws_runtime.LarkWSCommandBridge') as bridge:
            run_from_environment(self.env)
            fake.ws.Client.assert_called_once_with('app','synthetic-secret',event_handler=bridge.return_value.build_handler.return_value,
                      domain='https://open.larksuite.com',log_level=fake.LogLevel.ERROR,auto_reconnect=True)
            fake.ws.Client.return_value.start.assert_called_once()
        self.assertEqual(observed,[1]); self.assertEqual(logger.filters,[])
        self.assertEqual(logger.level,logging.WARNING)
        self.assertFalse(os.path.exists(self.env['LARK_COMMAND_INBOX_PATH']))

    def test_failure_is_sanitized_and_filter_restored(self):
        fake=Mock(); logger=logging.getLogger('synthetic-sdk-error')
        fake.ws.Client.side_effect=RuntimeError('synthetic-secret')
        with patch.dict('sys.modules', {'lark_oapi':fake,'lark_oapi.core.log':Mock(logger=logger)}), \
             patch('super_agent.lark_ws_runtime.LarkWSCommandBridge'):
            with self.assertRaises(CommandError) as caught: run_from_environment(self.env)
        self.assertNotIn('synthetic-secret',str(caught.exception)); self.assertEqual(logger.filters,[])

    def test_cli_does_not_print_exception_details(self):
        output=io.StringIO()
        with patch('super_agent.lark_ws_runtime.run_from_environment',side_effect=RuntimeError('synthetic-secret')), contextlib.redirect_stderr(output):
            self.assertEqual(main(),1)
        self.assertNotIn('synthetic-secret',output.getvalue())

    def test_official_client_wiring_without_connecting(self):
        try:
            from importlib.metadata import version
            if version('lark-oapi') != '1.7.5': self.skipTest('compatible SDK unavailable')
            import lark_oapi
        except ImportError:
            self.skipTest('optional SDK unavailable')
        with patch('lark_oapi.ws.Client.start') as start, \
             patch('requests.post',side_effect=AssertionError('network forbidden')), \
             patch('socket.socket.connect',side_effect=AssertionError('network forbidden')):
            run_from_environment(self.env)
            start.assert_called_once()
        self.assertFalse(os.path.exists(self.env['LARK_COMMAND_INBOX_PATH']))
