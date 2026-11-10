"""Recheck the pinned handoff and source mapping using an isolated Git checkout.

Does not contact a server, inspect runtime data, or emit credential-like values.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--repository', type=Path, required=True,
                    help='isolated checkout with reviewed HEAD and pinned handoff Git objects')
repo = parser.parse_args().repository.resolve()
handoff = 'cb427ef5f375fd8a9b7f025ce115118517ff5b8e'
prefix = 'handoff/server-20261110/'
def git(*args):
    return subprocess.check_output(['git', '-C', str(repo), *args])
def read(path):
    return git('show', handoff + ':' + path)
manifest = json.loads(read(prefix + 'source_sha256.json'))
counts = {}
bad = []
for release, paths in manifest.items():
    counts[release] = len(paths)
    for path, expected in paths.items():
        if hashlib.sha256(read(prefix + 'sources/' + release + '/' + path)).hexdigest() != expected:
            bad.append(release + '/' + path)
source_paths = set(git('ls-tree', '-r', '--name-only', handoff, prefix + 'sources/').decode().splitlines())
expected_paths = {prefix + 'sources/' + r + '/' + p for r, paths in manifest.items() for p in paths}
provenance = json.loads((repo / 'docs/validation/server-provenance-20261110.json').read_text())
comparison = {}
for release, record in provenance['releases'].items():
    actual = dict(identical=0, differs=0, absent=0)
    for category in actual:
        for mapping in record[category]:
            if isinstance(mapping, str):
                source = mapping
                target = ('runtimes/resource_review/' + source if release == 'review' and '/' not in source else source)
                mapping = {'server': source, 'here': target}
            local = repo / mapping['here']
            current = 'absent' if not local.is_file() else ('identical' if hashlib.sha256(local.read_bytes()).hexdigest() == manifest[release][mapping['server']] else 'differs')
            actual[current] += 1
            if current != category:
                bad.append('provenance:' + release + '/' + mapping['server'])
    comparison[release] = actual
candidate_paths = git('ls-tree', '-r', '--name-only', handoff, prefix + 'candidates/').decode().splitlines()
# Location-only narrow credential-pattern check; never emit matched values.
patterns = [r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----',
            r'\bgh[pousr]_[A-Za-z0-9]{30,}\b', r'\bgithub_pat_[A-Za-z0-9_]{50,}\b',
            r'\bAKIA[A-Z0-9]{16}\b']
hits = []
for path in git('ls-files').decode().splitlines():
    local = repo / path
    if local.is_file() and local.suffix in {'.py', '.js', '.mjs', '.ts', '.md', '.json'}:
        for line_number, line in enumerate(local.read_text(errors='replace').splitlines(), 1):
            if any(re.search(pattern, line) for pattern in patterns):
                hits.append({'file': path, 'line': line_number})
print(json.dumps({'handoff_commit': handoff, 'manifest_counts': counts, 'manifest_total': sum(counts.values()),
                  'missing_or_extra': sorted(source_paths ^ expected_paths), 'mismatches': bad,
                  'integrated_comparison': comparison, 'undeployed_candidate_files': len(candidate_paths),
                  'narrow_credential_pattern_locations_only': hits,
                  'credential_check_limit': 'Pattern-only check, not a secret-scanner certification; no secret values emitted.'}, indent=2))
