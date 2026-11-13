"""Synthetic RUN control documents for tests. Never a deployment tool: it writes only into temporary directories."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path

HOLD = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False,
        'listen_lark': False, 'hub_url': 'http://127.0.0.1:3350'}


def stamp(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def source_entry(source):
    return {'tenant_id': source.tenant_id, 'app_id': source.app_id,
            'conversation_id': source.conversation_id, 'actor_id': source.actor_id}


def run_document(commands, sources, *, granted_at, ttl=3600, authorization_id='auth-1', granted_by='owner'):
    return {'mode': 'run', 'protocol': 1, 'consume_real_tasks': True, 'send_questions': False,
            'listen_lark': False, 'hub_url': 'http://127.0.0.1:3350',
            'authorization': {'id': authorization_id, 'granted_by': granted_by, 'granted_at': stamp(granted_at),
                              'expires_at': stamp(granted_at + ttl), 'sources': [source_entry(s) for s in sources],
                              'command_ids': list(commands)}}


def write_control(root, document):
    """Atomic replace, owner-only, as the protocol asks an operator to do."""
    root = Path(root)
    os.chmod(root, 0o700)
    temporary = root / 'control.json.new'
    temporary.write_text(json.dumps(document), encoding='utf-8')
    temporary.chmod(0o600)
    os.replace(temporary, root / 'control.json')


def authorize(root, commands, sources, *, ttl=3600, authorization_id='auth-test'):
    """A RUN authorization around the real clock, for tests whose claims use the default clock."""
    import time
    os.makedirs(root, exist_ok=True)
    write_control(root, run_document(commands, sources, granted_at=time.time() - 60, ttl=ttl, authorization_id=authorization_id))
