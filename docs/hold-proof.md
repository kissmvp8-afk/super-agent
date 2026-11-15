# HOLD proof: every planning claim is guarded, in its own transaction

Status: **proven for the `feat/lark-ws-command-runtime` lineage and, with the pins updated, for the integrated tree
(section 5), within the limits in section 6**. The claim guard itself is the same; the integrated tree has more callers and one
production runtime (the resource-review driver) that the guard blocks until it is given an authorization. Nothing here touched a server, Feishu or a real database.

## 1. The property

*In this tree, a planning task can leave `awaiting_planning` for `planning_claimed` only inside
`PlanningIntake.claim_for_planning`, and only after that same `BEGIN IMMEDIATE` transaction has passed
`require_planning_consumption`. Under HOLD, and under any control state other than "valid RUN document, code gate on, inside its
window, naming this command and source", the call raises `PlanningClaimPaused` and changes nothing.*

"Claim" here means that state transition and the audit event that goes with it. Three later stages are also called claims in the
code (the question claim, the resume claim, the hub `work` lease). They have their own, weaker guard (a RUN authorization must be
in force, not one naming the command); see section 6.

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
| `hermes_service deliver-once`, `recover-delivery` | refused before any database is opened unless the shared control lock is held, a RUN authorization names every command and source, and the code gate (`HANDOFF_RUN_PROTOCOL`, a constant `False`) is on (docs/hermes-delivery-hold.md). Even then `command_delivery` builds `PlanningIntake(...)` **without** `control_dir` or `run_protocol` (pinned by a test) and only hands intents off (`accept_intent`, INSERT only) | no; the hand-off itself is held too, and a planning claim would still refuse without a control directory |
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

## 5. The integrated tree (main + PR #8 + the CI/RUN/outbox/HOLD/diagnostics/logging changes)

Section 4 is about the `feat/lark-ws-command-runtime` lineage. `main` has more code that claims, so the integration branch
`integration/main-hold-guard` was scanned and audited separately (same scanner, pins updated in `tests/test_hold_proof.py`).

Claim callers on the integrated tree (all of them go through `PlanningIntake.claim_for_planning`, whose guard is in the same
transaction; the only SQL that writes `planning_intake` is still `accept_intent` and that claim):

| Caller | Reached from | Note |
| --- | --- | --- |
| `LocalPlanningWorkbench.receive_and_start` | no shipped entry | library; its `check_reuse` (enrolls the task and searches) now checks the control first (`require_claim_allowed`) |
| `ScopedActiveTask.prepare` (`athena_active_task.py`) | `runtimes/resource_review/resource_queue_card_review.py` (the production review driver) and `tools/verify_protected_runtime.py` (synthetic harness) | checks the control first, before the `athena_active_task` row, the hand-off, the reuse check and the claim, so a refusal leaves nothing behind (`tests/test_claim_entry_guard.py`) |
| `PlanningHubWorker.step` | `ScopedActiveTask.publish_question` / `resume_once` | needs a RUN authorization in force before the ledger row and the lease (`require_run_authorization`); `publish_question` and `resume_once` check it before any phase change or event |
| `athena_service.py` | entry point | the Lark card-callback listener; it does not import the workbench, assembly or active task |

No `super_agent` entry point can import the workbench, the hub worker or the identity workbench (pinned). Outside the package, the
files that wire the assembly or the active task are the resource-review runtime and one synthetic harness (`RUNTIME_WIRING` in the
test).

Consequences of the guard on this tree, all pinned by tests:

- With no `control_dir` (the default everywhere), every claim is refused. The claim callers above therefore stop working unless an
  operator provides a RUN authorization naming the exact command and the code gate is on.
- **The production resource-review driver claims, and stays refused (HOLD) in production.** It has an optional `--control-dir`,
  accepted only in an isolated `--rehearsal`; the directory must be a real directory inside the rehearsal root and is only read. The
  driver never writes a control document, and `Runtime.run_protocol` is true only for a rehearsal that was given the directory (never
  in production, pinned by `runtimes/resource_review/test_control_dir_option.py`). Its tests authorize their candidates with a
  synthetic document written by the test helper in the rehearsal's own control directory. Production review therefore stays refused
  until a separately approved change turns the gate on there.
- `docs/planning-hold-command-selection.md` already noted that main's reuse and preflight checks are not a control protocol; that is
  still true. The claim now needs both: the control authorization and, where configured, the preflight claim.

## 6. Residual limits (stated, not hidden)

1. **Later stages need *some* RUN authorization, not one for the command.** The hub `work` lease (`PlanningHubWorker.step`, checked
   before its lock file is created), `ScopedActiveTask.publish_question`, `resume_once`, `send_one` and `recover_confirmed_local_phase`,
   the reuse check and `ScopedActiveTask.prepare` check the control before any side effect (`tests/test_claim_entry_guard.py`). The
   question claim (`PlanningDecisionGate.claim_hub_ask`, `LocalPlanningWorkbench.prepare_question`) and the resume claim
   (`PlanningAnswers._claim_resume_locked`, reached by the answers, the identity bridge and both workbenches; and
   `resume_batch_from_hub`, which also refuses before the hub is read) do the same (`tests/test_downstream_claim_guard.py`); the resume
   claim reads the control inside its transaction, so a revocation between reading the answer and claiming it rolls everything back.
   What this means: HOLD, a revocation, an expiry or the code gate off stops each of these steps. What it does not mean: these steps are
   not tied to the command they act on, because RUN v1 names commands only for the claim of the task itself; and `send_one` is not
   tied to a named card by v1. Since RUN v2 (`docs/planning-run-protocol-v2.md`) it always is: `send_one` needs a v2 document naming the
   command, the question key, the digest of the stored question and the recipient, and refuses everywhere the send gate
   (`send_protocol`, default off in every deployed entry) is off, so a deployed entry cannot send a card. The answer is tied the same way (RUN v3, `docs/planning-run-protocol-v3.md`): a click is
   accepted, and `resume_once` consumes the answer, only for a card a v3 document names for the decision operator, and with the answer
   gate (`listen_protocol`, default off) off nothing is accepted or consumed.
   Trade-off to know: `recover_confirmed_local_phase` is a local repair with no network call, but it changes an activation, so it is
   refused under HOLD too; a crash gap found while HOLD is in force is repaired after the next authorization, not before. Not guarded:
   `accept_answer` and the identity bridge's `accept_*` writes (they record evidence, they do not claim anything) and construction-time
   schema writes. Fixtures that exercise these later stages use `tests/historical_planning_fixture.py`, whose temporary authorization
   names one command that no test uses, so it can never permit the claim of a task.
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
