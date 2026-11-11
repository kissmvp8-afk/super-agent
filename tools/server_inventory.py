"""Read-only deployment inventory, for comparing a server with repository refs.

Run by an operator ON the server, as the service's own user. It answers "what
code is installed here, and how are these named services started" without
changing anything, so the result can be handed to someone with no server access.

Everything is an allowlist; nothing is collected unless it was named:

- --root DIRECTORY   SHA-256 of regular files with an allowlisted source suffix
                     (default .py .mjs .ts .js), up to --max-hash-bytes. Every
                     other file is listed by name, size and time only.
- --unit NAME        state and start command of that exact systemd service.
- --timers           systemd timer schedule lines.
- --listeners        listening TCP sockets.

What it never does:
- read or hash configuration, logs, databases, or any file whose name suggests
  credentials, pairing data, tokens or configuration, even if it is source code;
- enter directories named state, hub, quarantine, logs, .git or environments;
- read service environment values or environment files;
- scan processes or crontabs;
- print a start-command argument unless it is the program, an option name, a
  module name after -m, or an absolute path. Everything else, including short
  positional values, is replaced;
- start, stop, reload or enable anything, send a message, or touch the network.

It writes one JSON document to stdout, or to a NEW 0600 file given by --output.

An inventory is an observation at one moment. It is not proof that a service
works, that a deployment is authorized, or that a real user accepted anything,
and equal file bytes do not prove what a running process loaded. Review the
output before sharing it: host names, paths and unit names are in it.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys

SCHEMA_VERSION = 1
MAX_FILES_PER_ROOT = 20000
SKIPPED_DIRECTORIES = frozenset({'.git', '__pycache__', 'node_modules', '.venv', 'venv',
                                 'state', 'hub', 'quarantine', 'logs', 'log'})
DEFAULT_HASH_SUFFIXES = ('.py', '.mjs', '.ts', '.js')
DATABASE_SUFFIXES = ('.sqlite3', '.sqlite', '.db')
DATABASE_COMPANIONS = ('-wal', '-shm', '-journal')
# Applies to every file, source code included: a module named after credentials
# or configuration is listed, never opened.
_SECRET_NAME = re.compile(
    r'(^|[^a-z0-9])(env|secrets?|tokens?|credentials?|passwords?|passwd|api[_-]?keys?|'
    r'private|pairings?|roles?|keys?|auth|netrc|npmrc|pypirc|config|configs|configuration|'
    r'conf|settings)([^a-z0-9]|$)', re.I)
_SECRET_SUFFIXES = frozenset({'.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx', '.env'})
_SECRET_EXACT = frozenset({'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'authorized_keys'})
_SAFE_TOKEN = re.compile(r'[A-Za-z0-9_./@:+,%-]{1,200}\Z')
_OPTION_NAME = re.compile(r'--?[A-Za-z][A-Za-z0-9_-]{0,63}\Z')
_MODULE_NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*\Z')
_ABSOLUTE_PATH = re.compile(r'/[A-Za-z0-9_./@+,-]{1,300}\Z')
_UNIT_NAME = re.compile(r'[A-Za-z0-9@_.:-]{1,200}\.service\Z')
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
    return (path.name in _SECRET_EXACT or path.suffix in _SECRET_SUFFIXES
            or _SECRET_NAME.search(path.name) is not None)


# Options whose value is a directory or file the operator needs to see.
PATH_OPTIONS = frozenset({'--control-dir', '--runtime-dir', '--state-dir', '--root', '--cwd', '--chdir',
                          '--directory', '--workdir', '--working-directory', '--output-dir', '--config-dir'})


def redact_arguments(arguments):
    """Keep only what identifies a program; replace every possible value.

    Kept: the program, option names, the module after -m, a script path right
    after the interpreter, and absolute paths that are the value of an option
    listed in PATH_OPTIONS. Everything else is replaced, whatever it looks like:
    a value that follows a credential-like option, any other positional word,
    any path of unknown meaning, anything after "=".
    """
    result = []
    previous = None
    for index, argument in enumerate(arguments):
        sensitive_before = (previous is not None and _OPTION_NAME.match(previous) is not None
                            and is_secret_name(previous.lstrip('-')))
        if index == 0:
            kept = argument if _SAFE_TOKEN.match(argument) else REDACTED
        elif sensitive_before:
            kept = REDACTED
        elif '=' in argument:
            key = argument.split('=', 1)[0]
            kept = (key if _OPTION_NAME.match(key) else REDACTED) + '=' + REDACTED
        elif _OPTION_NAME.match(argument):
            kept = argument
        elif previous == '-m' and _MODULE_NAME.match(argument):
            kept = argument
        elif (_ABSOLUTE_PATH.match(argument) and not is_secret_name(argument.rsplit('/', 1)[-1])
              and (previous in PATH_OPTIONS
                   or (index == 1 and argument.lower().endswith(('.py', '.mjs', '.js', '.ts'))))):
            kept = argument
        else:
            kept = REDACTED
        result.append(kept)
        previous = argument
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
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return None
        total = 0
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            total += len(block)
            digest.update(block)
    # A file that changed while being read has no meaningful digest.
    return digest.hexdigest() if total == expected_size else None


def _git_state(root):
    if not (root / '.git').exists():
        return None

    def git(*arguments):
        return _run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', str(root), *arguments])

    # Only reads of refs and remote names. `git status` is deliberately absent:
    # it can execute a core.fsmonitor command taken from the repository's own
    # configuration. Local edits show up in the file digests instead.
    head = git('rev-parse', 'HEAD')
    branch = git('symbolic-ref', '-q', '--short', 'HEAD')
    remotes = git('remote', '-v')
    urls = {}
    for line in (remotes or '').splitlines():
        parts = line.split()
        if len(parts) >= 2:
            urls[parts[0]] = redact_url(parts[1])
    return {'head': head.strip() if head else None,
            'branch': branch.strip() if branch else None,
            'remotes': urls}


def collect_root(root, *, max_hash_bytes=2 * 1024 * 1024, hash_suffixes=DEFAULT_HASH_SUFFIXES):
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
    if any(part in SKIPPED_DIRECTORIES or is_secret_name(part)
           for part in given.absolute().parts + resolved.parts):
        result['error'] = 'sensitive_root'
        return result
    result['git'] = _git_state(resolved)
    for directory, names, files in os.walk(resolved, followlinks=False):
        names.sort()
        relative_directory = Path(directory).relative_to(resolved)
        for name in list(names):
            if name in SKIPPED_DIRECTORIES or is_secret_name(name):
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
                                             max_hash_bytes, hash_suffixes))
    return result


def _describe(path, relative, max_hash_bytes, hash_suffixes):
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
    if info.st_nlink != 1:
        entry['sha256_withheld'] = 'multiple_links'
    elif is_database_name(path.name):
        entry['sha256_withheld'] = 'database'
    elif is_secret_name(path.name):
        entry['sha256_withheld'] = 'secret_like_name'
    elif path.suffix.lower() not in hash_suffixes:
        entry['sha256_withheld'] = 'suffix_not_allowlisted'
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


def collect_units(units):
    """State and start command of exactly the named services, system then user."""
    result = []
    for unit in units:
        if not _UNIT_NAME.match(unit):
            result.append({'Id': REDACTED, 'error': 'invalid_unit_name'})
            continue
        details = _unit_details([], unit)
        if details.get('error') or details.get('LoadState') == 'not-found':
            user = _unit_details(['--user'], unit)
            if not user.get('error') and user.get('LoadState') != 'not-found':
                details = {**user, 'scope': 'user'}
        result.append(details)
    return result


def collect_timers():
    result = {}
    for label, scope in (('system', []), ('user', ['--user'])):
        text = _run(['systemctl', *scope, 'list-timers', '--all', '--no-legend', '--no-pager'])
        result[label] = ([' '.join(line.split()) for line in text.splitlines() if line.strip()]
                         if text is not None else None)
    return result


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


def build_inventory(roots, *, units=(), timers=False, listeners=False,
                    max_hash_bytes=2 * 1024 * 1024, hash_suffixes=DEFAULT_HASH_SUFFIXES):
    suffixes = tuple(suffix.lower() for suffix in hash_suffixes)
    inventory = {
        'schema_version': SCHEMA_VERSION,
        'collected_at': _utc(datetime.now(timezone.utc).timestamp()),
        'host': {'name': platform.node(), 'system': platform.system(),
                 'release': platform.release(), 'python': platform.python_version(),
                 'user_id': os.geteuid() if hasattr(os, 'geteuid') else None},
        'hash_suffixes': list(suffixes),
        'notice': ('Point-in-time read-only observation of allowlisted items only. '
                   'Configuration, logs, databases and secret-like files are listed without '
                   'content or digest. Not proof of service health, authorization, loaded '
                   'process bytes or real-user acceptance.'),
        'roots': [collect_root(root, max_hash_bytes=max_hash_bytes, hash_suffixes=suffixes)
                  for root in roots],
    }
    if units:
        inventory['units'] = collect_units(units)
    if timers:
        inventory['timers'] = collect_timers()
    if listeners:
        inventory['listeners'] = collect_listeners()
    return inventory


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--root', action='append', default=[], metavar='DIRECTORY',
                        help='release or candidate directory to manifest; repeatable')
    parser.add_argument('--unit', action='append', default=[], metavar='NAME.service',
                        help='exact systemd service to describe; repeatable')
    parser.add_argument('--timers', action='store_true', help='include systemd timer schedules')
    parser.add_argument('--listeners', action='store_true', help='include listening TCP sockets')
    parser.add_argument('--hash-suffix', action='append', metavar='.EXT',
                        help='source suffix to hash; replaces the default list; repeatable')
    parser.add_argument('--max-hash-bytes', type=int, default=2 * 1024 * 1024)
    parser.add_argument('--output', metavar='NEW_FILE',
                        help='write to a new 0600 file instead of stdout; never overwrites')
    options = parser.parse_args(arguments)
    if not (options.root or options.unit or options.timers or options.listeners):
        parser.error('nothing to do: name at least one --root or --unit')
    suffixes = tuple(options.hash_suffix or DEFAULT_HASH_SUFFIXES)
    if any(re.fullmatch(r'\.[A-Za-z0-9]{1,10}', suffix) is None for suffix in suffixes):
        parser.error('--hash-suffix must look like .py')
    inventory = build_inventory(options.root, units=options.unit, timers=options.timers,
                                listeners=options.listeners, hash_suffixes=suffixes,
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
