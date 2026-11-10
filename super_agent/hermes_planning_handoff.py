"""Explicit read-only transfer of an already authenticated Hermes root command.

No inbox scan, command parser, model, question selection, outward event or send.
Trusted installation chooses an exact command ID. Both existing Hermes ledgers
must independently contain the same accepted original intent. Their files are
never changed. User text is preserved byte-for-byte and never logged.
"""
from dataclasses import asdict
import json
import os
from pathlib import Path
import sqlite3
import stat
from urllib.parse import quote
from .command_inbox import Source,Intent
from .first_module import PlanningError
from .planning_identity import _digest

MAX_HOPS=8

def _private(path):
    p=Path(path);s=p.lstat()
    if (not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_uid!=os.geteuid() or stat.S_IMODE(s.st_mode)!=0o600
        ):
        raise PlanningError('protected source ledger required')
    for directory in p.absolute().parents:
        d=directory.lstat()
        if not stat.S_ISDIR(d.st_mode) or d.st_uid!=os.geteuid() or stat.S_IMODE(d.st_mode)&0o022:
            raise PlanningError('source ledger directory is not protected')
        if not stat.S_IMODE(d.st_mode)&0o077:break
    else:raise PlanningError('private source ancestor required')
    for suffix in ('-wal','-shm'):
        companion=Path(str(p)+suffix)
        if companion.exists():
            c=companion.lstat()
            if not stat.S_ISREG(c.st_mode) or c.st_uid!=os.geteuid() or stat.S_IMODE(c.st_mode)!=0o600:
                raise PlanningError('unprotected SQLite companion')
    return (s.st_dev,s.st_ino)

def _read(path):
    identity=_private(path)
    db=sqlite3.connect('file:'+quote(str(Path(path).absolute()),safe='/')+'?mode=ro',uri=True,timeout=10)
    db.row_factory=sqlite3.Row
    db.execute('PRAGMA query_only=ON');db.execute('BEGIN')
    if _private(path)!=identity:db.close();raise PlanningError('source ledger changed')
    return db

class HermesPlanningHandoff:
    def __init__(self,inbox_path,intake_path,*,owner,target,excluded_command_ids=(),enabled=False):
        if type(owner) is not Source or type(enabled) is not bool:raise PlanningError('explicit owner required')
        if owner not in target.allowed:raise PlanningError('target owner mismatch')
        self.inbox,self.intake=str(inbox_path),str(intake_path)
        if Path(self.inbox).resolve()==Path(self.intake).resolve():raise PlanningError('two independent source ledgers required')
        target_path=next(r[2] for r in target.db.execute('PRAGMA database_list') if r[1]=='main')
        if any(Path(p).resolve()==Path(target_path).resolve() for p in (self.inbox,self.intake)):
            raise PlanningError('source ledgers must remain read only')
        self.owner,self.target,self.enabled=owner,target,enabled
        self.excluded=frozenset(excluded_command_ids)
        target.db.execute('''CREATE TABLE IF NOT EXISTS hermes_planning_handoffs(
          command_id TEXT PRIMARY KEY, source_task_id TEXT NOT NULL,
          original_digest TEXT NOT NULL, source_hops INTEGER NOT NULL CHECK(source_hops=0),
          hops INTEGER NOT NULL CHECK(hops=1 AND hops<=8),
          max_hops INTEGER NOT NULL CHECK(max_hops=8), kind TEXT NOT NULL CHECK(kind='authenticated_root_command'))''')
        target.db.commit()
    def transfer_one(self,command_id,*,expected_digest=None):
        if not self.enabled:raise PlanningError('Hermes handoff disabled')
        if type(command_id) is not str or not command_id.strip() or len(command_id)>256 or command_id in self.excluded:
            raise PlanningError('explicit non-test command identity required')
        inbox=intake=None
        try:
            inbox=_read(self.inbox);intake=_read(self.intake)
            a=inbox.execute('SELECT * FROM command_intents WHERE command_id=?',(command_id,)).fetchone()
            b=intake.execute('SELECT * FROM planning_intake WHERE command_id=?',(command_id,)).fetchone()
            if not a or not b or a['state']!='accepted' or b['state'] not in ('awaiting_planning','planning_claimed'):raise ValueError()
            fields=('command_id','tenant_id','app_id','conversation_id','actor_id','message_id','text')
            if any(a[k]!=b[k] for k in fields):raise ValueError()
            source=Source(a['tenant_id'],a['app_id'],a['conversation_id'],a['actor_id'])
            if source!=self.owner or a['text']=='HERMES-INTAKE-20261106-A':raise ValueError()
            intent=Intent(command_id,source,a['message_id'],a['text'])
            source_task=b['task_id'];digest=_digest(asdict(intent))
        except Exception:raise PlanningError('matching authenticated root command evidence unavailable') from None
        finally:
            if inbox:inbox.close()
            if intake:intake.close()
        if expected_digest is not None and expected_digest!=digest:
            raise PlanningError('command differs from explicitly selected policy')
        # Pure local idempotent writes. A crash here can be reconciled by exact
        # command identity; never translates to replaying a send or execution.
        old=self.target.db.execute('SELECT * FROM hermes_planning_handoffs WHERE command_id=?',(command_id,)).fetchone()
        if old and (old['original_digest']!=digest or old['source_task_id']!=source_task):
            raise PlanningError('source task changed after handoff')
        self.target.accept_intent(intent)
        with self.target.db:
            self.target.db.execute('INSERT OR IGNORE INTO hermes_planning_handoffs VALUES (?,?,?,0,1,8,\'authenticated_root_command\')',(command_id,source_task,digest))
            row=self.target.db.execute('SELECT * FROM hermes_planning_handoffs WHERE command_id=?',(command_id,)).fetchone()
            if row['original_digest']!=digest or row['source_task_id']!=source_task:raise PlanningError('handoff conflict')
        request=self.target.get(command_id)
        return {'task_id':request.task_id,'command_id':command_id,'state':request.state,'hops':1,'max_hops':MAX_HOPS,
                'original_preserved':True,'question_sent':False,'execution_verified':False}
