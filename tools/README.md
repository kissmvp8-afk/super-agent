# tools

## Responsibility

Command-line helpers that remain on the live tree: CI, inventories, backup, health checks and the release-candidate builder.
Archived server-prototype tools live in [`archive/server-prototypes/tools/`](../archive/server-prototypes/README.md).
None of the live tools deploys anything, and none starts a service.

## Tools

| Tool | What it does | Writes |
| --- | --- | --- |
| `run_ci_tests.py` | the whole suite as CI runs it; fails on failures, errors and unlisted or vanished skips (`ci/expected_skips.json`) | nothing |
| `server_inventory.py` | read-only server inventory (allowlisted hashes, named units only) | one new 0600 file or stdout |
| `compare_inventory.py` | compares an inventory with repository refs, file by file | nothing |
| `import_graph.py` | static import graph of shipped code; `--check` fails if a test-only module is reachable or a dynamic import site is unreviewed | nothing |
| `check_services.py` | read-only health check of the five services (systemd state, loopback probe, status file, held locks) | nothing |
| `backup_restore.py` | backup, verify, prune and restore of databases, configuration and releases (`docs/ops-backup-restore.md`) | backup sets; a NEW restore target |
| `build_release.py` | builds a deterministic release archive of one commit (shipped files only; refuses data, state and secrets), verifies it, runs an offline smoke test, checks the hash-pinned dependency install (`docs/release/build.md`) | a NEW archive, file list and sidecar in `--output` |
| `release_provenance.py` | finds which commits (and trees) of the repository contain a release's per-file sha256 manifest, exactly or closest (`docs/release/provenance.md`) | nothing |

## Entry points

Every tool is run as `python tools/<name>.py …` (see `--help`).

## Switches

Tools that change something need an explicit target path (`--db`, `--output`, `--backup`) and never pick a default production
path.

## Tests

    python -m unittest tests.test_run_ci_tests tests.test_server_inventory tests.test_build_release
    python tools/run_ci_tests.py   # everything
