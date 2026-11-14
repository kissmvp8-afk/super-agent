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

The configuration is checked strictly before anything runs: unit names are systemd unit names (never an option), the HTTP probe is
http://127.0.0.1:<port>/path or http://[::1]:<port>/path exactly (parsed, no userinfo, query, fragment or other host), paths are
absolute, numbers are integers in range. Any other value is a configuration error (exit 2), not a crash.
"""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from urllib.parse import urlsplit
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
UNIT = re.compile(r'[A-Za-z0-9][A-Za-z0-9@_.:-]{0,250}\.service\Z')
LOOPBACK = {ipaddress.ip_address('127.0.0.1'), ipaddress.ip_address('::1')}
URL_TEXT = re.compile(r'[A-Za-z0-9:/._~\[\]-]{1,200}\Z')   # no space, backslash, '@', '?', '#', '%' or control character


class ConfigError(ValueError):
    pass


def loopback_url(url):
    """The URL if it is exactly http://127.0.0.1:<port>/path or http://[::1]:<port>/path; ConfigError otherwise."""
    if type(url) is not str or not URL_TEXT.match(url) or not url.startswith('http://'):
        raise ConfigError('http: plain loopback URL text required')
    parts = urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        raise ConfigError('http: invalid port') from None
    if parts.scheme != 'http' or parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        raise ConfigError('http: http scheme without userinfo, query or fragment required')
    try:
        host = ipaddress.ip_address(parts.hostname or '')
    except ValueError:
        raise ConfigError('http: the host must be 127.0.0.1 or ::1') from None
    if host not in LOOPBACK or parts.netloc not in ('%s:%s' % (parts.hostname, port), '[%s]:%s' % (parts.hostname, port)):
        raise ConfigError('http: the host must be 127.0.0.1 or ::1, written plainly')
    if port is None or not 1 <= port <= 65535 or not parts.path.startswith('/'):
        raise ConfigError('http: an explicit port and an absolute path are required')
    return url


def _integer(value, name, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ConfigError('%s: an integer from %d to %d is required' % (name, low, high))
    return value


def _absolute(value, name):
    if type(value) is not str or not value or not os.path.isabs(value) or '\x00' in value:
        raise ConfigError('%s: an absolute path is required' % name)
    return value


def validate(config):
    """Every field of every service, or ConfigError. Returns the configuration unchanged."""
    if type(config) is not dict or not config:
        raise ConfigError('a non-empty object of services is required')
    for name, item in config.items():
        if type(item) is not dict or not set(item) <= KEYS or 'unit' not in item:
            raise ConfigError('service %r: unit required, only %s allowed' % (name, sorted(KEYS)))
        if type(item['unit']) is not str or not UNIT.match(item['unit']):
            raise ConfigError('service %r: unit must be a systemd .service name' % name)
        if 'http' in item:
            loopback_url(item['http'])
        if 'status' in item:
            _absolute(item['status'], 'status')
        if 'max_status_age' in item:
            _integer(item['max_status_age'], 'max_status_age', 1, 86400)
        if 'max_restarts' in item:
            _integer(item['max_restarts'], 'max_restarts', 0, 1000)
        if 'locks' in item:
            if type(item['locks']) is not list or len(item['locks']) > 20:
                raise ConfigError('locks: a list of at most 20 absolute paths is required')
            for lock in item['locks']:
                _absolute(lock, 'locks')
    return config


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
    try:
        loopback_url(url)
    except ConfigError:
        return False, 'only loopback URLs are probed'
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(Request(url), timeout=timeout) as response:
            return (response.status == 200 and response.geturl() == url), 'HTTP %d' % response.status
    except Exception as error:
        return False, type(error).__name__


def status_fresh(path, max_age, now=None):
    """The planning entry's status.json: fresh and HOLD. Reads only that small file (no authorization data is in it).
    Opened once with O_NOFOLLOW (a link is refused) and O_NONBLOCK (a FIFO cannot hang the check); the descriptor is checked
    (regular file, owned by this user or root, at most 4096 bytes) and read at most one byte past the limit."""
    now = time.time() if now is None else now
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except OSError:
        return False, 'status unreadable'
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid not in (0, os.geteuid()):
            return False, 'status is not a regular file of this user'
        if info.st_size > 4096:
            return False, 'status file too large'
        raw = os.read(fd, 4097)
        if len(raw) > 4096:
            return False, 'status file too large'
        value = json.loads(raw.decode('utf-8'))
    except (OSError, ValueError, RecursionError):
        return False, 'status unreadable'
    finally:
        os.close(fd)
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


def _unique(pairs):
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise ConfigError('duplicate key')
    return dict(pairs)


def load_config(path):
    if path is None:
        return validate(DEFAULTS)
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8'), object_pairs_hook=_unique,
                           parse_constant=lambda name: (_ for _ in ()).throw(ConfigError('non-standard JSON constant')))
    except UnicodeError:
        raise ConfigError('configuration must be UTF-8') from None
    return validate(value)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--config')
    parser.add_argument('--json', action='store_true')
    arguments = parser.parse_args(argv)
    try:
        config = load_config(arguments.config)
    except (OSError, ValueError, RecursionError) as error:   # ConfigError, JSON and decoding errors are ValueErrors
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
