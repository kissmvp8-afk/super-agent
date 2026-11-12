"""Bounded review selection only. Does not send, retry, or start listeners."""
import re
from pathlib import Path
from resource_decision_bridge import catalog_question, digest

# The owner already answered for these repositories. A later revision of the
# same repository is a new catalog candidate, but it must not put another card
# for an already accepted or refused project in front of the owner by itself.
SETTLED = ('selected', 'rejected')
PAGE = 100
MAX_PAGES = 50   # 5000 candidates; beyond that the queue stops and says so


def all_candidates(catalog, context, scope, state):
    """Every candidate in one state, read page by page in a stable order.

    Raises ValueError when the catalog cannot page or the bound is exceeded: a
    partial list must never be mistaken for the whole queue.
    """
    items = []
    for page in range(MAX_PAGES):
        arguments = {'state': state, 'limit': PAGE}
        if page:
            arguments['offset'] = page * PAGE
        try:
            chunk = catalog.search(context, scope, **arguments)
        except TypeError:
            raise ValueError('catalog cannot page through all candidates') from None
        items.extend(chunk)
        if len(chunk) < PAGE:
            return items
    raise ValueError('candidate set exceeds the bounded queue size')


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

    Fails closed when the read cannot cover every decided item.
    """
    names = set()
    for state in SETTLED:
        names.update(str(item['repository']).lower() for item in all_candidates(catalog, context, scope, state)
                     if item.get('state') == state)
    return names


def _carded(state_root, candidate_id):
    """True when this candidate has a review directory: a card was, or may have been, sent for it."""
    if not re.fullmatch('[0-9a-f]{64}', str(candidate_id)):
        return False
    directory = Path(state_root) / candidate_id
    return directory.exists() or directory.is_symlink()


def pending_reviews(catalog, context, scope, state_root, *, limit=10):
    if type(limit) is not int or not 1 <= limit <= 10:
        raise ValueError('at most ten items')
    settled = settled_repositories(catalog, context, scope)
    candidates = [candidate for candidate in all_candidates(catalog, context, scope, 'pending')
                  if candidate.get('state') == 'pending']
    # One card per repository, whatever its revisions: a repository whose card is out (or whose
    # attempt needs reconciliation) is not asked about again through a duplicate candidate.
    asked = {str(candidate.get('repository')).lower() for candidate in candidates
             if _carded(state_root, candidate.get('id'))}
    ready = []
    for candidate in candidates:
        repository = str(candidate.get('repository')).lower()
        if repository in settled or repository in asked:
            continue
        try:
            item = review_target(catalog, context, scope, candidate['id'], state_root)
        except (ValueError, KeyError, TypeError):
            continue
        ready.append(item)
        asked.add(repository)
        if len(ready) == limit:
            break
    return ready
