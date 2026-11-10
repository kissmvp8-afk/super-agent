# Server source handoff, 2026-11-10

Read READ_ONLY_INVENTORY.md first. This branch adds a review snapshot, not a
production upgrade. No root-level application source is replaced.

## Verified server bytes

- sources/preflight: planning-20261107-preflight-v1 (46 source/test files)
- sources/review: resource-review-20261109-v1 (50 source/test files)
- sources/heracles: running receiver-v4-receipts (19 source/test files)
- sources/catalog: resource-catalog/releases/20261109-v2 (18 source/test files)

source_sha256.json binds each included path to its observed server bytes.
Configuration, credentials, database files, logs, pairing records, callback
receipts and user assets are deliberately absent. Code that implements receipt
validation is source code, not a captured user receipt. Synthetic security tests
contain intentionally fake strings. No real credentials were found by the
pattern/literal review. This is not a general secret-scanner guarantee.

## Local work, NOT deployed

candidates/resource-review-queue contains the newer concise two-field card and
serial supervisor candidate, including its tests. It differs from the historical
verified review release. It must not replace production without dependency,
recovery and unique-listener checks. Local tests previously passed 27 cases.

## Important omissions

This is an allowlisted code snapshot, NOT a full runnable server backup. The
running planning-v4 code and hub-only.mjs are documented by current startup
metadata but are not separately snapshotted here; their existing source must be
reconciled before any upgrade. receiver-v3 is superseded by the observed v4 and
is not copied. Hermes process/source was not inspected in this scoped pass.
Dependencies, Node toolchain, SDK environment, manifests with runtime details,
configuration and databases are intentionally not transferred. Files whose names
contain secret/credential/token/pairing/config were excluded, even if code.
Do not fill those gaps with invented configuration or new credentials.

## Offline validation performed

From this directory, with existing dependencies available:

    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=sources/heracles:sources/heracles/vendor python -m unittest discover -s sources/heracles -p 'test_*.py' -q
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=sources/catalog python -m unittest discover -s sources/catalog/tests -q

Results: Heracles 61 passed; catalog 32 passed. Production health, restart safety,
model output and actual user delivery are separate checks. Do not run historical
one-card drivers: they refer to the already decided historical test candidate.

## Continue implementation

1. Compare snapshots with the protected-runtime branch, preserving all audit DBs.
2. Complete queue partial-commit recovery using existing trusted evidence.
3. Validate a single consumer and no resend of unknown outcomes before rollout.
4. Confirm discovery cadence and short analysis completion before enabling sends.
5. Connect real task planning without treating smoke-test clicks as development authorization.

Do not install/login Claude or Codex on the server, change model settings,
modify live services, expand permissions, or merge this snapshot automatically.
