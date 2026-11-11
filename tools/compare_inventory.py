"""Compare a server inventory with repository refs, file by file, by SHA-256.

Input is the JSON written by tools/server_inventory.py. For every inventoried
root and every --ref, each file is classified as:

- identical     same path, same bytes
- modified      same path, different bytes
- server_only   not at that path in the ref (moved_from names a ref path that
                has the same bytes, if one exists)
- ref_only      in the ref, absent from the root
- unhashed      present on the server but listed without a digest (secret-like
                name, database, too large or unreadable)

A server directory rarely mirrors the repository root, so the best path
alignment is detected: the root may correspond to the repository root, to one
of its top-level directories, or may wrap the repository in one extra directory.

This reads Git objects only. It never checks out, fetches, writes to the
repository or contacts a server. "identical" proves equal bytes for the files
listed, nothing about what a running process actually loaded.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

CATEGORIES = ('identical', 'modified', 'server_only', 'ref_only', 'unhashed')


class CompareError(ValueError):
    pass


def ref_digests(repository, ref):
    """Return (commit, {path: sha256}) for every blob in one ref."""
    def git(*arguments, data=None):
        done = subprocess.run(['git', '--no-optional-locks', '-C', str(repository), *arguments],
                              input=data, capture_output=True, check=False)
        if done.returncode != 0:
            raise CompareError('cannot read ref %r from repository' % ref)
        return done.stdout

    commit = git('rev-parse', '--verify', '--quiet', ref + '^{commit}').decode().strip()
    entries = []
    for record in git('ls-tree', '-r', '-z', commit).split(b'\0'):
        if not record:
            continue
        meta, path = record.split(b'\t', 1)
        _, kind, blob = meta.split()
        if kind == b'blob':
            entries.append((blob.decode(), path.decode('utf-8', errors='surrogateescape')))
    output = git('cat-file', '--batch', data=''.join(blob + '\n' for blob, _ in entries).encode())
    digests, offset = {}, 0
    for blob, path in entries:
        end = output.index(b'\n', offset)
        size = int(output[offset:end].split()[2])
        digests[path] = hashlib.sha256(output[end + 1:end + 1 + size]).hexdigest()
        offset = end + 1 + size + 1
    return commit, digests


def _alignments(reference):
    """(strip leading server components, repository prefix) candidates."""
    top_level = sorted({path.split('/', 1)[0] for path in reference if '/' in path})
    return [(0, '')] + [(0, name + '/') for name in top_level] + [(1, '')]


def _aligned(path, strip, prefix):
    parts = path.split('/')
    if len(parts) <= strip:
        return None
    return prefix + '/'.join(parts[strip:])


def compare_root(root, reference):
    """Classify one inventoried root against {path: sha256} of one ref."""
    files = [entry for entry in root.get('files', []) if entry.get('kind') == 'file']
    best = None
    for strip, prefix in _alignments(reference):
        mapped = [(entry, _aligned(entry['path'], strip, prefix)) for entry in files]
        score = (sum(1 for entry, path in mapped
                     if path in reference and entry.get('sha256') == reference[path]),
                 sum(1 for _, path in mapped if path in reference))
        if best is None or score > best[0]:
            best = (score, strip, prefix, mapped)
    _, strip, prefix, mapped = best
    by_digest = {}
    for path, digest in sorted(reference.items()):
        by_digest.setdefault(digest, path)
    result = {name: [] for name in CATEGORIES}
    seen = set()
    for entry, path in mapped:
        digest = entry.get('sha256')
        if path in reference:
            seen.add(path)
        if digest is None:
            result['unhashed'].append({'path': entry['path'],
                                       'reason': entry.get('sha256_withheld')})
        elif path in reference:
            name = 'identical' if reference[path] == digest else 'modified'
            result[name].append({'path': entry['path'], 'ref_path': path})
        else:
            item = {'path': entry['path']}
            if digest in by_digest:
                item['moved_from'] = by_digest[digest]
            result['server_only'].append(item)
    # ref_only is limited to the part of the ref this root corresponds to.
    scope = prefix if strip == 0 else ''
    result['ref_only'] = [{'ref_path': path} for path in sorted(reference)
                          if path.startswith(scope) and path not in seen]
    return {'alignment': {'strip_components': strip, 'ref_prefix': prefix},
            'counts': {name: len(result[name]) for name in CATEGORIES}, **result}


def compare(inventory, repository, refs):
    if type(inventory) is not dict or inventory.get('schema_version') != 1:
        raise CompareError('unsupported inventory document')
    references = [(ref, *ref_digests(repository, ref)) for ref in refs]
    report = {'inventory_collected_at': inventory.get('collected_at'), 'roots': []}
    for root in inventory.get('roots', []):
        entry = {'given_path': root.get('given_path'), 'resolved_path': root.get('resolved_path'),
                 'error': root.get('error'), 'truncated': root.get('truncated', False),
                 'git_head': (root.get('git') or {}).get('head'), 'refs': []}
        for ref, commit, digests in references:
            entry['refs'].append({'ref': ref, 'commit': commit, **compare_root(root, digests)})
        # Closest ref: most identical files, then fewest differing ones.
        ranked = sorted(entry['refs'], key=lambda item: (
            -item['counts']['identical'], item['counts']['modified'],
            item['counts']['server_only'] + item['counts']['ref_only']))
        entry['closest_ref'] = ranked[0]['ref'] if ranked and ranked[0]['counts']['identical'] else None
        report['roots'].append(entry)
    return report


def render(report, limit=40):
    lines = ['Inventory collected at: %s' % report['inventory_collected_at']]
    for root in report['roots']:
        lines.append('')
        lines.append('ROOT %s' % root['given_path'])
        if root['error']:
            lines.append('  not inventoried: %s' % root['error'])
            continue
        if root['resolved_path'] != root['given_path']:
            lines.append('  resolves to %s' % root['resolved_path'])
        if root['git_head']:
            lines.append('  git HEAD on server: %s' % root['git_head'])
        if root['truncated']:
            lines.append('  WARNING: inventory truncated; comparison is incomplete')
        lines.append('  closest ref: %s' % (root['closest_ref'] or 'none (no identical file)'))
        for item in root['refs']:
            counts = item['counts']
            lines.append('  vs %s (%s)' % (item['ref'], item['commit'][:12]))
            lines.append('    ' + '  '.join('%s=%d' % (name, counts[name]) for name in CATEGORIES))
            for name in ('modified', 'server_only', 'ref_only', 'unhashed'):
                for detail in item[name][:limit]:
                    label = detail.get('path') or detail.get('ref_path')
                    extra = ''
                    if detail.get('moved_from'):
                        extra = '  (same bytes as %s)' % detail['moved_from']
                    elif detail.get('reason'):
                        extra = '  (%s)' % detail['reason']
                    lines.append('    %-11s %s%s' % (name, label, extra))
                if len(item[name]) > limit:
                    lines.append('    %-11s ... %d more' % (name, len(item[name]) - limit))
    return '\n'.join(lines) + '\n'


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('inventory', type=Path, help='JSON from tools/server_inventory.py')
    parser.add_argument('--ref', action='append', required=True,
                        help='commit, branch or tag to compare with; repeatable')
    parser.add_argument('--repository', type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument('--json', action='store_true', help='print the full report as JSON')
    options = parser.parse_args(arguments)
    try:
        inventory = json.loads(options.inventory.read_text(encoding='utf-8'))
        report = compare(inventory, options.repository, options.ref)
    except (OSError, ValueError) as error:
        message = str(error) if isinstance(error, CompareError) else 'cannot read inventory file'
        print(message, file=sys.stderr)
        return 2
    if options.json:
        sys.stdout.write(json.dumps(report, ensure_ascii=False, indent=1) + '\n')
    else:
        sys.stdout.write(render(report))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
