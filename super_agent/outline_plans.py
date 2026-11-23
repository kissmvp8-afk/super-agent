"""Outlines for the desktop app's planning step (docs/desktop-planning-design.md): versions, user edits, second opinions, approval.

An outline is what the user and the AI agree on before any work: a one-line goal, ordered modules, and for each module the
acceptance criteria ("how do we know it is done"), each saying how it will be checked. Every version is kept with the sha256 of its
canonical JSON (its fingerprint). Approving freezes one exact version, named by number and fingerprint; after that no version can be
added (a change needs a new approval flow, not a silent edit). Nothing here runs an AI, writes a control document or starts work.
"""
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import time

from .confined_sqlite import connect as connect_database

CHECKS = ('auto', 'screenshot', 'person')   # 自动检查 / 截图给你看 / 需要你亲自试
CHECK_WORDS = {'auto': '自动检查', 'screenshot': '截图给你看', 'person': '需要你亲自试'}
LEVELS = ('normal', 'hard')   # an older field, kept so older outlines still read; the planning AI now picks each module's model directly
LEVEL_WORDS = {'normal': '普通', 'hard': '难'}
LIMITS = {'goal': 300, 'name': 60, 'what': 500, 'criterion': 300, 'question': 300, 'option': 80, 'answer': 300, 'notes': 1000,
          'tech': 2000, 'technical': 4000, 'why': 200}
# Who does a module (the dispatch, written into the outline by the planning AI and editable by the user): a provider and a model.
PROVIDERS = ('claude', 'codex', 'gemini', 'kimi', 'grok', 'deepseek', 'glm')
MODEL = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}\Z')   # a model name: no spaces or shell characters (Windows cmd.exe safe)
OPENCODE_PREFIX = {'deepseek': 'deepseek/', 'glm': 'zhipuai/'}  # an API-key provider's model must be that provider's
REUSE_ID = re.compile(r'm-[0-9a-f]{16}\Z')
FOLDER = re.compile(r'[a-z0-9][a-z0-9-]{0,39}\Z')   # a module's own folder in the project: modules/<folder>/                      # a module in the module library (desktop/src/library.js)
MAX_REUSE = 5
MAX_PARTS = 12   # planned parts of a module: what it will consist of (components, interfaces, functions), for the development details
MAX_MODULES, MAX_CRITERIA, MAX_QUESTIONS, MAX_SUGGESTIONS = 20, 10, 10, 10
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
    """A module's dispatch: {'write': job, 'review': job}, or None (not handed out yet)."""
    if value is None:
        return None
    if type(value) is not dict or set(value) != {'write', 'review'}:
        raise OutlineError('模块要写清由谁写、由谁检查')
    return {'write': job(value['write']), 'review': job(value['review'])}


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


MODULE_KEYS = {'name', 'what', 'criteria', 'level', 'reuse', 'dispatch', 'tech', 'parts', 'folder'}


def _parts(value):
    if type(value) is not list or len(value) > MAX_PARTS:
        raise OutlineError('每个模块最多写 %d 个组成部分' % MAX_PARTS)
    clean = []
    for item in value:
        if type(item) is not dict or set(item) != {'name', 'what'}:
            raise OutlineError('模块的组成部分写得不对')
        clean.append({'name': _text(item['name'], 80, '组成部分的名称'), 'what': _text(item['what'], 200, '组成部分的说明')})
    return clean


def validate(outline):
    """The outline in its one canonical shape, or OutlineError. Unknown keys are refused, nothing is guessed.

    Two layers: what the user reviews (goal, modules: what each does, how it counts as done, its difficulty, which existing modules
    it reuses, which AI and model do it; questions) and the technical details only the AIs need (`technical` for the whole outline,
    `tech` per module: interfaces, data formats, technology), which the app keeps folded away. Optional fields read as their defaults
    (level normal, no reuse, not handed out, no technical details), so the canonical shape always has every field."""
    if type(outline) is not dict or set(outline) - {'goal', 'modules', 'questions', 'notes', 'technical'} or not {'goal', 'modules'} <= set(outline):
        raise OutlineError('大纲必须有“目标”和“模块”，不能有别的内容')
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
            if type(criterion) is not dict or set(criterion) != {'text', 'check'} or criterion['check'] not in CHECKS:
                raise OutlineError('模块“%s”的验收标准要写明内容和检查方式' % name)
            clean_criteria.append({'text': _text(criterion['text'], LIMITS['criterion'], '验收标准'), 'check': criterion['check']})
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
    questions = outline.get('questions', [])
    if type(questions) is not list or len(questions) > MAX_QUESTIONS:
        raise OutlineError('问题最多 %d 个' % MAX_QUESTIONS)
    clean_questions = []
    for question in questions:
        if type(question) is not dict or set(question) != {'text', 'options', 'answer'}:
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
    result = {'goal': _text(outline['goal'], LIMITS['goal'], '目标'), 'modules': clean_modules, 'questions': clean_questions,
              'technical': _text(outline.get('technical', ''), LIMITS['technical'], '技术规则', allow_empty=True)}
    if 'notes' in outline:
        result['notes'] = _text(outline['notes'], LIMITS['notes'], '备注', allow_empty=True)
    return result


def canonical(outline):
    return json.dumps(outline, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def fingerprint(outline):
    return hashlib.sha256(canonical(outline).encode('utf-8')).hexdigest()


def vague_criteria(outline):
    """[(module name, criterion text)] whose wording cannot be checked as written (a hint for the page)."""
    return [(m['name'], c['text']) for m in outline['modules'] for c in m['criteria'] if any(word in c['text'] for word in VAGUE)]


def validate_suggestions(value):
    """A second opinion: {"suggestions": [{"about", "problem", "suggestion"}]}, 0 to MAX_SUGGESTIONS items."""
    if type(value) is not dict or set(value) != {'suggestions'} or type(value['suggestions']) is not list \
            or len(value['suggestions']) > MAX_SUGGESTIONS:
        raise OutlineError('挑毛病的结果格式不对')
    clean = []
    for item in value['suggestions']:
        if type(item) is not dict or set(item) != {'about', 'problem', 'suggestion'}:
            raise OutlineError('挑毛病的结果格式不对')
        clean.append({'about': _text(item['about'], 80, '涉及的部分'), 'problem': _text(item['problem'], 300, '问题'),
                      'suggestion': _text(item['suggestion'], 300, '建议')})
    return {'suggestions': clean}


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
          CREATE TABLE IF NOT EXISTS outline_critiques (
            request_id TEXT NOT NULL, version INTEGER NOT NULL, provider TEXT NOT NULL, body TEXT NOT NULL, created_at REAL NOT NULL);
        ''')
        self.db.commit()

    def close(self):
        self.db.close()

    def add_version(self, request_id, outline, *, author, provider=None, now=None):
        """Store a new version (validated). Refused once an outline is approved."""
        if author not in ('ai', 'user'):
            raise OutlineError('unknown author')
        clean = validate(outline)
        body = canonical(clean)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if self.db.execute('SELECT 1 FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone():
                raise OutlineError('这一版大纲已经确认，不能再改；需要改的话请重新发起')
            version = self.db.execute('SELECT coalesce(max(version), 0) + 1 FROM outline_versions WHERE request_id=?',
                                      (request_id,)).fetchone()[0]
            self.db.execute('INSERT INTO outline_versions (request_id, version, author, provider, body, digest, created_at) '
                            'VALUES (?,?,?,?,?,?,?)',
                            (request_id, version, author, provider, body, fingerprint(clean), time.time() if now is None else now))
        return self.version(request_id, version)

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
            if any(q['answer'] is None for q in json.loads(latest['body'])['questions']):
                raise OutlineError('还有问题没有回答，请先回答')
            self.db.execute('INSERT INTO outline_approvals (request_id, version, digest, approved_at) VALUES (?,?,?,?)',
                            (request_id, version, digest, time.time() if now is None else now))
        return self.approval(request_id)

    def approval(self, request_id):
        row = self.db.execute('SELECT version, digest, approved_at FROM outline_approvals WHERE request_id=?', (request_id,)).fetchone()
        return None if row is None else dict(row)

    def summary(self, request_id):
        """What the page shows: the latest version, how many there are, its second opinion, and the approval."""
        latest = self.version(request_id)
        count = self.db.execute('SELECT count(*) FROM outline_versions WHERE request_id=?', (request_id,)).fetchone()[0]
        return {'latest': latest, 'versions': count, 'approval': self.approval(request_id),
                'critique': self.critique(request_id, latest['version']) if latest else None}
