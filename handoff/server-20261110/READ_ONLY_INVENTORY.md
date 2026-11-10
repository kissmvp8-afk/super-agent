# Scoped server inventory, 2026-11-10

## Scope and evidence

Observed through the existing Aliyun Workbench access to the authorized US4c16g
instance. The user explicitly permitted root read-only inspection after an earlier
non-root restriction. No services, permissions, credentials or runtime files were
changed. No database/schema/row content, logs, environments or secrets were read.
The original b74f166 inventory script was reviewed but NOT executed.

Source inspection was limited to named release directories and regular
`.py`, `.mjs`, `.ts` files under 2 MB. Symlinks and directories named .git,
venv, .venv, __pycache__, state, hub, quarantine were skipped. Names containing
secret, credential, token, pairing or config were excluded. Only code hashes,
relative paths and counts were returned. This is a partial allowlisted inventory,
not a complete repository manifest or proof of the bytes loaded in process memory.

## Current service evidence

All three services were active/running with NRestarts=0:

| Service | PID | User | Working directory |
| --- | --- | --- | --- |
| athena-hub.service | 96278 | root | /root/workspace/athena-runtime |
| athena-planning.service | 30712 | root | /root/workspace/athena-runtime/releases/planning-20261106-v4 |
| heracles-receiver.service | 50744 | root | /root/workspace/heracles-runtime/releases/receiver-v4-receipts |

The installed-unit listing showed those three enabled units, and no matching
resource/Hermes unit. This does not exclude non-systemd processes or differently
named units. Hermes live process health was not inspected in this scoped pass.

Observed listener: 127.0.0.1:3350. Other sockets were not reported.

## Observed startup arguments (reference only; do not launch duplicates)

Hub:

    /root/workspace/athena-runtime/toolchain/node-v24.22.2-linux-x64/bin/node /root/workspace/athena-runtime/hub-only.mjs

Planning:

    /root/workspace/super-agent-runtime/venv/bin/python -m super_agent.athena_planning_entry --control-dir /root/workspace/athena-runtime/control --serve

Heracles:

    /root/workspace/super-agent-runtime/venv/bin/python /root/workspace/heracles-runtime/releases/receiver-v4-receipts/service.py

These were extracted from systemctl ExecStart by a whitelist; unknown arguments
would be redacted. No Environment or EnvironmentFiles contents were requested.
The current control policy was not opened; HOLD is prior evidence, not newly
revalidated policy content.

## Directory metadata

- /root/workspace/heracles-runtime/quarantine: mode0700, uid0. No contents read.
- /root/workspace/athena-runtime/resource-reviews: absent. The local queue
  controller uses this path, so no deployed instance of that layout was found.
- receiver-v3 still exists, alongside the currently running receiver-v4-receipts.
- planning-20261107-preflight-v1, resource-review-20261109-v1 and
  resource-catalog/releases/20261109-v2 all exist.

## Source comparison with local candidates

Hashes compare server bytes to explicitly supplied local source hashes. Missing
means the chosen local path mapping had no matching path, not that the source
cannot exist in another local directory. No version equivalence is inferred.

| Server release | Code files considered | Same | Changed | Local mapping missing |
| --- | ---: | ---: | ---: | ---: |
| planning-20261107-preflight-v1 | 46 | 36 | 1 | 9 |
| resource-review-20261109-v1 | 50 | 41 | 4 | 5 |
| receiver-v4-receipts | 19 | 14 | 0 | 5 |
| resource-catalog/releases/20261109-v2 | 18 | 10 | 4 | 4 |

Local mappings:

- preflight: runtime-preflight-card-integration
- review: athena-option-review, with resource_prepare root modules flattened
- Heracles: asset-receipt-candidate
- catalog: super-agent-current

Changed:

- preflight: super_agent/athena_active_runtime.py
- review: resource_decision_bridge.py, resource_lark_sender.py,
  resource_one_card_review.py, test_resource_production.py
- catalog: super_agent/resource_analysis.py, super_agent/resource_discovery.py,
  tests/test_resource_analysis.py, tests/test_resource_weekly.py

Missing from chosen local mappings:

- preflight: preflight_validation/tests/{__init__,test_action_preflight,
  test_github_search,test_knowledge,test_modules,test_planning_workbench,
  test_preflight_entrypoints}.py; super_agent/athena_planning_entry.py;
  super_agent/athena_service.py
- review: deploy/isolated-hub-contract.mjs, deploy/isolated_hub_driver.py,
  deploy/production_binding_driver.py, deploy/real_one_card_test.py,
  super_agent/resource_catalog.py
- Heracles: vendor/super_agent/{__init__,asset_quarantine,command_inbox,
  first_module,task_asset_requests}.py
- catalog: tools/{collect_resource_candidates,export_resource_index,
  resource_catalog,resource_weekly}.py

## Repository evidence

Main verified through the GitHub connector on 2026-11-10:
https://github.com/kissmvp8-afk/super-agent/commit/4b08870211ebeec2a8897d4c00aa476b71c23689

Approved resource index:
https://github.com/kissmvp8-afk/open-source-resource-library/commit/18cbd69433b375fbf1a4d2687c19356973cf82d5

Reviewed inventory proposal:
https://github.com/kissmvp8-afk/super-agent/commit/b74f1661e9508a377eb60748d43c307178b81f01

## Original inventory review

Do not run server_inventory.py unchanged across runtime roots. Its argument
redaction can preserve short positional credentials; source suffixes bypass the
sensitive-name rule; ordinary logs/configuration can be read for hashing; it
collects broad process arguments, timers and listeners. Use explicit file and
service allowlists, no database mode, no environment or generic log collection.
compare_inventory.py only reads Git objects, but its nearest-ref result is a
heuristic, not proof of runtime identity.

## Handoff limitations

No source content was uploaded. Local source must not be labelled a verified
server snapshot where hashes differ. Next reconcile the listed deltas and path
mappings, inspect source for embedded identifiers/secrets, then publish only
reviewed code/tests and sanitized documentation to the requested new branch.
Exclude databases, logs, environment/config files, pairing records, raw callback
receipts and uploaded assets. Do not overwrite production or historical ledgers.

## Completed source reconciliation

The initial mapping gaps above were resolved against additional existing local
candidates. 123 files matched server SHA-256 exactly; 10 remaining files were
retrieved from the explicitly named server source paths after an in-process
sensitive-pattern screen and independently checked against observed SHA-256.
All 133 allowlisted files now match the server snapshot. See source_sha256.json.
No runtime records or credentials are included. This supersedes the earlier
statement that no source content had been retrieved.

The recovered Heracles snapshot passed 61 offline tests; catalog v2 passed 32
offline tests. No live calls, model calls or service changes were made by these
tests. The separately included queue candidate remains LOCAL/UNDEPLOYED.
