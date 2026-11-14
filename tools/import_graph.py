"""Static import graph of the shipped Python code, and which entry points can reach test-only modules.

    python tools/import_graph.py            # report
    python tools/import_graph.py --check    # exit 1 if an entry point reaches a test-only module outside the reviewed list,
                                            # or if any dynamic import site is not on the reviewed list exactly

Shipped code: super_agent/, runtimes/*/ and tools/, without test files (test_*.py) and without tests/. Every shipped file is treated as
a possible starting point (a script without a `__main__` guard is still a program, and any module can be imported by one); the report
also marks which files are programs. Test-only modules: anything under tests/, any test_*.py, and
runtimes/resource_review/rehearsal_support.py (the isolated rehearsal harness).

Resolution follows how each program really runs: a script's own directory comes first on sys.path (runtimes/<name>/ and tools/ import
their siblings by bare name), then the repository root (super_agent, tests); relative imports resolve inside the super_agent package.
Every import statement counts, including ones inside functions (a lazy import is still a path), and `import a.b` runs a/__init__.py
before a/b.py, so every parent package's __init__.py is an edge too. Anything not in the repository (standard library, installed
packages) is outside the graph. Imports built at run time cannot be resolved statically: every call of a loader (import_module,
__import__, runpy.run_path/run_module, importlib.util.spec_from_file_location), however it is named (an alias of the function or of its
module, a name assigned from it, getattr(module, 'import_module')), is a dynamic import site, identified by file, enclosing function,
callee and target expression. --check fails unless each site is on REVIEWED_DYNAMIC exactly; a constant target inside the repository
is also an edge. A program can also start another program by file path (the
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
# `from tests.run_control import ...` runs the package's tests/__init__.py first, so that is reached as well.
REVIEWED = {('tools/verify_protected_runtime.py', 'tests/__init__.py'),
            ('tools/verify_protected_runtime.py', 'tests/run_control.py'),
            ('tools/verify_protected_runtime.py', 'tests/test_action_preflight.py')}
# Reviewed dynamic import sites: (file, enclosing function, callee as written, target expression as written). A different callee,
# target or function is a new site and fails --check until reviewed.
# - the optional Lark SDK's cipher: a fixed name of an installed package, never a repository file.
REVIEWED_DYNAMIC = {('super_agent/lark_sdk_decryptor.py', 'OfficialSDKDecryptor.__init__', 'import_module', "'lark_oapi.core.utils'")}
LOADERS = {'import_module', '__import__', 'run_path', 'run_module', 'spec_from_file_location'}
LOADER_MODULES = {'importlib', 'importlib.util', 'runpy', 'builtins'}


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

    def _module_files(self, base, dotted):
        """[every parent package's __init__.py that exists, then the module file or package __init__] under base, or None when the
        module itself is not there. `import a.b.c` runs a/__init__.py and a/b/__init__.py before a/b/c.py."""
        parts = [part for part in dotted.split('.') if part]
        if not parts:
            return None
        candidate = base.joinpath(*parts)
        for option in (candidate.with_suffix('.py'), candidate / '__init__.py'):
            if option.is_file():
                parents = [base.joinpath(*parts[:index]) / '__init__.py' for index in range(1, len(parts))]
                return [parent for parent in parents if parent.is_file()] + [option]
        return None

    def resolve(self, importer, dotted, level=0):
        """The repository files `dotted` runs when imported from `importer` (parent packages first), or [] (outside the repository)."""
        if level:
            package = importer.parent
            for _ in range(level - 1):
                package = package.parent
            init = package / '__init__.py'
            own = [init] if init.is_file() else []
            return own + (self._module_files(package, dotted) or []) if dotted else own
        for base in (importer.parent, self.root):   # the script's own directory first, then the repository root
            found = self._module_files(base, dotted)
            if found is not None:
                return found
        return []


class _Loaders(ast.NodeVisitor):
    """Every dynamic import site of one module, under any name."""

    def __init__(self, tree):
        self.functions = set(LOADERS)   # local names bound to a loader
        self.modules = set()   # local names bound to a loader's module
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name in LOADER_MODULES:
                        self.modules.add(alias.asname or alias.name.split('.')[0])
            elif isinstance(node, ast.ImportFrom) and node.module in LOADER_MODULES:
                for alias in node.names:
                    if alias.name in LOADERS:
                        self.functions.add(alias.asname or alias.name)
                    elif alias.name == 'util':
                        self.modules.add(alias.asname or 'util')
        changed = True
        while changed:   # names assigned from a loader, to any depth (f = importlib.import_module; g = f)
            changed = False
            for node in ast.walk(tree):
                if isinstance(node, ast.Assign) and self.is_loader(node.value):
                    for target in node.targets:
                        if isinstance(target, ast.Name) and target.id not in self.functions:
                            self.functions.add(target.id)
                            changed = True
        self.scope, self.sites = [], []

    def is_loader(self, node):
        if isinstance(node, ast.Name):
            return node.id in self.functions
        if isinstance(node, ast.Attribute):
            return node.attr in LOADERS   # on any object: a module alias, importlib.util, an imported object
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'getattr' and len(node.args) >= 2:
            owner, name = node.args[0], node.args[1]
            if isinstance(name, ast.Constant):
                return name.value in LOADERS   # getattr(anything, 'import_module')
            return isinstance(owner, ast.Name) and owner.id in self.modules   # getattr(importlib, computed): might be one
        return False

    def _enter(self, node):
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    visit_FunctionDef = visit_AsyncFunctionDef = visit_ClassDef = _enter

    def visit_Call(self, node):
        if self.is_loader(node.func):
            target = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg in ('name', 'path_name',
                                                                                                    'location', 'mod_name')), None)
            self.sites.append({'function': '.'.join(self.scope) or '<module>', 'call': ast.unparse(node.func),
                               'target': ast.unparse(target) if target is not None else '', 'line': node.lineno,
                               'constant': target.value if isinstance(target, ast.Constant) and type(target.value) is str else None})
        self.generic_visit(node)


def edges_of(path, resolver):
    """(imported repository files, dynamic import sites) of one file."""
    tree = ast.parse(path.read_text(encoding='utf-8'))
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                found.update(resolver.resolve(path, alias.name))
        elif isinstance(node, ast.ImportFrom):
            found.update(target for target in resolver.resolve(path, node.module or '', node.level) if target.is_file())
            for alias in node.names:   # `from package import module`
                dotted = ((node.module + '.') if node.module else '') + alias.name
                found.update(target for target in resolver.resolve(path, dotted, node.level) if target.is_file())
        elif (isinstance(node, ast.Constant) and type(node.value) is str and node.value.endswith('.py') and ' ' not in node.value
              and path.resolve() != Path(__file__).resolve()):   # this analyzer names those files as data, it does not run them
            for base in (path.parent, resolver.root):   # a program started by path, e.g. Path(__file__).with_name('x.py')
                candidate = base / node.value
                if candidate.is_file():
                    found.add(candidate)
                    break
    loaders = _Loaders(tree)
    loaders.visit(tree)
    for site in loaders.sites:   # a constant module name inside the repository is an edge as well
        if site['constant'] and not site['constant'].endswith('.py'):
            found.update(resolver.resolve(path, site['constant']))
    return found, loaders.sites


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
        for site in sites:
            entry = (key, site['function'], site['call'], site['target'])
            dynamic.setdefault(key, []).append({'line': site['line'], 'function': site['function'], 'call': site['call'],
                                                'target': site['target'], 'reviewed': entry in REVIEWED_DYNAMIC})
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


def unreviewed(result):
    """What makes --check fail: unreviewed test-only reach, the rehearsal harness, unreviewed dynamic import sites."""
    problems = [dict(f, problem='test_only_reached') for f in result['test_only_reached'] if not f['reviewed']]
    problems += [{'problem': 'rehearsal_support_reachable', 'entry': entry} for entry in result['rehearsal_support_reachable_from']]
    problems += [dict(site, problem='dynamic_import_unreviewed', file=name)
                 for name, sites in sorted(result['dynamic_imports'].items()) for site in sites if not site['reviewed']]
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--check', action='store_true')
    arguments = parser.parse_args(argv)
    result = report()
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if arguments.check:
        problems = unreviewed(result)
        for problem in problems:
            print('import_graph: %s' % json.dumps(problem, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 1 if problems else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
