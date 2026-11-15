"""tools/log_query.py reads what super_agent.structured_log writes (docs/ops-log-centralization.md)."""
from datetime import datetime, timedelta, timezone
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import log_query   # noqa: E402
from super_agent.structured_log import StructuredLog   # noqa: E402

START = datetime(2026, 11, 14, 12, 0, 0, tzinfo=timezone.utc)


class Writer:
    """Real StructuredLog lines (both streams into one buffer, as `journalctl -o cat` merges them)."""
    def __init__(self):
        self.buffer = io.StringIO()
        self.time = START

    def log(self, component, run_id='run-1'):
        return StructuredLog(component, stdout=self.buffer, stderr=self.buffer, clock=lambda: self.time, run_id=run_id)

    def lines(self):
        return self.buffer.getvalue().splitlines()


class QueryTests(unittest.TestCase):
    def setUp(self):
        self.w = Writer()
        planning, hermes = self.w.log('athena_planning_entry'), self.w.log('hermes_service', run_id='run-h')
        planning.emit('entry_start', mode='serve')
        planning.emit('status_written', hub_online=True)
        self.w.time += timedelta(seconds=30)
        hermes.bind('cmd-1').emit('delivery_item', outcome='accepted')
        hermes.emit('config_invalid', level='error', code='config_invalid', error_type='ValueError')

    def test_filters(self):
        lines = self.w.lines()
        self.assertEqual([r['event'] for r in log_query.query(lines, component='hermes_service')], ['delivery_item', 'config_invalid'])
        self.assertEqual([r['event'] for r in log_query.query(lines, level='error')], ['config_invalid'])
        self.assertEqual([r['event'] for r in log_query.query(lines, correlation_id='cmd-1')], ['delivery_item'])
        self.assertEqual([r['event'] for r in log_query.query(lines, since=START + timedelta(seconds=10))],
                         ['delivery_item', 'config_invalid'])
        self.assertEqual([r['event'] for r in log_query.query(lines, code='config_invalid')], ['config_invalid'])

    def test_journal_json_export_is_read_from_message(self):
        exported = [json.dumps({'__CURSOR': 'c%d' % i, 'MESSAGE': line, '_SYSTEMD_UNIT': 'x.service'})
                    for i, line in enumerate(self.w.lines())]
        self.assertEqual(len(list(log_query.query(exported))), 4)

    def test_lines_outside_the_vocabulary_are_never_printed(self):
        lines = self.w.lines() + ['free text with a secret token=abc', '{"ts":"x"}',
                                 json.dumps({'ts': '2026-11-14T12:00:00.000Z', 'level': 'info', 'component': 'x', 'run_id': 'r',
                                             'event': 'status_written', 'message': 'smuggled text'})]
        printed = [json.dumps(r) for r in log_query.query(lines)]
        self.assertFalse(any('secret' in p or 'smuggled' in p for p in printed))
        self.assertEqual(log_query.summary(lines)['lines'], {'structured': 4, 'other': 1, 'malformed': 2})


class SummaryTests(unittest.TestCase):
    def test_a_quiet_healthy_hour_has_no_anomaly(self):
        w = Writer()
        log = w.log('athena_planning_entry')
        log.emit('entry_start', mode='serve')
        for _ in range(120):
            log.emit('status_written', hub_online=True)
            w.time += timedelta(seconds=30)
        result = log_query.summary(w.lines(), now=w.time)
        self.assertEqual(result['anomalies'], [])
        self.assertEqual(result['components']['athena_planning_entry']['events']['status_written'], 120)

    def test_each_kind_of_anomaly(self):
        w = Writer()
        for run in range(6):   # six processes: five restarts
            w.log('hermes_service', run_id='run-%d' % run).emit('service_start', mode='listen')
        planning = w.log('athena_planning_entry')
        planning.emit('status_written', hub_online=False)
        w.time += timedelta(minutes=10)
        planning.emit('status_written', hub_online=True)
        planning.emit('entry_unavailable', level='error', code='control_invalid', error_type='ValueError')
        lines = w.lines() + ['ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason=hold', 'RESOURCE_QUEUE_BLOCKED', 'RESOURCE_QUEUE_IDLE', '{bad']
        kinds = {a['kind'] for a in log_query.summary(lines, now=w.time + timedelta(minutes=30))['anomalies']}
        self.assertEqual(kinds, {'error_event', 'frequent_restarts', 'status_gap', 'status_stale', 'hub_offline',
                                 'trouble_marker', 'malformed_structured_lines'})
        markers = log_query.summary(lines)['markers']
        self.assertEqual(markers, {'ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason=hold': 1, 'RESOURCE_QUEUE_BLOCKED': 1,
                                   'RESOURCE_QUEUE_IDLE': 1})

    def test_command_line_exit_codes(self):
        w = Writer()
        w.log('athena_planning_entry').emit('status_written', hub_online=True)
        with tempfile.NamedTemporaryFile('w', suffix='.jsonl', delete=False) as handle:
            handle.write('\n'.join(w.lines()) + '\n')
        self.addCleanup(Path(handle.name).unlink)
        out = io.StringIO()
        sys_stdout, sys.stdout = sys.stdout, out
        try:
            self.assertEqual(log_query.main(['summary', handle.name, '--now', '2026-11-14T12:01:00Z']), 0)
            self.assertEqual(log_query.main(['summary', handle.name, '--now', '2026-11-14T13:00:00Z']), 1)   # stale by then
            self.assertEqual(log_query.main(['query', handle.name, '--count']), 0)
            self.assertEqual(log_query.main(['summary', '/nonexistent/file']), 2)
        finally:
            sys.stdout = sys_stdout
        self.assertIn('\n1\n', out.getvalue())


def line(**changes):
    value = {'ts': '2026-11-14T12:00:00.000Z', 'level': 'info', 'component': 'hermes_service', 'run_id': 'run-1',
             'event': 'delivery_item'}
    value.update(changes)
    return json.dumps(value)


class ProducerRuleTests(unittest.TestCase):
    """Only what StructuredLog.emit could have written is accepted; anything else is malformed, never printed, never a crash."""

    def test_values_emit_would_redact_are_refused_and_never_printed(self):
        bad = {
            'spaces': line(outcome='hello world'), 'credential-like': line(outcome='token-abc123'),
            'secret prefix': line(state='ghp_abcdef'), 'non-ascii': line(outcome='déjà'), 'long': line(outcome='a' * 129),
            'float': line(count=1.5), 'huge int': line(count=2 ** 60), 'list value': line(outcome=['a']),
            'object value': line(outcome={'a': 'b'}), 'null value': line(count=None),
            'correlation secret': line(correlation_id='sk-12345'), 'correlation spaces': line(correlation_id='a b'),
            'component': line(component='Hermes Service'), 'run id': line(run_id='run 1'),
            'run id secret': line(run_id='bearer-x'), 'ts without millis': line(ts='2026-11-14T12:00:00Z'),
            'ts not a date': line(ts='2026-13-40T12:00:00.000Z'),
            'ts with microseconds': line(ts='2026-11-14T12:00:00.000000Z'), 'ts one digit': line(ts='2026-11-14T12:00:00.1Z'),
            'duplicate level': line(level='error')[:-1] + ', "level": "info"}',
        }
        lines = list(bad.values()) + ['{"ts": 1}']
        printed = [json.dumps(item) for item in log_query.query(lines)]
        self.assertEqual(printed, [])
        self.assertEqual(log_query.summary(lines, expect_heartbeat=())['lines'], {'malformed': len(lines)})

    def test_error_type_must_be_text_and_mixed_types_cannot_reach_the_summary(self):
        mixed = [line(level='error', error_type=5), line(level='error', error_type=True), line(level='error', error_type=None),
                 line(level='error', error_type='ValueError'), line(level='error', error_type='<redacted>'),
                 line(level='error', error_type=['x'])]
        result = log_query.summary(mixed, expect_heartbeat=())
        self.assertEqual(result['lines'], {'structured': 2, 'malformed': 4})
        self.assertEqual([a['error_type'] for a in result['anomalies'] if a['kind'] == 'error_event'], ['<redacted>', 'ValueError'])   # sorted, no TypeError
        self.assertEqual([r['error_type'] for r in log_query.query(mixed)], ['ValueError', '<redacted>'])

    def test_the_sort_does_not_depend_on_the_types_check_record_allows(self):
        """Even if a reader were given a non-text error_type, the summary sorts by text and does not crash."""
        from unittest import mock
        records = [('structured', {'_time': START, 'ts': 'x', 'level': 'error', 'component': 'c', 'run_id': 'r', 'event': 'service_error',
                                   'error_type': 5}),
                   ('structured', {'_time': START, 'ts': 'x', 'level': 'error', 'component': 'c', 'run_id': 'r', 'event': 'service_error',
                                   'error_type': 'ValueError'})]
        with mock.patch.object(log_query, 'records', lambda lines: iter(records)):
            result = log_query.summary([], expect_heartbeat=())
        self.assertEqual(len(result['anomalies']), 2)

    def test_the_command_line_survives_mixed_error_types(self):
        with tempfile.NamedTemporaryFile('w', suffix='.jsonl', delete=False) as handle:
            handle.write('\n'.join([line(level='error', error_type=5), line(level='error', error_type='ValueError')]) + '\n')
        self.addCleanup(Path(handle.name).unlink)
        stdout, sys.stdout = sys.stdout, io.StringIO()
        try:
            self.assertEqual(log_query.main(['summary', handle.name, '--no-expected-heartbeat']), 1)   # an anomaly, not a crash
            self.assertEqual(log_query.main(['query', handle.name, '--count']), 0)
        finally:
            sys.stdout = stdout

    def test_values_of_any_type_never_crash(self):
        weird = [line(level=['info']), line(event={'x': 1}), line(code=['ok']), line(code={'a': 1}), line(component=5),
                 line(ts=5), line(run_id=[]), line(level=None), line(event=True), '[1, 2]', 'null', '{"a": NaN}',
                 '{"a": 1, "a": 2}', '{' * 1 + '"x":' + '[' * 50000 + ']' * 50000 + '}', '{"x": ' + '[' * 100000,
                 json.dumps({'__CURSOR': 'c', 'MESSAGE': [104, 105]}), json.dumps({'__CURSOR': 'c', 'MESSAGE': 5}),
                 json.dumps({'__CURSOR': 'c', 'MESSAGE': line(level=['x']), '_SYSTEMD_UNIT': ['x']}),
                 json.dumps({'__CURSOR': 'c', 'MESSAGE': '{broken', '_SYSTEMD_UNIT': 'x.service'})]
        result = log_query.summary(weird, expect_heartbeat=())
        self.assertEqual(sum(result['lines'].values()), len(weird))
        self.assertNotIn('structured', result['lines'])
        self.assertEqual(list(log_query.query(weird)), [])

    def test_everything_emit_writes_is_accepted_including_redactions(self):
        w = Writer()
        log = w.log('hermes_service').bind('cmd-1')
        log.emit('delivery_item', outcome='hello world', count=2 ** 60, state='token-x', accepted=True, conflict=3)
        (record,) = log_query.query(w.lines())
        self.assertEqual((record['outcome'], record['count'], record['state'], record['accepted'], record['conflict']),
                         ('<redacted>', '<redacted>', '<redacted>', True, 3))

    def test_undecodable_standard_input_is_not_an_error(self):
        w = Writer()
        w.log('athena_planning_entry').emit('status_written', hub_online=True)
        data = ('\n'.join(w.lines()) + '\n').encode() + b'\xff\xfe broken bytes\n'
        stdin, stdout = sys.stdin, sys.stdout
        sys.stdin = io.TextIOWrapper(io.BytesIO(data))
        sys.stdout = io.StringIO()
        try:
            self.assertEqual(log_query.main(['summary', '--now', '2026-11-14T12:00:30Z', '--json']), 0)
            self.assertEqual(json.loads(sys.stdout.getvalue())['lines'], {'structured': 1, 'other': 1})
        finally:
            sys.stdin, sys.stdout = stdin, stdout


class HeartbeatTests(unittest.TestCase):
    def two(self, stop_after):
        """Two components heartbeat every 30 s for 10 minutes; `stop_after` stops after 2 minutes."""
        w = Writer()
        logs = {name: w.log(name, run_id='run-' + name) for name in ('athena_planning_entry', 'other_entry')}
        for tick in range(20):
            for name, log in logs.items():
                if not (name == stop_after and tick >= 4):
                    log.emit('status_written', hub_online=name != 'other_entry' or tick != 0)
            w.time += timedelta(seconds=30)
        return w

    def anomalies(self, lines, **kwargs):
        return [(a['kind'], a['component']) for a in log_query.summary(lines, **kwargs)['anomalies']]

    def test_heartbeats_are_judged_per_component(self):
        w = self.two(stop_after='other_entry')
        found = self.anomalies(w.lines(), expect_heartbeat=('athena_planning_entry', 'other_entry'))
        self.assertIn(('status_stale', 'other_entry'), found)   # the newest line is planning's: other is 8 minutes behind
        self.assertNotIn(('status_stale', 'athena_planning_entry'), found)
        self.assertIn(('hub_offline', 'other_entry'), found)
        self.assertNotIn(('hub_offline', 'athena_planning_entry'), found)
        components = log_query.summary(w.lines())['components']
        self.assertEqual((components['athena_planning_entry']['heartbeats'], components['other_entry']['heartbeats']), (20, 4))

    def test_an_expected_component_with_no_heartbeat_is_stale(self):
        w = Writer()
        w.log('hermes_service').emit('service_start', mode='listen')
        result = log_query.summary(w.lines())
        self.assertEqual(result['anomalies'], [{'kind': 'status_stale', 'component': 'athena_planning_entry',
                                                'seconds_since_last': None, 'reason': 'no_heartbeat'}])
        self.assertEqual(log_query.summary(w.lines(), expect_heartbeat=())['anomalies'], [])
        self.assertIn(('status_stale', 'custom_entry'), self.anomalies(w.lines(), expect_heartbeat=('custom_entry',)))

    def test_without_now_the_newest_line_is_the_reference(self):
        w = Writer()
        planning, hermes = w.log('athena_planning_entry'), w.log('hermes_service')
        planning.emit('status_written', hub_online=True)
        w.time += timedelta(minutes=5)
        hermes.emit('delivery_done', count=1)   # other components keep logging; the planning heartbeat stopped
        self.assertIn(('status_stale', 'athena_planning_entry'), self.anomalies(w.lines()))

    def test_command_line_heartbeat_options(self):
        w = Writer()
        w.log('hermes_service').emit('service_start', mode='listen')
        with tempfile.NamedTemporaryFile('w', suffix='.jsonl', delete=False) as handle:
            handle.write('\n'.join(w.lines()) + '\n')
        self.addCleanup(Path(handle.name).unlink)
        stdout, sys.stdout = sys.stdout, io.StringIO()
        try:
            self.assertEqual(log_query.main(['summary', handle.name]), 1)   # the planning entry is expected by default
            self.assertEqual(log_query.main(['summary', handle.name, '--no-expected-heartbeat']), 0)
            self.assertEqual(log_query.main(['summary', handle.name, '--expect-heartbeat', 'hermes_service']), 1)
            self.assertEqual(log_query.main(['summary', handle.name, '--expect-heartbeat', 'Not A Name']), 2)
            self.assertEqual(log_query.main(['summary', handle.name, '--max-restarts', '-1']), 2)
        finally:
            sys.stdout = stdout


if __name__ == '__main__':
    unittest.main()
