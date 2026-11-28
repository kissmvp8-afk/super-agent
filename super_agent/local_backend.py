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
import os
import re
import stat
import sys

from . import __version__
from . import local_planner, professional
from .artifacts import ArtifactStore, ArtifactRef
from .execution_contracts import ExecutionDenied, strict_json
from .execution_boundary import PrivateSession, ExecutionBoundary
from .execution_ledger import ExecutionLedger
from .execution_evidence import ExecutionEvidenceStore
from .local_channel import LocalChannel, LocalChannelError
from .local_score import prepare_labels, preserve_labels
from .local_work import WorkLedger
from .outline_plans import MAX_ROLES, OutlineError, OutlineLedger, rules as outline_rules

MAX_LINE = 256 * 1024
# The desktop writes the integer correlation ID before any potentially large params.
_FRAME_ID = r'^\s*\{\s*"id"\s*:\s*(-?(?:0|[1-9][0-9]{0,15}))\s*,'
MAX_NOTE = 8000      # what the user adds when asking for a revision, with the suggestions they adopted
GENERIC_ERROR = '出了点问题，请重试；如果一直这样，请重启软件'


# C1 pilot: six-key authenticated requests and nine-key signed responses.
# U/P/F retain bare privileged errors; B is sealed inside the boundary.
# Per-operation business shapes remain unchanged and are not interoperable.


def _execution_boundary(channel, session):
    root = channel.data_dir / 'execution'
    try:
        os.mkdir(root, mode=0o700)
    except FileExistsError:
        pass
    ledger = ExecutionLedger(root)   # validates the existing protected root
    artifact_store = ArtifactStore(root / 'artifacts', allowed_scopes={'execution-evidence'})

    def artifact_put(store, data):
        store.put('execution-evidence', data)

    def artifact_get(store, sha256_hex):
        if type(sha256_hex) is not str or not re.fullmatch(r'[0-9a-f]{64}', sha256_hex):
            raise ValueError
        info = os.stat(store.root / 'execution-evidence' / sha256_hex)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError
        return store.get(ArtifactRef('execution-evidence', sha256_hex, info.st_size))

    # OPEN O10: no trusted sanitizer; ingest keeps denying sanitizer_unavailable.
    evidence = ExecutionEvidenceStore(
        root, artifact_store=artifact_store, artifact_put=artifact_put,
        artifact_get=artifact_get,
    )
    # OPEN O5/O6: no trusted profiles or binding resolver exists in this backend.
    # Missing dependencies deny profile_unavailable / bindings_unavailable;
    # policy and code_gate_disabled may deny earlier. No fabricated bindings.
    return ExecutionBoundary(
        ledger, session=session, profiles={}, binding_resolver=None,
        evidence_verifier=evidence.verify, code_gate=False,
    )


def handle(channel, request, boundary=None):
    """One request (already parsed) -> the reply dict."""
    if (
        type(request) is dict
        and set(request) == {
            'session_id', 'sequence', 'operation', 'payload_digest', 'payload', 'mac',
        }
        and type(request.get('operation')) is str
        and request['operation'].startswith('execution.')
    ):
        if boundary is None:
            return {'error': {'code': 'session_required'}}
        try:
            return boundary.handle(request)
        except ExecutionDenied as error:
            return {'error': {'code': error.code}}
        except Exception as error:
            if boundary.session is not None:
                boundary.session.invalidate()
            print('local_backend: %s in %s' % (type(error).__name__, request['operation']), file=sys.stderr, flush=True)
            return {'error': {'code': 'operation_failed'}}
    # Recognizable malformed execution envelopes must never reach ordinary work.
    if type(request) is dict and set(request) & {
        'operation', 'mac', 'payload_digest', 'session_id',
    }:
        if boundary is not None and boundary.session is not None:
            boundary.session.invalidate()
        return {'error': {'code': 'invalid_session_message'}}
    if type(request) is not dict or type(request.get('id')) is not int or type(request.get('method')) is not str:
        return {'id': None, 'error': {'message': '请求格式不对'}}
    ident, method, params = request['id'], request['method'], request.get('params', {})
    if set(request) & {'operation', 'mac', 'payload_digest', 'verified', 'trusted'}:
        return {'id': ident, 'error': {'message': '请求格式不对'}}
    if type(params) is not dict:
        return {'id': ident, 'error': {'message': '请求格式不对'}}
    if method.startswith('execution.'):
        return {'id': ident, 'error': {'message': '不支持的操作'}}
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
                office = params.get('office') is True
                with _ledger(channel) as ledger:
                    outlines = ledger.list_statuses(ids)
                    planners = ledger.office_planners(ids) if office else {}
                with _ledger(channel, WorkLedger, 'work.sqlite') as work:
                    progress = work.list_progress(ids, office=office, waiting_modules=params.get('waiting_modules') is True)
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
            proposal = local_planner.outline_object(params.get('output'))
            scoring = params.get('score_for')
            if scoring in ('draft', 'revise'):
                prepare_labels(proposal, prospective=True)
                if scoring == 'revise' or params.get('professional') is True:
                    latest = ledger.version(request['id'])
                    preserve_labels(proposal, (latest or {}).get('outline'))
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


def serve(channel, stdin, stdout, boundary=None):
    while True:
        line = stdin.readline(MAX_LINE + 1)
        if not line:
            return 0
        if len(line) > MAX_LINE:
            header = re.match(_FRAME_ID, line)
            reply = {'id': int(header[1]) if header else None, 'error': {'message': '内容太长了'}}
            while line and not line.endswith('\n'):   # discard the rest of the over-long line
                line = stdin.readline(MAX_LINE + 1)
        elif not line.strip():
            continue
        else:
            try:
                reply = handle(channel, strict_json(line), boundary)
            except (ValueError, ExecutionDenied):
                # Parsing has not authenticated a request; never sign this reply.
                reply = {'id': None, 'error': {'message': '请求格式不对'}}
        stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
        stdout.flush()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--data-dir', required=True)
    parser.add_argument('--execution-key-fd', type=int, default=None)
    arguments = parser.parse_args(argv)
    try:
        channel = LocalChannel(arguments.data_dir)
    except LocalChannelError as error:
        print('local_backend: ' + str(error), file=sys.stderr)
        return 2
    boundary = None
    if arguments.execution_key_fd is not None:
        try:
            session = PrivateSession.from_pipe(arguments.execution_key_fd)
            boundary = _execution_boundary(channel, session)
        except Exception as error:
            print('local_backend: %s in execution' % type(error).__name__, file=sys.stderr, flush=True)
    stdin = open(sys.stdin.fileno(), 'r', encoding='utf-8', errors='replace', newline='\n', closefd=False)
    stdout = open(sys.stdout.fileno(), 'w', encoding='utf-8', newline='\n', closefd=False)
    return serve(channel, stdin, stdout, boundary)




# OPEN QUESTIONS (C1 wiring, local_backend.py)
# O4: envelope aligned; authenticator vectors are in the shared fixture;
# remaining operation business migrations are unresolved.
# M1 resolved: exact six-key requests include session_id and payload_digest.
# M2 resolved: request HMAC uses /v1/request\0.
# M3 resolved: request HMAC covers the full five-key body including payload.
# M4 resolved: bind the peer's bare hex ID after authentication; retain local owner.
# M5 resolved: PrivateSession signs exact nine-key responses with /v1/response\0.
# Success and B denial return those envelopes directly; U/P/F remain bare errors.
# Need agreed per-operation request/response schemas from both owning modules:
# prepare_confirmation: challenge vs challenge_id, seconds vs expires_at_ms,
# scope one_action_one_use vs one-action, plus Python profile/grant_seconds.
# issue_grant: Python action_id/challenge/confirmed -> grant_id/expires_at;
# JS challenge_id/action_digest/policy_digest/approved -> issued/action_id/action_digest.
# admit: Python omits action_id and adds launch_allowed to admitted.
# claim: Python intent_id/action_id/action_digest/launch_token/expires_at vs
# JS action/action_digest/policy_digest/authorization_id/expires_at_ms.
# launch_check: launch_token vs authorization_id/action_digest requests;
# launch_allowed vs allowed/authorization_id/policy_digest responses.
# receipt: evidence_digest vs authorization_id/raw_artifact_digest/sanitized_artifact_digest/truncated;
# succeeded/not_started vs ok/stopped outcomes; receipt_digest/outcome vs recorded.
# revoke matches; no translation or alias is supplied for the other operations.
# O5: no baseline ActionSpec constructor caller exists. WorkLedger.next returns
# only {action, step, module, provider, model, ...}, not an ActionSpec binding.
# Need the trusted constructor owner, owner-session binding, in-process
# register_action call site, and action-id handoff; work protocols are unchanged.
# O6: need a trusted profiles dict keyed by profile_digest, binding_resolver
# signature/source and current-binding checks, and an evidence sanitizer source.
# O10: sanitizer is missing, so ingest denies sanitizer_unavailable; need the
# trusted sanitizer implementation and exact-secret configuration source.
# MAX_LINE: need transport agreement reconciling 256 KiB framing with the
# 2,097,152-byte JSON document limit; the existing framing remains unchanged.
# With profiles={} and binding_resolver=None, every privileged operation
# currently denies with a classified code; this wires session + dispatch only
# and enables NO real execution.
if __name__ == '__main__':
    sys.exit(main())
