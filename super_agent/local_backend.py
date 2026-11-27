"""The desktop app's backend: JSON lines over the stdio pipes of the app process that started it (docs/desktop.md).

    python -m super_agent.local_backend --data-dir DIR

One request per line on stdin, {"id": <int>, "method": <name>, "params": {...}}; one reply per line on stdout, {"id": ..., "result": ...}
or {"id": ..., "error": {"message": <plain Chinese>}}. Nothing else is ever written to stdout. There is no port, socket or file to
send requests to, so only the process holding the pipes (the desktop app) can make a request. The backend exits when stdin closes.

Methods (all of them record or read; none runs an AI, claims, sends or writes a control document; the app runs the AI programs):
    hello                          -> {"version", "data_dir"}
    status                         -> the control state in plain words (always paused while the code gates are off)
    request.submit {folder, text}  -> records one development request as pending in the command inbox
    request.submit_suggestions {folder, message_id, suggestions: [{index, text}]} -> records a coordinator selection atomically, in order
    request.get    {folder, request} -> the recorded request in that project folder
    request.list   {folder}        -> the requests of that project folder, oldest first, each with its outline status
    team.prompt    {text}                                  -> the prompt for the planning AI to split the user's own agent prompts
    team.parse     {output}                                -> its answer as role drafts (plan / write / review / act / check)
    outline.state  {folder, request}                      -> latest outline version, version count, second opinion, approval
    outline.prompt {folder, request, kind, agents, candidates[, roles, plan_role, note, area, preferences, policy]} -> the prompt for the planning AI (kind:
                                                     draft, revise, critique, refine: one area of a big project designed in
                                                     more detail by the AI that writes it); agents: the AIs it may hand modules to; candidates:
                                                     modules to reuse; roles: the user's roles it may give modules; plan_role: the
                                                     user's role for planning itself
    outline.store  {folder, request, kind, provider, output, agents, candidates[, roles]} -> parse the AI's answer (checked
                                                     against the same lists); a new version, or a second opinion
    outline.edit   {folder, request, outline}             -> the user's own edit as a new version
    outline.approve {folder, request, version, digest}    -> freeze exactly that version (docs/desktop-planning-design.md)
    work.state  {folder, request}           -> the modules, their steps and acceptance, the grant (super_agent/local_work.py)
    work.start  {folder, request[, scope, seconds]} -> a grant bound to the approved outline, for the scope the person picked (2 hours,
                                               until the request is finished, or the project's days); the
                                               first one also records who does each module, as the outline says
    work.stop   {folder, request, reason}   -> end the grant; a running step may finish
    work.next   {folder, request[, skip, helpers]} -> begin the next step under the grant (with its prompt and dispatched model), a finished
                                               module to merge into the main work copy, or why not; skip: providers held back
    work.merged {folder, request, module, commit | conflict, files} -> a finished module went into the main work copy, or conflicted
    work.finish {folder, request, step, outcome[, output, commit, files, message]} -> the result of a step
    work.decide {folder, request, module, criterion, passed[, reason]}      -> the user's own acceptance of one criterion
    work.feedback {folder, request, module, review_step, decisions}        -> record one review's human decisions together
    work.retry  {folder, request, module[, note, handoff]}                 -> try a module that needs the user again (optionally handing off to another AI)
    work.message {folder, request, text[, module, reply_to]}               -> user leaves a steering message for one module (or all unfinished
                                               modules), or answers a module's message (reply_to: its number)
    work.live   {folder, request[, step]}   -> the notice board and inbox of a running writing step (or of each one when step is left out)
    work.interrupted {folder, request}      -> step numbers still open on the request's ledger
    work.abandon {folder, request[, steps]} -> record restored steps as stopped (all open steps for older callers)
    work.applied {folder, request, files}   -> the finished work was copied into the project folder
    work.tweak  {folder, request, module, text} -> after delivery: one sentence of what to change, for that module's AI (说一句话就能改)
"""
import argparse
import json
import re
import sys

from . import __version__
from . import local_planner, professional
from .local_channel import LocalChannel, LocalChannelError
from .local_work import WorkLedger
from .outline_plans import MAX_ROLES, OutlineError, OutlineLedger, rules as outline_rules

MAX_LINE = 256 * 1024
# The desktop writes the integer correlation ID before any potentially large params.
_FRAME_ID = re.compile(r'^\s*\{\s*"id"\s*:\s*(-?(?:0|[1-9][0-9]{0,15}))\s*,')
MAX_NOTE = 8000      # what the user adds when asking for a revision, with the suggestions they adopted
GENERIC_ERROR = '出了点问题，请重试；如果一直这样，请重启软件'


def handle(channel, request):
    """One request (already parsed) -> the reply dict."""
    if type(request) is not dict or type(request.get('id')) is not int or type(request.get('method')) is not str:
        return {'id': None, 'error': {'message': '请求格式不对'}}
    ident, method, params = request['id'], request['method'], request.get('params', {})
    if type(params) is not dict:
        return {'id': ident, 'error': {'message': '请求格式不对'}}
    try:
        if method == 'hello':
            result = {'version': __version__, 'data_dir': str(channel.data_dir)}
        elif method == 'status':
            result = channel.status()
        elif method == 'request.submit':
            result = channel.submit(params.get('folder'), params.get('text'))
        elif method == 'request.submit_suggestions':
            result = channel.submit_suggestions(params.get('folder'), params.get('message_id'), params.get('suggestions'))
        elif method == 'request.get':
            result = channel.request(params.get('folder'), params.get('request'))
        elif method == 'request.list':
            list_args = {'limit': -1} if params.get('all') is True else {}
            result = channel.requests(params.get('folder'), **list_args)
            if result:
                ids = [item['id'] for item in result]
                with _ledger(channel) as ledger:
                    outlines = ledger.list_statuses(ids)
                    offices = {}
                    if params.get('office') is True:
                        for row in ledger.db.execute('''
                            SELECT request_id, provider FROM outline_versions
                            WHERE request_id IN (SELECT value FROM json_each(?)) AND author = 'ai' AND provider IS NOT NULL
                            ORDER BY request_id, version DESC''', (json.dumps(ids),)):
                            offices.setdefault(row['request_id'], {'gate': row['provider']})
                with _ledger(channel, WorkLedger, 'work.sqlite') as work:
                    if params.get('office') is True:
                        for row in work.db.execute('''
                            SELECT request_id, COALESCE(rescue_provider, write_provider) AS writer,
                                   COALESCE(rescue_review_provider, review_provider) AS reviewer
                            FROM work_modules WHERE request_id IN (SELECT value FROM json_each(?))
                            ORDER BY request_id, idx''', (json.dumps(ids),)):
                            team = offices.setdefault(row['request_id'], {}).setdefault('assignments', [])
                            for role, provider in (('write', row['writer']), ('review', row['reviewer'])):
                                if provider and [role, provider] not in team and len(team) < 4:
                                    team.append([role, provider])
                    progress = work.summaries(ids)
                    waiting = {}
                    if params.get('waiting_modules') is True:
                        attention = {}
                        for row in work.db.execute("""
                            SELECT request_id, idx, name, state FROM work_modules
                            WHERE request_id IN (SELECT value FROM json_each(?)) AND state IN ('accepting', 'failed')
                            ORDER BY request_id, idx""", (json.dumps(ids),)):
                            waiting.setdefault(row['request_id'], []).append(
                                {'index': row['idx'], 'name': row['name'], 'state': row['state']})
                            counts = attention.setdefault(row['request_id'], {'accepting': 0, 'failed': 0})
                            counts[row['state']] += 1
                    else:
                        attention = work.attention(ids)
                for item in result:
                    if item['id'] in offices:
                        item['office'] = offices[item['id']]
                    if item['id'] in waiting:
                        item['waitingModules'] = waiting[item['id']]
                    item['outline'] = outlines[item['id']]
                    item['work'] = progress.get(item['id'])
                    item['attention'] = attention.get(item['id'], {'accepting': 0, 'failed': 0})
        elif method == 'team.prompt':   # importing a team of agent prompts: the prompt for the planning AI (docs/desktop-roles.md)
            result = {'prompt': local_planner.team_prompt(params.get('text'))}
        elif method == 'team.parse':    # ... and its answer, checked; nothing is saved (the user confirms in the app)
            result = {'roles': local_planner.parse_team(params.get('output'))}
        elif method in ('professional.instructions', 'professional.plan', 'professional.review'):
            # The experiment engine has its own roadmap and round ledger but uses the same contract.
            channel.request(params.get('folder'), params.get('request'))
            if method == 'professional.instructions':
                result = {'plan': professional.PLANNING.replace('大纲 JSON', '路线图 JSON'), 'review': professional.REVIEW}
            else:
                plan = professional.sections(params.get('sections'), OutlineError, planner=method == 'professional.plan')
                if method == 'professional.plan':
                    result = plan
                else:
                    problems, report = professional.review(params.get('review') or {}, {'professional': plan, 'modules': [{}]}, 0)
                    result = {'problems': problems, 'report': report}
        elif method.startswith('outline.'):
            result = _outline(channel, method, params)
        elif method.startswith('work.'):
            result = _work(channel, method, params)
        else:
            return {'id': ident, 'error': {'message': '不支持的操作'}}
    except (LocalChannelError, OutlineError) as error:
        return {'id': ident, 'error': {'message': str(error)}}
    except Exception as error:   # never a traceback or private text on stdout; the type only, on stderr
        print('local_backend: %s in %s' % (type(error).__name__, method), file=sys.stderr, flush=True)
        return {'id': ident, 'error': {'message': GENERIC_ERROR}}
    return {'id': ident, 'result': result}


class _ledger:
    """A ledger next to the inbox (outlines.sqlite, work.sqlite), opened per request (one connection per call; SQLite serializes writers)."""

    def __init__(self, channel, kind=OutlineLedger, name='outlines.sqlite'):
        self.ledger = kind(channel.data_dir / name)

    def __enter__(self):
        return self.ledger

    def __exit__(self, *exc):
        self.ledger.close()


def _offered(params, outline=None):
    """The user's roles offered to the planning AI (params 'roles'), plus, when revising, the copies in the current outline (a role
    the user has since changed or deleted stays usable for the modules that already have it)."""
    offered = local_planner.offered_roles(params.get('roles'))
    ids = {r['id'] for r in offered}
    kept = [r for r in (outline or {}).get('roles', []) if r['id'] not in ids]
    if len(offered) + len(kept) > MAX_ROLES:
        raise OutlineError('角色太多了（最多 %d 个）' % MAX_ROLES)
    return offered + kept


def _outline(channel, method, params):
    folder = params.get('folder')
    request = channel.request(folder, params.get('request'))
    with _ledger(channel) as ledger:
        if method == 'outline.state':
            return ledger.summary(request['id'])
        if method == 'outline.review_input':
            return local_planner.outline_object(params.get('output'))
        if method == 'outline.review_choice':
            return ledger.review_choice(request['id'], params.get('item'), params.get('side'))
        pro = params.get('professional') is True
        supplied = professional.authored(params.get('decisions', {}), OutlineError) if pro else {}
        hint = professional.PLANNING if pro else ''
        if supplied:
            hint += '\n用户已填好的硬约束：\n' + '\n'.join(professional.FIELDS[k] + '：' + v['text'] for k, v in supplied.items())
        if method == 'outline.prompt':
            kind = params.get('kind')
            if kind in ('draft', 'revise', 'refine'):
                ledger.require_settled(request['id'], (ledger.version(request['id']) or {}).get('version', 0))
            if kind == 'draft':
                agents, candidates = local_planner.context(params.get('agents'), params.get('candidates'))
                return {'prompt': local_planner.draft_prompt(request['text'], folder, agents, candidates, _offered(params),
                                                             local_planner.planning_role(params.get('plan_role')),
                                                             params.get('preferences'), params.get('policy')) + hint,
                        'version': (ledger.version(request['id']) or {}).get('version', 0)}
            latest = ledger.version(request['id'])
            if latest is None:
                raise OutlineError('还没有大纲')
            if kind == 'revise':
                note = params.get('note') or ''
                if type(note) is not str or len(note) > MAX_NOTE:
                    raise OutlineError('补充的话太长了（最多 %d 个字）' % MAX_NOTE)
                agents, candidates = local_planner.context(params.get('agents'), params.get('candidates'))
                return {'prompt': local_planner.revise_prompt(request['text'], folder, latest['outline'], agents, candidates, note,
                                                              _offered(params, latest['outline']),
                                                              local_planner.planning_role(params.get('plan_role')),
                                                              params.get('preferences'), params.get('policy')) + hint,
                        'version': latest['version']}
            if kind == 'critique':
                return {'prompt': local_planner.critique_prompt(request['text'], latest['outline']), 'version': latest['version']}
            if kind == 'refine':
                return {'prompt': local_planner.refine_prompt(request['text'], latest['outline'], params.get('area')),
                        'version': latest['version']}
            raise OutlineError('不支持的操作')
        if method == 'outline.store':
            kind, provider, output = params.get('kind'), params.get('provider'), params.get('output')
            if type(provider) is not str or not provider or len(provider) > 32:
                raise OutlineError('不支持的操作')
            if kind in ('draft', 'revise'):
                agents, candidates = local_planner.context(params.get('agents'), params.get('candidates'))
                latest = ledger.version(request['id']) if kind == 'revise' or pro else None
                offered = _offered(params, latest['outline'] if latest else None)
                outline = local_planner.check_against(local_planner.parse_outline(
                    output, offered, outline_rules(params.get('rules') or []), professional_mode=pro,
                    previous={**(latest or {}).get('outline', {}).get('professional', {}), **supplied}, prospective=True),
                                                      agents, candidates)
                for module, score in zip(outline['modules'], params.get('scores', [])):
                    module['score_kind'] = score.get('kind')
                    for role in ('write', 'review'):
                        if role in score and not (module.get('roles') or {}).get(role):
                            module['dispatch'][role] = score[role]
                from .local_score import preserve_labels
                preserve_labels(outline, (latest or {}).get('outline'))
                outline = local_planner.check_against(outline, agents, candidates)
                return ledger.add_version(request['id'], local_planner.check_handoff(request['text'], outline), author='ai', provider=provider,
                                          expected=params.get('version') if pro or params.get('panel') else None, panel=params.get('panel'))
            if kind == 'refine':   # applied to the latest version (another area may have been refined meanwhile)
                latest = ledger.version(request['id'])
                if latest is None:
                    raise OutlineError('还没有大纲')
                refined = local_planner.apply_refine(latest['outline'], params.get('area'), output)
                panel = params.get('panel')
                if panel:
                    # The area proposal contains only its own modules; translate its indexes to the current full outline.
                    area_modules = local_planner.outline_object(output)['modules']
                    for change in panel['changes'].values():
                        path = change['path']
                        if len(path) < 3 or path[0] != 'modules' or type(path[1]) is not int or not 0 <= path[1] < len(area_modules) \
                                or path[2] not in ('tech', 'parts'):
                            raise OutlineError('这条点评不属于当前细化的模块')
                        folder_name = area_modules[path[1]]['folder']
                        path[1] = next(i for i, m in enumerate(refined['modules']) if m['folder'] == folder_name)
                return ledger.add_version(request['id'], local_planner.check_handoff(request['text'], refined),
                                          author='ai', provider=provider, panel=panel)
            if kind == 'critique':
                version = params.get('version')
                if type(version) is not int:
                    raise OutlineError('不支持的操作')
                return ledger.add_critique(request['id'], version, local_planner.parse_suggestions(output), provider=provider)
            raise OutlineError('不支持的操作')
        if method == 'outline.edit':
            outline = params.get('outline')
            if isinstance(outline, dict):
                outline = {k: v for k, v in outline.items() if k != 'review'}  # view metadata is never part of an editable outline
            latest = (ledger.version(request['id']) or {}).get('outline', {})
            if isinstance(outline, dict) and isinstance(outline.get('modules'), list) and all(isinstance(m, dict) for m in outline['modules']):
                from .local_score import preserve_labels
                preserve_labels(outline, latest)
            previous = latest.get('professional')
            if isinstance(outline, dict) and previous and not params.get('leave_professional'):
                edited = professional.sections(outline.get('professional', previous), OutlineError)
                for key, row in edited.items():
                    row['source'] = previous[key]['source'] if row['text'] == previous[key]['text'] else 'user'
                outline = {**outline, 'professional': edited}
            # The person's own edit may drop or reword a success standard; the check guards only what an AI wrote.
            return ledger.add_version(request['id'], outline, author='user', expected=params.get('version'))
        if method == 'outline.fast':
            agents, _ = local_planner.context(params.get('agents'), [])
            writer_job = params.get('write') or {'provider': agents[0]['id'], 'model': agents[0]['models'][0]['model']}
            other = next((a for a in agents if a['id'] != writer_job['provider']), agents[0])
            reviewer_job = params.get('review') or {'provider': other['id'], 'model': other['models'][0]['model']}
            if reviewer_job.get('provider') == writer_job.get('provider'):   # the one who writes never checks its own work
                raise OutlineError('小改动也要由另一家 AI 检查，请再连一家')
            text = request['text'].strip()
            goal = text.splitlines()[0][:280] or '完成这次小改动'
            outline = {
                'goal': goal,
                'modules': [{
                    'name': '快速改动', 'difficulty': 'normal', 'score_kind': params.get('score_kind', 'logic'),
                    'folder': None,
                    'what': text[:480],
                    'criteria': [
                        {'text': '完成用户描述的改动，代码没有语法或运行错误，且不破坏项目现有功能', 'check': 'auto'},
                        {'text': '在沙盒里打开或查看实际效果，确认符合预期', 'check': 'screenshot'},
                    ],
                    'reuse': [],
                    'dispatch': {'write': writer_job, 'review': reviewer_job},
                    'tech': '小改动快车道：直接在现有项目结构上做最小必要改动，不顺手大重构；写好或跑通相关检查。',
                }],
                'questions': [],
                'notes': '小改动直达模式（免除多模块规划审批，仍经沙盒隔离、自动体检与跨 AI 复查）',
                'rules': outline_rules(params.get('rules') or []),
            }
            for standard in local_planner.idea_standards(text):
                outline['modules'][0]['criteria'].append({'text': standard, 'check': 'auto'})
            return ledger.add_version(request['id'], outline, author='user')
        if method == 'outline.approve':
            version, digest = params.get('version'), params.get('digest')
            if type(version) is not int or type(digest) is not str:
                raise OutlineError('不支持的操作')
            if local_planner.idea_standards(request['text']):
                current = ledger.version(request['id'], version)
                if current and current['author'] == 'ai':
                    local_planner.check_handoff(request['text'], current['outline'])
            return ledger.approve(request['id'], version, digest)
    raise OutlineError('不支持的操作')


def _int(value):
    if type(value) is not int:
        raise OutlineError('不支持的操作')
    return value


def _work(channel, method, params):
    request = channel.request(params.get('folder'), params.get('request'))
    rid = request['id']
    if method == 'work.start':
        with _ledger(channel) as outlines:
            approval = outlines.approval(rid)
            if approval is None:
                raise OutlineError('请先确认大纲')
            version = outlines.version(rid, approval['version'])
        with _ledger(channel, WorkLedger, 'work.sqlite') as work:
            return work.start(rid, approval, version['outline'], scope=params.get('scope', 'hours'), seconds=params.get('seconds'),
                              defer_person=params.get('defer_person') if 'defer_person' in params else None)
    with _ledger(channel, WorkLedger, 'work.sqlite') as work:
        if method == 'work.state':
            return work.state(rid)
        if method == 'work.stop':
            return work.stop(rid, reason=params.get('reason', 'stopped'))
        if method == 'work.next':
            return work.next(rid, request['text'], skip=params.get('skip', []), helpers=params.get('helpers', []), helper_orders=params.get('helper_orders'))
        if method == 'work.merged':
            return work.merged(rid, _int(params.get('module')), commit=params.get('commit'), conflict=params.get('conflict'),
                               files=params.get('files'))
        if method == 'work.finish':
            return work.finish(rid, _int(params.get('step')), params.get('outcome'), output=params.get('output'),
                               executed=params.get('executed') is True,
                               commit=params.get('commit'), files=params.get('files'), message=params.get('message'),
                               gate_problems=params.get('gate_problems'), gate_evidence=params.get('gate_evidence'),
                               exports=params.get('exports'))
        if method == 'work.live':
            if params.get('step') is not None:
                return work.live(rid, _int(params.get('step')))
            return [v for v in (work.live(rid, n) for n in work.running_writes(rid)) if v]
        if method == 'work.prompt':
            return work.prompt_for(rid, _int(params.get('module')), request['text'])
        if method == 'work.adopt':
            return work.adopt(rid, _int(params.get('module')), params.get('commit'), params.get('provider'),
                              model=params.get('model'), summary=params.get('summary') or '', files=params.get('files') or (),
                              gate_evidence=params.get('gate_evidence'))
        if method == 'work.unapplied':
            return work.unapplied(rid)
        if method == 'work.decide':
            return work.decide(rid, _int(params.get('module')), _int(params.get('criterion')), params.get('passed'), params.get('reason'))
        if method == 'work.decide_all':
            mod = params.get('module')
            return work.decide_all(rid, None if mod is None else _int(mod))
        if method == 'work.defer_person':
            return work.set_defer_person(rid, params.get('enabled'), promote=params.get('promote', True))
        if method == 'work.feedback':
            return work.decide_many(rid, _int(params.get('module')), params.get('decisions'), review_step=_int(params.get('review_step')))
        if method == 'work.retry':
            return work.retry(rid, _int(params.get('module')), note=params.get('note'), handoff=params.get('handoff'))
        if method == 'work.message':
            to = params.get('module')
            reply = params.get('reply_to')
            return work.post_message(rid, None if to is None else _int(to), params.get('text'),
                                     reply_to=None if reply is None else _int(reply))
        if method == 'work.interrupted':
            return work.interrupted(rid)
        if method == 'work.abandon':
            return work.abandon_running(rid, steps=params.get('steps'))
        if method == 'work.applied':
            return work.applied(rid, params.get('files'))
        if method == 'work.tweak':
            return work.tweak(rid, _int(params.get('module')), params.get('text'))
    raise OutlineError('不支持的操作')


def serve(channel, stdin, stdout):
    while True:
        line = stdin.readline(MAX_LINE + 1)
        if not line:
            return 0
        if len(line) > MAX_LINE:
            header = _FRAME_ID.match(line)
            reply = {'id': int(header[1]) if header else None, 'error': {'message': '内容太长了'}}
            while line and not line.endswith('\n'):   # discard the rest of the over-long line
                line = stdin.readline(MAX_LINE + 1)
        elif not line.strip():
            continue
        else:
            try:
                reply = handle(channel, json.loads(line))
            except ValueError:
                reply = {'id': None, 'error': {'message': '请求格式不对'}}
        stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
        stdout.flush()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--data-dir', required=True)
    arguments = parser.parse_args(argv)
    try:
        channel = LocalChannel(arguments.data_dir)
    except LocalChannelError as error:
        print('local_backend: ' + str(error), file=sys.stderr)
        return 2
    stdin = open(sys.stdin.fileno(), 'r', encoding='utf-8', errors='replace', newline='\n', closefd=False)
    stdout = open(sys.stdout.fileno(), 'w', encoding='utf-8', newline='\n', closefd=False)
    return serve(channel, stdin, stdout)


if __name__ == '__main__':
    sys.exit(main())
