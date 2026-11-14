# Pre-planning reuse check (stage 3): what exists, the switch, where it plugs in, when to turn it on

Before a task is planned, look for something that already exists: a mature module, an entry in the resource library, a public
GitHub project. The code for this already existed in pieces; this page puts them in one place, and
`PlanningIntake(reuse_required=...)` adds one explicit, default-off switch on top. Nothing here is enabled anywhere.

## 1. The check itself (existing code)

| Piece | File | What it does |
| --- | --- | --- |
| `ActionPreflight.check` | `super_agent/action_preflight.py` | Runs its sources **in this order** and records each one (immutable rows): `modules` (`ModuleCatalog.search`), `resources` (`KnowledgeStore.search(kind='resource')`), **`resource_library`** (when the gate has one: the open-source library's **selected** items, `ResourceCatalog.search(state='selected')`, read-only), `github` (the installed `github_search` adapter). A failure is recorded as `error`, later sources are not run, and the run cannot be claimed. Only the query string is sent to the GitHub adapter. |
| `ResourceLibrarySource(path)` | same | The resource library file (`ResourceCatalog`, written by the resource review runtime) opened with `mode=ro`; searched with the catalog's own `search` on that connection. Nothing in the preflight can write it. Installer-owned. Queries ≤ 200 characters (the catalog's limit; a longer query is refused when the binding is built). |
| `ActionPreflight._claim_locked` | same | Consumes one complete, fresh run once: same actor and input, same mode, **the same ordered sources as this gate**, inside its window (`max_age`), GitHub evidence fresh, confirmed rules unchanged, local catalogs (the resource library included) unchanged since the run. |
| `ReuseCheckBinding` | `super_agent/preflight_bindings.py` | Trusted installation object: gate + access context + exact project scope + explicit query (+ optional global lookup). Its recorded identity names the resource library file when the gate has one (unchanged otherwise), so an enrollment made with the library cannot be satisfied by a gate without it. |
| `enroll_locked` / `claim_locked` | same | Persists "this task requires its reuse checks" (`action_entry_guards`, immutable). Once enrolled, the task cannot be claimed without a matching complete run, even after a restart or with the binding omitted. |
| `PlanningIntake.check_reuse` | `super_agent/first_module.py` | Enrolls one waiting task and runs the three checks (refused under HOLD before anything is enrolled or searched). |
| `PlanningIntake.claim_for_planning(reuse_binding, preflight_run_id)` | same | Claims the reuse run in the same transaction as the task's claim. |

**The open-source resource library.** `ActionPreflight(..., resource_library=ResourceLibrarySource(path))` adds it as the fourth
ordered source (`modules → resources → resource_library → github`). Only **selected** items count (pending, rejected and deferred
candidates are not reusable answers), in the same tenant and the run's scopes. The library is a separate SQLite file, so its re-read at
claim time happens inside the claim transaction but on its own read-only connection: a decision committed to the library after that
re-read and before the planning commit is not reflected, exactly as if it had been committed just after the claim. The re-read refuses
the claim if anything matching changed since the run. A run made without the library cannot be claimed by a gate with it (and vice
versa): the ordered sources must match.

## 2. The switch

`PlanningIntake(..., reuse_required=False)` (also accepted by `LocalPlanningWorkbench`).

- **Off (default):** behavior is exactly as before: the checks apply only to a task an installer explicitly enrolled with a binding.
- **On:** every planning claim of a task that has not started must have its enrolled requirement **and** a complete run
  (`reuse_binding` and `preflight_run_id`); otherwise `claim_for_planning` raises `PlanningError` before anything is written. The
  check is inside the claim transaction, after the HOLD/RUN control (which still decides first) and before the existing preflight claim.
- It only adds a requirement. Turning it off does not remove an enrollment that was recorded while it was on (those stay immutable).
- A task that is already `planning_claimed` is read back as before (same claim key), without new searches.

Tests: `tests/test_preplanning_reuse_switch.py` (off by default; unenrolled refused with nothing written; enrolled without a run
refused; a failed GitHub search cannot be claimed and a fresh complete run can, in the order modules → resources → GitHub; HOLD still
decides first and nothing is searched under HOLD; an already-claimed task is not re-checked; the switch must be a boolean). Resource
library: searched fourth, selected items only (not pending, rejected or another tenant's), claimable; a library decision after the run
makes the claim stale; a library failure stops the run before GitHub; a run without the library (or with its sources reordered) is
refused by a gate with it, and the binding identity names the library; the library file is byte-for-byte unchanged and its connection
cannot write; a missing file, a non-library database, a non-source object and a query over 200 characters are refused. Production: the
assembly passes the switch to the intake; `ProductionActiveRuntime` passes it on, refuses `reuse_required=True` without a binding or
with a binding whose gate lacks the library, and refuses a non-boolean switch.

## 3. Where it plugs in

| Entry | Today | With the switch on |
| --- | --- | --- |
| `LocalPlanningWorkbench.receive_and_start(..., reuse_binding=...)` | enrolls and checks when a binding is passed | pass `reuse_required=True` to the workbench; a call without a binding is refused |
| `ScopedActiveTask.prepare` (Athena, via `ProductionActiveRuntime(reuse_binding=...)`) | checks before activation when a binding is given | `ProductionActiveRuntime(..., reuse_required=True)` passes the switch through `AthenaPlanningAssembly(reuse_required=...)` to the workbench's intake. When on, production **refuses to start** without a reuse binding whose gate has the resource library |
| `ProductionActiveRuntime.from_protected_hub` | **already requires** an `observed` binding bound to the owner | `reuse_required` passes through its configuration unchanged |
| Resource-review driver | does not use the reuse check (it records a choice about an existing candidate; it does not plan new work) | out of scope |
| `OfflineExecutionQueue.simulate` (development) | per-request opt-in, `simulation` mode only | not affected by this switch |

## 4. Conditions before turning it on in a deployed composition

1. A GitHub adapter that is **observed** (not a fixture), enforces its own read authorization, returns `GitHubSearchEvidence` and
   times out. `ProductionActiveRuntime` already refuses a `simulation` binding.
2. A query that is safe to send to GitHub. Only the query leaves the machine; it must not contain private task text. The installation
   chooses it explicitly; nothing derives it from the task automatically.
3. The intake, knowledge and module databases in one SQLite file (the claim is atomic across them; split files are refused).
4. An exact project scope and the owner's access context from the existing identity layer.
5. The resource library file readable by the planning service (read-only is enough) and a `ResourceLibrarySource` on the gate.
6. A reviewed code change that passes `reuse_required=True` (there is no environment variable, option or file for it).
