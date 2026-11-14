"""The linearization point between changing the control document and consuming an authorization (docs/planning-run-protocol.md, 6).

A lock file, control.lock, in the control directory. Whoever CONSUMES an authorization (records an answer, claims its resume, commits
a resource decision) holds a SHARED flock on it from reading the authorization until its database COMMIT is durable. Whoever CHANGES
the control document (revokes, replaces, extends) holds the EXCLUSIVE flock while replacing it. So every consumption is ordered
entirely before or entirely after every change: a revocation either happened before the consumer read (it then refuses) or waits
until the consumer's commit is durable (the consumption is ordered before it). There is no window between a last read and a commit.

One directory identity. The consumer pins the control directory by descriptor (reached from / one component at a time with
O_NOFOLLOW; a symlink at any level refuses), opens control.lock RELATIVE to that descriptor, and, while it holds the lock, the
control document is read through the same descriptor (planning_hold._read_document). Lock and read are therefore on one directory
inode, whatever happens to the path afterwards. If the path no longer leads to that directory (it was renamed away and replaced)
the read refuses (control_unavailable): the consumer never combines the old directory's lock with a new directory's document. The
writer pins the same way, and after taking the exclusive lock checks that the path still leads to the directory it locked; if not it
raises and nothing is written (retry). A directory itself is replaced like a document: under the exclusive lock of the directory in
force (flock --exclusive <dir>/control.lock mv ...). Replacing it without that lock is outside the protocol; it is detected (and
refused) at the next read, but a consumption already past its read cannot be ordered against it.

Operators replace the document under the exclusive lock with the util-linux tool, for example:
    flock --exclusive --timeout 30 <control dir>/control.lock mv <control dir>/new-document <control dir>/<the control document>
No shipped code writes the control document; this module only takes locks.

The lock file must already exist (regular file, owned by this user, 0600) for a consumer: if it is missing the consumer refuses
(control_unavailable), it never creates it. exclusive() creates it (0600) for the writer. With no control directory configured
(None) a consumer refuses with the caller's own refusal type, like every other unavailable control.
"""
from contextlib import contextmanager
import fcntl
import os
import stat
import threading
import time

from .planning_hold import PlanningHoldDenied, _anchors

LOCK_NAME = 'control.lock'


class _Held(threading.local):
    def __init__(self):
        self.depth = {}


_held = _Held()


def _wait(fd, mode, timeout):
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.01)


def _key(control_dir):
    return str(os.path.abspath(os.fspath(control_dir)))


def _pin(key):
    """(descriptor, (st_dev, st_ino)) of the directory `key` names, walked from / with O_DIRECTORY|O_NOFOLLOW at every level."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    fd = os.open('/', flags)
    try:
        for part in (part for part in key.split('/') if part):
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        return fd, (info.st_dev, info.st_ino)
    except BaseException:
        os.close(fd)
        raise


@contextmanager
def shared(control_dir, *, timeout=10, refusal=PlanningHoldDenied):
    """Hold the consumer side of the protocol. Nested use in one thread for the same directory is a no-op. A refusal is raised as
    `refusal(message, reason=...)` (the caller's own paused-exception type), also when no control directory is configured."""
    if control_dir is None:
        raise refusal('规划已暂停：未配置 control 目录', reason='control_unavailable')
    key = _key(control_dir)
    depth = _held.depth
    if depth.get(key):
        depth[key] += 1
        try:
            yield
        finally:
            depth[key] -= 1
        return
    try:
        directory, identity = _pin(key)
    except OSError:
        raise refusal('规划已暂停：control 目录不可用', reason='control_unavailable') from None
    try:
        try:
            fd = os.open(LOCK_NAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
        except OSError:
            raise refusal('规划已暂停：control 锁文件不可用', reason='control_unavailable') from None
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600:
                raise refusal('规划已暂停：control 锁文件不可信', reason='control_unavailable')
            try:
                _wait(fd, fcntl.LOCK_SH, timeout)
            except BlockingIOError:
                raise refusal('规划已暂停：control 正在被修改', reason='control_unavailable') from None
            depth[key] = 1
            _anchors.pinned[key] = (directory, identity)
            try:
                yield
            finally:
                depth.pop(key, None)
                _anchors.pinned.pop(key, None)
        finally:
            os.close(fd)   # releases the lock, after the caller's COMMIT (the caller's `with db:` is inside this block)
    finally:
        os.close(directory)


def holding(control_dir):
    """True when this thread holds the shared lock for control_dir (the locked consumption steps require it)."""
    return control_dir is not None and bool(_held.depth.get(_key(control_dir)))


@contextmanager
def exclusive(control_dir, *, timeout=30):
    """The writer side: hold it while replacing the control document (tests and operator tooling; see the module docstring).
    Raises PlanningHoldDenied, writing nothing, if the path stops leading to the directory that was locked."""
    if control_dir is None:
        raise PlanningHoldDenied('规划已暂停：未配置 control 目录', reason='control_unavailable')
    key = _key(control_dir)
    directory, identity = _pin(key)
    try:
        fd = os.open(LOCK_NAME, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=directory)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
                raise PlanningHoldDenied('control 锁文件不可信', reason='control_unavailable')
            os.fchmod(fd, 0o600)
            _wait(fd, fcntl.LOCK_EX, timeout)
            now = os.lstat(key)
            if (now.st_dev, now.st_ino) != identity:
                raise PlanningHoldDenied('control 目录在等待锁期间被替换', reason='control_unavailable')
            yield
        finally:
            os.close(fd)
    finally:
        os.close(directory)
