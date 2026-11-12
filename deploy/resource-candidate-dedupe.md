# One candidate per repository

## Rule

A repository has one candidate in a scope (tenant, scope kind and id). `ResourceCatalog.propose`, and so the
collector, looks for it under one write lock before inserting, so concurrent collectors cannot both add it.

| Existing candidate for the repository | A proposal for a new revision |
| --- | --- |
| `pending`, `selected` or `rejected` | adds nothing; the existing candidate is returned unchanged |
| `deferred` only | creates a new `pending` candidate (the owner may be asked again) |
| none | creates a `pending` candidate |

The identity is the lowercase `owner/repository`. `Owner/Repo`, `https://github.com/owner/repo`, `.git`,
a trailing `/`, `www.`, `git@github.com:owner/repo.git` and `github.com/owner/repo` are the same repository. Other
hosts, extra path segments and query strings are refused. Candidate ids, the stored payload and the table layout are
unchanged, so there is no migration.

The review queue (`pending_reviews`) also works per repository, which protects against duplicates already in the
catalog: no card for a repository with a `selected` or `rejected` candidate, one card at most per repository, and no card
for a duplicate whose twin already has a review directory. Review directories, decisions and analysis rows are not touched.

Known limits:
- A renamed repository has a new name, so it is a different repository here. Matching on the GitHub repository id is not done.
- A new revision observed for a held repository is recorded in `resource_observations` against the existing candidate
  (its `evidence.revision` is the new one); export and analysis match evidence by revision, so they ignore it.

## Existing duplicates: plan only, nothing here has been run

Duplicates written before this change stay in the catalog. They are harmless: `propose` returns the held one and the queue
cards each repository once. Cleaning them up is optional and needs approval.

1. Back up: `backup_catalog` (an exclusive new file) or `sqlite3 catalog.sqlite ".backup /path/new.sqlite"`.
2. Look, read-only, on the backup copy:
   `python tools/resource_catalog.py --db <copy> --tenant owner-local --project super-agent duplicates`
   It prints each repository with more than one candidate, with `id`, `state` and `revision`.
3. Pick only duplicates that are `pending`, have no directory under `resource-reviews/`, and have no row in
   `resource_decisions`. Keep `selected`, `rejected` and `deferred` rows, and any candidate with a review directory.
   In a group that has no kept row, keep the oldest revision.
4. Between runs of the weekly timer and with the review supervisor stopped, archive and then delete in one transaction:
   ```sql
   BEGIN IMMEDIATE;
   CREATE TABLE resource_candidates_dedupe_archive AS SELECT * FROM resource_candidates WHERE id IN (<ids>);
   DELETE FROM resource_candidates WHERE id IN (<ids>) AND state='pending';
   COMMIT;
   ```
   `resource_analysis_runs` and `resource_observations` rows for those ids stay as they are.
5. Undo: `INSERT INTO resource_candidates SELECT * FROM resource_candidates_dedupe_archive; DROP TABLE resource_candidates_dedupe_archive;`
   or restore the backup from step 1.

## Rollback

Revert the change. No schema or data was migrated, so nothing has to be undone in the database. After a revert the catalog
accepts new revisions of an existing repository as new candidates again.
