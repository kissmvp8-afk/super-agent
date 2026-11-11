#!/usr/bin/env python3
"""Weekly bounded public candidate collection; no automatic selection or models."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timezone


ANALYSIS_BATCH = 10   # distinct candidates per run; each is attempted at most once per run


def _positive(value):
    try:
        number = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError('a positive whole number is required') from None
    if number < 1 or str(number) != value.strip():
        raise argparse.ArgumentTypeError('a positive whole number is required')
    return number


def run(root, runtime, repositories, *, analyze_pending=False, agy_binary=None, discover_pool=False,
        agy_timeout_s=300, max_attempts=3, fetch_metadata=None):
    """fetch_metadata: callable(repository, revision) for public GitHub metadata; None uses the real one."""
    for name, value in (('agy_timeout_s', agy_timeout_s), ('max_attempts', max_attempts)):
        if type(value) is not int or value < 1:
            raise ValueError(name + ' must be a positive integer')
    root, runtime = Path(root).resolve(), Path(runtime).resolve()
    runtime.mkdir(parents=True, exist_ok=True)
    (runtime / 'backups').mkdir(exist_ok=True)
    (runtime / 'runs').mkdir(exist_ok=True)
    with (runtime / 'collection.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'status': 'already_running'}
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        audit = runtime / 'runs' / (stamp + '.json')
        record = {'started_at': stamp, 'status': 'running', 'repositories': repositories,
                  'coverage': 'fixed seed pool, not global top ten', 'selection': 'owner required'}
        audit.write_text(json.dumps(record, indent=2))
        if discover_pool:
            from super_agent.resource_discovery import discover
            record['discovery'] = discover()
            if record['discovery']['status'] != 'ranked':
                record['status'] = 'discovery_unavailable'
                record['finished_at'] = datetime.now(timezone.utc).isoformat()
                audit.write_text(json.dumps(record, indent=2))
                return record
            repositories = [item['repository'] for item in record['discovery']['top']]
            record['repositories'] = repositories
            record['coverage'] = record['discovery']['scope']
        env = dict(os.environ, PYTHONPATH=str(root))
        command = [sys.executable, str(root / 'tools/collect_resource_candidates.py'),
                   '--db', str(runtime / 'catalog.sqlite'), '--tenant', 'owner-local',
                   '--project', 'super-agent', '--backup', str(runtime / 'backups' / (stamp + '.sqlite')),
                   *repositories]
        try:
            completed = subprocess.run(command, cwd=root, env=env, capture_output=True,
                                       text=True, timeout=480, check=False)
            record['exit_code'] = completed.returncode
            record['status'] = 'completed' if completed.returncode == 0 else 'failed'
            try:
                record['results'] = json.loads(completed.stdout)
            except ValueError:
                record['results'] = []
                record['status'] = 'failed'
            # Never persist raw exceptions, environment, credentials or arbitrary stderr.
        except subprocess.TimeoutExpired:
            record['status'] = 'timed_out'
        finally:
            record['finished_at'] = datetime.now(timezone.utc).isoformat()
            temporary = audit.with_suffix('.tmp')
            temporary.write_text(json.dumps(record, indent=2))
            temporary.replace(audit)
        if record['status'] == 'completed' and analyze_pending:
            record['status'] = 'analyzing'
            record.pop('finished_at', None)
            audit.write_text(json.dumps(record, indent=2))
            from super_agent.resource_catalog import ResourceCatalog
            from super_agent.resource_analysis import analyze, select_for_analysis
            from super_agent.knowledge import AccessContext, Scope
            if fetch_metadata is None:
                from super_agent.resource_metadata import PublicGitHubMetadata
                fetch_metadata = PublicGitHubMetadata().fetch
            empty = runtime / 'analysis-workspace'
            empty.mkdir(exist_ok=True)
            scope = Scope('project', 'super-agent')
            context = AccessContext('owner-local', 'resource-analysis-worker', frozenset([scope]))
            catalog = ResourceCatalog(runtime / 'catalog.sqlite')
            try:
                # Chosen once, before any attempt: completed runs and runs out of attempts are
                # skipped, and a candidate that fails now is not picked again in this run.
                chosen = select_for_analysis(catalog, context, scope, limit=ANALYSIS_BATCH,
                                             max_attempts=max_attempts, print_timeout_s=agy_timeout_s)
                record['analysis'] = [analyze(catalog, context, scope, candidate, binary=agy_binary, cwd=empty,
                                              print_timeout_s=agy_timeout_s, max_attempts=max_attempts,
                                              fetch_metadata=fetch_metadata) for candidate in chosen]
                # Readable, but no longer picked: an operator has to look at these.
                record['analysis_out_of_attempts'] = catalog.db.execute(
                    "SELECT COUNT(*) FROM resource_analysis_runs WHERE status!='completed' AND attempts>=?",
                    (max_attempts,)).fetchone()[0]
            finally:
                catalog.close()
            record['status'] = 'completed'
            record['finished_at'] = datetime.now(timezone.utc).isoformat()
            if any(item['status'] != 'completed' and not (item['status'] == 'already_attempted' and item.get('previous_status') == 'completed') for item in record['analysis']):
                record['status'] = 'analysis_incomplete'
            temporary = audit.with_suffix('.tmp')
            temporary.write_text(json.dumps(record, indent=2))
            temporary.replace(audit)
        return record


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', required=True)
    parser.add_argument('repositories', nargs='*')
    parser.add_argument('--discover', action='store_true')
    parser.add_argument('--analyze', action='store_true')
    parser.add_argument('--agy', default='/root/.local/bin/agy')
    parser.add_argument('--agy-timeout', type=_positive, default=300, metavar='SECONDS',
                        help='agy print timeout in seconds (default 300); the process is given 20 seconds more')
    parser.add_argument('--max-attempts', type=_positive, default=3, metavar='N',
                        help='analysis attempts per candidate across runs (default 3)')
    args = parser.parse_args(arguments)
    if not args.repositories and not args.discover:
        parser.error('repository seeds or --discover required')
    result = run(Path(__file__).resolve().parents[1], args.runtime, args.repositories, analyze_pending=args.analyze,
                 agy_binary=args.agy, discover_pool=args.discover,
                 agy_timeout_s=args.agy_timeout, max_attempts=args.max_attempts)
    print(json.dumps(result))
    return 0 if result['status'] in ('completed', 'already_running') else 1


if __name__ == '__main__':
    raise SystemExit(main())
