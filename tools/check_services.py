"""Read-only health check of the five services (docs/ops-systemd-health.md).

    python tools/check_services.py [--config FILE] [--json]

Per service: systemd state (ActiveState, SubState, NRestarts, last exit status) and one service-specific probe:
  athena-hub         GET http://127.0.0.1:3350/healthz returns 200 (no proxy, no redirect, 3 s timeout)
  athena-planning    <control>/status.json is fresh (default at most 120 s old) and says mode "hold"; <control>/supervisor.lock held
  hermes-listener    systemd state only (it holds no lock file of its own that this tool knows)
  heracles-receiver  /root/workspace/heracles-runtime/listener.lock is held
  resource-review    <runtime>/resource-reviews/supervisor.lock is held

"Held" is read from /proc/locks by the lock file's inode: this tool never takes, tests or releases a lock. It never reads a
credential, a pairing, a control document's authorization, a database or a log, sends nothing but the one loopback request, and
writes nothing. Exit 0: all healthy; 1: at least one unhealthy; 2: the configuration is invalid.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

# Production paths as documented in deploy/; verify them on the server (some are placeholders there too).
DEFAULTS = {
    'athena-hub': {'unit': 'athena-hub.service', 'http': 'http://127.0.0.1:3350/healthz'},
    'athena-planning': {'unit': 'athena-planning.service', 'status': '/root/workspace/athena-runtime/control/status.json',
                        'max_status_age': 120, 'locks': ['/root/workspace/athena-runtime/control/supervisor.lock']},
    'hermes-listener': {'unit': 'hermes-listener.service'},
    'heracles-receiver': {'unit': 'heracles-receiver.service', 'locks': ['/root/workspace/heracles-runtime/listener.lock']},
    'resource-review': {'unit': 'athena-resource-review.service',
                        'locks': ['/root/workspace/athena-runtime/resource-reviews/supervisor.lock']},
}
MAX_RESTARTS = 3
SHOW = ('ActiveState', 'SubState', 'NRestarts', 'ExecMainStatus', 'Result')
KEYS = {'unit', 'http', 'status', 'max_status_age', 'locks', 'max_restarts'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def systemd_state(unit, *, run=subprocess.run):
    """systemctl show of exactly these properties, as a dict. Missing systemctl or unit -> {'error': ...}."""
    try:
        done = run(['systemctl', 'show', unit, '--no-pager', *('--property=' + p for p in SHOW)],
                   capture_output=True, text=True, timeout=10, env={'PATH': '/usr/bin:/bin', 'LANG': 'C'})
    except (OSError, subprocess.SubprocessError):
        return {'error': 'systemctl unavailable'}
    if done.returncode != 0:
        return {'error': 'unit not readable'}
    values = dict(line.split('=', 1) for line in done.stdout.splitlines() if '=' in line)
    return {key: values.get(key) for key in SHOW}


def systemd_healthy(state, max_restarts):
    if 'error' in state:
        return False, state['error']
    if state.get('ActiveState') != 'active' or state.get('SubState') != 'running':
        return False, 'not running (%s/%s, result %s)' % (state.get('ActiveState'), state.get('SubState'), state.get('Result'))
    restarts = int(state['NRestarts']) if (state.get('NRestarts') or '').isdigit() else None
    if restarts is None:
        return False, 'restart count unknown'
    if restarts > max_restarts:
        return False, 'restarted %d times since start (limit %d)' % (restarts, max_restarts)
    return True, 'running, %d restarts' % restarts


def held_locks(proc_locks='/proc/locks'):
    """Inodes (device major:minor:inode as text) of files with a WRITE lock in /proc/locks."""
    held = set()
    try:
        lines = Path(proc_locks).read_text().splitlines()
    except OSError:
        return None
    for line in lines:
        fields = line.split()
        if '->' in fields:   # a waiter, not a holder
            continue
        if len(fields) >= 6 and fields[3] == 'WRITE':
            held.add(fields[5])
    return held


def lock_held(path, held):
    """True / False / None (cannot tell). Compares the file's device and inode with /proc/locks; never opens the lock."""
    if held is None:
        return None
    try:
        info = os.stat(path, follow_symlinks=False)
    except OSError:
        return False
    return '%02x:%02x:%d' % (os.major(info.st_dev), os.minor(info.st_dev), info.st_ino) in held   # as /proc/locks prints it


def http_ok(url, timeout=3):
    if not url.startswith('http://127.0.0.1:'):
        return False, 'only loopback URLs are probed'
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(Request(url), timeout=timeout) as response:
            return (response.status == 200 and response.geturl() == url), 'HTTP %d' % response.status
    except Exception as error:
        return False, type(error).__name__


def status_fresh(path, max_age, now=None):
    """The planning entry's status.json: fresh and HOLD. Reads only that small file (no authorization data is in it)."""
    now = time.time() if now is None else now
    try:
        info = os.stat(path, follow_symlinks=False)
        if info.st_size > 4096:
            return False, 'status file too large'
        value = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return False, 'status unreadable'
    age = now - info.st_mtime
    if not 0 <= age <= max_age:
        return False, 'status %d s old (limit %d)' % (age, max_age)
    if type(value) is not dict or value.get('mode') != 'hold':
        return False, 'status not hold'
    return True, 'hold, hub_online=%s, %d s old' % (value.get('hub_online') is True, age)


def check(config, *, run=subprocess.run, proc_locks='/proc/locks', now=None):
    held = held_locks(proc_locks)
    report = {}
    for name, item in config.items():
        checks = []
        ok, detail = systemd_healthy(systemd_state(item['unit'], run=run), item.get('max_restarts', MAX_RESTARTS))
        checks.append({'check': 'systemd', 'ok': ok, 'detail': detail})
        if 'http' in item:
            ok, detail = http_ok(item['http'])
            checks.append({'check': 'http', 'ok': ok, 'detail': detail})
        if 'status' in item:
            ok, detail = status_fresh(item['status'], item.get('max_status_age', 120), now=now)
            checks.append({'check': 'status', 'ok': ok, 'detail': detail})
        for lock in item.get('locks', ()):
            state = lock_held(lock, held)
            checks.append({'check': 'lock', 'ok': state is True,
                           'detail': {True: 'held', False: 'not held', None: '/proc/locks unreadable'}[state] + ': ' + lock})
        report[name] = {'healthy': all(c['ok'] for c in checks), 'checks': checks}
    return report


def load_config(path):
    if path is None:
        return DEFAULTS
    value = json.loads(Path(path).read_text(encoding='utf-8'))
    if type(value) is not dict or not value:
        raise ValueError('a non-empty object of services is required')
    for name, item in value.items():
        if type(item) is not dict or not set(item) <= KEYS or type(item.get('unit')) is not str:
            raise ValueError('service %r: unit required, only %s allowed' % (name, sorted(KEYS)))
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--config')
    parser.add_argument('--json', action='store_true')
    arguments = parser.parse_args(argv)
    try:
        config = load_config(arguments.config)
    except (OSError, ValueError) as error:
        print('invalid configuration: %s' % error, file=sys.stderr)
        return 2
    report = check(config)
    if arguments.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        for name, result in report.items():
            print('%-18s %s' % (name, 'OK' if result['healthy'] else 'UNHEALTHY'))
            for item in result['checks']:
                print('    %-8s %-3s %s' % (item['check'], 'ok' if item['ok'] else 'NO', item['detail']))
    return 0 if all(result['healthy'] for result in report.values()) else 1


if __name__ == '__main__':
    sys.exit(main())
