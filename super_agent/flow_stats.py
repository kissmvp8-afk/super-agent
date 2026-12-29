"""What the flow itself cost one request (流程统计, 2026-12-28): how often a step was lost to a report that could not be read, to the time
limit or to a used-up quota, how often the round and rescue limits were reached, how often a module stopped for the user, and what the
user was asked to decide. It only counts: nothing here changes what the work ledger does next.

Almost everything is read back from the ledger (work_steps, work_checks, work_decisions), so requests worked on before this was added
have numbers too. Only the stops themselves were overwritten when a module went on, so they get their own small table: which module,
when, why (a code, never the text) and who set it going again.
"""
import json
import re

CAUSES = ('format', 'time', 'quota', 'rounds', 'program')
SCHEMA = '''
  CREATE TABLE IF NOT EXISTS work_stops (
    request_id TEXT NOT NULL, stop_no INTEGER NOT NULL, idx INTEGER NOT NULL, at REAL NOT NULL, cause TEXT NOT NULL,
    ended_at REAL, ended_by TEXT CHECK(ended_by IN ('ai', 'user')), PRIMARY KEY (request_id, stop_no));
'''
# The ledger's own words for a report it cannot read (local_work.py WORK_REPLY, parse_result, parse_review), at the start of the text.
FORMAT = re.compile(r'AI (?:没有给出可用的汇报|没有按要求的格式汇报|的汇报|汇报的|说要等的模块|说要等「|改的接口约定写得|给别的模块的消息写得)'
                    r'|检查结果的格式不对|检查员没有逐条判断|检查员要求修改，但没有写')
TIME = re.compile(r'AI 太久没有')            # desktop/src/planner.js: the time limit of a run, or silence
QUOTA = re.compile(r'额度用完|限流|\b429\b|rate.?limit|too many requests', re.I)   # desktop/src/planner.js failureWords
ROUNDS = '换了一家 AI 换思路修了'              # the rescuer's rounds are used up too (local_work.py _send_back)
MAYBE_QUOTA = '或额度用完了'                 # "没有正常完成（可能需要重新登录，或额度用完了）": the program did not say, so it is not counted as one


def cause_of(text):
    """Why a step failed or a module stopped, from the ledger's own plain words."""
    text = (text or '').strip()
    if text.startswith(ROUNDS):
        return 'rounds'
    repeated = re.match(r'AI 连续 \d+ 次没能完成这一步：', text)
    if repeated:
        text = text[repeated.end():]
    if FORMAT.match(text):
        return 'format'
    if TIME.search(text):
        return 'time'
    if QUOTA.search(text.replace(MAYBE_QUOTA, '')):
        return 'quota'
    return 'program'


def stopped(db, request_id, idx, reason, now):
    """A module stopped because a limit was reached; called where the ledger marks it failed."""
    if db.execute('SELECT 1 FROM work_stops WHERE request_id=? AND idx=? AND ended_at IS NULL', (request_id, idx)).fetchone():
        return
    number = db.execute('SELECT coalesce(max(stop_no), 0) + 1 FROM work_stops WHERE request_id=?', (request_id,)).fetchone()[0]
    db.execute('INSERT INTO work_stops (request_id, stop_no, idx, at, cause) VALUES (?,?,?,?,?)',
               (request_id, number, idx, now, cause_of(reason)))


def went_on(db, request_id, idx, by, now):
    """The module goes on: by the user, or by the app itself (another AI took over, or it mended itself)."""
    db.execute('UPDATE work_stops SET ended_at=?, ended_by=? WHERE request_id=? AND idx=? AND ended_at IS NULL', (now, by, request_id, idx))


def handed_over(db, request_id, idx, now):
    """The check rounds were used up and the ledger gives the module to another AI: a limit reached that the user never saw."""
    stopped(db, request_id, idx, ROUNDS, now)
    went_on(db, request_id, idx, 'ai', now)


def stats(db, request_id, *, recheck):
    """The counts of one request; None when its work never started."""
    plan = db.execute('SELECT * FROM work_plans WHERE request_id=?', (request_id,)).fetchone()
    if plan is None:
        return None
    rows = db.execute('SELECT * FROM work_steps WHERE request_id=? AND outcome IS NOT NULL ORDER BY step_no', (request_id,)).fetchall()
    lost = dict.fromkeys(('format', 'time', 'quota', 'program'), 0)
    unreadable = 0        # the files were kept, but the writer's report could not be read
    first, rechecks = {}, 0
    for row in rows:
        if row['outcome'] == 'failed':
            if (row['summary'] or '').startswith(recheck):
                rechecks += 1
            else:
                lost[cause_of(row['summary'])] += 1
        if row['kind'] == 'write' and '没有按格式汇报' in (row['weak'] or ''):
            unreadable += 1
        if row['kind'] == 'review' and row['role_id'] is None and row['outcome'] in ('ok', 'changes'):
            first.setdefault(row['idx'], row['outcome'])
    stops = {'user': dict.fromkeys(CAUSES, 0), 'ai': dict.fromkeys(CAUSES, 0)}
    waits = [[r['asked_at'], r['answered_at']] for r in db.execute(
        "SELECT asked_at, answered_at FROM work_decisions WHERE request_id=? AND status IN ('waiting', 'answered')", (request_id,))]
    for row in db.execute('SELECT cause, ended_by, at, ended_at FROM work_stops WHERE request_id=?', (request_id,)):
        if row['ended_by'] != 'ai':
            waits.append([row['at'], row['ended_at']])
        stops['ai' if row['ended_by'] == 'ai' else 'user'][row['cause']] += 1   # one still open waits for the user
    asked = {
        'stops': sum(stops['user'].values()),
        'cards': db.execute("SELECT count(*) FROM work_decisions WHERE request_id=? AND status='answered'", (request_id,)).fetchone()[0],
        # judged on the page without a card: once per module and moment, however many criteria were ticked together
        'judged': db.execute("SELECT count(*) FROM (SELECT DISTINCT c.idx, c.decided_at FROM work_checks c WHERE c.request_id=? AND c.decided_by='user' "
                             'AND NOT EXISTS (SELECT 1 FROM work_decisions d WHERE d.request_id=c.request_id AND d.idx=c.idx '
                             "AND d.status='answered' AND d.answered_at=c.decided_at))", (request_id,)).fetchone()[0],
    }
    return {
        'started': plan['created_at'], 'finished': plan['finished_at'], 'applied': plan['applied_at'],
        'steps': len(rows), 'lost': lost, 'unreadable': unreadable, 'rechecks': rechecks,
        'stops': stops, 'asked': asked, 'waits': waits,
        'first_pass': {'passed': sum(v == 'ok' for v in first.values()), 'modules': len(first)},
        'tweaks': len(json.loads(plan['tweaks'])),
    }
