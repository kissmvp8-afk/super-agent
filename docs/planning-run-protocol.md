# RUN protocol for planning claims (design for review)

**Status: proposal. Approving this design does not enable anything.** The implementation that follows it in this
branch is off by default, no deployed entry point can turn it on, and HOLD stays the only state that exists unless a
later, separate decision activates RUN. Nothing here was run against a server, Feishu or a real database.

## 1. What this adds, and what it does not

Today `planning_hold.require_planning_consumption` always refuses: the only defined control document is HOLD, so
`PlanningIntake.claim_for_planning` can never succeed. That is correct, and it also means the success path is untestable
(three tests in `tests/test_first_module.py` are skipped for that reason).

This protocol defines one narrow, explicit way for a claim to succeed: **an operator-written authorization that names the
exact commands that may be claimed, for a short time.** It covers only the transition `awaiting_planning ->
planning_claimed` in `PlanningIntake`. It does not start workers, send questions, listen to Lark, call models or change
the hub. The question claim, the resume claim and the hub `work` lease are unchanged (see section 10).

## 2. Two independent gates, both default off

1. **Code gate.** `PlanningIntake(..., run_protocol=False)`. With the default, a control document in RUN form is
   treated like any other unreadable control: the claim is refused with `control_unavailable`. No environment
   variable, command-line option or configuration file sets this argument, so no deployed entry point (Hermes
   `check`/`listen`/`deliver-once`, Athena entry) can enable it. Enabling needs a code change that goes through review.
2. **Control gate.** `control.json` in the trusted control directory must hold a valid, unexpired RUN document that
   names the command being claimed.

Both gates are read on every claim. Either one missing means refusal. The Athena entry
(`athena_planning_entry`) keeps using the strict HOLD-only `load_control`; a RUN document makes it fail closed, so the
entry can never be mistaken for consuming work.

## 3. The control documents

The control directory and file permissions are unchanged: directory owned by the process user, mode `0700`; regular file
`control.json`, same owner, mode `0600`, 1 to 4095 bytes; opened with `O_NOFOLLOW|O_NONBLOCK`. The directory path must be absolute;
it is walked from `/` one component at a time with `O_DIRECTORY|O_NOFOLLOW`, so a symlink at any level (not only the last) refuses,
and `control.json` is opened relative to that directory descriptor, so a directory swapped on the path afterwards cannot redirect the
read (`tests/test_control_dir_pinning.py`).

HOLD (exactly as today, unchanged, always valid):

```json
{"mode":"hold","consume_real_tasks":false,"send_questions":false,"listen_lark":false,"hub_url":"http://127.0.0.1:3350"}
```

RUN v1 (valid only with the code gate on). Every key is required, no extra keys are accepted:

```json
{"mode":"run","protocol":1,
 "consume_real_tasks":true,"send_questions":false,"listen_lark":false,"hub_url":"http://127.0.0.1:3350",
 "authorization":{
   "id":"auth-2026-11-13-a",
   "granted_by":"owner",
   "granted_at":"2026-11-13T09:00:00Z",
   "expires_at":"2026-11-13T10:00:00Z",
   "sources":[{"tenant_id":"t","app_id":"a","conversation_id":"c","actor_id":"o"}],
   "command_ids":["<stable command id>"]}}
```

Validation (all must hold, otherwise `control_unavailable`):

- `mode` is `"run"`, `protocol` is the integer `1`, the three switches are exactly `true/false/false` (RUN v1 never
  enables questions or Lark), `hub_url` equals the fixed loopback URL.
- `id` and `granted_by` match `[A-Za-z0-9._-]{1,64}`. `granted_at` and `expires_at` are `YYYY-MM-DDTHH:MM:SSZ`.
- `expires_at` is after `granted_at` and at most 24 hours after it. A claim needs `granted_at <= now < expires_at`
  (UTC, from an injectable clock; a `granted_at` in the future refuses).
- `sources` has 1 to 5 entries, `command_ids` has 1 to 20 distinct strings (1 to 256 characters). Both lists are
  explicit: there is no wildcard and no "all".
- The document is JSON of limited size and depth; a boolean is a boolean, not `0/1`. It is parsed strictly (`planning_hold.strict_json`):
  valid UTF-8 without a byte order mark, no duplicate key at any level (the last one would otherwise silently win), no `NaN`/`Infinity`,
  no number that overflows to infinity, nothing after the value, and the whole file as `fstat` saw it.
- `command_ids` is validated before anything builds a set from it or checks a send or answer entry against it.

Why exact command IDs: it matches the existing `deliver-once --command-id` rule (explicit, all-or-nothing selection),
bounds the effect of one authorization by construction (at most 20 claims) and makes the audit unambiguous.

## 4. State machine

| State | How it is reached | Claim result |
| --- | --- | --- |
| HOLD | the HOLD document, which is also the default | refused: `hold` |
| RUN, authorized | valid RUN document, now inside the window, command and source listed | allowed for that command |
| RUN, not listed | valid RUN document, command or source not listed | refused: `not_authorized` |
| RUN, expired / not yet valid | `now` outside the window | refused: `authorization_expired` |
| Disabled | RUN document but the code gate is off | refused: `control_unavailable` |
| Invalid | missing, unreadable, wrong owner or mode, bad JSON, any validation failure | refused: `control_unavailable` |

The per-task state machine does not change: `awaiting_planning -> planning_claimed`, never backwards, no automatic
requeue after a crash. Refusals change nothing (no row, no audit event, no half-open transaction).

Transitions of the control document are made by an operator replacing `control.json` atomically **inside** the control directory
(write a new file in the same directory, then rename it over `control.json`) **while holding the exclusive control lock**. The lock
file is **outside** the control directory, next to it in its parent (`super_agent/stable_lock.py`), so no replacement of the
directory can ever give consumers and writers two different locks:

    flock --exclusive --timeout 30 <parent>/.<name>.control.lock mv <parent>/<name>/control.json.new <parent>/<name>/control.json

For the default `/root/workspace/athena-runtime/control` that is `/root/workspace/athena-runtime/.control.control.lock`
(`python -c 'from super_agent.control_lock import lock_path; print(lock_path("<dir>"))'` prints it). Consumers that must be
linearized with the change (answer consumption, RUN v3, the resource decision commit) hold the shared lock until their commit
(`super_agent/control_lock.py`); the lock file (0600, owner) must exist for them, and only a writer creates it.

**Only the document is ever replaced.** The control directory itself is never renamed, moved or replaced, and there is no supported
procedure for it (an earlier draft of this page allowed `flock … mv <directory>`; that is removed: with the lock inside the directory
it split the lock, and it is not needed). **One directory identity:** every holder normalizes the path once (`stable_lock.key`, the
same key for the lock, the anchor and the read), reaches the parent from `/` with `O_NOFOLLOW` at every level, takes the lock in the
parent, and only then opens the control directory relative to the parent's descriptor; the document is read (consumer) or replaced
(writer) through that descriptor. If the path no longer leads to that directory when the document is read, the read refuses
(`control_unavailable`). With no control directory configured a consumer refuses with the caller's own refusal type. This repository ships no tool that writes a RUN document: the way to grant is deliberately
manual and outside the code. A read-only `python -m super_agent.planning_hold --control-dir DIR [--run-protocol]` prints
the classification above, for checking before and after a change.

## 5. The claim, step by step (inside one `BEGIN IMMEDIATE`)

1. Take the write lock. 2. Read and validate `control.json` (every call, also for a same-key retry). 3. Check the
code gate, the window, the source and the command ID. 4. Load the row; same `claim_id` on an already claimed row
returns it (no new write); a different key is refused as before. 5. Update the row, insert the audit event
`planning_claimed` and one ledger row. 6. **Read the control file again.** If it no longer validates to an
authorization with the same `id` that still names this command and this source, roll back and refuse (`revoked`). 7. Commit.

Ledger: a new table `planning_claim_authorizations(task_id PRIMARY KEY, command_id, authorization_id, claimed_at)`,
created with `CREATE TABLE IF NOT EXISTS`. It is additive; HOLD-only code ignores it.

## 6. Concurrency

Competing claimers serialize on the SQLite write lock, so one task is claimed once and a second key is refused. The control
file is not covered by that lock. The remaining window is from step 6 to the commit in step 7: a revocation written inside
it comes too late for that one claim, which is then a claim that was authorized when it was checked and is recorded
with the authorization `id`. This is not claimed to be atomic across the file and the database. Revoking therefore stops
all claims that start after the new file is in place, and at most the claims inside that window can still land.

## 7. Restart

Nothing is held in memory. Every claim re-reads the control file and the database. A process killed after the commit leaves a
claimed row; it is not requeued, and the same `claim_id` can read it back only while RUN is still valid (as HOLD already
does for the same-key retry). A process killed before the commit leaves no trace.

## 8. Revocation and rollback

- **Stop new claims now:** replace `control.json` with the HOLD document (or remove it). The next claim is refused. Claims
  already committed stay committed; nothing is un-claimed or requeued by this protocol.
- **Back out the code:** revert the implementation commit. The ledger table can stay (nothing reads it). HOLD behavior is
  unchanged by the revert, because the protocol only adds a branch that is unreachable with the code gate off.
- **Expiry** is the default safety net: an authorization cannot outlive 24 hours.

## 9. Audit

Per claim: the existing `planning_intake_audit` event `planning_claimed`, plus the ledger row with the authorization `id`
and time. Refusals carry a fixed reason (`hold`, `control_unavailable`, `not_authorized`, `authorization_expired`,
`revoked`) in the exception returned to the caller; they write nothing, so that an unauthorized caller cannot grow the
database. Recording refusals belongs to the structured-log work, not to this table.

## 10. Out of scope for RUN v1

`planning_questions` claims, the resume claim and the hub `work` lease are not gated by the control document today and
are not changed here. They act only on tasks that are already `planning_claimed`, which under HOLD can only be historical
rows. RUN v1 requires `send_questions=false` and `listen_lark=false`; a later protocol version would have to define
authorization for them. The HOLD proof work lists these sites and pins them with static tests.

## 11. Tests this design commits to

- The three skipped claim tests run for real with a RUN fixture (same assertions, nothing deleted or weakened).
- Both gates: code gate off refuses a valid RUN document; each validation failure refuses.
- Window, source and command checks; expiry and future start; revocation before and during a claim (step 6);
  competing claimers and competing keys; crash after commit; same-key reentry; HOLD document still refuses;
  the Athena entry still rejects a RUN document.
- Refusals leave no row, audit event or ledger row, and no open transaction.

## 12. Decisions for the owner

1. Approve this design as the RUN protocol (approval is not activation).
2. Separately authorize scheduling an activation (which includes a code change to set the code gate, and a written
   authorization naming exact commands).
3. Confirm the limits: 24 hours at most, 20 commands at most, questions and Lark stay off in v1.
