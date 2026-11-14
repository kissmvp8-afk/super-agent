# Pre-planning reuse check (stage 3): what exists, the switch, where it plugs in, when to turn it on

Before a task is planned, look for something that already exists: a mature module, an entry in the resource library, a public
GitHub project. The code for this already existed in pieces; this page puts them in one place, and
`PlanningIntake(reuse_required=...)` adds one explicit, default-off switch on top. Nothing here is enabled anywhere.

## 1. The check itself (existing code)

| Piece | File | What it does |
| --- | --- | --- |
| `ActionPreflight.check` | `super_agent/action_preflight.py` | Runs three searches **in this order** and records each one (immutable rows): `modules` (`ModuleCatalog.search`), `resources` (`KnowledgeStore.search(kind='resource')`), `github` (the installed `github_search` adapter). A failure is recorded as `error`, later sources are not run, and the run cannot be claimed. Only the query string is sent to the GitHub adapter. |
| `ActionPreflight._claim_locked` | same | Consumes one complete, fresh run once: same actor and input, same mode, inside its window (`max_age`), GitHub evidence fresh, confirmed rules unchanged, local catalogs unchanged since the run. |
| `ReuseCheckBinding` | `super_agent/preflight_bindings.py` | Trusted installation object: gate + access context + exact project scope + explicit query (+ optional global lookup). |
| `enroll_locked` / `claim_locked` | same | Persists "this task requires its reuse checks" (`action_entry_guards`, immutable). Once enrolled, the task cannot be claimed without a matching complete run, even after a restart or with the binding omitted. |
| `PlanningIntake.check_reuse` | `super_agent/first_module.py` | Enrolls one waiting task and runs the three checks (refused under HOLD before anything is enrolled or searched). |
| `PlanningIntake.claim_for_planning(reuse_binding, preflight_run_id)` | same | Claims the reuse run in the same transaction as the task's claim. |

**Gap to know:** the `resources` source searches knowledge entries of kind `resource` (metadata), **not** the open-source resource
library (`ResourceCatalog`, `super_agent/resource_catalog.py`). Selected items of that library are therefore not part of the check
today. Adding them is a separate change (a fourth ordered source, or indexing selected items as `resource` entries); it is not done here.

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
decides first and nothing is searched under HOLD; an already-claimed task is not re-checked; the switch must be a boolean).

## 3. Where it plugs in

| Entry | Today | With the switch on |
| --- | --- | --- |
| `LocalPlanningWorkbench.receive_and_start(..., reuse_binding=...)` | enrolls and checks when a binding is passed | pass `reuse_required=True` to the workbench; a call without a binding is refused |
| `ScopedActiveTask.prepare` (Athena, via `ProductionActiveRuntime(reuse_binding=...)`) | checks before activation when a binding is given | the intake built by the assembly would need `reuse_required=True` (not plumbed through the assembly in this change) |
| `ProductionActiveRuntime.from_protected_hub` | **already requires** an `observed` binding bound to the owner | no change needed: this entry is already strict |
| Resource-review driver | does not use the reuse check (it records a choice about an existing candidate; it does not plan new work) | out of scope |
| `OfflineExecutionQueue.simulate` (development) | per-request opt-in, `simulation` mode only | not affected by this switch |

## 4. Conditions before turning it on in a deployed composition

1. A GitHub adapter that is **observed** (not a fixture), enforces its own read authorization, returns `GitHubSearchEvidence` and
   times out. `ProductionActiveRuntime` already refuses a `simulation` binding.
2. A query that is safe to send to GitHub. Only the query leaves the machine; it must not contain private task text. The installation
   chooses it explicitly; nothing derives it from the task automatically.
3. The intake, knowledge and module databases in one SQLite file (the claim is atomic across them; split files are refused).
4. An exact project scope and the owner's access context from the existing identity layer.
5. A reviewed code change that passes `reuse_required=True` (there is no environment variable, option or file for it), and a decision on
   the gap in section 1 (whether the open-source library must be searched before enabling).
