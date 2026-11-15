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
            send again. Each retry is reserved before work in the attempt directory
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
from contextlib import ExitStack
from super_agent.confined_sqlite import connect as connect_database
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
from super_agent.command_inbox import Source
from super_agent.knowledge import AccessContext, Scope
from super_agent.planning_hold import PlanningHoldDenied
from resource_review_commit import COMPLETION, RETIREMENT, ReviewCommitError, read_marker
from resource_review_commit import require_commit_authorization, COMMIT_PAUSED
from resource_review_queue import pending_reviews
import resource_review_runtime as rt

# Reserve recovery attempts durably under listener.lock BEFORE any work. An
# interrupted/unknown result consumes its slot; restarting never resets it.
UNSENT_RETRY_LIMIT = 3
RETRY_LIMIT = {'commit': 1, 'unsent': UNSENT_RETRY_LIMIT}
DECIDED = ('selected', 'rejected', 'deferred')
RESOLVED = ('done', 'retired')


def readonly(path, *, directory_fd=None, runtime=None):
    path = Path(path)
    if runtime is not None and runtime.rehearsal:
        location = runtime.sqlite_path(directory_fd, path.name, path, readonly=True)
        db = connect_database(location)
    else:
        db = sqlite3.connect(path.absolute().as_uri()+'?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return db


def _forwarding_uncertain(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lark_choice_forwarding'").fetchone():
        return False
    return db.execute("SELECT 1 FROM lark_choice_forwarding WHERE state!='accepted'").fetchone() is not None


def retry_count(directory, action, *, directory_fd=None):
    """Validate the whole contiguous journal, including legacy failure records.

    The directory is installation-owned evidence, not an authentication boundary
    against its owner. Malformed, missing-in-the-middle or aliased records block
    rather than granting a new budget. Reserved (exit_code=None) counts too.
    """
    from resource_review_commit import _open_directory
    own = directory_fd is None
    handle = _open_directory(directory) if own else directory_fd
    try:
        prefix = action + '-failure-'
        names = [name for name in os.listdir(handle) if name.startswith(prefix)]
        if len(names) > RETRY_LIMIT[action]:
            raise ReviewCommitError('invalid recovery journal')
        expected = {prefix + str(n) + '.json' for n in range(1, len(names) + 1)}
        if set(names) != expected:
            raise ReviewCommitError('non-contiguous recovery journal')
        for number in range(1, len(names) + 1):
            name = prefix + str(number) + '.json'
            value = read_marker(directory, name, directory_fd=handle)
            info = os.stat(name, dir_fd=handle, follow_symlinks=False)
            if (type(value) is not dict or set(value) != {'candidate_id', 'failure', 'exit_code'}
                    or value['candidate_id'] != directory.name
                    or type(value['failure']) is not int or value['failure'] != number
                    or (value['exit_code'] is not None and
                        (type(value['exit_code']) is not int or value['exit_code'] == 0))
                    or stat.S_IMODE(info.st_mode) != 0o600):
                raise ReviewCommitError('invalid recovery record')
        return len(names)
    finally:
        if own:
            os.close(handle)


def unsent_failures(directory):
    return retry_count(Path(directory), 'unsent')


def require_recovery_authorization(runtime, candidate):
    """Read-only preflight using the same protected owner pairing as the driver."""
    pair = json.loads(runtime.read_protected(('state',), 'owner-pairing.json'))
    if (pair['kind'] != 'user_confirmed_installation'
            or pair['platform_cross_app_user_id_verified'] is not False):
        raise ValueError('invalid installation pairing')
    return require_commit_authorization(
        candidate, owner=Source(**pair['owner']), runtime=runtime)


def reserve_retry(runtime, candidate, action, *, exit_code=None):
    """Exclusive, fsynced reservation; caller holds listener.lock until work ends.

    A commit reservation is made by the recovery itself, INSIDE the shared control lock and only after the authorization read there
    succeeded (resource_review_commit.commit_decision, before_decision): a pause, which ends before that point, never reserves
    anything, so a pause can neither use the budget nor need a refund."""
    from resource_review_commit import publish_marker
    if action not in RETRY_LIMIT:
        raise ReviewCommitError('not a recovery action')
    if action == 'commit':
        require_recovery_authorization(runtime, candidate)
    with runtime.directory('resource-reviews', candidate) as handle:
        path = runtime.reviews / candidate
        number = retry_count(path, action, directory_fd=handle) + 1
        if number > RETRY_LIMIT[action]:
            raise ReviewCommitError('recovery budget exhausted')
        if action == 'commit':
            require_recovery_authorization(runtime, candidate)
        publish_marker(path, action + '-failure-%d.json' % number, {
            'candidate_id': candidate, 'failure': number, 'exit_code': exit_code},
            directory_fd=handle, exclusive=True)
    return number


def record_unsent_failure(runtime, candidate, *, exit_code):
    """Compatibility helper for recording a known failure, never reusing a name."""
    return reserve_retry(runtime, candidate, 'unsent', exit_code=exit_code)


def provably_unsent(directory, *, directory_fd=None, runtime=None):
    """True only when the ledger shows a published question and no send record, binding or answer."""
    try:
        db = readonly(Path(directory)/'planning.db', directory_fd=directory_fd, runtime=runtime)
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


def classify(directory, catalog_state, *, runtime=None, directory_fd=None):
    from resource_review_commit import _open_directory
    try:
        with ExitStack() as stack:
            handle = directory_fd
            if handle is None:
                handle = (stack.enter_context(runtime.directory('resource-reviews', directory.name))
                          if runtime is not None else _open_directory(directory))
                if runtime is None:
                    stack.callback(os.close, handle)
            return _classify(directory, catalog_state, handle, runtime)
    except (OSError, ValueError, sqlite3.Error):
        return 'blocked'


def _classify(directory, catalog_state, handle, runtime):
    """Return done/retired/resume/commit/unsent/blocked. Uncertainty never authorizes a send."""
    try:
        st = os.fstat(handle)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) != 0o700:
            return 'blocked'
        completion = read_marker(directory, COMPLETION, directory_fd=handle)
        retirement = read_marker(directory, RETIREMENT, directory_fd=handle)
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
        db = readonly(directory/'planning.db', directory_fd=handle, runtime=runtime)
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
                return 'unsent' if retry_count(directory, 'unsent', directory_fd=handle) < UNSENT_RETRY_LIMIT else 'blocked'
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
            if phase=='completed' and answers==1 and catalog_state in DECIDED:
                # The catalog already holds a decision: what is missing is only the completion marker. Publishing it decides
                # nothing and spends no decision budget (a failed write of it must not stop the next attempt).
                return 'commit'
            if phase=='completed' and answers==1 and catalog_state=='pending':
                return 'commit' if retry_count(directory, 'commit', directory_fd=handle) < RETRY_LIMIT['commit'] else 'blocked'
        finally:
            db.close()
    except (OSError,ValueError,sqlite3.Error):
        pass
    return 'blocked'


class ReadCatalog:
    """Read-only facade used by the shared selection/contract builder."""
    def __init__(self,path,*,runtime=None):
        self.resources=ExitStack()
        try:
            self.db=(self.resources.enter_context(runtime.readonly_database(path))
                     if runtime is not None and runtime.rehearsal else readonly(path))
            if runtime is None or not runtime.rehearsal:self.resources.callback(self.db.close)
        except BaseException:
            self.resources.close()
            raise
    def close(self):self.resources.close()
    def get(self,context,scope,candidate_id):
        row=self.db.execute('SELECT payload,state FROM resource_candidates WHERE id=? AND tenant=? AND scope_kind=? AND scope_id=?',(candidate_id,context.tenant_id,scope.kind,scope.identifier)).fetchone()
        if row is None:raise LookupError('candidate not visible')
        return dict(id=candidate_id,state=row['state'],**json.loads(row['payload']))
    def search(self,context,scope,*,state='pending',limit=100,offset=0,**kwargs):
        if (state not in ('pending',)+DECIDED or type(limit) is not int or not 1<=limit<=100
            or type(offset) is not int or offset<0):raise ValueError('bounded catalog search required')
        rows=self.db.execute("SELECT id FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state=? ORDER BY id LIMIT ? OFFSET ?",(context.tenant_id,scope.kind,scope.identifier,state,limit,offset)).fetchall()
        return [self.get(context,scope,r['id']) for r in rows]


def next_action(catalog,context,scope,root,*,failures=None,runtime=None):
    unresolved=[]
    if runtime is not None:
        with runtime.directory('resource-reviews') as handle:
            directories = [root / name for name in os.listdir(handle)]
    else:
        directories = list(root.iterdir())
    for directory in sorted(directories):
        if not re.fullmatch('[0-9a-f]{64}',directory.name):continue
        try:state=catalog.get(context,scope,directory.name)['state']
        except (LookupError,ValueError):return ('blocked',None)
        status=classify(directory,state,runtime=runtime)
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
        try:catalog=ReadCatalog(runtime.catalog,runtime=runtime)
        except (OSError,ValueError,sqlite3.Error):action,candidate=('blocked',None)
        else:
            try:action,candidate=next_action(catalog,context,scope,root,failures=failures,runtime=runtime)
            except (OSError,ValueError,sqlite3.Error):action,candidate=('blocked',None)
            finally:catalog.close()
        reason=None
        if action=='commit':
            try:
                require_recovery_authorization(runtime,candidate)
            except PlanningHoldDenied as error:
                action='paused'
                reason=error.reason
            except (OSError,ValueError,KeyError,TypeError):
                action='blocked'
        status=(action,reason)
        if status!=last:
            print('RESOURCE_QUEUE_'+action.upper()+
                  (' reason='+reason if reason else ''),flush=True)
            last=status
        if action in ('send','resume','commit','unsent'):
            # Child's own listening window bounds it. No overlapping child or
            # send retry; next loop must reread the authoritative ledgers.
            done=subprocess.run(child_command(driver,action,candidate,runtime),check=False)
            # The child reserves its recovery budget under its sender lock.
            # No post-child gap and no swallowed journal-write error can renew it.
            # Also bound failures before a child can reserve (e.g. missing pairing).
            # Such a child cannot send; the durable budget still governs all work.
            paused=action=='commit' and done.returncode==COMMIT_PAUSED   # a pause reserved nothing and is not a failure
            if done.returncode!=0 and not paused and action in RETRY_LIMIT:
                failures[(action,candidate)]=failures.get((action,candidate),0)+1
        time.sleep(interval)

if __name__=='__main__':main()
