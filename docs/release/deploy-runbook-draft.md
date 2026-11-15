# Deployment runbook (DRAFT: written, never executed)

**Nothing in this document has been run.** It was written without access to production. Every path below comes from the
repository's example units and handoff inventory and is to be confirmed on the server by the authorized operator. Production stays on
HOLD throughout: this runbook never sets RUN, never changes the cron, never sends anything, and never claims, delivers or reads the
three pending commands.

## 0. Gates: all must be closed before step 1

| Gate | Closed by | Source |
| --- | --- | --- |
| G1 PR stack merged in order, CI green on `main` | the merge record (`docs/release/final-report-round4.md`, merge order) | repository |
| G2 artifact rebuilt from the final `main`, two independent builds with the same `archive_sha256`, `verify` and `smoke` pass | `docs/release/build.md`, "Rebuild from the final main" | operator |
| G3 the old weekly run of **Monday 2026-11-16 09:00** has finished | the weekly's own audit record `<weekly runtime>/runs/<stamp>.json` with `finished_at` set and `status` `completed` or `already_running`, and `collection.lock` free (`flock -n <weekly runtime>/collection.lock true` exits 0). The server's timezone (`timedatectl`, and the cron daemon's `TZ`) is confirmed by the operator: 09:00 in which zone is **unverified** | operator |
| G4 provenance gaps closed: the running releases' per-file sha256 lists, the crontab line, `systemctl cat` of each unit | `docs/release/provenance.md`, "Evidence gaps" | operator |
| G5 the production catalog's migration dry run is clean (`schema_problem` null, `refused_objects` empty, `invalid` empty), or the migration is deferred | `python tools/migrate_resource_catalog.py --db <catalog>` (read-only; creates no file) | operator |
| G6 the server venv matches `requirements/ci.txt` (`pip list --format=freeze`), or a new venv is built with `--require-hashes` | `tools/build_release.py deps` | operator |
| G7 control is HOLD before, during and after: `python -m super_agent.planning_hold --control-dir <control>` prints `control_state=hold` | the candidate release's own validator | operator |
| G8 Hermes' runtime directory and its inbox/intake paths are known (the repository has placeholders only) | operator | operator |

An open gate stops the deployment. A gate cannot be closed by an assumption.

## 1. Release directory and artifact verification

    RELEASE=super-agent-<commit12>                        # from G2
    install -d -m 0755 /root/workspace/athena-runtime/releases/$RELEASE   # a NEW directory; never reuse or overwrite one
    sha256sum <artifact>.tar.gz                           # must equal archive_sha256 recorded at G2
    python3.12 tools/build_release.py verify --archive <artifact>.tar.gz
    tar -xzf <artifact>.tar.gz --no-same-owner --no-same-permissions -C /root/workspace/athena-runtime/releases/
    (cd /root/workspace/athena-runtime/releases/$RELEASE && sha256sum -c FILES.sha256)

Old release directories are left in place untouched: they are the code rollback.

## 2. Backup (whitelist only, consistent, before anything stops)

Do **not** use `deploy/backup.example.json` for this window: it lists `hub.db`, which this deployment never opens. Use a whitelist
config with exactly these entries, and confirm every path at G4/G8:

    {"sqlite":      {"resource-catalog": "<weekly runtime>/catalog.sqlite"},
     "files":       {"athena-control":   "/root/workspace/athena-runtime/control/control.json",
                     "unit-planning":    "/etc/systemd/system/athena-planning.service",
                     "unit-review":      "/etc/systemd/system/athena-resource-review.service",
                     "unit-hermes":      "<hermes unit file>"},
     "directories": {"release-planning": "/root/workspace/athena-runtime/releases/planning-20261106-v4",
                     "release-review":   "<resource-review release dir>",
                     "release-hermes":   "<hermes release dir>"}}

Lock protocol:
* **Catalog:** hold the weekly's lock for the whole backup, so no collection runs during it. SQLite's online backup is consistent
  anyway; the lock makes the copy a state the weekly also saw complete:

      flock --exclusive --nonblock <weekly runtime>/collection.lock \
        python3.12 tools/backup_restore.py backup --config <whitelist.json> --dest <new empty backup dir>
      python3.12 tools/backup_restore.py verify --set <the new set>

  If `flock` fails, the weekly is running. Stop here, and go back to G3.
* **Control document:** it is only read. The new control lock (`<parent>/.control.control.lock`) belongs to the new protocol and
  must not be created by hand (a lock file created by `flock(1)` would not be 0600 and the new code would refuse it). Record
  `sha256sum control.json` before the backup and compare it after. Any difference stops the deployment.
* **Hermes inbox/intake:** not in the whitelist until G8 gives their paths. Then add them as `sqlite` entries. They are read-only
  copies on the same machine. Never read their rows, and never copy them off the server or into CI.

Save the old unit configuration verbatim as well (it is also in the backup): `systemctl cat <unit> > <backup dir>/<unit>.before`.

## 3. Unit switch matrix

| Unit | Before | After | Switch? |
| --- | --- | --- | --- |
| athena-planning | `releases/planning-20261106-v4`, `--control-dir … --serve` | `releases/$RELEASE`, same arguments (`--structured-log` optional) | yes: `WorkingDirectory` and `PYTHONPATH` only |
| athena-resource-review supervisor | `resource-review-20261112-pr7-939e873` | `releases/$RELEASE` | yes, only if G5 is clean or the migration is deferred. In production its control directory is `None`, so it claims and sends nothing (`runtimes/resource_review/test_control_dir_option.py`) |
| hermes listener | `hermes-29b2e1e-20261112` | `releases/$RELEASE` | yes, only after G8. `listen` records verified events as pending, as before |
| hermes deliver-once / recover-delivery | (whatever runs them today: unknown) | **not run**. In the new code they are held under every control state (`HANDOFF_RUN_PROTOCOL = False`) | no |
| athena-hub, heracles-receiver | unchanged | unchanged | no |
| cron weekly (old `resource_weekly.py`) | unchanged | **unchanged**: this runbook does not touch the crontab | no |

The catalog migration is **not** part of the switch. If it is wanted later, it is its own change: G5, backup, stop the review
supervisor, `migrate --apply --collection-lock <weekly runtime>/collection.lock`, start.

## 4. Stop and start order

1. Confirm G3 again (the weekly is not running) and G7 (HOLD).
2. Stop, in this order: resource-review supervisor, then the Hermes listener, then athena-planning. Each one is
   `systemctl stop <unit>`; then `systemctl show -p ActiveState,SubState <unit>` must report inactive.
3. Point each switched unit at `releases/$RELEASE`, with a drop-in `systemctl edit <unit>` (`WorkingDirectory=`, `Environment=PYTHONPATH=`).
   Do not edit the unit files in place. `systemctl daemon-reload`.
4. Start in reverse: athena-planning, the Hermes listener, then the resource-review supervisor, one at a time, verifying each (5)
   before the next.

## 5. Verification (after each start)

* `systemctl show -p ActiveState,SubState,NRestarts <unit>`: active and running, `NRestarts` 0 for 5 minutes.
* `python3.12 tools/check_services.py` (read-only): the unit is OK.
* athena-planning: its status file reports HOLD. `planning_hold --control-dir <control>` prints `control_state=hold`.
* Logs (`tools/log_query.py`, `journalctl -u <unit>`): no `service_error`. No `delivery_item`, `delivery_done` or `recovery_item`
  at all, and no send event.
* The three pending commands: their **count** in the inbox is unchanged. Count rows by state only
  (`SELECT state, count(*) … GROUP BY state`); never select them or their content.
* `sha256sum control.json` is still the value recorded at step 2.

## 6. Failure criteria, which trigger an immediate rollback (7)

Any of these:
* a unit does not reach active, or restarts;
* `control_state` is anything but `hold`;
* any delivery, recovery, claim or send event;
* any change in the pending count;
* a changed control document or catalog schema (`migrate --db` dry run differs from G5);
* an integrity error;
* the weekly reports an error on its next run (watched, not triggered).

## 7. Rollback

* **Code:** remove the drop-ins (`systemctl revert <unit>` restores the unit file saved in step 2), `daemon-reload`, and restart in
  the order of step 4. The old release directories were never touched.
* **Data:** this switch writes no schema (no start-up migration: `docs/release/storage-compatibility.md`), so nothing needs undoing
  for the old code. That compatibility is verified, with synthetic data, for the catalog and the old weekly. If a store must be
  rolled back anyway: stop its writers, then `tools/backup_restore.py restore --set <set> --target <new empty dir>`, then
  `verify`, then swap the restored file in with the writers still stopped. Restore never overwrites in place.
* Rollback keeps HOLD and never touches the cron or the pending commands.

## 8. Not in this runbook (on purpose)

No RUN document, no code gate change, no crontab change, no send, no retry of any delivery, nothing done with the three pending
commands, no access to `hub.db`, no copy of any database or credential off the server.
