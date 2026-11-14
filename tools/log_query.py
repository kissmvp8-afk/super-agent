"""Query structured service logs and summarize anomalies (docs/ops-log-centralization.md). Read only.

    journalctl -u athena-planning -u hermes-listener -o cat --since today | python tools/log_query.py query --level warning
    python tools/log_query.py summary FILE... [--now 2026-11-14T12:00:00Z] [--json]

Input: JSON lines from super_agent/structured_log.py (`journalctl -o cat`), journald's own JSON export (`journalctl -o json`, the
line is read from MESSAGE and the unit from _SYSTEMD_UNIT), and the fixed uppercase markers that programs without structured logs
print (ATHENA_RESOURCE_REVIEW_..., RESOURCE_QUEUE_..., ATHENA_PLANNING_...). Any other line is counted as "other" and never printed:
logs can only contain the fixed vocabulary, and anything else is not repeated by this tool.

summary exits 0 when it finds no anomaly, 1 when it finds at least one (for a timer that reports), 2 on a usage error.
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from super_agent.structured_log import CODES, EVENTS, FIELD_KEYS, LEVELS   # noqa: E402  the same vocabulary the services use

REQUIRED = ('ts', 'level', 'component', 'run_id', 'event')
MARKER = re.compile(r'(?P<name>(?:ATHENA|RESOURCE|HERMES|HERACLES)_[A-Z0-9_]{2,80})(?: reason=(?P<reason>[a-z_]{1,48}))?\Z')
TROUBLE_MARKERS = ('STOPPED', 'FAILED', 'BLOCKED', 'PAUSED', 'UNAVAILABLE', 'EXHAUSTED', 'EXPIRED')
TROUBLE_EVENTS = {'config_invalid', 'listener_failed', 'entry_unavailable', 'service_error'}
STATUS_INTERVAL = 30


def parse_ts(text):
    return datetime.strptime(text, '%Y-%m-%dT%H:%M:%S.%fZ' if '.' in text else '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)


def records(lines):
    """Yield ('structured', dict) | ('marker', dict) | ('malformed', None) | ('other', None) for each input line."""
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        unit = None
        if line.startswith('{'):
            try:
                value = json.loads(line)
            except ValueError:
                yield 'malformed', None
                continue
            if type(value) is dict and 'MESSAGE' in value and '__CURSOR' in value:   # journalctl -o json
                unit = value.get('_SYSTEMD_UNIT')
                line = value['MESSAGE'] if type(value['MESSAGE']) is str else ''
                if line.startswith('{'):
                    try:
                        value = json.loads(line)
                    except ValueError:
                        yield 'malformed', None
                        continue
            if line.startswith('{'):
                if (type(value) is not dict or any(type(value.get(key)) is not str for key in REQUIRED)
                        or value['level'] not in LEVELS or value['event'] not in EVENTS
                        or ('code' in value and value['code'] not in CODES)
                        or any(key not in set(REQUIRED) | {'correlation_id', 'code'} | FIELD_KEYS for key in value)):
                    yield 'malformed', None
                    continue
                try:
                    value['_time'] = parse_ts(value['ts'])
                except ValueError:
                    yield 'malformed', None
                    continue
                yield 'structured', value
                continue
        match = MARKER.match(line)
        if match:
            yield 'marker', {'name': match['name'], 'reason': match['reason'], 'unit': unit}
        else:
            yield 'other', None


def query(lines, *, component=None, event=None, level=None, code=None, correlation_id=None, since=None, until=None):
    floor = LEVELS.index(level) if level else 0
    for kind, value in records(lines):
        if kind != 'structured':
            continue
        if ((component and value['component'] != component) or (event and value['event'] != event)
                or LEVELS.index(value['level']) < floor or (code and value.get('code') != code)
                or (correlation_id and value.get('correlation_id') != correlation_id)
                or (since and value['_time'] < since) or (until and value['_time'] > until)):
            continue
        yield {key: item for key, item in value.items() if key != '_time'}


def summary(lines, *, now=None, max_restarts=3):
    counts = Counter()
    by_component = defaultdict(lambda: {'levels': Counter(), 'events': Counter(), 'runs': set(), 'first': None, 'last': None})
    status_times, hub_offline, problems, markers = [], 0, Counter(), Counter()
    for kind, value in records(lines):
        counts[kind] += 1
        if kind == 'marker':
            markers[value['name'] + ((' reason=' + value['reason']) if value['reason'] else '')] += 1
            continue
        if kind != 'structured':
            continue
        item = by_component[value['component']]
        item['levels'][value['level']] += 1
        item['events'][value['event']] += 1
        item['runs'].add(value['run_id'])
        item['first'] = min(filter(None, (item['first'], value['_time'])))
        item['last'] = max(filter(None, (item['last'], value['_time'])))
        if value['level'] == 'error' or value['event'] in TROUBLE_EVENTS:
            problems[(value['component'], value['event'], value.get('code', ''), value.get('error_type', ''))] += 1
        if value['event'] == 'status_written':
            status_times.append(value['_time'])
            hub_offline += value.get('hub_online') is False
    anomalies = []
    for (component, event, code, error_type), count in sorted(problems.items()):
        anomalies.append({'kind': 'error_event', 'component': component, 'event': event, 'code': code,
                          'error_type': error_type, 'count': count})
    for component, item in sorted(by_component.items()):
        if len(item['runs']) - 1 > max_restarts:
            anomalies.append({'kind': 'frequent_restarts', 'component': component, 'processes': len(item['runs'])})
    status_times.sort()
    gaps = [(b - a).total_seconds() for a, b in zip(status_times, status_times[1:])]
    if gaps and max(gaps) > 4 * STATUS_INTERVAL:
        anomalies.append({'kind': 'status_gap', 'component': 'athena_planning_entry', 'longest_seconds': int(max(gaps))})
    if now is not None and status_times and (now - status_times[-1]).total_seconds() > 4 * STATUS_INTERVAL:
        anomalies.append({'kind': 'status_stale', 'component': 'athena_planning_entry',
                          'seconds_since_last': int((now - status_times[-1]).total_seconds())})
    if hub_offline:
        anomalies.append({'kind': 'hub_offline', 'component': 'athena_planning_entry', 'count': hub_offline})
    for name, count in sorted(markers.items()):
        if any(word in name for word in TROUBLE_MARKERS):
            anomalies.append({'kind': 'trouble_marker', 'marker': name, 'count': count})
    if counts['malformed']:
        anomalies.append({'kind': 'malformed_structured_lines', 'count': counts['malformed']})
    return {
        'lines': dict(counts),
        'components': {name: {'levels': dict(item['levels']), 'events': dict(item['events']), 'processes': len(item['runs']),
                              'first': item['first'].strftime('%Y-%m-%dT%H:%M:%SZ'), 'last': item['last'].strftime('%Y-%m-%dT%H:%M:%SZ')}
                       for name, item in sorted(by_component.items())},
        'markers': dict(markers),
        'anomalies': anomalies,
    }


def _inputs(paths):
    if not paths or paths == ['-']:
        yield from sys.stdin
        return
    for path in paths:
        with open(path, encoding='utf-8', errors='replace') as stream:
            yield from stream


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    commands = parser.add_subparsers(dest='command', required=True)
    one = commands.add_parser('query')
    one.add_argument('files', nargs='*')
    for option in ('component', 'event', 'code', 'correlation-id', 'since', 'until'):
        one.add_argument('--' + option)
    one.add_argument('--level', choices=LEVELS)
    one.add_argument('--count', action='store_true')
    two = commands.add_parser('summary')
    two.add_argument('files', nargs='*')
    two.add_argument('--now')
    two.add_argument('--max-restarts', type=int, default=3)
    two.add_argument('--json', action='store_true')
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == 'query':
            since = parse_ts(arguments.since) if arguments.since else None
            until = parse_ts(arguments.until) if arguments.until else None
            matched = query(_inputs(arguments.files), component=arguments.component, event=arguments.event,
                            level=arguments.level, code=arguments.code, correlation_id=arguments.correlation_id,
                            since=since, until=until)
            if arguments.count:
                print(sum(1 for _ in matched))
            else:
                for item in matched:
                    print(json.dumps(item, sort_keys=True))
            return 0
        now = parse_ts(arguments.now) if arguments.now else None
        result = summary(_inputs(arguments.files), now=now, max_restarts=arguments.max_restarts)
    except (OSError, ValueError) as error:
        print('log_query: %s' % type(error).__name__, file=sys.stderr)
        return 2
    if arguments.json:
        print(json.dumps(result, indent=2, sort_keys=True))
    else:
        print('lines: %s' % result['lines'])
        for name, item in result['components'].items():
            print('%s: %d processes, levels %s, %s .. %s' % (name, item['processes'], item['levels'], item['first'], item['last']))
        for name, count in result['markers'].items():
            print('marker %s x%d' % (name, count))
        print('anomalies: %d' % len(result['anomalies']))
        for anomaly in result['anomalies']:
            print('  ' + json.dumps(anomaly, sort_keys=True))
    return 1 if result['anomalies'] else 0


if __name__ == '__main__':
    sys.exit(main())
