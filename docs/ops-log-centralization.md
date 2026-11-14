# Log centralization: one place, one query tool, one daily anomaly summary (stage 5)

**Tool and plan only; nothing is collected or scheduled on a server by this change.** Builds on the opt-in structured logs
(`docs/structured-logging.md`). Tool: `tools/log_query.py`.

## 1. Where the logs are

journald already keeps stdout and stderr of every systemd unit. That is the central store; no new log daemon is needed.

| Service | What it writes | Format |
| --- | --- | --- |
| athena-planning | `--structured-log` (in the example unit, `deploy/systemd/athena-planning.service`) | JSON lines (fixed vocabulary) |
| hermes-listener | `--structured-log` (in the example unit) | JSON lines |
| resource-review | `RESOURCE_QUEUE_*` and `ATHENA_RESOURCE_REVIEW_*` markers | fixed uppercase markers, optional `reason=` |
| heracles-receiver | its own receipt lines | not parsed by this tool (counted as "other") |
| athena-hub | upstream kernel output | not parsed (counted as "other") |

## 2. Query

    journalctl -u athena-planning -u hermes-listener -u athena-resource-review -o cat --since "1 hour ago" \
        | python tools/log_query.py query --level warning
    python tools/log_query.py query --correlation-id <command id> day.jsonl     # one command across listener, delivery, recovery
    journalctl -o json -u hermes-listener --since today | python tools/log_query.py query --event delivery_item --count

Filters: `--component`, `--event`, `--level` (minimum), `--code`, `--correlation-id`, `--since`/`--until` (UTC, `…Z`). It prints only
lines that match the fixed vocabulary of `super_agent/structured_log.py` (same event, code and field names). A line with any other key
or value outside the vocabulary is counted as malformed and **never printed**, so a log line can't be used to pass text through.

## 3. Daily anomaly summary

    journalctl -u athena-planning -u hermes-listener -u athena-resource-review -o cat --since yesterday --until today \
        | python tools/log_query.py summary --now "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

Exit 0 = nothing found, 1 = anomalies (a timer can report on exit 1). Anomalies:

- `error_event`: any `error` line, and `config_invalid`, `listener_failed`, `entry_unavailable`, `service_error`; grouped by component,
  event, code and exception class (never a message).
- `frequent_restarts`: more than 3 processes (distinct `run_id`) of one component in the input.
- `status_gap` / `status_stale`: the planning entry writes `status_written` every 30 s; a gap over 120 s, or the last one more than
  120 s before `--now`.
- `hub_offline`: `status_written` with `hub_online=false`.
- `trouble_marker`: a marker containing STOPPED, FAILED, BLOCKED, PAUSED, UNAVAILABLE, EXHAUSTED or EXPIRED (for example
  `ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason=hold`).
- `malformed_structured_lines`: a `{…}` line that is not a valid structured line.

## 4. Retention (plan; configured on the server, not here)

- journald: `SystemMaxUse=` and `MaxRetentionSec=` in `journald.conf` (for example 1G and 30 days).
- Optional daily export for longer keeping: `journalctl … -o cat --since yesterday --until today > <dir>/<date>.jsonl`, mode 0600 in a
  0700 directory, kept with the backup retention (`docs/ops-backup-restore.md`). The structured lines contain no message text or
  credential by construction; the "other" lines from heracles and the hub are not filtered, so the export directory stays private.

## 5. Not covered

heracles' receipt lines and the hub's output are not parsed. Collection under systemd has not been verified on the server (the same
open point as in `docs/structured-logging.md`).

## Tests (`tests/test_log_query.py`)

Lines written by the real `StructuredLog` are read back; filters by component, level, correlation id, time and code; journald JSON
export read from `MESSAGE`; free text, unknown keys and broken JSON are never printed and are counted; a quiet healthy hour has no
anomaly; each anomaly kind is found; markers are counted; exit codes 0/1/2.
