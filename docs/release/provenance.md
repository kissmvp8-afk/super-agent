# Provenance: production releases, main and the candidate

Every SHA below was resolved from the repository's own object store (`git rev-parse`, `git ls-tree`,
`tools/release_provenance.py`). No server was contacted.

Labels:
* **verified**: established from repository records alone;
* **hint**: a short SHA taken from a release *name*, resolved to a unique commit, but nothing in the repository proves that the release
  directory holds that commit's files;
* **unverified**: no repository record either way.

## Commits and trees

| What | Commit | Tree | Label |
| --- | --- | --- | --- |
| `main` = PR #25 merge | `c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e` | `96bee00141992470e5f74fcc699c28bfb7fde414` | verified (commit 2026-11-14T10:17:29+08:00 "Merge pull request #25") |
| `hermes-29b2e1e-20261112` | `29b2e1ef1e0caba6e9ab5a99bf41448580f52edd` | `4c8319e4a81cf760615ab07beedb4a68be16aa84` | **hint**: "Merge pull request #8" (2026-11-12). The repository has no file listing of this release: `archive/hermes-20261112/` is empty on purpose. |
| `resource-review-20261112-pr7-939e873` | `939e873f8b4c56dea0dc0af325ae56ffca70f705` | `d1eb1cbb9b6854d7ae433b7ab8ec3aa09ef155da` | **hint** (2026-11-12, "Resource candidates: one per repository, whatever the revision"). The repository has no release manifest. |
| `planning-20261106-v4` | **none**: no commit holds it | n/a | **verified composite** (below) |
| candidate (`release/deploy-readiness`) | recorded in `docs/release/final-report-round4.md` | same | verified at the time of writing; a candidate, not deployed |

### planning-20261106-v4 is not any commit

The release's own manifest is archived as
`origin/archive/server-live-20261111:archive/server-live-20261111/releases/planning-20261106-v4/manifest.json` (38 files with
sha256). `tools/release_provenance.py --manifest-ref <that>` over every commit finds **no full match**. The closest commits
(`4505c27b6063c63297380e60135e061e587c9c8c`, `bf57cb93db…`, `fa2c1939f4…`, `1a7321580b…`, `70912148fa…`) each hold 28 of the 38
files identically. Each of the other 10 files exists byte-identically somewhere in the repository:

| File | Where its exact content is |
| --- | --- |
| `deploy/athena-planning.service`, `patches/agent-autoloop-22312e1-card-routing.patch`, `super_agent/hermes_planning_handoff.py`, `super_agent/lark_choice_consumer.py` | only the server-live archive copy (server-only edits) |
| `deploy/isolated-hub-contract.mjs`, `deploy/isolated_hub_driver.py` | the handoff's `sources/review/deploy/` copies |
| `super_agent/first_module.py` | first in commit `1a40aba` (2026-11-05) |
| `super_agent/knowledge.py` | first in commit `1ba1158` (2026-11-05) |
| `super_agent/planning_workbench.py` | first in commit `b239411` (2026-11-05) |
| `super_agent/planning_card_delivery.py` | first in archive commit `52244eb` |

So v4 is a mix: files from several commits plus server-only edits. It can be described file by file (above), but not as one commit
or tree. Any diff "from v4" below therefore starts from the closest commit, `4505c27b`, and is **inferred** for the 10 files that
differ.

## Classified changes from each production hint to main (c1ac60b)

Categories are assigned by path (`entry`: service and command entry points, unit files; `HOLD`: control and claim gating;
`delivery/intake/handoff`; `schema/migration`; `weekly/catalog`; `dependencies`: lock, CI). Test and doc files are only counted.

| From → c1ac60b | Files | entry | HOLD | delivery/intake/handoff | schema/migration | weekly/catalog | dependencies | other code | tests | docs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 29b2e1e (hermes hint) | 188 | 12 | 5 | 16 | 1 | 20 | 4 | 25 | 80 | 25 |
| 939e873 (resource-review hint) | 81 | 7 | 4 | 11 | 0 | 3 | 4 | 5 | 37 | 10 |
| 4505c27 (closest to planning v4) | 119 | 9 | 4 | 15 | 1 | 14 | 4 | 7 | 48 | 17 |

Notable for a deployment (the full lists come from the command below):
* **entry**: `hermes_service.py` and `delivery_diagnostics.py` are new relative to 939e873 and 4505c27. `athena_planning_entry.py`,
  `lark_ws_runtime.py` and the resource-review supervisor and driver changed.
* **HOLD**: `planning_hold.py` (the control validator) is new relative to 939e873 and 4505c27, and changed relative to 29b2e1e.
  `athena_active_*` and `planning_identity*` changed.
* **delivery/intake/handoff**: `command_delivery.py` is new relative to 939e873 and 4505c27. `command_inbox.py`, `first_module.py`,
  the card sender and the hub worker changed.
* **schema/migration**: `confined_sqlite.py` is new relative to 29b2e1e and 4505c27.
* **dependencies**: the hash-pinned `requirements/ci.txt` and CI exist only from main on. None of the three production states has a
  dependency lock in the repository.

Reproduce:

    git diff --name-status --no-renames 29b2e1ef1e0caba6e9ab5a99bf41448580f52edd c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e
    git diff --name-status --no-renames 939e873f8b4c56dea0dc0af325ae56ffca70f705 c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e
    git diff --name-status --no-renames 4505c27b6063c63297380e60135e061e587c9c8c c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e

## Candidate versus main

The PR stack (#27 → #28 → #26 → #29 → #32 → #36 → #37 → #31 → #30 → #33 → #34 → #35 → #38 → #39) plus this branch changes, relative
to c1ac60b:

| Category | Files | What |
| --- | --- | --- |
| entry | 9 | `hermes_service.py` (HOLD gate, `--control-dir`); resource-review supervisor/driver (#29, #31); unit examples `deploy/systemd/*` (#33) |
| HOLD | 6 | `stable_lock.py`, `control_lock.py` (#26: the lock outside the directory); `planning_hold.py` (#27/#28 fd pinning, strict JSON); `planning_identity*` and `athena_active_runtime.py` (#26) |
| delivery/intake/handoff | 3 | `command_delivery.py` (HOLD gate), `first_module.py` (named INSERT columns, #28 source recheck), `planning_workbench.py` (#31) |
| schema/migration | 2 | `resource_catalog_migration.py`, `sql_tokens.py` (#36): explicit tool only, never at start-up |
| weekly/catalog | 7 | `resource_catalog.py` (review statuses, named columns), `resource_collector.py`, `resource_intake.py` and two tools (#36, #37), resource-review commit/runtime (#29) |
| dependencies | 0 (+1 workflow job) | `requirements/ci.txt` unchanged; CI gains the `release-candidate` job |
| other code | 10+ | `asset_assessment.py` (#32), ops tools (#33–#35), `import_graph.py` (#30), `release_provenance.py`, `build_release.py` |

    git diff --stat c1ac60b5cb2907e8a679f1876ca10fe0ffb40d6e <candidate commit>

## Units and releases (from the repository's unit files only)

All unit files in the repository are marked EXAMPLE ONLY. Nothing installs them. Which unit runs which release on the server is not
recorded in the repository, except where the archived planning unit names its directory.

| Unit (repository file) | Runs | Release directory in the file | Production release (from the brief) | Label |
| --- | --- | --- | --- | --- |
| `deploy/systemd/athena-planning.service` | `python -m super_agent.athena_planning_entry --control-dir …/control --serve --structured-log` | `…/athena-runtime/releases/RELEASE` (placeholder) | `planning-20261106-v4`. The archived server unit names `releases/planning-20261106-v4` and runs the same command without `--structured-log`. | the server unit is **verified** from the 2026-11-11 archive; it running now is unverified |
| `deploy/systemd/hermes-listener.service` | `python -m super_agent.hermes_service listen --enable-listener` | `RELEASE`, and `/HERMES_RUNTIME` (placeholder: Hermes' paths were not in the handoff) | `hermes-29b2e1e-20261112` | **unverified** |
| `deploy/athena-resource-review.service` | `runtimes/resource_review/resource_review_supervisor.py --enabled --hub-db …` | `RELEASE` | `resource-review-20261112-pr7-939e873` | **unverified** |
| `deploy/systemd/athena-hub.service` | the pinned upstream hub (`/NODE`, `/HUB_SCRIPT` placeholders) | n/a | not named in the brief | **unverified** |
| `deploy/systemd/heracles-receiver.service` | `runtimes/heracles/service.py` | `…/heracles-runtime/releases/RELEASE` | not named in the brief | **unverified** |
| cron (no unit file) | old `tools/resource_weekly.py --runtime …` on Mondays 09:00 | the handoff names resource-catalog release `20261109-v2` | (brief) | **unverified**: no crontab in the repository |

## Evidence gaps, and the smallest non-sensitive thing that closes each

| Gap | Needed (read by the authorized operator; no secrets, no data) |
| --- | --- |
| hermes release = 29b2e1e? | code files only: `cd <hermes release dir> && find . -type f \( -name '*.py' -o -name '*.service' -o -name '*.mjs' -o -name '*.patch' \) \| sort \| xargs sha256sum`, turned into `{path: sha256}` JSON, then `tools/release_provenance.py --manifest <file>` |
| resource-review release = 939e873? | the same listing of the resource-review release directory |
| cron entry | the crontab line (schedule, user, command, release path) and `TZ` of the cron daemon; the weekly release directory's per-file sha256 |
| which unit runs which release | `systemctl cat <unit>` for each unit (`ExecStart`, `WorkingDirectory`), no environment files |
| production catalog schema | `tools/migrate_resource_catalog.py --db <catalog>` dry run output (read-only, creates no file) |
| Python on the server | `<venv>/bin/python -VV` and `pip list --format=freeze` (the server venv's packages against `requirements/ci.txt`) |

Each is a deployment gate (`docs/release/deploy-runbook-draft.md`).
