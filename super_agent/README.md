# super_agent (the package)

## Responsibility

The desktop app's local Python backend. Electron starts `python -m super_agent.local_backend` and talks JSON lines over stdio.
The shelved Hermes / Athena / Heracles / resource-review server prototypes were moved to
[`archive/server-prototypes/`](../archive/server-prototypes/README.md) in 0E. Production planning on that old server path stays HOLD.

## Modules

**Desktop app (local channel):** `local_channel.py` (records a request as pending, lists a project's requests, reports the control
state in plain words; claims nothing), `local_backend.py` (JSON lines over the app's stdio pipes; no port), `professional.py`
(the four approved technical decisions and their per-module review), `outline_plans.py` (planning outlines, versions, fingerprints,
approval), `local_planner.py` (prompts for the planning AI and strict parsing of its answer), `model_reply.py` (marked JSON replies),
`local_score.py` (difficulty score and first technical review), `flow_stats.py` (counts of format, time, quota and round-limit stops),
`local_work.py` (work on an approved outline: grant, dispatch, write, review, acceptance), `step_templates.py` (floor templates in
`templates/`).

**Desktop-packaged support still used by the local backend:** `command_inbox.py` (durable command inbox), `planning_hold.py`
(read-only control classification), `stable_lock.py` (directory pin/lock protocol), `asset_quarantine.py` (member upload quarantine).

**Package:** `__init__.py`.

## Entry points

| Program | Command |
| --- | --- |
| Desktop backend (started by the app) | `python -m super_agent.local_backend --data-dir DIR` (stdio only) |
| Control check (read only) | `python -m super_agent.planning_hold --control-dir DIR [--run-protocol]` |

## Switches

- Desktop code gates for the archived server path stay off. The local backend records and reads; it does not claim, send or write a
  control document.
- `planning_hold` classifies a missing or invalid control directory as paused/`invalid`.

## Tests

    python tools/run_ci_tests.py
    python -m unittest tests.test_local_backend tests.test_local_work tests.test_outline_plans tests.test_desktop_resources
