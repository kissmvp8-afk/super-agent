# Can the rehearsal harness be reached from production code? (import-graph check)

**Answer, for main at the time of this check: no.** `runtimes/resource_review/rehearsal_support.py` is reachable from no shipped file.
The only shipped file that reaches test-only modules is `tools/verify_protected_runtime.py`, a verification tool that is not deployed
and runs the protected runtime in its own temporary directory: it imports `tests/run_control.py` (to write a synthetic RUN document
there) and `tests/test_action_preflight.py` (an offline search fixture). Both are on the reviewed list.

## How it is checked

`python tools/import_graph.py --check` builds a static graph of the shipped Python code (`super_agent/`, `runtimes/*/`, `tools/`,
without `tests/` and without `test_*.py`) and fails if any shipped file reaches a test-only module (anything under `tests/`, any
`test_*.py`, or the rehearsal harness) outside the reviewed list. `tests/test_import_graph.py` runs it in CI.

- **Every shipped file is a starting point**, not only files with a `__main__` guard: a script without a guard is still a program, and
  any module can be imported by one. The report also lists which files are programs.
- **Resolution follows how each program runs:** the script's own directory first (the runtimes and tools import siblings by bare name),
  then the repository root; relative imports inside `super_agent`.
- **Every import counts**, including imports inside functions (a lazy import is still a path) and `from package import module`.
- **Programs started by path count:** a string literal naming an existing `.py` file of the repository is an edge (the supervisor runs
  the driver script this way).
- **Not resolvable statically:** imports built at run time. There is one, `super_agent/lark_sdk_decryptor.py` line 35,
  `import_module('lark_oapi.core.utils')`, a fixed name of the installed SDK; it cannot load a repository file.

## What this does not show

- A static graph cannot see code that builds a module name or a file path from data at run time beyond the one listed above, a
  program started by a non-Python launcher (systemd units, shell), or a `PYTHONPATH` set differently in deployment. The deployed
  service units in `deploy/` start `runtimes/resource_review/resource_review_supervisor.py` and `tools/resource_weekly.py`; both are in
  the graph and reach no test-only module.
- It says nothing about what is installed on a server; it checks this repository.

The synthetic-repository tests in `tests/test_import_graph.py` show that a sibling import, a lazy import through another module, a
program started by path and a package import of a test module are each reported, and that a clean tree reports nothing.
