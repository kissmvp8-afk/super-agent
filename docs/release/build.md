# Release build (integration candidate)

`tools/build_release.py` turns one git commit into a release archive. It verifies the archive, smoke-tests it offline and checks the
hash-pinned dependency install. It deploys nothing.

An archive built from `release/deploy-readiness` (or from any open PR) is an **integration candidate**, not a merged official
artifact. The release to deploy must be rebuilt from the final `main` after the PRs are merged (below), and its archive sha256 must
be recorded again.

## Commands

    python tools/build_release.py build  --ref <commit> --output <new dir>
    python tools/build_release.py verify --archive <dir>/super-agent-<commit12>.tar.gz
    python tools/build_release.py smoke  --archive <dir>/super-agent-<commit12>.tar.gz [--python <python3.12>]
    python tools/build_release.py deps   --python <python3.12>

| Step | Needs network | What it proves |
| --- | --- | --- |
| `deps` | the package index only | `requirements/ci.txt` installs with `--require-hashes --no-deps` into a new venv on Python 3.12, and `pip check` finds no broken requirement. Every direct and indirect dependency is pinned with hashes; the lock is generated from `requirements/ci.in`. |
| `build` | no | three new files, never overwriting: `super-agent-<commit12>.tar.gz`, `.files.sha256` (per file, `sha256sum -c` form) and `.release.json` (archive and tar sha256, commit, tree, file count, build command, CI run link) |
| `verify` | no | inside the archive, `RELEASE.json` (commit, tree, every file's sha256 and size) and `FILES.sha256` agree with the contents. Nothing is missing, extra or changed, nothing sensitive is in it, and the archive matches its sidecar. |
| `smoke` | no (refused) | in a temporary directory, with every non-local socket refused and a temporary HOME: Python 3.12; all `super_agent` modules import; `--help` of the entry points and tools; a missing control directory is classified `invalid` (exit 1); a Hermes `deliver-once` with `--enable-delivery` against it is held and creates no file (the smoke test never writes a control document); `import_graph --check` passes on the shipped tree |

## What is in the archive

The committed files of the commit, read from git objects (never the working tree), under `README.md`, `super_agent/`, `runtimes/`,
`tools/`, `deploy/`, `docs/`, `knowledge/`, `config/`, `patches/`, `integrations/`, `requirements/` and `ci/`. Left out:
* `tests/`, `archive/`, `.github/` and every `test_*.py`;
* the three test harness tools that import `tests/` (`run_ci_tests.py`, `run_preflight_regressions.py`, `verify_protected_runtime.py`).

The build **refuses** (rather than drops) any selected path that looks like data, state or a secret:
* SQLite databases and their `-wal` / `-shm` / `-journal` files, and `hub.db`;
* `control.json`, `*.lock`, `*.log`;
* keys and certificates, `.env` files, receipts;
* Hermes' secret and runtime configuration, the owner pairing file;
* anything in `knowledge/customer-data/` except its README, schema and `.gitignore`.

It also refuses symlinks and submodules. Markdown documentation may *name* such files.

Determinism: entries are sorted, with owner 0:0, mode 0644 (0755 for executables) and mtime set to the commit time. USTAR format;
gzip with no name and time 0. The same commit gives byte-identical archives (tested). The tar's own sha256 is recorded as well, in
case another zlib compresses differently.

## CI

The `release-candidate` job in `.github/workflows/ci.yml` runs after `tests` (actions pinned by commit SHA). It runs, in order:
1. `deps`;
2. the locked install for the smoke test;
3. `build --ref HEAD` (with the run link);
4. `verify`;
5. `smoke`;
6. upload of `release/` as the artifact `release-candidate` (30 days).

On a pull request, `HEAD` is GitHub's merge commit of the PR into its base, and the sidecar records exactly that commit and tree.

## Rebuild from the final main (required before any deployment)

After the PR stack is merged, in a clean clone:

    git fetch origin main && git checkout --detach origin/main
    git status --porcelain            # must print nothing
    python3.12 tools/build_release.py deps --python python3.12
    python3.12 tools/build_release.py build --ref "$(git rev-parse HEAD)" --output ../release-"$(git rev-parse --short=12 HEAD)"
    python3.12 tools/build_release.py verify --archive ../release-*/super-agent-*.tar.gz
    python3.12 tools/build_release.py smoke  --archive ../release-*/super-agent-*.tar.gz

Two independent builds of the same commit must produce the same `archive_sha256`. Record it, the commit and the tree in the deployment
record (`docs/release/deploy-runbook-draft.md`, gate G2).
