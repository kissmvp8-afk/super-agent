"""Outlines for the desktop app's planning step (docs/desktop-planning-design.md): versions, user edits, second opinions, approval.

An outline is what the user and the AI agree on before any work: a one-line goal, ordered modules, and for each module the
acceptance criteria ("how do we know it is done"), each saying how it will be checked. Every version is kept with the sha256 of its
canonical JSON (its fingerprint). Approving freezes one exact version, named by number and fingerprint; after that no version can be
added (a change needs a new approval flow, not a silent edit). Nothing here runs an AI, writes a control document or starts work.
"""
import hashlib
import json
from pathlib import Path
import sqlite3
import time

from .confined_sqlite import connect as connect_database

CHECKS = ('auto', 'screenshot', 'person')   # 自动检查 / 截图给你看 / 需要你亲自试
CHECK_WORDS = {'auto': '自动检查', 'screenshot': '截图给你看', 'person': '需要你亲自试'}
LEVELS = ('normal', 'hard')   # 普通 / 难: which of the provider's two models does the module's work (docs/desktop-model-recommendations.md)
LEVEL_WORDS = {'normal': '普通', 'hard': '难'}
LIMITS = {'goal': 300, 'name': 60, 'what': 500, 'criterion': 300, 'question': 300, 'option': 80, 'answer': 300, 'notes': 1000}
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


def validate(outline):
    """The outline in its one canonical shape, or OutlineError. Unknown keys are refused, nothing is guessed or filled in."""
    if type(outline) is not dict or set(outline) - {'goal', 'modules', 'questions', 'notes'} or not {'goal', 'modules'} <= set(outline):
        raise OutlineError('大纲必须有“目标”和“模块”，不能有别的内容')
    modules = outline['modules']
    if type(modules) is not list or not 1 <= len(modules) <= MAX_MODULES:
        raise OutlineError('大纲要有 1 到 %d 个模块' % MAX_MODULES)
    clean_modules, names = [], set()
    for number, module in enumerate(modules, 1):
        if type(module) is not dict or not {'name', 'what', 'criteria'} <= set(module) <= {'name', 'what', 'criteria', 'level'}:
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
        clean_modules.append({'name': name, 'what': _text(module['what'], LIMITS['what'], '模块说明'), 'criteria': clean_criteria,
                              'level': level})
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
    result = {'goal': _text(outline['goal'], LIMITS['goal'], '目标'), 'modules': clean_modules, 'questions': clean_questions}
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
