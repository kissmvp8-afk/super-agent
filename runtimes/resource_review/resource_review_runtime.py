"""Where the resource review queue runs: production, or an isolated rehearsal.

Production uses the fixed server layout and the real SDK, and accepts no custom
location at all. A rehearsal uses a layout of its own, a loopback hub on another
port, its own pairing, credentials and application secret, and a fake SDK that
never leaves the process. The two never mix:

- a custom location without --rehearsal is refused;
- --rehearsal without a complete custom location is refused;
- a rehearsal path that is, or sits inside, a production path is refused, after
  resolving symbolic links;
- everything below the rehearsal root is reached through Runtime.directory(),
  .open_file(), .sqlite_path(), .read_protected(), .open_lock() and .validate_layout():
  every level from the root down is opened relative to its parent with
  O_DIRECTORY|O_NOFOLLOW and must be a real directory owned by this user with no
  access for group or others. A link anywhere on the way (resource-reviews,
  state, hub, fake-sdk, an attempt directory, the root itself) is refused at the
  moment of each use, not only at startup. path() returns a label, never an I/O
  capability. SQLite uses the optional descriptor-preserving VFS; unsupported
  /proc or SQLite builds refuse rehearsal. Production keeps its plain paths;
- the rehearsal application id may not be the production one, and the hub port
  may not be the production port.

Rehearsal-only switches (shortened listening window, fault injection, a fixed
number of supervisor cycles) are refused outside a rehearsal.
"""
from contextlib import contextmanager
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
FAULTS = ('before-catalog', 'before-marker', 'projection-change-once', 'projection-change-always', 'pause-before-recovery')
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
    control_dir: Path | None = None   # rehearsal only: a directory a person wrote control.json into; the driver only reads it

    @property
    def run_protocol(self):
        """The RUN code gate: only in an isolated rehearsal that was given a control directory. Never in production."""
        return self.rehearsal and self.control_dir is not None

    @property
    def send_protocol(self):
        """The RUN v2 send gate (docs/planning-run-protocol-v2.md): same rule as run_protocol, so false in production. A card is
        sent only when a document in the control directory names it; the driver waits for one in a rehearsal and never writes it."""
        return self.rehearsal and self.control_dir is not None

    @property
    def listen_protocol(self):
        """The RUN v3 answer gate (docs/planning-run-protocol-v3.md): same rule as run_protocol, so false in production."""
        return self.rehearsal and self.control_dir is not None

    @property
    def state(self):
        return self.root / 'state'

    @property
    def reviews(self):
        return self.root / 'resource-reviews'

    @property
    def role_credentials(self):
        return self.root / 'hub' / 'role-credentials.json'

    # -- confined access -----------------------------------------------------
    def directory_fd(self, *names, create=False, exclusive=False):
        """An open descriptor for root/names..., or RuntimeConfigError.

        Rehearsal: the root and every level below it are opened relative to their
        parent without following links, and each must be ours and private. With
        create, missing levels are made (0700); with exclusive the last level must
        be new. Production: the plain path, exactly as before.
        """
        if not self.rehearsal:
            path = self.root.joinpath(*names)
            if create:
                path.mkdir(mode=0o700, exist_ok=not exclusive)
            return os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        for name in names:
            _component(name)
        try:
            descriptor = open_directory(self.root)
        except OSError:
            raise RuntimeConfigError('the rehearsal root must be a real directory') from None
        try:
            _require_private(descriptor)
            for index, name in enumerate(names):
                if create:
                    try:
                        os.mkdir(name, 0o700, dir_fd=descriptor)
                    except FileExistsError:
                        if exclusive and index == len(names) - 1:
                            raise RuntimeConfigError('directory already exists') from None
                child = os.open(name, _OPEN_DIRECTORY, dir_fd=descriptor)
                os.close(descriptor)
                descriptor = child
                _require_private(descriptor)
            return descriptor
        except RuntimeConfigError:
            os.close(descriptor)
            raise
        except OSError:
            os.close(descriptor)
            raise RuntimeConfigError('a directory of the rehearsal is missing or is not a real private directory') from None

    @contextmanager
    def directory(self, *names, create=False, exclusive=False):
        descriptor = self.directory_fd(*names, create=create, exclusive=exclusive)
        try:
            yield descriptor
        finally:
            os.close(descriptor)

    def path(self, *names, create=False, exclusive=False):
        """Validate/create directories and return a display label, NOT an I/O capability.

        Use directory/open_file or sqlite_path for subsequent I/O. A returned
        ordinary pathname cannot retain the identity of a validated directory.
        """
        if not self.rehearsal:
            location = self.root.joinpath(*names)
            if create:
                location.mkdir(mode=0o700, exist_ok=not exclusive)
            return location
        with self.directory(*names, create=create, exclusive=exclusive):
            return self.root.joinpath(*names)

    def pinned(self, descriptor, fallback):
        """A path that keeps meaning this open directory even if its name is swapped later.

        Rehearsal: /proc/self/fd/<descriptor>, for code that reopens a file by path
        (a SQLite ledger opened again for every callback). Production: fallback.
        """
        if not self.rehearsal:
            return fallback
        location = Path('/proc/self/fd/%d' % descriptor)
        if (not os.path.isdir('/proc/self/fd') or
                (os.stat(location).st_dev, os.stat(location).st_ino) !=
                (os.fstat(descriptor).st_dev, os.fstat(descriptor).st_ino)):
            raise RuntimeConfigError('rehearsal requires working /proc/self/fd; no path fallback')
        return location

    def sqlite_path(self, descriptor, filename, fallback, *, readonly=False):
        if not self.rehearsal:
            return fallback
        self.pinned(descriptor, fallback)
        from super_agent.confined_sqlite import database_uri
        return database_uri(descriptor, filename, readonly=readonly)

    @contextmanager
    def sqlite_location(self, path, *, readonly=False):
        """Pin a configured DB's parent for the full lifetime of its connections."""
        path = Path(path)
        if not self.rehearsal:
            yield path
            return
        try:
            names = path.parent.relative_to(self.root).parts
        except ValueError:
            descriptor = open_directory(path.parent)   # explicitly configured catalog/hub location
            try:
                _require_private(descriptor)
            except BaseException:
                os.close(descriptor)
                raise
        else:
            descriptor = self.directory_fd(*names)
        try:
            yield self.sqlite_path(descriptor, path.name, path, readonly=readonly)
        finally:
            os.close(descriptor)

    @contextmanager
    def readonly_database(self, path):
        from super_agent.confined_sqlite import connect
        import sqlite3
        with self.sqlite_location(path, readonly=True) as location:
            if not self.rehearsal:
                location = Path(location).absolute().as_uri() + '?mode=ro'
                database = sqlite3.connect(location, uri=True)
            else:
                database = connect(location)
            database.row_factory = sqlite3.Row
            try:
                yield database
            finally:
                database.close()

    def open_file(self, names, filename, flags, mode=0o600):
        """Open names.../filename; the directories as in directory_fd, the file never followed."""
        _component(filename)
        flags |= os.O_NOFOLLOW | os.O_CLOEXEC
        if not self.rehearsal:
            return os.open(self.root.joinpath(*names, filename), flags, mode)
        with self.directory(*names) as descriptor:
            handle = os.open(filename, flags | os.O_NONBLOCK, mode, dir_fd=descriptor)
            info = os.fstat(handle)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid():
                os.close(handle)
                raise RuntimeConfigError('a regular file of ours with one link is required')
            return handle

    def read_protected(self, names, filename):
        """Contents of a small regular file of ours with mode 0600, through confined access."""
        try:
            descriptor = self.open_file(names, filename, os.O_RDONLY)
        except OSError:
            raise RuntimeConfigError('protected file unavailable') from None
        return _read_protected(descriptor)

    def read_secret(self, secret_path):
        """The application secret. In a rehearsal it must lie inside the root and be reached without a link."""
        if not self.rehearsal:
            return protected_text(secret_path)
        names = _relative_names(self.root, secret_path)
        return self.read_protected(names[:-1], names[-1])

    def open_lock(self, names, filename):
        """An open lock file (created 0600 if absent); the caller takes the flock."""
        try:
            return self.open_file(names, filename, os.O_WRONLY | os.O_CREAT)
        except OSError:
            raise RuntimeConfigError('lock file unavailable') from None

    def validate_layout(self):
        """Refuse a rehearsal whose root or any standing subdirectory is a link or not private.

        Cheap; called before work and again before each cycle. Production: nothing to check.
        """
        if not self.rehearsal:
            return
        with self.directory():
            pass
        from super_agent.confined_sqlite import require_vfs
        try:
            require_vfs()   # no insecure fallback on unsupported SQLite builds
        except ValueError as error:
            raise RuntimeConfigError(str(error)) from None
        with self.directory() as descriptor:
            self.pinned(descriptor, self.root)
        for name in ('state', 'hub', 'resource-reviews', 'fake-sdk', 'control'):
            if os.path.lexists(self.root / name):
                with self.directory(name):
                    pass


_OPEN_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def open_directory(path):
    """Walk an absolute directory from / without following any named component."""
    path = Path(os.path.abspath(path))
    descriptor = os.open('/', _OPEN_DIRECTORY)
    try:
        for name in path.parts[1:]:
            child = os.open(name, _OPEN_DIRECTORY, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def _component(name):
    if (type(name) is not str or not name or name in ('.', '..') or '/' in name or '\0' in name):
        raise RuntimeConfigError('one plain path component required')


def _require_private(descriptor):
    info = os.fstat(descriptor)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeConfigError('a real directory of ours with no access for others is required')


def _relative_names(root, location):
    """The components of location below root, judged textually: no resolving, no links."""
    try:
        relative = Path(os.path.abspath(location)).relative_to(Path(os.path.abspath(root)))
    except ValueError:
        raise RuntimeConfigError('the path must lie inside the rehearsal root') from None
    if not relative.parts:
        raise RuntimeConfigError('a file inside the rehearsal root is required')
    return relative.parts


def _read_protected(descriptor):
    try:
        info = os.fstat(descriptor)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600
                or not 0 < info.st_size < 65536):
            raise RuntimeConfigError('protected file required')
        return os.read(descriptor, 65536).decode()
    finally:
        os.close(descriptor)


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
    parser.add_argument('--control-dir', type=Path, help='rehearsal only: directory holding a control.json written by a person; the driver never writes it')


def _inside(path, parent):
    return path == parent or parent in path.parents


def _resolved(path):
    return Path(os.path.realpath(path))


def from_arguments(arguments):
    custom = (arguments.runtime_root, arguments.catalog, arguments.hub_url)
    only_rehearsal = (arguments.listen_seconds, arguments.rehearsal_fault, arguments.control_dir)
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
    parts = urlsplit(arguments.hub_url)
    if (parts.scheme != 'http' or parts.hostname != '127.0.0.1' or parts.port is None or parts.path not in ('', '/')
            or parts.username or parts.password or parts.query or parts.fragment):
        raise RuntimeConfigError('rehearsal hub must be http://127.0.0.1:<port>')
    if parts.port == urlsplit(PRODUCTION_HUB_URL).port:
        raise RuntimeConfigError('rehearsal hub may not use the production port')
    control = None
    if arguments.control_dir is not None:
        control = Path(arguments.control_dir)
        # Resolve first (never raises), so a path we may not even stat is refused as 'outside', not as a PermissionError.
        if (not control.is_absolute() or not _inside(_resolved(control), _resolved(root)) or _resolved(control) == _resolved(root)
                or os.path.islink(control)):
            raise RuntimeConfigError('the control directory must be a real directory inside the rehearsal root')
    listen = 840 if arguments.listen_seconds is None else arguments.listen_seconds
    if type(listen) is not int or not 1 <= listen <= 840:
        raise RuntimeConfigError('listening window must be 1..840 seconds')
    return Runtime(root, catalog, 'http://127.0.0.1:%d' % parts.port, hub_db, True, listen, arguments.rehearsal_fault, control)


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
            if runtime.control_dir is not None:
                arguments += ['--control-dir', str(runtime.control_dir)]
    return arguments


def protected_text(path):
    """Read a small regular file owned by this user with mode 0600 (plain path; a final link is refused)."""
    return _read_protected(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC))


def load_config(runtime):
    """Validated installation configuration for this runtime."""
    if not runtime.rehearsal:
        from super_agent.athena_service import load_config as production_config
        return production_config(runtime.state)
    runtime.validate_layout()
    data = json.loads(runtime.read_protected(('state',), 'config.json'))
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
    runtime.read_secret(data['secret_path'])   # inside the root, no link on the way, mode 0600
    return data
