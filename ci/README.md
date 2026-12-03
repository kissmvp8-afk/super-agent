# CI

`.github/workflows/ci.yml` runs on every pull request targeting `main` and on pushes to `main`. It needs no secrets and
has read-only repository permission.

- Python dependencies come from `requirements/ci.txt`, a hash-pinned lock generated from `requirements/ci.in`, and are
  installed with `pip install --require-hashes`. Regenerate it with
  `pip-compile --generate-hashes --allow-unsafe --strip-extras --no-header --output-file requirements/ci.txt requirements/ci.in`
  on the Python version CI uses.
- Node 24 is installed because the upstream hub fixture test (`tests/upstream_hub_answer_provenance.mjs`, run from
  `tests/test_upstream_hub_provenance_patch.py`) needs `node:sqlite`.
- `tools/run_ci_tests.py` runs the whole suite, prints every skipped test with its reason (also in the job summary) and
  fails on a failure, an error, an unlisted skip, or a listed skip that no longer happens.
- `ci/expected_skips.json` is the list of skips that are known and accepted. Removing a skip means removing its entry.

CI shows only what ran on GitHub's runners. It says nothing about a deployed system.

## Pinned actions

Every `uses:` line names a full commit SHA with the version in a comment, so a moved tag cannot change what runs.
The SHAs were resolved with `git ls-remote --tags` on the public repositories and match these release tags:
`actions/checkout` v4.4.0, `actions/setup-python` v5.6.0, `actions/setup-node` v4.4.0.
`tests/test_run_ci_tests.py` fails if a workflow step uses an action that is not pinned to a 40-character SHA.
To update one: resolve the new release tag to its commit, change SHA and comment together, and let CI run.
GitHub reports these three majors as running on Node 20 and being forced onto Node 24; moving to the newer majors
(checkout v5/v6, setup-python v6, setup-node v5/v6) removes that warning and is a separate, reviewable change.
