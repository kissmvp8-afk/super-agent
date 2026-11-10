"""Operator closure of one blocked review attempt. Never sends or resends.

A blocked attempt (unknown send, unconfirmed forwarding, damaged ledger) stops
the whole queue, because only one card may be outstanding. After checking what
actually happened, an operator records that conclusion here. The attempt's
directory and ledgers stay untouched as evidence; a marker is added beside
them. The candidate is never queued again by itself: its lifetime directory
remains, so the supervisor moves on to the next candidate.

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
from resource_review_commit import RETIREMENT, ReviewCommitError, publish_marker
import resource_review_runtime as rt
import resource_review_supervisor as supervisor


@contextmanager
def _exclusive(path):
    """Hold a lock file exclusively or fail at once; never wait and never create directories."""
    path = Path(path)
    if not path.parent.is_dir():
        raise ReviewCommitError('lock directory missing: runtime layout not as expected')
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    except OSError:
        raise ReviewCommitError('lock file unavailable') from None
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ReviewCommitError('queue is running: stop the supervisor and any sender first') from None
        yield
    finally:
        os.close(descriptor)


def retire(catalog, context, scope, root, candidate_id, *, operator, evidence, now=None):
    """Mark one blocked attempt as closed. Only a blocked attempt qualifies.

    The supervisor lock (root/supervisor.lock) and the sender lock
    (root/../state/listener.lock) must both be free for the whole check and
    write. A send that is still in flight holds the sender lock, so it cannot
    be skipped by closing its attempt; and no child can start while the marker
    is being written, because the driver re-checks for it after taking the lock.
    """
    if not isinstance(candidate_id, str) or not re.fullmatch('[0-9a-f]{64}', candidate_id):
        raise ReviewCommitError('exact candidate required')
    for value, limit in ((operator, 100), (evidence, 2000)):
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or any(ord(character) < 32 and character != '\n' for character in value)):
            raise ReviewCommitError('operator and evidence text required')
    root = Path(root)
    directory = root / candidate_id
    if directory.is_symlink() or not directory.is_dir():
        raise ReviewCommitError('no attempt directory for this candidate')
    with _exclusive(root / 'supervisor.lock'), _exclusive(root.parent / 'state' / 'listener.lock'):
        return _retire_locked(catalog, context, scope, directory, candidate_id, operator, evidence, now)


def _retire_locked(catalog, context, scope, directory, candidate_id, operator, evidence, now):
    try:
        state = catalog.get(context, scope, candidate_id)['state']
    except LookupError:
        raise ReviewCommitError('candidate not visible') from None
    status = supervisor.classify(directory, state)
    if status != 'blocked':
        # done/retired need nothing; resume/commit recover by themselves.
        raise ReviewCommitError('only a blocked attempt may be retired (currently %s)' % status)
    value = {'status': 'retired_no_resend', 'candidate_id': candidate_id,
             'resource_state_at_retirement': state, 'operator': operator.strip(),
             'evidence': evidence.strip(),
             'retired_at': (now or datetime.now(timezone.utc)).isoformat()}
    publish_marker(directory, RETIREMENT, value)
    return value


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
        catalog = supervisor.ReadCatalog(runtime.catalog)
    except Exception:
        print('RESOURCE_REVIEW_RETIRE_REFUSED', file=sys.stderr)
        return 1
    try:
        retire(catalog, context, scope, runtime.reviews, options.candidate,
               operator=options.operator, evidence=options.evidence)
    except Exception:
        print('RESOURCE_REVIEW_RETIRE_REFUSED', file=sys.stderr)
        return 1
    finally:
        catalog.db.close()
    print('RESOURCE_REVIEW_RETIRED_NO_RESEND', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
