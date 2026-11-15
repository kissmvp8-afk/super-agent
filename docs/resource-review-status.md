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
4. `--apply --collection-lock <runtime>/collection.lock` (the weekly collection's lock; the cron's weekly and the new
   `tools/resource_weekly.py` both hold it while they write). The migration takes it without waiting: if the weekly runs, it exits 2
   and changes nothing; a weekly started meanwhile reports `already_running`. Tested against the old weekly's code
   (`tests/test_storage_rollback.py`). In one write transaction: the table is renamed, recreated with the constraint, every row is copied unchanged and compared
   with the original, the old table is dropped, the table's own indexes and triggers are recreated from their original SQL and compared
   with it, then `PRAGMA integrity_check` and `PRAGMA foreign_key_check` run **before `COMMIT`**; any difference or failure rolls the
   whole transaction back. Triggers do not fire during the copy (they are recreated after it). A second run reports `checked` and does
   nothing.

**Definitions are compared token by token** (`super_agent/sql_tokens.py`): white space and comments separate tokens and are dropped,
words compare case-insensitively, a string literal or a quoted identifier is one token kept exactly. So `TEXTNOTNULL` (a single
word, which SQLite accepts as a type name) is not `TEXT NOT NULL`, and a `CHECK(...)` inside a comment or a string is not a
constraint: `schema_state` looks for the CHECK among the definition's tokens.

**The report is one snapshot.** Everything the dry run or the apply step reports (schema, counts, objects) is read inside one read
transaction, so a write by another service between two of those reads cannot make the fields disagree. The apply step then reads
everything again inside its write transaction and acts only on that.

**Only the exact legacy table is rebuilt.** The rebuild copies the six legacy columns, so a table with anything more would silently lose
it. Before any change, `resource_candidates` must be (ignoring case and white space) exactly
`id TEXT PRIMARY KEY, tenant, scope_kind, scope_id, payload, state` (the last five `TEXT NOT NULL`) and nothing else: no extra column,
CHECK, foreign key, default, collation, UNIQUE or composite key, generated column, `WITHOUT ROWID` or `STRICT`. Anything else is
reported as `schema_problem`, nothing is changed, and the exit code is 1 (apply and dry run alike); the table is then migrated by hand.
The check is repeated inside the write transaction.

**Objects that depend on the table.** The dry run lists them: `kept_objects` (the table's own indexes and triggers, carried over
exactly) and `refused_objects` (anything else whose definition names the table: a view, a trigger on another table, a foreign key, a
look-alike table). If `refused_objects` is not empty, `--apply` changes nothing and exits 1; decide about those objects first.

**The dry run: what is promised, and when it refuses.** It never writes the catalog and never creates a file. SQLite itself would
create `-shm`/`-wal` files when a read-only connection meets some WAL file sets, so the dry run **looks only at file sets where that
cannot happen** and refuses the rest with exit 2 and "stop the writers first":

| Catalog files | Dry run |
| --- | --- |
| rollback-journal catalog, no `-journal`/`-wal`/`-shm` | opened `mode=ro` |
| WAL catalog, no `-wal` and no `-shm` (no writer) | opened `immutable` (ignores locks, creates nothing) |
| WAL catalog with both `-wal` and `-shm` (a writer is or was active) | opened `mode=ro` through them: a consistent snapshot of what is committed, creates nothing |
| WAL catalog with only `-wal`, or only `-shm` | **refused**: opening it would make SQLite create the other |
| a `-journal` file (hot journal), or wal/shm files next to a rollback catalog | **refused** |
| not a SQLite database | **refused** |

After the look the dry run checks that no file appeared or vanished next to the catalog, and, for the immutable case (no lock held,
so a writer could start meanwhile), that the database file's inode, size and mtime are unchanged; otherwise the report is discarded
(exit 2, "stop the writers and repeat"). So the report is exact when the writers are stopped (the protocol for `--apply`, steps 3 and
4, anyway); with a writer running it is either a valid SQLite snapshot (both files present) or refused. `--apply` is not restricted
this way: it opens the catalog as a writer, with the writers stopped.

## Tests (`tests/test_resource_review_status.py`)

A new catalog refuses another status at the database level; counts with labels for all four statuses; a dry run reports and changes
no byte; apply keeps every row identical, adds the constraint and is idempotent; existing code works on the migrated file; an unknown
status (`approved`, `Selected`) refuses with no change; a file without the table is left alone; the command line. Dependent objects:
the table's own indexes (one unique) and triggers (one append-only, one auditing) come back with their exact SQL, still work, and do
not fire during the copy; a recreated trigger that differs rolls everything back; a view, another table's trigger, a foreign key or a
look-alike table refuses with no byte changed (exit 1). A failing `integrity_check` or `foreign_key_check` rolls back (they run before
`COMMIT`). Exact legacy schema: the known table in four spellings migrates; fifteen others (extra column, with a default, generated
column, table or column CHECK, UNIQUE, composite key, foreign key, nullable column, default, collation, `WITHOUT ROWID`, `STRICT`,
another type, renamed column) are refused with no byte changed, by apply and dry run (exit 1); a table that gains a column just
before the write lock is still refused inside the transaction; a refused schema never takes the write lock. Dry-run file sets:
rollback-journal, WAL with an active writer (its unmerged rows are counted) and WAL without one: no file appears and the catalog's
bytes are unchanged; **a WAL file without its `-shm`, a `-shm` without its `-wal`, a leftover `-journal`, stray wal files next to a
rollback catalog and a non-database are refused (exit 2) with the directory and the file untouched**; a writer that starts during the
look at an idle WAL catalog (creating `-wal`/`-shm`), or one that starts and finishes (checkpointing, leaving no file) voids the
report, by the command line too; `--apply` still works on a file set the dry run refuses. Lexical: a run-together `TEXTNOTNULL` type is
not the legacy table; a CHECK in a comment does not make the table checked (it is migrated); a CHECK text in a string default does
not either (and the table is refused, its default would be lost); keywords in another case and layout are the legacy table;
tokenizer cases for run-together words, case, layout, comments, string contents, quoted identifiers and unreadable text. Snapshot:
a row with another status and a new index written between the report's reads are not half seen (both appear in the next report);
a row written just before the write lock is seen by the apply step, which then refuses.
