# Project tasks (项目任务)

- A command from the authenticated owner (Hermes) and the planning task made from it.
- Stored: `CommandInbox` → `command_intents` (`pending`, `claimed`, `accepted`, `uncertain`) and the `delivery_outbox` ledger;
  `PlanningIntake` → `planning_intake` (`awaiting_planning`, `planning_claimed`, with `claim_id` exactly when claimed) and its audit.
- Claiming a task for planning needs a RUN authorization (`docs/planning-run-protocol.md`); production is HOLD.
- `text` is the owner's request as received: private; never committed, never logged (`docs/structured-logging.md`).
- Record: `schema.json` (the joined logical view of one task); synthetic example: `example.json`.
- `claim_id` is a conditional constraint in the schema: a non-empty string when `intake_state` is `planning_claimed`; `null` or absent while
  `awaiting_planning` (negative cases in `tests/test_knowledge_layout.py`).
