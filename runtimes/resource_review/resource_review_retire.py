"""Operator closure of one blocked or unsent review attempt. Never sends or resends.

A blocked attempt (unknown send, unconfirmed forwarding, damaged ledger, or an
unsent attempt whose retries are spent) stops the whole queue, because only one
card may be outstanding. An unsent attempt (question published, nothing ever sent)
may also be closed before its retries run out, but only while the ledger still
proves that nothing was sent. After checking what actually happened, an operator
records that conclusion here. The attempt's
directory and ledgers stay untouched as evidence; a marker is added beside
them. The candidate is never queued again by itself: its lifetime directory
remains, so the supervisor moves on to the next candidate.

An existing completion marker, even damaged, is terminal evidence and cannot be
overridden by retirement. Reconcile that evidence first; this tool refuses and
does not create a conflicting marker or report a closure that did not happen.

This records an operator's assertion. It does not authenticate the operator,
does not change the catalog and does not decide anything for the owner. To put
the same project in front of the owner again, propose it anew.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import os
from pathlib import Path
import re
import sys

from super_agent.knowledge import AccessContext, Scope
from resource_review_commit import COMPLETION, RETIREMENT, ReviewCommitError, publish_marker
import resource_review_runtime as rt
import resource_review_supervisor as supervisor


@contextmanager
def _exclusive(open_lock):
    """Hold a lock file exclusively or fail at once; never wait and never create directories."""
    try:
        descriptor = open_lock()
    except rt.RuntimeConfigError:
        raise ReviewCommitError('lock file unavailable: runtime layout not as expected') from None
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ReviewCommitError('queue is running: stop the supervisor and any sender first') from None
        yield
    finally:
        os.close(descriptor)


def _layout(runtime, root):
    """The runtime to use: the caller's, or the strict rehearsal layout implied by root."""
    if runtime is not None:
        return runtime
    root = Path(root)
    if root.name != 'resource-reviews':
        raise ReviewCommitError('the attempts directory must be called resource-reviews')
    return rt.Runtime(root.parent, Path('/nonexistent/catalog'), 'http://127.0.0.1:1', None, True)


def retire(catalog, context, scope, root, candidate_id, *, operator, evidence, now=None, runtime=None):
    """Mark one attempt as closed. Only a blocked, or provably unsent, attempt qualifies.

    The supervisor lock (resource-reviews/supervisor.lock) and the sender lock
    (state/listener.lock) must both be free for the whole check and write. A send
    that is still in flight holds the sender lock, so it cannot be skipped by
    closing its attempt; and no child can start while the marker is being written,
    because the driver re-checks for it after taking the lock.

    Every directory is reached through the runtime's confined access, validated at
    this call: in a rehearsal a link anywhere on the way (resource-reviews, state,
    hub, the attempt itself) refuses the closure and writes nothing. Without a
    runtime, root is taken to be <rehearsal root>/resource-reviews and is held to
    the same rules.
    """
    if not isinstance(candidate_id, str) or not re.fullmatch('[0-9a-f]{64}', candidate_id):
        raise ReviewCommitError('exact candidate required')
    for value, limit in ((operator, 100), (evidence, 2000)):
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or any(ord(character) < 32 and character != '\n' for character in value)):
            raise ReviewCommitError('operator and evidence text required')
    runtime = _layout(runtime, root)
    try:
        runtime.validate_layout()
        with runtime.directory('resource-reviews', candidate_id):
            pass   # a real, private attempt directory of ours
    except rt.RuntimeConfigError:
        raise ReviewCommitError('no attempt directory for this candidate, or the layout is not safe') from None
    with _exclusive(lambda: runtime.open_lock(('resource-reviews',), 'supervisor.lock')), \
            _exclusive(lambda: runtime.open_lock(('state',), 'listener.lock')):
        return _retire_locked(catalog, context, scope, runtime, candidate_id, operator, evidence, now)


def _retire_locked(catalog, context, scope, runtime, candidate_id, operator, evidence, now):
    try:
        state = catalog.get(context, scope, candidate_id)['state']
    except LookupError:
        raise ReviewCommitError('candidate not visible') from None
    try:
        # Validated again under the locks: this is the directory that will be written.
        with runtime.directory('resource-reviews', candidate_id) as handle:
            directory = runtime.reviews / candidate_id
            try:
                os.stat(COMPLETION, dir_fd=handle, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise ReviewCommitError('completion evidence exists; reconcile it before retirement')
            status = supervisor.classify(directory, state, runtime=runtime, directory_fd=handle)
            if status not in ('blocked', 'unsent'):
                # done/retired need nothing; resume/commit recover by themselves.
                raise ReviewCommitError('only a blocked or unsent attempt may be retired (currently %s)' % status)
            if status == 'unsent' and not supervisor.provably_unsent(directory, runtime=runtime, directory_fd=handle):
                raise ReviewCommitError('the ledger does not prove that nothing was sent')
            try:
                failures = supervisor.retry_count(directory, 'unsent', directory_fd=handle)
                journal = 'validated'
            except (OSError, ValueError):
                # The operator is explicitly closing an already blocked attempt.
                # Preserve the bad journal; diagnostic counting must not make
                # that reconciliation exit impossible or follow a renamed path.
                failures, journal = None, 'unreadable_or_invalid'
            value = {'status': 'retired_no_resend', 'candidate_id': candidate_id,
                     'resource_state_at_retirement': state, 'operator': operator.strip(),
                     'evidence': evidence.strip(), 'closed_from': status,
                     'unsent_failures': failures, 'unsent_journal': journal,
                     'retired_at': (now or datetime.now(timezone.utc)).isoformat()}
            publish_marker(directory, RETIREMENT, value, directory_fd=handle)
            return value
    except rt.RuntimeConfigError:
        raise ReviewCommitError('the attempt directory is not safe to use') from None


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--candidate', required=True)
    parser.add_argument('--operator', required=True, help='who checked the attempt')
    parser.add_argument('--evidence', required=True, help='what was checked and found')
    rt.add_arguments(parser)
    options = parser.parse_args(arguments)
    scope = Scope('project', 'super-agent')
    context = AccessContext('owner-local', 'installation-owner', frozenset([scope]))
    try:
        runtime = rt.from_arguments(options)
        runtime.validate_layout()
        catalog = supervisor.ReadCatalog(runtime.catalog, runtime=runtime)
    except Exception:
        print('RESOURCE_REVIEW_RETIRE_REFUSED', file=sys.stderr)
        return 1
    try:
        retire(catalog, context, scope, runtime.reviews, options.candidate,
               operator=options.operator, evidence=options.evidence, runtime=runtime)
    except ReviewCommitError as error:
        print('RESOURCE_REVIEW_RETIRE_REFUSED: ' + str(error), file=sys.stderr)
        return 1
    except Exception:
        print('RESOURCE_REVIEW_RETIRE_REFUSED', file=sys.stderr)
        return 1
    finally:
        catalog.close()
    print('RESOURCE_REVIEW_RETIRED_NO_RESEND', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
