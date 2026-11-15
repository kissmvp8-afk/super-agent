# tools

## Responsibility

Command-line helpers around the package: CI, audits, inventories, resource collection and export, and verification. None of them
deploys anything, and none starts a service.

## Tools

| Tool | What it does | Writes |
| --- | --- | --- |
| `run_ci_tests.py` | the whole suite as CI runs it; fails on failures, errors and unlisted or vanished skips (`ci/expected_skips.json`) | nothing |
| `run_preflight_regressions.py` | repository regressions with stable names | nothing |
| `audit_planning_claims.py` | static inventory of every way code can claim a planning task (`docs/hold-proof.md`) | nothing |
| `server_inventory.py` | read-only server inventory (allowlisted hashes, named units only) | one new 0600 file or stdout |
| `compare_inventory.py` | compares an inventory with repository refs, file by file | nothing |
| `collect_resource_candidates.py` | bounded public GitHub seed collection into the catalog (pending) | the catalog, after a backup |
| `resource_weekly.py` | weekly bounded collection and optional agy analysis | the catalog |
| `resource_catalog.py` | local candidate inbox: propose, search, duplicates (cannot approve) | the catalog (propose only) |
| `export_resource_index.py` | prepares the public index of selected items locally | one new file |
| `simulate_owner_planning.py` | offline synthetic fixture for owner planning (not an adapter) | temporary data |
| `upstream_smoke.py` | opt-in smoke test against an already obtained agent-autoloop tree | temporary data |
| `verify_protected_runtime.py` | runs the protected runtime against a loopback hub with synthetic identities, in a temporary directory | temporary data |
| `import_graph.py` | static import graph of shipped code; `--check` fails if a test-only module is reachable or a dynamic import site is unreviewed | nothing |
| `check_services.py` | read-only health check of the five services (systemd state, loopback probe, status file, held locks) | nothing |
| `backup_restore.py` | backup, verify, prune and restore of databases, configuration and releases (`docs/ops-backup-restore.md`) | backup sets; a NEW restore target |
| `log_query.py` | query structured logs and summarize anomalies (`docs/ops-log-centralization.md`) | nothing |
| `migrate_resource_catalog.py` | enforce the four review statuses on an existing catalog; dry run unless `--apply`, which also needs `--collection-lock` (the weekly's lock, taken without waiting) | the catalog, with `--apply` |
| `intake_resource_batch.py` | put one collector batch into the review queue as pending candidates; off unless `--enable` | the catalog (pending only) |
| `build_release.py` | builds a deterministic release archive of one commit (shipped files only; refuses data, state and secrets), verifies it, runs an offline smoke test, checks the hash-pinned dependency install (`docs/release/build.md`) | a NEW archive, file list and sidecar in `--output` |
| `release_provenance.py` | finds which commits (and trees) of the repository contain a release's per-file sha256 manifest, exactly or closest (`docs/release/provenance.md`) | nothing |

## Entry points

Every tool is run as `python tools/<name>.py …` (see `--help`).

## Switches

Tools that change something need an explicit target path (`--db`, `--output`, `--backup`) and never pick a default production
path. `resource_weekly.py --analyze` runs agy only with a valid `HOME` (`deploy/README.md`). Tools proposed in open PRs (import graph,
health check, backup, log query, catalog migration, collector intake) document their own switches there.

## Tests

    python -m unittest tests.test_run_ci_tests tests.test_server_inventory tests.test_hold_proof
    python tools/run_ci_tests.py   # everything
