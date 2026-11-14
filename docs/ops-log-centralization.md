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
lines that `super_agent.structured_log.check_record` accepts. That is the **producer's own rule**, shared code rather than a copy:
the fixed event, code and field names; component and run id in the writer's formats; the timestamp exactly as `emit` writes it; and
every field value one that `emit` would write unchanged (a boolean, an integer within ±2⁵³, an identifier-like string of at most 128
characters with nothing credential-like, or `<redacted>`). A line with anything else (free text, spaces, non-ASCII, a value `emit`
would have redacted, an unknown key, a duplicate key, `NaN`) is counted as malformed and **never printed**, so a log line can't be used
to pass text through. `error_type` must be text (the writer only ever logs a class name there); an integer, boolean or `null` in it makes the line malformed, and the summary sorts its groups by text so mixed types can never raise. Values of unexpected types (lists, objects, floats, `null`, deeply nested documents, binary journald messages)
make a line malformed; they never stop the tool. Undecodable bytes on standard input are replaced, not an error.

## 3. Daily anomaly summary

    journalctl -u athena-planning -u hermes-listener -u athena-resource-review -o cat --since yesterday --until today \
        | python tools/log_query.py summary --now "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

Exit 0 = nothing found, 1 = anomalies (a timer can report on exit 1). Anomalies:

- `error_event`: any `error` line, and `config_invalid`, `listener_failed`, `entry_unavailable`, `service_error`; grouped by component,
  event, code and exception class (never a message).
- `frequent_restarts`: more than 3 processes (distinct `run_id`) of one component in the input.
- `status_gap` / `status_stale`, **per component**: heartbeats (`status_written`, every 30 s) are counted for each component
  separately. A gap over 120 s, or a last heartbeat more than 120 s before `--now` (without `--now`: before the newest line of the
  input, so a component that stopped while others keep logging is still caught). Every **expected** component (`--expect-heartbeat
  NAME`, repeatable; default `athena_planning_entry`; `--no-expected-heartbeat` for a summary of other units) that wrote **no**
  heartbeat at all is reported as `status_stale` with `reason: no_heartbeat`.
- `hub_offline`: `status_written` with `hub_online=false`, per component.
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
anomaly; each anomaly kind is found; markers are counted; exit codes 0/1/2. Producer rule: values `emit` would redact (spaces,
credential-like, secret prefixes, non-ASCII, too long, float, huge integer, list, object, null), bad correlation or run ids, bad
component names and timestamps in any other format, and duplicate keys are refused and never printed; a line of every unexpected type
(lists, objects, booleans or numbers where strings belong, `NaN`, 50 000-deep nesting, binary or broken journald messages) is counted
as malformed without stopping the tool; everything `emit` writes, redactions included, is accepted; undecodable standard input is
read. `error_type` as an integer, boolean, `null` or list is malformed (and never reaches the summary); mixed-type groups sort without a `TypeError`, by the library and by the command line. Heartbeats: judged per component (one stops while the other continues: only that one is stale; `hub_offline` per component);
an expected component with no heartbeat is stale; without `--now` the newest line is the reference; the command-line options
(default expectation, `--no-expected-heartbeat`, `--expect-heartbeat`, invalid names and `--max-restarts -1` are exit 2).
