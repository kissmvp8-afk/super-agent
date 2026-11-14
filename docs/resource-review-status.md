# Review status of resource catalog candidates (stage 6)

The resource library on the server (`super_agent/resource_catalog.py`, "resource library v2", `catalog.sqlite`) keeps one row per
candidate repository at a fixed revision. Its `state` column is the **review status**:

| Status | Label | Meaning | Set by |
| --- | --- | --- | --- |
| `pending` | 待审 | proposed (by a person or the weekly collection), not yet decided | `ResourceCatalog.propose` |
| `selected` | 入库 | the owner chose to keep it in the library | `ResourceCatalog.decide`, only with the owner's verified decision |
| `rejected` | 拒绝 | the owner chose not to keep it | same |
| `deferred` | 稍后看 | the owner wants to look again later; it can be asked again | same |

- Transitions: `pending` → `selected` / `rejected` / `deferred`; `deferred` → any decision again. `selected` and `rejected` are
  final. Every decision is also recorded in `resource_decisions` (event id, actor, time).
- **Revisions (`HELD_STATES` in `resource_catalog.py`).** A repository is one review item while it has a candidate in a *held* status:
  `pending`, `selected` or `rejected`. Proposing that repository again, with another revision or other text, returns the held
  candidate unchanged: no new candidate, and the revision on record stays the one the owner saw or decided. Only a repository whose
  candidates are all `deferred` (or that has none) gets a new candidate for a new proposal, so a deferred repository can be asked about
  again at a newer revision. Re-reviewing a newer revision of a `selected` or `rejected` repository is therefore not automatic; it
  needs a deliberate change (not part of this change).
- `selected` is not a license or safety approval (unchanged).
- The published index (`tools/export_resource_index.py`, the separate `open-source-resource-library` repository, `schema_version` 1)
  contains `selected` items only and is **not changed** here. Adding statuses to that public format would be a new schema version
  in that repository; not done.

## What this change adds

- New catalogs create the column with `CHECK(state IN ('pending','selected','rejected','deferred'))`: any other value is refused by
  SQLite itself, not only by the code.
- `REVIEW_STATUSES` and `REVIEW_LABELS` (the Chinese labels above) in `resource_catalog.py`, and
  `ResourceCatalog.review_counts(context, scope)` (count per status, with its label).
- Migration for existing catalogs: `tools/migrate_resource_catalog.py` (`super_agent/resource_catalog_migration.py`).

## Migration (on the server, with the owner's go-ahead; not done here)

1. Back up the catalog: `tools/backup_restore.py backup` (`docs/ops-backup-restore.md`), then `verify`.
2. Dry run: `python tools/migrate_resource_catalog.py --db <catalog.sqlite>`. It prints the count per status and any row with another
   value. Exit 1 means such rows exist: nothing is changed and nothing is guessed. Decide about them by hand first.
3. Stop the processes that write the catalog: resource review supervisor, weekly collection.
4. `--apply`. In one write transaction: the table is renamed, recreated with the constraint, every row is copied unchanged and compared
   with the original, the old table is dropped, the table's own indexes and triggers are recreated from their original SQL and compared
   with it, then `PRAGMA integrity_check` and `PRAGMA foreign_key_check` run **before `COMMIT`**; any difference or failure rolls the
   whole transaction back. Triggers do not fire during the copy (they are recreated after it). A second run reports `checked` and does
   nothing.

**Objects that depend on the table.** The dry run lists them: `kept_objects` (the table's own indexes and triggers, carried over
exactly) and `refused_objects` (anything else whose definition names the table: a view, a trigger on another table, a foreign key, a
look-alike table). If `refused_objects` is not empty, `--apply` changes nothing and exits 1; decide about those objects first.

**The dry run is read-only.** It opens the catalog with `mode=ro` and creates no file: for a WAL catalog without a `-wal` file (no
writer) it opens it `immutable` (otherwise SQLite would create `-wal`/`-shm` next to it); with a `-wal` file present it reads the
committed changes still in the WAL. It can only report; the apply step checks everything again inside its transaction.
5. Start the processes again; `tools/check_services.py` must be OK.

**Rollback:** stop the writers and restore the backup from step 1 (`docs/ops-backup-restore.md`). The migrated table differs only by
its constraint, so the old code reads and writes it unchanged.

## Tests (`tests/test_resource_review_status.py`)

A new catalog refuses another status at the database level; counts with labels for all four statuses; a dry run reports and changes
no byte; apply keeps every row identical, adds the constraint and is idempotent; existing code works on the migrated file; an unknown
status (`approved`, `Selected`) refuses with no change; a file without the table is left alone; the command line. Dependent objects:
the table's own indexes (one unique) and triggers (one append-only, one auditing) come back with their exact SQL, still work, and do
not fire during the copy; a recreated trigger that differs rolls everything back; a view, another table's trigger, a foreign key or a
look-alike table refuses with no byte changed (exit 1). A failing `integrity_check` or `foreign_key_check` rolls back (they run before
`COMMIT`). Read-only dry run: only `mode=ro` connections; rollback-journal catalog, WAL catalog with an active writer (its unmerged
rows are counted) and WAL catalog without one: no file appears and the catalog's bytes are unchanged; apply works on a WAL catalog.
