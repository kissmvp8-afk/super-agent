"""Synthetic RUN control documents for tests. Never a deployment tool: it writes only into temporary directories."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path

HOLD = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False,
        'listen_lark': False, 'hub_url': 'http://127.0.0.1:3350'}


def control_bytes(root):
    """The bytes of the control document in `root` (test support for comparing what a harness wrote)."""
    return (Path(root) / 'control.json').read_bytes()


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
    """Atomic replace of the control document INSIDE the control directory, owner-only, under the exclusive control lock (which lives
    in the parent, super_agent/control_lock.py), as the protocol asks an operator to do. Written through the directory descriptor the
    lock yields. A consumer holding the shared lock makes this wait until its commit is durable."""
    from super_agent.control_lock import exclusive
    root = Path(root)
    os.chmod(root, 0o700)
    with exclusive(root, timeout=timeout) as directory:
        data = json.dumps(document).encode('utf-8')
        fd = os.open('control.json.new', os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            os.write(fd, data)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.chmod('control.json.new', 0o600, dir_fd=directory, follow_symlinks=False)
        os.replace('control.json.new', 'control.json', src_dir_fd=directory, dst_dir_fd=directory)


def authorize(root, commands, sources, *, ttl=3600, authorization_id='auth-test'):
    """A RUN authorization around the real clock, for tests whose claims use the default clock."""
    import time
    os.makedirs(root, exist_ok=True)
    write_control(root, run_document(commands, sources, granted_at=time.time() - 60, ttl=ttl, authorization_id=authorization_id))


def run_v2_document(commands, sources, sends, *, granted_at, ttl=1800, authorization_id='auth-v2'):
    """A RUN v2 document (docs/planning-run-protocol-v2.md): the v1 authorization plus the named cards that may be sent.
    `sends` is a list of dicts with command_id, decision_key, card_sha256 and recipient (tenant_id, chat_id, actor_id)."""
    document = run_document(commands, sources, granted_at=granted_at, ttl=ttl, authorization_id=authorization_id)
    document['protocol'] = 2
    document['send_questions'] = True
    document['authorization']['sends'] = list(sends)
    return document


def authorize_v2(root, commands, sources, sends, *, ttl=1800, authorization_id='auth-v2'):
    import time
    os.makedirs(root, exist_ok=True)
    write_control(root, run_v2_document(commands, sources, sends, granted_at=time.time() - 60, ttl=ttl,
                                        authorization_id=authorization_id))


def send_grant(command_id, decision_key, card_sha256, recipient):
    """One `sends` entry of a RUN v2 document; recipient is (tenant_id, chat_id, actor_id)."""
    return {'command_id': command_id, 'decision_key': decision_key, 'card_sha256': card_sha256,
            'recipient': dict(zip(('tenant_id', 'chat_id', 'actor_id'), recipient))}


def allow_card_send(assembly, control_dir, command_id, key, sources, *, ttl=1800, authorization_id='auth-send-test'):
    """What an operator does before a send, for a test: turn the send gate on, preview the stored question (read only) and write a
    RUN v2 document that names its digest and the sender's fixed recipient. Never used by shipped code."""
    from super_agent.planning_card_preview import preview
    assembly.workbench.intake.send_protocol = True
    shown = preview(str(assembly.path), command_id, key)
    authorize_v2(control_dir, [command_id], sources,
                 [send_grant(command_id, key, shown['card_sha256'], assembly.sender.recipient)],
                 ttl=ttl, authorization_id=authorization_id)
    return shown['card_sha256']


def run_v3_document(commands, sources, sends, answers, *, granted_at, ttl=1800, authorization_id='auth-v3'):
    """A RUN v3 document (docs/planning-run-protocol-v3.md): v2's `sends` plus the cards whose answer may be accepted.
    `answers` is a list of dicts with command_id, decision_key, card_sha256 and operator (tenant_id, chat_id, actor_id)."""
    document = run_v2_document(commands, sources, sends, granted_at=granted_at, ttl=ttl, authorization_id=authorization_id)
    document['protocol'] = 3
    document['listen_lark'] = True
    document['authorization']['answers'] = list(answers)
    return document


def authorize_v3(root, commands, sources, sends, answers, *, ttl=1800, authorization_id='auth-v3'):
    import time
    os.makedirs(root, exist_ok=True)
    write_control(root, run_v3_document(commands, sources, sends, answers, granted_at=time.time() - 60, ttl=ttl,
                                        authorization_id=authorization_id))


def answer_grant(command_id, decision_key, card_sha256, operator):
    """One `answers` entry of a RUN v3 document; operator is (tenant_id, chat_id, actor_id)."""
    return {'command_id': command_id, 'decision_key': decision_key, 'card_sha256': card_sha256,
            'operator': dict(zip(('tenant_id', 'chat_id', 'actor_id'), operator))}


def allow_card_answer(assembly, control_dir, command_id, key, sources, *, with_send=True, ttl=1800,
                      authorization_id='auth-answer-test'):
    """What an operator does before a card goes out and its click is accepted, for a test: all gates on, the stored question
    previewed (read only), and a RUN v3 document that names its digest for the send (unless with_send is false) and for the answer
    of the decision operator. Never used by shipped code."""
    from super_agent.planning_card_preview import preview
    intake = assembly.workbench.intake
    intake.send_protocol = intake.listen_protocol = True
    digest = preview(str(assembly.path), command_id, key)['card_sha256']
    who = assembly.sender.recipient
    authorize_v3(control_dir, [command_id], sources, [send_grant(command_id, key, digest, who)] if with_send else [],
                 [answer_grant(command_id, key, digest, who)], ttl=ttl, authorization_id=authorization_id)
    return digest
