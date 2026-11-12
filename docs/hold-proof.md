# HOLD proof: every planning claim is guarded, in its own transaction

Status: **proven for this code line (the `feat/lark-ws-command-runtime` lineage with the HOLD guard), within the limits in
section 6; not proven for `main`, `deploy/planning-live-compat` or the server-source snapshots**, where other claim callers
exist (section 5). Nothing here touched a server, Feishu or a real database.

## 1. The property

*In this tree, a planning task can leave `awaiting_planning` for `planning_claimed` only inside
`PlanningIntake.claim_for_planning`, and only after that same `BEGIN IMMEDIATE` transaction has passed
`require_planning_consumption`. Under HOLD, and under any control state other than "valid RUN document, code gate on, inside its
window, naming this command and source", the call raises `PlanningClaimPaused` and changes nothing.*

"Claim" here means that state transition and the audit event that goes with it. Three later stages are also called claims in the
code (the question claim, the resume claim, the hub `work` lease). They are not covered by the control guard; see section 6.

## 2. Evidence

| # | Evidence | Where | What it establishes |
| --- | --- | --- | --- |
| 1 | Pinned static inventory of the shipped code (AST scan, nothing imported) | `tests/test_hold_proof.py::StaticInventoryTests`, `tools/audit_planning_claims.py` | The only SQL writing `planning_intake` is `accept_intent` (INSERT) and `claim_for_planning` (UPDATE); the only caller of `claim_for_planning` is `LocalPlanningWorkbench.receive_and_start`; `'planning_claimed'` is written in one place and only read elsewhere; every dynamic construct, dynamic SQL, raw database connection and entry point is on a reviewed list; a new one fails the test until a person reviews it |
| 2 | Import reachability | same class | No entry point (`__main__`, Athena entry, Hermes service, Lark runtime, `planning_hold`) can import `planning_workbench`, `planning_hub_worker` or `planning_identity_workbench`, directly or through other modules, so nothing deployed reaches `receive_and_start` |
| 3 | Syntax-tree check of the claim | `ClaimStructureTests` | The write sits in one `with self.db:` block after `BEGIN IMMEDIATE` (first statement) and after the guard `try`, whose only handler turns a refusal into `PlanningClaimPaused` and re-raises; there is one `UPDATE planning_intake` in the class and no DELETE/REPLACE; the claim never commits or changes the transaction mode itself; the final re-check comes after the write |
| 4 | The scanner is not vacuous | `ScannerIsNotVacuousTests` | Synthetic bypasses are found: raw SQL in another module, f-string and concatenated SQL, an aliased or unbound `claim_for_planning`, an import alias, a computed `getattr` name, `eval`/`exec`/`__import__`, a string reference, a shell script mentioning the names, an unparsable file (reported, never skipped), and a new module of each kind trips the pin |
| 5 | Each entry under HOLD claims nothing | `HoldEntryTests` | The intake with every combination of code gate and control directory; a valid RUN document without the code gate; `receive_and_start` (stops after the hand-off; later stages refuse the unclaimed task and write nothing); the Hermes pump (hands off, never claims); the Athena entry loop (touches no database); the control checks open no database |
| 6 | Races | `RaceTests`, `tests/test_planning_run_protocol.py::ConcurrencyTests` | 40 claimers under HOLD, 0 claims. 24 claimers racing a control file that flips between HOLD, a valid RUN document and garbage: every claimed row has exactly one audit event and one ledger row, nothing outside the authorization is claimed, no connection is left in a transaction. Threads and separate processes; a revocation inside the claim rolls it back |

Each row is a test that runs in CI; the CI result is linked in the pull request.

## 3. What was read

- **This tree** (`origin/feat/lark-ws-command-runtime` at `29b2e1e`): 144 tracked files, of which 89 Python, 25 Markdown, 16
  TypeScript (the pinned upstream hub fixture), plus JSON, patches and one `.mjs` test. With the CI, RUN and HOLD-proof changes the scan sees
  about 156 files, 95 of them Python; the exact numbers are printed by `python tools/audit_planning_claims.py --root .`.
  Every Python file is parsed; every other text file is searched for the claim names (only Markdown documents mention them).
  Files containing claim-related words: 28 tracked files in the base tree match
  `claim_for_planning|planning_claimed|_claim_resume_locked|LocalPlanningWorkbench|planning_workbench|receive_and_start|resume_from_hub|resume_batch_from_hub|PlanningIntake|require_planning_consumption|control_dir`
  (7 documents, 9 modules in `super_agent/`, 12 test files). I read the 9 modules and the documents; the test files were scanned by the
  tool and the ones that exercise claims were read, not every line of every test.
- **The "226 files" in the brief could not be reproduced here.** No tree in this repository has 226 files: this branch 144,
  `main` 265, `archive/server-live-20261111` 150, `handoff/server-sources-20261110` 282, `deploy/planning-live-compat` 258. The 226 is
  probably a count on the server tree, which I cannot see. The scanner is read-only and needs only a directory, so it can be run on that
  tree: `python tools/audit_planning_claims.py --root <dir> [--json]`.

## 4. Call chains of the entry points (this tree)

| Entry | What it does | Reaches `claim_for_planning`? |
| --- | --- | --- |
| `hermes_service check` / `listen` | validates configuration; the listener writes only the command inbox | no |
| `hermes_service deliver-once`, `recover-delivery` | `command_delivery` builds `PlanningIntake(...)` **without** `control_dir` or `run_protocol` (pinned by a test) and hands intents off (`accept_intent`, INSERT only) | no; and if it did, a missing control directory refuses |
| `athena_planning_entry` | `load_control` (HOLD only), writes `status.json`, opens no database | no |
| `delivery_diagnostics` | read-only diagnosis of pending commands (SQLite `mode=ro`, SELECT only, never constructs `CommandInbox`/`PlanningIntake`) | no |
| `lark_ws_runtime` | Lark WebSocket receive into the inbox | no |
| `python -m super_agent` | task and review ledger CLI | no (no planning import) |
| `tools/upstream_smoke.py` | smoke test against a local synthetic hub (its `claim=` is the hub's own lease) | no |
| `tools/simulate_owner_planning.py` | library used by tests, no `__main__` | not reachable from an entry |
| `LocalPlanningWorkbench.receive_and_start` | calls `claim_for_planning` | not imported by any entry or shipped module (library only) |
| `PlanningHubWorker.step` | hub `work` lease, then needs a claimed task | does not claim locally (section 6) |

Background tasks: this tree starts no thread, timer or scheduler that calls the planning modules; the only long-running loops are the
Athena entry (status only) and the Lark listener.

## 5. Other lineages (not covered by this proof)

The same scanner on the other trees in this repository shows that the guard in this lineage is not what protects them:

- `main`, `deploy/planning-live-compat`: `athena_active_task.ScopedActiveTask.prepare` also calls `claim_for_planning`
  (with a reuse binding and a preflight run, not the control file); `hermes_planning_handoff.transfer_one` and
  `task_asset_requests.register` read the `planning_claimed` state; `athena_active_runtime` constructs `ScopedActiveTask(enabled=True)`;
  `first_module.py` there has no `control_dir` guard (the reuse and preflight checks are its guard, see
  `docs/planning-hold-command-selection.md`: they are not a control protocol). There is also `athena_service.py` as an entry point.
- `handoff/server-sources-20261110` holds vendored copies of the same code under `sources/{heracles/vendor,preflight,review}`.
- `archive/server-live-20261111`: one `claim_for_planning` caller (`planning_workbench`), same as here.

So: whether production `athena-planning` can claim depends on which of these lines it runs and on its own policy and flags. This
document does not prove that. Merging the lines needs a fresh scan and the pins updated.

## 6. Residual limits (stated, not hidden)

1. **Later stages are not control-gated.** The question claim (`claim_hub_ask`, `prepare_question`), the resume claim
   (`_claim_resume_locked`) and the hub lease (`client.work` in `PlanningHubWorker.step`) act only on tasks that are already
   `planning_claimed`, which under HOLD can only be historical rows. `PlanningHubWorker.step` does take a hub lease before it finds
   the task unclaimed (a test pins this, `test_the_hub_worker_under_hold_cannot_claim_locally_but_does_take_a_hub_lease`); it is gated by
   the constructor flag `enabled=False` and no shipped entry builds it. A read-only count of `planning_claimed` rows in the real intake
   database would show whether historical rows exist; I could not run it.
2. **Writers outside this code.** Another process, or a person with the SQLite file, can write any row. The guard protects the code path,
   not the file; file permissions and the owner-only directory checks are the protection there.
3. **The control file and the database are not one transaction.** Section 6 of `docs/planning-run-protocol.md` states the window (final
   re-check to commit).
4. **Static analysis limits.** The scanner reads Python syntax and text files. It cannot see code built at run time from data,
   non-Python programs it does not recognise, or SQL produced by a function it does not read; those places are the `dynamic` and
   `dynamic_sql` lists, which I reviewed by hand (below). A `getattr` with a computed name or an `exec` added later fails the pin.
5. **Test-only claim writers exist on purpose**: `tests/historical_planning_fixture.py` and one test write `planning_claimed` by direct
   SQL to seed historical rows. They are not shipped and are listed by the scanner.
6. **Manual review of dynamic constructs** (all in shipped code): `re.compile` of constant patterns (9 sites, plus 4 in `structured_log` once that change is merged); `getattr(record, name)` over
   dataclass field names in `handoffs.ingest`; `import_module('lark_oapi.core.utils')` with a fixed name; `getattr(self.verifier, method)`
   in `planning_identity._verified` with three fixed method names. Dynamic SQL: constant `CREATE TABLE` scripts executed with
   `executescript` (bootstrap, first_module, knowledge, modules, phone_approvals, planning_identity, workflow); a query built from
   fixed clauses in `knowledge.list_entries`; fixed trigger names per table in `modules`; `ALTER TABLE planning_hub_runs ADD COLUMN` with
   fixed column names; and `adapter.execute(request)` calls that are not SQL. None names `planning_intake`.

## 7. Keeping it true

- CI runs the pins and the structure checks on every pull request; a change to a claim site, a new dynamic construct or a new entry point
  fails until the pin and this document are updated by a reviewer.
- Run `tools/audit_planning_claims.py` on the real source tree before any activation, and compare with the pins.

## 8. Commands

    python tools/audit_planning_claims.py --root . [--json]
    PYTHONPATH=tests python -m unittest tests.test_hold_proof tests.test_planning_run_protocol tests.test_planning_hold_guard
