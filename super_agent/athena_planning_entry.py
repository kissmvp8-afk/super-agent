"""Fail-closed production lifecycle entry. Default and only current mode: hold.

The integrated planning engine is separately tested. This supervisor does not
consume tasks, select questions, create SDK listeners, read credentials or send.
Activation of actual work must add an explicit reviewed task policy, not flip a
permissive environment variable or silently import existing user backlog.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import stat
import sys
import threading
import tempfile
from urllib.request import Request,build_opener,ProxyHandler,HTTPRedirectHandler

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

def load_control(root):
    root=Path(root);s=root.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o700:raise ValueError()
    fd=os.open(root/'control.json',os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or not 0<s.st_size<4096:raise ValueError()
        value=json.loads(os.read(fd,4096))
    finally:os.close(fd)
    expected={'mode':'hold','consume_real_tasks':False,'send_questions':False,'listen_lark':False,'hub_url':'http://127.0.0.1:3350'}
    if value!=expected or any(type(value[k]) is not bool for k in ('consume_real_tasks','send_questions','listen_lark')):raise ValueError()
    return value

def acquire(root):
    fd=os.open(Path(root)/'supervisor.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600 or s.st_nlink!=1:raise ValueError()
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return fd
    except BaseException:os.close(fd);raise

def probe_hub():
    try:
        opener=build_opener(ProxyHandler({}),NoRedirect())
        url='http://127.0.0.1:3350/healthz'
        with opener.open(Request(url),timeout=3) as r:
            return r.status==200 and r.geturl()==url
    except Exception:return False

def write_status(root,online):
    data={'mode':'hold','hub_online':online is True,'consume_real_tasks':False,'send_questions':False,'listen_lark':False}
    fd,name=tempfile.mkstemp(prefix='status-',dir=root);p=Path(name)
    with os.fdopen(fd,'w') as f:json.dump(data,f);f.flush();os.fsync(f.fileno())
    os.replace(p,Path(root)/'status.json')

def run(root,stop,*,probe=probe_hub,interval=30):
    load_control(root);fd=acquire(root)
    try:
        print('ATHENA_PLANNING_HOLD_READY',flush=True)
        while not stop.is_set():
            load_control(root)  # No silent enablement through a changed config.
            write_status(root,probe())
            stop.wait(interval)
    finally:os.close(fd)

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--control-dir',required=True);parser.add_argument('--serve',action='store_true');a=parser.parse_args()
    os.umask(0o077)
    try:
        load_control(a.control_dir)
        if not a.serve:print('ATHENA_PLANNING_HOLD_CONFIG_VALID');return 0
        stop=threading.Event()
        for sig in (signal.SIGINT,signal.SIGTERM):signal.signal(sig,lambda *_:stop.set())
        run(a.control_dir,stop);return 0
    except Exception:print('ATHENA_PLANNING_ENTRY_UNAVAILABLE',file=sys.stderr);return 1
if __name__=='__main__':raise SystemExit(main())
