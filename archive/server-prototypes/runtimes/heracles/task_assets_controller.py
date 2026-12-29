"""One exact internal asset proposal, never a task-discovery or card-sending loop."""
from super_agent.asset_quarantine import AssetError


def advance_exact_request(bridge, request_id):
    """Called by the trusted planner only for its previously proposed request.

    Pending means no accepted answer exists, not permission to ask again.
    Invalid/revoked evidence raises and leaves the receiving gate unchanged.
    This function does not fetch, inspect, release or forward attachment bytes.
    """
    row = bridge.db.execute(
        'SELECT payload FROM asset_proposals WHERE request_id=?', (request_id,)
    ).fetchone()
    if row is None:
        raise AssetError('explicit existing proposal required')
    import json
    proposal = json.loads(row[0])
    status = bridge.receiver.request_status(request_id)
    if status['state'] in ('request_expired', 'request_cancelled', 'download_outcome_unresolved'):
        return status
    answer = bridge.planning.execute(
        'SELECT status FROM planning_answers WHERE question_id=?',
        (proposal['question_id'],)
    ).fetchone()
    if answer is None or answer['status'] != 'decision_recorded':
        return {'request_id': request_id, 'state': 'awaiting_authenticated_answer'}
    assets = bridge.db.execute(
        'SELECT asset_id FROM assets WHERE request_id=?', (request_id,)
    ).fetchall()
    if len(assets) > 1:
        raise AssetError('ambiguous task attachment')
    if not assets:
        bridge.select_from_authenticated_answer(request_id)
        return status
    # Revalidate exact authorization and revocation, but do not reopen or select
    # the expired request just to read its already-committed quarantine receipt.
    bridge.select_from_authenticated_answer(request_id, validate_only=True)
    return bridge.quarantine_receipt(assets[0]['asset_id'])
