"""Where the resource review queue runs: production, or an isolated rehearsal.

Production uses the fixed server layout and the real SDK, and accepts no custom
location at all. A rehearsal uses a layout of its own, a loopback hub on another
port, its own pairing, credentials and application secret, and a fake SDK that
never leaves the process. The two never mix:

- a custom location without --rehearsal is refused;
- --rehearsal without a complete custom location is refused;
- a rehearsal path that is, or sits inside, a production path is refused, after
  resolving symbolic links;
- the rehearsal application id may not be the production one, and the hub port
  may not be the production port.

Rehearsal-only switches (shortened listening window, fault injection, a fixed
number of supervisor cycles) are refused outside a rehearsal.
"""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import stat
from urllib.parse import urlsplit

PRODUCTION_ROOT = Path('/root/workspace/athena-runtime')
PRODUCTION_CATALOG = Path('/root/workspace/super-agent-runtime/resource-catalog/state/catalog.sqlite')
PRODUCTION_HUB_URL = 'http://127.0.0.1:3350'
PRODUCTION_APP = 'cli_aa614702e878de2f'
FAULTS = ('before-catalog', 'before-marker', 'projection-change-once', 'projection-change-always')
CONFIG_KEYS = {'app_id', 'tenant_key', 'owner_open_id', 'chat_id', 'excluded_cards', 'secret_path',
               'evidence_namespace'}


class RuntimeConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Runtime:
    root: Path
    catalog: Path
    hub_url: str
    hub_db: Path | None
    rehearsal: bool
    listen_seconds: int = 840
    fault: str | None = None

    @property
    def state(self):
        return self.root / 'state'

    @property
    def reviews(self):
        return self.root / 'resource-reviews'

    @property
    def role_credentials(self):
        return self.root / 'hub' / 'role-credentials.json'


def add_arguments(parser):
    parser.add_argument('--hub-db', type=Path,
                        help='verified local hub database used to prove which card is ours')
    parser.add_argument('--rehearsal', action='store_true',
                        help='isolated rehearsal: needs --runtime-root, --catalog and --hub-url of its own')
    parser.add_argument('--runtime-root', type=Path, help='rehearsal only: replaces the athena-runtime directory')
    parser.add_argument('--catalog', type=Path, help='rehearsal only: replaces the resource catalog database')
    parser.add_argument('--hub-url', help='rehearsal only: loopback hub URL on a non-production port')
    parser.add_argument('--listen-seconds', type=int, help='rehearsal only: how long to wait for the click')
    parser.add_argument('--rehearsal-fault', choices=FAULTS, help='rehearsal only: inject one failure')


def _inside(path, parent):
    return path == parent or parent in path.parents


def _resolved(path):
    return Path(os.path.realpath(path))


def check_local_path(path, *, tree=False):
    """Reject existing aliases/special files before using a rehearsal path.

    Private, trusted rehearsal directories are required. This checks static
    layouts; it is not a sandbox against a process with the same uid replacing
    directories concurrently.
    """
    path = Path(path)
    for part in (*reversed(path.parents), path):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode):
            raise RuntimeConfigError('rehearsal paths may not contain symbolic links')
        if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
            raise RuntimeConfigError('regular rehearsal files and directories required')
        if stat.S_ISREG(info.st_mode) and info.st_nlink != 1:
            raise RuntimeConfigError('rehearsal files may not have hard links')
    if tree and path.is_dir():
        # scandir surfaces permission/I/O errors; never silently skip a subtree.
        with os.scandir(path) as children:
            for child in children:
                check_local_path(Path(child.path), tree=True)


def check_rehearsal_layout(root, catalog, hub_db):
    check_local_path(root, tree=True)
    for database in (catalog, hub_db):
        if database is not None:
            for suffix in ('', '-journal', '-wal', '-shm'):
                check_local_path(str(database) + suffix)


def from_arguments(arguments):
    custom = (arguments.runtime_root, arguments.catalog, arguments.hub_url)
    only_rehearsal = (arguments.listen_seconds, arguments.rehearsal_fault)
    if not arguments.rehearsal:
        if any(value is not None for value in custom + only_rehearsal):
            raise RuntimeConfigError('custom locations and rehearsal switches need --rehearsal')
        return Runtime(PRODUCTION_ROOT, PRODUCTION_CATALOG, PRODUCTION_HUB_URL, arguments.hub_db, False)
    if any(value is None for value in custom):
        raise RuntimeConfigError('a rehearsal needs --runtime-root, --catalog and --hub-url')
    root, catalog = Path(arguments.runtime_root), Path(arguments.catalog)
    hub_db = Path(arguments.hub_db) if arguments.hub_db is not None else None
    for path in (root, catalog) + ((hub_db,) if hub_db else ()):
        if not path.is_absolute():
            raise RuntimeConfigError('rehearsal paths must be absolute')
        if _inside(_resolved(path), _resolved(PRODUCTION_ROOT)) or _resolved(path) == _resolved(PRODUCTION_CATALOG):
            raise RuntimeConfigError('rehearsal path is a production path')
    if _inside(_resolved(PRODUCTION_ROOT), _resolved(root)) or _inside(_resolved(PRODUCTION_CATALOG), _resolved(root)):
        raise RuntimeConfigError('rehearsal root contains production data')
    check_rehearsal_layout(root, catalog, hub_db)
    parts = urlsplit(arguments.hub_url)
    if (parts.scheme != 'http' or parts.hostname != '127.0.0.1' or parts.port is None or parts.path not in ('', '/')
            or parts.username or parts.password or parts.query or parts.fragment):
        raise RuntimeConfigError('rehearsal hub must be http://127.0.0.1:<port>')
    if parts.port == urlsplit(PRODUCTION_HUB_URL).port:
        raise RuntimeConfigError('rehearsal hub may not use the production port')
    listen = 840 if arguments.listen_seconds is None else arguments.listen_seconds
    if type(listen) is not int or not 1 <= listen <= 840:
        raise RuntimeConfigError('listening window must be 1..840 seconds')
    return Runtime(root, catalog, 'http://127.0.0.1:%d' % parts.port, hub_db, True, listen, arguments.rehearsal_fault)


def forwarded(runtime, *, hub_db=True, rehearsal_only=True):
    """Arguments that make a child process use the same runtime."""
    arguments = []
    if hub_db and runtime.hub_db is not None:
        arguments += ['--hub-db', str(runtime.hub_db)]
    if runtime.rehearsal:
        arguments += ['--rehearsal', '--runtime-root', str(runtime.root), '--catalog', str(runtime.catalog),
                      '--hub-url', runtime.hub_url]
        if rehearsal_only:
            arguments += ['--listen-seconds', str(runtime.listen_seconds)]
            if runtime.fault:
                arguments += ['--rehearsal-fault', runtime.fault]
    return arguments


def protected_text(path):
    """Read a small regular file owned by this user with mode 0600."""
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(descriptor)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600
                or not 0 < info.st_size < 65536):
            raise RuntimeConfigError('protected file required')
        return os.read(descriptor, 65536).decode()
    finally:
        os.close(descriptor)


def load_config(runtime):
    """Validated installation configuration for this runtime."""
    if not runtime.rehearsal:
        from super_agent.athena_service import load_config as production_config
        return production_config(runtime.state)
    check_rehearsal_layout(runtime.root, runtime.catalog, runtime.hub_db)
    state = runtime.state
    info = state.lstat()
    if state.is_symlink() or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeConfigError('private rehearsal state directory required')
    data = json.loads(protected_text(state / 'config.json'))
    if type(data) is not dict or set(data) != CONFIG_KEYS:
        raise RuntimeConfigError('invalid rehearsal configuration')
    if (type(data['app_id']) is not str or not data['app_id'] or data['app_id'] == PRODUCTION_APP
            or re.fullmatch(r'ou_[A-Za-z0-9_-]{1,250}', str(data['owner_open_id'])) is None):
        raise RuntimeConfigError('invalid rehearsal configuration')
    for key in ('tenant_key', 'chat_id', 'evidence_namespace'):
        if type(data[key]) is not str or not data[key] or len(data[key]) > 256:
            raise RuntimeConfigError('invalid rehearsal configuration')
    if (type(data['excluded_cards']) is not list or not data['excluded_cards']
            or any(type(card) is not int or not 1 <= card <= 9007199254740991 for card in data['excluded_cards'])):
        raise RuntimeConfigError('test cards must be explicitly excluded')
    secret = _resolved(data['secret_path'])
    if not _inside(secret, _resolved(runtime.root)):
        raise RuntimeConfigError('rehearsal secret must live inside the rehearsal root')
    protected_text(data['secret_path'])
    return data
