"""Serial resource reviews. Restart delivered listeners, never retry a send.

Run only from the trusted deployment with the existing installation binding.
No credentials, model calls or platform API calls in this controller.
"""
import argparse
import fcntl
import json
import os
import re
import sqlite3
import stat
import subprocess
import sys
import time
from pathlib import Path
from super_agent.knowledge import AccessContext, Scope
from resource_review_queue import pending_reviews

ROOT = Path('/root/workspace/athena-runtime/resource-reviews')
CATALOG = Path('/root/workspace/super-agent-runtime/resource-catalog/state/catalog.sqlite')


def readonly(path):
    db = sqlite3.connect(path.resolve().as_uri()+'?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return db


def classify(directory, catalog_state):
    """Return done/resume/blocked. Uncertainty never authorizes another send."""
    try:
        st = directory.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) != 0o700:
            return 'blocked'
        completion = directory/'completion.json'
        if completion.exists():
            value = json.loads(completion.read_text())
            if (value.get('candidate_id') == directory.name and
                value.get('status') == 'decision_recorded' and
                value.get('resource_state') == catalog_state and
                catalog_state in ('selected','rejected','deferred')):
                return 'done'
            return 'blocked'
        if catalog_state != 'pending':
            return 'blocked'
        db = readonly(directory/'planning.db')
        try:
            phases = db.execute('SELECT phase FROM athena_active_task').fetchall()
            sends = db.execute('SELECT state FROM planning_card_send_attempts').fetchall()
            answers = db.execute('SELECT count(*) FROM planning_answers').fetchone()[0]
            if len(phases)==1 and phases[0]['phase']=='sent' and len(sends)==1 and sends[0]['state']=='delivered' and answers==0:
                return 'resume'
        finally:
            db.close()
    except (OSError,ValueError,sqlite3.Error):
        pass
    return 'blocked'


class ReadCatalog:
    """Read-only facade used by the shared selection/contract builder."""
    def __init__(self,path): self.db=readonly(path)
    def get(self,context,scope,candidate_id):
        row=self.db.execute('SELECT payload,state FROM resource_candidates WHERE id=? AND tenant=? AND scope_kind=? AND scope_id=?',(candidate_id,context.tenant_id,scope.kind,scope.identifier)).fetchone()
        if row is None:raise LookupError('candidate not visible')
        return dict(id=candidate_id,state=row['state'],**json.loads(row['payload']))
    def search(self,context,scope,**kwargs):
        rows=self.db.execute("SELECT id FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state='pending' ORDER BY id LIMIT 100",(context.tenant_id,scope.kind,scope.identifier)).fetchall()
        return [self.get(context,scope,r['id']) for r in rows]


def next_action(catalog,context,scope,root):
    unresolved=[]
    for directory in sorted(root.iterdir()):
        if not re.fullmatch('[0-9a-f]{64}',directory.name):continue
        try:state=catalog.get(context,scope,directory.name)['state']
        except (LookupError,ValueError):return ('blocked',None)
        status=classify(directory,state)
        if status!='done':unresolved.append((status,directory.name))
    if len(unresolved)>1:return ('blocked',None)
    if unresolved:return unresolved[0]
    ready=pending_reviews(catalog,context,scope,root,limit=1)
    return ('send',ready[0]['candidate_id']) if ready else ('idle',None)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--enabled',action='store_true')
    args=parser.parse_args()
    if not args.enabled:raise SystemExit('explicit enable required')
    os.umask(0o077)
    ROOT.mkdir(mode=0o700,exist_ok=True)
    st=ROOT.lstat()
    assert stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o700
    fd=os.open(ROOT/'supervisor.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    scope=Scope('project','super-agent')
    context=AccessContext('owner-local','installation-owner',frozenset([scope]))
    driver=Path(__file__).with_name('resource_queue_card_review.py')
    last=None
    while True:
        catalog=ReadCatalog(CATALOG)
        try:action,candidate=next_action(catalog,context,scope,ROOT)
        finally:catalog.db.close()
        if action!=last:print('RESOURCE_QUEUE_'+action.upper(),flush=True);last=action
        if action in ('send','resume'):
            command=[sys.executable,str(driver),'--candidate',candidate]
            if action=='resume':command.append('--resume-sent')
            # Child's own 960-second alarm bounds it. No overlapping child or
            # send retry; next loop must reread the authoritative ledgers.
            subprocess.run(command,check=False)
        time.sleep(30)

if __name__=='__main__':main()
