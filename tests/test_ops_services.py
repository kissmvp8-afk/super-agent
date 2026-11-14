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
from unittest import mock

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

    def test_only_plain_loopback_urls_with_a_port(self):
        good = ('http://127.0.0.1:3350/healthz', 'http://[::1]:3350/healthz', 'http://127.0.0.1:1/')
        for url in good:
            with self.subTest(url=url):
                self.assertEqual(health.loopback_url(url), url)
        bad = ('http://127.0.0.1:3350@evil.example/healthz', 'http://user:pw@127.0.0.1:3350/', 'http://user@127.0.0.1:3350/',
               'http://127.0.0.1.evil.example:3350/', 'http://127.0.0.1:99999/', 'http://127.0.0.1:0/', 'http://127.0.0.1/',
               'http://127.0.0.1:/', 'https://127.0.0.1:3350/', 'http://localhost:3350/', 'http://127.0.0.2:3350/',
               'http://0x7f.0.0.1:3350/', 'http://2130706433:3350/', 'http://127.1:3350/', 'http://127.0.0.1:3350abc/',
               'http://127.0.0.1:3350/x?y=1', 'http://127.0.0.1:3350/x#f', 'http://127.0.0.1:3350\\@evil/', ' http://127.0.0.1:3350/',
               'http://127.0.0.1:3350/a b', 'http://127.0.0.1:3350/%2e%2e', 'http://[::ffff:127.0.0.1]:3350/', 'http://[::1%lo]:1/',
               'http://127.0.0.1:3350', 'HTTP://127.0.0.1:3350/', 'http://127.0.0.1:+80/', 'http://[::1]/', 'http://::1:3350/')
        for url in bad:
            with self.subTest(url=url):
                with self.assertRaises(health.ConfigError):
                    health.loopback_url(url)
                self.assertEqual(health.http_ok(url), (False, 'only loopback URLs are probed'))

    def test_the_parsed_checks_hold_without_the_text_filter(self):
        real = health.URL_TEXT
        health.URL_TEXT = __import__('re').compile(r'.*\Z', __import__('re').S)   # as if the character filter were gone
        try:
            for url in ('http://user@127.0.0.1:3350/', 'http://u:p@127.0.0.1:3350/', 'http://127.0.0.1:3350/x?y=1',
                        'http://127.0.0.1:3350/x#f', 'http://127.0.0.1:3350@evil.example/'):
                with self.subTest(url=url), self.assertRaises(health.ConfigError):
                    health.loopback_url(url)
        finally:
            health.URL_TEXT = real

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


class StatusFileOpenTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.dir = Path(temporary.name)
        self.path = self.dir / 'status.json'

    def test_a_symlink_is_refused_even_to_a_good_file(self):
        good = self.dir / 'good.json'
        good.write_text(json.dumps({'mode': 'hold'}))
        self.path.symlink_to(good)
        self.assertEqual(health.status_fresh(self.path, 120, now=good.stat().st_mtime), (False, 'status unreadable'))

    def test_a_fifo_cannot_hang_the_check(self):
        os.mkfifo(self.path)
        self.assertEqual(health.status_fresh(self.path, 120)[0], False)   # returns at once: opened O_NONBLOCK, then not a regular file

    def test_a_directory_and_a_device_are_refused(self):
        self.path.mkdir()
        self.assertFalse(health.status_fresh(self.path, 120)[0])
        self.assertFalse(health.status_fresh('/dev/null', 120)[0])

    def test_the_read_is_bounded_whatever_stat_said(self):
        self.path.write_text(json.dumps({'mode': 'hold', 'pad': 'x' * 5000}))
        self.assertEqual(health.status_fresh(self.path, 120, now=self.path.stat().st_mtime), (False, 'status file too large'))
        # a file that grows after fstat: the size seen is small, the read is not
        real = os.fstat

        class Small:
            def __init__(self, info):
                self.__dict__.update({k: getattr(info, k) for k in dir(info) if k.startswith('st_')})
                self.st_size = 10
        with mock.patch.object(health.os, 'fstat', lambda fd: Small(real(fd))):
            self.path.write_text(json.dumps({'mode': 'hold', 'pad': 'x' * 5000}))
            self.assertEqual(health.status_fresh(self.path, 120, now=self.path.stat().st_mtime), (False, 'status file too large'))

    def test_nested_or_odd_json_is_refused_not_a_crash(self):
        for text in ('[' * 2000 + ']' * 2000, '[' * 4000, '{"mode": ' + '[' * 1500 + ']' * 1500 + '}', 'null', '\xff', ''):
            with self.subTest(text=text[:12]):
                self.path.write_bytes(text.encode('latin-1'))
                self.assertFalse(health.status_fresh(self.path, 120, now=self.path.stat().st_mtime)[0])

    def test_a_good_file_still_passes(self):
        self.path.write_text(json.dumps({'mode': 'hold', 'hub_online': True}))
        self.assertTrue(health.status_fresh(self.path, 120, now=self.path.stat().st_mtime + 5)[0])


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

    def config_exit(self, value):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
            handle.write(value if type(value) is str else json.dumps(value))
        self.addCleanup(os.unlink, handle.name)
        ran = []
        real = health.check
        health.check = lambda *a, **k: ran.append(1) or {}
        try:
            return health.main(['--config', handle.name]), ran
        finally:
            health.check = real

    def test_every_type_error_is_exit_2_before_anything_runs(self):
        good = {'unit': 'svc.service'}
        bad = {
            'max_restarts string': dict(good, max_restarts='3'), 'max_restarts bool': dict(good, max_restarts=True),
            'max_restarts negative': dict(good, max_restarts=-1), 'max_restarts float': dict(good, max_restarts=1.5),
            'max_restarts null': dict(good, max_restarts=None),
            'locks string': dict(good, locks='/run/x.lock'), 'locks number': dict(good, locks=[1]),
            'locks relative': dict(good, locks=['x.lock']), 'locks object': dict(good, locks={'/x': '/y'}),
            'locks root string': dict(good, locks='/'),
            'http number': dict(good, http=5), 'http list': dict(good, http=['http://127.0.0.1:1/']),
            'status number': dict(good, status=5), 'status relative': dict(good, status='status.json'),
            'max_status_age string': dict(good, max_status_age='120'), 'max_status_age zero': dict(good, max_status_age=0),
            'unit option': {'unit': '--help.service'}, 'unit shell': {'unit': 'x; rm -rf /.service'},
            'unit other type': {'unit': 'x.timer'}, 'unit number': {'unit': 5}, 'no unit': {'locks': []},
            'service not object': 'svc.service',
        }
        for name, item in bad.items():
            with self.subTest(case=name):
                self.assertEqual(self.config_exit({'svc': item}), (2, []))
        for name, raw in {'duplicate key': '{"svc": {"unit": "a.service", "unit": "b.service"}}', 'NaN': '{"svc": NaN}',
                          'not JSON': '{', 'empty': '{}', 'list': '[]', 'deep': '[' * 100000}.items():
            with self.subTest(case=name):
                self.assertEqual(self.config_exit(raw), (2, []))
        self.assertEqual(self.config_exit({'svc': dict(good, max_restarts=0, locks=['/run/x.lock'], max_status_age=60,
                                                    status='/run/status.json', http='http://[::1]:3350/healthz')})[0], 0)

    def test_the_built_in_defaults_are_validated_too(self):
        self.assertIs(health.load_config(None), health.DEFAULTS)
        real = health.DEFAULTS
        health.DEFAULTS = dict(real, extra={'unit': '--now.service'})
        try:
            with self.assertRaises(health.ConfigError):
                health.load_config(None)
        finally:
            health.DEFAULTS = real

    def test_the_defaults_name_the_five_units(self):
        self.assertEqual(sorted(item['unit'] for item in health.DEFAULTS.values()), sorted(p.name for p in UNITS))


if __name__ == '__main__':
    unittest.main()
