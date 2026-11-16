# Round 4 final report (2026-11-15)

Scope: the code side of round 4. Fixes to #26–#39, the deployment evidence A–D, the deploy runbook draft, and this report.
Production was **not** accessed. Everything here was established with repository code, synthetic data and CI.

Labels: **verified** (shown by a test, a command or repository records), **inferred** (follows from verified facts but was not
itself run), **unverified** (no evidence available to this work).

## Declarations

* No PR was merged.
* No production server, database, credential or network was accessed. `hub.db` was never opened.
* Nothing was deployed. RUN was not set, and no code gate was turned on in shipped code.
* The cron was not changed.
* Nothing was sent (no Feishu call). There is no automatic delivery retry.
* The three real pending IDs were neither read, claimed nor delivered. Every test uses synthetic IDs.
* No database, control state, credential, receipt or customer material was committed or put into a CI artifact. The release build
  refuses such paths.

## PR status

Every PR is a draft or open, unmerged, and on a linear merge-commit chain. Each head contains its base
(`git merge-base --is-ancestor`), so `git merge-tree` against its base is clean and merging in order is conflict-free. "Mergeable"
means mergeable after the PRs below it.

| PR | Branch | Base (dependency) | Head (full SHA) | GitHub CI | Change in round 4 | Mergeable |
| --- | --- | --- | --- | --- | --- | --- |
| #27 | fix/control-dir-fd-pinning | main `c1ac60b` | `f8a3f2b2347a4486d4756bc2a35a0bb3b2fbfe42` | [run 43550892958](https://github.com/kissmvp8-afk/super-agent/actions/runs/43550892958) success | none (verified head) | yes (`clean`) |
| #28 | fix/control-strict-json-source-recheck | #27 | `f4cfabe533713de867fedfe026b2612a9430c6d7` | [43679832393](https://github.com/kissmvp8-afk/super-agent/actions/runs/43679832393) success | restacked on #27 | yes |
| #26 | fix/answer-grant-in-consume-txn | #28 | `7936c0828eae911fcbe31ee5cf5eacf261cc1b26` | [43680100085](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680100085) success | **stable lock** (`stable_lock.py`): the lock is outside the directory under one normalized key; process-based race tests | yes |
| #29 | fix/commit-hold-atomic | #26 | `c16dab20a251c2099c3002382859adf022b48c52` | [43680658580](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680658580) success | separate-process contention test (no same-thread lock, no sleep) | yes |
| #32 | feat/quarantine-scan-release | #29 | `d72ba5aa8e83cdc9bd6c7aa472ff43a98c115184` | [43680659645](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680659645) success | stable release lock; directory fsync after recovery; fault injection (no power-loss claim) | yes |
| #36 | feat/resource-review-status | #32 | `6f52756a8e0432e90967d8b05b692ffb7791ec3c` | [43680661522](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680661522) success | `sql_tokens` token comparison; a CHECK in a comment or string is no CHECK; the report is one snapshot | yes |
| #37 | feat/gemini-resource-intake | #36 | `4a61ed7a7429590650fc3f3127a7f1d4f10e718e` | [43680664077](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680664077) success | ledger check via `sql_tokens` (no `_squash`) | yes |
| #31 | feat/preplanning-reuse-switch | #37 | `de4d4a250553d22323737548c41f09a42d54bc4d` | [43680666997](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680666997) success | restack only | yes |
| #30 | tools/import-graph-rehearsal | #31 | `7a9a8d9f8d965916d51354f682ec3044006b6151` | [43680667201](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680667201) success | bounded monotone alias fixpoint; a getattr loader used as a value is reported; timeout-guarded tests | yes |
| #33 | ops/systemd-health | #30 | `89be2dc8a61c2626bec3b7d35ba3989f12da40a2` | [43680668619](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680668619) success | restack only | yes |
| #34 | ops/backup-restore | #33 | `c0912a224bc00ab8ae265e11f875fc6a3dbc217e` | [43680671418](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680671418) success | real calendar dates for set names; FIFO- and link-safe opens through descriptors | yes |
| #35 | ops/log-query | #34 | `bde910de703edbdf0463346910d06d51d7ed35cc` | [43680672724](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680672724) success | restack only | yes |
| #38 | docs/knowledge-categories | #35 | `18752c674a36b5adfb17c211b7d244a45dccf58c` | [43680674802](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680674802) success | restack (static doc list fixed at the merge) | yes |
| #39 | docs/module-readmes | #38 | `9e286a9f5e2ef07d2b881f77f86a75822face92e` | [43680676500](https://github.com/kissmvp8-afk/super-agent/actions/runs/43680676500) success | READMEs list the new modules | yes |
| **#40** (new) | claude/kind-mayer-3ruiks | #39 | `533928da6c9e6d34190f9ea2cd6f9ddf13125c88` (evidence) | [43685714796](https://github.com/kissmvp8-afk/super-agent/actions/runs/43685714796) success (jobs `tests` and `release-candidate`) | A–D evidence, runbook, this report (commits below) | yes |

Local full CI (`python tools/run_ci_tests.py`, Python 3.12 from the lock, Node 24): #39 head 1512/1512. #40 commits: `811dc6d`
1531/1531, `b87a022` 1542/1542, `533928d` 1548/1548. No failures, errors or skips.

## Commits of #40

| Commit | What |
| --- | --- |
| `23f7810` | `tools/release_provenance.py` and its test |
| `811dc6d` | the Hermes hand-off is held (A) |
| `b87a022` | storage compatibility, old weekly, migration lock, named INSERT columns (B) |
| `58254a2` | `tools/build_release.py`, the CI `release-candidate` job (D) |
| `533928d` | `docs/release/provenance.md` (C), `docs/release/deploy-runbook-draft.md` (section 5) |
| (this commit) | this report |

## Evidence matrix

The test code blob SHAs below are at commit `533928d` (`git rev-parse 533928d:<file>`).

### A. HOLD at every entry

| Conclusion | Code (file:line at 533928d) | Test / command | Test blob | Result | Label |
| --- | --- | --- | --- | --- | --- |
| Before round 4, Hermes `deliver-once` handed off under HOLD | (old tree 9e286a9) | probe: old tree under HOLD exits 0, 3/3 synthetic commands `accepted`, intake created; new tree exits 1, 3/3 `pending`, no intake | — | as stated | verified |
| `deliver_pending` / `recover_pending` refuse before opening any database unless lock + RUN + named IDs/sources + code gate | `super_agent/command_delivery.py:46` (`_require_handoff`), `:86`, `:115` (shared lock around check and hand-off) | `tests/test_hermes_delivery_hold.py` HoldAndAnomalyTests (10 tests, all entries) | `0dfe6f6bcfc8` | 0 claims, 0 hand-offs, 0 `accept_intent`, 0 connects, inbox byte-identical, no intake | verified |
| `--enable-delivery` cannot override HOLD; the CLI checks before reading config or the secret | `super_agent/hermes_service.py:96`, `:17` (`HANDOFF_RUN_PROTOCOL = False`) | `test_enable_delivery_never_overrides_hold`; the config-loader spy stays at 0 | same | pass | verified |
| Fail-closed control states: missing / symlinked / replaced directory; no document; no lock; empty, broken, duplicate key, unknown mode, extra key, NaN, list, oversized, invalid UTF-8, not 0600, symlink, directory, FIFO (no hang); expired; not yet valid; v2; gate off; command or source not named; scan | `planning_hold._read_document`, `control_lock.shared` | `test_every_malformed_or_unknown_document`, `test_a_fifo_…`, `test_a_run_outside_…`, `test_a_valid_run_with_the_code_gate_off_refuses`, `test_a_run_that_does_not_name_…`, `test_a_scan_…` | same | pass | verified |
| Check timing and concurrency: a HOLD write waits for a running hand-off, then the next call is refused; a held writer makes a call refuse within a bounded timeout | `command_delivery.py:86` | ConcurrencyTests (separate processes, `lock_probe`, explicit synchronization, no sleep) | same | pass | verified |
| The tests detect a broken gate | — | mutant "gate disabled": 104 failures/errors; mutant "lock released before the hand-off": the concurrency test fails | same | killed | verified |
| The legitimate path works and never claims, sends or retries | — | LegitimatePathTests | same | one `accept_intent` per command, 0 connects, no planning claim, a repeat refused | verified |
| The deployed gate is off and cannot be turned on without a code change | `hermes_service.py:17` | `test_the_deployed_gate_is_off`; static scan `tests/test_planning_run_protocol.py` (a forwarded `*_RUN_PROTOCOL` must be a module constant bound once to False; mutants True / rebinding fail) | `676334bb6fd5` | pass | verified |
| resource-review `--enabled` cannot override HOLD; in production the control dir is None, so it claims and sends nothing | `runtimes/resource_review/resource_review_runtime.py:61`, supervisor `:351` | `test_control_dir_option.py::test_production_refuses_the_option_and_the_gate_is_off`, `::test_without_an_authorization_nothing_is_claimed_or_sent`; `test_resource_review_commit_hold.py::test_supervisor_stays_alive_and_starts_no_child_under_hold`, `::test_hold_recover_changes_neither_catalog_nor_markers` | `02e0d9f8dea0`, `9502b5105420` | pass | verified |
| The Athena entry under HOLD touches no intake | — | `tests/test_hold_proof.py::test_the_athena_entry_runs_under_hold_without_touching_any_intake` | `66c0de78c6a0` | pass | verified |
| `hermes_service listen` records only (pending), never claims or hands off | — | `test_listen_and_check_never_hand_off` | `0dfe6f6bcfc8` | pass | verified. HOLD does not stop the listener: by design it receives and does not deliver. |
| Which processes run `deliver-once` on the server today | — | — | — | — | **unverified** (no repository record) |

### B. Persistence, old cron, rollback

| Conclusion | Code | Test | Test blob | Result | Label |
| --- | --- | --- | --- | --- | --- |
| The old weekly fixture is the handed-off release 20261109-v2; the 939e873 fixture is that commit | `tests/fixtures/catalog_20261109_v2`, `…/resource_catalog_939e873` | FixtureIdentityTests | `3d7a6008ef12` | sha256 / git blob ids match | verified. That the cron runs this release is **unverified**. |
| No migration at start-up; old → new → old before and after the explicit migration; intake tables harmless | `resource_catalog.py` (`CREATE … IF NOT EXISTS`) | OldNewOldTests | same | schema unchanged on open; all reads and writes succeed; integrity ok | verified (synthetic) |
| Lock compatibility with the old weekly | `tools/migrate_resource_catalog.py:32` (`hold_collection_lock`), `:52` | LockCompatibilityTests (real old weekly process, paused inside its collector) | same | migration exit 2 and nothing changed while the weekly runs; weekly `already_running` while the migration holds the lock | verified (synthetic) |
| Named INSERT columns | `first_module.py:143`, `resource_catalog.py`, `resource_collector.py` | IntakeColumnTests | same | an extra column is accepted (old code: "11 columns but 10 values") | verified |
| `planning_hub_worker` ALTERs: repeated, concurrent, partial failure | `planning_hub_worker.py:82` (`BEGIN IMMEDIATE`) | HubWorkerStartTests (3 processes behind a barrier; authorizer fault injection) | same | columns once; rollback on failure; next start completes | verified (existing behaviour, unchanged) |
| The tests detect the old code | — | the new tests against the pre-B sources | — | 6 of 11 fail (columns, lock), the 3 ALTER tests pass | verified |
| The production catalog's real schema allows the migration | — | — | — | — | **unverified** (gate G5) |

### C. Provenance (`docs/release/provenance.md`)

| Conclusion | Command | Result | Label |
| --- | --- | --- | --- |
| main = `c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e`, tree `96bee00141992470e5f74fcc699c28bfb7fde414` | `git rev-parse` | as stated | verified |
| hermes release hint 29b2e1e → `29b2e1ef1e0c…`, tree `4c8319e4a81c…`; resource-review hint 939e873 → `939e873f8b4c…`, tree `d1eb1cbb9b68…` | `git rev-parse` | unique commits | hint only: no release manifest. **unverified** as releases |
| planning-20261106-v4 is no single commit | `tools/release_provenance.py --manifest-ref origin/archive/server-live-20261111:…/manifest.json` (test blob `7e587aa9a606`) | 0 full matches; 28/38 at best; the other 10 located individually | verified composite |
| Classified diffs from each production state to main, and from main to the candidate; unit/release matrix | `git diff --name-status` | in `provenance.md` | verified (repository); unit-to-release mapping **unverified** except the archived planning unit |

### D. Deployable artifact (`docs/release/build.md`)

| Conclusion | Command | Result | Label |
| --- | --- | --- | --- |
| Reproducible build of `533928d` | `tools/build_release.py build --ref 533928d` twice | byte-identical; archive sha256 `f162c72ef27142b1ea32a97e76809a3bee580fc32f4bcbe37d76637492906e25`, tar sha256 `bb7a767f1b51452007a4f947ee6ab7482b15099b95b065a75c894407e07ec626`, 216 files, tree `04b4430250d6fc700264779308af8ce3306b2119` | verified |
| Contents and exclusions | `verify`; `tests/test_build_release.py` (blob `37590126789a`) | the listing matches; data, state and secret paths (incl. `hub.db`, control, locks, logs, keys, env, receipts, customer data, links) refuse the build | verified |
| Offline smoke without sends | `smoke` | 18 checks pass (imports, `--help`, absent control invalid, Hermes hand-off held, `import_graph --check`, network refused) | verified |
| Pinned dependencies install on Python 3.12 | `deps --python python3.12` | `--require-hashes --no-deps`, `pip check` clean, 22 packages (lark-oapi 1.7.5 …) | verified (local) |
| CI artifact | job `release-candidate` in [run 43685714796](https://github.com/kissmvp8-afk/super-agent/actions/runs/43685714796) | success: deps, build, verify and smoke steps passed; artifact `release-candidate` id 14150710854, 514259 bytes, zip digest `sha256:b80f41eabc0c9625c5fe856059e51148b8eed917f7e18ff1b56354de7560b860`, expires 2026-12-15 | verified that it ran. CI builds GitHub's PR merge commit (`refs/pull/40/merge`), not `533928d` itself. Its tree should equal `04b4430…` because the head contains its base, but that is **inferred**: the artifact was not downloaded here. Its sidecar names the exact commit. |
| The deployable artifact | rebuild from the final `main` (`build.md`) | not yet possible: nothing is merged | pending |

## Unfinished, and why

* **Production facts** (gates G3–G8 in the runbook) need the authorized operator: crontab and timezone, per-file sha256 of the
  running releases, `systemctl cat`, catalog dry run, server venv, Hermes paths. Not guessed.
* **The official artifact** can only be built after the stack is merged.
* About 35 column-less INSERTs into single-version databases are unchanged (follow-up; not cross-version stores).
* `deploy/backup.example.json` (from #34) still lists `hub.db`. The runbook forbids it for this window; changing the example is a
  follow-up.
* The weekly's `--analyze` (agy) path is not exercised by the compatibility tests.

## Recommended merge order

#27 → #28 → #26 → #29 → #32 → #36 → #37 → #31 → #30 → #33 → #34 → #35 → #38 → #39 → #40. Use merge commits; the chain is built on
them. Retarget each next PR's base to `main` after its predecessor merges, and let CI rerun.

Then rebuild the release from the final `main` (`docs/release/build.md`), with two identical builds, and record the archive sha256.
Only that rebuilt artifact may be deployed, and only after gates G1–G8 of `docs/release/deploy-runbook-draft.md` are closed.
