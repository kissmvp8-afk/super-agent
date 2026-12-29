# super_agent (the package)

## Responsibility

The shared library of the three bots: **Hermes** (receives the owner's commands), **Athena** (plans: intake, questions, answers,
cards), and the pieces that **Heracles** and the resource review reuse. Everything is local and durable (SQLite), offline by default,
and fails closed. Production planning is HOLD (`docs/planning-run-protocol.md`, `docs/hold-proof.md`).

## Modules

**Control and HOLD:** `planning_hold.py` (control documents: HOLD, RUN v1/v2/v3; every claim, send and answer check),
`control_lock.py` (the linearization lock between changing the control document and consuming an authorization), `stable_lock.py`
(the one lock protocol for a replaceable directory: the lock file lives in its parent),
`structured_log.py` (opt-in JSON log lines, fixed vocabulary).

**Hermes, commands:** `hermes_service.py` (the process: `check`, `listen`, `deliver-once`, `recover-delivery`), `lark_ws_runtime.py`
(the opt-in command listener), `lark_ws_commands.py`, `lark_command_events.py`, `lark_sdk_decryptor.py` (SDK adapters),
`command_inbox.py` (durable command inbox and delivery outbox), `command_delivery.py` (inbox → intake hand-off),
`delivery_diagnostics.py` (read-only diagnosis of commands not yet handed over), `hermes_planning_handoff.py`.

**Athena, planning:** `first_module.py` (planning intake: claims under the control), `planning_workbench.py`,
`planning_identity_workbench.py` (composition), `planning_decisions.py` (decision gate, question claim), `planning_answers.py`
(answers, resume claim), `planning_identity.py` (identity bindings and answer consumption), `planning_hub_worker.py`
(hub work/result loop step), `planning_hub_reconciliation.py`, `planning_exact_card.py`, `planning_card_delivery.py`,
`planning_card_sender.py` (one-shot send; RUN v2), `planning_card_digest.py` and `planning_card_preview.py` (card identity and its
read-only preview), `athena_planning_assembly.py` (wires the above), `athena_active_task.py` (one selected task: prepare, publish,
send, resume), `athena_active_runtime.py` (binds it to real transports), `athena_production_transport.py`, `athena_planning_entry.py`
(the HOLD process), `athena_service.py` (Athena's options-only inbox).

**Desktop app (local channel, docs/desktop.md):** `local_channel.py` (the app's channel into the command inbox: records a
request as pending, lists a project's requests, reports the control state in plain words; claims nothing),
`local_backend.py` (JSON lines over the app's stdio pipes; no port), `professional.py` (the four approved technical decisions and their per-module review), `outline_plans.py` (the planning outlines in two layers — what the user
reviews, including who does each module and what it reuses, and the technical details for the AIs — with versions, fingerprints,
user edits, second opinions, the approval that freezes one version), `local_planner.py` (prompts for the planning AI with the AIs
and library modules it may use, and strict parsing of its answer against them; it runs nothing), `model_reply.py` (marked JSON replies shared by planning and execution), `local_score.py` (first technical review and human acceptance derived from the complete module ledger), `flow_stats.py` (流程统计: how often a report's format, a time limit, a quota or the round limit cost a request a step or stopped it for the user; counts read from the work ledger, nothing acts on them), `local_work.py` (the work on an approved outline: the app's own 2-hour start
approval bound to the outline's fingerprint, the per-module dispatch (which provider and model writes and checks each module, fixed
at the first start), module by module write → review → the user's acceptance, steps and evidence; it runs
nothing, claims nothing and writes no control document), `step_templates.py` (the floor templates in `templates/`: each kind of work's
steps — do, check, wait — and what each step tells the AI; the build template's words are read by the planner and the work ledger,
whose safety rules and output formats stay in code).

**Hub and Lark evidence:** `hub_worker_http.py`, `hub_channel_http.py`, `hub_owner_evidence.py`, `hub_card_evidence.py`,
`installation_binding_evidence.py`, `lark_binding_evidence.py`, `lark_choice_evidence.py`, `lark_choice_consumer.py` (card clicks;
RUN v3 check).

**Reuse before planning:** `action_preflight.py` (modules → resources → GitHub, in order), `preflight_bindings.py` (per-task
requirement), `modules.py` (module catalog), `knowledge.py` (scoped knowledge and decisions), `github_search.py`, `github_provider.py`.

**Resources:** `resource_catalog.py` (candidates and review status), `resource_catalog_migration.py` (enforces the review statuses
on an older catalog), `resource_intake.py` (collector batches into the review queue only), `sql_tokens.py` (token-by-token comparison
of schema definitions), `resource_collector.py`, `resource_discovery.py`,
`resource_metadata.py`, `resource_analysis.py` (agy analysis, never selects), `resource_card_presentation.py`, `resource_export.py`
(public index of selected items).

**Attachments (Heracles):** `asset_quarantine.py` (quarantine only), `asset_assessment.py` (scan, assessment and the human-approved
release, default off), `task_asset_requests.py`.

**Development scaffolding (offline, simulated):** `executors.py`, `offline_execution_queue.py`, `routing.py`, `workflow.py`,
`bootstrap.py`, `workspaces.py`, `repositories.py`, `revisions.py`, `lineage.py`, `handoffs.py`, `dispatch.py`, `autoloop.py`,
`autoloop_http.py`, `phone_approvals.py`, `artifacts.py`, `confined_sqlite.py` (directory-fd SQLite VFS for the rehearsal), `demo.py`.

**Package:** `__init__.py`, `__main__.py` (local demonstration).

## Entry points

| Program | Command |
| --- | --- |
| Hermes | `python -m super_agent.hermes_service {check,listen,deliver-once,recover-delivery} --runtime-dir DIR [--enable-listener] [--enable-delivery] [--control-dir DIR] [--command-id ID] [--structured-log]` (the hand-off modes refuse unless a RUN in DIR names the commands and the code gate is on: docs/hermes-delivery-hold.md) |
| Athena planning (HOLD) | `python -m super_agent.athena_planning_entry --control-dir DIR [--serve] [--structured-log]` |
| Athena inbox | `python -m super_agent.athena_service …` (options only) |
| Lark command listener | `python -m super_agent.lark_ws_runtime` (opt-in, standalone) |
| Delivery diagnosis (read only) | `python -m super_agent.delivery_diagnostics …` |
| Control check (read only) | `python -m super_agent.planning_hold --control-dir DIR [--run-protocol]` |
| Card preview (read only) | `python -m super_agent.planning_card_preview --db PATH --command-id ID --decision-key KEY` |
| Desktop backend (started by the app) | `python -m super_agent.local_backend --data-dir DIR` (stdio only) |
| Local demo | `python -m super_agent` |

## Switches (all off by default)

- **Code gates, never set by an environment variable, option or file:** `run_protocol` (claims), `send_protocol` (card sends,
  RUN v2), `listen_protocol` (answers, RUN v3) on `PlanningIntake` and the compositions above. With them off, nothing is claimed,
  sent or accepted.
- **Constructor switches:** `enabled=False` on the transports, senders, consumers, workers and runtimes. Each refuses to act until
  reviewed code passes `True`.
- **Command-line switches:** `--enable-listener`, `--enable-delivery` (Hermes); `--serve` (planning entry runs the loop instead of
  checking once); `--structured-log` (adds JSON log lines).
- **Control document** (`control.json`, owner-written): HOLD by default; RUN documents only count with the matching code gate on.

## Tests

    python tools/run_ci_tests.py                         # the whole suite, as CI runs it (Python 3.12 from requirements/ci.txt, Node 24)
    python -m unittest tests.test_first_module           # one area, e.g. intake
    python -m unittest tests.test_claim_entry_guard tests.test_run_v2_card_send tests.test_run_v3_answer_grant   # the control checks
    PYTHONPATH=tests:. python -m unittest test_hold_proof   # the HOLD proof (it imports tests/run_control.py by bare name)
