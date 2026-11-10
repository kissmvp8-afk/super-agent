"""Bounded review selection only. Does not send, retry, or start listeners."""
import re
from pathlib import Path
from resource_decision_bridge import catalog_question, digest

# The owner already answered for these repositories. A later revision of the
# same repository is a new catalog candidate, but it must not put another card
# for an already accepted or refused project in front of the owner by itself.
SETTLED = ('selected', 'rejected')


def review_target(catalog, context, scope, candidate_id, state_root):
    if not isinstance(candidate_id, str) or not re.fullmatch('[0-9a-f]{64}', candidate_id):
        raise ValueError('exact candidate required')
    if catalog.get(context, scope, candidate_id)['state'] != 'pending':
        raise ValueError('pending candidate required')
    question = catalog_question(catalog, context, scope, candidate_id)
    if set(question.get('display_info', {})) != {'can_do', 'advantages'}:
        raise ValueError('completed short analysis required')
    # One lifetime directory per candidate, not per analysis revision: changing
    # analysis must not create a second automatic send for the same candidate.
    return {'candidate_id': candidate_id, 'question': question,
            'contract_digest': digest(question),
            'directory': str(Path(state_root) / candidate_id)}


def settled_repositories(catalog, context, scope):
    """Repositories with an accept/refuse decision at any revision.

    Fails closed when the bounded read cannot cover every decided item.
    """
    names = set()
    for state in SETTLED:
        items = catalog.search(context, scope, state=state, limit=100)
        if len(items) >= 100:
            raise ValueError('decided set exceeds one bounded page')
        names.update(item['repository'] for item in items if item.get('state') == state)
    return names


def pending_reviews(catalog, context, scope, state_root, *, limit=10):
    if type(limit) is not int or not 1 <= limit <= 10:
        raise ValueError('at most ten items')
    settled = settled_repositories(catalog, context, scope)
    ready = []
    for candidate in catalog.search(context, scope, state='pending', limit=100):
        if candidate.get('state') != 'pending' or candidate.get('repository') in settled:
            continue
        try:
            item = review_target(catalog, context, scope, candidate['id'], state_root)
        except (ValueError, KeyError, TypeError):
            continue
        # Any prior directory, including an incomplete/uncertain attempt, needs
        # reconciliation. Never silently delete or retry it.
        if Path(item['directory']).exists() or Path(item['directory']).is_symlink():
            continue
        ready.append(item)
        if len(ready) == limit:
            break
    return ready
