"""The linearization point between changing the control document and consuming an authorization (docs/planning-run-protocol.md, 6).

A lock file, control.lock, in the control directory. Whoever CONSUMES an authorization (records an answer, claims its resume, commits
a resource decision) holds a SHARED flock on it from reading the authorization until its database COMMIT is durable. Whoever CHANGES
the control document (revokes, replaces, extends) holds the EXCLUSIVE flock while replacing it. So every consumption is ordered
entirely before or entirely after every change: a revocation either happened before the consumer read (it then refuses) or waits
until the consumer's commit is durable (the consumption is ordered before it). There is no window between a last read and a commit.

Operators replace the document under the exclusive lock with the util-linux tool, for example:
    flock --exclusive --timeout 30 <control dir>/control.lock mv <control dir>/new-document <control dir>/<the control document>
No shipped code writes the control document; this module only takes locks.

The lock file must already exist (regular file, owned by this user, 0600) for a consumer: if it is missing the consumer refuses
(control_unavailable), it never creates it. exclusive() creates it (0600) for the writer.
"""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import stat
import threading
import time

from .planning_hold import PlanningHoldDenied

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


def _directory(control_dir):
    if control_dir is None:
        raise PlanningHoldDenied('规划已暂停：未配置 control 目录', reason='control_unavailable')
    return Path(control_dir)


@contextmanager
def shared(control_dir, *, timeout=10, refusal=PlanningHoldDenied):
    """Hold the consumer side of the protocol. Nested use in one thread for the same directory is a no-op. A refusal is raised as
    `refusal(message, reason=...)` (the caller's own paused-exception type)."""
    key = str(_directory(control_dir))
    depth = _held.depth
    if depth.get(key):
        depth[key] += 1
        try:
            yield
        finally:
            depth[key] -= 1
        return
    try:
        fd = os.open(Path(key) / LOCK_NAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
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
        try:
            yield
        finally:
            depth.pop(key, None)
    finally:
        os.close(fd)   # releases the lock, after the caller's COMMIT (the caller's `with db:` is inside this block)


def holding(control_dir):
    """True when this thread holds the shared lock for control_dir (the locked consumption steps require it)."""
    return control_dir is not None and bool(_held.depth.get(str(Path(control_dir))))


@contextmanager
def exclusive(control_dir, *, timeout=30):
    """The writer side: hold it while replacing the control document (tests and operator tooling; see the module docstring)."""
    path = _directory(control_dir) / LOCK_NAME
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            raise PlanningHoldDenied('control 锁文件不可信', reason='control_unavailable')
        os.fchmod(fd, 0o600)
        _wait(fd, fcntl.LOCK_EX, timeout)
        yield
    finally:
        os.close(fd)
