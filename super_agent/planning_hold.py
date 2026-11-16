"""Shared Athena control validation and fail-closed planning claim policy.

HOLD is the default and the only state the Athena entry accepts. RUN v1 (docs/planning-run-protocol.md)
is an operator-written authorization naming exact commands for at most 24 hours; it counts only when the
caller turns the code gate on (run_protocol=True), which no deployed entry does. RUN v2
(docs/planning-run-protocol-v2.md) adds the authorization of the send of named cards and is read only
when a second code gate is on (send_protocol=True); with it off a v2 document is invalid, like any other. RUN v3
(docs/planning-run-protocol-v3.md) adds the authorization of the answer to named cards and needs a third gate (listen_protocol=True).
Callers must supply the same trusted directory as Athena's --control-dir.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import stat
import sys
import threading
import time


class PlanningHoldDenied(ValueError):
    def __init__(self, message, *, reason):
        super().__init__(message)
        self.reason = reason


HOLD_DOCUMENT = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False, 'listen_lark': False,
                 'hub_url': 'http://127.0.0.1:3350'}
RUN_KEYS = {'mode', 'protocol', 'consume_real_tasks', 'send_questions', 'listen_lark', 'hub_url', 'authorization'}
AUTHORIZATION_KEYS = {'id', 'granted_by', 'granted_at', 'expires_at', 'sources', 'command_ids'}
SEND_GRANT_KEYS = {'command_id', 'decision_key', 'card_sha256', 'recipient'}
RECIPIENT_KEYS = ('tenant_id', 'chat_id', 'actor_id')
MAX_SEND_WINDOW_SECONDS = 2 * 3600
MAX_ANSWER_WINDOW_SECONDS = 24 * 3600
MAX_SEND_GRANTS = 5
MAX_ANSWER_GRANTS = 5
ANSWER_GRANT_KEYS = {'command_id', 'decision_key', 'card_sha256', 'operator'}
SOURCE_KEYS = ('tenant_id', 'app_id', 'conversation_id', 'actor_id')
MAX_WINDOW_SECONDS = 24 * 3600
_NAME = re.compile(r'[A-Za-z0-9._-]{1,64}\Z')
_TIME = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\Z')
_SHA256 = re.compile(r'[0-9a-f]{64}\Z')


@dataclass(frozen=True)
class SendGrant:
    """RUN v2: permission to send ONE named card (identified by the digest of its content) to one recipient."""
    command_id: str
    decision_key: str
    card_sha256: str
    recipient: tuple


@dataclass(frozen=True)
class AnswerGrant:
    """RUN v3: permission to accept the answer to ONE named card (identified by the digest of its content) from one operator."""
    command_id: str
    decision_key: str
    card_sha256: str
    operator: tuple


@dataclass(frozen=True)
class RunAuthorization:
    """One operator-written authorization: exact commands from exact sources, for a bounded window.
    protocol 2 adds `sends`: the exact cards that may be sent (empty for protocol 1, which never names a card)."""
    id: str
    granted_by: str
    granted_at: float
    expires_at: float
    sources: frozenset
    command_ids: frozenset
    protocol: int = 1
    sends: frozenset = frozenset()
    answers: frozenset = frozenset()


def _open_pinned_directory(root):
    """A file descriptor of the control directory, reached from / one component at a time with O_DIRECTORY|O_NOFOLLOW.

    A symlink at ANY level of the path (not only the last one) refuses, as do a relative path and '.' or '..' components. Everything
    after this is read relative to the descriptor, so renaming or replacing a directory on the path afterwards cannot redirect the read.
    The walk itself is super_agent/stable_lock.pin (one implementation for the control read and the locks)."""
    from .stable_lock import pin
    text=os.fspath(root)
    if type(text) is not str or not text.startswith('/'):raise ValueError()
    parts=[part for part in text.split('/') if part]
    if any(part in ('.','..') for part in parts):raise ValueError()
    fd,_=pin('/'+'/'.join(parts))
    return fd


def _reject_duplicate_keys(pairs):
    keys=[key for key,_ in pairs]
    if len(set(keys))!=len(keys):raise ValueError('duplicate key')
    return dict(pairs)


def _reject_constant(name):
    raise ValueError('non-standard JSON constant')


def _finite_float(text):
    value=float(text)
    if value!=value or value in (float('inf'),float('-inf')):raise ValueError('non-finite number')
    return value


def strict_json(raw):
    """Strict JSON for control documents: valid UTF-8 (no BOM), no duplicate keys at any level (the last one would silently win),
    no NaN/Infinity, no number that overflows to infinity, nothing after the value. ValueError otherwise."""
    text=raw.decode('utf-8') if type(raw) is bytes else raw
    if type(text) is not str or text.startswith('\ufeff'):raise ValueError('not strict UTF-8 JSON text')
    return json.loads(text,object_pairs_hook=_reject_duplicate_keys,parse_constant=_reject_constant,parse_float=_finite_float)


def control_key(root):
    """The one normalized key of a control directory (super_agent/stable_lock.key): used for the lock, the anchor and the read."""
    from .stable_lock import key
    return key(root)


class _Anchors(threading.local):
    """Control directories this thread has pinned by descriptor while it holds their shared control lock (super_agent/control_lock.py).
    control_key(path) -> (directory fd, (st_dev, st_ino)). While an anchor exists, the control document is read THROUGH that
    descriptor, so the lock and the read are on the same directory, not on whatever the path leads to by then."""
    def __init__(self):
        self.pinned={}


_anchors=_Anchors()


def _read_document(root):
    anchor=_anchors.pinned.get(control_key(root)) if _anchors.pinned else None
    if anchor is not None:
        # Under the shared control lock: read through the descriptor opened under it. The path must still lead to that directory;
        # if it was replaced behind the lock, nothing is read.
        directory,identity=anchor
        s=os.fstat(directory)
        now=os.lstat(control_key(root))
        if (s.st_dev,s.st_ino)!=identity or (now.st_dev,now.st_ino)!=identity:raise ValueError()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError()
        fd=os.open('control.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=directory)
    else:
        directory=_open_pinned_directory(root)
        try:
            s=os.fstat(directory)
            if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError()
            fd=os.open('control.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=directory)
        finally:os.close(directory)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or not 0<s.st_size<4096:raise ValueError()
        raw=os.read(fd,4096)
        if len(raw)!=s.st_size:raise ValueError()   # the whole file, as stat saw it
        return strict_json(raw)
    finally:os.close(fd)


def load_control(root):
    """The strict HOLD-only validator (the Athena entry's): any other document, RUN included, is invalid."""
    value=_read_document(root)
    if value!=HOLD_DOCUMENT or any(type(value[k]) is not bool for k in ('consume_real_tasks','send_questions','listen_lark')):raise ValueError()
    return value


def _timestamp(value):
    if not isinstance(value,str) or not _TIME.match(value):raise ValueError()
    return datetime.strptime(value,'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp()


def _bounded_strings(value, low, high, pattern=None):
    if type(value) is not list or not low<=len(value)<=high:raise ValueError()
    if any(type(item) is not str or not 1<=len(item)<=256 or (pattern and not pattern.match(item)) for item in value):raise ValueError()
    if len(set(value))!=len(value):raise ValueError()
    return value


def _answer_grants(value, commands):
    if type(value) is not list or len(value) > MAX_ANSWER_GRANTS:raise ValueError()
    grants, pairs = [], set()
    for item in value:
        if type(item) is not dict or set(item) != ANSWER_GRANT_KEYS:raise ValueError()
        command, key, digest, operator = item['command_id'], item['decision_key'], item['card_sha256'], item['operator']
        if any(type(x) is not str or not 1 <= len(x) <= 256 for x in (command, key)) or command not in commands:raise ValueError()
        if type(digest) is not str or not _SHA256.match(digest):raise ValueError()
        if type(operator) is not dict or set(operator) != set(RECIPIENT_KEYS) or any(type(operator[k]) is not str or not 1 <= len(operator[k]) <= 256 for k in RECIPIENT_KEYS):raise ValueError()
        if (command, key) in pairs:raise ValueError()
        pairs.add((command, key))
        grants.append(AnswerGrant(command, key, digest, tuple(operator[k] for k in RECIPIENT_KEYS)))
    return frozenset(grants)


def _send_grants(value, commands, *, allow_empty=False):
    if type(value) is not list or not (0 if allow_empty else 1) <= len(value) <= MAX_SEND_GRANTS:raise ValueError()
    grants, pairs = [], set()
    for item in value:
        if type(item) is not dict or set(item) != SEND_GRANT_KEYS:raise ValueError()
        command, key, digest, recipient = item['command_id'], item['decision_key'], item['card_sha256'], item['recipient']
        if any(type(x) is not str or not 1 <= len(x) <= 256 for x in (command, key)) or command not in commands:raise ValueError()
        if type(digest) is not str or not _SHA256.match(digest):raise ValueError()
        if type(recipient) is not dict or set(recipient) != set(RECIPIENT_KEYS) or any(type(recipient[k]) is not str or not 1 <= len(recipient[k]) <= 256 for k in RECIPIENT_KEYS):raise ValueError()
        who = tuple(recipient[k] for k in RECIPIENT_KEYS)
        # The recipient is the installation's fixed decision chat and operator; it is not the command's source conversation. The sender
        # compares it with the recipient it is configured with (require_send_grant), so the control names who may receive the card.
        if (command, key) in pairs:raise ValueError()
        pairs.add((command, key))
        grants.append(SendGrant(command, key, digest, who))
    return frozenset(grants)


def parse_run_document(value, *, accept_v2=False, accept_v3=False):
    """RUN v1 (and, only with accept_v2, v2; only with accept_v3, v3) -> RunAuthorization. Every key required, nothing extra, no wildcard.
    v1: at most 24 hours, send_questions false. v2: at most 2 hours, send_questions true and 1 to 5 named cards.
    v3: send_questions and listen_lark true, 0 to 5 named cards to send and 0 to 5 to answer (at least one); at most 2 hours with a send,
    24 hours listen-only."""
    if type(value) is not dict or set(value)!=RUN_KEYS:raise ValueError()
    protocol=value['protocol']
    allowed=(1,)+((2,) if accept_v2 else ())+((3,) if accept_v3 else ())
    if type(protocol) is not int or protocol not in allowed:raise ValueError()
    v2,v3=protocol==2,protocol==3
    if (value['mode']!='run' or value['consume_real_tasks'] is not True or value['send_questions'] is not (v2 or v3)
            or value['listen_lark'] is not v3 or value['hub_url']!=HOLD_DOCUMENT['hub_url']):raise ValueError()
    grant=value['authorization']
    if type(grant) is not dict or set(grant)!=(AUTHORIZATION_KEYS|({'sends'} if v2 else set())|({'sends','answers'} if v3 else set())):raise ValueError()
    for key in ('id','granted_by'):
        if type(grant[key]) is not str or not _NAME.match(grant[key]):raise ValueError()
    granted,expires=_timestamp(grant['granted_at']),_timestamp(grant['expires_at'])
    # command_ids is validated (a list of 1 to 20 distinct strings) before anything builds a set from it or checks membership in it.
    commands=_bounded_strings(grant['command_ids'],1,20)
    if v3:
        sends=_send_grants(grant['sends'],commands,allow_empty=True)
        answers=_answer_grants(grant['answers'],commands)
        if not sends and not answers:raise ValueError()
        limit=MAX_SEND_WINDOW_SECONDS if sends else MAX_ANSWER_WINDOW_SECONDS
    else:
        sends=answers=None
        limit=MAX_SEND_WINDOW_SECONDS if v2 else MAX_WINDOW_SECONDS
    if not 0<expires-granted<=limit:raise ValueError()
    sources=grant['sources']
    if type(sources) is not list or not 1<=len(sources)<=5:raise ValueError()
    keys=[]
    for source in sources:
        if type(source) is not dict or set(source)!=set(SOURCE_KEYS) or any(type(source[k]) is not str or not 1<=len(source[k])<=256 for k in SOURCE_KEYS):raise ValueError()
        keys.append(tuple(source[k] for k in SOURCE_KEYS))
    if len(set(keys))!=len(keys):raise ValueError()
    if v2:sends=_send_grants(grant['sends'],commands)
    elif not v3:sends=frozenset()
    return RunAuthorization(grant['id'],grant['granted_by'],granted,expires,frozenset(keys),frozenset(commands),protocol,sends,answers if v3 else frozenset())


def read_control(root, *, accept_v2=False, accept_v3=False):
    """('hold', None) or ('run', RunAuthorization). ValueError/OSError for anything else."""
    value=_read_document(root)
    if value==HOLD_DOCUMENT and all(type(value[k]) is bool for k in ('consume_real_tasks','send_questions','listen_lark')):
        return 'hold',None
    return 'run',parse_run_document(value,accept_v2=accept_v2,accept_v3=accept_v3)


def require_run_authorization(root, *, run_protocol=False, accept_v2=False, accept_v3=False, now=None):
    """The RunAuthorization in force right now, or PlanningHoldDenied. HOLD, anything invalid, the code gate off and an
    expired or not yet valid window all refuse. Used before anything that takes work (a claim, a hub lease)."""
    if root is None:
        raise PlanningHoldDenied('规划领取已暂停：未配置 Athena control 目录', reason='control_unavailable')
    try:
        kind, authorization = read_control(root, accept_v2=accept_v2, accept_v3=accept_v3)
    except (OSError, ValueError, TypeError, RecursionError):
        raise PlanningHoldDenied('规划领取已暂停：control 不可读取或校验不合法', reason='control_unavailable') from None
    if kind == 'hold':
        raise PlanningHoldDenied('规划领取已暂停：control 为 HOLD', reason='hold')
    if run_protocol is not True:
        raise PlanningHoldDenied('规划领取已暂停：RUN 协议未启用', reason='control_unavailable')
    moment = time.time() if now is None else now
    if not authorization.granted_at <= moment < authorization.expires_at:
        raise PlanningHoldDenied('规划领取已暂停：授权不在有效期内', reason='authorization_expired')
    return authorization


def require_planning_consumption(root, *, command_id=None, run_protocol=False, accept_v2=False, accept_v3=False, now=None):
    """Read on EVERY claim. Returns the RunAuthorization that permits it, or raises PlanningHoldDenied.

    HOLD, and any RUN document while run_protocol is off, always refuse. With run_protocol on, a claim
    needs a valid RUN document, inside its window, that names this command. Source is checked by the caller.
    """
    authorization = require_run_authorization(root, run_protocol=run_protocol, accept_v2=accept_v2, accept_v3=accept_v3, now=now)
    if command_id not in authorization.command_ids:
        raise PlanningHoldDenied('规划领取已暂停：命令不在授权范围内', reason='not_authorized')
    return authorization


def classify(root, *, run_protocol=False, now=None):
    """Read-only state name for operators: hold, run_authorized, run_expired, run_disabled or invalid."""
    try:
        kind, authorization = read_control(root)
    except (OSError, ValueError, TypeError, RecursionError):
        return 'invalid'
    if kind == 'hold':
        return 'hold'
    if run_protocol is not True:
        return 'run_disabled'
    moment = time.time() if now is None else now
    return 'run_authorized' if authorization.granted_at <= moment < authorization.expires_at else 'run_expired'


def main(arguments=None):
    import argparse
    parser = argparse.ArgumentParser(description='Print the control state; changes nothing.')
    parser.add_argument('--control-dir', required=True)
    parser.add_argument('--run-protocol', action='store_true', help='classify as the code gate on would')
    options = parser.parse_args(arguments)
    state = classify(options.control_dir, run_protocol=options.run_protocol)
    print('control_state=' + state)
    return 0 if state != 'invalid' else 1


if __name__ == '__main__':
    sys.exit(main())


def require_send_grant(root, *, command_id, decision_key, run_protocol=False, send_protocol=False, listen_protocol=False,
                       card_sha256=None, recipient=None, now=None):
    """RUN v2: the (authorization, SendGrant) that permits sending the card of this command and decision key, or PlanningHoldDenied.

    Both gates must be on. HOLD, an invalid or expired document, a v1 document (it names no card) and a document with no entry for
    this pair all refuse. With card_sha256 given, the digest must equal the authorized one ('card_changed' otherwise); with
    recipient given, it must equal the authorized recipient. Called early without them (is any send of this pair authorized?) and
    again, with them, just before the network call."""
    if send_protocol is not True:
        raise PlanningHoldDenied('规划发送已暂停：发送协议未启用', reason='control_unavailable')
    authorization = require_run_authorization(root, run_protocol=run_protocol, accept_v2=True, accept_v3=listen_protocol, now=now)
    grant = next((g for g in authorization.sends if g.command_id == command_id and g.decision_key == decision_key), None)
    if authorization.protocol not in (2, 3) or grant is None:
        raise PlanningHoldDenied('规划发送已暂停：授权未列出这张卡片', reason='send_not_authorized')
    if recipient is not None and tuple(recipient) != grant.recipient:
        raise PlanningHoldDenied('规划发送已暂停：收件人不在授权范围内', reason='send_not_authorized')
    if card_sha256 is not None and card_sha256 != grant.card_sha256:
        raise PlanningHoldDenied('规划发送已暂停：卡片内容与授权的不一致', reason='card_changed')
    return authorization, grant


def require_answer_grant(root, *, command_id, decision_key, run_protocol=False, send_protocol=False, listen_protocol=False,
                         card_sha256=None, operator=None, now=None):
    """RUN v3: the (authorization, AnswerGrant) that permits accepting the answer to the card of this command and decision key, or
    PlanningHoldDenied. All three gates must be on. HOLD, an invalid or expired document, a v1 or v2 document (they name no answer)
    and a document with no entry for this pair refuse. With card_sha256 given the digest must equal the authorized one
    ('card_changed' otherwise); with operator given, (tenant, chat, actor) must equal the authorized operator."""
    if send_protocol is not True or listen_protocol is not True:
        raise PlanningHoldDenied('规划答复已暂停：答复协议未启用', reason='control_unavailable')
    authorization = require_run_authorization(root, run_protocol=run_protocol, accept_v2=True, accept_v3=True, now=now)
    grant = next((g for g in authorization.answers if g.command_id == command_id and g.decision_key == decision_key), None)
    if authorization.protocol != 3 or grant is None:
        raise PlanningHoldDenied('规划答复已暂停：授权未列出这张卡片的答复', reason='answer_not_authorized')
    if operator is not None and tuple(operator) != grant.operator:
        raise PlanningHoldDenied('规划答复已暂停：答复人不在授权范围内', reason='answer_not_authorized')
    if card_sha256 is not None and card_sha256 != grant.card_sha256:
        raise PlanningHoldDenied('规划答复已暂停：卡片内容与授权的不一致', reason='card_changed')
    return authorization, grant
