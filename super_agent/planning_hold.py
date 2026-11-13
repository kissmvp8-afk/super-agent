"""Shared Athena control validation and fail-closed planning claim policy.

HOLD is the default and the only state the Athena entry accepts. RUN v1 (docs/planning-run-protocol.md)
is an operator-written authorization naming exact commands for at most 24 hours; it counts only when the
caller turns the code gate on (run_protocol=True), which no deployed entry does.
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
import time


class PlanningHoldDenied(ValueError):
    def __init__(self, message, *, reason):
        super().__init__(message)
        self.reason = reason


HOLD_DOCUMENT = {'mode': 'hold', 'consume_real_tasks': False, 'send_questions': False, 'listen_lark': False,
                 'hub_url': 'http://127.0.0.1:3350'}
RUN_KEYS = {'mode', 'protocol', 'consume_real_tasks', 'send_questions', 'listen_lark', 'hub_url', 'authorization'}
AUTHORIZATION_KEYS = {'id', 'granted_by', 'granted_at', 'expires_at', 'sources', 'command_ids'}
SOURCE_KEYS = ('tenant_id', 'app_id', 'conversation_id', 'actor_id')
MAX_WINDOW_SECONDS = 24 * 3600
_NAME = re.compile(r'[A-Za-z0-9._-]{1,64}\Z')
_TIME = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\Z')


@dataclass(frozen=True)
class RunAuthorization:
    """One operator-written authorization: exact commands from exact sources, for a bounded window."""
    id: str
    granted_by: str
    granted_at: float
    expires_at: float
    sources: frozenset
    command_ids: frozenset


def _read_document(root):
    root=Path(root);s=root.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError()
    fd=os.open(root/'control.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or not 0<s.st_size<4096:raise ValueError()
        return json.loads(os.read(fd,4096))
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


def parse_run_document(value):
    """RUN v1 -> RunAuthorization. Every key required, nothing extra, no wildcard, at most 24 hours."""
    if type(value) is not dict or set(value)!=RUN_KEYS:raise ValueError()
    if (value['mode']!='run' or type(value['protocol']) is not int or value['protocol']!=1
            or value['consume_real_tasks'] is not True or value['send_questions'] is not False
            or value['listen_lark'] is not False or value['hub_url']!=HOLD_DOCUMENT['hub_url']):raise ValueError()
    grant=value['authorization']
    if type(grant) is not dict or set(grant)!=AUTHORIZATION_KEYS:raise ValueError()
    for key in ('id','granted_by'):
        if type(grant[key]) is not str or not _NAME.match(grant[key]):raise ValueError()
    granted,expires=_timestamp(grant['granted_at']),_timestamp(grant['expires_at'])
    if not 0<expires-granted<=MAX_WINDOW_SECONDS:raise ValueError()
    sources=grant['sources']
    if type(sources) is not list or not 1<=len(sources)<=5:raise ValueError()
    keys=[]
    for source in sources:
        if type(source) is not dict or set(source)!=set(SOURCE_KEYS) or any(type(source[k]) is not str or not 1<=len(source[k])<=256 for k in SOURCE_KEYS):raise ValueError()
        keys.append(tuple(source[k] for k in SOURCE_KEYS))
    if len(set(keys))!=len(keys):raise ValueError()
    commands=_bounded_strings(grant['command_ids'],1,20)
    return RunAuthorization(grant['id'],grant['granted_by'],granted,expires,frozenset(keys),frozenset(commands))


def read_control(root):
    """('hold', None) or ('run', RunAuthorization). ValueError/OSError for anything else."""
    value=_read_document(root)
    if value==HOLD_DOCUMENT and all(type(value[k]) is bool for k in ('consume_real_tasks','send_questions','listen_lark')):
        return 'hold',None
    return 'run',parse_run_document(value)


def require_run_authorization(root, *, run_protocol=False, now=None):
    """The RunAuthorization in force right now, or PlanningHoldDenied. HOLD, anything invalid, the code gate off and an
    expired or not yet valid window all refuse. Used before anything that takes work (a claim, a hub lease)."""
    if root is None:
        raise PlanningHoldDenied('规划领取已暂停：未配置 Athena control 目录', reason='control_unavailable')
    try:
        kind, authorization = read_control(root)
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


def require_planning_consumption(root, *, command_id=None, run_protocol=False, now=None):
    """Read on EVERY claim. Returns the RunAuthorization that permits it, or raises PlanningHoldDenied.

    HOLD, and any RUN document while run_protocol is off, always refuse. With run_protocol on, a claim
    needs a valid RUN document, inside its window, that names this command. Source is checked by the caller.
    """
    authorization = require_run_authorization(root, run_protocol=run_protocol, now=now)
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
