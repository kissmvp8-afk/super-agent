"""Static import graph of the shipped Python code, and which entry points can reach test-only modules.

    python tools/import_graph.py            # report
    python tools/import_graph.py --check    # exit 1 if an entry point reaches a test-only module outside the reviewed list,
                                            # a dynamic import site is unreviewed, or core modules have an import cycle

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
from graphlib import CycleError, TopologicalSorter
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
# Reviewed dynamic import sites: (file, enclosing function, callee as written, target expression as written) -> how many such calls
# are reviewed. A different callee, target or function, or one more call than reviewed, is a new site and fails --check.
# - the optional Lark SDK's cipher: a fixed name of an installed package, never a repository file.
# Each key is reviewed for exactly the number of calls given here: a repeated identical call is a new, unreviewed site.
REVIEWED_DYNAMIC = {('super_agent/lark_sdk_decryptor.py', 'OfficialSDKDecryptor.__init__', 'import_module', "'lark_oapi.core.utils'"): 1}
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


class AnalysisError(Exception):
    """The import analysis could not finish (it refuses rather than loops or guesses)."""


class Resolver:
    def __init__(self, root=REPOSITORY):
        self.root = root

    def _module_files(self, base, dotted):
        """None when `base` does not provide the top-level name; else [every parent package's __init__.py that exists, then the module
        file or package __init__ if it exists]. `import a.b.c` runs a/__init__.py and a/b/__init__.py before it looks for a/b/c.py, so
        the parents count even when the last module is missing (the import then fails, after their code has run)."""
        parts = [part for part in dotted.split('.') if part]
        if not parts:
            return None
        top = base / parts[0]
        if not (top.with_suffix('.py').is_file() or top.is_dir()):
            return None
        parents = [init for index in range(1, len(parts))
                   for init in [base.joinpath(*parts[:index]) / '__init__.py'] if init.is_file()]
        candidate = base.joinpath(*parts)
        for option in (candidate.with_suffix('.py'), candidate / '__init__.py'):
            if option.is_file():
                return parents + [option]
        return parents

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
    """Every dynamic import site of one module: a call of a loader, or any other use of one as a value, under any name."""

    def __init__(self, tree):
        self.aliases = {name: frozenset([name]) for name in LOADERS}   # local name -> the loaders it may be (only ever grows)
        self.modules = set()   # local names bound to a loader's module
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name in LOADER_MODULES:
                        self.modules.add(alias.asname or alias.name.split('.')[0])
            elif isinstance(node, ast.ImportFrom) and node.module in LOADER_MODULES:
                for alias in node.names:
                    if alias.name in LOADERS:
                        local = alias.asname or alias.name
                        self.aliases[local] = self.aliases.get(local, frozenset()) | {alias.name}
                    elif alias.name == 'util':
                        self.modules.add(alias.asname or 'util')
        self.assigned = set()   # id() of loader values that are only being bound to a name: later calls of the name are the sites
        # Names bound to a loader, to any depth (f = importlib.import_module; g = f; h: object = g; (k := h)), also through cycles
        # and re-bindings (a = import_module; a = run_path). Termination: each pass only ADDS loaders to a name's set, the sets are
        # bounded by the finite set of names times LOADERS, and the loop stops on the first pass that adds nothing. The explicit
        # bound below can never be reached by that argument; if it were, the analysis refuses (fail closed) instead of looping.
        bindings = [pair for node in ast.walk(tree) for pair in self._bindings(node)]
        limit = (len({name for name, _ in bindings}) + 1) * (len(LOADERS) + 1) + 1
        for _ in range(limit):
            changed = False
            for name, value in bindings:
                loaders = self.loaders_of(value)
                if loaders:
                    self.assigned.add(id(value))
                    if name not in LOADERS and not loaders <= self.aliases.get(name, frozenset()):
                        self.aliases[name] = self.aliases.get(name, frozenset()) | loaders
                        changed = True
            if not changed:
                break
        else:
            raise AnalysisError('alias analysis did not reach a fixed point')
        self.scope, self.sites, self.calls = [], [], set()

    @staticmethod
    def _bindings(node):
        """(bound name, value) pairs of an assignment: plain (also chained and tuple-wise), annotated, and walrus. A name is a
        variable, or the attribute of `self.x = ...`/a class body (any object's attribute of that name counts as the alias)."""
        def name_of(target):
            return target.id if isinstance(target, ast.Name) else target.attr if isinstance(target, ast.Attribute) else None
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if name_of(target):
                    yield name_of(target), node.value
                elif isinstance(target, (ast.Tuple, ast.List)) and isinstance(node.value, (ast.Tuple, ast.List)) \
                        and len(target.elts) == len(node.value.elts):
                    for one, value in zip(target.elts, node.value.elts):
                        if name_of(one):
                            yield name_of(one), value
        elif isinstance(node, ast.AnnAssign) and node.value is not None and name_of(node.target):
            yield name_of(node.target), node.value
        elif isinstance(node, ast.NamedExpr) and name_of(node.target):
            yield name_of(node.target), node.value

    def loaders_of(self, node):
        """The loaders `node` may evaluate to (an empty set for anything else)."""
        if isinstance(node, ast.Name):
            return self.aliases.get(node.id, frozenset())
        if isinstance(node, ast.Attribute):
            return self.aliases.get(node.attr, frozenset())   # any object: a module alias, importlib.util, self.load, an import
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'getattr' and len(node.args) >= 2:
            owner, name = node.args[0], node.args[1]
            if isinstance(name, ast.Constant):
                return frozenset([name.value]) if name.value in LOADERS else frozenset()   # getattr(anything, 'import_module')
            if isinstance(owner, ast.Name) and owner.id in self.modules:
                return frozenset(LOADERS)   # getattr(importlib, <computed>): any of them
        return frozenset()

    def loader_name(self, node):
        """One name for the loaders `node` may be (sorted and joined when several), or None."""
        loaders = self.loaders_of(node)
        return '|'.join(sorted(loaders)) if loaders else None

    def _enter(self, node):
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    visit_FunctionDef = visit_AsyncFunctionDef = visit_ClassDef = _enter

    @staticmethod
    def _target_of(loader, node):
        """The expression that names what is loaded: spec_from_file_location(name, LOCATION) loads its second argument."""
        index, names = (1, ('location',)) if loader == 'spec_from_file_location' else (0, ('name', 'path_name', 'mod_name'))
        if len(node.args) > index:
            return node.args[index]
        return next((keyword.value for keyword in node.keywords if keyword.arg in names), None)

    def _target(self, loader, node):
        """For a name that may be several loaders, every distinct target expression they would load, in one text."""
        targets = {ast.unparse(target) for one in loader.split('|') for target in [self._target_of(one, node)] if target is not None}
        return ' | '.join(sorted(targets)) if targets else None

    def _site(self, node, call, target, kind):
        self.sites.append({'function': '.'.join(self.scope) or '<module>', 'call': call, 'target': target, 'line': node.lineno,
                           'kind': kind, 'constant': None})

    def visit_Call(self, node):
        loader = self.loader_name(node.func)
        if loader is not None:
            target = self._target(loader, node)
            self._site(node, ast.unparse(node.func), target or '', 'call')
            single = self._target_of(loader, node) if '|' not in loader else None
            self.sites[-1]['constant'] = (single.value if isinstance(single, ast.Constant) and type(single.value) is str else None)
            self.calls.add(id(node.func))
        elif id(node) not in self.calls and id(node) not in self.assigned and self.loaders_of(node):
            # getattr(importlib, 'import_module') used as a VALUE (passed, stored, returned): a site, like any other loader reference
            self._site(node, ast.unparse(node), '', 'reference')
        self.generic_visit(node)

    def _reference(self, node):
        """A loader used as a value (passed to map(), stored in a list, returned): it will be called somewhere this scan cannot see."""
        if (isinstance(node.ctx, ast.Load) and id(node) not in self.calls and id(node) not in self.assigned
                and self.loader_name(node) is not None):
            self._site(node, ast.unparse(node), '', 'reference')

    def visit_Name(self, node):
        self._reference(node)

    def visit_Attribute(self, node):
        self._reference(node)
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
        used = {}
        for site in sites:
            entry = (key, site['function'], site['call'], site['target'])
            used[entry] = used.get(entry, 0) + 1
            dynamic.setdefault(key, []).append({'line': site['line'], 'function': site['function'], 'call': site['call'],
                                                'target': site['target'], 'kind': site['kind'],
                                                'reviewed': used[entry] <= REVIEWED_DYNAMIC.get(entry, 0)})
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


def core_import_cycle(graph):
    """One closed path of imports between core modules, in importer-to-dependency order."""
    core = {name for name in graph if Path(name).parts[0] == 'super_agent' and not test_only(name)}
    dependencies = {name: [other for other in graph[name] if other in core] for name in sorted(core)}
    try:
        TopologicalSorter(dependencies).prepare()
    except CycleError as error:
        return list(reversed(error.args[1]))
    return []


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
            'dynamic_imports': dynamic, 'core_import_cycle': core_import_cycle(graph), 'files': len(graph)}


def unreviewed(result):
    """The production boundaries enforced by --check."""
    problems = [dict(f, problem='test_only_reached') for f in result['test_only_reached'] if not f['reviewed']]
    problems += [{'problem': 'rehearsal_support_reachable', 'entry': entry} for entry in result['rehearsal_support_reachable_from']]
    problems += [dict(site, problem='dynamic_import_unreviewed', file=name)
                 for name, sites in sorted(result['dynamic_imports'].items()) for site in sites if not site['reviewed']]
    if result.get('core_import_cycle'):
        problems.append({'problem': 'core_import_cycle', 'chain': result['core_import_cycle']})
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--check', action='store_true')
    arguments = parser.parse_args(argv)
    try:
        result = report()
    except AnalysisError as error:   # fail closed: an analysis that cannot finish is a failed check
        print('import_graph: %s' % error, file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if arguments.check:
        problems = unreviewed(result)
        for problem in problems:
            print('import_graph: %s' % json.dumps(problem, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 1 if problems else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
