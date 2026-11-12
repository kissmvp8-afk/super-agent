# Hermes operations archive (2026-11-12): not yet received

**Status: empty on purpose.** This directory holds no Hermes files. The user will provide a tarball of 23 Hermes
operations files; it has not been received, so nothing has been copied, reconstructed or described from memory here.
Do not add stand-in files, and do not treat this directory as evidence of what is deployed.

## What is expected

- One tarball with 23 files from the Hermes operations side, supplied by the user.
- Expected before review: its SHA-256, the file list with sizes, where and when it was taken, and by whom.
  Nothing here confirms any of these yet.

## What happens when it arrives (nothing is committed before step 6)

1. Work in a new, empty, private directory outside the repository. Never extract inside the repository or run
   anything from the extracted tree. Read-only tools only (`tar -tvf`, `sha256sum`, `file`).
2. List the tarball before extracting. Refuse it if it has absolute paths, `..` components, symlinks, hard links, device
   or special files, setuid bits, or a member count other than 23. Extract with `--no-same-owner --no-same-permissions`.
3. Record the SHA-256 of the tarball and of every member, and compare the count and names with the list the user gives.
4. Review every file for credentials (API keys, app secrets, tokens, private keys, cookies, `.env`-style files),
   customer or chat data, personal data, hostnames and addresses that should not be public, and database or receipt
   files. Any such file is excluded or redacted, and the redaction is stated in the manifest. Repository access is
   private, but history is permanent, so the review comes first.
5. Report the findings to the user (what is safe, what was removed, what is unverified) and wait for approval.
6. Only after approval, commit the reviewed files here with a `MANIFEST.md` (tarball hash, per-file hashes, review date,
   redactions). The archive is a record of what was supplied; it is not run, deployed or trusted as current.

## Not in scope

No server, Feishu or production access was used for this directory, and no archive content was fabricated.
