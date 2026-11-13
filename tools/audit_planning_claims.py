#!/usr/bin/env python3
"""Read-only static inventory of every way code can claim a planning task (docs/hold-proof.md).

Walks a source tree, parses every Python file with `ast` (nothing is imported or executed) and lists:

  sql_writes      SQL text that writes the planning_intake table (INSERT/UPDATE/DELETE/REPLACE/DROP/ALTER)
  claim_refs      every use of the name claim_for_planning: definition, call, bare attribute, import, string
  state_literals  every use of the 'planning_claimed' state literal
  dynamic         getattr/setattr/eval/exec/compile/__import__/importlib/globals/vars/attrgetter/methodcaller
  dynamic_sql     execute() calls whose SQL is not a plain string constant, and executescript() calls
  raw_connections direct sqlite3.connect / connect_database calls
  name_refs       uses of the later-stage planning entry points (workbench, question/resume claims, hub lease)
  entry_points    files with an `if __name__ == '__main__'` guard
  other_files     non-Python files that mention the claim names (these need a human reading)

It writes nothing and needs no database. Usage: python tools/audit_planning_claims.py --root DIR [--json]
Findings are evidence for a reviewer and for tests/test_hold_proof.py; the scanner cannot see code that builds
names or SQL at run time from data (`dynamic` lists the places where that is possible).
"""
import argparse
import ast
from collections import Counter
import json
from pathlib import Path
import re

SKIP_DIRECTORIES = {'.git', '__pycache__', 'node_modules', '.venv', 'venv'}
SQL_WRITE = re.compile(r'\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER)\b', re.IGNORECASE)
INTAKE_TABLE = re.compile(r'\bplanning_intake\b(?!_)', re.IGNORECASE)
CLAIM_NAMES = ('claim_for_planning', 'planning_claimed')
WATCH_NAMES = {'receive_and_start', 'resume_from_hub', 'resume_batch_from_hub', 'prepare_question', 'claim_hub_ask',
               'claim_resume', '_claim_resume_locked', 'LocalPlanningWorkbench', 'PlanningHubWorker', 'PlanningIntake',
               'PlanningDecisionGate', 'PlanningAnswers', 'PlanningIdentityBridge', 'step'}
DYNAMIC_CALLS = {'getattr', 'setattr', 'delattr', 'eval', 'exec', 'compile', '__import__', 'globals', 'vars',
                 'locals', 'attrgetter', 'methodcaller', 'import_module', 'run_path', 'run_module'}
TEXT_SUFFIXES = {'.py', '.mjs', '.js', '.ts', '.sh', '.service', '.json', '.md', '.txt', '.yml', '.yaml', '.toml', '.cfg'}


def _string_parts(node):
    """The constant text of a string expression (all constant pieces of a literal, f-string or concatenation)."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, ast.JoinedStr):
        return [part.value for part in node.values if isinstance(part, ast.Constant) and isinstance(part.value, str)]
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Mod)):
        return _string_parts(node.left) + _string_parts(node.right)
    return []


class _Visitor(ast.NodeVisitor):
    def __init__(self, relative):
        self.file = relative
        self.stack = []
        self.found = {key: [] for key in ('sql_writes', 'claim_refs', 'state_literals', 'dynamic', 'dynamic_sql',
                                          'raw_connections', 'name_refs')}
        self.entry = False

    def where(self, node):
        return {'file': self.file, 'line': node.lineno, 'function': '.'.join(self.stack) or '<module>'}

    def _scope(self, node):
        self.stack.append(node.name)
        self.generic_visit(node)
        self.stack.pop()

    visit_FunctionDef = visit_AsyncFunctionDef = visit_ClassDef = _scope

    def visit_If(self, node):
        test = node.test
        if (isinstance(test, ast.Compare) and isinstance(test.left, ast.Name) and test.left.id == '__name__'
                and any(isinstance(c, ast.Constant) and c.value == '__main__' for c in test.comparators)):
            self.entry = True
        self.generic_visit(node)

    def visit_Constant(self, node):
        if isinstance(node.value, str):
            text = node.value
            if 'planning_claimed' in text:
                self.found['state_literals'].append(dict(self.where(node), text=text[:80]))
            if 'claim_for_planning' in text:
                self.found['claim_refs'].append(dict(self.where(node), kind='string'))
            if INTAKE_TABLE.search(text) and SQL_WRITE.search(text):
                self.found['sql_writes'].append(dict(self.where(node), verb=SQL_WRITE.search(text).group(1).upper()))

    def visit_JoinedStr(self, node):   # f-strings: look at their constant pieces, then the expressions inside
        text = ''.join(_string_parts(node))
        if INTAKE_TABLE.search(text) and SQL_WRITE.search(text):
            self.found['sql_writes'].append(dict(self.where(node), verb=SQL_WRITE.search(text).group(1).upper(), form='f-string'))
        for part in node.values:   # the constant pieces were read above; only the embedded expressions are left
            if isinstance(part, ast.FormattedValue):
                self.visit(part)

    def visit_Attribute(self, node):
        if node.attr == 'claim_for_planning':
            self.found['claim_refs'].append(dict(self.where(node), kind='attribute'))
        if node.attr in WATCH_NAMES:
            self.found['name_refs'].append(dict(self.where(node), name=node.attr, kind='attribute'))
        self.generic_visit(node)

    def visit_Name(self, node):
        if node.id == 'claim_for_planning':
            self.found['claim_refs'].append(dict(self.where(node), kind='name'))
        if node.id in WATCH_NAMES:
            self.found['name_refs'].append(dict(self.where(node), name=node.id, kind='name'))

    def visit_alias(self, node):
        if node.name == 'claim_for_planning' or node.asname == 'claim_for_planning':
            self.found['claim_refs'].append({'file': self.file, 'line': 0, 'function': '<import>', 'kind': 'import'})
        if node.name in WATCH_NAMES:
            self.found['name_refs'].append({'file': self.file, 'line': 0, 'function': '<import>', 'name': node.name, 'kind': 'import'})

    def visit_Call(self, node):
        function = node.func
        name = function.id if isinstance(function, ast.Name) else function.attr if isinstance(function, ast.Attribute) else None
        if name in DYNAMIC_CALLS:
            self.found['dynamic'].append(dict(self.where(node), call=name))
        if name == 'executescript':
            self.found['dynamic_sql'].append(dict(self.where(node), call='executescript'))
        elif name in ('execute', 'executemany') and node.args:
            sql = node.args[0]
            if not (isinstance(sql, ast.Constant) and isinstance(sql.value, str)):
                self.found['dynamic_sql'].append(dict(self.where(node), call=name))
        if name in ('connect', 'connect_database'):
            owner = function.value.id if isinstance(function, ast.Attribute) and isinstance(function.value, ast.Name) else ''
            if name == 'connect_database' or owner == 'sqlite3':
                self.found['raw_connections'].append(dict(self.where(node), call=name))
        self.generic_visit(node)


def scan(root):
    root = Path(root)
    report = {'root': str(root), 'python_files': 0, 'other_text_files': 0, 'files_total': 0, 'parse_errors': [],
              'sql_writes': [], 'claim_refs': [], 'state_literals': [], 'dynamic': [], 'dynamic_sql': [],
              'raw_connections': [], 'name_refs': [], 'entry_points': [], 'other_files': []}
    for path in sorted(root.rglob('*')):
        if not path.is_file() or any(part in SKIP_DIRECTORIES for part in path.relative_to(root).parts):
            continue
        relative = str(path.relative_to(root))
        report['files_total'] += 1
        if path.suffix == '.py':
            report['python_files'] += 1
            try:
                tree = ast.parse(path.read_text(encoding='utf-8'), filename=relative)
            except (SyntaxError, UnicodeDecodeError, ValueError) as error:
                report['parse_errors'].append({'file': relative, 'error': type(error).__name__})
                continue
            visitor = _Visitor(relative)
            visitor.visit(tree)
            for key, items in visitor.found.items():
                report[key].extend(items)
            if visitor.entry:
                report['entry_points'].append(relative)
        elif path.suffix in TEXT_SUFFIXES or path.suffix == '':
            report['other_text_files'] += 1
            try:
                text = path.read_text(encoding='utf-8')
            except (UnicodeDecodeError, OSError):
                continue
            hits = [name for name in CLAIM_NAMES if name in text] + (['planning_intake'] if INTAKE_TABLE.search(text) else [])
            if hits:
                report['other_files'].append({'file': relative, 'mentions': hits})
    return report


def summarize(report):
    """Counts per file and kind, stable and small enough to read."""
    summary = {}
    for key in ('sql_writes', 'claim_refs', 'state_literals', 'dynamic', 'dynamic_sql', 'raw_connections', 'name_refs'):
        summary[key] = dict(sorted(Counter('%s::%s' % (item['file'], item['function']) for item in report[key]).items()))
    return summary


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--root', required=True)
    parser.add_argument('--json', action='store_true', help='print the full report as JSON')
    options = parser.parse_args(arguments)
    report = scan(options.root)
    if options.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        print('files_total=%d python_files=%d other_text_files=%d parse_errors=%d' % (
            report['files_total'], report['python_files'], report['other_text_files'], len(report['parse_errors'])))
        for key, value in summarize(report).items():
            print(key + ':')
            for where, count in value.items():
                print('  %s x%d' % (where, count))
        print('entry_points: ' + ', '.join(report['entry_points']))
        print('other_files: ' + ', '.join('%s(%s)' % (item['file'], '/'.join(item['mentions'])) for item in report['other_files']))
    return 1 if report['parse_errors'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
