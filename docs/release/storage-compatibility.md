# Storage compatibility, the old weekly cron, and rollback

Status: evidence for the integration candidate on `release/deploy-readiness`. It has not been merged or deployed. Production runs
older releases under HOLD. Everything below was established with code from the repository and synthetic data. No production
database, `hub.db`, catalog or server path was opened.

## What production writes, and with which code

| Store | Writer in production | Code the tests run as that writer | Verified? |
| --- | --- | --- | --- |
| `<runtime>/catalog.sqlite` (resource catalog) | the Monday 09:00 cron: old `tools/resource_weekly.py` holding `<runtime>/collection.lock` | `tests/fixtures/catalog_20261109_v2`: the six files of resource-catalog release 20261109-v2 the weekly imports, byte-identical to the handoff's `source_sha256.json` (checked by a test) | the files match the handoff **(verified)**. That the cron runs exactly this release, and its schedule, user and timezone, are **unverified** (the repository holds only the handoff inventory, not the crontab). |
| the same catalog (decisions) | resource-review release `resource-review-20261112-pr7-939e873` | `tests/fixtures/resource_catalog_939e873`: `resource_catalog.py` and its imports at commit 939e873 (git blob ids checked by a test) | that the release is exactly commit 939e873 is **unverified**. The short SHA in the release name is a hint only (`docs/release/provenance.md`). |
| planning intake, inbox, planning database | Hermes and planning releases | the code of this tree | no production copy was read |

## Findings

1. **No migration at start-up (verified).** New code that opens an existing catalog creates only what is missing (`CREATE … IF NOT
   EXISTS`). `ResourceCatalog`, the collector and the intake ledger leave the `sqlite_master` entry of every existing table unchanged
   (test step 3). The review-status constraint is added only by the explicit tool `tools/migrate_resource_catalog.py --apply`.
   That tool works in one write transaction and is idempotent: a second run reports `checked` and does nothing
   (`docs/resource-review-status.md`).
2. **Old → new → old (verified, synthetic).** These steps run in sequence on one synthetic catalog, and after each one the schema,
   the rows and `PRAGMA integrity_check` are checked:
   * the old weekly creates the catalog and collects;
   * 939e873 decides;
   * new code reads, decides and proposes;
   * 939e873 reads all statuses and decides;
   * the old weekly collects again;
   * the migration runs;
   * the old weekly and 939e873 write again;
   * new code reads.
   The extra tables of the review intake (`resource_intake_batches` and its triggers) do not disturb the old code or the migration.
3. **Rollback of code (verified, synthetic).** The old weekly and 939e873 both read and write a migrated catalog. The constraint
   admits exactly the four statuses, and old code writes only `pending` (the collector) and `selected` / `rejected` / `deferred`
   (`decide`). So the migration needs no data rollback for the old code to keep working.
   **Rollback of data** is the pre-migration backup (`tools/backup_restore.py`, SQLite online backup), restored to a NEW path and
   swapped in with the writers stopped (`docs/release/deploy-runbook-draft.md`).
4. **Lock compatibility (verified, synthetic, separate processes).**
   * `migrate --apply` now requires `--collection-lock <runtime>/collection.lock` and takes it with `flock(LOCK_EX|LOCK_NB)`, the
     same call the old weekly uses on the same file.
   * While the old weekly runs (paused inside its collector by a synthetic GitHub), the migration exits 2 and changes nothing.
   * While the migration holds the lock, a weekly reports `already_running` and writes nothing.
   * New code that writes the catalog during the old weekly's run is serialized by SQLite. Both rows arrive and integrity holds.
5. **The old weekly next to new code (verified, synthetic).** Covered by 2 and 4. The weekly does not take any lock of the new code,
   and the new code takes no lock of the weekly, except in the migration.
6. **`first_module` column-less INSERT (fixed).**
   * `planning_intake`, `resource_candidates`, `resource_decisions` and `resource_observations` now name their columns, so a table
     with an added column (a later version's) still takes rows (test).
   * About 35 other column-less INSERTs write databases that only one code version writes. They are unchanged and listed as a
     follow-up.
7. **`planning_hub_worker` start-up ALTER TABLE (verified, separate processes).** The three `ADD COLUMN`s run inside one
   `BEGIN IMMEDIATE`, after the column list is read again under the write lock.
   * Three repeated starts add each column once and keep the rows.
   * Three concurrent starts, released together by a barrier, all succeed with the same columns.
   * With the second ALTER failing (fault injection through an SQLite authorizer), the first is rolled back, the table is
     unchanged, and the next start completes.

## Not covered (evidence gaps)

* The real cron entry: its file, user, timezone, release directory and Python. Needed: the crontab line and the release directory's
  per-file sha256 list (non-sensitive), read by the authorized operator.
* The real catalog's schema. Needed: the output of `tools/migrate_resource_catalog.py --db <catalog>` (the dry run is read-only and
  creates no file). Its `refused_objects` and `schema_problem` say whether the migration applies as tested.
* The weekly's `--analyze` path (agy), which these tests do not run: it needs a model binary.

## Tests (group "storage / rollback")

    PYTHONPATH=tests:. python -m unittest tests.test_storage_rollback   # also part of: python tools/run_ci_tests.py
