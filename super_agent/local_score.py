"""Derive outcomes from the complete work ledger, before UI history is truncated."""
import re

from .outline_plans import contracts


def difficulty(module, *, shared_interface=False):
    """Only information the planner had before it chose an employee."""
    after, criteria = module.get('after'), module.get('criteria')
    if (not isinstance(after, list) or not isinstance(criteria, list) or not criteria
            or any(not isinstance(c, dict) or not isinstance(c.get('check'), str) or not c['check']
                   or not isinstance(c.get('text'), str) or not c['text'] for c in criteria)):
        return 'unknown'
    technical = module.get('tech') or module.get('what') or ''
    cross = after and isinstance(technical, str) and re.search(r'接口|协议|\b(?:API|contract)\b', technical, re.I | re.ASCII)
    # What the module asks to be judged, not how many lines its checks take: the same word checked in four states stays ordinary;
    # telling two explanations apart, a proof, or a guarantee about data is hard even with one check (2026-11-30 review).
    words = ' '.join(str(module.get(k) or '') for k in ('name', 'what', 'tech')) + ' ' + ' '.join(c['text'] for c in criteria)
    judgment = re.search(JUDGMENT, words)
    if shared_interface or len(after) >= 2 or len({c['check'] for c in criteria}) >= 3 or cross or judgment:
        return 'hard'
    # Pure chore/docs modules with no prerequisites, no shared interface, and only automated checks can run on fast/light models.
    title_what = ' '.join(str(module.get(k) or '') for k in ('name', 'what'))
    tech_text = technical if isinstance(technical, str) else ''
    if (not after and {c['check'] for c in criteria} == {'auto'}
            and not re.search(NON_LIGHT, tech_text, re.I | re.ASCII)
            and (module.get('score_kind') in ('chore', 'docs')
                 or (re.search(LIGHT_KIND, title_what, re.I | re.ASCII)
                     and not re.search(NON_LIGHT, title_what, re.I | re.ASCII)))):
        return 'light'
    return 'normal'


JUDGMENT = (r'证明|推导|论证|收敛|归因|因果|根因|区分.{0,12}(?:偏差|原因|解释)|混杂|一致性|并发|竞态|死锁|崩溃恢复|不会丢|数据丢失|丢失数据')
LIGHT_KIND = (r'文档|说明|教程|注释|手册|配置|格式|整理|脚本|打包|部署|安装|日志|重命名'
              r'|\b(?:readme|docs?|config|lint|format|script|build|deploy|ci)\b')
NON_LIGHT = (r'界面|页面|前端|样式|布局|按钮|弹窗|网页|组件|动画|图表|数据库|数据表|存储|迁移|接口|协议|算法|模型|安全|认证|鉴权|支付|加密'
             r'|\b(?:ui|css|html|react|vue|frontend|sql|database|schema|api|auth|oauth|algorithm)\b')


def prepare_labels(outline, *, prospective):
    """Ignore labels authored by an AI. A new dispatch can use only the input available before it ran."""
    modules = outline.get('modules') or []
    interfaces = set()
    if prospective and outline.get('contracts'):
        folders = {m['folder'] for m in modules if isinstance(m, dict) and isinstance(m.get('folder'), str)}
        for contract in contracts(outline['contracts'], folders):
            interfaces.add(contract['owner'])
            interfaces.update(contract['users'])
    for module in modules:
        if isinstance(module, dict):
            module.pop('score_kind', None)
            module.pop('difficulty', None)
            if prospective:
                folder = module.get('folder')
                module['difficulty'] = difficulty(module, shared_interface=isinstance(folder, str) and folder in interfaces)


def preserve_labels(outline, previous):
    old = {m.get('folder') or i: m for i, m in enumerate((previous or {}).get('modules', []))}
    for i, m in enumerate(outline.get('modules', [])):
        before = old.get(m.get('folder') or i)
        if before is not None:
            m['difficulty'] = before.get('difficulty', 'unknown')
            if before.get('score_kind'):
                m['score_kind'] = before['score_kind']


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
    out = [row(author, 'write', technical)]
    if reviewer:
        judged = 'unknown'
        main_reviews = [s for s in primary if s['kind'] == 'review' and s['outcome'] in ('ok', 'changes')]
        if main_reviews and main_reviews[-1]['outcome'] == 'ok' and main_reviews[-1]['provider'] == reviewer['provider'] and main_reviews[-1]['model'] == reviewer['model']:
            judged = accepted
        out.append(row(reviewer, 'review', judged))
    return out
