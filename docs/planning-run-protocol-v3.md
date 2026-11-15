# RUN protocol v3: authorizing the answer to one named card (design for review)

**Status: approved as a design, with all five recommendations in section 9; implemented behind a default-off third gate
(`listen_protocol`), not activated anywhere.** Production stays HOLD and no deployed entry can turn the gate on. Nothing here was run
against a server, Feishu or a real database. Section 10 lists what the implementation changed relative to the first draft.

## 1. What "listening" means in this code base, and what v3 covers

`listen_lark` is, today, only a flag in the control document: it must be `false` in HOLD, in RUN v1 and in RUN v2, and no code reads
it to decide whether anything listens. Two different things in the repository listen to Lark, and they are not equally risky:

1. **The card-choice listener.** After a card has been sent, the resource-review driver opens the SDK connection
   (`lark.ws.Client(...).start()`) and registers `LarkChoiceConsumer.receive_sdk_callback` for the card-action event. A click is
   checked against the stored bindings and evidence (owner, chat, card, message reference), forwarded to the hub through the
   authenticated channel (`BoundChoiceForwarder`), and later consumed by `ScopedActiveTask.resume_once`, which records a *decision*,
   never an execution (`execution_verified` stays false). **v3 covers only this listener, for one named card.**
2. **The command listener** (`lark_ws_runtime`, `LarkWSCommandBridge`). It receives *new commands*, i.e. it can create tasks. It is
   standalone and off by default, it is outside this design, and I recommend it gets no authorization in any version until there is a
   separate review of what an authenticated command may create (section 9, question 1).

## 2. Principles (same as v1 and v2)

1. **Per card, not per task.** The authorization names the command, the decision key and the digest of the stored question, the same
   identity v2 uses for a send (`card_sha256`, `super_agent/planning_card_digest.py`), and the one operator allowed to answer.
2. **Short and single use.** A click is accepted at most once (the existing evidence and forwarding markers already give "once"; v3
   adds the authorization id to the record).
3. **Three independent gates, all default off.** A code argument `listen_protocol=False` that no environment variable, option or file
   sets, the v2 send gate, and a valid `protocol: 3` document.
4. **Nothing in this repository writes a v3 document.** Granting stays manual (atomic replace, owner-only directory and file).
5. **An answer is a decision, not permission to execute.** v3 does not change that: `execution_verified` stays false and no task is
   started by an answer.

## 3. The document (`protocol: 3`)

Same directory, permission, size and exact-keys rules as v1/v2. `send_questions` and `listen_lark` are both `true` only here:

```json
{"mode":"run","protocol":3,
 "consume_real_tasks":true,"send_questions":true,"listen_lark":true,"hub_url":"http://127.0.0.1:3350",
 "authorization":{
   "id":"auth-2026-11-13-c","granted_by":"owner",
   "granted_at":"2026-11-13T09:00:00Z","expires_at":"2026-11-13T21:00:00Z",
   "sources":[{"tenant_id":"t","app_id":"a","conversation_id":"c","actor_id":"o"}],
   "command_ids":["<stable command id>"],
   "sends":[],
   "answers":[{"command_id":"<stable command id>","decision_key":"deployment.os","card_sha256":"<64 hex>",
               "operator":{"tenant_id":"t","chat_id":"oc_owner","actor_id":"ou_decision_owner"}}]}}
```

Validation, on top of v2's: `answers` has 0 to 5 entries with distinct `(command_id, decision_key)` pairs, every `command_id` is in
`command_ids`, `card_sha256` is 64 lowercase hex characters, and `operator` is three non-empty strings that must equal the operator and
chat the installation is configured with (the same fixed decision chat and operator the sender uses). At least one of `sends` and
`answers` is non-empty. **The window is at most 2 hours if `sends` is non-empty, and at most 24 hours if only `answers` is non-empty:** a
send is the outbound, sensitive step and stays short; waiting for the owner's click may take longer, so a listen-only document, written
after the card has gone out, may stay valid for a day.

## 4. What is checked, and when

| Step | Check | On refusal |
| --- | --- | --- |
| Opening the SDK connection | a v3 document in force with at least one `answers` entry whose question is awaiting an answer | the connection is not opened |
| A card-action callback arrives | gates on; document in force and not expired; an `answers` entry for the card the click belongs to (bound by command, key, stored-question digest); the clicking operator and chat equal the entry's | the callback is dropped before any durable marker; nothing is forwarded |
| After the marker is written, before the hub forward | the same check again, with the same authorization id | the marker stays `attempted` (reconcile, never resend); nothing is forwarded |
| `ScopedActiveTask.resume_once` | an `answers` entry for this command and key (today: some RUN authorization) | refused before any phase change |

Fixed refusal reasons, in v2's style: `hold`, `control_unavailable`, `authorization_expired`, `answer_not_authorized`, `card_changed`,
`revoked`. Refusals write nothing durable except the structured log line (`docs/structured-logging.md`), so that an unauthorized caller
cannot grow the database; this is the same rule as v1 and v2.

## 5. What happens to a click that arrives while nothing authorizes it

It is dropped, and the owner sees the card as before. They can click again once an authorization is in force; the existing rule
"a second click for the same card does not change the first recorded choice" is untouched. This costs a click, and it is the price of
not recording or forwarding anything under HOLD. The alternative (store a `refused` evidence row for audit) is listed as a decision
(section 9, question 3) because it makes the database grow from outside the authorization.

## 6. Revocation and failure

- **Revoke:** replace `control.json` with HOLD. Callbacks that start afterwards are dropped; one already between its marker and the
  forward is refused at the second check; a forward that has already left cannot be recalled (the same non-atomic window v1 and v2
  state), and is recorded with the authorization id.
- **Restart:** nothing is held in memory; every callback re-reads the control. A crash after the forward and before the answer is
  consumed leaves a recorded choice; `resume_once` then needs a v3 `answers` entry in force, and a new authorization can be written
  for the same card without resending anything.
- **Expiry** is the default safety net: 2 hours with a send, 24 hours listen-only.

## 7. What this does not do

No command listener, no new task, no further card, no execution, no change to who is the operator, and no change to how the SDK
dispatcher authenticates an event (that remains the installation's responsibility, as in `lark_choice_consumer`). Nothing
automatically turns the gates on; no document is written by any shipped code.

## 8. Tests this design commits to

All three gates (each one off refuses a valid v3 document); every validation failure; the 2-hour and 24-hour windows; the connection is
not opened without an entry; a callback with HOLD, a missing or expired control, a different operator, chat, command, key or a changed
question is dropped with no marker and no forward; a revocation between marker and forward forwards nothing; a second click changes
nothing; `resume_once` refused without an entry and phase untouched; the rehearsal runs end to end with the harness writing the v3
document and the driver only reading it; v1 and v2 documents still refuse listening; mutation checks for every check in section 4.

## 9. Decisions (made by the owner: all recommendations accepted)

1. Scope: only the card-choice listener for one named card; the command listener stays out of every RUN version until separately reviewed.
2. Windows: 2 hours with a send, 24 hours listen-only, at most 5 answers per document.
3. A click that no authorization covers is dropped and writes nothing durable (no `refused` evidence row).
4. An answer is bound to the digest of the stored question (not only to command and key).
5. `resume_once` is tied to an `answers` entry.

## 10. As implemented (differences from the first draft)

- **The check at the connection is not implemented.** The first draft listed "opening the SDK connection needs an entry". In the
  resource-review driver the connection is opened *before* the card is sent (the sender requires it to be ready), so no entry can name
  the card yet. Enforcement is at the callbacks (below) and at `resume_once`, which is where an answer has any effect.
- **First callback check** (`LarkChoiceConsumer.receive_sdk_callback`, before `LarkChoiceEvidence` writes anything): the click is read
  only to find the card (card id, message reference, operator, chat), `AnswerAuthorizer` (in `athena_planning_assembly`, read only) maps
  it to the unique active binding, recomputes the digest of the stored question and asks `PlanningIntake.require_answer_grant`. A
  refusal raises `PlanningClaimPaused` with a fixed reason; nothing is written. An unreadable callback is dropped.
- **Second check** after the forwarding marker is written and before the hub is called: the same check, and the authorization id must
  equal the first one; otherwise the marker stays `attempted` (reconcile, never resend) and nothing is forwarded.
- **Linearized with revocations (review follow-up).** Answer consumption (`PlanningIdentityBridge.accept`, `claim_resume`, and the
  identity workbench's batch) holds the SHARED control lock (`super_agent/control_lock.py`; the lock file is `<parent>/.<name>.control.lock`, outside the control directory) from the RUN v3
  read until its database COMMIT; whoever replaces the control document holds the EXCLUSIVE lock. A revocation is therefore ordered
  entirely before the read (the consumption refuses, nothing is written) or after the commit (it waits; the consumption is ordered
  before it). There is no window between a last read and a commit, and no second read is needed. The check names the card (digest),
  the tenant, the operator **and the installation's decision chat** (`decision_chat`, passed by `AthenaPlanningAssembly`); a bridge
  without it consumes nothing. Without the lock file, consumption refuses (`control_unavailable`). The lock is outside the control directory and
  the read goes through the descriptor opened under it (see `docs/planning-run-protocol.md`, section 4): replacing the directory
  behind a held lock refuses the read, and a writer in another process stays excluded across such a replacement. Tests:
  `tests/test_answer_grant_in_transaction.py` (revocation in a separate process, synchronized on what it reports, with bounded waits;
  `DirectoryIdentityTests`: lock location and identity across a replacement, one key for every spelling of the path, replacement
  behind or before the lock, symlinks at any level, no control directory).
- **Always required.** Like the send, the answer is required in every configuration: with the gates off (every deployed entry) every
  click is dropped and `resume_once` refuses. Production sends no card and accepts no answer until a reviewed change turns the gates on.
- **Gates.** `PlanningIntake(listen_protocol=True)` needs `send_protocol=True` (a constructor error otherwise); a v3 document is read
  only with `listen_protocol`; v1 and v2 documents never name an answer. A v3 document also carries `sends` (possibly empty), so it
  authorizes the send exactly like v2 does.
- **Rehearsal.** `Runtime.listen_protocol` is derived like the other two (rehearsal with a control directory, never production). The
  harness plays the operator and writes one v3 document naming the card's send and its answer for the fixed operator; the driver only
  reads. `verify_protected_runtime.py` does the same in its own temporary directory.
- **Not implemented:** the command listener, and a refusal record for dropped clicks (decision 3).
