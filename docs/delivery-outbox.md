# Recoverable delivery: command inbox -> planning intake

The hand-off moves a verified command from the inbox database (`command-inbox.sqlite`) to the planning intake database
(`planning-intake.sqlite`). Two SQLite files cannot be updated in one transaction, so this is **not** cross-database atomic and
is not claimed to be. What it provides instead is a durable record on the inbox side and an idempotent write on the intake
side, so that an interrupted hand-off can always be finished, without a duplicate and without losing the command.

## Mechanism

- **Idempotency key on the target.** `PlanningIntake.accept_intent` keys on the stable `command_id` (`UNIQUE`, plus
  `UNIQUE(tenant_id, app_id, message_id)`), inside `BEGIN IMMEDIATE`. The same intent again returns a receipt and adds nothing;
  a changed intent under the same id, or the same platform message under another id, is refused. This is the contract of
  `FirstModule.accept_intent` and is what recovery relies on.
- **Delivery ledger on the source.** Table `delivery_outbox(command_id, batch_id, phase, attempts, last_error, prepared_at,
  updated_at)` in the inbox database, created with `CREATE TABLE IF NOT EXISTS` (additive; older code ignores it).
  `phase`: `prepared` (claimed here, outcome in the intake unknown), `delivered` (intake accepted and the inbox says
  `accepted`), `conflict` (the intake refused; a person must look). `last_error` is one of the fixed codes `module_error`,
  `module_rejected`, `invalid_receipt`: never error text, paths or credentials.
- **Three phases per command.**
  1. One inbox transaction (`BEGIN IMMEDIATE`) validates the whole explicit selection, then sets every command
     `pending -> claimed` and writes its ledger row. All or nothing, exactly as before.
  2. The intake's idempotent `accept_intent`.
  3. One inbox transaction sets `claimed|uncertain -> accepted` and the ledger `delivered`.
- **Recovery** is explicit and opt-in, never automatic: `recover_pending(...)`, or
  `hermes_service recover-delivery --enable-listener --enable-delivery --control-dir DIR --command-id ID [--command-id ID ...]`.
  Both `deliver-once` and `recover-delivery` are refused unless a RUN authorization in DIR names the commands and the code gate is on
  (docs/hermes-delivery-hold.md); under HOLD nothing is claimed, handed off or recovered.
  It validates every named command first (each must be `claimed` or `uncertain`, not in `conflict`; otherwise nothing is
  changed), re-prepares them in one transaction, then repeats phases 2 and 3. A command the intake already has is confirmed,
  not duplicated. Outcomes: `accepted`, `conflict` (intake refused; ledger `conflict`, state `uncertain`, needs a person),
  `retry_later` (module error; state `uncertain`, can be recovered again). The command exits non-zero unless all are accepted.
- `deliver-once`, `--command-id` repetition, deduplication, the limit, and the all-or-nothing validation are unchanged. A
  command that is not `pending` is still refused by delivery; recovery is the only way to finish a `claimed`/`uncertain` one.

## What a crash leaves, and what finishes it

| Process dies | Durable state afterwards | Finished by |
| --- | --- | --- |
| inside the claim transaction | nothing changed: commands `pending`, no ledger rows | a normal `deliver-once` |
| after the claim, before the intake accepts | inbox `claimed`, ledger `prepared`, intake lacks it | recovery: accepts it |
| inside the intake transaction | same as above (the intake rolled back, no half row) | recovery: accepts it |
| after the intake committed, before the inbox finalizes | inbox `claimed`, ledger `prepared`, intake **has** it | recovery: confirms it, no new row |
| inside the finalize transaction | same as above (rolled back as a whole) | recovery: confirms it |
| the intake refuses (conflicting row) | `uncertain`, ledger `conflict` | a person; nothing is overwritten |

Each boundary above is exercised by killing a real child process (`os._exit`) in `tests/test_delivery_outbox.py`.

## Guarantees

- **No loss:** once phase 1 commits, the command is recorded as `claimed` with a ledger row, so it stays findable until it is
  `accepted`.
- **No duplicate:** the intake accepts a `command_id` once, however many times or from however many processes the hand-off is
  attempted, including recovery racing the original delivery, two recoveries at once and separate processes.
- **Batch claim is atomic** on the inbox side. **Visibility is not:** the intake receives a batch command by command, so at any
  moment, and after a crash, only some of a batch can be visible there. Recovery of the rest is by explicit command IDs.
- Repeating a finished delivery or recovery is refused and changes nothing.

## Not guaranteed

- No automatic recovery: something has to run `recover-delivery`. Until then a crashed command stays `claimed`.
- No cross-database atomic commit, and no guarantee about the order in which the commands of a batch appear.
- If the intake database is replaced by an older copy, `accepted` commands whose rows are missing there are not detected by
  this mechanism.
- Commands claimed before this change have no ledger row. They can be recovered by naming them; recovery creates the row.
- Claiming the task for planning stays gated by HOLD/RUN and is untouched by this change.

## Rollback

Revert the commit. The `delivery_outbox` table can stay: older code ignores it. Commands left `claimed` or `uncertain` are in
the same state older code leaves them in; finishing them then needs the same independent reconciliation as before.
