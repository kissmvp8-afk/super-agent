"""Antigravity public-metadata analysis; output never selects a resource."""
import json
import subprocess
from datetime import datetime, timezone


def analyze(catalog, context, scope, candidate_id, *, binary, cwd, execute=subprocess.run):
    item = catalog.get(context, scope, candidate_id)
    if item['state'] != 'pending':
        raise ValueError('only pending candidates may be analyzed')
    catalog.db.execute('''CREATE TABLE IF NOT EXISTS resource_analysis_runs
        (candidate_id TEXT PRIMARY KEY, status TEXT NOT NULL, result TEXT, updated_at TEXT NOT NULL)''')
    catalog.db.commit()
    with catalog.db:
        inserted = catalog.db.execute('INSERT OR IGNORE INTO resource_analysis_runs VALUES (?,?,?,?)',
            (candidate_id, 'started', None, datetime.now(timezone.utc).isoformat())).rowcount
    if not inserted:
        return {'status': 'already_attempted', 'candidate_id': candidate_id, 'previous_status': catalog.db.execute('SELECT status FROM resource_analysis_runs WHERE candidate_id=?', (candidate_id,)).fetchone()[0]}
    # Only allowlisted public repository identity. No user messages, files, secrets,
    # free-form external descriptions or private source code are sent to the agent.
    facts = {key: item[key] for key in ('repository', 'revision', 'license_id')}
    prompt = ('Analyze this public GitHub resource metadata for a development resource library. '
              'Use only the provided facts and clearly label unknowns. Do not use any tools, '
              'read local files, browse, execute commands, change files or configuration, or select '
              'the item for the owner. In concise Chinese explain possible usefulness and what '
              'still needs verification. Return structured JSON with response (full analysis), '
              'can_do (one grounded Chinese sentence, at most 100 characters, what it can do), '
              'advantages (one grounded Chinese sentence, at most 100 characters, advantages). '
              'Keep uncertainties in the full response; do not invent benefits. '
              'Never claim code or license review was completed. Facts: '
              + json.dumps(facts))
    schema = {'type':'object','properties':{key:{'type':'string','maxLength':8000 if key=='response' else 100} for key in ('response','can_do','advantages')},'required':['response','can_do','advantages'],'additionalProperties':False}
    command = [str(binary), '--mode', 'plan', '--disable-slash-commands', '--print', prompt,
               '--output-format', 'json', '--json-schema', json.dumps(schema), '--print-timeout', '90s']
    status, result = 'failed', None
    try:
        completed = execute(command, cwd=str(cwd), stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=110, check=False)
        if completed.returncode == 0 and len(completed.stdout) <= 65536:
            envelope = json.loads(completed.stdout)
            structured = envelope.get('structured_output')
            if structured is None:
                structured = json.loads(envelope.get('response', ''))
            response = structured.get('response') if isinstance(structured,dict) else None
            from .resource_card_presentation import concise_resource_text
            concise_resource_text(can_do=structured.get('can_do'), advantages=structured.get('advantages'))
            if envelope.get('status') == 'SUCCESS' and isinstance(response, str) and 0 < len(response) <= 8000:
                status, result = 'completed', json.dumps({'response': response, 'can_do':structured['can_do'], 'advantages':structured['advantages'],
                    'source': 'Antigravity user-configured model; public metadata only',
                    'selection': 'pending owner decision'}, ensure_ascii=False)
    except subprocess.TimeoutExpired:
        status = 'uncertain'
    except (OSError, ValueError, TypeError, AttributeError):
        status = 'failed'
    with catalog.db:
        catalog.db.execute('UPDATE resource_analysis_runs SET status=?,result=?,updated_at=? WHERE candidate_id=?',
            (status, result, datetime.now(timezone.utc).isoformat(), candidate_id))
    return {'candidate_id': candidate_id, 'status': status}
