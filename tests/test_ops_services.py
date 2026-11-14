"""Service units and the read-only health check (docs/ops-systemd-health.md). Nothing is installed or started."""
import configparser
import fcntl
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import check_services as health   # noqa: E402

UNITS = sorted((ROOT / 'deploy' / 'systemd').glob('*.service')) + [ROOT / 'deploy' / 'athena-resource-review.service']


def parse_unit(path):
    parser = configparser.ConfigParser(strict=False, interpolation=None, delimiters=('=',))
    parser.optionxform = str
    parser.read_string(path.read_text(encoding='utf-8'))
    return parser


class UnitFileTests(unittest.TestCase):
    def test_the_five_units_exist(self):
        self.assertEqual(sorted(p.name for p in UNITS), sorted(['athena-hub.service', 'athena-planning.service',
                         'hermes-listener.service', 'heracles-receiver.service', 'athena-resource-review.service']))

    def test_every_unit_has_the_restart_policy_and_hardening(self):
        for path in UNITS:
            with self.subTest(unit=path.name):
                unit = parse_unit(path)
                self.assertEqual(set(unit.sections()), {'Unit', 'Service', 'Install'})
                service = unit['Service']
                self.assertEqual(service['Restart'], 'on-failure')
                self.assertTrue(10 <= int(service['RestartSec']) <= 60)
                self.assertEqual((unit['Unit']['StartLimitIntervalSec'], unit['Unit']['StartLimitBurst']), ('600', '5'))
                for key, value in (('NoNewPrivileges', 'true'), ('PrivateTmp', 'true'), ('ProtectSystem', 'strict'),
                                   ('UMask', '0077'), ('TimeoutStopSec', '30')):
                    self.assertEqual(service[key], value, key)
                self.assertTrue(service['ExecStart'].startswith('/'))
                self.assertTrue(service['ReadWritePaths'].startswith('/'))
                self.assertIn('EXAMPLE ONLY', path.read_text(encoding='utf-8').splitlines()[0])

    def test_no_unit_carries_a_credential(self):
        for path in UNITS:
            for line in path.read_text(encoding='utf-8').splitlines():
                if line.startswith('Environment='):
                    name = line.split('=', 2)[1].upper()
                    with self.subTest(unit=path.name, name=name):
                        self.assertFalse(any(word in name for word in ('TOKEN', 'SECRET', 'KEY', 'PASSWORD')))


class SystemdTests(unittest.TestCase):
    def fake(self, stdout, code=0):
        return lambda *a, **k: subprocess.CompletedProcess(a[0], code, stdout=stdout, stderr='')

    def test_states(self):
        running = 'ActiveState=active\nSubState=running\nNRestarts=1\nExecMainStatus=0\nResult=success\n'
        self.assertEqual(health.systemd_healthy(health.systemd_state('x', run=self.fake(running)), 3), (True, 'running, 1 restarts'))
        failed = 'ActiveState=failed\nSubState=failed\nNRestarts=5\nExecMainStatus=1\nResult=start-limit-hit\n'
        ok, detail = health.systemd_healthy(health.systemd_state('x', run=self.fake(failed)), 3)
        self.assertEqual((ok, 'start-limit-hit' in detail), (False, True))
        looping = running.replace('NRestarts=1', 'NRestarts=9')
        self.assertFalse(health.systemd_healthy(health.systemd_state('x', run=self.fake(looping)), 3)[0])
        self.assertEqual(health.systemd_state('x', run=self.fake('', code=1)), {'error': 'unit not readable'})

        def missing(*a, **k):
            raise FileNotFoundError('systemctl')
        self.assertEqual(health.systemd_state('x', run=missing), {'error': 'systemctl unavailable'})


class LockTests(unittest.TestCase):
    def test_a_lock_held_by_this_process_is_seen_and_a_released_one_is_not(self):
        if not Path('/proc/locks').exists():
            self.skipTest('no /proc/locks on this platform')
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'service.lock')
            fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                self.assertIs(health.lock_held(path, health.held_locks()), True)
                fcntl.flock(fd, fcntl.LOCK_UN)
                self.assertIs(health.lock_held(path, health.held_locks()), False)
            finally:
                os.close(fd)
            self.assertIs(health.lock_held(os.path.join(directory, 'missing.lock'), health.held_locks()), False)
            self.assertIsNone(health.lock_held(path, None))

    def test_waiters_are_not_holders(self):
        with tempfile.NamedTemporaryFile('w', delete=False) as handle:
            handle.write('1: FLOCK  ADVISORY  WRITE 10 fe:00:5 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 11 fe:00:6 0 EOF\n'
                         '2: POSIX  ADVISORY  READ 12 fe:00:7 0 EOF\n')
        self.addCleanup(os.unlink, handle.name)
        self.assertEqual(health.held_locks(handle.name), {'fe:00:5'})


class HttpAndStatusTests(unittest.TestCase):
    def server(self, code):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(code)
                self.end_headers()

            def log_message(self, *args):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return 'http://127.0.0.1:%d/healthz' % server.server_port

    def test_http_probe(self):
        self.assertEqual(health.http_ok(self.server(200)), (True, 'HTTP 200'))
        self.assertFalse(health.http_ok(self.server(500))[0])
        self.assertFalse(health.http_ok('http://127.0.0.1:1/healthz')[0])
        self.assertEqual(health.http_ok('http://example.com/healthz'), (False, 'only loopback URLs are probed'))

    def test_status_freshness(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'status.json'
            path.write_text(json.dumps({'mode': 'hold', 'hub_online': True}))
            now = path.stat().st_mtime
            self.assertTrue(health.status_fresh(path, 120, now=now + 10)[0])
            self.assertFalse(health.status_fresh(path, 120, now=now + 500)[0])
            path.write_text(json.dumps({'mode': 'run'}))
            self.assertEqual(health.status_fresh(path, 120, now=path.stat().st_mtime)[1], 'status not hold')
            self.assertEqual(health.status_fresh(Path(directory) / 'missing.json', 120)[1], 'status unreadable')


class WholeTests(unittest.TestCase):
    def test_report_and_exit_codes(self):
        running = 'ActiveState=active\nSubState=running\nNRestarts=0\nExecMainStatus=0\nResult=success\n'
        run = lambda *a, **k: subprocess.CompletedProcess(a[0], 0, stdout=running, stderr='')
        report = health.check({'svc': {'unit': 'svc.service'}}, run=run)
        self.assertEqual(report['svc']['healthy'], True)
        report = health.check({'svc': {'unit': 'svc.service', 'locks': ['/nonexistent/x.lock']}}, run=run)
        self.assertEqual(report['svc']['healthy'], False)
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
            json.dump({'svc': {'unit': 'svc.service', 'command': 'rm -rf /'}}, handle)
        self.addCleanup(os.unlink, handle.name)
        self.assertEqual(health.main(['--config', handle.name]), 2)   # unknown keys are refused, nothing runs

    def test_the_defaults_name_the_five_units(self):
        self.assertEqual(sorted(item['unit'] for item in health.DEFAULTS.values()), sorted(p.name for p in UNITS))


if __name__ == '__main__':
    unittest.main()
