"""Synthetic control documents for remaining desktop/HOLD-reader tests.

Never a deployment tool: it writes only into temporary directories. The original
helper that took the server control lock lives in
archive/server-prototypes/tests/run_control.py.
"""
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


def write_control(root, document, *, timeout=30):
    """Atomically replace control.json inside an owner-only control directory."""
    del timeout  # kept so existing callers can still pass the old keyword
    root = Path(root)
    os.chmod(root, 0o700)
    data = json.dumps(document).encode('utf-8')
    path = root / 'control.json.new'
    path.write_bytes(data)
    path.chmod(0o600)
    os.replace(path, root / 'control.json')


def run_v2_document(commands, sources, sends, *, granted_at, ttl=1800, authorization_id='auth-v2'):
    document = run_document(commands, sources, granted_at=granted_at, ttl=ttl, authorization_id=authorization_id)
    document['protocol'] = 2
    document['send_questions'] = True
    document['authorization']['sends'] = list(sends)
    return document


def send_grant(command_id, decision_key, card_sha256, recipient):
    return {'command_id': command_id, 'decision_key': decision_key, 'card_sha256': card_sha256,
            'recipient': dict(zip(('tenant_id', 'chat_id', 'actor_id'), recipient))}


def run_v3_document(commands, sources, sends, answers, *, granted_at, ttl=1800, authorization_id='auth-v3'):
    document = run_v2_document(commands, sources, sends, granted_at=granted_at, ttl=ttl, authorization_id=authorization_id)
    document['protocol'] = 3
    document['listen_lark'] = True
    document['authorization']['answers'] = list(answers)
    return document


def answer_grant(command_id, decision_key, card_sha256, operator):
    return {'command_id': command_id, 'decision_key': decision_key, 'card_sha256': card_sha256,
            'operator': dict(zip(('tenant_id', 'chat_id', 'actor_id'), operator))}
