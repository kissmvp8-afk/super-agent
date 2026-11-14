"""Static import graph of the shipped Python code, and which entry points can reach test-only modules.

    python tools/import_graph.py            # report
    python tools/import_graph.py --check    # exit 1 if an entry point reaches a test-only module outside the reviewed list

Shipped code: super_agent/, runtimes/*/ and tools/, without test files (test_*.py) and without tests/. Every shipped file is treated as
a possible starting point (a script without a `__main__` guard is still a program, and any module can be imported by one); the report
also marks which files are programs. Test-only modules: anything under tests/, any test_*.py, and
runtimes/resource_review/rehearsal_support.py (the isolated rehearsal harness).

Resolution follows how each program really runs: a script's own directory comes first on sys.path (runtimes/<name>/ and tools/ import
their siblings by bare name), then the repository root (super_agent, tests); relative imports resolve inside the super_agent package.
Every import statement counts, including ones inside functions (a lazy import is still a path). Anything not in the repository
(standard library, installed packages) is outside the graph. Imports built at run time (importlib.import_module, __import__) cannot be
resolved statically; they are listed so a person can review them. A program can also start another program by file path (the
supervisor runs the driver script), so every string literal that names an existing .py file of the repository is an edge too.
"""
import argparse
import ast
from collections import deque
import json
from pathlib import Path
import sys

REPOSITORY = Path(__file__).resolve().parents[1]
REHEARSAL = 'runtimes/resource_review/rehearsal_support.py'
# Reviewed: a verification tool that runs the protected runtime in its own temporary directory and writes a synthetic RUN document
# there with tests/run_control.py. It is not deployed and is not a service.
# It also borrows FixtureGitHub from tests/test_action_preflight.py for an offline search fixture.
REVIEWED = {('tools/verify_protected_runtime.py', 'tests/run_control.py'),
            ('tools/verify_protected_runtime.py', 'tests/test_action_preflight.py')}


def shipped_files(root=REPOSITORY):
    files = []
    for top in ('super_agent', 'runtimes', 'tools'):
        for path in sorted((root / top).rglob('*.py')):
            if path.name.startswith('test_') or '__pycache__' in path.parts:
                continue
            files.append(path)
    return files


def test_only(relative):
    return relative.startswith('tests/') or Path(relative).name.startswith('test_') or relative == REHEARSAL


def is_program(path):
    """Runs as a program: super_agent/__main__.py, a `__main__` guard, or a script under tools/ or runtimes/ with top-level statements
    other than imports, definitions, assignments and its docstring."""
    if path.name == '__main__.py':
        return True
    tree = ast.parse(path.read_text(encoding='utf-8'))
    quiet = (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Assign, ast.AnnAssign)
    for index, node in enumerate(tree.body):
        if (isinstance(node, ast.If) and isinstance(node.test, ast.Compare) and isinstance(node.test.left, ast.Name)
                and node.test.left.id == '__name__'):
            return True
        if index == 0 and isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            continue
        if not isinstance(node, quiet) and path.parts[-2] != 'super_agent':
            return True
    return False


class Resolver:
    def __init__(self, root=REPOSITORY):
        self.root = root

    def _module_file(self, base, dotted):
        """base/dotted as a module file or package __init__, or None."""
        parts = dotted.split('.')
        candidate = base.joinpath(*parts)
        for option in (candidate.with_suffix('.py'), candidate / '__init__.py'):
            if option.is_file():
                return option
        return None

    def resolve(self, importer, dotted, level=0):
        """The repository file for `dotted` as imported from `importer`, or None (outside the repository)."""
        if level:
            package = importer.parent
            for _ in range(level - 1):
                package = package.parent
            return self._module_file(package, dotted) if dotted else package / '__init__.py'
        for base in (importer.parent, self.root):   # the script's own directory first, then the repository root
            found = self._module_file(base, dotted)
            if found is not None:
                return found
        return None


def edges_of(path, resolver):
    """(imported repository files, dynamic import sites) of one file."""
    tree = ast.parse(path.read_text(encoding='utf-8'))
    found, dynamic = set(), []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                target = resolver.resolve(path, alias.name)
                if target is not None:
                    found.add(target)
        elif isinstance(node, ast.ImportFrom):
            base = resolver.resolve(path, node.module or '', node.level)
            if base is not None and base.is_file():
                found.add(base)
            for alias in node.names:   # `from package import module`
                dotted = ((node.module + '.') if node.module else '') + alias.name
                target = resolver.resolve(path, dotted, node.level)
                if target is not None and target.is_file():
                    found.add(target)
        elif (isinstance(node, ast.Constant) and type(node.value) is str and node.value.endswith('.py') and ' ' not in node.value
              and path.resolve() != Path(__file__).resolve()):   # this analyzer names those files as data, it does not run them
            for base in (path.parent, resolver.root):   # a program started by path, e.g. Path(__file__).with_name('x.py')
                candidate = base / node.value
                if candidate.is_file():
                    found.add(candidate)
                    break
        elif isinstance(node, ast.Call):
            name = (node.func.attr if isinstance(node.func, ast.Attribute)
                    else node.func.id if isinstance(node.func, ast.Name) else None)
            if name in ('import_module', '__import__'):
                dynamic.append(node.lineno)
    return found, dynamic


def build(root=REPOSITORY):
    resolver = Resolver(root)
    relative = lambda p: str(p.resolve().relative_to(root))
    graph, dynamic, pending, seen = {}, {}, deque(shipped_files(root)), set()
    while pending:
        path = pending.popleft()
        key = relative(path)
        if key in seen:
            continue
        seen.add(key)
        targets, sites = edges_of(path, resolver)
        graph[key] = sorted({relative(t) for t in targets} - {key})
        if sites:
            dynamic[key] = sites
        pending.extend(t for t in targets if relative(t) not in seen)   # test-only modules are followed too, to show full chains
    starts = sorted(relative(p) for p in shipped_files(root))
    programs = sorted(relative(p) for p in shipped_files(root) if is_program(p))
    return graph, dynamic, starts, programs


def reachable(graph, start):
    """{file: parent} of every file reachable from start (breadth first, so each chain is a shortest one)."""
    parents, queue = {start: None}, deque([start])
    while queue:
        node = queue.popleft()
        for target in graph.get(node, ()):
            if target not in parents:
                parents[target] = node
                queue.append(target)
    return parents


def chain(parents, end):
    path = []
    while end is not None:
        path.append(end)
        end = parents[end]
    return list(reversed(path))


def report(root=REPOSITORY):
    graph, dynamic, entries, programs = build(root)
    findings = []
    entries = [entry for entry in entries if not test_only(entry)]   # the harness lives under runtimes/ but is test code itself
    for entry in entries:
        parents = reachable(graph, entry)
        for target in sorted(parents):
            if target != entry and test_only(target):
                # Reviewed only if the chain is the reviewed program importing that module directly.
                path = chain(parents, target)
                findings.append({'entry': entry, 'program': entry in programs, 'reaches': target, 'chain': path,
                                 'reviewed': (path[0], path[1]) in REVIEWED and len(path) == 2})
    rehearsal_from = sorted({f['entry'] for f in findings if f['reaches'] == REHEARSAL})
    return {'programs': [p for p in programs if not test_only(p)], 'shipped_files': len(entries), 'test_only_reached': findings, 'rehearsal_support_reachable_from': rehearsal_from,
            'dynamic_imports': dynamic, 'files': len(graph)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--check', action='store_true')
    arguments = parser.parse_args(argv)
    result = report()
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if arguments.check:
        unreviewed = [f for f in result['test_only_reached'] if not f['reviewed']]
        return 1 if unreviewed or result['rehearsal_support_reachable_from'] else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
