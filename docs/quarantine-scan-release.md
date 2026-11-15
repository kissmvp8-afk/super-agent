# Heracles quarantine: scan, assessment and release (stage 4 design)

**Status: design plus default-off code (`super_agent/asset_assessment.py`). Nothing is scanned or released anywhere; no real file is
released by this change.** The existing quarantine (`super_agent/asset_quarantine.py`) is not modified: it still stores bytes and
records them as `quarantined` only (its table refuses any other state).

## 1. What exists and what is missing

`AssetQuarantine.receive` accepts an authenticated attachment for an active request: PNG, JPEG or PDF, at most 20 MiB, checks the
first bytes against the declared type, stores it as `<asset_id>.quarantine` (0600, `O_EXCL|O_NOFOLLOW`) and records its size and
sha256. "A digest/type hint is not malware safety": there is no scan, no assessment and no way out of quarantine.

## 2. Flow

```
quarantined --assess--> clean | infected | type_rejected | error      (append-only assessment records)
clean (fresh, same sha256) --release(approver, reason)--> released copy (0400) + release record
```

1. **One read.** The stored file is opened with `O_NOFOLLOW`, checked (regular file, owner, 0600, size, sha256 equal to the
   quarantine record) and read once into memory (at most 20 MiB). The type check, the scan and a later release all use those same
   bytes, so the file cannot change between being checked and being released.
2. **Type allowlist (structure, not only magic bytes).**
   - PNG: signature, first chunk `IHDR` of length 13, a final `IEND` chunk, nothing after it.
   - JPEG: starts with `FF D8 FF`, ends with `FF D9`.
   - PDF: **never releasable in this version** (`type_rejected`, `pdf_release_not_supported`). A byte search cannot see what a PDF
     contains: names can be hex-escaped (`/Java#53cript`) and objects can be compressed inside object streams (`/ObjStm`). A PDF
     stays in quarantine until a parser that decodes and normalizes the whole file (for example qpdf in a sandbox) is reviewed and
     added; that is future work, not this change.
   - Anything else: `type_rejected`.
3. **Virus scan (ClamAV).** `ClamdScanner` talks to an already running `clamd` over its local Unix socket with the documented
   `zVERSION` and `zINSTREAM` commands (length-prefixed chunks). There is no subprocess, no network socket and no file path handed to
   the daemon. The verdict records the engine version and the signature database version and date. `FOUND` → `infected`;
   `OK` → clean for this check; anything else, a timeout or a protocol error → `error` (never clean).
4. **Freshness.** A scan only counts as clean if the signature database is at most `max_signature_age` old (default 24 h). Older →
   `error` with reason `stale_signatures`.
5. **Assessment record.** Append-only (`UPDATE`/`DELETE` refused by triggers): asset id, sha256, verdict, reason, scanner identity,
   signature version and date, time. Re-assessing adds a record; the latest one counts.
6. **Release** (default off) is a recoverable state machine `releasing → released` (`release_states`, append-only):
   - a) in **one write transaction** (serialized against every other release and assessment of this quarantine): an approver from the
     allowlist and a reason; the latest assessment `clean`, ≤ 1 h old, **for the same sha256** as the quarantine record; no earlier
     release; then record the release and the state `releasing`;
   - b) write the bytes (re-read and re-checked) to `.<asset_id>.<ext>.partial`, fsync, rename to `<asset_id>.<ext>` (0400),
     fsync the directory: the final name appears complete or not at all;
   - c) record `released`.
   **One stable release lock.** The whole of release() (from reading the quarantine bytes to recording `released`) and the whole
   of recover_release() hold the exclusive release lock of this quarantine, `<parent>/.<quarantine name>.release.lock` (0600),
   which follows `super_agent/stable_lock.py`: the lock file is OUTSIDE the quarantine directory, so even replacing that directory
   cannot give two releases two locks (asset ids are 32 lowercase hex, checked before anything else). Release/recover and
   recover/recover are therefore serialized across threads, database connections and processes: nobody can unlink or rename
   another one's `.partial` file, rename a half-written file under the final name, or record `released` twice. A second caller
   waits (up to 30 s, then refuses with "in progress"); recovery reads the state only after it holds the lock.
   **Durability of the directory entry.** `released` is recorded only after the release directory was fsynced following the
   rename (release, and a recovery that rewrites the file); a recovery that finds the final file already there removes a stale
   `.partial` and fsyncs the directory before recording `released`, because the earlier rename may not have been made durable
   before the crash. If that fsync fails, nothing is recorded and the state stays `releasing` (recoverable). These are fault-
   injection tests (a failing `fsync`), not power-cut tests: they show the order of the steps, not the behavior of a disk.
   `recover_release(asset_id)` finishes an interrupted b) or c) idempotently: a final file counts as the released file only if it is
   a **regular file, owned by this user, mode 0400, with one link and the recorded sha256**, and is then kept and only recorded; a
   missing or partial file is written again from quarantine (bytes checked against the recorded sha256); anything else under the
   final name (a symlink, directory, FIFO, writable or executable file, hard-linked or empty file, other bytes) is refused for manual
   reconciliation and nothing is recorded. Concurrent releases of one asset produce exactly one copy.
7. **Never:** execute, open with a viewer, convert, unpack, follow links inside a file, or send the bytes anywhere but the local
   clamd socket.

## 3. Not covered by this design

- ClamAV is one engine with signatures; a clean result is not proof of safety (unknown malware, exploits in image or PDF parsers).
  The structural rules reduce the PDF attack surface; they do not sanitize.
- Installing and updating ClamAV and `freshclam` on the server, and the socket permissions, are deployment steps (not done here).
- Images are not re-encoded (a later option: decode and re-encode to strip metadata and parser-exploit payloads).

## 4. Tests (`tests/test_asset_assessment.py`)

Default off (assess and release refused); each type rule with a valid and an invalid file; a PDF with each active-content name
refused; scanner `OK`, `FOUND`, error, timeout and stale signatures; a changed file on disk (different sha256) refused for assessment
and for release; release refused without approval, with an approver not on the list, without a fresh clean assessment, after a newer
`infected` assessment, or twice; the released file is 0400, not executable, byte-identical, and the quarantine copy remains;
assessment and release records cannot be updated or deleted; the clamd adapter against a local fake daemon on a temporary Unix socket
(protocol framing, `OK`, `FOUND`, `ERROR`, version parsing).
