# Backup and restore: databases, configuration, release directories (stage 5)

**Script and example only; nothing is scheduled or run on a server by this change.** Tool: `tools/backup_restore.py`.
Example configuration: `deploy/backup.example.json` (every path there must be checked on the server; `RELEASE` is a placeholder).

## What, and how

| Kind | How it is copied | Checked by |
| --- | --- | --- |
| SQLite (`sqlite`) | SQLite online backup API from a read-only connection: a consistent snapshot while services keep writing; the copy is switched to a single self-contained file | `PRAGMA integrity_check` at backup and at every verify |
| Configuration (`files`) | byte copy of a regular file; symlinks refused; original mode recorded | sha256 |
| Release (`directories`) | tar archive; symlinks, hard links and devices refused | sha256; extraction with Python's `data` filter |

Each set is `<dest>/<UTC timestamp>/` with `MANIFEST.json` (format `super-agent-backup/1`; source, size, sha256 per item) and
`MANIFEST.sha256`. The destination carries `BACKUP-DESTINATION`, written by the first backup into an **empty** directory; backup
refuses a non-empty directory without it, and prune refuses any directory without it. A set is built
in `.incomplete-<timestamp>`, verified, then renamed: it appears complete or not at all. Sets are private (directory 0700, files
0600), because configuration can hold sensitive data.

**Set names are real dates.** A set's directory name and its manifest's `created` must be a real UTC date and time in the form
`YYYYMMDDTHHMMSSZ` (not `20261399T…`, `0230`, `24:00`); anything else is never counted towards `--keep-min`, never deleted, and
never crashes `prune`.

**Opening set files.** Every file of a set (the manifest, its checksum, every item) is opened once, relative to the set directory's
descriptor (itself opened with `O_NOFOLLOW`), with `O_NOFOLLOW|O_NONBLOCK`, and judged by `fstat` on that descriptor: a symlink is
refused, a FIFO or device cannot block `verify` or `restore`, and a file replaced after an earlier check is judged by what was
opened. A SQLite copy is integrity-checked in memory from the very bytes that were digested (`sqlite3.deserialize`, up to 1 GiB),
never by reopening its path. `restore` copies from the same kind of descriptor; a FIFO or link swapped in after `verify` is refused,
and the new target is removed again with no temporary file left.

**Credentials.** The example config does not include `app-secret`, role credentials or tokens. They can be re-issued and should not
multiply across backup copies. If you decide to include them, keep the backup on the same machine or encrypt it with your own tool
and key before it leaves (no key is in this repository or in the script).

## Manifest schema (checked by verify, restore and prune)

The manifest is untrusted input: whoever can write a set can also recompute `MANIFEST.sha256`. So it is parsed strictly (duplicate
keys and `NaN`/`Infinity` refused) and must match exactly: top level `{format, created, items}`; item names `[a-z0-9][a-z0-9_-]{0,63}`;
each item exactly `{kind, source, file, size, sha256}` (plus `mode` like `0o600` for `file`); `kind` one of `sqlite`, `file`,
`directory`; `file` must be `<name>.sqlite`, `<name>.file` or `<name>.tar` (so no manifest value is ever used as a path); `size` a
non-negative integer; `sha256` 64 lowercase hex. The set must hold exactly the files named, all regular files. Whatever JSON shape a manifest has (a list or object where a string is
expected, `null`, a top-level list, 100 000-deep nesting) is a refusal with a message, never a crash: `verify`, `restore`, `prune`
and the inventory treat it as "not a backup set" (exit 1; the directory is reported as unrecognized and never deleted).

## Retention

`backup` prunes after a successful set: sets older than `--keep-days` (default 14) are removed as a whole, but the `--keep-min`
newest (default 3) always stay, however old. `prune --dry-run` lists what would go.

Only **identified** sets count towards `--keep-min` and can be deleted: a directory whose name is a timestamp, whose manifest passes
its checksum and the schema, whose `created` equals the directory name, and which holds exactly the files the manifest names (item
checksums are recomputed by `verify`, not by prune). Anything else (another tool's directories, a hand-renamed or tampered set, a set
with extra files) is reported as `unrecognized` and never touched. A set is deleted file by file (the named files, then `rmdir`),
never as a tree; if anything else appeared in it the `rmdir` fails and the directory stays.

Suggested schedule (a timer, not set up here): daily backup at a quiet hour, after `check_services.py` is OK.

## Restore

`restore --set <set> --target <new empty directory>` verifies the whole set first, then reads each archive **once** into a snapshot (an anonymous private temporary file next to the
target, unlinked at once) while computing its sha256 and size, and refuses unless they match the manifest: the member check and the
extraction both use that snapshot, never the path again, so replacing the set after `verify` (a different archive, or the same size
with other bytes) cannot change what is written. Regular files and SQLite copies are checked the same way (the written copy's sha256
must match). It checks every archive member (only regular
files and directories under the item's own name; no absolute paths, `..`, links or devices) before writing anything. It then writes
only `<target>/<item name>` (exclusive create, links not followed; copies checked against the manifest's sha256), with Python's `data`
extraction filter as a second guard. It never writes to a live path, refuses a non-empty target, a link, or a target inside the set,
and on any failure removes what it wrote. Putting files back is a manual step:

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
set; the command line round trip. Malicious manifests (rewritten with a matching checksum): an item file `../secret`, item names with
paths or outside the pattern, swapped item files, extra/missing fields, unknown kind or format, boolean size, duplicate keys, `NaN`;
archives with `../`, absolute, other-item or link members are refused before anything is written, and nothing appears outside the
target; a failed restore leaves an existing empty target empty. Wrong directories: prune refuses a directory that is not a backup
destination (even full of timestamp-named directories) and backup will not adopt it; unidentified timestamp directories, a set whose
manifest belongs to another time, a set with extra files or a broken manifest are neither counted nor deleted; deletion never uses a
tree removal. Dates: eight impossible dates (with valid, resealed manifests) are not sets and do not take retention slots; an
impossible `created` is refused; a leap day is a set. Special files (every call bounded by a 10 s watchdog, so a hang is a failure):
a FIFO item or manifest, a directory in place of the manifest or swapped in after the listing check, a symlink to identical bytes,
a FIFO swapped in after the listing check, a FIFO or link swapped in after `verify` before the copy (nothing restored, no temporary
file), and a file replaced right after it was opened (judged by what was opened; SQLite checks the same bytes). Swaps after verify: an archive replaced by a path-traversal archive, a same-size archive with one flipped byte, and a
config file replaced after `verify` are refused with nothing written; a set file replaced after the snapshot was taken does not change
the extracted bytes; the snapshot leaves no file behind. Odd manifest shapes: fourteen shapes (`kind` as a list, object, number or
null, items or the manifest itself as a list, wrong types for source, file, sha256 and mode) and five documents (top-level list,
`null`, a number, two deeply nested ones) are refused by verify, restore and the command line and reported as unrecognized.
