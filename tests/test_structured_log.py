"""Structured logging (docs/structured-logging.md): parseable lines, fixed vocabulary, no text or credentials, off by default."""
import ast
import contextlib
import re
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest import mock

from super_agent import athena_planning_entry as athena
from super_agent import hermes_service
from super_agent import structured_log as slog
from super_agent.command_delivery import deliver_pending
from super_agent.command_inbox import CommandError, CommandInbox, CommandSelectionError, Source, VerifiedIntent
from super_agent.lark_ws_commands import LarkWSCommandBridge
from super_agent.structured_log import NullLog, StructuredLog, error_fields

ROOT = Path(__file__).resolve().parent.parent
HOLD = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False, 'listen_lark': False, 'hub_url': 'http://127.0.0.1:3350'}


def write_control(root, document):
    path = Path(root) / 'control.json'
    path.write_text(json.dumps(document), encoding='utf-8')
    path.chmod(0o600)


NOW = datetime(2026, 11, 13, 1, 2, 3, 456000, tzinfo=timezone.utc)
SECRET = 'ghp_SUPERSECRETTOKEN0123456789 and a message body 开发本地 Agent'
OWNER = Source('tenant', 'app', 'chat', 'actor')


class Recorder(io.StringIO):
    def __init__(self):
        super().__init__()
        self.flushes = 0

    def flush(self):
        self.flushes += 1
        super().flush()


def make_log(**options):
    out, err = Recorder(), Recorder()
    return StructuredLog('unit', stdout=out, stderr=err, clock=lambda: NOW, run_id='run-1', **options), out, err


def parsed(stream_text):
    lines = [line for line in stream_text.splitlines() if line.strip()]
    return [json.loads(line) for line in lines]


class LineFormatTests(unittest.TestCase):
    def test_a_line_is_one_parseable_object_with_the_required_keys(self):
        log, out, err = make_log()
        log.emit('service_start', mode='check')
        (record,) = parsed(out.getvalue())
        self.assertEqual(record, {'ts': '2026-11-13T01:02:03.456Z', 'level': 'info', 'component': 'unit', 'run_id': 'run-1',
                                  'event': 'service_start', 'mode': 'check'})
        self.assertEqual(err.getvalue(), '')
        self.assertEqual(out.getvalue().count('\n'), 1)

    def test_info_goes_to_stdout_and_warning_and_error_to_stderr_and_every_line_is_flushed(self):
        log, out, err = make_log()
        log.emit('service_start')
        log.emit('service_exit', level='warning', exit_code=1)
        log.emit('service_error', level='error', code='unexpected', error_type='ValueError')
        self.assertEqual([r['event'] for r in parsed(out.getvalue())], ['service_start'])
        self.assertEqual([r['event'] for r in parsed(err.getvalue())], ['service_exit', 'service_error'])
        self.assertEqual((out.flushes, err.flushes), (1, 2))

    def test_the_run_id_is_stable_and_the_correlation_id_is_bound_per_operation(self):
        log, out, _ = make_log()
        log.bind('command-abc').emit('delivery_item', outcome='accepted')
        log.emit('delivery_done', count=1)
        first, second = parsed(out.getvalue())
        self.assertEqual((first['run_id'], first['correlation_id']), ('run-1', 'command-abc'))
        self.assertEqual(second['run_id'], 'run-1')
        self.assertNotIn('correlation_id', second)

    def test_each_process_gets_its_own_run_id(self):
        self.assertNotEqual(StructuredLog('unit').run_id, StructuredLog('unit').run_id)

    def test_output_is_ascii_even_for_odd_input(self):
        log, out, _ = make_log()
        log.emit('config_valid', state='开发')   # redacted, and the line stays plain ASCII
        out.getvalue().encode('ascii')


class VocabularyTests(unittest.TestCase):
    def test_unknown_event_code_level_and_field_are_refused_and_write_nothing(self):
        log, out, err = make_log()
        for call in (lambda: log.emit('free_text_event'), lambda: log.emit('service_start', level='debug'),
                     lambda: log.emit('service_start', code='because it broke'), lambda: log.emit('service_start', text='body'),
                     lambda: log.emit('service_start', message='boom'), lambda: log.emit('service_start', token='x')):
            with self.assertRaises(ValueError):
                call()
        self.assertEqual((out.getvalue(), err.getvalue()), ('', ''))

    def test_values_that_are_not_plain_identifiers_are_redacted(self):
        log, out, _ = make_log()
        samples = {'state': ['has space', '开发本地 Agent', 'x' * 129, '', 'line\nbreak', 'Bearer abc', 'ghp_abc123', 'my-token-value',
                             'sk-abc', 'api_key', 'password1', 'cli_a1b2', 'Authorization'],
                   'outcome': ['body text with spaces']}
        for key, values in samples.items():
            for value in values:
                log.emit('delivery_item', **{key: value})
        for record in parsed(out.getvalue()):
            self.assertEqual(record.get('state', record.get('outcome')), '<redacted>')

    def test_identifier_like_booleans_and_integers_pass_through(self):
        log, out, _ = make_log()
        log.emit('delivery_done', count=3, accepted=2, not_retried=1)
        log.emit('status_written', hub_online=False)
        log.emit('delivery_item', outcome='accepted', command_id='0123abcd-ef:4.5_x')
        first, second, third = parsed(out.getvalue())
        self.assertEqual((first['count'], first['accepted'], first['not_retried']), (3, 2, 1))
        self.assertIs(second['hub_online'], False)
        self.assertEqual((third['outcome'], third['command_id']), ('accepted', '0123abcd-ef:4.5_x'))

    def test_floats_none_huge_integers_and_objects_are_redacted(self):
        log, out, _ = make_log()
        for value in (1.5, None, 2 ** 80, ['a'], {'a': 1}, b'bytes'):
            log.emit('delivery_done', count=value)
        self.assertEqual({record['count'] for record in parsed(out.getvalue())}, {'<redacted>'})

    def test_a_correlation_id_must_be_a_short_identifier_and_not_look_like_a_secret(self):
        log, _, _ = make_log()
        for bad in ('has space', '', 'x' * 129, 'ghp_secret', 'my-token', '开发'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                log.bind(bad)
        with self.assertRaises(ValueError):
            StructuredLog('Not A Name')

    def test_every_field_key_event_and_code_is_a_plain_name(self):
        for name in slog.EVENTS | slog.CODES | slog.FIELD_KEYS:
            self.assertRegex(name, r'^[a-z][a-z0-9_]{0,47}$')
        for key in slog.FIELD_KEYS:
            self.assertNotIn(key, ('text', 'message', 'body', 'content', 'secret', 'token', 'password', 'traceback', 'stderr'))


class ExceptionTests(unittest.TestCase):
    def test_an_exception_is_logged_by_class_and_fixed_code_never_by_message(self):
        cases = [(CommandSelectionError('1 ' + SECRET), 'selection_rejected'), (CommandError(SECRET), 'command_error'),
                 (sqlite3.OperationalError(SECRET), 'database_error'), (PermissionError(SECRET), 'io_error'),
                 (KeyboardInterrupt(), 'interrupted'), (RuntimeError(SECRET), 'unexpected'), (ValueError(SECRET), 'unexpected')]
        for error, code in cases:
            fields = error_fields(error)
            self.assertEqual(fields, {'error_type': type(error).__name__, 'code': code})
            log, out, err = make_log()
            log.emit('service_error', level='error', **fields)
            self.assertNotIn('ghp_', err.getvalue())
            self.assertNotIn('message body', err.getvalue())
            self.assertIn(code, [r['code'] for r in parsed(err.getvalue())])

    def test_a_hostile_exception_class_name_is_not_trusted(self):
        weird = type('Bad Name With Spaces ghp_x', (Exception,), {})
        self.assertEqual(error_fields(weird(SECRET))['error_type'], 'Exception')


class NullLogTests(unittest.TestCase):
    def test_the_default_writes_nothing_and_accepts_anything(self):
        log = NullLog()
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertIsNone(log.emit('anything'))
            self.assertIs(log.bind('x'), log)
        self.assertEqual((out.getvalue(), err.getvalue(), log.enabled), ('', '', False))


class CallSiteTests(unittest.TestCase):
    """Every emit() in the shipped code uses only the fixed vocabulary, so no call site can add text."""

    def test_every_emit_call_uses_literal_events_codes_and_allowed_fields(self):
        found = 0
        for path in sorted((ROOT / 'super_agent').glob('*.py')):
            if path.name == 'structured_log.py':
                continue
            for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
                if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'emit'):
                    continue
                if not re.match(r'^(log|self\.log|log\.bind\(.*\))$', ast.unparse(node.func.value)):
                    continue   # some other object's emit (for example an event transport), not the logger
                found += 1
                where = '%s:%d' % (path.name, node.lineno)
                self.assertTrue(node.args and isinstance(node.args[0], ast.Constant) and node.args[0].value in slog.EVENTS, where)
                for keyword in node.keywords:
                    if keyword.arg is None:   # **error_fields(...) or **dict(error_fields(...), code=...)
                        self.assertIn('error_fields', ast.unparse(keyword.value), where)
                        continue
                    self.assertIn(keyword.arg, slog.FIELD_KEYS | {'level', 'code'}, where)
                    if keyword.arg == 'code':
                        self.assertTrue(isinstance(keyword.value, ast.Constant) and keyword.value.value in slog.CODES
                                        or isinstance(keyword.value, ast.IfExp), where)
        self.assertGreater(found, 15)


# ---- the services --------------------------------------------------------------------------------------------------
class ServiceBase(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        os.chmod(self.root, 0o700)
        self.inbox_path = self.root / 'command-inbox.sqlite'

    def receive(self, message):
        class Pass:
            def verify(self, envelope):
                return envelope
        inbox = CommandInbox(self.inbox_path, verifier=Pass(), allowed_sources=[OWNER])
        try:
            return inbox.receive(VerifiedIntent(OWNER, message, 'a private message body ' + message)).command_id
        finally:
            inbox.close()

    def hermes(self, arguments, *, config_error=None, deliver_error=None, control=None):
        """Run hermes_service.main. A hand-off mode gets a control directory with a RUN authorization naming its --command-id
        values (or `control`, a document to write instead) and the code gate on (docs/hermes-delivery-hold.md)."""
        from types import SimpleNamespace
        from run_control import authorize, write_control
        config = SimpleNamespace(inbox_path=self.inbox_path, allowed_sources=[OWNER])
        if arguments and arguments[0] in ('deliver-once', 'recover-delivery'):
            directory = self.root / 'control'
            directory.mkdir(mode=0o700, exist_ok=True)
            ids = [arguments[i + 1] for i, part in enumerate(arguments[:-1]) if part == '--command-id']
            if control is None:
                authorize(directory, ids or ['none-selected'], [OWNER])
            else:
                write_control(directory, control)
            arguments = [arguments[0], '--control-dir', str(directory), *arguments[1:]]
        out, err = io.StringIO(), io.StringIO()
        load = mock.patch.object(hermes_service, 'load_config', side_effect=config_error) if config_error else \
            mock.patch.object(hermes_service, 'load_config', return_value={})
        extra = [mock.patch.object(hermes_service, 'deliver_pending', side_effect=deliver_error)] if deliver_error else []
        with load, mock.patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                mock.patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', True), \
                contextlib.ExitStack() as stack, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            for patcher in extra:
                stack.enter_context(patcher)
            code = hermes_service.main(['--runtime-dir', str(self.root), '--enable-listener', *arguments]
                                       if arguments and arguments[0] not in ('check', 'listen', 'deliver-once', 'recover-delivery')
                                       else [arguments[0], '--runtime-dir', str(self.root), '--enable-listener', *arguments[1:]])
        return code, out.getvalue(), err.getvalue()


class HermesLoggingTests(ServiceBase):
    def json_lines(self, text):
        return [json.loads(line) for line in text.splitlines() if line.startswith('{')]

    def test_without_the_flag_the_output_is_exactly_what_it_was(self):
        command_id = self.receive('m1')
        self.assertEqual(self.hermes(['check']), (0, 'configuration_valid; no_connection_started\n', ''))
        self.assertEqual(self.hermes(['deliver-once', '--enable-delivery', '--command-id', command_id]), (0, 'delivery_completed=1\n', ''))
        code, out, err = self.hermes(['deliver-once', '--enable-delivery', '--command-id', command_id])
        self.assertEqual((code, out), (1, ''))
        self.assertEqual(err.count('\n'), 1)
        self.assertNotIn('{', out + err)

    def test_a_held_hand_off_is_logged_with_its_reason_and_nothing_else(self):
        from run_control import HOLD
        command_id = self.receive('m1')
        code, out, err = self.hermes(['deliver-once', '--enable-delivery', '--structured-log', '--command-id', command_id],
                                     control=HOLD)
        self.assertEqual(code, 1)
        held = next(e for e in self.json_lines(err) if e['event'] == 'delivery_held')
        self.assertEqual((held['state'], held['code'], held['requested'], held['level']), ('hold', 'disabled', 1, 'warning'))
        self.assertNotIn('delivery_item', out + err)
        self.assertIn('Hand-off held (hold); nothing was claimed or delivered.', err)

    def test_check_with_the_flag_logs_start_valid_and_exit(self):
        code, out, err = self.hermes(['check', '--structured-log'])
        self.assertEqual((code, err), (0, ''))
        events = self.json_lines(out)
        self.assertEqual([e['event'] for e in events], ['service_start', 'config_valid', 'service_exit'])
        self.assertEqual(events[-1]['exit_code'], 0)
        self.assertEqual(len({e['run_id'] for e in events}), 1)
        self.assertIn('configuration_valid; no_connection_started', out)   # the legacy line is still there

    def test_delivery_logs_one_item_per_command_with_the_command_id_as_correlation(self):
        ids = [self.receive('m%d' % n) for n in range(3)]
        code, out, _ = self.hermes(['deliver-once', '--enable-delivery', '--structured-log'] + [p for i in ids[:2] for p in ('--command-id', i)])
        self.assertEqual(code, 0)
        events = self.json_lines(out)
        items = [e for e in events if e['event'] == 'delivery_item']
        self.assertEqual([(e['correlation_id'], e['outcome']) for e in items], [(i, 'accepted') for i in ids[:2]])
        done = next(e for e in events if e['event'] == 'delivery_done')
        self.assertEqual((done['count'], done['accepted'], done['not_retried']), (2, 2, 0))
        self.assertNotIn('private message body', out)

    def test_a_rejected_selection_is_visible_without_the_error_text(self):
        command_id = self.receive('m1')
        self.hermes(['deliver-once', '--enable-delivery', '--command-id', command_id])
        code, out, err = self.hermes(['deliver-once', '--enable-delivery', '--structured-log', '--command-id', command_id])
        self.assertEqual(code, 1)
        error = next(e for e in self.json_lines(err) if e['event'] == 'service_error')
        self.assertEqual((error['code'], error['error_type'], error['requested'], error['level']),
                         ('selection_rejected', 'CommandSelectionError', 1, 'error'))
        self.assertNotIn('not pending', ''.join(line for line in err.splitlines() if line.startswith('{')))
        self.assertIn('Command selection rejected:', err)
        self.assertEqual([e['event'] for e in self.json_lines(out)], ['service_start'])
        exit_line = self.json_lines(err)[-1]   # a non-zero exit is a warning, so it goes to stderr with the error
        self.assertEqual((exit_line['event'], exit_line['exit_code'], exit_line['level']), ('service_exit', 1, 'warning'))

    def test_an_unexpected_exception_is_visible_by_type_and_code_but_its_message_is_not_logged(self):
        command_id = self.receive('m1')
        code, out, err = self.hermes(['deliver-once', '--enable-delivery', '--structured-log', '--command-id', command_id],
                                     deliver_error=sqlite3.OperationalError(SECRET))
        self.assertEqual(code, 1)
        error = next(e for e in self.json_lines(err) if e['event'] == 'service_error')
        self.assertEqual((error['error_type'], error['code']), ('OperationalError', 'database_error'))
        self.assertNotIn('ghp_', out + err)
        self.assertNotIn('message body', out + err)
        self.assertIn('Hermes operation unavailable', err)

    def test_an_invalid_configuration_is_logged_as_config_invalid_then_the_error_then_the_exit(self):
        code, out, err = self.hermes(['check', '--structured-log'], config_error=CommandError('private configuration file required ' + SECRET))
        self.assertEqual(code, 1)
        events = self.json_lines(err)
        self.assertEqual([e['event'] for e in events], ['config_invalid', 'service_error', 'service_exit'])
        self.assertEqual({e['code'] for e in events[:2]}, {'command_error'})
        self.assertNotIn('ghp_', err)
        self.assertEqual([e['event'] for e in self.json_lines(out)], ['service_start'])

    def test_every_stdout_and_stderr_line_that_looks_structured_parses(self):
        command_id = self.receive('m1')
        for arguments in (['check', '--structured-log'], ['deliver-once', '--enable-delivery', '--structured-log', '--command-id', command_id],
                          ['deliver-once', '--enable-delivery', '--structured-log', '--command-id', command_id]):
            _, out, err = self.hermes(arguments)
            for line in (out + err).splitlines():
                if line.startswith('{'):
                    record = json.loads(line)
                    self.assertTrue({'ts', 'level', 'component', 'run_id', 'event'} <= set(record))

    def test_recover_delivery_is_logged_too(self):
        ids = [self.receive('m%d' % n) for n in range(2)]
        # put one command into the claimed state the way an interrupted delivery leaves it
        with contextlib.closing(sqlite3.connect(self.inbox_path)) as db, db:
            db.execute("UPDATE command_intents SET state='claimed' WHERE command_id=?", (ids[0],))
        code, out, _ = self.hermes(['recover-delivery', '--enable-delivery', '--structured-log', '--command-id', ids[0]])
        self.assertEqual(code, 0)
        events = self.json_lines(out)
        self.assertEqual([(e['event'], e.get('correlation_id'), e.get('outcome')) for e in events if e['event'] == 'recovery_item'],
                         [('recovery_item', ids[0], 'accepted')])
        self.assertEqual(next(e for e in events if e['event'] == 'recovery_done')['accepted'], 1)


class AthenaLoggingTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.control = Path(self.tmp.name)
        os.chmod(self.control, 0o700)
        write_control(self.control, HOLD)

    def main(self, *arguments):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch('sys.argv', ['athena-planning', '--control-dir', str(self.control), *arguments]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = athena.main()
        return code, out.getvalue(), err.getvalue()

    def test_without_the_flag_the_output_is_unchanged(self):
        self.assertEqual(self.main(), (0, 'ATHENA_PLANNING_HOLD_CONFIG_VALID\n', ''))
        (self.control / 'control.json').unlink()
        self.assertEqual(self.main(), (1, '', 'ATHENA_PLANNING_ENTRY_UNAVAILABLE\n'))

    def test_check_with_the_flag(self):
        code, out, err = self.main('--structured-log')
        self.assertEqual((code, err), (0, ''))
        events = [json.loads(line) for line in out.splitlines() if line.startswith('{')]
        self.assertEqual([e['event'] for e in events], ['entry_start', 'config_valid'])
        self.assertEqual(events[1]['state'], 'hold')

    def test_an_invalid_control_is_one_error_line_with_a_fixed_code(self):
        (self.control / 'control.json').write_text('{' + SECRET)
        (self.control / 'control.json').chmod(0o600)
        code, out, err = self.main('--structured-log')
        self.assertEqual(code, 1)
        errors = [json.loads(line) for line in err.splitlines() if line.startswith('{')]
        self.assertEqual([(e['event'], e['code']) for e in errors], [('entry_unavailable', 'control_invalid')])
        self.assertNotIn('ghp_', out + err)
        self.assertIn('ATHENA_PLANNING_ENTRY_UNAVAILABLE', err)

    def test_the_serving_loop_logs_ready_and_each_status_write(self):
        log, out, _ = make_log()
        stop = threading.Event()
        statuses = []

        def probe():
            statuses.append(1)
            if len(statuses) == 2:
                stop.set()
            return len(statuses) == 1
        with contextlib.redirect_stdout(io.StringIO()):
            athena.run(self.control, stop, probe=probe, interval=0.01, log=log)
        events = parsed(out.getvalue())
        self.assertEqual([e['event'] for e in events], ['entry_ready', 'status_written', 'status_written'])
        self.assertEqual([e.get('hub_online') for e in events[1:]], [True, False])


class ListenerLoggingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, 'inbox.sqlite')

    def dispatch(self, data, log):
        try:
            from importlib.metadata import version
            if version('lark-oapi') != '1.7.5':
                self.skipTest('compatible SDK unavailable')
        except Exception:
            self.skipTest('optional SDK unavailable')
        bridge = LarkWSCommandBridge(self.path, app_id='app', tenant_key='tenant', bot_open_id='bot',
                                     allowed_sources=[Source('tenant', 'app', 'chat', 'human')], log=log)
        handler = bridge.build_handler()
        try:
            handler._do_without_validation(json.dumps(data).encode())
        except Exception:
            pass   # the SDK seam may re-raise the constant rejection; the log is what is under test

    @staticmethod
    def event(sender='human', text='the private words 开发'):
        return {'schema': '2.0', 'header': {'app_id': 'app', 'tenant_key': 'tenant', 'event_type': 'im.message.receive_v1', 'event_id': 'e1'},
                'event': {'sender': {'sender_type': 'user', 'tenant_key': 'tenant', 'sender_id': {'open_id': sender}},
                          'message': {'chat_type': 'p2p', 'message_type': 'text', 'chat_id': 'chat', 'message_id': 'msg-1',
                                      'content': json.dumps({'text': text})}}}

    def test_an_accepted_event_logs_the_command_id_and_no_text(self):
        log, out, err = make_log()
        self.dispatch(self.event(), log)
        (record,) = parsed(out.getvalue())
        with contextlib.closing(sqlite3.connect(self.path)) as db:
            command_id = db.execute('SELECT command_id FROM command_intents').fetchone()[0]
        self.assertEqual((record['event'], record['correlation_id']), ('event_accepted', command_id))
        self.assertNotIn('private words', out.getvalue() + err.getvalue())

    def test_a_rejected_event_logs_a_constant_code_and_no_payload(self):
        log, out, err = make_log()
        self.dispatch(self.event(sender='stranger', text=SECRET), log)
        (record,) = parsed(err.getvalue())
        self.assertEqual((record['event'], record['code'], record['level']), ('event_rejected', 'event_rejected', 'warning'))
        self.assertNotIn('stranger', err.getvalue() + out.getvalue())
        self.assertNotIn('ghp_', err.getvalue())

    def test_without_a_log_the_bridge_behaves_as_before(self):
        self.dispatch(self.event(), None)
        with contextlib.closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM command_intents').fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
