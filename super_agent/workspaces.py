"""Offline, empty Git workspaces for already verified repository bindings.

Call RepositoryRegistry.verify_for_workspace immediately before prepare. A ready
binding is a trusted caller assertion, not a cryptographic authorization token;
this module cannot verify remote privacy, permissions, or freshness. Markers are
local collision bookkeeping, NEVER authorization. Protect the base directory
from other writers. This Linux implementation does not sandbox later execution
or defend against a hostile process with the same filesystem privileges.

No clone, fetch, push, credential discovery, or authenticated remote operations
are implemented. The remote URL stored locally is only an identity reference.
"""
from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from .repositories import RepositoryBinding, _name, _request


class WorkspaceError(ValueError):
    """Unsafe input, collision, or incomplete workspace; no adoption occurred."""


@dataclass(frozen=True)
class Workspace:
    path: Path
    repository_id: str
    task_id: str
    created: bool


def _regular(path):
    return stat.S_ISREG(path.lstat().st_mode) and path.stat().st_nlink == 1


def _safe_base(value):
    path = Path(value)
    if (not path.is_absolute() or '..' in path.parts or '\\' in str(value)
            or any(ord(c) < 32 for c in str(value)) or path == Path('/')):
        raise WorkspaceError('base must be an explicit absolute directory')
    for part in [*reversed(path.parents), path]:
        if not stat.S_ISDIR(part.lstat().st_mode):
            raise WorkspaceError('base and ancestors must be existing real directories')
    return path


class WorkspaceManager:
    """Prepare isolated child directories under an existing explicit base.

    Existing unmarked or incomplete directories are quarantined, not overwritten
    or deleted. Repeated matching requests validate bookkeeping and Git config.
    All task changes remain untouched. Initialization never runs a shell.
    """

    def __init__(self, base):
        try:
            self.base = _safe_base(base)
        except (OSError, TypeError, ValueError) as exc:
            raise WorkspaceError('invalid or missing workspace base') from exc

    def prepare(self, binding: RepositoryBinding, *, task_id: str):
        try:
            if not isinstance(binding, RepositoryBinding) or binding.status != 'ready':
                raise WorkspaceError('a freshly verified ready binding is required')
            _request(task_id)
            _request(binding.request_id)
            if (not isinstance(binding.repository_id, str)
                    or not re.fullmatch(r'[1-9][0-9]{0,39}', binding.repository_id)
                    or _name(binding.owner, owner=True) != binding.owner
                    or _name(binding.name) != binding.name
                    or not isinstance(binding.operation_id, str)
                    or not re.fullmatch(r'[A-Za-z0-9-]{1,128}', binding.operation_id)
                    or binding.url != f'https://github.com/{binding.owner}/{binding.name}'):
                raise WorkspaceError('invalid repository identity')
            _safe_base(self.base)
        except (OSError, TypeError, ValueError) as exc:
            raise WorkspaceError('invalid workspace request or base') from exc

        identity = dict(version=1, request_id=binding.request_id,
                        repository_id=binding.repository_id, operation_id=binding.operation_id,
                        owner=binding.owner, name=binding.name, url=binding.url, task_id=task_id)
        marker = json.dumps(identity, sort_keys=True, separators=(',', ':')) + '\n'
        # Request/operation changes collide instead of silently acquiring another path.
        digest = hashlib.sha256(task_id.encode('utf-8')).hexdigest()
        child = f'repo-{binding.repository_id}-task-{digest}'
        path = self.base / child
        config = ('[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n'
                  '\tbare = false\n\tlogallrefupdates = true\n\thooksPath = /dev/null\n'
                  '[credential]\n\thelper =\n[protocol]\n\tallow = never\n'
                  f'[remote "origin"]\n\turl = {binding.url}\n')
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        base_fd = os.open(self.base, flags)
        try:
            fcntl.flock(base_fd, fcntl.LOCK_EX)
            held, current = os.fstat(base_fd), self.base.stat()
            if (held.st_dev, held.st_ino) != (current.st_dev, current.st_ino):
                raise WorkspaceError('base changed during preparation')
            try:
                os.mkdir(child, mode=0o700, dir_fd=base_fd)
                created = True
            except FileExistsError:
                created = False
            fd = os.open(child, flags, dir_fd=base_fd)
            try:
                anchored = Path(f'/proc/self/fd/{fd}')
                if not created:
                    self._validate_existing(anchored, marker, config)
                else:
                    self._initialize(anchored, fd, config)
                    with (anchored / '.super-agent-workspace.json').open('x') as output:
                        output.write(marker)
                return Workspace(path, binding.repository_id, task_id, created)
            finally:
                os.close(fd)
        except (OSError, subprocess.SubprocessError) as exc:
            # Do not echo subprocess output, paths supplied by Git, or credentials.
            raise WorkspaceError('workspace unavailable or initialization incomplete; directory preserved') from None
        finally:
            os.close(base_fd)

    @staticmethod
    def _initialize(path, fd, config):
        env = {'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent',
               'XDG_CONFIG_HOME': '/nonexistent', 'LC_ALL': 'C',
               'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
               'GIT_CONFIG_SYSTEM': '/dev/null', 'GIT_TERMINAL_PROMPT': '0',
               'GIT_ALLOW_PROTOCOL': '', 'GIT_CONFIG_COUNT': '0'}
        subprocess.run(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                        'init', '--quiet', '--template=', '--initial-branch=main', '.'],
                       cwd=str(path), env=env, shell=False, pass_fds=(fd,),
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=30)
        (path / '.git' / 'config').write_text(config, encoding='utf-8')

    @staticmethod
    def _validate_existing(path, marker, config):
        try:
            metadata = path / '.super-agent-workspace.json'
            git = path / '.git'
            if (not _regular(metadata) or metadata.stat().st_size > 4096
                    or metadata.read_text(encoding='utf-8') != marker
                    or not stat.S_ISDIR(git.lstat().st_mode)):
                raise WorkspaceError('existing workspace identity does not match')
            # These ordinary files/directories can redirect Git without symlinks.
            # This component owns a standalone repository: linked worktrees,
            # alternate object stores, legacy remote definitions and submodule
            # metadata are unsupported. Exact config validation below also
            # excludes include/includeIf, core.worktree and extensions settings.
            for relative in ('commondir', 'gitdir', 'config.worktree',
                             'objects/info/alternates', 'objects/info/http-alternates',
                             'worktrees', 'modules', 'remotes', 'branches'):
                if os.path.lexists(git / relative):
                    raise WorkspaceError('Git metadata redirection is unsupported')
            # Never accept symlinked config, hooks, refs, or objects.
            for root, directories, files in os.walk(git, followlinks=False):
                for name in directories + files:
                    item = Path(root) / name
                    mode = item.lstat().st_mode
                    if not (stat.S_ISDIR(mode) or (_regular(item) and stat.S_ISREG(mode))):
                        raise WorkspaceError('unsafe Git metadata')
            if ((git / 'config').stat().st_size > 4096
                    or (git / 'config').read_text(encoding='utf-8') != config
                    or not _regular(git / 'HEAD')
                    or not (git / 'objects').is_dir()
                    or not (git / 'refs').is_dir()):
                raise WorkspaceError('existing workspace Git configuration changed')
        except (OSError, UnicodeError) as exc:
            raise WorkspaceError('existing workspace is incomplete or unsafe') from None
