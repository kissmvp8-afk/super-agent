"""How hard each module is (难度打分公式), and what the work ledger says about how it went, before UI history is truncated."""
import re

from .outline_plans import OutlineError, contracts


# ---- 难度打分公式 (2026-12-22, the user: 「我们做一个打分公式吧，以后就拿这个为标准」) ---------------------------------------------------
# A module starts at 1 point; what is known before anyone is chosen adds or takes away points; the sum says light / normal / hard,
# and that decides both the model and how hard it thinks. The app counts; the planning AI only answers two yes/no questions with a
# reason (`judge`), and any score or difficulty it writes itself is thrown away. The person may set the level by hand (`set`).
# The two thresholds change only when the person agrees to a suggestion (desktop/src/difficulty.js).
BASE = 1
POINTS = {'reason': 3, 'risk': 3, 'shared': 2, 'after': 1, 'criteria': 1, 'parts': 1, 'reuse': -1, 'chore': -2}
LEVELS = ('light', 'normal', 'hard')
DEFAULT_LIMITS = {'light': 0, 'hard': 4}   # light: at most this many points; hard: at least this many
MANY = 4
WHY = 120

# Only for a module the planning AI gave no answer about (an old outline, a module the person added): the same questions by words.
REASON = (r'证明|推导|论证|收敛|归因|因果|根因|区分.{0,12}(?:偏差|原因|解释)|混杂|算法')
RISK = (r'一致性|并发|竞态|死锁|崩溃恢复|不会丢|数据丢失|丢失数据|支付|付款|登录|鉴权|密码|加密')
LIGHT_KIND = (r'文档|说明|教程|注释|手册|配置|格式|整理|脚本|打包|部署|安装|日志|重命名'
              r'|\b(?:readme|docs?|config|lint|format|script|build|deploy|ci)\b')
NON_LIGHT = (r'界面|页面|前端|样式|布局|按钮|弹窗|网页|组件|动画|图表|数据库|数据表|存储|迁移|接口|协议|算法|模型|安全|认证|鉴权|支付|加密'
             r'|\b(?:ui|css|html|react|vue|frontend|sql|database|schema|api|auth|oauth|algorithm)\b')


def limits(value):
    """The two thresholds the app passes, or the defaults when it passes nothing usable."""
    if type(value) is dict and type(value.get('light')) is int and type(value.get('hard')) is int \
            and -1 <= value['light'] <= 0 and 3 <= value['hard'] <= 6:
        return {'light': value['light'], 'hard': value['hard']}
    return dict(DEFAULT_LIMITS)


def level_of(points, cut):
    return 'light' if points <= cut['light'] else 'hard' if points >= cut['hard'] else 'normal'


def _answer(judge, key):
    """The planning AI's yes/no with its reason, or None when it gave no usable answer."""
    said = judge.get(key) if isinstance(judge, dict) else None
    if not isinstance(said, dict) or type(said.get('yes')) is not bool:
        return None
    why = re.sub(r'\s+', ' ', said['why']).strip()[:WHY] if isinstance(said.get('why'), str) else ''
    return {'yes': said['yes'], 'why': why}


def score(module, judge=None, *, shared=False):
    """{'points', 'items': [{'id', 'points', 'why'}]} from what the planner knew, or None when the module is not well formed."""
    after, criteria = module.get('after') or [], module.get('criteria')
    if type(after) is not list or type(criteria) is not list or not criteria \
            or any(not isinstance(c, dict) or not isinstance(c.get('text'), str) for c in criteria):
        return None
    title = ' '.join(str(module.get(k) or '') for k in ('name', 'what'))
    words = title + ' ' + ' '.join(c['text'] for c in criteria)
    technical = module.get('tech') if isinstance(module.get('tech'), str) else ''
    parts, reuse = module.get('parts'), module.get('reuse')
    items = []

    def add(key, times=1, why=''):
        items.append({'id': key, 'points': POINTS[key] * times, 'why': why})
    for key, pattern in (('reason', REASON), ('risk', RISK)):
        said = _answer(judge, key)
        found = re.search(pattern, words) if said is None else None
        if said and said['yes']:
            add(key, why=said['why'])
        elif found:
            add(key, why='提到了「%s」' % found[0])
    if shared:
        add('shared')
    if after:
        add('after', min(len(after), 2))
    if len(criteria) >= MANY:
        add('criteria')
    if type(parts) is list and len(parts) >= MANY:
        add('parts')
    if type(reuse) is list and reuse:
        add('reuse')
    if re.search(LIGHT_KIND, title, re.I | re.ASCII) and not re.search(NON_LIGHT, title + ' ' + technical, re.I | re.ASCII):
        add('chore')
    return {'points': BASE + sum(i['points'] for i in items), 'items': items}


def _shared(outline):
    """The folders that offer or use an interface agreement."""
    folders = {m['folder'] for m in outline.get('modules') or [] if isinstance(m, dict) and isinstance(m.get('folder'), str)}
    found = set()
    given = outline.get('contracts')
    for item in given if isinstance(given, list) else []:
        try:   # only a score depends on it here: tidy() and validate() judge the agreement itself
            for contract in contracts([item], folders):
                found.update([contract['owner']] if contract['users'] else [], contract['users'])
        except OutlineError:
            continue
    return found


def _apply(module, scored, cut, chosen=None):
    module.pop('score', None)
    if scored is None:
        module['difficulty'] = 'unknown'
        return
    module['score'] = {**scored, **({'set': chosen} if chosen in LEVELS else {})}
    module['difficulty'] = chosen if chosen in LEVELS else level_of(scored['points'], cut)


def _by_folder(outline):
    return {m.get('folder') or i: m for i, m in enumerate((outline or {}).get('modules', []))}


def prepare_labels(outline, *, prospective, cut=None):
    """An AI's outline: drop any label it wrote; score its modules when nobody has worked on them yet (prospective)."""
    modules = outline.get('modules') or []
    shared = _shared(outline) if prospective else set()
    for module in modules:
        if isinstance(module, dict):
            for key in ('score_kind', 'difficulty', 'score'):
                module.pop(key, None)
            judge = module.pop('judge', None)
            if prospective:
                _apply(module, score(module, judge, shared=module.get('folder') in shared if isinstance(module.get('folder'), str) else False),
                       limits(cut))


def preserve_labels(outline, previous):
    """A new version by an AI keeps each module's kind of work and the level the person set; the points follow the new content."""
    old = _by_folder(previous)
    for i, m in enumerate(outline.get('modules', [])):
        before = old.get(m.get('folder') or i)
        if before is None:
            continue
        if before.get('score_kind'):
            m['score_kind'] = before['score_kind']
        chosen = (before.get('score') or {}).get('set')
        if chosen and m.get('score'):
            m['score']['set'] = m['difficulty'] = chosen


def rescore(outline, previous, cut=None):
    """The person's own edit: the same count on the new content, the AI's two answers as they were, and the level the person set."""
    old, shared = _by_folder(previous), _shared(outline)
    for i, m in enumerate(outline.get('modules', [])):
        before, asked = old.get(m.get('folder') or i), m.get('score')
        chosen = asked.get('set') if isinstance(asked, dict) else None
        m.pop('score', None)
        if before is not None:
            m.pop('score_kind', None)
            if before.get('score_kind'):
                m['score_kind'] = before['score_kind']
            if not before.get('score'):   # planned before the formula: stays as it was
                m['difficulty'] = before.get('difficulty', 'unknown')
                continue
        kept = {item['id']: item['why'] for item in ((before or {}).get('score') or {}).get('items', [])}
        judge = {key: {'yes': key in kept, 'why': kept.get(key, '')} for key in ('reason', 'risk')} if before is not None else None
        _apply(m, score(m, judge, shared=m.get('folder') in shared), limits(cut), chosen)


def follow_models(outline, previous, tiers, fixed=lambda module: False):
    """The level decides the writer's model within the AI it was given to. tiers: {provider: {light, normal, hard: model}} from the app,
    empty when the person named who writes. In a version after the first, a model somebody chose by hand is left alone."""
    if not isinstance(tiers, dict):
        return
    old = _by_folder(previous)
    for i, m in enumerate(outline.get('modules', [])):
        write, level = (m.get('dispatch') or {}).get('write'), m.get('difficulty')
        models = tiers.get(write.get('provider')) if isinstance(write, dict) else None
        if not isinstance(models, dict) or level not in models or fixed(m):
            continue
        before = old.get(m.get('folder') or i)
        if before is not None and (before.get('difficulty') == level or models.get(before.get('difficulty')) != write.get('model')):
            continue
        write['model'] = models[level]


def performance(steps, checks, module):
    primary = [s for s in steps if not s['extra'] and s['finished_at'] is not None
               and (s.get('executed') or s['outcome'] in ('ok', 'changes', 'recheck'))]
    writes = [s for s in primary if s['kind'] == 'write']
    if not writes:
        return []
    author = writes[0]
    state = module['state']
    undecided = 'unknown' if state in ('failed', 'stopped', 'done') else 'pending'
    technical = undecided
    first_version = None
    for entry in primary:
        result = entry['outcome']
        if result not in ('ok', 'changes'):
            continue
        if entry['kind'] == 'write':
            if (entry['provider'], entry['model']) != (author['provider'], author['model']):
                technical = 'unknown'  # service failover before a judgeable submission
                break
            if result == 'changes' or first_version is not None:
                technical = 'failure'
                break
            first_version = entry['step_no']
        elif first_version is not None and entry['kind'] == 'review':
            technical = 'success' if result == 'ok' else 'failure'
            break
    # A main reviewer who correctly asks for changes has not failed a content test.
    reviewer = next((s for s in primary if s['kind'] == 'review'), None)
    human = [c for c in checks.values() if c['decided_by'] == 'user' and c['decided_at'] is not None
             and c['check_kind'] in ('person', 'screenshot')]
    accepted = ('failure' if any(c['result'] == 'fail' for c in human) else
                'success' if state == 'done' and human else 'unknown' if state == 'done' else 'pending')
    changed = max([module['updated_at']] + [s['finished_at'] for s in primary] + [c['decided_at'] for c in human])
    def row(s, role, result):
        return dict(provider=s['provider'], model=s['model'], role=role, first=result,
                    accepted=accepted if role == 'write' else 'unknown', version=changed)
    # its own tries until a check passed: a later change the user asked for is not the price of the first delivery
    passed = next((s['step_no'] for s in primary if s['kind'] == 'review' and s['outcome'] == 'ok'), None)
    tries = [s for s in writes if s['provider'] == author['provider'] and s['model'] == author['model']
             and (passed is None or s['step_no'] < passed)]
    spent = sum(max(0, s['finished_at'] - s['started_at']) for s in tries if s.get('started_at') is not None) / 60
    out = [{**row(author, 'write', technical), 'minutes': round(spent, 1), 'writes': len(tries)}]
    if reviewer:
        judged = 'unknown'
        main_reviews = [s for s in primary if s['kind'] == 'review' and s['outcome'] in ('ok', 'changes')]
        if main_reviews and main_reviews[-1]['outcome'] == 'ok' and main_reviews[-1]['provider'] == reviewer['provider'] and main_reviews[-1]['model'] == reviewer['model']:
            judged = accepted
        out.append(row(reviewer, 'review', judged))
    return out
