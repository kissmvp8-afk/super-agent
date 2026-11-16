# Hermes hand-off under HOLD

Status: implemented on `release/deploy-readiness` (integration candidate, not merged, not deployed). Production runs older releases
and HOLD is in force there; nothing here describes production.

## What changed

Until this change, `hermes_service deliver-once` and `recover-delivery`, and the functions behind them
(`super_agent/command_delivery.py` `deliver_pending` / `recover_pending`), never read the control state. Under HOLD they moved pending
inbox commands into the planning intake (`awaiting_planning`). Only the later planning claim was stopped. Recorded evidence: under HOLD
the old tree exits 0 and hands off all three synthetic commands, and the new tree exits 1 and leaves them pending
(`tests/test_hermes_delivery_hold.py`; the probe output is in the final report).

Now both functions refuse before they open either database unless every one of these holds:

| Condition | Refusal reason |
| --- | --- |
| a control directory is given (`--control-dir`, or the `control_dir` argument) | `control_unavailable` |
| the shared control lock (`<parent>/.<name>.control.lock`, `super_agent/control_lock.py`) is taken within 10 s; the lock file must already exist and be owner-only | `control_unavailable` |
| the document is readable through the locked directory descriptor: a regular owner-only 0600 file of 1 to 4095 bytes, strict JSON, in a 0700 directory that was not replaced or symlinked | `control_unavailable` |
| the document is not HOLD | `hold` |
| the document is a valid RUN v1 (a v2/v3 document is not read by the hand-off and counts as invalid) | `control_unavailable` |
| the code gate is on: `run_protocol=True` for a direct call; `hermes_service.HANDOFF_RUN_PROTOCOL`, a constant that is `False`, for the command line | `control_unavailable` |
| the current time is inside the authorization window | `authorization_expired` |
| commands are named explicitly (a scan of "all pending" is refused) | `explicit_selection_required` |
| every named command is in the authorization's `command_ids`, and every allowed source in its `sources` | `not_authorized` |

On a refusal the code raises `DeliveryHeld`, a `CommandError`. The command line prints
`Hand-off held (<reason>); nothing was claimed or delivered.` and exits 1. With `--structured-log` it also writes the event
`delivery_held` with `state=<reason>`.

`--enable-delivery` (`enabled=True`) is necessary and never sufficient. Nothing (option, environment variable or file) sets the code
gate, so the deployed command refuses under every control state until a reviewed code change sets the constant.

## When the check happens, and concurrency

* The command line checks first, before it reads the runtime configuration or the app secret (`check_handoff`), and the function
  checks again under the lock before it opens the inbox.
* The check runs once per call, and the shared lock is held until the call returns: claim, hand-off to the intake and the ledger update.
  An operator writes the control document under the exclusive lock (`docs/planning-run-protocol.md` section 4). So a HOLD written at
  any moment comes entirely before a call (the call refuses) or entirely after it (the call finished under the RUN it checked). A
  writer that holds the lock makes the call refuse after 10 s. A call that holds it makes the writer wait. Both waits are bounded.
* There are no automatic retries. A command whose hand-off failed stays `claimed` or `uncertain`, and only an explicit
  `recover-delivery --command-id …` under a RUN naming it, with the gate on, finishes it.

## What is not gated, and why

* `hermes_service listen` records verified events in the inbox as `pending`. It neither claims nor hands off (checked in the test).
* `CommandInbox.dispatch` is also used by the Athena workbench (`planning_workbench.receive_and_start`), whose planning claim is
  HOLD-gated separately (`docs/hold-proof.md`). It is not a deployed Hermes entry point.

## Tests (group "HOLD / entries")

`tests/test_hermes_delivery_hold.py` builds three synthetic pending commands and two synthetic claimed ones. It never uses a real ID.
Each test runs four entries: both command-line modes with `--enable-listener --enable-delivery`, and both direct calls with
`enabled=True`. The control states covered are:

* HOLD, with the gate on and with it off;
* no directory, a missing one, a symlinked one;
* no document, or no lock file;
* an empty document, broken JSON, a duplicate key, an unknown mode, an extra key, NaN, a list, an oversized file, invalid UTF-8;
* a document that is not 0600, a symlink, a directory, or a FIFO (the call does not hang);
* expired, not yet valid, or v2;
* the gate off;
* a command not named, a source not named;
* a scan.

In every case, spies on the inbox, the intake, `accept_intent`, the listener, the configuration loader and `socket.connect` (a fake
sender that refuses and counts) all stay at zero. The inbox file is byte-for-byte unchanged and no intake file appears. Two more tests,
using separate processes and explicit synchronization with no sleeps, cover:

* a writer holding the lock: the call refuses within the bounded timeout;
* a HOLD written during a hand-off: it waits for the call to finish, and the next call is refused.

A legitimate path (RUN plus the gate) hands off once per command, never claims planning, never connects, and refuses a repeat.

    python tools/run_ci_tests.py   # or: PYTHONPATH=tests:. python -m unittest tests.test_hermes_delivery_hold
