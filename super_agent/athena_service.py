"""Athena options-only authenticated inbox, no sender/model/hub credential setup.

Standalone sole Athena SDK consumer. Default --check reads only non-secret
configuration and credential metadata. Explicit --listen consumes the already
approved secret inside this process. It never forwards or executes decisions.
"""
import argparse
import fcntl
import json
import logging
import os
from pathlib import Path
import stat
import sys
from importlib.metadata import version

from .first_module import PlanningError
from .lark_choice_evidence import LarkChoiceEvidence
from .planning_identity import DecisionEndpoint, _operator
from .lark_command_events import _json
from .lark_sdk_decryptor import SDK_VERSION

APP='cli_aa614702e878de2f'


def protected(path,*,contents=False):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or not 0<s.st_size<65536:
            raise ValueError()
        return os.read(fd,65536).decode() if contents else None
    finally:os.close(fd)


def load_config(root):
    root=Path(root)
    meta=root.lstat()
    if root.is_symlink() or not stat.S_ISDIR(meta.st_mode) or meta.st_uid!=os.geteuid() or stat.S_IMODE(meta.st_mode)&0o077:
        raise PlanningError('private Athena runtime directory required')
    data=_json(protected(root/'config.json',contents=True))
    expected={'app_id','tenant_key','owner_open_id','chat_id','excluded_cards','secret_path','evidence_namespace'}
    if set(data)!=expected or data['app_id']!=APP:raise PlanningError('invalid Athena configuration')
    _operator(data['owner_open_id'])
    for key in ('tenant_key','chat_id','evidence_namespace'):
        if type(data[key]) is not str or not data[key] or len(data[key])>256:raise PlanningError('invalid Athena configuration')
    if (type(data['excluded_cards']) is not list or not data['excluded_cards']
        or any(type(c) is not int or not 1<=c<=9007199254740991 for c in data['excluded_cards'])):
        raise PlanningError('test cards must be explicitly excluded')
    if data['secret_path']!='/root/workspace/super-agent-runtime/athena-app-secret':
        raise PlanningError('only the approved Athena credential path is allowed')
    protected(data['secret_path'])  # metadata only; check mode never reads contents
    return data


class AthenaInbox:
    def __init__(self,path,config):self.path,self.config=path,config
    def receive(self,data):
        # Internal authenticated SDK hook only, not an HTTP/JSON API.
        c=self.config
        if data.get('event',{}).get('action',{}).get('value',{}).get('card') in c['excluded_cards']:
            return 'test_card_ignored'
        store=LarkChoiceEvidence(self.path,endpoint=DecisionEndpoint(c['evidence_namespace'],'athena',c['tenant_key'],c['app_id']),
            owner_open_id=c['owner_open_id'],chat_id=c['chat_id'],authority='athena-sdk',enabled=True)
        try:
            store.record_sdk_callback(data)
            return 'choice_evidence_saved'
        finally:store.close()


def listen(root,config):
    if version('lark-oapi')!=SDK_VERSION:raise PlanningError('pinned SDK required')
    import lark_oapi as lark
    from lark_oapi.core.log import logger
    from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTriggerResponse
    logger.disabled=True
    os.umask(0o077)
    fd=os.open(Path(root)/'listener.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        inbox=AthenaInbox(str(Path(root)/'choice-evidence.sqlite'),config)
        def callback(event):
            try:
                raw=lark.JSON.marshal(event)
                if type(raw) is not str or len(raw.encode())>131072:raise ValueError()
                inbox.receive(_json(raw))
            except Exception:
                # No raw SDK errors, payloads or secret-bearing URLs in logs.
                print('ATHENA_CHOICE_REJECTED',flush=True)
            return P2CardActionTriggerResponse({})
        handler=lark.EventDispatcherHandler.builder('','').register_p2_card_action_trigger(callback).build()
        client=lark.ws.Client(APP,protected(config['secret_path'],contents=True),domain=lark.LARK_DOMAIN,
            event_handler=handler,log_level=lark.LogLevel.ERROR,auto_reconnect=True)
        print('ATHENA_INBOX_STARTING_NO_SEND_NO_EXECUTION',flush=True)
        client.start()
    finally:os.close(fd)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime-dir',required=True)
    parser.add_argument('--listen',action='store_true')
    args=parser.parse_args()
    try:
        config=load_config(args.runtime_dir)
        if args.listen:listen(args.runtime_dir,config)
        else:print('ATHENA_CONFIG_VALID_METADATA_ONLY',flush=True)
        return 0
    except KeyboardInterrupt:return 130
    except Exception:
        print('ATHENA_SERVICE_UNAVAILABLE',file=sys.stderr,flush=True);return 1

if __name__=='__main__':raise SystemExit(main())
