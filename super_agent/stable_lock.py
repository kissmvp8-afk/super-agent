"""One lock protocol for a directory whose contents are replaced: the lock file lives OUTSIDE the directory it protects.

Used by the control lock (super_agent/control_lock.py) and the attachment release lock (super_agent/asset_assessment.py), so the
protocol exists once.

The protected directory is `target`; the lock is the file `<parent>/.<basename>.<purpose>.lock` next to it, in its parent. Replacing
`target` (rename it away, put another directory in its place) cannot change which lock file everybody uses: the lock is not inside
what is replaced, so there is never one lock per directory generation ("lock identity split"). The parent itself is the stable
anchor and is never replaced by this protocol.

Every holder:
  1. normalizes the path once (key(): absolute, '.'/'..'/duplicate '/' resolved lexically) - the SAME key is used for the lock,
     for any anchor registered while holding it, and for every later read through it;
  2. reaches the parent from '/' one component at a time with O_DIRECTORY|O_NOFOLLOW (a symlink at any level refuses);
  3. opens the lock file relative to the parent's descriptor (regular, owned by this user, 0600) and takes the flock, waiting a
     bounded time;
  4. AFTER the lock is held, checks that the parent path still leads to the pinned parent and opens `target` relative to the
     parent's descriptor with O_DIRECTORY|O_NOFOLLOW. It yields that directory descriptor and its identity: everything the holder
     reads or writes inside `target` goes through that descriptor.
A holder that finds `target` replaced while it waited simply sees the new directory (it opens `target` only after the lock): every
change made under the exclusive lock is ordered before or after every holder.
"""
from contextlib import contextmanager
import fcntl
import os
import stat
import time

DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


class LockUnavailable(OSError):
    """The lock (or the directory it protects) cannot be used: missing, untrusted, replaced, or held past the timeout."""


def key(path):
    """The one normalized form of a protected directory's path: absolute, lexically normalized, no trailing '/'."""
    if path is None:
        raise LockUnavailable('no directory configured')
    text = os.fspath(path)
    if type(text) is not str or not text or '\x00' in text:
        raise LockUnavailable('a directory path is required')
    return os.path.normpath(os.path.abspath(text))


def lock_path(path, purpose):
    """Where the lock of `path` for `purpose` is: in the parent, never inside the directory itself."""
    normalized = key(path)
    parent, name = os.path.split(normalized)
    if not name:
        raise LockUnavailable('the root directory cannot be protected')
    return os.path.join(parent, '.%s.%s.lock' % (name, purpose))


def pin(path):
    """(descriptor, (st_dev, st_ino)) of the directory `path` (already normalized), walked from '/' with O_NOFOLLOW at every level."""
    fd = os.open('/', DIRECTORY_FLAGS)
    try:
        for part in (part for part in path.split('/') if part):
            child = os.open(part, DIRECTORY_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        return fd, (info.st_dev, info.st_ino)
    except BaseException:
        os.close(fd)
        raise


def _identity(info):
    return info.st_dev, info.st_ino


def _wait(fd, mode, timeout):
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise LockUnavailable('the lock is held by someone else') from None
            time.sleep(0.005)


@contextmanager
def held(path, *, purpose, exclusive, timeout, create=False):
    """Hold the lock of `path` for `purpose` (shared or exclusive) and yield (target descriptor, target identity, normalized key).

    create=True creates the lock file (0600) if it is missing (writers); otherwise a missing lock file refuses (consumers never
    create it). Raises LockUnavailable for anything that is not exactly as the protocol requires."""
    normalized = key(path)
    parent, name = os.path.split(normalized)
    lock_name = '.%s.%s.lock' % (name, purpose)
    try:
        parent_fd, parent_identity = pin(parent)
    except OSError as error:
        raise LockUnavailable('the parent directory is not usable: %s' % type(error).__name__) from None
    try:
        flags = os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC | (os.O_CREAT if create else 0)
        try:
            lock_fd = os.open(lock_name, flags, 0o600, dir_fd=parent_fd)
        except OSError:
            raise LockUnavailable('the lock file is missing or not a plain file') from None
        try:
            info = os.fstat(lock_fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
                raise LockUnavailable('the lock file is not a plain file of this user')
            if create:
                os.fchmod(lock_fd, 0o600)
            elif stat.S_IMODE(info.st_mode) != 0o600:
                raise LockUnavailable('the lock file must be 0600')
            _wait(lock_fd, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH, timeout)
            # Under the lock: the parent is still the one we pinned, and the target is opened only now.
            try:
                if _identity(os.lstat(parent)) != parent_identity:
                    raise LockUnavailable('the parent directory was replaced')
                target_fd = os.open(name, DIRECTORY_FLAGS, dir_fd=parent_fd)
            except FileNotFoundError:
                raise LockUnavailable('the directory does not exist') from None
            except LockUnavailable:
                raise
            except OSError:
                raise LockUnavailable('the directory is not a plain directory') from None
            try:
                target_identity = _identity(os.fstat(target_fd))
                yield target_fd, target_identity, normalized
            finally:
                os.close(target_fd)
        finally:
            os.close(lock_fd)   # releases the lock
    finally:
        os.close(parent_fd)


def still_there(normalized, identity):
    """True when the normalized path still leads to the directory with this identity (nothing replaced it behind the lock)."""
    try:
        return _identity(os.lstat(normalized)) == identity
    except OSError:
        return False
