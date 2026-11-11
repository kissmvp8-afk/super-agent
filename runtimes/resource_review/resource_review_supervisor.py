"""Serial resource reviews. Restart delivered listeners, never retry a send.

Run only from the trusted deployment with the existing installation binding.
No credentials, model calls or platform API calls in this controller.

One candidate directory may be unresolved at a time, so at most one card is
awaiting the owner. Each directory is classified from durable ledgers only:

- done      decision recorded in the catalog and completion published
- retired   an operator closed an unresolved attempt; it is never sent again
- resume    card delivered, no answer yet: listen again for that same card
- unsent    question published, card selection failed, and the ledger proves the
            send was never started (no attempt, binding or answer): select and
            send again. Each failed retry is recorded in the attempt directory
            (unsent-failure-N.json); with UNSENT_RETRY_LIMIT on record the attempt
            is blocked, in this process and in every later one. An operator can
            close it with resource_review_retire.py; nothing is deleted to resend.
- commit    answer recorded locally but the catalog/completion step did not
            finish: repeat that local step, with no listener and no send
- blocked   anything else, including an unknown send or forwarding outcome

A timeout, a crash or a missing receipt never becomes "send". Only a pending
candidate that has no directory at all is ever sent.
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
from resource_review_commit import COMPLETION, RETIREMENT, ReviewCommitError, read_marker
from resource_review_queue import pending_reviews
import resource_review_runtime as rt

# Failed retries of an unsent attempt are counted by files in its own directory,
# so no restart gives it fresh retries.
UNSENT_RETRY_LIMIT = 3
FAILURE_FILE = re.compile(r'unsent-failure-([1-9][0-9]*)\.json\Z')
# Failed child runs this process tolerates per action before it stops asking. A
# commit is idempotent and sends nothing, but a repeated failure needs a person.
# For 'unsent' this is only a backstop for a failure that could not be recorded.
RETRY_LIMIT = {'commit': 1, 'unsent': UNSENT_RETRY_LIMIT}
DECIDED = ('selected', 'rejected', 'deferred')
RESOLVED = ('done', 'retired')


def readonly(path):
    db = sqlite3.connect(path.resolve().as_uri()+'?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return db


def _forwarding_uncertain(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lark_choice_forwarding'").fetchone():
        return False
    return db.execute("SELECT 1 FROM lark_choice_forwarding WHERE state!='accepted'").fetchone() is not None


def unsent_failures(directory):
    """How many failed retries are on record in this attempt: regular files of the exact name."""
    try:
        names = os.listdir(directory)
    except OSError:
        return 0
    count = 0
    for name in names:
        if FAILURE_FILE.match(name):
            try:
                if stat.S_ISREG(os.lstat(os.path.join(directory, name)).st_mode):
                    count += 1
            except OSError:
                pass
    return count


def record_unsent_failure(runtime, candidate, *, exit_code):
    """Add one failure record to the attempt, never replacing or removing an earlier one."""
    from resource_review_commit import publish_marker
    with runtime.directory('resource-reviews', candidate) as handle:
        path = runtime.path('resource-reviews', candidate)
        number = unsent_failures(path) + 1
        publish_marker(path, 'unsent-failure-%d.json' % number, {
            'candidate_id': candidate, 'failure': number, 'exit_code': exit_code}, directory_fd=handle)
    return number


def provably_unsent(directory):
    """True only when the ledger shows a published question and no send record, binding or answer."""
    try:
        db = readonly(Path(directory)/'planning.db')
        try:
            phases = db.execute('SELECT phase FROM athena_active_task').fetchall()
            return (len(phases) == 1 and phases[0]['phase'] == 'question_acknowledged'
                    and db.execute('SELECT count(*) FROM planning_card_send_attempts').fetchone()[0] == 0
                    and db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0] == 0
                    and db.execute('SELECT count(*) FROM planning_answers').fetchone()[0] == 0)
        finally:
            db.close()
    except (OSError, ValueError, sqlite3.Error):
        return False


def classify(directory, catalog_state):
    """Return done/retired/resume/commit/unsent/blocked. Uncertainty never authorizes a send."""
    try:
        st = directory.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) != 0o700:
            return 'blocked'
        completion = read_marker(directory, COMPLETION)
        retirement = read_marker(directory, RETIREMENT)
        if completion is not None and retirement is not None:
            return 'blocked'
        if retirement is not None:
            if (retirement.get('candidate_id') == directory.name and
                retirement.get('status') == 'retired_no_resend'):
                return 'retired'
            return 'blocked'
        if completion is not None:
            if (completion.get('candidate_id') == directory.name and
                completion.get('status') == 'decision_recorded' and
                completion.get('resource_state') == catalog_state and
                catalog_state in DECIDED):
                return 'done'
            return 'blocked'
        db = readonly(directory/'planning.db')
        try:
            phases = db.execute('SELECT phase FROM athena_active_task').fetchall()
            sends = db.execute('SELECT state FROM planning_card_send_attempts').fetchall()
            answers = db.execute('SELECT count(*) FROM planning_answers').fetchone()[0]
            if (len(phases)==1 and phases[0]['phase']=='question_acknowledged' and not sends and answers==0
                    and db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0]==0
                    and catalog_state=='pending'):
                # Published, but the send phase never started: no attempt row, no
                # binding, no answer. Selecting a card only reads, so trying again
                # cannot duplicate anything. With the retries spent the attempt is
                # blocked, so that it stays stopped across restarts and an operator
                # can close it.
                return 'unsent' if unsent_failures(directory) < UNSENT_RETRY_LIMIT else 'blocked'
            if len(phases)!=1 or len(sends)!=1 or sends[0]['state']!='delivered':
                return 'blocked'
            # A choice whose hub write was not confirmed can be neither replayed
            # nor ignored; listening again would only reject the owner's clicks.
            if _forwarding_uncertain(db):
                return 'blocked'
            phase = phases[0]['phase']
            if phase=='sent' and answers==0 and catalog_state=='pending':
                return 'resume'
            # The answer step finished locally. Whether the catalog write or the
            # completion marker is missing, the driver repeats the same verified,
            # idempotent commit; it sends nothing and opens no connection.
            if phase=='completed' and answers==1 and (catalog_state=='pending' or catalog_state in DECIDED):
                return 'commit'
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
    def search(self,context,scope,*,state='pending',limit=100,offset=0,**kwargs):
        if (state not in ('pending',)+DECIDED or type(limit) is not int or not 1<=limit<=100
            or type(offset) is not int or offset<0):raise ValueError('bounded catalog search required')
        rows=self.db.execute("SELECT id FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state=? ORDER BY id LIMIT ? OFFSET ?",(context.tenant_id,scope.kind,scope.identifier,state,limit,offset)).fetchall()
        return [self.get(context,scope,r['id']) for r in rows]


def next_action(catalog,context,scope,root,*,failures=None):
    unresolved=[]
    for directory in sorted(root.iterdir()):
        if not re.fullmatch('[0-9a-f]{64}',directory.name):continue
        try:state=catalog.get(context,scope,directory.name)['state']
        except (LookupError,ValueError):return ('blocked',None)
        status=classify(directory,state)
        if status not in RESOLVED:unresolved.append((status,directory.name))
    if len(unresolved)>1:return ('blocked',None)
    if unresolved:
        status,candidate=unresolved[0]
        # A step that keeps failing needs a person; repeating it every cycle
        # would hide the fault behind a busy loop.
        if status in RETRY_LIMIT and (failures or {}).get((status,candidate),0)>=RETRY_LIMIT[status]:
            return ('blocked',candidate)
        return (status,candidate)
    try:ready=pending_reviews(catalog,context,scope,root,limit=1)
    except (ValueError,sqlite3.Error):return ('blocked',None)
    return ('send',ready[0]['candidate_id']) if ready else ('idle',None)


def child_command(driver,action,candidate,runtime):
    """Exact driver invocation for one action. There is no resend mode.

    The child gets the same runtime (production, or the same rehearsal layout).
    Only the actions that send need the hub database.
    """
    command=[sys.executable,str(driver),'--candidate',candidate]
    if action=='resume':command.append('--resume-sent')
    elif action=='commit':command.append('--recover-commit')
    elif action=='unsent':command.append('--send-unsent')
    elif action!='send':raise ValueError('no driver for this action')
    if action in ('send','unsent') and runtime.hub_db is None:raise ValueError('verified hub database required to send')
    return command+rt.forwarded(runtime,hub_db=action in ('send','unsent'))


def main(argv=None):
    parser=argparse.ArgumentParser()
    parser.add_argument('--enabled',action='store_true')
    parser.add_argument('--cycles',type=int,help='rehearsal only: stop after this many cycles')
    parser.add_argument('--interval',type=float,help='rehearsal only: seconds between cycles')
    rt.add_arguments(parser)
    args=parser.parse_args(argv)
    if not args.enabled:raise SystemExit('explicit enable required')
    runtime=rt.from_arguments(args)
    if not runtime.rehearsal and (args.cycles is not None or args.interval is not None):
        raise SystemExit('--cycles and --interval need --rehearsal')
    if runtime.hub_db is None:raise SystemExit('--hub-db required: the verified hub database that proves which card is ours')
    try:
        runtime.validate_layout()
        root=runtime.path('resource-reviews',create=True)
        fd=runtime.open_lock(('resource-reviews',),'supervisor.lock')
    except rt.RuntimeConfigError:
        raise SystemExit('the runtime layout is not safe to use') from None
    interval=30 if args.interval is None else args.interval
    os.umask(0o077)
    st=root.lstat()
    assert stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o700
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    scope=Scope('project','super-agent')
    context=AccessContext('owner-local','installation-owner',frozenset([scope]))
    driver=Path(__file__).with_name('resource_queue_card_review.py')
    last=None;failures={};cycle=0
    while args.cycles is None or cycle<args.cycles:
        cycle+=1
        try:
            # Checked again every cycle: nothing may have been swapped for a link meanwhile.
            runtime.validate_layout()
            root=runtime.path('resource-reviews')
        except rt.RuntimeConfigError:
            raise SystemExit('the runtime layout is not safe to use') from None
        # An unreadable catalog is a blocked queue, not a reason to exit and be
        # restarted in a loop; nothing is sent while it cannot be read.
        try:catalog=ReadCatalog(runtime.catalog)
        except sqlite3.Error:action,candidate=('blocked',None)
        else:
            try:action,candidate=next_action(catalog,context,scope,root,failures=failures)
            except sqlite3.Error:action,candidate=('blocked',None)
            finally:catalog.db.close()
        if action!=last:print('RESOURCE_QUEUE_'+action.upper(),flush=True);last=action
        if action in ('send','resume','commit','unsent'):
            # Child's own listening window bounds it. No overlapping child or
            # send retry; next loop must reread the authoritative ledgers.
            done=subprocess.run(child_command(driver,action,candidate,runtime),check=False)
            if done.returncode!=0 and action in RETRY_LIMIT:
                failures[(action,candidate)]=failures.get((action,candidate),0)+1
                if action=='unsent':
                    try:record_unsent_failure(runtime,candidate,exit_code=done.returncode)
                    except (rt.RuntimeConfigError,OSError,ValueError):pass   # the in-process count still stops it
        time.sleep(interval)

if __name__=='__main__':main()
