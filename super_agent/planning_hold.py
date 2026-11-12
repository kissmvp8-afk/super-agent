"""Shared Athena control validation and fail-closed planning claim policy.

The supplied protocol only defines HOLD. No runnable state is invented here.
Callers must supply the same trusted directory as Athena's --control-dir.
"""
import json
import os
from pathlib import Path
import stat


class PlanningHoldDenied(ValueError):
    def __init__(self, message, *, reason):
        super().__init__(message)
        self.reason = reason


def load_control(root):
    root=Path(root);s=root.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError()
    fd=os.open(root/'control.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or not 0<s.st_size<4096:raise ValueError()
        value=json.loads(os.read(fd,4096))
    finally:os.close(fd)
    expected={'mode':'hold','consume_real_tasks':False,'send_questions':False,'listen_lark':False,'hub_url':'http://127.0.0.1:3350'}
    if value!=expected or any(type(value[k]) is not bool for k in ('consume_real_tasks','send_questions','listen_lark')):raise ValueError()
    return value


def require_planning_consumption(root):
    """Read on EVERY claim; the current valid protocol always refuses claims."""
    if root is None:
        raise PlanningHoldDenied('规划领取已暂停：未配置 Athena control 目录', reason='control_unavailable')
    try:
        load_control(root)
    except (OSError, ValueError, TypeError, RecursionError):
        raise PlanningHoldDenied('规划领取已暂停：control 不可读取或校验不合法', reason='control_unavailable') from None
    # Only HOLD is defined by the existing validator. A future consumption
    # protocol requires an explicit reviewed policy, not merely mode != "hold".
    raise PlanningHoldDenied('规划领取已暂停：control 为 HOLD', reason='hold')
