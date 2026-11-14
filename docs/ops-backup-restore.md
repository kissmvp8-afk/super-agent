# Backup and restore: databases, configuration, release directories (stage 5)

**Script and example only; nothing is scheduled or run on a server by this change.** Tool: `tools/backup_restore.py`.
Example configuration: `deploy/backup.example.json` (every path there must be checked on the server; `RELEASE` is a placeholder).

## What, and how

| Kind | How it is copied | Checked by |
| --- | --- | --- |
| SQLite (`sqlite`) | SQLite online backup API from a read-only connection: a consistent snapshot while services keep writing; the copy is switched to a single self-contained file | `PRAGMA integrity_check` at backup and at every verify |
| Configuration (`files`) | byte copy of a regular file; symlinks refused; original mode recorded | sha256 |
| Release (`directories`) | tar archive; symlinks, hard links and devices refused | sha256; extraction with Python's `data` filter |

Each set is `<dest>/<UTC timestamp>/` with `MANIFEST.json` (source, size, sha256 per item) and `MANIFEST.sha256`. A set is built
in `.incomplete-<timestamp>`, verified, then renamed: it appears complete or not at all. Sets are private (directory 0700, files
0600), because configuration can hold sensitive data.

**Credentials.** The example config does not include `app-secret`, role credentials or tokens. They can be re-issued and should not
multiply across backup copies. If you decide to include them, keep the backup on the same machine or encrypt it with your own tool
and key before it leaves (no key is in this repository or in the script).

## Retention

`backup` prunes after a successful set: sets older than `--keep-days` (default 14) are removed as a whole, but the `--keep-min`
newest (default 3) always stay, however old. `prune --dry-run` lists what would go. Names that are not set timestamps are never
touched.

Suggested schedule (a timer, not set up here): daily backup at a quiet hour, after `check_services.py` is OK.

## Restore

`restore --set <set> --target <new empty directory>` verifies the whole set first, then writes the items into the target only. It
never writes to a live path, and it refuses a non-empty target. Putting files back is a manual step:

1. Stop the services that use the file (`systemctl stop …`); check with `tools/check_services.py` that they are stopped.
2. Keep the current file aside (rename, do not delete).
3. Copy the restored file into place with the original owner and mode (recorded in the manifest for `files`).
4. Start the services; `check_services.py` must be OK.

## Restore drill (monthly; on the server, with the owner's go-ahead; not done here)

1. `restore` the newest set into a scratch directory, e.g. `/root/restore-drill-<date>` (0700).
2. `verify` passes; each restored SQLite database passes `PRAGMA integrity_check` and opens read-only.
3. Compare row counts of the main tables with the live databases (read-only `mode=ro`); a difference is only expected for writes
   after the backup time.
4. Point a rehearsal (not production) at the restored copies, for the resource review: the isolated rehearsal of
   `runtimes/resource_review`. Run its tests.
5. Write down the set name, the time it took and the result; remove the scratch directory.

## Tests (`tests/test_backup_restore.py`, temporary data only)

A complete private set verifies and the database copy has all rows; a concurrent writer does not produce a torn copy; changed items,
a changed manifest, an extra or a missing file are detected; symlinks (file or inside a release) and a non-private destination are
refused and leave nothing behind; the configuration accepts only names and absolute paths; retention removes old sets but keeps the
newest and never touches unrelated names; restore reproduces the data into a new directory, never overwrites, and refuses a tampered
set; the command line round trip.
