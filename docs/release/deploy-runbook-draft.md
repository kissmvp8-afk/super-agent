# Deployment runbook (DRAFT: written, never executed)

**Nothing in this document has been run.** It was written without access to production. Every path below comes from the
repository's example units and handoff inventory and is to be confirmed on the server by the authorized operator. Production stays on
HOLD throughout: this runbook never sets RUN, never changes the cron, never sends anything, and never claims, delivers or reads the
three pending commands. This draft does not close any production gate and does not authorize deployment.

**Deployment target — awaiting user confirmation:** the frozen final `main`
commit after the reviewed PR chain has merged, recorded as a full commit SHA.
No PR head, abbreviated commit, earlier authorization for another commit, or
CI-generated merge commit substitutes for this approval. Record the full
commit SHA, tree SHA, successful final-main CI run, and release artifact
digests before deployment. Until the user confirms this target, deployment
remains blocked.

**Hub boundary:** “no access to `hub.db`” means that the operator and the
deployment/backup/verification/rollback tools do not open, query, copy,
back up, restore, or migrate it. The hub service remains running and unchanged.
This is not a claim that existing services never access the hub database.
Their effective startup arguments and existing database behavior must be
reviewed before deployment; no new or changed hub access or migration is
authorized by this runbook.

## 0. Gates: all must be closed before section 1

| Gate | Closed by | Source |
| --- | --- | --- |
| G1 the reviewed PR chain has merged in order, and the user has confirmed the frozen final `main` as a full commit SHA. No PR head, abbreviated commit, earlier authorization for another commit, or CI-generated merge commit closes this gate. Record that full SHA, its tree SHA, and the successful final-main CI run. This runbook does not fill in the SHA | the user's confirmation of the full commit SHA, together with the merge record. `docs/release/final-report-round4.md` gives a merge order only; it does not name this SHA | user |
| G2 the release artifact is rebuilt from that confirmed full SHA. Two independent builds share `archive_sha256`; `verify` and `smoke` pass. Record the artifact digests with the SHA, tree SHA, and CI run from G1. A release-directory name or a 12-character abbreviation is not this record | `docs/release/build.md`, "Rebuild from the final main", checked out at the confirmed full SHA | operator |
| G3 the actual old weekly execution scheduled for **Monday 2026-11-16 09:00** has completed successfully | Operator evidence correlates the effective cron entry, execution user, server/cron timezone, and scheduled occurrence to the actual executing instance and its audit record. That same instance has terminal success (`status=completed`) and a recorded `finished_at`; no process or descendant belonging to that execution remains, and the confirmed collection lock is free (`flock -n <confirmed collection.lock> true` exits 0). An `already_running` record is a skipped trigger, not completion evidence: trace the actual lock-owning execution and prove its successful completion. A free lock alone is insufficient. | operator |
| G4 provenance gaps closed: the running releases' per-file sha256 lists, the crontab line, and the section 2 configuration baseline | `docs/release/provenance.md`, "Evidence gaps" | operator |
| G5 this switch performs no migration, and current-schema compatibility still holds for every affected shared store. Deferring migration does not waive that compatibility. Startup-migration risks are resolved without operator access to `hub.db` | A catalog dry run, when the catalog is an affected store: `python tools/migrate_resource_catalog.py --db <catalog>` (read-only; creates no file) with `schema_problem` null, `refused_objects` empty, and `invalid` empty. Operator evidence that each confirmed entry point is compatible with the stores it actually opens, including startup `CREATE … IF NOT EXISTS` and, if that entry point constructs `PlanningHubWorker`, the `ALTER TABLE planning_hub_runs ADD COLUMN` in `super_agent/planning_hub_worker.py`. `hub.db` is not opened to produce this evidence | operator |
| G6 the server venv matches `requirements/ci.txt` (`pip list --format=freeze`), or a new venv is built with `--require-hashes` | `tools/build_release.py deps` | operator |
| G7 control is HOLD before, during and after: `python -m super_agent.planning_hold --control-dir <control>` prints `control_state=hold` | the candidate release's own validator, aimed at the confirmed control file. It does not open `hub.db` | operator |
| G8 Hermes' runtime directory and its inbox/intake paths and storage types are known (the repository has placeholders only; do not assume every inbox or intake is SQLite) | operator | operator |

An open gate stops the deployment. A gate cannot be closed by an assumption.

Recheck G3 immediately before entering the approved write-pause window.
Do not infer completion from wall-clock time, an unrelated successful run,
an `already_running` result, or an idle lock alone. Missing or ambiguous
instance correlation keeps G3 open.

### What the weekly code records

`tools/resource_weekly.py` creates `<weekly runtime>/runs/<stamp>.json` only after `fcntl.flock(LOCK_EX|LOCK_NB)` succeeds on `<weekly runtime>/collection.lock`. `started_at` is that `stamp` (`%Y%m%dT%H%M%S%fZ`, UTC). `finished_at` is an ISO-8601 UTC timestamp written for a terminal `status`, and it is removed while `status` is `analyzing`. Terminal values stored in the audit file include `completed`, `failed`, `timed_out`, `discovery_unavailable`, and `analysis_incomplete`. Success is only `status` `completed` with `finished_at` present. `running` is not terminal.

`already_running` is not an audit file. If the non-blocking exclusive lock fails, the function returns `{'status': 'already_running'}` before it creates a run file. The process prints that object and exits 0. In the G3 row, “`already_running` record” means that skipped-trigger result. Trace the execution that owns the lock and use its audit file.

`finished_at` means the weekly function reached its terminal write. The collector child is `tools/collect_resource_candidates.py`, started with `subprocess.run`. This repository defines no process-matching command, so the operator's own evidence must show that the execution and its descendants are gone. The audit file does not do that by itself.

The G3 probe `flock -n <confirmed collection.lock> true` must name the lock file that execution used, and the file must already exist. `flock(1)` creates a missing path. A missing path leaves G3 open; the probe must not be what creates the lock. A free lock alone is still insufficient.

## 1. Release directory and artifact verification

`RELEASE` is only a directory name: `super-agent-` plus the first 12 hexadecimal characters of the user-confirmed full SHA from G1. The short name is not the approval. The artifact digests must be the ones recorded at G2 for that full SHA.

    RELEASE=super-agent-<first 12 hex of the confirmed full SHA>
    install -d -m 0755 /root/workspace/athena-runtime/releases/$RELEASE   # a NEW directory; never reuse or overwrite one
    sha256sum <artifact>.tar.gz                           # must equal archive_sha256 recorded at G2
    python3.12 tools/build_release.py verify --archive <artifact>.tar.gz
    tar -xzf <artifact>.tar.gz --no-same-owner --no-same-permissions -C /root/workspace/athena-runtime/releases/
    (cd /root/workspace/athena-runtime/releases/$RELEASE && sha256sum -c FILES.sha256)

Old release directories are left in place untouched: they are the code rollback. Unpacking a release does not switch a unit and does not back up application data.

## 2. Pre-window preparation: writer inventory and exact configuration baseline

This section does **not** perform the application-data backup. That backup is step 5 of section 4, inside the approved write-pause, and only after the writers below are quiescent and the confirmed weekly collection lock is held.

The operator confirms an inventory before anything is edited. For each entry, record the confirmed unit or entry point, the effective configuration, the runtime and store paths, the lock protocol, and the stop or quiescence evidence.

| Writer/entry point | Required treatment |
| --- | --- |
| Resource-review supervisor and its workers | Stop and verify quiescence before backup |
| Athena-planning and its workers | Stop and verify quiescence before backup |
| Hermes listener and its workers | Stop and verify quiescence before backup |
| Old weekly execution, including descendants | G3 successful completion; prevent overlap using its verified lock protocol |
| Other timer, manual, delivery, recovery, or auxiliary entry points that can write backed-up stores | Identify and prove inactive/blocked under the approved window; otherwise stop deployment |

State these limits in the inventory record:

- HOLD is not a universal write lock. A process that never reads the control file can still write a store.
- A weekly collection lock does not stop unrelated writers. `tools/resource_weekly.py` and `tools/migrate_resource_catalog.py --apply` take `<runtime>/collection.lock` with `fcntl.flock(LOCK_EX|LOCK_NB)`. Planning, the Hermes listener, and the resource-review supervisor do not take that lock in this repository.
- Individually consistent SQLite backups do not establish a cross-store checkpoint. `tools/backup_restore.py` copies each SQLite file with the online backup API, which is consistent for that file alone. This procedure does not treat that as a checkpoint across stores. The checkpoint is the quiescent writer set in section 4.
- Hub and heracles-receiver remain unchanged. If an unchanged active service writes a store in the proposed backup set and consistency cannot be established without exceeding authorization, **block the deployment**. Do not stop hub to work around it.
- Cron remains unchanged. The approved window must avoid the next scheduled weekly run. Abort or reschedule the window rather than letting lock contention silently skip that occurrence (`already_running` would be a skipped trigger, not a successful run).

### Capture the original unit configuration before editing anything

For every unit this deployment will switch, capture the following on the server before any unit file changes:

- `systemctl cat <unit>`.
- `systemctl show <unit>` properties identifying `FragmentPath`, `DropInPaths`, and the relevant effective execution settings (`WorkingDirectory`, `ExecStart`, `Environment`, `User`, `ActiveState`).
- The original fragment and **every existing drop-in**, with source paths, file bytes, ownership and mode, symlink information where applicable, and SHA-256 checksums of the captured configuration content.
- The original relevant effective values, including `WorkingDirectory`, `ExecStart`, and environment settings.
- A change manifest listing each path this deployment will create or modify, whether it existed beforehand, its baseline backup and checksum, and its intended change.

Configuration evidence stays on the server in a protected location. Do not copy environment values or other secret-bearing unit settings into CI or the completion report. The completion report may name units and non-secret paths and say whether the non-secret effective settings matched the manifest.

Use one deployment drop-in per switched unit: `/etc/systemd/system/<unit>.d/90-super-agent-release.conf`. Record whether that exact path already exists. If it exists, preserve its bytes and metadata in the baseline before modifying it. If it does not exist, the manifest records it as absent so rollback can remove only that created file. Do not use `systemctl edit`. That operation creates an untracked drop-in whose path and contents are chosen by the tool.

Do not blindly replace unrelated environment settings when changing `PYTHONPATH`. The drop-in assigns that variable only (`Environment=PYTHONPATH=...` for the confirmed release). It must not contain a bare `Environment=` line, and it must not restate unrelated settings (`HOME`, `PYTHONDONTWRITEBYTECODE`, tokens, or any other variable). For the example units in this repository, `ExecStart` is left unchanged because the release is selected by `WorkingDirectory` and `PYTHONPATH`. If the captured effective `ExecStart` embeds an absolute path to the old release, that path is a separate manifest entry. Do not clear `ExecStart=` unless the manifest records that reset and the full replacement line.

## 3. Unit switch matrix

| Unit | Before | After | Switch? |
| --- | --- | --- | --- |
| athena-planning | `releases/planning-20261106-v4`, `--control-dir … --serve` | `releases/$RELEASE`, same arguments (`--structured-log` optional) | yes: `WorkingDirectory` and `PYTHONPATH` only, and only the settings the section 2 manifest records |
| athena-resource-review supervisor | `resource-review-20261112-pr7-939e873` | `releases/$RELEASE` | yes, only when G5 is closed. This switch still performs no migration. Verify the actual effective configuration and entry point from section 2, and keep evidence of HOLD and of no claim and no send from that configuration. `runtimes/resource_review/test_control_dir_option.py` is supporting evidence: in this repository a production parse with no `--control-dir` leaves the control directory unset and the run, send, and listen gates false. It is not proof of the server's configuration. The example unit passes `--hub-db`; review that effective argument under the hub boundary. No new or changed hub access is authorized |
| hermes listener | `hermes-29b2e1e-20261112` | `releases/$RELEASE` | yes, only after G8. `listen` records verified events as pending, as before. Inbox and intake storage types are whatever G8 confirmed |
| hermes deliver-once / recover-delivery | (whatever runs them today: unknown) | **not run**. In the new code they are held under every control state (`HANDOFF_RUN_PROTOCOL = False`) | no |
| athena-hub, heracles-receiver | unchanged | unchanged | no. Do not stop hub to make a backup consistent |
| cron weekly (old `resource_weekly.py`) | unchanged | **unchanged**: this runbook does not touch the crontab. The window avoids the next scheduled occurrence | no |

The catalog migration is **not** part of the switch. Deferring it does not waive G5. If a migration is wanted later, it is its own change: G5, a backup taken under the section 4 writer barrier, the review supervisor stopped, `migrate --apply --collection-lock <confirmed collection.lock>`, then start. That later change is not authorized here, and it still must not open `hub.db`.

## 4. Approved write-pause window: stop, checkpoint, back up, switch, start

The backup commands in step 5 run only while the verified weekly lock and the writer barrier are held. They are not run from section 2.

1. Verify all gates and explicit approval for the short write-pause window. Reconfirm G3, HOLD, the next weekly schedule, the writer inventory, and the configuration baseline. The window must finish before the next scheduled weekly occurrence. If it cannot, abort or reschedule. Do not let lock contention skip that occurrence.
2. Stop resource-review, then the Hermes listener, then planning. For each unit, `systemctl stop <unit>`, then `systemctl show -p ActiveState,SubState,MainPID,NRestarts,ControlGroup <unit>`. `ActiveState=inactive` is required and is not enough. Confirm that no writer process or child of that unit remains, including workers the supervisor or listener started. This repository defines no process-matching command; `ActiveState` alone does not close this step.
3. Acquire the confirmed weekly collection lock exclusively and non-blockingly. The file is the one `tools/resource_weekly.py` opens and locks with `fcntl.flock(LOCK_EX|LOCK_NB)`. It must already exist. A failed acquisition blocks the procedure; investigate and re-establish G3. Never kill a running weekly to obtain the lock. Hold the lock in this same shell until step 8 releases it:

       LOCK=<confirmed collection.lock>
       test -f "$LOCK"
       exec 9<"$LOCK"
       flock --exclusive --nonblock 9

4. With all affected writers quiescent, establish the quiet checkpoint in section 5. Record only the state-grouped counts and aggregate counters defined there. Record the control-file checksum (`sha256sum <confirmed control.json>`). Do not create the new control-protocol lock. Its path is `<parent>/.<control-directory name>.control.lock` (`super_agent/control_lock.py`). Consumers require an existing regular file owned by the user and mode 0600, and they do not create it. This procedure must not create it either.
5. **Only now perform the application-data backup**, inside the approved pause. Keep the writer barrier and the weekly lock in force across checkpoint capture, the complete backup, and backup verification. The destination is a new empty directory, private to the operator (the tool requires mode 0700, owned by the invoking user, and writes `BACKUP-DESTINATION` only into an empty directory). `backup` then prunes that destination with its default `--keep-days` 14 and `--keep-min` 3, so the destination must not be an existing backup collection unless the operator has accepted that prune.

       python3.12 tools/backup_restore.py backup \
         --config <confirmed-window-whitelist.json> \
         --dest <new-empty-backup-directory>

       python3.12 tools/backup_restore.py verify --set <new-backup-set>

   These commands are the tool's real `backup --config --dest` and `verify --set` interfaces. Do not add flags the tool does not implement.

   `<confirmed-window-whitelist.json>` contains only confirmed, authorized affected stores and required files or directories. It excludes `hub.db` under every label. `tools/backup_restore.py` does not reject that path: `load_config` checks names and absolute paths only, and the tool's own tests back up a synthetic database named `hub.db`. Exclusion is the confirmed whitelist, reviewed before the command runs. Hermes paths and storage types are those G8 established; do not assume every inbox or intake is SQLite because this repository's Hermes code expects `command-inbox.sqlite` and `planning-intake.sqlite` inside a runtime directory. Database backups stay on the server. Unconfirmed placeholders are left out. The section 2 configuration baseline stays where it was captured. Do not rely on the backup tool to reconstruct systemd configuration.

   `deploy/backup.example.json` is a corrected template of the same schema: it has no hub entry and no `hub.db` path. It is still only a template, not the approved window-specific manifest. Its paths are placeholders until the operator confirms them.
6. Verify the backup set (the `verify` command above must succeed) and verify that the control-file checksum is unchanged. A failed or incomplete backup prohibits the switch. Leave the units stopped.
7. Apply only the recorded deployment-specific unit changes, using the named drop-in from section 2 and no other path. Run `systemctl daemon-reload`. Inspect `systemctl show -p FragmentPath,DropInPaths,WorkingDirectory,ExecStart,Environment <unit>` and confirm the intended release is selected and every setting the manifest did not change is intact, including environment variables other than `PYTHONPATH`. Do this comparison on the server. Do not put environment values into CI or the completion report.
8. Release the collection lock before starting any unit, then start planning, then the Hermes listener, then resource-review, validating each with section 5 before starting the next. The safe release point is here: after step 7 has succeeded and before any `systemctl start`. End the `flock` holder so the kernel drops `LOCK_EX` when the descriptor closes, which is the same release the weekly gets when its `with` block ends. Do not delete the lock file. Do not hold the lock while waiting for a service start. If a unit's effective command requires this lock, stop the procedure instead of starting that unit with the lock held.

       flock --unlock 9
       exec 9<&-

9. Complete the section 5 checks and record the end of the approved window. Keep HOLD throughout. Reconfirm that the next weekly occurrence was not skipped by this lock.

## 5. Verification (after each start in section 4)

Apply these checks to each unit before the next `systemctl start`:

* `systemctl show -p ActiveState,SubState,NRestarts <unit>`: active and running, `NRestarts` 0 for 5 minutes.
* `python3.12 tools/check_services.py` (read-only): the unit is OK. This check does not open `hub.db`.
* athena-planning: its status file reports HOLD. `planning_hold --control-dir <control>` prints `control_state=hold`.
* Logs (`tools/log_query.py`, `journalctl -u <unit>`) are supporting evidence only. The repository's Hermes service can emit `service_error`, `delivery_item`, `delivery_done`, `recovery_item`, and `recovery_done`. Silence in those logs is not acceptance.
* The control-file checksum is still the value recorded at the section 4 quiet checkpoint.

### Pending-state acceptance without reading real commands

At the quiet checkpoint, record only state-grouped counts from the confirmed
authorized inbox/intake stores, together with reliable aggregate counters
for claim, delivery, recovery, send, and accepted intake. Never select,
record, or export the three real command IDs or their payloads.

Take comparable checkpoint measurements after startup and during observation.
Use an established quiet interval and a consistent read snapshot for each
state aggregation. Do not query `hub.db`.

Acceptance requires:
- no claim, delivery, recovery, or send activity during the measured interval;
- no unexplained departure from pending or transition to an executing,
  delivered, or recovered state;
- state-count changes reconciled with accepted intake using the confirmed
  state model and counters.

A listener may legitimately add new pending events after restart. Such an
increase is not, by itself, a rollback condition. Conversely, an unchanged
total is not proof that no command was claimed.

Use existing supported counters or redacted aggregate evidence; do not rely
on log silence alone. If reliable measurements, quiet checkpoints, or the
required reconciliation are unavailable, acceptance remains unproven:
do not authorize deployment or declare success.

The repository does not define a production monitoring interface for these counters. `super_agent/command_inbox.py` documents inbox states `pending`, `claimed`, `accepted`, and `uncertain`. That is repository evidence about this tree, not a query to run on the server and not a counter schema. The operator confirms the stores, the state model, and any supported counters. Where those measurements do not exist, acceptance stays unproven. Do not invent a query that reads command rows.

## 6. Failure criteria, which trigger an immediate rollback (section 7)

Any of these, judged with the section 5 acceptance specification:

* a unit does not reach active, or restarts;
* `control_state` is anything but `hold`;
* prohibited activity: any claim, delivery, recovery, or send during the measured interval;
* an unexplained departure from pending, or a transition to an executing, delivered, or recovered state that the confirmed counters do not reconcile with accepted intake;
* required acceptance evidence cannot be established (no reliable measurement, no quiet checkpoint, or no reconciliation);
* a changed control document, or a catalog dry run that differs from the G5 record;
* an integrity error;
* the weekly reports an error on its next run (watched, not triggered).

A change in a state total, by itself, is not a rollback trigger. A listener may add pending events after restart. Do not automatically restore inbox data to compensate for an increase caused by legitimate intake. An unchanged total is not success.

## 7. Rollback

Code rollback restores the section 2 baseline. It does not delete unrelated configuration, and it does not reset a unit by discarding every drop-in.

1. Maintain HOLD. Stop the switched writers in the section 4 stop order (resource-review, then the Hermes listener, then planning) and confirm quiescence the same way as section 4 step 2.
2. Check the change manifest for unexpected intervening edits. If any captured path changed after the baseline in a way the manifest did not record, stop automatic rollback and require operator reconciliation.
3. For each deployment-created file, remove **only that exact file**, and only when the manifest proves it was absent originally. The usual case is `/etc/systemd/system/<unit>.d/90-super-agent-release.conf` when section 2 recorded that path as absent.
4. For each deployment-modified file, restore the captured original bytes and metadata (ownership, mode, and symlink information where the baseline recorded them).
5. Leave all unrelated fragments, drop-ins, and directories untouched. Do not remove a drop-in directory just because this deployment added a file to it.
6. Run `systemctl daemon-reload`.
7. Verify the restored configuration against the baseline before restarting: file checksums and required metadata match, pre-existing drop-ins are present and unchanged, and the deployment-only override is absent. Compare the relevant `systemctl show` settings with the baseline on the server, without copying environment secrets into the completion report.
8. Restart in the section 4 start order (planning, then the Hermes listener, then resource-review), validating each before the next, and perform the rollback acceptance below.

Rollback is accepted only when original configuration file checksums and
required metadata match the baseline, all pre-existing drop-ins remain
present and unchanged, deployment-only overrides are absent, and the
relevant effective unit settings select the original releases and arguments.

The restored units must remain active without unexpected restarts for the
documented observation period. HOLD and the original control checksum must
be preserved; prohibited-activity counters must show no claim, delivery,
recovery, or send activity; state aggregates must reconcile under the
checkpoint rules. Hub and cron remain untouched.

**Data.** A normal code rollback does not restore stores. This switch writes no schema: catalog compatibility evidence is the synthetic result in `docs/release/storage-compatibility.md` (no start-up migration of the catalog). That rationale covers a code rollback only. It does not waive G5, and it does not authorize putting backup bytes back.

Any exceptional data restore is a separate authorization. Perform it with all affected writers stopped, including the confirmed weekly lock held the way section 4 holds it, and release that lock before any start that would need it. Use the tool's restore and verify interfaces. `restore` verifies the set and writes only into a new empty directory; it never overwrites a live path:

    python3.12 tools/backup_restore.py verify --set <authorized-set>
    python3.12 tools/backup_restore.py restore --set <authorized-set> --target <new-empty-directory>

Putting a restored file in place remains a manual step with the writers still stopped. Account for intake accepted after the backup. Never automatically overwrite newer valid events. Never restore `hub.db`. Do not restore inbox data merely because a pending total increased.

Rollback keeps HOLD and never touches the cron or the three pending commands' contents.

## 8. Not in this runbook (on purpose)

No RUN document, no code gate change, no crontab change, no send, no retry of any delivery, nothing done with the three pending commands, no copy of any database or credential off the server. “No access to `hub.db`” is the hub boundary at the top of this document: the tools and the operator do not open it, and hub itself is not stopped. Nothing here closes a production gate or authorizes deployment. Deployment stays blocked until the user confirms the frozen final `main` full SHA.
