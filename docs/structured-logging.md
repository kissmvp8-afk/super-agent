# Structured logs for journald (opt-in)

**Off by default.** Nothing about a running service changes unless its command line carries `--structured-log`.
With the option, the service also writes one JSON object per line: informational lines to stdout, warnings and errors to
stderr, every line flushed. The existing human-readable lines are unchanged and still printed, so lines that start with `{`
are the structured ones.

    python -m super_agent.hermes_service deliver-once --runtime-dir DIR --enable-listener --enable-delivery --control-dir CONTROL --command-id ID --structured-log
    python -m super_agent.athena_planning_entry --control-dir DIR --serve --structured-log

Enabling it on a deployed unit means adding `--structured-log` to its `ExecStart`; that is a deployment change and needs its own
approval. Nothing here was run on a server, and **collection by journald/systemd has not been verified**.

## Line format

`ts` (UTC, milliseconds), `level` (`info`/`warning`/`error`), `component`, `run_id` (one per process), `event`, then optionally
`correlation_id`, `code` and a few fields. Example:

    {"component":"hermes_service","correlation_id":"c1f3...","event":"delivery_item","level":"info","outcome":"accepted","run_id":"9a...","ts":"2026-11-13T01:02:03.456Z"}

`correlation_id` is the stable command id for per-command events (`delivery_item`, `recovery_item`, `event_accepted`), so the lines
of one command can be followed across the listener, delivery and recovery.

## What cannot be in a line

- `event`, `code` and field names come from fixed vocabularies (`super_agent/structured_log.py`); an unknown one raises
  `ValueError`, so a test catches it. A test also walks the syntax tree of the shipped code and checks that every `emit()` call
  uses only those names, so no call site can add a message or body field.
- Values are booleans, integers or short identifier-like strings. Anything else (spaces, non-ASCII, longer than 128 characters,
  anything that looks like a credential: `token`, `secret`, `bearer`, `ghp_`, `sk-`, `cli_`, ...) becomes `"<redacted>"`.
- Exceptions appear as `error_type` (the class name) and a fixed `code` (`selection_rejected`, `command_error`, `database_error`,
  `io_error`, `interrupted`, `unexpected`, ...). Never the message and never a traceback. Message text, credentials, paths and
  platform payloads are not logged.

## Events

| Component | Events |
| --- | --- |
| `hermes_service` | `service_start`, `config_valid`, `config_invalid`, `delivery_item`, `delivery_done`, `recovery_item`, `recovery_done`, `delivery_held` (state = the refusal reason; docs/hermes-delivery-hold.md), `listener_start`, `listener_stop`, `listener_failed`, `service_error`, `service_exit` |
| the Lark listener (inside `hermes_service listen`) | `event_accepted` (with the command id), `event_rejected` (constant code, no payload) |
| `athena_planning_entry` | `entry_start`, `config_valid`, `entry_ready`, `status_written` (with `hub_online`), `entry_unavailable` (`control_invalid`), `service_error`, `entry_stop` |

## About the empty stdout seen under systemd

The listener prints nothing in normal operation and the other modes print a line only at exit, so an empty stdout is expected from
the code as it stands; I have not looked at the real journal. If a unit pipes stdout, Python may also buffer it; structured lines
are flushed one by one.

## Not covered

The Lark SDK's own logger is deliberately suppressed (its text can include URLs or payloads) and stays suppressed. No log shipping,
rotation or retention is configured here.

## Rollback

Drop the option from `ExecStart` (nothing else changes), or revert the commit; the default path is untouched.
