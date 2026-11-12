# Diagnosing commands that are still pending

`python -m super_agent.delivery_diagnostics` lists the commands in the inbox that have not been fully handed to the planning
intake, with stable reason codes. It is **read-only** and prints **no message text**.

    python -m super_agent.delivery_diagnostics --inbox command-inbox.sqlite [--intake planning-intake.sqlite] \
        [--allowed-source 'TENANT|APP|CONVERSATION|ACTOR' ...] [--control-dir DIR] [--all] [--limit N] [--format json|text]

Run it as the service user on a **copy** of the databases if you want certainty that nothing is touched; it opens both with SQLite
`mode=ro` plus `PRAGMA query_only`, refuses a missing file instead of creating one, and never constructs `CommandInbox` or
`PlanningIntake` (their constructors create tables). Tests compare file hashes and modification times before and after, check that no
`-journal`/`-wal` file appears, and run it while another connection holds a write lock.

## What it prints per command

`command_id` (the stable id), `position` (insertion order in the inbox: the inbox table stores **no receive time**), `state`,
`source_digest` (12 hex characters of a hash of the four source fields, so raw identifiers are not printed), `text_chars` (a length,
never the text), `delivery_attempts`, `target_state`, the times that do exist (`delivery_prepared_at`, `delivery_updated_at` from the
delivery ledger when present; `target_accepted_at` from the intake audit), `evidence` flags, `reasons` (a list) and `primary_reason`.
The header has counts by state and by primary reason, whether the target database could be read, and the Athena control state
when `--control-dir` is given.

## Reason codes (fixed list)

| Code | Meaning (evidence it rests on) |
| --- | --- |
| `source_not_allowed` | policy: the source is not in the `--allowed-source` list you gave (never reported without a list) |
| `invalid_command_id`, `invalid_message_id`, `invalid_text`, `invalid_source` | validation: blank or over the length the intake accepts |
| `target_has_same_command` | the intake already holds this exact command, but the inbox still says pending/claimed/uncertain |
| `target_has_conflicting_command` | the intake holds this command id with different content (never overwritten) |
| `target_message_taken_by_other_command` | the intake already holds this platform message under another command id |
| `delivery_claimed_unfinished`, `delivery_uncertain` | inbox state `claimed` / `uncertain` |
| `delivery_conflict_recorded` | the delivery ledger says the intake refused it |
| `ledger_last_error_module_error`, `..._module_rejected`, `..._invalid_receipt`, `..._unknown_code` | the fixed code stored in the ledger (an unrecognised stored value is reported as unknown; its text is never printed) |
| `no_delivery_ledger_row` | claimed/uncertain with no ledger row (claimed before the ledger existed) |
| `no_attempt_recorded` | pending, intake readable, nothing in the intake and no ledger row: **no recorded attempt; the cause is not known** |
| `insufficient_evidence_target_unavailable` | no intake database was given or it could not be read, so nothing can be said about the target |
| `accepted_and_in_target`, `accepted_but_missing_from_target` | with `--all`: an accepted command checked against the intake |

## What it does not do

It does not say **why** a pending command was never delivered. `no_attempt_recorded` and `insufficient_evidence_target_unavailable` are
statements about missing evidence. In particular it does not explain the two older pending commands in production: that needs the
real databases (read through this tool, on the server, by someone authorized), and even then the code only reports what the databases
record. It does not read the message body, credentials or the Hermes private configuration, and it does not check the Lark side.

## Rollback

Delete `super_agent/delivery_diagnostics.py` (nothing else depends on it). It never wrote anything.
