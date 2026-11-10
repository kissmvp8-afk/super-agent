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


def run(root, runtime, repositories, *, analyze_pending=False, agy_binary=None, discover_pool=False):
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
            from super_agent.resource_analysis import analyze
            from super_agent.knowledge import AccessContext, Scope
            empty = runtime / 'analysis-workspace'
            empty.mkdir(exist_ok=True)
            scope = Scope('project', 'super-agent')
            context = AccessContext('owner-local', 'resource-analysis-worker', frozenset([scope]))
            catalog = ResourceCatalog(runtime / 'catalog.sqlite')
            try:
                record['analysis'] = [analyze(catalog, context, scope, item['id'],
                    binary=agy_binary, cwd=empty) for item in catalog.search(context, scope, state='pending', limit=10)]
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


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', required=True)
    parser.add_argument('repositories', nargs='*')
    parser.add_argument('--discover', action='store_true')
    parser.add_argument('--analyze', action='store_true')
    parser.add_argument('--agy', default='/root/.local/bin/agy')
    args = parser.parse_args()
    if not args.repositories and not args.discover:
        parser.error('repository seeds or --discover required')
    result = run(Path(__file__).resolve().parents[1], args.runtime, args.repositories, analyze_pending=args.analyze, agy_binary=args.agy, discover_pool=args.discover)
    print(json.dumps(result))
    raise SystemExit(0 if result['status'] in ('completed', 'already_running') else 1)
