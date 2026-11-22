"""Prompts for the planning AI and parsing of its answers (docs/desktop-planning-design.md).

The desktop app runs the chosen AI's own program non-interactively in an empty temporary folder (never the project folder) and hands
it the prompt built here; this module never runs anything. The AI must put exactly one JSON object between fixed markers; anything
else (no markers, broken JSON, duplicate keys, a shape the outline ledger refuses) is an error and nothing is guessed or repaired.
The project folder is described to the AI by file names only (bounded, no hidden folders, symlinks never followed); no file content.
"""
import json
import os
from pathlib import Path

from .outline_plans import CHECK_WORDS, OutlineError, canonical, validate, validate_suggestions

OUTLINE_START, OUTLINE_END = '<<<OUTLINE_JSON', 'OUTLINE_JSON>>>'
SUGGESTIONS_START, SUGGESTIONS_END = '<<<SUGGESTIONS_JSON', 'SUGGESTIONS_JSON>>>'
MAX_FILES, MAX_DEPTH = 300, 4
SKIP = {'node_modules', '__pycache__', 'venv', '.venv', 'dist', 'build', 'target'}
MAX_OUTPUT = 2 * 1024 * 1024

SHAPE = ('{"goal": "一句话目标", "modules": [{"name": "模块名称", "what": "做什么", '
         '"criteria": [{"text": "怎么算做好了（具体、能检查）", "check": "auto"}], "level": "normal"}], '
         '"questions": [{"text": "需要用户拿主意的问题", "options": ["选项一", "选项二"], "answer": null}]}')

RULES = '''规则：
1. goal：用一句话说明要做的东西。
2. modules：按先后顺序拆成 1 到 20 个模块；每个写 name（不超过 60 字）、what（做什么，不超过 500 字）、criteria（1 到 10 条“怎么算做好了”）。
3. 每条验收标准必须具体、能检查，例如“打开页面能看到本月总支出”；不要写“好用”“美观”“流畅”这类无法判断的话。check 只能是：
   auto（能用自动测试检查）、screenshot（截图给用户看）、person（需要用户亲自试）。
4. level：这个模块难不难。normal（普通：照着常见做法就能做好）或 hard（难：需要仔细设计，或容易出错）。难的模块会用更强也更费额度
   的模型，所以只有真的难才写 hard。
5. questions：你不确定、需要用户拿主意的问题，0 到 10 个；每个 2 到 5 个选项；answer 一律写 null。
6. 用大白话，用户不是程序员。不要写代码，不要修改、创建或删除任何文件。'''


def project_files(folder):
    """Up to MAX_FILES relative file names of the project (depth <= MAX_DEPTH), hidden and build folders skipped, no symlinks followed."""
    root = Path(folder)
    names = []
    for current, dirs, files in os.walk(root, followlinks=False):
        depth = len(Path(current).relative_to(root).parts)
        dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in SKIP and depth < MAX_DEPTH)
        for name in sorted(files):
            if name.startswith('.'):
                continue
            names.append(str((Path(current) / name).relative_to(root)))
            if len(names) >= MAX_FILES:
                return names, True
    return names, False


def _files_section(folder):
    names, truncated = project_files(folder)
    if not names:
        return '项目文件夹是空的：这是一个新项目。'
    return '项目文件夹里已有的文件（只有名字，共 %d 个%s）：\n%s' % (
        len(names), '，只列出前 %d 个' % MAX_FILES if truncated else '', '\n'.join('- ' + n for n in names))


def _ending(start, end):
    return '只输出一个 JSON 对象，放在下面两行标记之间，标记外面不要写任何别的内容：\n%s\n%s\n%s' % (start, SHAPE if start == OUTLINE_START else
        '{"suggestions": [{"about": "涉及哪个模块或哪一部分", "problem": "问题是什么", "suggestion": "建议怎么改"}]}', end)


def draft_prompt(request_text, folder):
    return '\n\n'.join([
        '你是一个软件项目的规划助手。请把用户的需求拆成模块，写出一份大纲，让用户确认后再开工。',
        '用户的需求：\n<<<需求\n%s\n需求>>>' % request_text.strip(),
        _files_section(folder),
        RULES,
        _ending(OUTLINE_START, OUTLINE_END)])


def revise_prompt(request_text, folder, outline, note=''):
    current = validate(outline)
    return '\n\n'.join([
        '你是一个软件项目的规划助手。用户看过你写的大纲，做了修改，也回答了一些问题。请在完全保留用户的修改和回答的前提下，把大纲整理'
        '一遍：补上遗漏、理顺顺序、把模糊的验收标准改得能检查。已经有回答的问题保留原样；如果有新的不确定，可以新增问题（answer 写 null）。',
        '用户最初的需求：\n<<<需求\n%s\n需求>>>' % request_text.strip(),
        '用户现在的大纲（JSON）：\n%s' % canonical(current),
        ('用户补充的话：\n%s' % note.strip()) if note and note.strip() else '用户没有补充别的话。',
        _files_section(folder),
        RULES,
        _ending(OUTLINE_START, OUTLINE_END)])


def critique_prompt(request_text, outline):
    current = validate(outline)
    return '\n\n'.join([
        '你是一个认真的审查员。请给下面这份软件项目大纲挑毛病：有没有遗漏的模块，顺序是否合理，验收标准是否具体、能检查，是否和用户的'
        '需求一致。最多 10 条，没有问题就给空列表。用大白话，不要写代码，不要修改任何文件。检查方式的含义：%s。' %
        '，'.join('%s=%s' % item for item in CHECK_WORDS.items()),
        '用户的需求：\n<<<需求\n%s\n需求>>>' % request_text.strip(),
        '大纲（JSON）：\n%s' % canonical(current),
        _ending(SUGGESTIONS_START, SUGGESTIONS_END)])


def _no_duplicates(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        raise OutlineError('AI 返回的内容里有重复的项')
    return dict(pairs)


def _between(output, start, end):
    if not isinstance(output, str) or len(output) > MAX_OUTPUT:
        raise OutlineError('AI 没有返回可用的内容')
    at = output.rfind(start)
    stop = output.find(end, at + len(start)) if at >= 0 else -1
    if at < 0 or stop < 0:
        raise OutlineError('AI 没有按要求的格式回答，请再试一次')
    try:
        return json.loads(output[at + len(start):stop].strip(), object_pairs_hook=_no_duplicates,
                          parse_constant=lambda name: (_ for _ in ()).throw(OutlineError('AI 返回的内容格式不对')))
    except ValueError as error:
        if isinstance(error, OutlineError):
            raise
        raise OutlineError('AI 返回的内容格式不对，请再试一次') from None


def parse_outline(output):
    return validate(_between(output, OUTLINE_START, OUTLINE_END))


def parse_suggestions(output):
    return validate_suggestions(_between(output, SUGGESTIONS_START, SUGGESTIONS_END))
