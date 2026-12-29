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
    outline.prompt {folder, request, kind, agents, candidates[, library, roles, plan_role, note, area, preferences, policy]} -> the prompt for the planning AI (kind:
                                                     draft, revise, critique, refine: one area of a big project designed in
                                                     more detail by the AI that writes it); agents: the AIs it may hand modules to; candidates:
                                                     every module of both libraries; library: the public roles and lessons
                                                     (desktop/src/library-shelf.js; the AI reads the details itself); roles: the user's roles it may give modules; plan_role: the
                                                     user's role for planning itself
    outline.store  {folder, request, kind, provider, output, agents, candidates[, library, roles]} -> parse the AI's answer (checked
                                                     against the same lists); a new version, or a second opinion
    outline.edit   {folder, request, outline}             -> the user's own edit as a new version
    outline.approve {folder, request, version, digest}    -> freeze exactly that version (docs/desktop-planning-design.md)
    work.state  {folder, request}           -> the modules, their steps and acceptance, the grant (super_agent/local_work.py)
    work.story  {folder, request}           -> 过程回放: who did what when, from the first outline to the delivery (no texts)
    work.flow_stats {folder, request}       -> 流程统计: how often formats and limits cost a step, and what the user was asked (counts only)
    work.start  {folder, request[, scope, seconds, defer_person, go_ahead]} -> a grant bound to the approved outline, for the scope the person picked (2 hours,
                                               until the request is finished, or the project's days); the
                                               first one also records who does each module, as the outline says
    work.stop   {folder, request, reason}   -> end the grant; a running step may finish
    work.next   {folder, request[, skip, helpers]} -> begin the next step under the grant (with its prompt and dispatched model), a finished
                                               module to merge into the main work copy, or why not; skip: providers held back
    work.merged {folder, request, module, commit | conflict, files} -> a finished module went into the main work copy, or conflicted
    work.finish {folder, request, step, outcome[, output, commit, files, message]} -> the result of a step
    work.final  {folder, request, version, provider[, output | message, gate_problems, model, effort]} -> the look at the whole product
                                               (成品检查) that work.next handed out when asked with final: true
    work.extend {folder, request, number, accept[, dispatch, difficulty, score_kind, reason]} -> the app's answer to a module the outline
                                               forgot, handed out by work.next (action extend) when asked with extend: true
    work.decide {folder, request, module, criterion, passed[, reason]}      -> the user's own acceptance of one criterion
    work.feedback {folder, request, module, review_step, decisions}        -> record one review's human decisions together
    work.answer {folder, request, card, choice[, reason]}                  -> the user's answer to a decision card (决定卡片)
    work.answer_recommended {folder, request}                             -> confirm every card that went on as recommended
    work.retry  {folder, request, module[, note, handoff]}                 -> try a module that needs the user again (optionally handing off to another AI)
    work.message {folder, request, text[, module, reply_to]}               -> user leaves a steering message for one module (or all unfinished
                                               modules), or answers a module's message (reply_to: its number)
    work.align  {folder, request[, notes, conflict]} -> something else in the project changed: notes [{module, text}] from the project
                                               coordinator, or a clash {module, commit, files, what} for a finished module to resolve
    work.live   {folder, request[, step]}   -> the notice board and inbox of a running writing step (or of each one when step is left out)
    work.interrupted {folder, request}      -> step numbers still open on the request's ledger
    work.abandon {folder, request[, steps]} -> record restored steps as stopped (all open steps for older callers)
    work.applied {folder, request, files}   -> the finished work was copied into the project folder
    work.tweak  {folder, request, module, text} -> after delivery: one sentence of what to change, for that module's AI (说一句话就能改)
"""
import copy
import argparse
import json
import re
import sys

from . import __version__
from . import local_planner, professional
from .local_channel import LocalChannel, LocalChannelError
from .local_score import follow_models, preserve_labels, rescore
from .local_work import WorkLedger
from .outline_plans import MAX_ROLES, OutlineError, OutlineLedger, rules as outline_rules

MAX_LINE = 4 * 1024 * 1024
MAX_MEMBER_LINE = 7 * 1024 * 1024   # a 5 MiB member upload in base64, with its envelope
# The desktop writes the integer correlation ID before any potentially large params.
_FRAME_ID = r'^\s*\{\s*"id"\s*:\s*(-?(?:0|[1-9][0-9]{0,15}))\s*,'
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
        elif method == 'member.quarantine':
            from .asset_quarantine import member_upload
            result = member_upload(channel.data_dir, params)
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
                office = params.get('office') is True
                with _ledger(channel) as ledger:
                    outlines = ledger.list_statuses(ids)
                    planners = ledger.office_planners(ids) if office else {}
                with _ledger(channel, WorkLedger, 'work.sqlite') as work:
                    progress = work.list_progress(ids, office=office, waiting_modules=params.get('waiting_modules') is True,
                                                  modules=params.get('modules') is True)
                if params.get('modules') is True:
                    # an outline not started yet: its modules, so /model 模块2 can be set before the work begins
                    unstarted = [rid for rid in ids if not progress[rid].get('work') and outlines[rid]['versions']]
                    if unstarted:
                        with _ledger(channel) as ledger:
                            for rid in unstarted:
                                latest = ledger.version(rid)
                                listed = (latest or {}).get('outline', {}).get('modules') or []
                                progress[rid]['modules'] = [{'index': n, 'name': str(m.get('name') or ''), 'state': 'planned',
                                                             'what': ' '.join(str(m.get('what') or '').split())[:200],
                                                             'criteria': len(m.get('criteria') or [])}
                                                            for n, m in enumerate(listed[:200])]
                for item in result:
                    rid = item['id']
                    item.update(progress[rid], outline=outlines[rid])
                    if rid in planners:
                        item.setdefault('office', {})['gate'] = planners[rid]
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


def _ledger(channel, kind=OutlineLedger, name='outlines.sqlite'):
    """A ledger next to the inbox (outlines.sqlite, work.sqlite); reuses connections when the backend runs persistently."""
    return channel.open_ledger(kind, name)


def _offered(params, outline=None):
    """The user's roles offered to the planning AI (params 'roles'), plus, when revising, the copies in the current outline (a role
    the user has since changed or deleted stays usable for the modules that already have it)."""
    offered = local_planner.offered_roles(params.get('roles'))
    ids = {r['id'] for r in offered}
    kept = [r for r in (outline or {}).get('roles', []) if r['id'] not in ids]
    if len(offered) + len(kept) > MAX_ROLES:
        raise OutlineError('角色太多了（最多 %d 个）' % MAX_ROLES)
    return offered + kept


def _writer_fixed(outline):
    """Whether a module's writing role already says which AI writes it."""
    return lambda module: local_planner.role_is_fixed(outline, (module.get('roles') or {}).get('write'), 'write')


def _outline(channel, method, params):
    folder = params.get('folder')
    request = channel.request(folder, params.get('request'))
    with _ledger(channel) as ledger:
        if method == 'outline.state':
            return ledger.summary(request['id'])
        if method == 'outline.review_input':
            scoring = params.get('score_for')
            if scoring not in ('draft', 'revise'):
                return local_planner.outline_object(params.get('output'))
            latest = ledger.version(request['id']) if scoring == 'revise' or params.get('professional') is True else None
            previous = (latest or {}).get('outline')
            proposal = local_planner.parse_outline(params.get('output'), _offered(params, previous), prospective=True,
                                                    cut=params.get('difficulty_limits'))
            preserve_labels(proposal, previous)
            follow_models(proposal, previous, params.get('tiers'), _writer_fixed(proposal))
            existing = {m['folder'] for m in (previous or {}).get('modules', [])} if scoring == 'revise' else set()
            for module in proposal['modules']:
                roles = module.get('roles') or {}
                # A revision keeps existing assignments. Newly added modules can use their own difficulty cell.
                module['fixed_dispatch'] = [r for r in ('write', 'review') if module['folder'] in existing
                                            or local_planner.role_is_fixed(proposal, roles.get(r), r)]
            return proposal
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
                                                             params.get('preferences'), params.get('policy'),
                                                             local_planner.library(params.get('library'))) + hint,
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
                                                              params.get('preferences'), params.get('policy'),
                                                              local_planner.library(params.get('library'))) + hint,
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
                shelf = local_planner.library(params.get('library'))
                latest = ledger.version(request['id']) if kind == 'revise' or pro else None
                offered = _offered(params, latest['outline'] if latest else None)
                team = {r['id'] for r in offered}
                outline = local_planner.check_against(local_planner.parse_outline(
                    output, offered, outline_rules(params.get('rules') or []), professional_mode=pro,
                    previous={**(latest or {}).get('outline', {}).get('professional', {}), **supplied}, prospective=True, cut=params.get('difficulty_limits')),
                                                      agents, candidates, shelf, team)
                previous = (latest or {}).get('outline')
                preserve_labels(outline, previous)
                follow_models(outline, previous, params.get('tiers'), _writer_fixed(outline))   # then the app's own picks
                for module, score in zip(outline['modules'], params.get('scores', [])):
                    module['score_kind'] = score.get('kind')
                    for role in ('write', 'review'):
                        rid = (module.get('roles') or {}).get(role)
                        if role in score and not local_planner.role_is_fixed(outline, rid, role):
                            module['dispatch'][role] = score[role]
                preserve_labels(outline, previous)
                outline = local_planner.check_against(outline, agents, candidates, shelf, team)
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
                outline = copy.deepcopy({k: v for k, v in outline.items() if k != 'review'})  # view metadata is never part of an editable outline
            latest = (ledger.version(request['id']) or {}).get('outline', {})
            if isinstance(outline, dict) and isinstance(outline.get('modules'), list) and all(isinstance(m, dict) for m in outline['modules']):
                rescore(outline, latest, params.get('difficulty_limits'))
                follow_models(outline, latest, params.get('tiers'), _writer_fixed(outline))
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
                              defer_person=params.get('defer_person') if 'defer_person' in params else None,
                              go_ahead=params.get('go_ahead') if 'go_ahead' in params else None)
    with _ledger(channel, WorkLedger, 'work.sqlite') as work:
        if method == 'work.state':
            return work.state(rid)
        if method == 'work.story':
            story = work.story(rid)
            if story is not None:
                with _ledger(channel) as outlines:
                    story['outlines'], story['approved'] = outlines.times(rid)
            return story
        if method == 'work.flow_stats':
            return work.flow_stats(rid)
        if method == 'work.stop':
            return work.stop(rid, reason=params.get('reason', 'stopped'))
        if method == 'work.next':
            return work.next(rid, request['text'], skip=params.get('skip', []), helpers=params.get('helpers', []), helper_orders=params.get('helper_orders'),
                             final=params.get('final') is True, extend=params.get('extend') is True, asking=params.get('asking') or [])
        if method == 'work.extend':
            return work.extend(rid, _int(params.get('number')), params.get('accept'), dispatch=params.get('dispatch'), difficulty=params.get('difficulty'),
                               score_kind=params.get('score_kind'), reason=params.get('reason'))
        if method == 'work.final':
            return work.final(rid, params.get('version'), params.get('provider'), output=params.get('output'), message=params.get('message'),
                              gate_problems=params.get('gate_problems'), model=params.get('model'), effort=params.get('effort'),
                              extend=params.get('extend') is True)
        if method == 'work.merged':
            return work.merged(rid, _int(params.get('module')), commit=params.get('commit'), conflict=params.get('conflict'),
                               files=params.get('files'))
        if method == 'work.finish':
            return work.finish(rid, _int(params.get('step')), params.get('outcome'), output=params.get('output'),
                               executed=params.get('executed') is True,
                               commit=params.get('commit'), files=params.get('files'), message=params.get('message'),
                               gate_problems=params.get('gate_problems'), gate_evidence=params.get('gate_evidence'),
                               tests_passed=params.get('tests_passed'), review_mode=params.get('review_mode'),
                               model_default=params.get('model_default') is True,
                               exports=params.get('exports'),
                               provider=params.get('provider'), model=params.get('model'), effort=params.get('effort'),
                               extend=params.get('extend') is True)
        if method == 'work.report_problem':
            return {'problem': work.report_problem(rid, _int(params.get('step')), params.get('output'))}
        if method == 'work.live':
            if params.get('step') is not None:
                return work.live(rid, _int(params.get('step')))
            return [v for v in (work.live(rid, n) for n in work.running_writes(rid)) if v]
        if method == 'work.point_revision':
            return work.point_revision(rid, _int(params.get('module')), _int(params.get('review_step')), params.get('commit'), params.get('text'))
        if method == 'work.prompt':
            return work.prompt_for(rid, _int(params.get('module')), request['text'])
        if method == 'work.adopt':
            return work.adopt(rid, _int(params.get('module')), params.get('commit'), params.get('provider'),
                              model=params.get('model'), summary=params.get('summary') or '', files=params.get('files') or (),
                              gate_evidence=params.get('gate_evidence'), helpers=params.get('helpers') or ())
        if method == 'work.unapplied':
            return work.unapplied(rid)
        if method == 'work.decide':
            return work.decide(rid, _int(params.get('module')), _int(params.get('criterion')), params.get('passed'), params.get('reason'))
        if method == 'work.decide_all':
            mod = params.get('module')
            return work.decide_all(rid, None if mod is None else _int(mod))
        if method == 'work.answer':
            return work.answer(rid, _int(params.get('card')), _int(params.get('choice')), params.get('reason'))
        if method == 'work.answer_recommended':
            return work.answer_recommended(rid)
        if method == 'work.defer_person':
            return work.set_defer_person(rid, params.get('enabled'), promote=params.get('promote', True))
        if method == 'work.feedback':
            return work.decide_many(rid, _int(params.get('module')), params.get('decisions'), review_step=_int(params.get('review_step')))
        if method == 'work.retry':
            return work.retry(rid, _int(params.get('module')), note=params.get('note'), handoff=params.get('handoff'),
                              by='ai' if params.get('by') == 'ai' else 'user')
        if method == 'work.message':
            to = params.get('module')
            reply = params.get('reply_to')
            return work.post_message(rid, None if to is None else _int(to), params.get('text'),
                                     reply_to=None if reply is None else _int(reply))
        if method == 'work.align':
            return work.align(rid, notes=params.get('notes') or [], conflict=params.get('conflict'))
        if method == 'work.interrupted':
            return work.interrupted(rid)
        if method == 'work.abandon':
            return work.abandon_running(rid, steps=params.get('steps'))
        if method == 'work.applied':
            return work.applied(rid, params.get('files'))
        if method == 'work.tweak':
            return work.tweak(rid, _int(params.get('module')), params.get('text'), feedback_key=params.get('feedback_key'))
    raise OutlineError('不支持的操作')


def serve(channel, stdin, stdout):
    while True:
        line = stdin.readline(MAX_LINE + 1)
        if not line:
            return 0
        # Only the canonical local upload frame may span the ordinary protocol limit.
        large = len(line) > MAX_LINE and re.match(_FRAME_ID + r'\s*"method"\s*:\s*"member\.quarantine"\s*,', line)
        if large and not line.endswith('\n'):
            line += stdin.readline(MAX_MEMBER_LINE + 1 - len(line))
        if len(line) > (MAX_MEMBER_LINE if large else MAX_LINE):
            header = re.match(_FRAME_ID, line)
            reply = {'id': int(header[1]) if header else None, 'error': {'message': '内容太长了'}}
            while line and not line.endswith('\n'):   # discard the rest of the over-long line
                line = stdin.readline(MAX_LINE + 1)
        elif not line.strip():
            continue
        else:
            try:
                request = json.loads(line)
                if large and request.get('method') != 'member.quarantine':
                    raise ValueError('invalid upload envelope')
                reply = handle(channel, request)
            except ValueError:
                reply = {'id': None, 'error': {'message': '请求格式不对'}}
        stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
        stdout.flush()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--data-dir', required=True)
    arguments = parser.parse_args(argv)
    try:
        channel = LocalChannel(arguments.data_dir, keep_open=True)
    except LocalChannelError as error:
        print('local_backend: ' + str(error), file=sys.stderr)
        return 2
    stdin = open(sys.stdin.fileno(), 'r', encoding='utf-8', errors='replace', newline='\n', closefd=False)
    stdout = open(sys.stdout.fileno(), 'w', encoding='utf-8', newline='\n', closefd=False)
    with channel:
        return serve(channel, stdin, stdout)


if __name__ == '__main__':
    sys.exit(main())
