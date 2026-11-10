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
from datetime import datetime, timezone
import re
import sys

from super_agent.knowledge import AccessContext, Scope
from resource_review_commit import RETIREMENT, ReviewCommitError, publish_marker
import resource_review_supervisor as supervisor


def retire(catalog, context, scope, root, candidate_id, *, operator, evidence, now=None):
    """Mark one blocked attempt as closed. Only a blocked attempt qualifies."""
    if not isinstance(candidate_id, str) or not re.fullmatch('[0-9a-f]{64}', candidate_id):
        raise ReviewCommitError('exact candidate required')
    for value, limit in ((operator, 100), (evidence, 2000)):
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or any(ord(character) < 32 and character != '\n' for character in value)):
            raise ReviewCommitError('operator and evidence text required')
    directory = root / candidate_id
    if directory.is_symlink() or not directory.is_dir():
        raise ReviewCommitError('no attempt directory for this candidate')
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
    options = parser.parse_args(arguments)
    scope = Scope('project', 'super-agent')
    context = AccessContext('owner-local', 'installation-owner', frozenset([scope]))
    try:
        catalog = supervisor.ReadCatalog(supervisor.CATALOG)
    except Exception:
        print('RESOURCE_REVIEW_RETIRE_REFUSED', file=sys.stderr)
        return 1
    try:
        retire(catalog, context, scope, supervisor.ROOT, options.candidate,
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
