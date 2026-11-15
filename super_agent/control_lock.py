"""The linearization point between changing the control document and consuming an authorization (docs/planning-run-protocol.md, 6).

Whoever CONSUMES an authorization (records an answer, claims its resume, commits a resource decision) holds a SHARED flock from
reading the authorization until its database COMMIT is durable. Whoever CHANGES the control document (revokes, replaces, extends)
holds the EXCLUSIVE flock while replacing it. So every consumption is ordered entirely before or entirely after every change: a
revocation either happened before the consumer read (it then refuses) or waits until the consumer's commit is durable.

The lock follows super_agent/stable_lock.py: it is the file `<parent of the control dir>/.<control dir name>.control.lock`, OUTSIDE
the control directory, so even replacing the whole control directory cannot give consumers and writers different locks. Under the
lock the consumer opens the control directory relative to its pinned parent and registers it as the anchor (planning_hold._anchors,
under the same normalized key, stable_lock.key) so the control document is read through that descriptor; if the path no longer
leads to that directory when the document is read, the read refuses (control_unavailable).

The one supported change is replacing the control document INSIDE the control directory under the exclusive lock:
    flock --exclusive --timeout 30 <parent>/.<name>.control.lock mv <control dir>/<new document> <control dir>/<the control document>
(both files in the same directory, so the rename is atomic). The control directory itself is never renamed or replaced: there is
no supported procedure for it, and a consumer that finds it replaced refuses. lock_path() names the lock file for an operator.
No shipped code writes the control document; this module only takes locks.

The lock file must already exist (regular file, owned by this user, 0600) for a consumer: if it is missing the consumer refuses
(control_unavailable), it never creates it. exclusive() creates it (0600) for the writer. With no control directory configured
(None) a consumer refuses with the caller's own refusal type, like every other unavailable control.
"""
from contextlib import ExitStack, contextmanager
import threading

from . import stable_lock
from .planning_hold import PlanningHoldDenied, _anchors, control_key

PURPOSE = 'control'


class _Held(threading.local):
    def __init__(self):
        self.depth = {}


_held = _Held()


def lock_path(control_dir):
    """The lock file of a control directory (for operators and tests): in its parent, never inside it."""
    return stable_lock.lock_path(control_dir, PURPOSE)


@contextmanager
def shared(control_dir, *, timeout=10, refusal=PlanningHoldDenied):
    """Hold the consumer side of the protocol. Nested use in one thread for the same directory is a no-op. A refusal is raised as
    `refusal(message, reason=...)` (the caller's own paused-exception type), also when no control directory is configured."""
    if control_dir is None:
        raise refusal('规划已暂停：未配置 control 目录', reason='control_unavailable')
    try:
        normalized = control_key(control_dir)
    except stable_lock.LockUnavailable:
        raise refusal('规划已暂停：control 目录不可用', reason='control_unavailable') from None
    depth = _held.depth
    if depth.get(normalized):
        depth[normalized] += 1
        try:
            yield
        finally:
            depth[normalized] -= 1
        return
    with ExitStack() as stack:
        try:
            directory, identity, _ = stack.enter_context(
                stable_lock.held(normalized, purpose=PURPOSE, exclusive=False, timeout=timeout))
        except stable_lock.LockUnavailable:
            raise refusal('规划已暂停：control 锁不可用或正在被修改', reason='control_unavailable') from None
        depth[normalized] = 1
        _anchors.pinned[normalized] = (directory, identity)
        try:
            yield   # the caller's `with db:` (and its COMMIT) is inside this block; the lock is released after it
        finally:
            depth.pop(normalized, None)
            _anchors.pinned.pop(normalized, None)


def holding(control_dir):
    """True when this thread holds the shared lock for control_dir (the locked consumption steps require it)."""
    if control_dir is None:
        return False
    try:
        return bool(_held.depth.get(control_key(control_dir)))
    except stable_lock.LockUnavailable:
        return False


@contextmanager
def exclusive(control_dir, *, timeout=30):
    """The writer side: hold it while replacing the control document (tests and operator tooling; see the module docstring).
    Yields the control directory's descriptor, opened under the lock: write the document through it. Raises PlanningHoldDenied if
    the lock or the directory cannot be used."""
    if control_dir is None:
        raise PlanningHoldDenied('规划已暂停：未配置 control 目录', reason='control_unavailable')
    with ExitStack() as stack:
        try:
            directory, _, _ = stack.enter_context(
                stable_lock.held(control_dir, purpose=PURPOSE, exclusive=True, timeout=timeout, create=True))
        except stable_lock.LockUnavailable as error:
            raise PlanningHoldDenied('control 锁不可用：%s' % error, reason='control_unavailable') from None
        yield directory
