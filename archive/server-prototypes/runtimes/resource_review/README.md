# runtimes/resource_review (resource review queue)

## Responsibility

Shows the owner one resource candidate at a time as a Lark card (入库 / 拒绝 / 稍后看), receives the owner's click, and records the
decision in the resource catalog. One card at a time, never a resend, never a model or development step. Production planning is HOLD,
and since RUN v2/v3 a card is only sent, and a click only accepted, for a card that a control document names. Deployed as a
directory of flat modules (they import one another by bare name).

## Modules

`resource_review_supervisor.py` (serial queue: picks the next action, starts the driver, bounded retries),
`resource_queue_card_review.py` (the driver for one candidate: claim, publish, send, listen, commit; or one recovery mode),
`resource_review_retire.py` (operator closes one blocked or unsent attempt; never sends), `resource_review_runtime.py` (where it runs:
production or an isolated rehearsal; derives the code gates), `resource_review_queue.py` (selection only),
`resource_review_commit.py` (idempotent commit of one answer; completion marker), `resource_card_selection.py` (the one
open hub card), `resource_decision_bridge.py` (ledger → catalog verifier), `resource_lark_sender.py` (exact card sender),
`resource_fake_sdk.py` and `rehearsal_support.py` (rehearsal and tests only; an import-graph check that they are unreachable from
shipped code is proposed in PR #30).

## Entry points

| Program | Command |
| --- | --- |
| Supervisor | `python resource_review_supervisor.py --enabled [--hub-db PATH]` (systemd example: `deploy/athena-resource-review.service`) |
| One review (driver) | `python resource_queue_card_review.py --candidate ID [--resume-sent \| --send-unsent \| --recover-commit]` |
| Retire one attempt | `python resource_review_retire.py --candidate ID --operator NAME --evidence TEXT` |

Common options: `--hub-db`, and for the isolated rehearsal only: `--rehearsal`, `--runtime-root`, `--catalog`, `--hub-url`,
`--listen-seconds`, `--rehearsal-fault`, `--control-dir`.

## Switches

- `--enabled` (supervisor): without it the supervisor does nothing.
- `run_protocol`, `send_protocol`, `listen_protocol` are derived, not options: true only in an isolated rehearsal given
  `--control-dir`; always false in production. So production claims, sends and accepts nothing.
- A HOLD control pauses commits and recoveries (exit code 4). PR #29 proposes rolling back a catalog write that loses its
  permission mid-transaction and refunding a paused recovery reservation.

## Tests

    PYTHONPATH=runtimes/resource_review:. python -m unittest discover -s runtimes/resource_review -p 'test_*.py'   # Node 24 needed
    python -m unittest tests.test_runtime_suites.RuntimeSuiteTests.test_resource_review_queue   # as CI runs it (at least 139 tests)
