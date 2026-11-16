#!/usr/bin/env python3
"""Build, verify and smoke-test a release archive from one git commit (docs/release/build.md). Never deploys, never sends.

    python tools/build_release.py build  --ref REF --output DIR     # DIR/super-agent-<commit12>.tar.gz + .files.sha256 + .release.json
    python tools/build_release.py verify --archive A.tar.gz         # checksums, file list, exclusions; exit 1 on any difference
    python tools/build_release.py smoke  --archive A.tar.gz         # offline: extract to a temporary directory, import, run entry checks
    python tools/build_release.py deps   --python PYTHON            # install requirements/ci.txt with --require-hashes into a temporary venv

The archive holds exactly the committed files of REF under the shipped directories (SHIPPED), minus test code and the test harness
tools (EXCLUDED). Nothing from the working tree, nothing untracked, no build output. It is deterministic: entries sorted, owner
0:0, mode 0644 (0755 for executables), mtime the commit time, gzip without name or time. So the same commit gives the same bytes on
the same zlib (the uncompressed tar's sha256 is recorded too). Inside, RELEASE.json names the commit, its tree and every file's
sha256, and FILES.sha256 is the same list in `sha256sum -c` form.

It refuses to build, rather than silently leave something out, if a selected path looks like data, state or a secret (SENSITIVE):
databases and their journals, control documents, locks, logs, keys, environment files, receipts, Hermes runtime configuration,
pairing files, or anything under knowledge/customer-data except its README, schema and .gitignore. Links and submodules are refused.

The smoke test runs every child with networking disabled (a sitecustomize that refuses every non-local socket) and a temporary
HOME. It only imports modules and runs argument parsing, the classification of an absent control (invalid) and a Hermes hand-off that must be held. No service
is started, no database outside the temporary directory is opened, nothing is sent.
"""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

REPOSITORY = Path(__file__).resolve().parents[1]
SHIPPED = ('README.md', 'super_agent/', 'runtimes/', 'tools/', 'deploy/', 'docs/', 'knowledge/', 'config/', 'patches/',
           'integrations/', 'requirements/', 'ci/')
# Test harnesses that import tests/, which is not shipped. Named without the .py suffix on purpose: these files are left out of the
# archive and never run, and tools/import_graph.py reads a '.py' path constant as a program this file starts.
EXCLUDED_TOOL_STEMS = {'tools/run_ci_tests', 'tools/run_preflight_regressions', 'tools/verify_protected_runtime'}
SENSITIVE = re.compile(r'''(?ix)(
      \.(sqlite3?|db|db3)$ | -(wal|shm|journal)$ | \.(lock|log|pem|key|p12|pfx|crt|env)$ | (^|/)\.env($|\.)
    | (^|/)control\.json$ | (^|/)hermes-app-secret | (^|/)hermes-runtime-config\.json$ | (^|/)owner-pairing\.json$
    | (^|/)receipts?/ | (^|/)hub\.db | secret | credential | token\.json$ | id_(rsa|ed25519)
)''')
CUSTOMER_DATA_ALLOWED = {'knowledge/customer-data/README.md', 'knowledge/customer-data/schema.json',
                         'knowledge/customer-data/.gitignore'}
# Documentation may name sensitive things; only these path suffixes of docs are exempt from the name check (never data files).
DOC_SUFFIXES = ('.md',)
PYTHON = (3, 12)


class ReleaseError(Exception):
    pass


def git(*arguments, repository=REPOSITORY):
    return subprocess.run(['git', '-C', str(repository), *arguments], capture_output=True, check=True).stdout


def selected(path):
    if not any(path == item or (item.endswith('/') and path.startswith(item)) for item in SHIPPED):
        return False
    name = PurePosixPath(path).name
    return not (name.startswith('test_') or (path.endswith('.py') and path[:-3] in EXCLUDED_TOOL_STEMS) or '/__pycache__/' in path)


def sensitive(path):
    if path.startswith('knowledge/customer-data/'):
        return path not in CUSTOMER_DATA_ALLOWED
    if path.endswith(DOC_SUFFIXES) and not re.search(r'(?i)(^|/)(control\.json|\.env)$', path):
        return False
    return bool(SENSITIVE.search(path))


def entries(ref, repository=REPOSITORY):
    """[(path, mode, blob)] of the shipped files of ref, sorted; ReleaseError for links, submodules or sensitive paths."""
    result, refused = [], []
    for record in git('ls-tree', '-r', '-z', '--full-tree', ref, repository=repository).split(b'\0'):
        if not record:
            continue
        meta, path = record.split(b'\t', 1)
        mode, kind, blob = meta.decode().split()
        path = path.decode('utf-8')
        if not selected(path):
            continue
        if kind != 'blob' or mode not in ('100644', '100755'):
            refused.append('%s (mode %s: links and submodules are not shipped)' % (path, mode))
        elif sensitive(path):
            refused.append('%s (looks like data, state or a secret)' % path)
        else:
            result.append((path, mode, blob))
    if refused:
        raise ReleaseError('refusing to build; selected paths that must not be shipped:\n  ' + '\n  '.join(refused))
    if not result:
        raise ReleaseError('nothing to ship at ' + ref)
    return sorted(result)


def build(ref, output, repository=REPOSITORY, *, build_command=None, ci_run=None):
    commit = git('rev-parse', '--verify', ref + '^{commit}', repository=repository).decode().strip()
    tree = git('rev-parse', commit + '^{tree}', repository=repository).decode().strip()
    when = int(git('log', '-1', '--format=%ct', commit, repository=repository).decode().strip())
    name = 'super-agent-' + commit[:12]
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    targets = [output / (name + suffix) for suffix in ('.tar.gz', '.files.sha256', '.release.json')]
    if any(target.exists() for target in targets):
        raise ReleaseError('output exists; a release file is never overwritten: ' + ', '.join(str(t) for t in targets if t.exists()))
    files, contents = [], {}
    for path, mode, blob in entries(commit, repository):
        data = git('cat-file', 'blob', blob, repository=repository)
        contents[path] = (mode, data)
        files.append({'path': path, 'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data), 'mode': mode})
    listing = ''.join('%s  %s\n' % (item['sha256'], item['path']) for item in files).encode()
    release = {'format': 1, 'name': name, 'commit': commit, 'tree': tree, 'commit_time': when, 'python': '%d.%d' % PYTHON,
               'dependencies': 'requirements/ci.txt (hash-pinned; tools/build_release.py deps)', 'files': files,
               'excluded': {'directories': ['tests/', 'archive/', '.github/'], 'test files': 'test_*.py',
                            'tools': sorted(stem + '.py' for stem in EXCLUDED_TOOL_STEMS)}}
    inner = (json.dumps(release, indent=1, sort_keys=True) + '\n').encode()
    tar_bytes = _tar(name, when, [('RELEASE.json', '100644', inner), ('FILES.sha256', '100644', listing)]
                     + [(path, mode, data) for path, (mode, data) in sorted(contents.items())])
    compressed = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=compressed, mtime=0, compresslevel=9) as stream:
        stream.write(tar_bytes)
    archive = compressed.getvalue()
    sidecar = {'name': name, 'archive': targets[0].name, 'archive_sha256': hashlib.sha256(archive).hexdigest(),
               'tar_sha256': hashlib.sha256(tar_bytes).hexdigest(), 'commit': commit, 'tree': tree, 'file_count': len(files),
               'release_json_sha256': hashlib.sha256(inner).hexdigest(),
               'build_command': build_command or 'python tools/build_release.py build --ref %s --output DIR' % commit,
               'ci_run': ci_run, 'status': 'integration candidate; not a merged official artifact; not deployed'}
    for target, data in zip(targets, (archive, listing, (json.dumps(sidecar, indent=1, sort_keys=True) + '\n').encode())):
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
    return sidecar


def _tar(name, when, members):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for directory in sorted({str(parent) for path, _, _ in members for parent in PurePosixPath(path).parents} - {'.'}):
            info = tarfile.TarInfo(name + '/' + directory)
            info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, when
            archive.addfile(info)
        for path, mode, data in members:
            info = tarfile.TarInfo(name + '/' + path)
            info.size, info.mtime = len(data), when
            info.mode = 0o755 if mode == '100755' else 0o644
            info.uid = info.gid = 0
            info.uname = info.gname = ''
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def _members(archive_path):
    """{relative path: bytes} of a release archive, refusing anything but plain files and directories inside one top directory."""
    found, top = {}, None
    with tarfile.open(archive_path, mode='r:gz') as archive:
        for member in archive.getmembers():
            parts = PurePosixPath(member.name).parts
            if (member.name.startswith('/') or '..' in parts or not parts or not (member.isfile() or member.isdir())
                    or member.mode & 0o7000):
                raise ReleaseError('unsafe archive member: ' + member.name)
            top = top or parts[0]
            if parts[0] != top:
                raise ReleaseError('more than one top directory')
            if member.isfile():
                found['/'.join(parts[1:])] = archive.extractfile(member).read()
    return top, found


def verify(archive_path):
    """The archive's own RELEASE.json and FILES.sha256 agree with its contents, and nothing sensitive is in it. Returns RELEASE."""
    top, found = _members(archive_path)
    release = json.loads(found.pop('RELEASE.json'))
    listing = found.pop('FILES.sha256').decode()
    if top != release['name']:
        raise ReleaseError('top directory differs from the release name')
    expected = {item['path']: item['sha256'] for item in release['files']}
    if listing != ''.join('%s  %s\n' % (expected[path], path) for path in sorted(expected)):
        raise ReleaseError('FILES.sha256 differs from RELEASE.json')
    actual = {path: hashlib.sha256(data).hexdigest() for path, data in found.items()}
    if actual != expected:
        missing, extra = sorted(set(expected) - set(actual)), sorted(set(actual) - set(expected))
        changed = sorted(path for path in set(actual) & set(expected) if actual[path] != expected[path])
        raise ReleaseError('contents differ: missing %s, extra %s, changed %s' % (missing, extra, changed))
    bad = [path for path in actual if sensitive(path) or not selected(path)]
    if bad:
        raise ReleaseError('archive holds paths that must not be shipped: %s' % bad)
    sidecar = Path(str(archive_path)[:-len('.tar.gz')] + '.release.json')
    if sidecar.exists():
        recorded = json.loads(sidecar.read_text())
        if recorded['archive_sha256'] != hashlib.sha256(Path(archive_path).read_bytes()).hexdigest():
            raise ReleaseError('archive sha256 differs from ' + sidecar.name)
    return release


SITE = r'''
import socket
_connect = socket.socket.connect
def _refuse(sock, address):
    if sock.family != socket.AF_UNIX:
        raise OSError('release smoke test: no network')
    return _connect(sock, address)
socket.socket.connect = _refuse
socket.create_connection = lambda *a, **k: (_ for _ in ()).throw(OSError('release smoke test: no network'))
'''
ENTRY_HELP = ('super_agent.hermes_service', 'super_agent.planning_hold', 'super_agent.athena_planning_entry',
              'super_agent.delivery_diagnostics')
TOOL_HELP = ('tools/backup_restore.py', 'tools/check_services.py', 'tools/log_query.py', 'tools/migrate_resource_catalog.py',
             'tools/intake_resource_batch.py', 'tools/import_graph.py', 'tools/release_provenance.py', 'tools/build_release.py')


def smoke(archive_path, python=sys.executable):
    """Offline import and entry checks of the extracted archive. Returns a list of check names; ReleaseError on the first failure."""
    release = verify(archive_path)
    passed = []
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        with tarfile.open(archive_path, mode='r:gz') as archive:
            archive.extractall(root / 'x', filter='data')
        tree = root / 'x' / release['name']
        site = root / 'site'
        site.mkdir()
        (site / 'sitecustomize.py').write_text(SITE)
        home = root / 'home'
        home.mkdir(mode=0o700)
        env = {'PATH': '/usr/bin:/bin', 'PYTHONPATH': '%s:%s' % (site, tree), 'PYTHONDONTWRITEBYTECODE': '1', 'HOME': str(home)}

        def run(arguments, expect=0, name=None, contains=None):
            done = subprocess.run([python, *arguments], cwd=str(root), env=env, capture_output=True, text=True, timeout=120)
            if done.returncode != expect or (contains and contains not in done.stdout + done.stderr):
                raise ReleaseError('smoke %s: exit %d, expected %d\n%s' % (name or arguments, done.returncode, expect,
                                                                         (done.stdout + done.stderr)[-2000:]))
            passed.append(name or ' '.join(arguments))
            return done

        version = run(['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], name='python version').stdout.strip()
        if version != release['python']:
            raise ReleaseError('smoke needs Python %s, got %s' % (release['python'], version))
        modules = sorted(p[:-3].replace('/', '.') for p in (item['path'] for item in release['files'])
                         if p.startswith('super_agent/') and p.endswith('.py') and p.count('/') == 1)
        run(['-c', 'import importlib, sys\nfor name in sys.argv[1:]:\n    importlib.import_module(name)', *modules],
            name='import %d super_agent modules' % len(modules))
        run(['-c', 'import socket\ntry:\n    socket.create_connection(("192.0.2.1", 443), 1)\nexcept OSError as e:\n'
                   '    print("refused", e)\nelse:\n    raise SystemExit(9)'], name='network refused', contains='refused')
        for module in ENTRY_HELP:
            run(['-m', module, '--help'], name=module + ' --help')
        for tool in TOOL_HELP:
            if (tree / tool).exists():
                run([str(tree / tool), '--help'], name=tool + ' --help')
        control = root / 'control'   # never created: shipped code writes no control document; an absent one must fail closed
        run(['-m', 'super_agent.planning_hold', '--control-dir', str(control)], expect=1, name='a missing control is invalid',
            contains='control_state=invalid')
        runtime = root / 'hermes'
        runtime.mkdir(mode=0o700)
        run(['-m', 'super_agent.hermes_service', 'deliver-once', '--runtime-dir', str(runtime), '--enable-listener',
             '--enable-delivery', '--control-dir', str(control), '--command-id', 'synthetic-command'], expect=1,
            name='Hermes hand-off is held', contains='Hand-off held')
        if any(runtime.iterdir()):
            raise ReleaseError('the held hand-off created files')
        run([str(tree / 'tools/import_graph.py'), '--check'], name='import graph --check')
    return passed


def deps(python):
    """Install the hash-pinned dependency set into a new temporary venv (this step needs the package index; tests do not)."""
    with tempfile.TemporaryDirectory() as directory:
        venv = Path(directory) / 'venv'
        subprocess.run([python, '-m', 'venv', str(venv)], check=True)
        pip = [str(venv / 'bin/python'), '-m', 'pip']
        subprocess.run([*pip, 'install', '--disable-pip-version-check', '--no-input', '--require-hashes', '--no-deps',
                        '-r', str(REPOSITORY / 'requirements/ci.txt')], check=True)
        subprocess.run([*pip, 'check'], check=True)
        frozen = subprocess.run([*pip, 'list', '--format=freeze'], check=True, capture_output=True, text=True).stdout
        version = subprocess.run([str(venv / 'bin/python'), '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'],
                                 check=True, capture_output=True, text=True).stdout.strip()
    return {'python': version, 'installed': frozen.split()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    commands = parser.add_subparsers(dest='command', required=True)
    b = commands.add_parser('build')
    b.add_argument('--ref', required=True)
    b.add_argument('--output', required=True)
    b.add_argument('--ci-run', help='link to the CI run that built it (recorded in the sidecar only)')
    commands.add_parser('verify').add_argument('--archive', required=True)
    s = commands.add_parser('smoke')
    s.add_argument('--archive', required=True)
    s.add_argument('--python', default=sys.executable)
    commands.add_parser('deps').add_argument('--python', default=sys.executable)
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == 'build':
            result = build(arguments.ref, arguments.output, ci_run=arguments.ci_run,
                           build_command='python tools/build_release.py build --ref %s --output %s'
                                         % (arguments.ref, arguments.output))
        elif arguments.command == 'verify':
            release = verify(arguments.archive)
            result = {'verified': release['name'], 'commit': release['commit'], 'tree': release['tree'],
                      'files': len(release['files'])}
        elif arguments.command == 'smoke':
            result = {'passed': smoke(arguments.archive, arguments.python)}
        else:
            result = deps(arguments.python)
    except (ReleaseError, subprocess.CalledProcessError, OSError, ValueError, KeyError, tarfile.TarError) as error:
        print('build_release: %s' % error, file=sys.stderr)
        return 1
    print(json.dumps(result, indent=1, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
