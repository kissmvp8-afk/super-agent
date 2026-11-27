# Can the rehearsal harness be reached from production code? (import-graph check)

**Answer, for main at the time of this check: no.** `runtimes/resource_review/rehearsal_support.py` is reachable from no shipped file.
The only shipped file that reaches test-only modules is `tools/verify_protected_runtime.py`, a verification tool that is not deployed
and runs the protected runtime in its own temporary directory: it imports `tests/run_control.py` (to write a synthetic RUN document
there; importing it runs the empty package file `tests/__init__.py` first) and `tests/test_action_preflight.py` (an offline search
fixture). All three are on the reviewed list.

## How it is checked

`python tools/import_graph.py --check` builds a static graph of the shipped Python code (`super_agent/`, `runtimes/*/`, `tools/`,
without `tests/` and without `test_*.py`) and fails if any shipped file reaches a test-only module (anything under `tests/`, any
`test_*.py`, or the rehearsal harness) outside the reviewed list, **or if any dynamic import site is not reviewed exactly**. `tests/test_import_graph.py` runs it in CI.

The same check requires the shipped modules in `super_agent/` to have an acyclic dependency graph. If it finds a cycle, `core_import_cycle` gives one closed path from each importer to its dependency. Imports inside functions count.

- **Every shipped file is a starting point**, not only files with a `__main__` guard: a script without a guard is still a program, and
  any module can be imported by one. The report also lists which files are programs.
- **Resolution follows how each program runs:** the script's own directory first (the runtimes and tools import siblings by bare name),
  then the repository root; relative imports inside `super_agent`.
- **Every import counts**, including imports inside functions (a lazy import is still a path) and `from package import module`.
- **Parent packages count:** `import a.b.c` (and `from a.b.c import x`) runs `a/__init__.py` and `a/b/__init__.py` before it looks for
  `a/b/c.py`, so each existing parent `__init__.py` is an edge **even when `c` does not exist** (`import tests.missing` still runs
  `tests/__init__.py` before it fails). Which directory provides the top-level name follows `sys.path` order (the script's own
  directory, then the repository root).
- **Programs started by path count:** a string literal naming an existing `.py` file of the repository is an edge (the supervisor runs
  the driver script this way).
- **Dynamic imports must be reviewed, site by site.** A *site* is either a **call** of a loader (`importlib.import_module`,
  `__import__`, `runpy.run_path`/`run_module`, `importlib.util.spec_from_file_location`) or any other **use of one as a value**
  (passed to `map()`, stored in a list or dict, returned, a default argument: it will be called somewhere this scan cannot see).
  Names are followed through: imports with an alias (`from importlib import import_module as load`, `import importlib as il`),
  assignments of any kind (`f = importlib.import_module`, chained, tuple-wise, annotated `f: object = ...`, walrus `(f := ...)`, a
  class attribute or `self.f = ...`, to any depth), any `.import_module`-style attribute, `getattr(x, 'import_module')` and
  `getattr(importlib, <computed name>)`. Binding a loader to a name is not a site by itself; the calls of that name are. A site is
  `(file, enclosing function, callee as written, target expression as written)`; for `spec_from_file_location` the target is its
  second argument (`location`), for the others the first (`name`, `path_name`, `mod_name`). `--check` fails unless the exact tuple is
  in `REVIEWED_DYNAMIC` **with a count**: a call is reviewed only as many times as listed, so a repeated identical call is a new
  site. A constant target that names a repository module is also an edge. Reviewed today: one site,
  `super_agent/lark_sdk_decryptor.py` `OfficialSDKDecryptor.__init__`, `import_module('lark_oapi.core.utils')` (count 1), a fixed
  name of the installed SDK; it cannot load a repository file.

  **The alias analysis always ends.** A name maps to the *set* of loaders it may be; each pass only adds to those sets, which are
  bounded by the names times the loaders, so the loop stops on the first pass that adds nothing (a re-binding such as `a =
  import_module; a = run_path` used to flip back and forth forever). An explicit bound above that limit makes the analysis refuse
  (`--check` fails) rather than loop. A name that may be several loaders reports every target they would load. `getattr(importlib,
  'import_module')` (or a computed name on a loader module) used as a value, passed, stored, returned or as a default, is a
  reference site like any other.

  **What this does and does not guarantee.** It is a syntactic scan of each file: it finds loaders reachable by name, attribute or
  assignment *in the same file*. It does not follow data flow (a loader fetched through a container, a function parameter or another
  module's variable that is not itself a reference in this file, `globals()[...]`, `sys.modules`, `__builtins__`), and it does not
  look at `eval`/`exec`/`compile`, `ctypes`, or a subprocess that starts Python. Those constructs are pinned separately by the
  HOLD proof (`tests/test_hold_proof.py`, the dynamic-construct inventory), and a file that hands a loader to another module still
  contains the reference that is reported here. So the claim is: *every loader mentioned in shipped code is either on the reviewed
  list or fails the check*; it is not a proof that no shipped code can import a test module by some construct this scan cannot see.

## What this does not show

- A static graph cannot see code that builds a module name or a file path from data at run time beyond the one listed above, a
  program started by a non-Python launcher (systemd units, shell), or a `PYTHONPATH` set differently in deployment. The deployed
  service units in `deploy/` start `runtimes/resource_review/resource_review_supervisor.py` and `tools/resource_weekly.py`; both are in
  the graph and reach no test-only module.
- It says nothing about what is installed on a server; it checks this repository.

The synthetic-repository tests in `tests/test_import_graph.py` show that a sibling import, a lazy import through another module, a
program started by path, a package import of a test module, and a parent package `__init__.py` that imports the harness (reached by
`import a.b.c`, `from a.b.c import X` and `from a.b import c`) are each reported, and that a clean tree reports nothing. Dynamic
imports: eighteen ways of naming a loader (including annotated, walrus, tuple and class-attribute bindings) are each found as one
call site and fail the check; six ways of using a loader as a value are found as references; an unrelated `getattr(self, method)` is
not a loader; a reviewed site passes, and changing its target (or making it computed), its function, its callee, or adding a second
identical call in the same function fails (two are reviewed only if the list says two); the target of `spec_from_file_location` is
its second argument; a constant dynamic target in the repository is an edge. Parent packages: a missing last module
(`import helpers.missing`, `from helpers.missing import X`, `import tests.missing`) still reaches the parents' `__init__.py`; a name
that is not in the repository adds no edge. The real repository passes `--check`. Termination (each case in a separate process with a 20 s
hard timeout): a re-binding to another loader, a cycle through a loader, a self binding, a swap, a cycle without a loader,
alternating bindings in a loop, a 300-hop chain; a name that may be two loaders reports both targets; six `getattr`-as-value forms
are reference sites; an analysis that cannot finish fails `--check`.
