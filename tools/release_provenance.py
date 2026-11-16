#!/usr/bin/env python3
"""Which repository commits hold exactly the files a release manifest lists? Read only; works on the local git object store.

    python tools/release_provenance.py (--manifest MANIFEST.json | --manifest-ref REF:PATH) [--revs REV ...]

A manifest is {"relative/path": "sha256 hex", ...} (the form the servers' releases carry, e.g. the archived
releases/planning-20261106-v4/manifest.json). For every commit reachable from the given revisions (default: every ref) the tool
hashes the blob at each listed path and reports the commits where EVERY listed file is byte-identical, plus the closest ones.
A full match proves only that those listed files are identical to that commit's copies; files the manifest does not list are
not covered. Nothing is fetched, written, or run from the repository.
"""
import argparse
import hashlib
import json
import subprocess
import sys


def git(*arguments, data=None):
    return subprocess.run(['git', *arguments], input=data, capture_output=True, check=True).stdout


def commits(revisions):
    output = git('rev-list', '--topo-order', *(revisions or ['--all'])).decode()
    return output.split()


def blob_ids(commit, paths):
    """{path: blob id or None} at that commit, one ls-tree call."""
    found = dict.fromkeys(paths)
    output = git('ls-tree', '-r', '-z', commit, '--', *paths)
    for entry in output.split(b'\0'):
        if not entry:
            continue
        meta, path = entry.split(b'\t', 1)
        found[path.decode()] = meta.split()[2].decode()
    return found


def sha256_of_blobs(blobs, cache):
    missing = [blob for blob in blobs if blob and blob not in cache]
    if missing:
        process = subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        process.stdin.write(''.join(blob + '\n' for blob in missing).encode())
        process.stdin.close()
        for blob in missing:
            header = process.stdout.readline().split()
            size = int(header[2])
            cache[blob] = hashlib.sha256(process.stdout.read(size)).hexdigest()
            process.stdout.read(1)
        process.wait()
    return cache


def compare(manifest, revisions):
    paths, cache, rows = sorted(manifest), {}, []
    for commit in commits(revisions):
        blobs = blob_ids(commit, paths)
        sha256_of_blobs(blobs.values(), cache)
        same = [path for path in paths if blobs[path] and cache[blobs[path]] == manifest[path]]
        rows.append((len(same), commit, sorted(set(paths) - set(same))))
    rows.sort(key=lambda row: -row[0])
    full = [commit for count, commit, _ in rows if count == len(paths)]
    return {'files': len(paths), 'full_matches': [{'commit': c, 'tree': git('rev-parse', c + '^{tree}').decode().strip()}
                                                  for c in full],
            'closest': [{'commit': c, 'identical': n, 'different_or_missing': diff} for n, c, diff in rows[:5]]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--manifest')
    source.add_argument('--manifest-ref', help='REF:PATH of a manifest stored in the repository')
    parser.add_argument('--revs', nargs='*', default=None)
    arguments = parser.parse_args(argv)
    raw = open(arguments.manifest, 'rb').read() if arguments.manifest else git('show', arguments.manifest_ref)
    manifest = json.loads(raw)
    if type(manifest) is not dict or not manifest or any(type(k) is not str or type(v) is not str or len(v) != 64
                                                          for k, v in manifest.items()):
        print('release_provenance: a manifest is a non-empty {path: sha256} object', file=sys.stderr)
        return 2
    print(json.dumps(compare(manifest, arguments.revs), indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
