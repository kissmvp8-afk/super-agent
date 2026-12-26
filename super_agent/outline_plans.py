"""Outlines for the desktop app's planning step (docs/desktop-planning-design.md): versions, user edits, second opinions, approval.

An outline is what the user and the AI agree on before any work: a one-line goal, ordered modules, and for each module the
acceptance criteria ("how do we know it is done"), each saying how it will be checked. Every version is kept with the sha256 of its
canonical JSON (its fingerprint). Approving freezes one exact version, named by number and fingerprint; after that no version can be
added (a change needs a new approval flow, not a silent edit). Nothing here runs an AI, writes a control document or starts work.
"""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import time

from . import professional
from .confined_sqlite import connect as connect_database

CHECKS = ('auto', 'screenshot', 'person')   # 自动检查 / 截图给你看 / 需要你亲自试
CHECK_WORDS = {'auto': '自动检查', 'screenshot': '截图给你看', 'person': '需要你亲自试'}
LEVELS = ('normal', 'hard')   # an older field, kept so older outlines still read; the planning AI now picks each module's model directly
LEVEL_WORDS = {'normal': '普通', 'hard': '难'}
# Room, not a target (2026-12-25, the user: 能让 AI 自己完成的尽量不要限制): how long an entry is, is the planning AI's judgement. These only
# stop a runaway answer; a name is a label on the page and stays short.
LIMITS = {'goal': 3000, 'name': 60, 'what': 8000, 'criterion': 3000, 'question': 2000, 'option': 400, 'answer': 4000, 'notes': 10000,
          'tech': 20000, 'technical': 30000, 'why': 1000}
PART_WHAT = 2000
# Who does a module (the dispatch, written into the outline by the planning AI and editable by the user): a provider and a model.
PROVIDERS = ('claude', 'codex', 'antigravity', 'kimi', 'grok', 'deepseek', 'glm', 'gemini')   # gemini: older outlines (now Antigravity)
MODEL = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}\Z')   # a model name: no spaces or shell characters (Windows cmd.exe safe)
OPENCODE_PREFIX = {'deepseek': 'deepseek/', 'glm': 'zhipuai/'}  # an API-key provider's model must be that provider's
REUSE_ID = re.compile(r'm-[0-9a-f]{16}\Z')
FOLDER = re.compile(r'[a-z0-9][a-z0-9-]{0,39}\Z')   # a module's own folder in the project: modules/<folder>/                      # a module in the module library (desktop/src/library.js)
MAX_REUSE = 5
MAX_LESSONS = 3              # public lessons (Yu-Gong) the planning AI picked for one module; read in full by its writer and checker
MAX_SUGGESTED_ROLES = 3      # public roles the planning AI suggests; the user clicks 采用 before one joins the team (2026-12-19)
LESSON_ID = re.compile(r'[0-9a-f]{20}\Z')
SUGGEST_STEPS = ('write', 'review', 'act', 'check')   # planning is already under way: not a step to suggest a role for
MAX_PARTS = 40
ROLE_ID = re.compile(r'r-[0-9a-f]{16}\Z')   # a role the user wrote (desktop/src/roles.js): its own requirements for planning, writing or checking
# The three fixed jobs, and the two kinds of extra job a role can be (an imported team may have more members than the three):
#   act    works on the module after the writer and before the checker (it may change the module's files, like the writer);
#   check  checks the module together with the checker (read only; problems send it back to the writer).
ROLE_STEPS = ('plan', 'write', 'review', 'act', 'check')
EXTRA_STEPS = ('act', 'check')
ROLE_STEP_WORDS = {'plan': '做规划', 'write': '写代码', 'review': '检查代码', 'act': '额外岗位·动手', 'check': '额外岗位·检查'}
PART_TASK = 80   # a role's part: what this one of its jobs is about ("审核前端"), and who does it
MAX_EXTRA = 3   # extra jobs per module
MAX_RULES, RULE_TEXT = 20, 200   # the team's rules: what the user asked for again and again, followed in every step (desktop/src/habits.js)
MAX_ROLES = 10
ROLE_PROMPT = 4000   # planned parts of a module: what it will consist of (components, interfaces, functions), for the development details
MAX_MODULES, MAX_CRITERIA, MAX_QUESTIONS, MAX_SUGGESTIONS = 20, 40, 10, 10
# Words that make a criterion impossible to check on their own; the page asks for a rewrite (a hint, not a refusal).
VAGUE = ('好用', '美观', '漂亮', '流畅', '完善', '友好', '高效', '体验好', '易用', '优雅')


class OutlineError(ValueError):
    """An outline or a request the ledger refuses; the message is plain Chinese for the app to show."""


def _text(value, limit, what, *, allow_empty=False):
    if not isinstance(value, str):
        raise OutlineError('%s必须是文字' % what)
    value = value.strip()
    if not value and not allow_empty:
        raise OutlineError('%s不能是空的' % what)
    if len(value) > limit:
        raise OutlineError('%s太长了（最多 %d 个字）' % (what, limit))
    if any(ord(c) < 32 and c not in '\n\t' for c in value):
        raise OutlineError('%s里有不能显示的字符' % what)
    return value


def clip(value, limit):
    """What an AI wrote, without characters that cannot be shown and no longer than limit: cut at the end of a sentence when one ends
    in the last third, else with an ellipsis."""
    value = re.sub(r'[\x00-\x08\x0b-\x1f\x7f]+', ' ', value).strip()
    if len(value) <= limit:
        return value
    ends = [m.end() for m in re.finditer(r'[。！？；\n]|[.!?;](?=\s)', value[:limit])]
    return value[:ends[-1]].strip() if ends and ends[-1] > limit * 2 // 3 else value[:limit - 1].rstrip() + '…'


def job(item):
    """One job of a module's dispatch: {provider, model} (model None: that program's own default model)."""
    if type(item) is not dict or set(item) != {'provider', 'model'} or item['provider'] not in PROVIDERS:
        raise OutlineError('模块要写清由哪个 AI 来做')
    model = item['model']
    if model is not None:
        if type(model) is not str or not MODEL.match(model):
            raise OutlineError('模型名称只能用字母、数字和 . _ : / -，不能有空格')
        prefix = OPENCODE_PREFIX.get(item['provider'])
        if prefix and not model.startswith(prefix):
            raise OutlineError('这一家的模型名称要以 %s 开头' % prefix)
    return {'provider': item['provider'], 'model': model}


def dispatch(value):
    """A module's dispatch: {'write': job, 'review': job[, 'extra': {role id: job}]}, or None (not handed out yet). 'extra' says who
    does each extra job the module has (left out when it has none)."""
    if value is None:
        return None
    if type(value) is not dict or not {'write', 'review'} <= set(value) <= {'write', 'review', 'extra'}:
        raise OutlineError('模块要写清由谁写、由谁检查')
    clean = {'write': job(value['write']), 'review': job(value['review'])}
    extra = value.get('extra', {})
    if type(extra) is not dict or len(extra) > MAX_EXTRA or any(type(k) is not str or not ROLE_ID.match(k) for k in extra):
        raise OutlineError('额外岗位的分配写得不对')
    if extra:
        clean['extra'] = {k: job(extra[k]) for k in sorted(extra)}
    return clean


def _reuse(value):
    if type(value) is not list or len(value) > MAX_REUSE:
        raise OutlineError('每个模块最多复用 %d 个现成模块' % MAX_REUSE)
    clean, seen = [], set()
    for item in value:
        if type(item) is not dict or set(item) != {'id', 'name', 'source', 'why'} or type(item['id']) is not str \
                or not REUSE_ID.match(item['id']) or item['source'] not in ('local', 'public') or item['id'] in seen:
            raise OutlineError('复用的现成模块写得不对')
        seen.add(item['id'])
        clean.append({'id': item['id'], 'name': _text(item['name'], LIMITS['name'], '现成模块的名称'), 'source': item['source'],
                      'why': _text(item['why'], LIMITS['why'], '复用的理由')})
    return clean


def _lessons(value):
    if type(value) is not list or len(value) > MAX_LESSONS:
        raise OutlineError('每个模块最多参考 %d 条公共经验' % MAX_LESSONS)
    clean, seen = [], set()
    for item in value:
        if type(item) is not dict or set(item) != {'id', 'name', 'why'} or type(item['id']) is not str \
                or not LESSON_ID.match(item['id']) or item['id'] in seen:
            raise OutlineError('参考的公共经验写得不对')
        seen.add(item['id'])
        clean.append({'id': item['id'], 'name': _text(item['name'], LIMITS['name'], '经验的名称'), 'why': _text(item['why'], LIMITS['why'], '参考的理由')})
    return clean


def suggested_roles(value):
    """Public roles the planning AI suggests for this request ({id, name, for_step, why}); only words until the user adopts one."""
    if type(value) is not list or len(value) > MAX_SUGGESTED_ROLES:
        raise OutlineError('建议采用的公共角色最多 %d 个' % MAX_SUGGESTED_ROLES)
    clean, seen = [], set()
    for item in value:
        if type(item) is not dict or set(item) != {'id', 'name', 'for_step', 'why'} or type(item['id']) is not str \
                or not ROLE_ID.match(item['id']) or item['id'] in seen or item['for_step'] not in SUGGEST_STEPS:
            raise OutlineError('建议采用的公共角色写得不对')
        seen.add(item['id'])
        clean.append({'id': item['id'], 'name': _text(item['name'], LIMITS['name'], '角色的名称'), 'for_step': item['for_step'],
                      'why': _text(item['why'], LIMITS['why'], '建议的理由')})
    return clean


def role(item):
    """One of the user's roles: {id, name, summary, steps, prompt, ai[, parts]}. The prompt is the user's own requirements for its
    steps; it is added to the app's fixed instructions and never replaces them. ai (optional, {provider, model}) fixes who does every
    step with this role; None leaves it to the planning AI. parts (optional) splits the role among several AIs, one entry per step:
    {step: {task, ai}}, task what that step is about ("审核前端", may be empty) and ai who does it (None: ai, or the planning AI).
    A role may have at most one extra job (act or check), besides its fixed jobs."""
    if type(item) is not dict or not {'id', 'name', 'summary', 'steps', 'prompt', 'ai'} <= set(item) <= {'id', 'name', 'summary', 'steps',
            'prompt', 'ai', 'parts'} or type(item['id']) is not str or not ROLE_ID.match(item['id']):
        raise OutlineError('角色写得不对')
    steps = item['steps']
    if type(steps) is not list or not steps or len(set(steps)) != len(steps) or any(s not in ROLE_STEPS for s in steps):
        raise OutlineError('角色要写明用在哪些步骤（做规划、写代码、检查代码，或额外岗位）')
    if len(set(steps) & set(EXTRA_STEPS)) > 1:
        raise OutlineError('一个角色的额外工作只能是“写完后补充”或“再查一遍”中的一种')
    steps = [s for s in ROLE_STEPS if s in steps]
    clean = {'id': item['id'], 'name': _text(item['name'], LIMITS['name'], '角色名称'),
             'summary': _text(item['summary'], 300, '角色说明'), 'steps': steps,
             'prompt': _text(item['prompt'], ROLE_PROMPT, '角色的要求'), 'ai': None if item['ai'] is None else job(item['ai'])}
    parts = _role_parts(item.get('parts'), steps)
    if parts:
        clean['parts'] = parts
    return clean


def _role_parts(value, steps):
    if value is None:
        return {}
    if type(value) is not dict or any(k not in steps for k in value):
        raise OutlineError('角色的分工写得不对')
    clean = {}
    for which in steps:
        part = value.get(which)
        if part is None:
            continue
        if type(part) is not dict or set(part) != {'task', 'ai'}:
            raise OutlineError('角色的分工写得不对')
        task = _text(part['task'], PART_TASK, '分工', allow_empty=True)
        ai = None if part['ai'] is None else job(part['ai'])
        if task or ai:
            clean[which] = {'task': task, 'ai': ai}
    return clean


def extra_step(item):
    """The extra job of a role ('act' or 'check'), or None."""
    return next((s for s in item['steps'] if s in EXTRA_STEPS), None)


def role_ai(item, which):
    """Who does this which of a role ({provider, model}), or None (the planning AI chooses)."""
    part = item.get('parts', {}).get(which)
    return part['ai'] if part and part['ai'] else item['ai']


def role_task(item, which):
    part = item.get('parts', {}).get(which)
    return part['task'] if part else ''


def roles(value):
    if type(value) is not list or len(value) > MAX_ROLES:
        raise OutlineError('最多 %d 个角色' % MAX_ROLES)
    clean, seen = [], set()
    for item in value:
        item = role(item)
        if item['id'] in seen:
            raise OutlineError('角色重复了')
        seen.add(item['id'])
        clean.append(item)
    return clean


def _module_roles(value):
    if value is None:
        return {'write': None, 'review': None}
    if type(value) is not dict or not {'write', 'review'} <= set(value) <= {'write', 'review', 'extra'} \
            or any(value[k] is not None and (type(value[k]) is not str or not ROLE_ID.match(value[k])) for k in ('write', 'review')):
        raise OutlineError('模块的角色写得不对')
    extra = value.get('extra', [])
    if type(extra) is not list or len(extra) > MAX_EXTRA or len(set(extra)) != len(extra) \
            or any(type(v) is not str or not ROLE_ID.match(v) for v in extra):
        raise OutlineError('模块的额外岗位写得不对（最多 %d 个，不能重复）' % MAX_EXTRA)
    clean = {'write': value['write'], 'review': value['review']}
    if extra:
        clean['extra'] = list(extra)
    return clean


MODULE_KEYS = {'score_kind', 'difficulty', 'score', 'name', 'what', 'criteria', 'level', 'reuse', 'lessons', 'dispatch', 'tech', 'parts', 'folder', 'roles', 'after'}

OUTLINE_KEYS = {'goal', 'modules', 'questions', 'notes', 'technical', 'roles', 'rules', 'scale', 'contracts', 'professional', 'suggested_roles'}


def _browser_trial(value):
    if type(value) is not list or not 2 <= len(value) <= 8:
        raise OutlineError('网页试玩要有 2 到 8 步，并以检查结果结束')
    fields = {'click': {'target'}, 'fill': {'target', 'value'}, 'reload': set(), 'see': {'text'}}
    clean = []
    for action in value:
        op = action.get('op') if type(action) is dict else None
        if type(op) is not str or op not in fields or set(action) != fields[op] | {'op'}:
            raise OutlineError('网页试玩只支持点击、填写、刷新和查看结果')
        clean.append({'op': op, **{k: _text(action[k], 100, '试玩操作') for k in sorted(fields[op])}})
    if clean[-1]['op'] != 'see' or not any(s['op'] in ('click', 'fill') for s in clean):
        raise OutlineError('网页试玩需要实际操作，并在最后检查可见的结果')
    return clean


def module_after(module):
    """The folders of the modules this one waits for (its prerequisites); empty when it can start at once."""
    return module.get('after', [])


def _after(modules, raw):
    """Each module's prerequisites (`after`: the folders of the modules it waits for) checked against the whole outline: every one
    names another module's folder and nothing waits for itself in a circle.
    Left out of a module with none, so outlines approved before prerequisites existed keep their fingerprint."""
    folders = {m['folder']: n for n, m in enumerate(modules) if m['folder']}
    for module, source in zip(modules, raw):
        after = source.get('after', [])
        if type(after) is not list or len(after) > MAX_MODULES or any(type(f) is not str for f in after) or len(set(after)) != len(after):
            raise OutlineError('模块“%s”要等的模块写得不对' % module['name'])
        for folder in after:
            if folder not in folders or folder == module['folder']:
                raise OutlineError('模块“%s”要等的模块“%s”不在大纲里' % (module['name'], folder))
        if after:
            module['after'] = sorted(after, key=folders.get)
    state = {}

    def visit(n):   # depth-first: 1 = on the current path (seeing it again is a circle), 2 = checked
        if state.get(n) == 1:
            raise OutlineError('模块之间互相等待，转成了一个圈（例如“%s”）' % modules[n]['name'])
        if state.get(n) == 2:
            return
        state[n] = 1
        for folder in module_after(modules[n]):
            visit(folders[folder])
        state[n] = 2
    for n in range(len(modules)):
        visit(n)


def _parts(value):
    if type(value) is not list or len(value) > MAX_PARTS:
        raise OutlineError('每个模块最多写 %d 个组成部分' % MAX_PARTS)
    clean = []
    for item in value:
        if type(item) is not dict or set(item) != {'name', 'what'}:
            raise OutlineError('模块的组成部分写得不对')
        clean.append({'name': _text(item['name'], 80, '组成部分的名称'), 'what': _text(item['what'], PART_WHAT, '组成部分的说明')})
    return clean


def validate(outline):
    """The outline in its one canonical shape, or OutlineError. Unknown keys are refused, nothing is guessed.

    Two layers: what the user reviews (goal, modules: what each does, how it counts as done, its difficulty, which existing modules
    it reuses, which AI and model do it; questions) and the technical details only the AIs need (`technical` for the whole outline,
    `tech` per module: interfaces, data formats, technology), which the app keeps folded away. Optional fields read as their defaults
    (level normal, no reuse, not handed out, no technical details), so the canonical shape always has every field, except roles:
    a module's `roles` (which of the user's roles writes and checks it) and the outline's `roles` (a copy of every role used, so the
    approved outline fixes their wording) appear only when a role is used, and a role nobody uses is dropped."""
    if type(outline) is not dict or set(outline) - OUTLINE_KEYS or not {'goal', 'modules'} <= set(outline):
        raise OutlineError('大纲必须有“目标”和“模块”，不能有别的内容')
    known = {r['id']: r for r in roles(outline.get('roles', []))}
    modules = outline['modules']
    if type(modules) is not list or not 1 <= len(modules) <= MAX_MODULES:
        raise OutlineError('大纲要有 1 到 %d 个模块' % MAX_MODULES)
    clean_modules, names, folders = [], set(), set()
    for number, module in enumerate(modules, 1):
        if type(module) is not dict or not {'name', 'what', 'criteria'} <= set(module) <= MODULE_KEYS:
            raise OutlineError('第 %d 个模块要写清名称、做什么、怎么算做好了' % number)
        level = module.get('level', 'normal')   # an outline written before levels existed reads as all normal
        if level not in LEVELS:
            raise OutlineError('模块的难度只能是“普通”或“难”')
        name = _text(module['name'], LIMITS['name'], '模块名称')
        if name in names:
            raise OutlineError('有两个模块都叫“%s”' % name)
        names.add(name)
        criteria = module['criteria']
        if type(criteria) is not list or not 1 <= len(criteria) <= MAX_CRITERIA:
            raise OutlineError('模块“%s”要有 1 到 %d 条验收标准' % (name, MAX_CRITERIA))
        clean_criteria = []
        for criterion in criteria:
            if type(criterion) is not dict or not {'text', 'check'} <= set(criterion) <= {'text', 'check', 'trial'} or criterion['check'] not in CHECKS:
                raise OutlineError('模块“%s”的验收标准要写明内容和检查方式' % name)
            clean_criteria.append({'text': _text(criterion['text'], LIMITS['criterion'], '验收标准'), 'check': criterion['check']})
            if 'trial' in criterion:
                clean_criteria[-1]['trial'] = _browser_trial(criterion['trial'])
        folder = module.get('folder')
        if folder is not None:
            if type(folder) is not str or not FOLDER.match(folder):
                raise OutlineError('模块的文件夹名只能用小写英文字母、数字和连字符（例如 ledger-entry）')
            if folder in folders:
                raise OutlineError('有两个模块用了同一个文件夹“%s”' % folder)
            folders.add(folder)
        clean_modules.append({'folder': folder, 'name': name, 'what': _text(module['what'], LIMITS['what'], '模块说明'), 'criteria': clean_criteria,
                              'level': level, 'reuse': _reuse(module.get('reuse', [])), 'dispatch': dispatch(module.get('dispatch')),
                              'tech': _text(module.get('tech', ''), LIMITS['tech'], '技术细节', allow_empty=True),
                              'parts': _parts(module.get('parts', []))})
        if 'score_kind' in module and module['score_kind'] in ('ui', 'data', 'test', 'chore', 'logic', 'docs'):
            clean_modules[-1]['score_kind'] = module['score_kind']
        if 'difficulty' in module:
            if module['difficulty'] not in ('light', 'normal', 'hard', 'unknown'):
                raise OutlineError('不认识这个事前难度')
            clean_modules[-1]['difficulty'] = module['difficulty']
        if 'score' in module:
            clean_modules[-1]['score'] = _score(module['score'])
        lessons = _lessons(module.get('lessons', []))
        if lessons:   # left out when none, so outlines approved before lessons existed keep their fingerprint
            clean_modules[-1]['lessons'] = lessons
        assigned = _module_roles(module.get('roles'))
        _check_roles(clean_modules[-1], assigned, known)
        if assigned != NO_ROLES:   # left out when unused, so outlines approved before roles existed keep their fingerprint
            clean_modules[-1]['roles'] = assigned
    _after(clean_modules, modules)
    questions = outline.get('questions', [])
    if type(questions) is not list or len(questions) > MAX_QUESTIONS:
        raise OutlineError('问题最多 %d 个' % MAX_QUESTIONS)
    clean_questions = []
    for question in questions:
        if type(question) is not dict or set(question) - {'icons'} != {'text', 'options', 'answer'}:
            raise OutlineError('每个问题要有问题、选项和回答（还没回答就写 null）')
        options = question['options']
        if type(options) is not list or not 2 <= len(options) <= 5:
            raise OutlineError('每个问题要有 2 到 5 个选项')
        answer = question['answer']
        clean_questions.append({
            'text': _text(question['text'], LIMITS['question'], '问题'),
            'options': [_text(option, LIMITS['option'], '选项') for option in options],
            'answer': None if answer is None else _text(answer, LIMITS['answer'], '回答'),
        })
        icons = _icons(question.get('icons'), options)
        if icons:   # left out when none, so outlines approved before keep their fingerprint
            clean_questions[-1]['icons'] = icons
    used = {r for m in clean_modules for r in module_role_ids(m)}
    result = {'goal': _text(outline['goal'], LIMITS['goal'], '目标'), 'modules': clean_modules, 'questions': clean_questions,
              'technical': _text(outline.get('technical', ''), LIMITS['technical'], '技术规则', allow_empty=True)}
    if 'professional' in outline:
        result['professional'] = professional.sections(outline['professional'], OutlineError)
    if used:   # a copy of each role used, frozen with the outline (left out when none is used, like a module's roles)
        result['roles'] = [r for r in known.values() if r['id'] in used]
    suggested = suggested_roles(outline.get('suggested_roles', []))
    if suggested:
        result['suggested_roles'] = suggested
    if 'notes' in outline:
        result['notes'] = _text(outline['notes'], LIMITS['notes'], '备注', allow_empty=True)
    kept = rules(outline.get('rules', []))
    if kept:   # left out when there are none, like roles, so older outlines keep their fingerprint
        result['rules'] = kept
    size = scale(outline.get('scale'), folders)
    if size:   # left out when the AI said nothing about it
        result['scale'] = size
    agreed = contracts(outline.get('contracts', []), folders)
    if agreed:   # left out when there are none, so older outlines keep their fingerprint
        result['contracts'] = agreed
    return result


# The drawings an option of a question may carry; the page draws them (desktop/src/renderer/module-figure.js, the same list).
OPTION_ICONS = ('computer', 'phone', 'sync', 'cloud', 'lock', 'person', 'people', 'table', 'chart', 'calendar', 'bell', 'picture', 'file',
                'money', 'speed', 'shield', 'palette', 'globe')


def _icons(value, options):
    """One drawing (or null) for each option of a question. Anything else is dropped: it is only decoration."""
    if type(value) is not list or len(value) != len(options):
        return None
    icons = [i if type(i) is str and i in OPTION_ICONS else None for i in value]
    return icons if any(icons) else None


def _score(value):
    """How a module's difficulty was counted (local_score.score), shown to the person; set: the level they chose instead."""
    if type(value) is not dict or not {'points', 'items'} <= set(value) <= {'points', 'items', 'set'} or type(value['points']) is not int \
            or type(value['items']) is not list or len(value['items']) > 10 or value.get('set', 'hard') not in ('light', 'normal', 'hard') \
            or any(type(i) is not dict or set(i) != {'id', 'points', 'why'} or type(i['id']) is not str or type(i['points']) is not int
                   for i in value['items']):
        raise OutlineError('难度分的格式不对')
    return {'points': value['points'], 'items': [{'id': i['id'][:20], 'points': i['points'], 'why': _text(i['why'], 200, '难度的理由', allow_empty=True)}
                                                 for i in value['items']], **({'set': value['set']} if 'set' in value else {})}


# ---- interface agreements between modules (docs/desktop-module-messages.md, "接口约定") -------------------------------------------
# Written by the planning AI before any module starts: what one module (the owner) offers and which modules use it (a function, an
# API route, a data format, a file), in technical words for the AIs. Frozen with the outline; during the work only the owner may
# change one, and the work ledger then tells every user of it. A contract that names a module no longer in the outline (the user
# removed or renamed it) loses that user, or is dropped with its owner, rather than making the outline invalid.
MAX_CONTRACTS, CONTRACT_NAME, CONTRACT_TEXT = 40, 60, 12000


def contracts(value, folders=()):
    if value is None:
        return []
    if type(value) is not list or len(value) > MAX_CONTRACTS:
        raise OutlineError('接口约定最多 %d 条' % MAX_CONTRACTS)
    clean, names = [], set()
    for item in value:
        if type(item) is not dict or set(item) != {'name', 'owner', 'users', 'text'} or type(item['users']) is not list \
                or type(item['owner']) is not str or any(type(u) is not str for u in item['users']):
            raise OutlineError('每条接口约定要写名称、由哪个模块提供、哪些模块使用和具体内容')
        name = _text(item['name'], CONTRACT_NAME, '接口约定的名称')
        if name in names:
            raise OutlineError('有两条接口约定都叫“%s”' % name)
        if item['owner'] not in folders:
            continue
        users = sorted({u for u in item['users'] if u in folders and u != item['owner']})
        if not users:
            continue
        names.add(name)
        clean.append({'name': name, 'owner': item['owner'], 'users': users, 'text': _text(item['text'], CONTRACT_TEXT, '接口约定的内容')})
    return clean


# ---- how big a project is (docs/desktop-roles.md, "大项目分管设计") -------------------------------------------------------------
# The planning AI says which of a few signals the request has, and how its modules group into areas (前端, 后端...). The app counts
# them (more than BIG_MODULES modules is one more): two or more, with at least two areas, and the outline page suggests that each area
# be designed in more detail by the AI that will write it. Only when the user agrees ("refined" lists the areas done since).
SIGNALS = {'ui': '有界面', 'api': '有接口', 'db': '有数据库', 'sensitive': '涉及登录、付款或个人信息', 'existing': '改的是已有的大项目'}
BIG_MODULES = 6
MAX_AREAS, AREA_NAME = 4, 20


def scale(value, folders=()):
    """{signals: [...], areas: [{name, folders}], refined: [area name...]}, or {} when the AI said nothing."""
    if value is None or value == {}:
        return {}
    if type(value) is not dict or not {'signals', 'areas'} <= set(value) <= {'signals', 'areas', 'refined'}:
        raise OutlineError('项目大小写得不对')
    signals = value['signals']
    if type(signals) is not list or any(s not in SIGNALS for s in signals):
        raise OutlineError('项目大小的信号写得不对')
    areas, seen, names = value['areas'], set(), []
    if type(areas) is not list or len(areas) > MAX_AREAS:
        raise OutlineError('项目最多分 %d 个部分' % MAX_AREAS)
    clean_areas = []
    for area in areas:
        if type(area) is not dict or set(area) != {'name', 'folders'} or type(area['folders']) is not list or not area['folders'] \
                or any(f not in folders or f in seen for f in area['folders']):
            raise OutlineError('项目的部分写得不对（每个模块最多属于一个部分）')
        seen.update(area['folders'])
        name = _text(area['name'], AREA_NAME, '部分的名称')
        if name in names:
            raise OutlineError('项目的部分重名了')
        names.append(name)
        clean_areas.append({'name': name, 'folders': list(area['folders'])})
    refined = value.get('refined', [])
    if type(refined) is not list or any(r not in names for r in refined) or len(set(refined)) != len(refined):
        raise OutlineError('项目大小写得不对')
    clean = {'signals': [s for s in SIGNALS if s in signals], 'areas': clean_areas}
    if refined:
        clean['refined'] = [n for n in names if n in refined]
    return clean


def scale_advice(outline):
    """Why this project is big, in words (empty: not big enough to suggest designing each area in more detail)."""
    size = outline.get('scale') or {}
    reasons = [SIGNALS[s] for s in size.get('signals', [])]
    if len(outline['modules']) > BIG_MODULES:
        reasons.insert(0, '模块有 %d 个' % len(outline['modules']))
    return reasons if len(reasons) >= 2 and len(size.get('areas', [])) >= 2 else []


def rules(value):
    """The team's rules (the user's, never an AI's): short sentences every step follows, frozen with the outline like the roles."""
    if type(value) is not list or len(value) > MAX_RULES:
        raise OutlineError('团队规矩最多 %d 条' % MAX_RULES)
    clean = []
    for item in value:
        item = _text(item, RULE_TEXT, '团队规矩')
        if item not in clean:
            clean.append(item)
    return clean


def role_id(item):
    """A role's id: the first 16 hex digits of the sha256 of its content, the same as desktop/src/custom-roles.js (idOf)."""
    pick = lambda j: j and {'model': j['model'], 'provider': j['provider']}
    content = {'ai': pick(item['ai']), 'name': item['name']}
    if item.get('parts'):   # left out when the role is not split, so older roles keep their ids
        content['parts'] = {s: {'ai': pick(p['ai']), 'task': p['task']} for s, p in item['parts'].items()}
    content.update({'prompt': item['prompt'], 'steps': item['steps'], 'summary': item['summary']})
    canonical_role = json.dumps(content, ensure_ascii=False, separators=(',', ':'))
    return 'r-' + hashlib.sha256(canonical_role.encode('utf-8')).hexdigest()[:16]


NO_ROLES = {'write': None, 'review': None}


def module_roles(module):
    """{'write': role id or None, 'review': ...[, 'extra': [role id, ...]]} of a validated module."""
    return module.get('roles', NO_ROLES)


def module_role_ids(module):
    assigned = module_roles(module)
    return [r for r in (assigned['write'], assigned['review'], *assigned.get('extra', [])) if r is not None]


def module_extras(outline, idx):
    """The extra jobs of a module, in order, as (role, job): first those that act (after the writer), then those that check (with
    the checker)."""
    module = outline['modules'][idx]
    ids = module_roles(module).get('extra', [])
    jobs = (module['dispatch'] or {}).get('extra', {})
    found = [(outline_role(outline, rid), jobs.get(rid)) for rid in ids]
    return [x for x in found if extra_step(x[0]) == 'act'] + [x for x in found if extra_step(x[0]) == 'check']


def outline_role(outline, rid):
    return None if rid is None else next(r for r in outline.get('roles', []) if r['id'] == rid)


def _check_roles(module, assigned, known):
    """A module's role for a step must be one of the outline's roles, meant for that step; a role that fixes its AI fixes that step's
    dispatch."""
    for kind in ('write', 'review'):
        rid = assigned[kind]
        if rid is None:
            continue
        if rid not in known:
            raise OutlineError('模块“%s”用了一个不存在的角色' % module['name'])
        chosen = known[rid]
        if kind not in chosen['steps']:
            raise OutlineError('角色“%s”不能用来%s' % (chosen['name'], ROLE_STEP_WORDS[kind]))
        fixed = role_ai(chosen, kind)
        if fixed is not None and module['dispatch'] is not None and module['dispatch'][kind] != fixed:
            raise OutlineError('角色“%s”指定了由哪个 AI 来做，模块“%s”要按它分配' % (chosen['name'], module['name']))
    for rid in assigned.get('extra', []):
        if rid not in known:
            raise OutlineError('模块“%s”用了一个不存在的角色' % module['name'])
        chosen = known[rid]
        if extra_step(chosen) is None:
            raise OutlineError('角色“%s”不是额外岗位' % chosen['name'])
        if module['dispatch'] is not None:
            given = module['dispatch'].get('extra', {}).get(rid)
            if given is None:
                raise OutlineError('模块“%s”的额外岗位“%s”还没分配由谁来做' % (module['name'], chosen['name']))
            fixed = role_ai(chosen, extra_step(chosen))
            if fixed is not None and given != fixed:
                raise OutlineError('角色“%s”指定了由哪个 AI 来做，模块“%s”要按它分配' % (chosen['name'], module['name']))
    if module['dispatch'] is not None and set(module['dispatch'].get('extra', {})) - set(assigned.get('extra', [])):
        raise OutlineError('模块“%s”给不存在的额外岗位分配了 AI' % module['name'])


def canonical(outline):
    return json.dumps(outline, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def fingerprint(outline):
    return hashlib.sha256(canonical(outline).encode('utf-8')).hexdigest()


def vague_criteria(outline):
    """[(module name, criterion text)] whose wording cannot be checked as written (a hint for the page)."""
    return [(m['name'], c['text']) for m in outline['modules'] for c in m['criteria'] if any(word in c['text'] for word in VAGUE)]


def tidy(outline):
    """能收就收 (2026-12-23, the user): small slips in an AI's outline put right before validate(), so a good plan is not thrown away
    for a sentence too many. Too long is cut, an unknown field is left out, a badly written side entry is dropped by itself. What the
    plan stands on (names, folders, who does it, the number of modules, circles, a module without any criterion) is not guessed:
    validate() still refuses it. Never used on the person's own edits."""
    if type(outline) is not dict:
        return outline
    keep = lambda item, keys: {k: v for k, v in item.items() if k in keys}
    cut = lambda item, limits: {k: clip(v, limits[k]) if k in limits and isinstance(v, str) else v for k, v in item.items()}

    def usable(items, check, most, key=None):
        out, seen = [], set()
        for item in items if type(items) is list else []:
            try:
                item = check(item)
            except (OutlineError, AttributeError, KeyError, TypeError):
                continue
            if key and item[key] in seen:
                continue
            seen.add(item[key] if key else None)
            out.append(item)
        return out[:most]
    entry = lambda check, fields, limits: lambda item: check([cut(keep(item, fields), limits)])[0]
    named = {'name': LIMITS['name'], 'why': LIMITS['why']}

    def criterion(item):
        if isinstance(item, str):
            item = {'text': item}
        clean = {'text': clip(item['text'], LIMITS['criterion']), 'check': item['check'] if item.get('check') in CHECKS else 'auto'}
        if not clean['text']:
            raise OutlineError('验收标准不能是空的')
        if 'trial' in item:
            try:
                clean['trial'] = _browser_trial(item['trial'])
            except OutlineError:
                pass   # the trial only automates a check that is still made without it
        return clean

    def assigned(value):
        if type(value) is not dict:
            return value
        one = lambda j: {'provider': j.get('provider'), 'model': j.get('model')} if type(j) is dict else j
        extra = value.get('extra')
        return {**{k: one(value[k]) for k in ('write', 'review') if k in value},
                **({'extra': {k: one(j) for k, j in extra.items()} if type(extra) is dict else extra} if extra else {})}

    def question(item):
        options = [clip(o, LIMITS['option']) for o in item['options'] if isinstance(o, str) and o.strip()]
        answer = item.get('answer')
        if len(options) < 2 or not clip(item['text'], 1):
            raise OutlineError('每个问题要有 2 到 5 个选项')
        icons = item.get('icons') if len(options) == len(item['options']) else None
        return {'text': clip(item['text'], LIMITS['question']), 'options': options[:5],
                'answer': clip(answer, LIMITS['answer']) or None if isinstance(answer, str) else None,
                **({'icons': icons[:5]} if type(icons) is list else {})}

    def contract(item):
        item = keep(item, ('name', 'owner', 'users', 'text'))
        if len(item['text'].strip()) > CONTRACT_TEXT:   # half an interface misleads the modules that use it
            raise OutlineError('接口约定太长了')
        contracts([item], ())
        return {**item, 'name': clip(item['name'], CONTRACT_NAME)}
    out = cut(keep(outline, OUTLINE_KEYS), LIMITS)
    modules = out.get('modules')
    if type(modules) is list:
        folders = [m.get('folder') for m in modules if type(m) is dict]
        out['modules'] = []
        for module in modules:
            if type(module) is not dict:
                return outline
            m = cut(keep(module, MODULE_KEYS), {k: LIMITS[k] for k in ('name', 'what', 'tech')})
            if type(m.get('criteria')) is list:
                m['criteria'] = usable(m['criteria'], criterion, MAX_CRITERIA)
            if m.get('level', 'normal') not in LEVELS:
                m['level'] = 'normal'
            if 'tech' in m and not isinstance(m['tech'], str):
                m['tech'] = ''
            if 'reuse' in m:
                m['reuse'] = usable(m['reuse'], entry(_reuse, ('id', 'name', 'source', 'why'), named), MAX_REUSE, 'id')
            if 'lessons' in m:
                m['lessons'] = usable(m['lessons'], entry(_lessons, ('id', 'name', 'why'), named), MAX_LESSONS, 'id')
            if 'parts' in m:
                m['parts'] = usable(m['parts'], entry(_parts, ('name', 'what'), {'name': 80, 'what': PART_WHAT}), MAX_PARTS)
            if 'dispatch' in m:
                m['dispatch'] = assigned(m['dispatch'])
            if 'after' in m:
                waits = m['after'] if type(m['after']) is list else []
                m['after'] = [f for n, f in enumerate(waits) if type(f) is str and f in folders and f != m.get('folder') and f not in waits[:n]]
            out['modules'].append(m)
    if 'questions' in out:
        out['questions'] = usable(out['questions'], question, MAX_QUESTIONS)
    if 'suggested_roles' in out:
        out['suggested_roles'] = usable(out['suggested_roles'], entry(suggested_roles, ('id', 'name', 'for_step', 'why'), named), MAX_SUGGESTED_ROLES, 'id')
    if 'contracts' in out:
        out['contracts'] = usable(out['contracts'], contract, MAX_CONTRACTS, 'name')
    for key in ('technical', 'notes'):
        if key in out and not isinstance(out[key], str):
            out.pop(key)
    return out


def validate_suggestions(value):
    """A second opinion: {"suggestions": [{"about", "problem", "suggestion"}]}, 0 to MAX_SUGGESTIONS items."""
    if type(value) is not dict or set(value) != {'suggestions'} or type(value['suggestions']) is not list \
            or len(value['suggestions']) > MAX_SUGGESTIONS:
        raise OutlineError('挑毛病的结果格式不对')
    clean = []
    for item in value['suggestions']:
        if type(item) is not dict or set(item) != {'about', 'problem', 'suggestion'}:
            raise OutlineError('挑毛病的结果格式不对')
        clean.append({'about': _text(item['about'], 80, '涉及的部分'), 'problem': _text(item['problem'], LIMITS['what'], '问题'),
                      'suggestion': _text(item['suggestion'], LIMITS['what'], '建议')})
    return {'suggestions': clean}


def split_pending(item):
    return item['key'] and item['stance'] == 'disagree' and item['reply'] == 'reject' and not item['choice']


# Review text and deferred design edits cross the renderer/ledger boundary separately.
# Reject credential-bearing edits here too, even if a caller bypasses the desktop validator.
_PANEL_PRIVATE = (
    r"""(?:token|secret|password|passwd|pwd|api[_ -]?key|密码|密钥)["']?\s*[:=：]\s*\S|"""
    r'\bBearer\s+[a-z0-9._~+/=-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|'
    r'\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{25,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[abprs]-[\w-]{10,})|'
    r'https?://[^\s:/@]+:[^\s@/]+@|(?:[a-z]:[\\/]users[\\/]|/(?:Users|home)/[^/\s]+/|~[\\/])'
)


def panel_text(value):
    if not isinstance(value, str) or re.search(_PANEL_PRIVATE, value, re.IGNORECASE):
        raise OutlineError('会审内容含有私人凭证或本地路径')
    return value


def checked_amendment(outline, change):
    """Only design text can be amended. Revalidate the whole proposal, including all canonical bounds."""
    path = change.get('path') if isinstance(change, dict) else None
    if not isinstance(change, dict) or set(change) != {'path', 'value'} or not isinstance(path, list) or not re.fullmatch(
            r'goal|technical|notes|modules/\d+/(?:what|tech|criteria/\d+/text|parts/\d+/what)', '/'.join(map(str, path))) \
            or any(type(x) not in (int, str) or '/' in str(x) for x in path) or not isinstance(change.get('value'), str):
        raise OutlineError('点评的修改格式不对')
    next_outline = deepcopy(outline)
    node = next_outline
    try:
        for key in path[:-1]:
            node = node[key]
        node[path[-1]] = panel_text(change['value'])
    except (IndexError, KeyError, TypeError):
        raise OutlineError('点评指向的模块不存在') from None
    return validate(next_outline)


def checked_panel(panel, outline):
    review, changes = panel['review'], panel['changes']
    if review.get('planner') not in PROVIDERS or review.get('critic') not in PROVIDERS or (review['planner'] == review['critic']) != (review.get('selfReview') is True) \
            or type(review.get('standIn')) is not bool or not isinstance(review.get('items'), list) or len(review['items']) > 10:   # none: the critic had nothing to say
        raise OutlineError('会审记录格式不对')
    items, ids, pending = [], set(), set()
    for item in review['items']:
        rid = item.get('id')
        if not isinstance(rid, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,64}', rid) or rid in ids \
                or item.get('stance') not in ('agree', 'disagree') or item.get('reply') not in ('adopt', 'reject') \
                or type(item.get('key')) is not bool or item.get('choice') is not None:
            raise OutlineError('会审意见格式不对')
        ids.add(rid)
        row = {k: item[k] for k in ('id', 'stance', 'reply', 'key')}
        row.update({k: panel_text(_text(item.get(k), 600, '会审意见')) for k in ('point', 'reason', 'replyReason')})
        row['choice'] = None
        items.append(row)
        if split_pending(row):
            pending.add(rid)
    if not isinstance(changes, dict) or set(changes) != pending:
        raise OutlineError('会审缺少可执行的备选方案')
    clean_changes = {}
    touched = set()
    for rid, change in changes.items():
        checked_amendment(outline, change)
        path = tuple(change['path'])
        if path in touched:
            raise OutlineError('同一处设计有重复的修改，请合成一条意见')
        touched.add(path)
        clean_changes[rid] = {k: change[k] for k in ('path', 'value')}
    extra = {'selfReview': True} if review.get('selfReview') is True else {}
    sub = review.get('substitution')
    if isinstance(sub, dict) and sub.get('expected') in PROVIDERS and sub.get('actual') == review['planner']:
        extra['substitution'] = {'expected': sub['expected'], 'actual': sub['actual'],
                                 'reason': panel_text(_text(sub.get('reason'), 150, '替补原因'))}
    return {**{k: review[k] for k in ('planner', 'critic', 'standIn')}, 'items': items, **extra}, clean_changes


class OutlineLedger:
    def __init__(self, path):
        self.db = connect_database(str(Path(path)), timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
          CREATE TABLE IF NOT EXISTS outline_versions (
            request_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version >= 1),
            author TEXT NOT NULL CHECK(author IN ('ai', 'user')), provider TEXT,
            body TEXT NOT NULL, digest TEXT NOT NULL, created_at REAL NOT NULL,
            PRIMARY KEY (request_id, version));
          CREATE TABLE IF NOT EXISTS outline_approvals (
            request_id TEXT PRIMARY KEY, version INTEGER NOT NULL, digest TEXT NOT NULL, approved_at REAL NOT NULL);
          CREATE TABLE IF NOT EXISTS outline_panels (
            request_id TEXT NOT NULL, version INTEGER NOT NULL, review TEXT NOT NULL, changes TEXT NOT NULL,
            PRIMARY KEY (request_id, version));
          CREATE TABLE IF NOT EXISTS outline_critiques (
            request_id TEXT NOT NULL, version INTEGER NOT NULL, provider TEXT NOT NULL, body TEXT NOT NULL, created_at REAL NOT NULL);
        ''')
        self.db.commit()

    def close(self):
        self.db.close()

    def add_version(self, request_id, outline, *, author, provider=None, now=None, expected=None, panel=None):
        """Store a new version (validated). Refused once an outline is approved."""
        if author not in ('ai', 'user'):
            raise OutlineError('unknown author')
        clean = validate(outline)
        reviewed = checked_panel(panel, clean) if panel is not None else None
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone():
                raise OutlineError('这一版大纲已经确认，不能再改；需要改的话请重新发起')
            version = self.db.execute('SELECT coalesce(max(version), 0) + 1 FROM outline_versions WHERE request_id=?',
                                      (request_id,)).fetchone()[0]
            if expected is not None and version != expected + 1:
                raise OutlineError('大纲刚有变化，请先看最新一版')
            self.require_settled(request_id, version - 1)
            self._insert(request_id, version, clean, author, provider, now, reviewed)
            if reviewed and 'suggestions' in panel:
                suggestions = validate_suggestions({'suggestions': panel['suggestions']})
                self.db.execute('INSERT INTO outline_critiques (request_id,version,provider,body,created_at) VALUES (?,?,?,?,?)',
                                (request_id, version, reviewed[0]['critic'], canonical(suggestions), time.time()))
        stored = self.version(request_id, version)
        if reviewed:
            stored['outline']['review'] = reviewed[0]
        return stored

    def _insert(self, request_id, version, outline, author, provider, now, reviewed):
        self.db.execute('INSERT INTO outline_versions (request_id, version, author, provider, body, digest, created_at) '
                        'VALUES (?,?,?,?,?,?,?)',
                        (request_id, version, author, provider, canonical(outline), fingerprint(outline), time.time() if now is None else now))
        if reviewed:
            self.db.execute('INSERT INTO outline_panels VALUES (?,?,?,?)',
                            (request_id, version, canonical(reviewed[0]), canonical(reviewed[1])))

    def panel(self, request_id, version):
        return self.db.execute('SELECT review, changes FROM outline_panels WHERE request_id=? AND version=?',
                               (request_id, version)).fetchone()

    def require_settled(self, request_id, version):
        panel = self.panel(request_id, version)
        if panel and any(split_pending(item) for item in json.loads(panel['review'])['items']):
            raise OutlineError('这版大纲有关键分歧，请先选定方向')

    def review_choice(self, request_id, item_id, side):
        if not isinstance(item_id, str) or side not in ('planner', 'critic'):
            raise OutlineError('请求格式不对')
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            latest = self.version(request_id)
            panel = latest and self.panel(request_id, latest['version'])
            if not panel:
                raise OutlineError('已经选过了')
            review = json.loads(panel['review'])
            item = next((row for row in review['items'] if row['id'] == item_id), None)
            if not item or not split_pending(item) or self.approval(request_id):
                raise OutlineError('已经选过了')
            changes = json.loads(panel['changes'])
            change = changes.pop(item_id)
            outline = latest['outline']
            if side == 'critic':
                outline = checked_amendment(outline, change)
            item['choice'] = side
            self._insert(request_id, latest['version'] + 1, outline, 'user', None, None, (review, changes))
        return {'ok': True}

    def version(self, request_id, version=None):
        if version is None:
            row = self.db.execute('SELECT * FROM outline_versions WHERE request_id=? ORDER BY version DESC LIMIT 1',
                                  (request_id,)).fetchone()
        else:
            row = self.db.execute('SELECT * FROM outline_versions WHERE request_id=? AND version=?', (request_id, version)).fetchone()
        if row is None:
            return None
        outline = json.loads(row['body'])
        return {'version': row['version'], 'author': row['author'], 'provider': row['provider'], 'digest': row['digest'],
                'outline': outline, 'vague': [list(v) for v in vague_criteria(outline)]}

    def times(self, request_id):
        """过程回放: ([{ai, author, at}] every version and second opinion, oldest first, when it was approved or None)."""
        rows = self.db.execute('''
            SELECT provider, author, created_at FROM outline_versions WHERE request_id=?
            UNION ALL SELECT provider, 'critic', created_at FROM outline_critiques WHERE request_id=? ORDER BY 3''', (request_id, request_id))
        listed = [{'ai': r['provider'], 'author': r['author'], 'at': r['created_at']} for r in rows]
        approved = self.db.execute('SELECT approved_at FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone()
        return listed, approved['approved_at'] if approved else None

    def add_critique(self, request_id, version, suggestions, *, provider, now=None):
        clean = validate_suggestions(suggestions)
        if self.version(request_id, version) is None:
            raise OutlineError('没有这一版大纲')
        with self.db:
            self.db.execute('INSERT INTO outline_critiques (request_id, version, provider, body, created_at) VALUES (?,?,?,?,?)',
                            (request_id, version, provider, canonical(clean), time.time() if now is None else now))
        return clean

    def critique(self, request_id, version):
        row = self.db.execute('SELECT provider, body FROM outline_critiques WHERE request_id=? AND version=? ORDER BY rowid DESC LIMIT 1',
                              (request_id, version)).fetchone()
        return None if row is None else {'provider': row['provider'], **json.loads(row['body'])}

    def critiques(self, request_id, version):
        """Every AI's latest second opinion on this version, in the order they arrived (several AIs can be asked at once)."""
        rows = self.db.execute('SELECT provider, body, max(rowid) AS last FROM outline_critiques WHERE request_id=? AND version=? '
                               'GROUP BY provider ORDER BY last', (request_id, version)).fetchall()
        return [{'provider': row['provider'], **json.loads(row['body'])} for row in rows]

    def approve(self, request_id, version, digest, *, now=None):
        """Freeze exactly this version: it must be the latest, its fingerprint must match, and every question must be answered."""
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone():
                raise OutlineError('这条需求的大纲已经确认过了')
            latest = self.db.execute('SELECT version, digest, body FROM outline_versions WHERE request_id=? ORDER BY version DESC LIMIT 1',
                                     (request_id,)).fetchone()
            if latest is None or latest['version'] != version or latest['digest'] != digest:
                raise OutlineError('大纲刚刚有了新的一版，请看一下最新版再确认')
            self.require_settled(request_id, version)
            if any(q['answer'] is None for q in json.loads(latest['body'])['questions']):
                raise OutlineError('还有问题没有回答，请先回答')
            self.db.execute('INSERT INTO outline_approvals (request_id, version, digest, approved_at) VALUES (?,?,?,?)',
                            (request_id, version, digest, time.time() if now is None else now))
        return self.approval(request_id)

    def approval(self, request_id):
        row = self.db.execute('SELECT version, digest, approved_at FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone()
        return None if row is None else dict(row)

    def list_statuses(self, request_ids):
        """Only the version number, the approval flag and when the first outline came are needed on the conversation page."""
        rows = self.db.execute('''
            SELECT requested.value AS id,
                   (SELECT MAX(version) FROM outline_versions WHERE request_id = requested.value) AS version,
                   (SELECT MIN(created_at) FROM outline_versions WHERE request_id = requested.value) AS first_at,
                   (SELECT review FROM outline_panels WHERE request_id = requested.value AND version =
                    (SELECT MAX(version) FROM outline_versions WHERE request_id = requested.value)) AS review,
                   EXISTS(SELECT 1 FROM outline_approvals WHERE request_id = requested.value) AS approved
            FROM json_each(?) AS requested''', (json.dumps(request_ids),))
        return {r['id']: {'versions': r['version'] or 0, 'approved': bool(r['approved']),
                          **({'at': r['first_at']} if r['first_at'] else {}),   # 过程卡: when the outline was first there
                          **({'review': json.loads(r['review'])} if r['review'] else {})} for r in rows}

    def office_planners(self, request_ids):
        """The last AI to plan each request. A later edit made by the user keeps that planner."""
        rows = self.db.execute('''
            SELECT requested.value AS id, (
                SELECT provider FROM outline_versions
                WHERE request_id = requested.value AND author = 'ai' AND provider IS NOT NULL
                ORDER BY version DESC LIMIT 1
            ) AS provider FROM json_each(?) AS requested''', (json.dumps(request_ids),))
        return {row['id']: row['provider'] for row in rows if row['provider'] is not None}

    def recommended(self, request_id):
        """Who the app itself would have write and check each module: {folder: {'write': job, 'review': job}}. A rewrite by the AI keeps the
        assignments it finds, the person's own among them, so only what an AI version newly decided counts."""
        out, seen = {}, {}
        for row in self.db.execute('SELECT author, body FROM outline_versions WHERE request_id=? ORDER BY version', (request_id,)):
            for module in json.loads(row['body']).get('modules', []):
                folder = module.get('folder')
                for role, job in (module.get('dispatch') or {}).items():
                    if role not in ('write', 'review') or not isinstance(job, dict):
                        continue
                    now = {'provider': job.get('provider'), 'model': job.get('model')}
                    if row['author'] == 'ai' and seen.get((folder, role)) != now:
                        out.setdefault(folder, {})[role] = now
                    seen[(folder, role)] = now
        return out

    def added(self, request_id, latest):
        """The folders of the modules the outline did not begin with (none when it was written anew)."""
        first = self.version(request_id, 1) if latest and latest['version'] > 1 else None
        if first is None:
            return []
        old, now = {m.get('folder') for m in first['outline']['modules']}, [m.get('folder') for m in latest['outline']['modules']]
        new = [f for f in now if f not in old]
        return new if len(new) < len(now) else []

    def summary(self, request_id):
        """What the page shows: the latest version, how many there are, its second opinion, and the approval."""
        latest = self.version(request_id)
        panel = latest and self.panel(request_id, latest['version'])
        if panel:
            latest['outline']['review'] = json.loads(panel['review'])
        count = self.db.execute('SELECT count(*) FROM outline_versions WHERE request_id=?', (request_id,)).fetchone()[0]
        return {'latest': latest, 'versions': count, 'approval': self.approval(request_id), 'recommended': self.recommended(request_id), 'added': self.added(request_id, latest),
                'critique': self.critique(request_id, latest['version']) if latest else None,
                'critiques': self.critiques(request_id, latest['version']) if latest else []}
