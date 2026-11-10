"""Read-only deployment inventory, for comparing a server with repository refs.

Run by an operator ON the server, as the service's own user. It answers "what
is installed and running here" without changing anything and without reading
secrets, so the result can be handed to someone who has no server access.

What it does:
- hashes regular files under each explicitly named --root (SHA-256);
- reports systemd services/timers, matching processes, cron schedules and
  listening sockets, using query-only commands with fixed arguments;
- writes one JSON document to stdout, or to a NEW 0600 file given by --output.

What it never does:
- read or hash files whose names look like credentials, pairing data or role
  tokens, or any database file (names, sizes and timestamps only);
- read service environment values or environment files;
- print command-line values that look like assignments or opaque tokens;
- start, stop, reload or enable anything, send a message, or touch the network.

--db-schema is an explicit opt-in that opens SQLite files read-only and reports
table names and row counts only, never row contents. Leave it off for a live
database unless the service owner agrees.

An inventory is an observation at one moment. It is not proof that a service
works, that a deployment is authorized, or that a real user accepted anything.
Review the output before sharing it: host names, paths and unit names are in it.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import sqlite3
import stat
import subprocess
import sys
from urllib.parse import quote

SCHEMA_VERSION = 1
DEFAULT_PATTERN = (r'hermes|athena|heracles|super[-_]?agent|planning|receiver|'
                   r'lark|feishu|autoloop|agent[-_]?hub|resource')
MAX_FILES_PER_ROOT = 20000
SKIPPED_DIRECTORIES = frozenset({'.git', '__pycache__', 'node_modules', '.venv', 'venv'})
DATABASE_SUFFIXES = ('.sqlite3', '.sqlite', '.db')
DATABASE_COMPANIONS = ('-wal', '-shm', '-journal')
# Source files are hashed even when their name mentions a credential concept
# (for example credentials.ts): a digest of code discloses nothing.
SOURCE_SUFFIXES = frozenset({'.py', '.ts', '.js', '.mjs', '.go', '.md', '.sql', '.patch'})
_SECRET_NAME = re.compile(
    r'(^|[^a-z0-9])(env|secrets?|tokens?|credentials?|passwords?|passwd|api[_-]?keys?|'
    r'private|pairings?|roles?|keys?|auth|netrc|npmrc|pypirc)([^a-z0-9]|$)', re.I)
_SECRET_SUFFIXES = frozenset({'.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx', '.env'})
_SECRET_EXACT = frozenset({'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'authorized_keys'})
_SAFE_TOKEN = re.compile(r'[A-Za-z0-9_./@:+,%-]{1,200}\Z')
_OPAQUE_TOKEN = re.compile(r'[A-Za-z0-9_+-]{24,}\Z')
REDACTED = '<redacted>'


def _utc(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def is_database_name(name):
    lowered = name.lower()
    for companion in DATABASE_COMPANIONS:
        if lowered.endswith(companion):
            lowered = lowered[:-len(companion)]
            break
    return lowered.endswith(DATABASE_SUFFIXES)


def is_secret_name(name):
    """True when a file must be listed by name only: no content, no digest."""
    path = Path(name.lower())
    if path.suffix in SOURCE_SUFFIXES:
        return False
    return (path.name in _SECRET_EXACT or path.suffix in _SECRET_SUFFIXES
            or _SECRET_NAME.search(path.name) is not None)


def redact_arguments(arguments):
    """Keep what identifies a program; drop anything that could carry a value.

    The first argument is kept. Later ones survive only when they are plain
    path/module-like words; KEY=VALUE keeps the key; long opaque words and
    anything with unusual characters are replaced.
    """
    result = []
    for index, argument in enumerate(arguments):
        if index == 0:
            result.append(argument if _SAFE_TOKEN.match(argument) else REDACTED)
        elif '=' in argument:
            key = argument.split('=', 1)[0]
            result.append((key if _SAFE_TOKEN.match(key) else REDACTED) + '=' + REDACTED)
        elif not _SAFE_TOKEN.match(argument) or _OPAQUE_TOKEN.match(argument):
            result.append(REDACTED)
        else:
            result.append(argument)
    return result


def redact_url(url):
    """Remove user information, query and fragment from a remote URL."""
    match = re.match(r'([A-Za-z][A-Za-z0-9+.-]*://)([^/@]*@)?([^?#]*)', url)
    if match:
        return match.group(1) + (REDACTED + '@' if match.group(2) else '') + match.group(3)
    return url if _SAFE_TOKEN.match(url) else REDACTED


def _run(arguments, timeout=15):
    """Run one fixed query command. Returns stdout text, or None on any failure."""
    try:
        done = subprocess.run(arguments, capture_output=True, timeout=timeout, check=False,
                              stdin=subprocess.DEVNULL, env={**os.environ, 'LC_ALL': 'C'})
    except (OSError, subprocess.SubprocessError):
        return None
    if done.returncode != 0:
        return None
    return done.stdout.decode('utf-8', errors='replace')


def _sha256(path, expected_size):
    digest = hashlib.sha256()
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    descriptor = os.open(path, flags)
    with os.fdopen(descriptor, 'rb') as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            return None
        total = 0
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            total += len(block)
            digest.update(block)
    # A file that changed while being read has no meaningful digest.
    return digest.hexdigest() if total == expected_size else None


def _database_schema(path):
    """Table names and row counts through a read-only connection. No row data."""
    uri = 'file:' + quote(str(path), safe='/') + '?mode=ro'
    try:
        connection = sqlite3.connect(uri, uri=True, timeout=2)
    except sqlite3.Error:
        return {'error': 'unreadable'}
    try:
        connection.execute('PRAGMA query_only=ON')
        tables = {}
        for (name,) in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall():
            if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}', name) is None:
                tables[REDACTED] = None
                continue
            tables[name] = connection.execute('SELECT COUNT(*) FROM "%s"' % name).fetchone()[0]
        return {'tables': tables}
    except sqlite3.Error:
        return {'error': 'unreadable'}
    finally:
        connection.close()


def _git_state(root):
    if not (root / '.git').exists():
        return None

    def git(*arguments):
        return _run(['git', '--no-optional-locks', '-C', str(root), *arguments])

    head = git('rev-parse', 'HEAD')
    branch = git('symbolic-ref', '-q', '--short', 'HEAD')
    status = git('status', '--porcelain')
    remotes = git('remote', '-v')
    changed = [line[3:] for line in status.splitlines()] if status is not None else None
    urls = {}
    for line in (remotes or '').splitlines():
        parts = line.split()
        if len(parts) >= 2:
            urls[parts[0]] = redact_url(parts[1])
    return {'head': head.strip() if head else None,
            'branch': branch.strip() if branch else None,
            'changed_or_untracked_count': len(changed) if changed is not None else None,
            'changed_or_untracked': changed[:200] if changed is not None else None,
            'remotes': urls}


def collect_root(root, *, max_hash_bytes=16 * 1024 * 1024, db_schema=False):
    """Manifest one directory tree without following symbolic links."""
    given = Path(root)
    result = {'given_path': str(given), 'resolved_path': None, 'files': [],
              'skipped_directories': [], 'truncated': False, 'git': None}
    try:
        resolved = given.resolve(strict=True)
    except OSError:
        result['error'] = 'missing_or_unreadable'
        return result
    if not resolved.is_dir():
        result['error'] = 'not_a_directory'
        return result
    result['resolved_path'] = str(resolved)
    result['git'] = _git_state(resolved)
    for directory, names, files in os.walk(resolved, followlinks=False):
        names.sort()
        relative_directory = Path(directory).relative_to(resolved)
        for name in list(names):
            if name in SKIPPED_DIRECTORIES:
                names.remove(name)
                result['skipped_directories'].append((relative_directory / name).as_posix())
        # Directory symlinks appear in names; report them as links, never enter.
        links = [name for name in names if (Path(directory) / name).is_symlink()]
        for name in sorted(files + links):
            if len(result['files']) >= MAX_FILES_PER_ROOT:
                result['truncated'] = True
                return result
            result['files'].append(_describe(Path(directory) / name,
                                             (relative_directory / name).as_posix(),
                                             max_hash_bytes, db_schema))
    return result


def _describe(path, relative, max_hash_bytes, db_schema):
    entry = {'path': relative}
    try:
        info = path.lstat()
    except OSError:
        return {**entry, 'kind': 'unreadable'}
    entry.update(size=info.st_size, mode=oct(stat.S_IMODE(info.st_mode)),
                 modified=_utc(info.st_mtime))
    if stat.S_ISLNK(info.st_mode):
        try:
            target = os.readlink(path)
        except OSError:
            target = None
        return {**entry, 'kind': 'symlink', 'target': target}
    if not stat.S_ISREG(info.st_mode):
        return {**entry, 'kind': 'other'}
    entry['kind'] = 'file'
    if is_database_name(path.name):
        entry['sha256_withheld'] = 'database'
        if db_schema and path.name.lower().endswith(DATABASE_SUFFIXES):
            entry['schema'] = _database_schema(path)
    elif is_secret_name(path.name):
        entry['sha256_withheld'] = 'secret_like_name'
    elif info.st_size > max_hash_bytes:
        entry['sha256_withheld'] = 'too_large'
    else:
        try:
            digest = _sha256(path, info.st_size)
        except OSError:
            digest = None
        if digest is None:
            entry['sha256_withheld'] = 'unreadable_or_changing'
        else:
            entry['sha256'] = digest
    return entry


_UNIT_PROPERTIES = ('Id', 'LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'MainPID',
                    'ExecMainStartTimestamp', 'NRestarts', 'Restart', 'FragmentPath',
                    'WorkingDirectory', 'User', 'ExecStart', 'EnvironmentFiles')


def _unit_details(scope, unit):
    # Environment= is deliberately not requested: its values may be secrets.
    text = _run(['systemctl', *scope, 'show', unit, '--no-pager',
                 '-p', ','.join(_UNIT_PROPERTIES)])
    if text is None:
        return {'Id': unit, 'error': 'unavailable'}
    details = {}
    for line in text.splitlines():
        key, _, value = line.partition('=')
        if key == 'ExecStart':
            match = re.search(r'argv\[\]=(.*?) ;', value)
            value = redact_arguments(match.group(1).split()) if match else REDACTED
        elif key == 'EnvironmentFiles':
            # "path (ignore_errors=no)": keep the path, never open the file.
            value = [part for part in value.split() if part.startswith('/')]
        if key in _UNIT_PROPERTIES:
            details[key] = value
    return details


def collect_services(pattern):
    result = {}
    for label, scope in (('system', []), ('user', ['--user'])):
        listing = _run(['systemctl', *scope, 'list-units', '--type=service', '--all',
                        '--plain', '--no-legend', '--no-pager'])
        installed = _run(['systemctl', *scope, 'list-unit-files', '--type=service',
                          '--plain', '--no-legend', '--no-pager'])
        timers = _run(['systemctl', *scope, 'list-timers', '--all', '--no-legend', '--no-pager'])
        if listing is None and installed is None:
            result[label] = {'error': 'systemd_unavailable'}
            continue
        names = set()
        for text in (listing, installed):
            for line in (text or '').splitlines():
                name = line.split()[0] if line.split() else ''
                if name.endswith('.service') and pattern.search(name):
                    names.add(name)
        result[label] = {
            'matching_units': [_unit_details(scope, name) for name in sorted(names)],
            'timers': [' '.join(line.split()) for line in (timers or '').splitlines()
                       if line.strip()] if timers is not None else None}
    return result


def collect_processes(pattern):
    """Processes whose command line matches. Values are redacted before output."""
    processes = []
    for entry in sorted(Path('/proc').glob('[0-9]*'), key=lambda item: int(item.name)):
        try:
            raw = (entry / 'cmdline').read_bytes()
        except OSError:
            continue
        arguments = [part.decode('utf-8', errors='replace')
                     for part in raw.split(b'\0') if part]
        if not arguments or int(entry.name) == os.getpid() or not pattern.search(' '.join(arguments)):
            continue
        record = {'pid': int(entry.name), 'arguments': redact_arguments(arguments)}
        for name in ('cwd', 'exe'):
            try:
                record[name] = os.readlink(entry / name)
            except OSError:
                record[name] = None
        elapsed = _run(['ps', '-o', 'etimes=,user=', '-p', entry.name])
        if elapsed and len(elapsed.split()) >= 2:
            record['running_seconds'], record['user'] = int(elapsed.split()[0]), elapsed.split()[1]
        processes.append(record)
    return processes


def redact_crontab(text):
    """Keep schedules and program identity; drop assignment values and comments."""
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith('#'):
            continue
        if re.match(r'[A-Za-z_][A-Za-z0-9_]*\s*=', stripped):
            lines.append(stripped.split('=', 1)[0].strip() + '=' + REDACTED)
            continue
        parts = stripped.split()
        fields = 1 if parts[0].startswith('@') else 5
        lines.append(' '.join(parts[:fields] + redact_arguments(parts[fields:])))
    return lines


def collect_schedules():
    crontab = _run(['crontab', '-l'])
    cron_directory = Path('/etc/cron.d')
    try:
        system_files = sorted(item.name for item in cron_directory.iterdir())
    except OSError:
        system_files = None
    return {'user_crontab': redact_crontab(crontab) if crontab is not None else None,
            'etc_cron_d_names': system_files}


def collect_listeners():
    text = _run(['ss', '-H', '-ltnp'])
    if text is None:
        return None
    listeners = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 4:
            names = sorted(set(re.findall(r'\(\("([^"]+)"', line)))
            listeners.append({'local': parts[3], 'programs': names})
    return listeners


def build_inventory(roots, *, pattern=DEFAULT_PATTERN, system=True, db_schema=False,
                    max_hash_bytes=16 * 1024 * 1024):
    compiled = re.compile(pattern, re.I)
    inventory = {
        'schema_version': SCHEMA_VERSION,
        'collected_at': _utc(datetime.now(timezone.utc).timestamp()),
        'host': {'name': platform.node(), 'system': platform.system(),
                 'release': platform.release(), 'python': platform.python_version(),
                 'user_id': os.geteuid() if hasattr(os, 'geteuid') else None},
        'pattern': pattern,
        'notice': ('Point-in-time read-only observation. Secret-like files and databases '
                   'are listed without content or digest. Not proof of service health, '
                   'authorization or real-user acceptance.'),
        'roots': [collect_root(root, max_hash_bytes=max_hash_bytes, db_schema=db_schema)
                  for root in roots],
    }
    if system:
        inventory.update(services=collect_services(compiled),
                         processes=collect_processes(compiled),
                         schedules=collect_schedules(),
                         listeners=collect_listeners())
    return inventory


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--root', action='append', default=[], metavar='DIRECTORY',
                        help='release or candidate directory to manifest; repeatable')
    parser.add_argument('--pattern', default=DEFAULT_PATTERN,
                        help='case-insensitive regex selecting units and processes')
    parser.add_argument('--skip-system', action='store_true',
                        help='manifest files only; no services, processes, cron or sockets')
    parser.add_argument('--db-schema', action='store_true',
                        help='opt in: SQLite table names and row counts, read-only')
    parser.add_argument('--max-hash-bytes', type=int, default=16 * 1024 * 1024)
    parser.add_argument('--output', metavar='NEW_FILE',
                        help='write to a new 0600 file instead of stdout; never overwrites')
    options = parser.parse_args(arguments)
    if not options.root and options.skip_system:
        parser.error('nothing to do: give --root or drop --skip-system')
    try:
        re.compile(options.pattern)
    except re.error:
        parser.error('--pattern is not a valid regular expression')
    inventory = build_inventory(options.root, pattern=options.pattern,
                                system=not options.skip_system, db_schema=options.db_schema,
                                max_hash_bytes=options.max_hash_bytes)
    text = json.dumps(inventory, ensure_ascii=False, indent=1, sort_keys=True) + '\n'
    if options.output:
        try:
            descriptor = os.open(options.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except OSError:
            print('cannot create output file (it must not already exist)', file=sys.stderr)
            return 2
        with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
            stream.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
