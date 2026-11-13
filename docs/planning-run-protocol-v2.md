# RUN protocol v2: authorizing the send of one named card (design for review)

**Status: approved as a design; implemented behind a default-off code gate (`send_protocol`), not activated anywhere.** Production stays
HOLD, no deployed entry point can turn the gate on, and nothing here was run against a server, Feishu or a real database.
Section 11 lists what the implementation changed relative to the first draft of this design.

## 1. The gap this closes

RUN v1 (`docs/planning-run-protocol.md`) authorizes one thing: claiming named tasks. It requires `send_questions=false`. Since
the claim/lease/send guards (`docs/hold-proof.md` section 6) the later steps need *some* RUN authorization in force, but nothing
ties a send to the card that goes out: with any valid RUN v1 document, `ScopedActiveTask.send_one` may send whichever card the hub
hands it for the selected task. v2 defines a document that names the card, so that "send this card to this person" is a
separate, explicit, short-lived and single-use decision.

## 2. Principles

1. **A send is authorized per card, not per task.** The authorization names the command, the decision key and the *exact card*.
2. **The operator can check what they authorize.** The card is not known when the authorization would be written, so v2 adds a
   read-only preview (section 5) that produces the card and its digest; the operator authorizes that digest.
3. **Single use.** The existing `planning_card_send_attempts` row (primary key `(command_id, decision_key)`, written before any
   network call and never reset) already makes a second send impossible; v2 adds a ledger row recording which authorization
   permitted it.
4. **Two independent gates, both default off**, like v1: a code argument `send_protocol=False` (no environment variable, option
   or file sets it; only reviewed code does) and a valid `protocol: 2` control document.
5. **v1 documents keep their meaning.** A `protocol: 1` document still requires `send_questions=false` and never permits a send
   by itself beyond what it permits today (see section 8 for what changes for `send_one`).
6. **No tool in this repository writes a v2 document.** Granting stays manual (atomic replace of `control.json`, owner-only
   directory and file), as for v1.

## 3. The document (`protocol: 2`)

Same directory and permission rules as v1 (directory `0700`, file `0600`, 1 to 4095 bytes, `O_NOFOLLOW|O_NONBLOCK`, exact keys, no
extras, booleans are booleans). It is a superset of v1's `authorization` with one extra list, and `send_questions` may be `true`
only here:

```json
{"mode":"run","protocol":2,
 "consume_real_tasks":true,"send_questions":true,"listen_lark":false,"hub_url":"http://127.0.0.1:3350",
 "authorization":{
   "id":"auth-2026-11-13-b","granted_by":"owner",
   "granted_at":"2026-11-13T09:00:00Z","expires_at":"2026-11-13T09:30:00Z",
   "sources":[{"tenant_id":"t","app_id":"a","conversation_id":"c","actor_id":"o"}],
   "command_ids":["<stable command id>"],
   "sends":[{"command_id":"<stable command id>","decision_key":"deployment.os",
             "card_sha256":"<64 hex>","recipient":{"tenant_id":"t","chat_id":"c","actor_id":"o"}}]}}
```

Validation, on top of v1's: `sends` has 1 to 5 entries, every entry's `command_id` is also in `command_ids`, `(command_id,
decision_key)` pairs are distinct, `card_sha256` is 64 lowercase hex characters, `recipient` is three non-empty strings (the installation's
fixed decision chat and operator; see section 11 for why it is not tied to `sources`), and the window for a `sends` document is at most **2 hours** (v1 allows
24; a send authorization should be short). `listen_lark` stays `false`: listening for the answer is a separate decision (v3).

## 4. What a send checks (before any phase change, ledger row or network call)

`PlanningCardSender.send_one(command_id, key, hub_card)` computes `sha256` of the canonical JSON of the exact body it would send
(the card after `PlanningCardDelivery.prepare`, not the hub's input) and requires all of:

1. the code gate `send_protocol` is on and `send_enabled` is on (today's `enabled` flag);
2. a valid `protocol: 2` document, inside its window, with `send_questions=true`;
3. an entry in `sends` with this `command_id`, this `decision_key`, this `card_sha256` and the actual recipient;
4. no `planning_card_send_attempts` row for the pair (as today) and no ledger row for this authorization and pair;
5. **the control is read again after the attempt row is written and before the network call;** if it no longer authorizes this
   send (revoked or expired) the attempt row stays as `attempted` (reconcile, never resend), and the call is refused.

`ScopedActiveTask.send_one` keeps its earlier check (some RUN authorization in force) so that nothing changes phase under HOLD, and
passes the digest check down to the sender; it cannot send a card that was not authorized, and a refusal at the sender leaves the
phase at `send_attempted` for reconciliation, exactly like any other unknown outcome.

Fixed refusal reasons (same style as v1): `hold`, `control_unavailable`, `authorization_expired`, `send_not_authorized` (no matching
entry), `card_changed` (digest differs from the authorized one), `revoked`, `already_attempted`.

## 5. The preview (read-only)

`python -m super_agent.planning_card_preview --db ... --command-id ... --decision-key ...` would build the card exactly as the sender
would (same code path up to, not including, the send), print the card text, the recipient and the `sha256`, and write nothing: no
phase change, no claim, no attempt row, no network call (a test asserts the database bytes are unchanged). The operator reads the
card, then writes the `sends` entry with that digest. If anything about the card changes before the send (a knowledge update, a
new revision), the digest differs and the send is refused as `card_changed`; a new preview is the way forward.

## 6. State and audit

New table `planning_send_authorizations(authorization_id, command_id, decision_key, card_sha256, used_at, PRIMARY KEY(command_id,
decision_key))`, `CREATE TABLE IF NOT EXISTS`, additive; HOLD/v1 code ignores it. Refusals write nothing, as in v1.

## 7. Failure and restart

Nothing is held in memory; every send re-reads the control. A crash after the attempt row and before the network call leaves
`attempted` (reconcile, never resend); a crash after the network call is the existing "delivery outcome requires reconciliation".
Revoking: replace `control.json` with HOLD; sends not yet started are refused; one already inside the window between the second read
(step 5) and the network call can still go out, and is recorded with its authorization `id` (the same non-atomic window v1 states
for claims).

## 8. What changes for existing behavior if implemented

- v1 documents: `send_one` today needs "some RUN authorization in force"; under v2 it would need a `protocol: 2` document with a
  matching `sends` entry. A v1 document would therefore no longer be enough to send. This is the intended tightening, and the
  only behavior change for a v1 operator. If you want v1 documents to keep today's weaker rule during a transition, the sender can
  accept them while `send_protocol` is off; the recommendation is **not** to, because a v1 document names no card.
- The rehearsal driver for resource review (`--rehearsal`, `--control-dir`) would write `protocol: 2` fixtures in its isolated
  directory; it still never writes a control document in production.

## 9. Tests this design commits to

Both gates (code gate off refuses a valid v2 document); every validation failure; window (2h cap), expiry, future start; digest
mismatch (`card_changed`) after a knowledge update; wrong recipient; entry for another command or key; second send for the same pair
(`already_attempted`, no second network call); revocation before the send and between the second read and the network call;
`send_one` under HOLD changes no phase; preview leaves the database byte-identical; refusals leave no row; HOLD document and v1
documents still refuse sends; mutation checks for every check in section 4.

## 10. Decisions for the owner

1. Approve this design (approval is not activation).
2. Digest-bound (recommended) or only `(command, key)`-bound? Digest binding needs the preview tool; `(command, key)` alone is
   simpler but authorizes a card nobody has seen.
3. Is a 2-hour cap for a `sends` document right, and is 5 sends per authorization right?
4. Should v1 documents stop permitting `send_one` once v2 exists (recommended), or stay accepted during a transition?
5. Whether `listen_lark` (accepting the owner's answer) gets its own protocol version next, or is out of scope for now.

## 11. As implemented (corrections to the first draft)

- **What the digest binds.** The card body that is sent contains a card id that the hub assigns when the question is published, so a
  digest of the body cannot be known when an operator writes the authorization. `card_sha256` is therefore the sha256 of the canonical
  JSON of `command_id`, `decision_key` and the four displayed fields of the **stored local question** (`title`, `text`, `options`,
  `about`), computed from `planning_questions.ask_json` and never from the hub's copy (`super_agent/planning_card_digest.py`). The
  sender still refuses a hub card whose fields differ from the stored question (existing check in `PlanningCardDelivery.prepare`).
- **When the digest exists.** The question row is created when the task publishes it (`publish_question`), so the preview is run after
  that step and before `send_one`. A preview of a question that does not exist yet prints an error and exits 1.
- **The recipient.** The body does not name the recipient; the injected SDK sender delivers to a fixed conversation. With the gate on,
  `PlanningCardSender` must be constructed with `recipient=(tenant_id, chat_id, actor_id)` (the installation's fixed value) and the
  authorization must name exactly that.
- **The early check.** `ScopedActiveTask.send_one`, with the gate on, requires a v2 grant for its command, question key, the digest of
  the stored question and the sender's recipient *before* any phase change or card claim; a changed question is refused as `card_changed`
  with the phase untouched. The sender checks the same again before the attempt row and once more between the attempt row and the
  network call (a refusal there leaves `attempted` for reconciliation and sends nothing).
- **Where the tightening applies: everywhere, since the follow-up that made it unconditional.** `ScopedActiveTask.send_one` always needs
  a v2 grant for its command, question key, the digest of the stored question and the sender's recipient, before any phase change or
  card claim. With `send_protocol` off (every deployed entry) it refuses with `control_unavailable`, so no card can be sent by a
  deployed entry at all, and a v1 document never permits a send, with the gate on or off. The first implementation applied the rule only
  with the gate on; the owner chose to make it unconditional.
- **The resource-review rehearsal is two-step.** `Runtime.send_protocol` is derived like `run_protocol` (rehearsal with a control
  directory; false in production). The driver publishes the question, then *waits, read only,* for a document that names the card
  (`wait_for_card_authorization`, 10 to 30 seconds) and sends; it never writes a control document. The test harness (`Rehearsal`) plays
  the operator: once a candidate's question is stored it previews it with `planning_card_preview` and replaces the control document with
  a v2 document that names the digest and the fixed recipient. `test_a_full_run_leaves_the_control_directory_untouched` now asserts that
  the directory holds exactly the last document the harness wrote.
- **Recipient is not a command source (correction).** The first draft required the recipient to be one of `sources`. In the real
  installation the card goes to the decision chat (`oc_owner`) and operator while commands come from another conversation, so such a
  document could never have matched. The recipient is now free-form (three strings) in the document and must equal the recipient the
  sender is configured with: `AthenaPlanningAssembly` passes `(endpoint.tenant_id, chat, operator)` to `PlanningCardSender`.
- **Gate coupling.** With `send_protocol` on, every control read (claims, hub lease, the later stages) accepts a v2 document as a
  superset of v1 (it names commands too); with it off a v2 document is invalid like any other malformed document.
- **Not implemented.** `listen_lark` stays false (a later version, `docs/planning-run-protocol-v3.md` if merged); the ledger table `planning_send_authorizations` is created only when
  the gate is on.
