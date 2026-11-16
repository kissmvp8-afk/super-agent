# runtimes/heracles (attachment receiver, receiver-v4)

## Responsibility

Receives attachments that the owner sends for an already selected task, through the official Lark SDK, and stores them in the
quarantine (`super_agent/asset_quarantine.py`). It never publishes cards, never releases or executes a file, and never discovers
tasks by itself. Deployed as a directory of flat modules (they import one another by bare name) with a vendored copy of the needed
`super_agent` modules under `vendor/`.

## Modules

`service.py` (the process: root only, fixed host name, holds `listener.lock`, admits SDK events into a bounded work queue),
`receipt_ingress.py` (SDK-callback admission), `attachment_event.py` (event-shape filter), `task_receiver.py` (one-request attachment
receiver), `resource_stream.py` (bounded download validation, no redirects or retries), `task_assets_controller.py` (one exact asset
proposal), `planning_assets.py` (planning → quarantine bridge), `receipt_audit.py` (private receipt diagnostics),
`verify_receiver_baseline.py` (read-only source-hash gate for a release).

## Entry points

| Program | Command |
| --- | --- |
| Receiver | `python service.py` from the release directory (systemd example: `deploy/systemd/heracles-receiver.service`) |
| Release check (read only) | `python verify_receiver_baseline.py …` against a specifically authorized release path |

## Switches

There is no on/off option: the receiver refuses to start unless it runs as root on the expected host with the protected pairing
files (0600) present, and it only accepts attachments for a request that trusted planning code registered. Scanning and release are
not part of this receiver; a separate default-off module for them is proposed in PR #32.

## Tests

    PYTHONPATH=runtimes/heracles:. python -m unittest discover -s runtimes/heracles -p 'test_*.py'
    python -m unittest tests.test_runtime_suites.RuntimeSuiteTests.test_heracles_receiver   # the same, as CI runs it (at least 61 tests)
