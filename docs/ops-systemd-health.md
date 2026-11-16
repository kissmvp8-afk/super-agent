# Five services: restart policy, health check and verification plan (stage 5)

**Files only. Nothing here is installed, enabled, started or deployed by this repository.** Units in `deploy/systemd/` (four new)
and `deploy/athena-resource-review.service` (existing; restart limits added). Health check: `tools/check_services.py`.

## 1. Services and what is verified about them

| Service | Unit | Program | Health probe | Verified from |
| --- | --- | --- | --- | --- |
| athena-hub | `athena-hub.service` | pinned upstream kernel on 127.0.0.1:3350 | `GET /healthz` = 200 | the planning entry's own probe; **start script `hub-only.mjs` is not in the repo: placeholder** |
| athena-planning | `athena-planning.service` | `python -m super_agent.athena_planning_entry --control-dir … --serve` (HOLD) | `status.json` ≤ 120 s old and `mode: hold`; `supervisor.lock` held | repo code |
| hermes-listener | `hermes-listener.service` | `python -m super_agent.hermes_service listen --runtime-dir … --enable-listener` | systemd state | repo code; **runtime directory on the server not verified: placeholder** |
| heracles-receiver | `heracles-receiver.service` | `runtimes/heracles/service.py` (receiver-v4) | `listener.lock` held | repo code (root only, fixed host name) |
| resource-review | `athena-resource-review.service` | `resource_review_supervisor.py --enabled` | `resource-reviews/supervisor.lock` held | existing example unit |

Placeholders (`RELEASE`, `NODE`, `HUB_SCRIPT`, `HERMES_RUNTIME`) must be replaced by the reviewed values before anything is installed.

## 2. Restart policy (same for all five)

- `Restart=on-failure`: a crash or a non-zero exit restarts the service; a clean stop (`systemctl stop`, exit 0) does not.
- `RestartSec=30` (10 for the hub, which the others depend on).
- `StartLimitIntervalSec=600`, `StartLimitBurst=5` (in `[Unit]`): after five starts in ten minutes systemd stops trying and the
  unit is `failed`. A crash loop then needs a person (`systemctl reset-failed <unit>` after the cause is fixed). It is not retried
  forever, and it does not resend: each program keeps its own no-resend rules.
- `TimeoutStopSec=30`, `UMask=0077`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=strict` with the smallest
  `ReadWritePaths` each program needs.
- No credential, token or key is set in any unit; programs read them from their protected directories as today.
- Single-sender rule: the units do not change it. `state/listener.lock` (Athena senders) and `heracles-runtime/listener.lock` are
  taken by the programs; a second copy refuses to start, and `Restart=on-failure` then counts towards the start limit.

## 3. Health check

`python tools/check_services.py` (or `--json`; `--config FILE` to override paths). Read only. Per service, systemd state:
active/running, at most 3 restarts since start, last result. Then the probe from the table. Locks are read from `/proc/locks` by
the file's device and inode, so the check never takes, tests or releases a lock. Exit 0 = all healthy, 1 = something unhealthy,
2 = invalid configuration. It reads no credential, pairing, database or log, and makes no request except the one loopback `GET`.

**Configuration is validated before anything runs** (the built-in defaults too); any error is exit 2, never a crash:

| Key | Accepted |
| --- | --- |
| `unit` (required) | a systemd `.service` name: letters, digits, `@_.:-`, not starting with `-` (so it can never be read as a `systemctl` option) |
| `http` | exactly `http://127.0.0.1:<port>/<path>` or `http://[::1]:<port>/<path>`: parsed with `urlsplit`; lowercase `http`; the host must be one of those two addresses written plainly (no `localhost`, `127.1`, `0x7f…`, decimal, other `127.x`, IPv4-mapped, zone ids); explicit port 1–65535; no userinfo (`user@`, `127.0.0.1:3350@evil`), query, fragment, `%`-escapes, spaces or backslashes |
| `status` | an absolute path |
| `max_status_age` | integer 1–86400 |
| `max_restarts` | integer 0–1000 (not a string, boolean or float) |
| `locks` | a list (≤ 20) of absolute paths |

**The status file** is opened once with `O_NOFOLLOW` (a symlink is refused, even to a good file) and `O_NONBLOCK` (a FIFO cannot hang
the check), then checked on the descriptor (regular file, owned by this user or root, at most 4096 bytes) and read at most one byte
past that limit; a directory, device, oversized, odd or non-UTF-8 file is "status unreadable/too large", never a crash or a hang.

The JSON itself must be strict (no duplicate keys, no `NaN`), UTF-8, and not nested pathologically.

Suggested use: run it from a timer every 5 minutes, and only report (mail, chat). It must not restart anything by itself:
restarting is systemd's job, and a service that has hit its start limit needs a person.

## 4. Verification plan (on the server, with the owner's go-ahead; not done here)

For each unit, after replacing the placeholders, one at a time, starting with the hub:

1. `systemd-analyze verify <unit>`: no warnings.
2. `systemctl start <unit>`; `python tools/check_services.py`: the service is OK.
3. **Crash restart:** `systemctl kill -s KILL <unit>`. Within `RestartSec` + a few seconds the unit is active again, `NRestarts`
   went up by one, the health check is OK. For the planning entry, `status.json` is fresh again within 30 s.
4. **Clean stop does not restart:** `systemctl stop <unit>`; it stays inactive; the health check reports it UNHEALTHY (exit 1).
5. **Start limit:** in a rehearsal environment only, make the program fail at start (for example point the planning entry at a
   control directory with an invalid document) and start it: after 5 attempts in 10 minutes the unit is `failed` and stops
   retrying; `systemctl reset-failed` and a fixed configuration bring it back.
6. **Single lock:** with the unit running, start a second copy by hand: it must refuse (lock held) and the unit stays healthy.
7. **Reboot:** `systemctl enable <unit>`, reboot, health check OK, `NRestarts` 0.
8. Record the commands' output and the commit of the release in the deployment notes.

**Rollback:** `systemctl disable --now <unit>`; remove the unit file; `systemctl daemon-reload`. Services that were started by hand
before keep their previous way of starting.

## 5. Tests in this repository (`tests/test_ops_services.py`)

Every unit file parses, has `[Unit]`, `[Service]`, `[Install]`, the restart policy and limits above, the hardening options, an
absolute `ExecStart`, the "EXAMPLE ONLY" header, and no credential-like `Environment=`. The health checker: systemctl output parsing
(running, failed, restart limit, missing unit, missing systemctl); a lock really held by the test process is seen in `/proc/locks`
and a released one is not; the HTTP probe against a local server (200, 500, refused, non-loopback refused); status freshness (fresh
hold, stale, not hold, unreadable); configuration validation; exit codes. URL validation: three good forms accepted, 28 bad ones
refused and never probed (userinfo, `127.0.0.1:3350@evil`, look-alike hosts, other loopback spellings, missing/zero/huge/non-numeric
ports, https, query, fragment, backslash, spaces, escapes); the parsed checks still refuse userinfo, query and fragment with the
character filter removed. Type errors (`max_restarts` as string, boolean, negative, float or null; `locks` as string, `"/"`, object,
numbers or relative paths; `http`/`status` of other types or relative; `max_status_age` as string or 0; option-like, shell-like,
non-service or missing units; duplicate keys, NaN, invalid or deeply nested JSON) all exit 2 before any check runs; the built-in
defaults are validated too.
