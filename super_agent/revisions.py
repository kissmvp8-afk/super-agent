"""Bounded local Git observations, not snapshots, authentication, or a sandbox.

No fetch or checkout is performed. A successful check says what was observed
while it ran; another process may change the repository immediately afterward.
Untracked files are excluded. Repositories with submodules or executable clean
filters are rejected rather than running their configured programs. Index flags
that hide tracked changes (assume-unchanged/skip-worktree) are also rejected.
"""
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import subprocess


class RevisionError(ValueError):
    """A local revision cannot be safely verified."""


@dataclass(frozen=True)
class RevisionInspection:
    repository: str
    code_revision: str
    head_revision: str
    head_matches: bool
    clean_tracked: bool


_HASH = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')


def inspect_revision(repository, code_revision, *, timeout=10.0):
    """Verify a literal commit ID and observe HEAD and tracked-tree cleanliness.

    ``repository`` must name the worktree root, including for linked worktrees.
    Each Git command has the supplied positive finite timeout. Git's optional
    index refresh writes, hooks, fsmonitor, replacements, lazy fetching and
    transports are disabled. Ambient GIT_* variables cannot redirect the check.
    This is a local trusted-Git utility, not isolation against a hostile process
    concurrently editing repository files or configuration.
    """
    if not isinstance(code_revision, str) or not _HASH.fullmatch(code_revision):
        raise RevisionError('revision must be full 40- or 64-character lowercase hex')
    if (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
            or not math.isfinite(timeout) or timeout <= 0):
        raise RevisionError('timeout must be a positive finite number')
    try:
        root = Path(repository).resolve(strict=True)
    except (TypeError, ValueError, OSError) as exc:
        raise RevisionError('repository must be an existing local directory') from exc
    if not root.is_dir():
        raise RevisionError('repository must be an existing local directory')
    env = {key: value for key, value in os.environ.items()
           if not key.startswith('GIT_')}
    env.update(GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0',
               GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1',
               GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
               GIT_ALLOW_PROTOCOL='', LC_ALL='C')
    prefix = ['git', '--no-pager', '--no-optional-locks',
              '-c', 'core.hooksPath=' + os.devnull,
              '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
              '-c', 'core.preloadIndex=false', '-c', 'protocol.allow=never',
              '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-C', str(root)]

    def git(*args, allow_absent=False):
        try:
            result = subprocess.run(prefix + list(args), stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    env=env, shell=False, timeout=timeout, check=False)
        except subprocess.TimeoutExpired as exc:
            raise RevisionError('local Git inspection timed out') from exc
        except OSError as exc:
            raise RevisionError('local Git could not be executed') from exc
        if result.returncode != 0 and not (allow_absent and result.returncode == 1):
            # Do not expose arbitrary repository/config contents from stderr.
            raise RevisionError('local Git inspection failed: ' + args[0])
        return result.stdout

    if git('rev-parse', '--is-inside-work-tree').strip() != b'true':
        raise RevisionError('repository must be a non-bare working tree')
    top = os.fsdecode(git('rev-parse', '--show-toplevel').rstrip(b'\n'))
    if Path(top).resolve() != root:
        raise RevisionError('repository must name the working tree root')
    object_format = git('rev-parse', '--show-object-format').strip()
    if (object_format, len(code_revision)) not in {(b'sha1', 40), (b'sha256', 64)}:
        raise RevisionError('revision length does not match repository object format')
    if git('cat-file', '-t', code_revision).strip() != b'commit':
        raise RevisionError('revision object must be a commit, not a tag, tree, or blob')

    # Status can execute clean/process filters. Refuse them before inspecting
    # the worktree, including drivers configured by an included config file.
    filters = git('config', '--null', '--get-regexp',
                  r'^filter\..*\.(clean|process)$', allow_absent=True)
    for entry in filters.split(b'\0'):
        if entry and entry.partition(b'\n')[2]:
            raise RevisionError('executable Git clean/process filters are unsupported')
    entries = git('ls-files', '--stage', '-z').split(b'\0')
    if any(entry.startswith(b'160000 ') for entry in entries):
        raise RevisionError('submodule working trees are unsupported')

    flags = git('ls-files', '-v', '-z').split(b'\0')
    if any(entry and (entry[:1].islower() or entry.startswith(b'S '))
           for entry in flags):
        raise RevisionError('assume-unchanged and skip-worktree index flags are unsupported')

    head = git('rev-parse', '--verify', 'HEAD').strip().decode('ascii')
    if not _HASH.fullmatch(head):
        raise RevisionError('HEAD did not resolve to a full commit ID')
    status = git('status', '--porcelain=v1', '-z', '--untracked-files=no',
                 '--ignore-submodules=none')
    # Catch HEAD changes during the observation, without implying atomicity.
    if git('rev-parse', '--verify', 'HEAD').strip() != head.encode('ascii'):
        raise RevisionError('HEAD changed during local Git inspection')
    return RevisionInspection(str(root), code_revision, head,
                              head == code_revision, not bool(status))


def verify_revision(repository, code_revision, *, timeout=10.0):
    """Require an existing commit at HEAD and a clean tracked working tree."""
    inspection = inspect_revision(repository, code_revision, timeout=timeout)
    if not inspection.head_matches:
        raise RevisionError('requested revision does not match HEAD')
    if not inspection.clean_tracked:
        raise RevisionError('tracked working tree or index has changes')
    return inspection
