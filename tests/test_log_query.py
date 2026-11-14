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


if __name__ == '__main__':
    unittest.main()
