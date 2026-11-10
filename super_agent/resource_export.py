"""Prepare approved public resource indexes; no Git transport or credentials."""
import hashlib
import json
from .knowledge import KnowledgeStore

DESTINATION = 'kissmvp8-afk/open-source-resource-library'


def approved_index(catalog, context, scope):
    identity = KnowledgeStore._scope(context, scope)
    count = catalog.db.execute('SELECT count(*) FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state=?', (*identity, 'selected')).fetchone()[0]
    if count > 100:
        raise ValueError('export requires pagination before exceeding 100 approved resources')
    items = []
    for candidate in catalog.search(context, scope, state='selected', limit=100):
        decision = catalog.db.execute('SELECT event_id FROM resource_decisions WHERE tenant=? AND candidate_id=? AND decision=?',
                                      (context.tenant_id, candidate['id'], 'selected')).fetchall()
        if len(decision) != 1:
            raise PermissionError('selected item requires a unique trusted decision ledger entry')
        observations = catalog.db.execute('SELECT repository_id,evidence FROM resource_observations WHERE candidate_id=?',
                                          (candidate['id'],)).fetchall()
        valid = []
        for observation in observations:
            evidence = json.loads(observation['evidence'])
            if evidence.get('visibility') == 'public' and str(evidence.get('repository','')).lower() == candidate['repository'] and evidence.get('revision') == candidate['revision']:
                valid.append(observation)
        if len(valid) != 1:
            raise PermissionError('approved export requires exact public repository evidence')
        # No actor identifiers, callback records, private summaries, or database copies.
        items.append({'repository_id':valid[0]['repository_id'],
                      'repository':candidate['repository'],
                      'url':'https://github.com/'+candidate['repository'],
                      'revision':candidate['revision'],'license_id':candidate['license_id'],
                      'selection_ref':candidate['id'],
                      'notice':'Owner-selected resource; code safety and license suitability not certified.'})
    payload = {'schema_version':1,'destination':DESTINATION,'resources':items}
    content = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)+'\n'
    return {'content':content,'sha256':hashlib.sha256(content.encode()).hexdigest(),'count':len(items)}
