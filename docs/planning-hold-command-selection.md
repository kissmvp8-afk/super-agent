# HOLD guard and exact Hermes delivery (review candidate only)

No server was accessed. No real task, credential, deployment, merge or model call
was performed. This is a draft review candidate, not a declaration of production
coverage or readiness to activate planning.

## Verified sources and application order

1. Start from `feat/lark-ws-command-runtime` at
   `4b65939c26edd6595920ba316fec3bcc7c5dd25c`.
2. Import only `command_delivery.py` and `hermes_service.py` from
   `archive/server-live-20261111` at `52244eb7afffc833c25f28f0f4319b6a99cdd11e`,
   under `archive/server-live-20261111/hermes-candidate-20261106/`, into the package.
   They are absent from the Hermes Git baseline. Do not import the entire archive.
3. Import only `super_agent/athena_planning_entry.py` and its existing entry tests
   from `deploy/planning-live-compat` at `0cf129be9322c800b973f89fd44a4f9361bf78c9`.
   These files are absent at the older `063b9d0` checkpoint. No other current
   planning features are pulled into this candidate.
4. Apply the guard, selected-dispatch, test and documentation commit.

Hermes baseline and planning checkpoint
`063b9d0fd0ff482e5b196ede48a0ca74a87c4321` both have first_module.py SHA256:
`c837f72637eff71e396d6ab7ac2da21a288ec925eb294dcc0788bac18a9ba258`.
Current planning HEAD's first_module.py is different, SHA256
`6e8c5c39f67a7ad6fce7956f2d1b24d127d388b2f4f1bdc1c5ea67267bf88d56`.

The task's statement that main lacks the package is stale: current main
`5bdd8271086aaa0ac4eac93f45edd603bfd2411d` contains super_agent. We nevertheless
used the requested Hermes baseline. Its entire tree matches historical
`4b08870211ebeec2a8897d4c00aa476b71c23689` (tree
`9c30d1110f6427b2f31f5277cbb196c26442d67b`). The same prerequisite-then-fix
sequence therefore applies to that historical tree without unrelated upgrades.

### Main versus historical candidate

| Area | 4b08870 / 4b65939 | Current main | This candidate |
| --- | --- | --- | --- |
| control | entry absent from Git package | owner-only HOLD-only validator | shared validator imported without adding RUN |
| first_module | claim(command_id, claim_id) | confined SQLite, reuse binding/preflight, explicit idle transaction | same historical interface plus trusted constructor control_dir |
| workbench | direct claim after handoff | optional reuse preflight before claim | exact control_dir forwarded, explicit paused error |
| Hermes CLI/pump | only in archived running sources | absent as package files | import exact archived prerequisites; repeatable command-id |
| inbox state | pending/claimed/accepted/uncertain | not adopted wholesale | same states, selected qualification+claim one transaction |

Current-main reuse/preflight is NOT a valid non-HOLD control protocol. We do not
remove or overwrite it: PR targets the Hermes branch, not main. Porting to main
requires preserving those distinct guards and re-auditing its extra callers.

## Implemented boundaries

`planning_hold.load_control` is the entry's existing owner/mode/file/protocol
validator, extracted without an entry import side effect. Reading now uses O_NONBLOCK so
an invalid FIFO cannot hang while holding the claim transaction, and deeply
nested malformed JSON is translated to an explicit control_unavailable refusal. The root is supplied by
a trusted caller and must be exactly Athena's `--control-dir`; there is no inferred
DB-relative location, environment flag or default. Each claim checks it inside
BEGIN IMMEDIATE, even same-key reentry. Missing, invalid or HOLD control raises
PlanningClaimPaused with reason control_unavailable or hold, before business or
audit changes. Only HOLD exists in the deployed configuration, so **all real claims are currently refused**.
A RUN v1 authorization is designed and implemented behind a default-off code gate in
[planning-run-protocol.md](planning-run-protocol.md); nothing deployed can turn it on.

The workbench forwards the exact constructor parameter and says the command is
already in intake but planning is paused, not that no task exists. There is no
workbench CLI/composition service in this pinned package. The Athena entry has a
required --control-dir and invalid configuration exits 1. A later runnable
composition must explicitly share its configured path. The Hermes pump never
claims planning, and since round 4 its hand-off is itself held: deliver-once and
recover-delivery need --control-dir, a RUN naming every command and source, and a
code gate that is off as shipped (docs/hermes-delivery-hold.md).

`--command-id` is repeatable and only legal in deliver-once. Stable IDs are
validated and deduplicated. Distinct IDs above API limit (default20, range1..100)
are refused, never truncated. Under one inbox BEGIN IMMEDIATE, every ID must
exist, be pending and match the configured source whitelist, before any selected
row is claimed. No scan fallback/top-up occurs. CLI reports the offending ID with
safe repr and exits1. Existing listener and delivery enablement remain mandatory.
A call without --command-id (a scan) is refused by the HOLD gate under every control
state, RUN included: the authorization names commands, so the operator names them too.

After the inbox transaction commits, handoff proceeds per ID. A crash can leave
claimed rows; a lost/invalid receipt remains uncertain. Neither is automatically
reset or resent. delivery_completed remains the number of returned result entries,
not a claim of all-success. Intake remains awaiting_planning with claim_id NULL.

## Whole-tree claim audit

Reviewed Python/SQL literals throughout the pinned package and tools, and searched
planning_intake, planning_claimed, claim_id, claim_for_planning and constructor
calls. There is exactly one production UPDATE moving planning_intake to
planning_claimed: first_module.PlanningIntake.claim_for_planning, now guarded.
The only production caller in this tree is LocalPlanningWorkbench.receive_and_start.
CommandInbox and command_delivery claim **inbox dispatch**, not planning.
PlanningDecisionGate creates a read-only intake view on its transaction connection;
it calls get, not claim. planning_hub_worker checks existing claimed evidence.
Question/resume SQL changes other tables and is not a new intake claim.

Tests explicitly seed synthetic historical claimed rows for downstream question,
identity, answer, hub and recovery tests. That helper exists only under tests and
is not a RUN policy, production bypass, or claim-success test. No normal package
module imports it. Direct HOLD tests always use the real validator/claim function.
This audit says nothing about uninspected live processes or different branches.

## Verification and protocol blockers

Environment: Python3.12.14, Node24.22.1, Linux; unittest and compileall.
Baseline (Hermes tree + four exact prerequisite files):
`python3 -m unittest discover -s tests -v`: 561 run,556 passed,0 failed/errors,
5 skipped (optional official SDK absent from default PYTHONPATH).

First patched run:584 run,3 failures,155 errors,5 skipped. All tracebacks were
examined: downstream fixtures attempted new claims with no configured control;
the three assertions expected one claim winner, a post-claim crash exit, or a card
that could no longer be produced. These were not labelled baseline failures.

Downstream tests now load explicit temporary historical claimed fixtures, keeping
real downstream modules unchanged. Concurrent unconfigured claims now assert zero
winners. Three actual success-protocol tests remain explicitly skipped rather
than inventing RUN or patching the guard: successful/idempotent claim, claim-audit
failure after a successful gate, and process death after successful claim commit.

Final command (using the already available offline lark-oapi1.7.5 dependency):
`PYTHONPATH=.:../athena-option-review/.test-deps/lark175 python3 -m unittest discover -s tests -v`
587 run,584 passed,0 failed,0 errors,3 skipped for the above missing protocol.
Focused new tests:26 run,26 passed. compileall and git diff --check pass.
No separate project linter or packaging configuration is prescribed in this
baseline; README's aggregate check is unittest discovery.

Open questions resolved explicitly:
1. Legal consuming state does not exist in the inspected validator. Legal RUN
   success and RUN-to-HOLD cannot be accepted; this remains a readiness blocker.
2. control_dir stays trusted and explicit, with constructor propagation tested.
3. No other production intake mutation or workbench CLI exists in this tree;
   current-main/online extra callers are not silently claimed covered.
4. Multi-source ordering and default limit are tested without changing policy.
5. Only eligibility+inbox claim is batch atomic; cross-database delivery is not.
6. Tests use synthetic temporary SQLite. CLI option tests mock protected config,
   so they supplement, not replace, existing configuration/SDK checks. Tests that
   call main restore umask. Failure/unknown-state evidence is not reset.
7. Correct source commits and hashes above supersede historical assumptions.
   Control file writers do not share the SQLite lock. HOLD changes cannot be
   described as a global atomic barrier against already in-flight work.

## Review-only rollout and rollback guidance

Not ready to activate planning until the consuming protocol is explicitly defined
and tested. After independent review and separate deployment authorization, use a
new release directory, pin the approved commits, verify module paths/dependencies,
and pass the same protected control directory. Preserve the existing release and
switch record. Do not overwrite a running candidate.

Old code loses both the bottom-level HOLD guard and exact-ID delivery; rolling
back is not equivalent safe behavior and needs separately confirmed isolation or
disablement. Code rollback does not undo database handoffs. Reconcile claimed,
accepted and uncertain records independently; never restore an old DB or batch
reset them as a shortcut. No rollout action is part of this PR.

Historical-tree verification: the byte-identical 4b08870 base was checked in an
independent temporary candidate directory with the prerequisite-plus-fix result.
Final main candidate and independent compatibility candidate each ran587 tests:
584 passed,0 failures,0 errors,3 explicit missing-protocol skips. The final review
regressions cover FIFO/deep JSON and the unmocked workbench intake-to-HOLD/reentry
path. No server or real control directory was used.
