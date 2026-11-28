# Execution Boundary v1

Status: protocol specification for the proposed C1 execution modules; not a statement of baseline enforcement.

Baseline inspected by the C1 dossier: `c10a240`.

**No G-gate has passed.** Adding this document, the companion inventory, or standalone execution modules does not establish G1. G1 requires wiring the existing entry points, testing their dispositions, and validating the selected executor's capabilities.

## 1. Scope and baseline

This specification defines an action-bound authorization boundary for existing desktop execution. It does not introduce the repository's first executor.

At the inspected baseline:

- `desktop/src/planner.js::run()` already starts AI CLIs.
- `desktop/src/worker.js` executes write/review steps using `planner.run`.
- `super_agent/local_work.py` records desktop approvals and work steps.
- `desktop/src/github.js` performs GitHub and Git mutations.
- Other process and publication entry points exist; see `execution-entry-inventory.md`.
- There is no `ActionSpec`, `ExecutionGrant`, or Execution Boundary v1 protocol.

**The desktop execution path and the server HOLD/RUN mechanism are TWO SEPARATE mechanisms.**

Desktop `work_grants`, outline approvals, and permits are not server `RunAuthorization`, `SendGrant`, or `AnswerGrant` objects. Server `control.json` and its locks do not currently gate desktop CLI execution. C1 must not imply otherwise.

The new execution policy and ledger remain separate from both mechanisms:

| Mechanism | Responsibility |
| --- | --- |
| Outline approvals and desktop work ledger | Outline identity, historical scope, scheduling, work-step accounting |
| Server HOLD/RUN | Existing planning consumption, question sending, and answer acceptance |
| New execution boundary | Authorization of a particular frozen desktop execution action |

No existing approval is automatically upgraded into an execution grant. No execution grant consumes server RUN authority or a legacy `work_grants` row.

Normative words such as MUST and MUST NOT describe the new protocol. They do not assert that baseline callers implement it.

## 2. Proposed implementation ownership

These paths are new C1 components, not baseline APIs:

| Path | Responsibility |
| --- | --- |
| `super_agent/execution_contracts.py` | Immutable contracts, strict validation, canonical encoding, digests, typed results |
| `super_agent/execution_policy.py` | Protected execution policy and capability admission |
| `super_agent/execution_ledger.py` | Independent database, grants, actions, intents, receipts, audit |
| `super_agent/execution_boundary.py` | Confirmation, issuance, admission, claim, final checks, revocation |
| `super_agent/execution_evidence.py` | Restricted evidence and verified sanitized derivatives |
| `desktop/src/execution-contracts.js` | Matching validation and canonical encoding |
| `desktop/src/execution-boundary.js` | Trusted-main broker, private backend session, local confirmation, launch authority |
| `desktop/src/execution-capture.js` | Bounded output capture without raw UI streaming |
| `desktop/src/execution-profiles.js` | Fixed profiles, capability evidence, disabled provider dispositions |
| `tests/fixtures/execution-boundary-v1.json` | Shared valid and invalid encoding/digest vectors |

The Python modules MUST use the standard library only. Artifact integration MUST use the actual `ArtifactStore` and `ArtifactRef` APIs after inspection; this specification does not invent their signatures.

The companion inventory distinguishes inspected facts from unverified call graphs.

## 3. Trust boundaries

### 3.1 Untrusted request sources

Treat the following as requests or data, never as execution authority:

- Renderer IPC payloads.
- Phone actions and phone-displayed grant state.
- Task text, prompts, attached task material, model output, and subprocess output.
- Supplied action IDs, grant IDs, artifact paths, issuer names, or approval flags.
- Serialized objects resembling trusted envelopes or launch authority.
- Historical `work.start` success and outline approval responses.

An identifier is not a bearer capability. Knowing a privileged method name MUST NOT make that method callable with privilege.

Renderer origin checks and phone authentication remain useful perimeter checks. They do not replace action-bound authorization.

### 3.2 Trusted computing base

The trusted computing base includes:

- Trusted main-process startup and broker code.
- The protected Python backend and its private session.
- Policy, ledger, evidence storage, and their ownership/locking protections.
- The adapter that constructs and launches the exact profiled process.
- The operating system facilities on which profile capabilities depend.

The boundary is not protection against arbitrary main-process code execution, administrator compromise, or unrestricted same-user modification of application or state files.

Executable hashing detects many substitutions. It does not provide an OS-level guarantee against replacement of a same-user executable between hashing and execution.

### 3.3 Policy and storage boundary

Trusted startup selects a protected local execution state root. The renderer and phone MUST NOT select or override it.

Runtime files are:

- `execution-control.json`
- `execution.sqlite`

These are runtime state, not checked-in credentials or enabled configuration.

The execution policy MUST default to `execution.enabled = false`. A separate trusted-startup code gate MUST also default to false. Both must permit execution before any real launch is possible. Neither is writable through a renderer or phone parameter.

Do not add execution fields to server `control.json`.

Policy loading MUST reject duplicate and unknown keys, invalid types, insecure permissions, unsafe aliases, and unreadable state. Reuse the protection patterns of the existing storage code, not a reader hard-coded to `control.json`.

The selected storage platform must support the required protection and locking semantics. If those semantics cannot be established, deny execution.

## 4. Frozen execution contracts

### 4.1 ActionSpec

An `ActionSpec` represents one immutable execution selection, not an instruction to trust its sender.

The authoritative action must bind at least:

- Schema version and action kind.
- Request/task, attempt, and step identities.
- Exact approved outline version and opaque outline digest.
- Workspace identity, resolved working directory rules, and baseline identity.
- Input artifact digest, covering prompt bytes and attached task material.
- Executor profile identity and digest.
- Fixed argument-template identity and permitted substitutions.
- Provider and model selection.
- Requested capabilities.
- Expected output class.
- Credential reference, if required, but never credential plaintext.

Resolved bindings are stored server-side. A caller cannot replace these fields by supplying a different object alongside an existing action ID.

Free-text instructions travel through the fixed stdin or task-file mechanism. They MUST NOT become shell syntax. A task file is execution material and must be included in the input binding.

A changed outline, input, model, executable, template, baseline, or relevant policy requires a new action and confirmation. Do not silently mutate a confirmed action.

Existing outline fingerprints remain opaque, separately validated identities. Do not recalculate historical outline fingerprints using this execution encoding.

The action binds one `expected_output_class`: `text`, `report`, `workspace-change`, or `patch`. It does not contain `expected_outputs`. Action kinds are `plan`, `write`, `review`, `text`, and `diagnostic`. A diagnostic is an explicitly authorized fixed recipe, not a permission to run arbitrary commands or an admission-time probe. Requester and approval references do not confer authority. Provider, model, profile ID, and profile digest must match the authoritative selected profile.

### 4.2 ExecutorProfile

An executor profile binds:

- Absolute executable path and executable-content digest.
- Declared and verified version.
- Provider and model selection.
- Fixed argument templates and allowed substitutions.
- Environment variable names and construction rules, not secret values.
- Working-directory and workspace rules.
- Timeout, output limits, retry policy, and stop behavior.
- Required and available capabilities.
- Capability evidence, target platform, validity interval, and invalidation conditions.

Environment filtering and prompt instructions alone are not proof of filesystem or network isolation.

Version inspection is an explicitly permitted fixed diagnostic action. Admission MUST NOT quietly execute a version probe.

Codex is the sole nominated real pilot provider. Its profile remains disabled until the target executable, version, and required native isolation are verified. No provider fallback is permitted.

Time durations use integer milliseconds; verification expiry timestamps use integer Unix epoch milliseconds. Capability evidence has exactly `name`, `status`, `evidence_digest`, `expires_at_ms`, and `platform`, all required and non-null. Required capabilities must have current, target-platform-matching evidence with status `enforced`. `observational` and `unsupported` do not satisfy required enforcement. Profile enablement does not replace either default-disabled execution gate.

### 4.3 ExecutionGrant

A grant binds:

- A backend-issued grant identity.
- Trusted local issuer reference.
- Requester/owner and session constraints.
- Exact action and profile digests.
- Policy identity/version.
- Issued/not-before/expiry bounds.
- Scope and finite use limit.
- Revocation state.

For the one-action pilot, a grant permits at most one committed claim. It is not an open-ended authorization to keep asking the model for work.

An outline approval, a legacy work grant, a native dialog response alone, or an authenticated phone answer is not an `ExecutionGrant`.

## 5. Canonical bytes and digests

This section specifies the execution encoding, not JSON canonicalization. Python sorted JSON and JavaScript JSON serialization are not an interoperability contract.

Before encoding, validate against the exact contract schema. Unknown fields, missing required fields, duplicate source keys, and invalid field types are errors. Parsing must reject duplicate keys before an ordinary object/map representation loses that information.

### 5.1 Value domain

Allowed values:

- Null.
- Booleans.
- Integers in `[-9007199254740991, 9007199254740991]`.
- Unicode strings without unpaired surrogates.
- Arrays.
- Objects with ASCII schema keys.

Object keys MUST be nonempty strings containing only U+0021–U+007E. The exact keys `__proto__`, `constructor`, and `prototype` are forbidden. Keys are sorted by their ASCII bytes. Contract records additionally require exact schema-field validation. Canonical record keys and identifier values are distinct validation concepts; both existing Codex template IDs are valid.

Not allowed:

- Floating-point encodings, including `1.0` and exponent notation on the wire.
- NaN or infinities.
- Negative zero as a wire number.
- Binary blobs, dates, arbitrary objects, or implicit string conversions.
- Unpaired UTF-16 surrogates.
- Duplicate or unknown schema keys.

A JavaScript validator must distinguish booleans from numbers, reject non-finite/non-integral/unsafe numbers, and reject `Object.is(value, -0)`. A strict wire parser must also reject disallowed numeric spellings; `JSON.parse` alone does not preserve that distinction.

JSON number tokens must match `0|-?[1-9][0-9]*` and lie within the safe integer range. Inspect numeric spelling before conversion. In particular, `-0` is invalid. String contents are not numeric tokens. Python integer zero is valid; JavaScript negative-zero Number values are invalid.

Python validation must not accept `bool` as an integer merely because it subclasses `int`.

Strings are encoded as UTF-8 without Unicode normalization. Precomposed and decomposed text therefore remain distinct.

Capability arrays are lexicographically sorted by UTF-8 bytes and duplicate-free before acceptance. Reject an unsorted capability array rather than silently changing a signed contract. Semantically ordered arrays preserve their order.

An execution JSON document may contain at most 2,097,152 UTF-8 bytes. Its canonical encoding may contain at most 2,097,152 bytes. Each string, including an object key, may contain at most 1,048,576 UTF-8 bytes. These are protocol limits, not implementation-specific allowances. Both wire parsing and in-memory encoding must enforce their applicable limits.

### 5.2 Byte grammar

All punctuation and tags below are literal ASCII bytes.

Let:

- `U(n)` be the shortest unsigned decimal encoding of nonnegative integer `n`: `0` or a nonzero digit followed by digits.
- `I(n)` be the shortest signed decimal encoding of a permitted integer, with `-` only for negative values.
- `UTF8(s)` be the strict UTF-8 bytes of string `s`.
- `C(v)` be the canonical encoding of value `v`.

The grammar is:

| Value | Encoding |
| --- | --- |
| null | `n` |
| false | `f` |
| true | `t` |
| integer `n` | `i` + `I(n)` + `;` |
| string `s` | `s` + `U(len(UTF8(s)))` + `:` + `UTF8(s)` |
| array `a` | `a` + `U(len(a))` + `:` + concatenated `C(element)` |
| object `o` | `o` + `U(number_of_keys)` + `:` + concatenated `C(key) + C(value)` |

Object entries are sorted by the ASCII bytes of their keys. Object keys use the same string encoding as string values. Collection lengths are entry counts, not byte lengths. String lengths are byte lengths, not character counts.

Arrays and objects have no opening or closing brackets, collection terminators, commas, or inter-entry separators. Only integers have a semicolon terminator. Strings terminate after their declared UTF-8 byte length; collections terminate after their declared entry count. No whitespace or newline is added.

Examples:

| Value | Canonical bytes, shown as text except where noted |
| --- | --- |
| null | `n` |
| false | `f` |
| 0 | `i0;` |
| -12 | `i-12;` |
| empty string | `s0:` |
| `"é"` | hex `73 32 3a c3 a9` |
| empty array | `a0:` |
| empty object | `o0:` |
| `[true, null]` | `a2:tn` |
| `{"b": 2, "a": 1}` | `o2:s1:ai1;s1:bi2;` |

These are encoding examples, not evidence that either implementation or a shared fixture has passed.

### 5.3 Domain-separated hashes

Compute SHA-256 over `ASCII("super-agent/execution-boundary/v1") || 0x00 || ASCII(p) || 0x00 || C(v)`. Both separators are single zero bytes, not slash characters or the two-character sequence backslash-zero. Return exactly 64 lowercase hexadecimal characters.

Both language APIs take the explicit purpose first and the value second: Python `execution_digest(domain, value)` and JavaScript `executionDigest(domain, value)`. Omitted domains and legacy argument order are invalid.

The only permitted purposes are `action`, `profile`, `policy`, `message`, `evidence`, `capability`, `grant`, `denial`, `result`, and `challenge`. Purpose names are case-sensitive. Unknown purposes, including `payload`, are errors. Session-envelope payload digests use `message`. Accepting a purpose does not waive validation of its associated contract.

Do not substitute one purpose for another. Schema versions remain inside the validated object as well as being constrained by the protocol.

Raw input and output artifact digests cover their exact bytes using the artifact store's verified SHA-256 convention. They are not hashes of a JSON string containing those bytes. Historical outline digests retain their existing convention.

The shared fixture must include complete valid contracts, expected canonical hex and digest values, and invalid inputs. It must cover non-ASCII strings, integer limits, unknown/duplicate keys, invalid Unicode, capability ordering, and field changes. Fixture agreement is a test requirement, not a result claimed here.

Every positive fixture vector includes literal `canonical_hex` and `digest_hex` expectations alongside its derivation record. Both implementations must match those literals. Derivation records alone are insufficient. Fixture generation and literal verification must use the frozen grammar and digest framing.

### 5.4 Approved minimal session envelopes

The ruling in `astra-alignment-protocol-ruling.md` specifies an exact six-key request `{session_id, sequence, operation, payload_digest, payload, mac}` and an exact nine-key response `{session_id, sequence, operation, request_digest, ok, code, payload, payload_digest, mac}`. HMAC-SHA256 covers the complete canonical five-key request body or eight-key response body, excluding only `mac`, with the respective prefix `super-agent/execution-session/v1/request\0` or `super-agent/execution-session/v1/response\0`; each `\0` denotes one NUL byte. Both payload digests use `execution_digest("message", payload)`. The response `request_digest` echoes the verified request's payload digest. Success uses `true/OK` and the unchanged operation result as payload, without an `id` or `result/error` wrapper.

The first completely authenticated request must have sequence 1 before its 48-character lowercase hex wire identity is bound. Subsequent authenticated requests use that identity and exactly the previous authenticated sequence plus one. Authenticated business denial consumes sequence and does not undo binding. U (no usable session), P (protocol/authentication failure), and F (unclassified internal or response-signing failure) do not produce authenticated business responses: they use bare errors where a reply is possible, with no numeric `id`; an existing private session is invalidated for P/F and cannot continue. Startup U does not insert an unsolicited stdout reply. B (explicit business denial after complete authentication) uses a nine-key response with `ok=false`, `code=EXECUTION_DENIED`, and an empty-object payload, without diagnostic fields; the session remains usable. Raw line parsing failures that never reach verification receive the ordinary unsigned format error and do not themselves invalidate the private session.

## 6. Policy, ledger, and lock ordering

The independent ledger owns these new tables:

- `execution_grants`
- `execution_grant_uses`
- `execution_actions`
- `action_intents`
- `execution_audit`

Receipt persistence belongs to this same ledger. This specification does not assert the name of an additional receipt table.

The ledger MUST use explicit SQLite transactions, foreign keys, bounded busy handling, and durable settings suitable for local authorization state. Migration or integrity failure denies execution.

Validate both the state root and database identity. Reject symlink or hard-link aliases that undermine identity, permissions, or locking. Do not silently create an alternative database after an error.

Apply the existing `control_lock.shared` / `exclusive` primitive to the new execution control directory. This is a separate lock namespace from server HOLD/RUN.

Lock order is always:

1. Obtain the execution control lock.
2. Open the ledger transaction.
3. Read current policy and authoritative grant/action state.
4. Validate, write as necessary, and commit or roll back.
5. Release the transaction and then the control lock.

Issuance, revocation, and policy replacement use the exclusive control lock. Claim consumption uses the shared control lock through transaction completion.

Never hold a SQLite transaction while waiting for a native dialog, subprocess, or user answer. Confirmation uses a durable, expiring challenge and a later transaction that revalidates all relevant state.

Permission failures, lock failures, busy timeouts, clock anomalies relevant to validity, and ambiguous storage results deny further launch. Do not fall back to an unlocked path.

## 7. Private main/backend session

Use the existing stdio transport. Do not add a listening service.

Trusted startup creates a random per-launch session key and passes it to the backend through a dedicated inherited pipe. It must not appear in argv, URLs, renderer state, ordinary environment configuration, logs, or status responses.

The private session must authenticate:

- Session identity and direction.
- Strictly advancing message sequence.
- Operation name.
- Exact canonical payload digest.
- Protocol version.

Use a standard keyed authenticator with constant-time verification. Concrete envelope fields and authenticator test vectors must agree between the JS broker and Python backend before wiring is enabled; this document does not claim that a baseline authenticated envelope exists.

Reject replays, skipped or unexpected session state, altered payloads, and messages from another session. Authenticate responses as well as privileged requests. Disconnect invalidates unconsumed session-bound launch authority.

The ordinary backend dispatcher rejects privileged execution methods regardless of whether their names are known. Renderer/phone handlers must not expose a generic authenticated-method forwarding interface.

This session proves main-process provenance, not human approval. The challenge workflow supplies the separate confirmation step.

`LocalVerifier` is a precedent for distrust of serialized claims. Its in-process object identity is not serializable JS/Python authentication.

The approved minimal session protocol keeps fd 3 as a channel for exactly the existing 32-byte key; it adds no handshake or identity bytes. JS generates the wire `session_id`. Python verifies the complete envelope, digest, MAC, and sequence 1 before binding that identity for the first time. Python's independently generated `session:` identity remains the ledger owner key and is not echoed on the wire; the two identities are fixed associations, not equal strings or a prefix conversion. Authentication failure invalidates the private session: it must not retain the key and reset sequence to resume. Rebuilding the broker requires a new key and identity and must not silently replay requests.

## 8. Protocol operations

All messages are schema-validated and bounded before processing. The implementation must define finite request/response, collection, string, challenge-count, and evidence-transfer limits. A missing limit must not mean unlimited.

Large prompts and evidence use protected artifact ingestion, not unbounded JSON messages.

The operation names below are new protocol names:

| Operation | Trusted request and effect |
| --- | --- |
| `execution.prepare_confirmation` | Resolve a proposed action against authoritative records; freeze bindings; prepare a single-use challenge |
| `execution.issue_grant` | Return the native-dialog result for a backend-issued challenge; revalidate and, only on confirmation, issue a grant |
| `execution.admit` | Return an advisory current eligibility result; never return launch authority |
| `execution.claim` | Atomically consume the permitted grant use and create an intent for the authoritative action |
| `execution.launch_check` | Recheck current state for that intent immediately before the adapter's local final checks and spawn |
| `execution.receipt` | Record a classified outcome and verified evidence references |
| `execution.revoke` | Revoke future use under the exclusive execution control lock |

All state-changing operations and evidence ingestion require the private session. Any status made available to ordinary callers must be separately allowlisted and sanitized.

### 8.1 Confirmation and issuance

1. The broker requests confirmation preparation.
2. The backend resolves the action, policy, outline, input, profile, and scope.
3. The backend creates a random, single-use, short-lived challenge bound to those identities and the owner session.
4. Main renders those exact trusted details in a native dialog.
5. Main returns the challenge result through the private session.
6. The backend checks expiry, single use, session, current policy, and all bindings.
7. Only an affirmative native result for an unchanged challenge may issue a grant.

Challenge expiry and grant lifetime must be finite, validated, and bounded by protected policy. Rejection, cancellation, staleness, or session loss issues no grant.

Do not hold locks or a database transaction while the dialog is open.

A renderer-supplied issuer, `approved: true`, phone confirmation flag, or grant ID cannot replace this exchange. Returning `{approved: true}` as historical UI status does not itself violate the rule; consuming it as launch authority does.

### 8.2 Admission

Admission may explain whether a frozen action could currently qualify. It MUST NOT reserve authority, consume a use, launch a diagnostic, or return a launch capability.

A positive admission becomes stale immediately and must not be cached as authorization.

### 8.3 Claim

`execution.claim(action_id)` uses `BEGIN IMMEDIATE` under the shared execution control lock.

In that transaction it must:

- Reread the immutable action and its digests.
- Validate owner and session.
- Reread policy identity and both enablement gates.
- Validate grant binding, validity window, revocation, and use limit.
- Validate current outline, input, profile, and workspace bindings.
- Enforce action/step uniqueness.
- Insert the grant-use record and launch intent together.
- Commit before returning any usable launch authorization.

A failed transaction consumes neither a grant use nor an intent.

The response provides short-lived, one-use, owner-session-bound launch authorization. The broker wraps it in a non-serializable `LaunchAuthority` held only in main.

Ordinary JSON lookalikes are invalid. Replaying a claim must not mint a second usable authority, including after a lost response. A lost response after commit is an unresolved intent, not permission to claim again.

### 8.4 Final launch check

Immediately before spawning:

1. Perform `execution.launch_check` for the claimed intent.
2. Recheck policy, grant, revocation, expiry, session, and immutable bindings.
3. Recheck the actual executable/profile and workspace locally.
4. Consume the broker's local one-use launch authority.
5. Invoke only the fixed adapter recipe.

A failed final check causes zero process launches. Record definitely-not-started when that fact is known.

The final check does not make SQLite commit and OS process creation atomic.

### 8.5 Receipt

A receipt identifies the action and intent, classified execution outcome, and verified evidence references. It must not accept a renderer assertion that a process ran or did not run.

Distinguish at least:

- Definitely not started.
- Started and completed.
- Started and failed or stopped.
- Uncertain whether started or completed.

Successful execution is not successful task acceptance, GitHub publication, or proof that every requested side effect occurred.

Duplicate receipt handling must be idempotent. Conflicting receipts must not silently replace history. Unknown outcomes block automatic retry.

## 9. Denials and safe result handling

Denials use typed, stable, non-secret-bearing reason codes. The following reason vocabulary defines the required distinctions; implementations must reconcile their exact exported code names before integration:

| Reason | Meaning |
| --- | --- |
| `EXECUTION_DISABLED` | Policy or trusted-startup code gate is off |
| `POLICY_INVALID` | Unreadable, insecure, malformed, unknown, or inconsistent policy |
| `STORAGE_UNSAFE` | State identity, permissions, or alias protection failed |
| `LOCK_UNAVAILABLE` | Required locking semantics or acquisition unavailable |
| `LEDGER_UNAVAILABLE` | Transaction, migration, integrity, or bounded busy failure |
| `INVALID_CONTRACT` | Schema, canonicalization, digest, or bound violation |
| `UNTRUSTED_SESSION` | Missing or invalid privileged provenance |
| `REPLAYED_MESSAGE` | Invalid sequence or reused authenticated message |
| `CONFIRMATION_REQUIRED` | No valid local challenge confirmation |
| `CHALLENGE_INVALID` | Missing, stale, changed, consumed, or wrong-session challenge |
| `GRANT_MISSING` | No authoritative grant |
| `GRANT_MISMATCH` | Grant does not authorize this exact action/owner |
| `GRANT_EXPIRED` | Outside validity interval |
| `GRANT_REVOKED` | Grant has been revoked |
| `GRANT_EXHAUSTED` | Use limit already consumed |
| `ACTION_CHANGED` | Outline, input, workspace baseline, or action binding changed |
| `PROFILE_CHANGED` | Executable, version, template, model, or profile changed |
| `POLICY_CHANGED` | Confirmation/claim policy no longer current |
| `CAPABILITY_UNSUPPORTED` | A required capability cannot be enforced |
| `ENTRY_DISABLED` | Provider, publication route, or independent runtime outside pilot |
| `CLOCK_UNTRUSTED` | Relevant validity checks cannot be trusted |
| `LAUNCH_AUTHORITY_INVALID` | Missing, forged, consumed, expired, or wrong-session authority |
| `OUTCOME_UNCERTAIN` | Durable intent exists without a definite safe resolution |
| `EVIDENCE_INVALID` | Evidence integrity, provenance, or storage failed |

Fail closed on an unknown denial/result code. Exceptions must not expose raw subprocess errors, prompts, paths containing secrets, environment values, or credentials.

Audit records contain IDs, decisions, safe classifications, and binding digests. They do not contain raw prompts, output, session keys, or secret values.

## 10. Output and evidence

Raw stdout/stderr must go to a bounded restricted spool, not renderer responses, progress events, or ordinary logs.

The trusted adapter must:

1. Enforce profile output and time limits.
2. Capture bounded bytes.
3. Classify truncation explicitly.
4. Import evidence through the privileged session or protected handles.
5. Verify content integrity using `ExecutionEvidenceStore`.
6. Persist artifact bytes and digest before committing a successful receipt.
7. Produce a separately identified sanitized derivative.

Do not accept a renderer-selected evidence path. Evidence storage failure after execution does not mean the process did not run.

Use existing `redaction.js::scrubText` plus exact-secret suppression for secrets supplied by the trusted adapter. Assemble bounded output before redaction so chunk-split synthetic secrets cannot leak.

Initially expose progress metadata only. Raw streaming is disabled.

Sanitization is defense in depth, not proof that arbitrary secrets can be recognized. Export and delivery use allowlisted sanitized representations. Block potentially secret-bearing patches rather than corrupting them and presenting the result as an executable patch.

The protected raw artifact and sanitized derivative have separate identities. Raw evidence is not automatically safe to publish.

## 11. Crash windows and retry rules

SQLite commit and OS process creation are not atomic.

| Window | Required interpretation |
| --- | --- |
| Before claim transaction commits | No committed authority consumption; transaction rollback leaves no use/intent |
| Claim committed, reply not delivered | Unresolved intent; do not replay into a fresh launch |
| Claim committed, process not yet spawned | Crash leaves uncertainty, even if the process probably never started |
| Final check denied with reliable local no-spawn evidence | Record definitely-not-started |
| Final check succeeded, crash before or during spawn | Uncertain; final check is not proof of spawn |
| Process started, adapter/backend disconnected | Process may continue; preserve unresolved intent |
| Process exited, evidence not durably imported | Execution may have occurred; no successful evidence-backed receipt |
| Evidence persisted, receipt not committed | Preserve artifacts and unresolved intent for reconciliation |
| Receipt committed, response lost | Return existing receipt idempotently; never launch again |

Disable automatic retries that could cause an unrecorded second execution. Existing work-loop retries must not turn an uncertain result into a new CLI start.

C1 records uncertainty. Full recovery orchestration is outside scope.

## 12. Revocation limits

Revocation takes the exclusive execution control lock and prevents later claims against that grant.

A final launch check reduces the claim-to-spawn race, but cannot eliminate the gap between the last check and OS process creation.

For an already running CLI:

- Stop is best effort and follows the profile's process-tree rules.
- A successful kill request is not proof that all descendants stopped.
- Side effects may already have occurred and are not rolled back.
- A network request already sent cannot be recalled.
- A grant's expiry is not proof of process termination.

A profile requiring instantaneous per-tool revocation is unsupported unless the actual CLI and platform enforce it. Prompt instructions do not establish that capability.

Server RUN revocation, `work.stop`, and execution-grant revocation remain distinct operations. Wiring may coordinate their effects but must not mislabel one as proof of another.

## 13. Entry coverage and pilot restrictions

Every discovered entry has a row in `execution-entry-inventory.md`. A guarded button does not prove that a low-level adapter is guarded.

Required pilot dispositions:

- All `planner.run` modes: boundary or disabled.
- Worker write/review: broker-mediated; `work.start` is insufficient.
- GitHub publication, repository creation, delivery, merge, sync, and low-level mutations: disabled.
- Share publication: disabled.
- Auxiliary `runAgy`, `agy -p /usage`, probes, and capture subprocesses: explicitly denied or separately bounded fixed diagnostics.
- Research and independent runtimes: outside pilot and unreachable from pilot entry points.
- Phone: may prepare work and request local confirmation; cannot issue execution grants.

The phone merge route that currently supplies `async () => true` must not remain an effective pilot mutation route. Historical phone approval/status responses may remain data.

Read-only metadata commands still execute programs or perform network activity. They must not become arbitrary-argument bypasses.

Capability evidence must classify each claim as enforced, observational, or unsupported. Until target-machine evidence exists, Codex remains disabled. Other providers remain disabled rather than serving as fallbacks.

## 14. Verification requirements

The new-files portion must be internally consistent and self-tested, but is not G1.

Required checks include:

- Python/JS agreement on shared canonical bytes and hashes.
- Strict rejection parity for invalid inputs.
- Default-disabled policy and code gate.
- Forged/missing authority denial.
- Challenge, session, sequence, replay, and disconnect tests.
- One committed claim/use under a real two-process race.
- Transaction rollback consuming neither use nor intent.
- Protected policy/database path and permission tests.
- Evidence integrity before receipt success.
- Explicit truncation and uncertain-outcome classification.
- Synthetic secrets absent from ordinary logs, UI, and sanitized export.

G1 additionally requires existing-file wiring, direct-call entry coverage, zero adapter calls on denied paths, verified capability dispositions, and unchanged HOLD/RUN regressions.

No tests or gates are reported as passed by this specification.

Python and JavaScript contract tests must consume the same fixture and compare canonical bytes and digests against every positive vector’s checked-in literals. Both must execute the invalid-input cases. A module-load failure, empty vector collection, or zero executed vector tests is a failure, not interoperability evidence.

The fixture now includes `envelope_vectors` for a revoke success pair, an authenticated business-denial pair, and a tampered-payload authentication failure. The independent recomputation provenance and supplied literals are recorded in `implementation/auth-vectors-recompute.md`; this does not report model-executed tests. This round's successful-envelope acceptance scope is revoke only, using real controlled action/grant prerequisites and the actual raw transport for acceptance. The six other operations retain their existing business payloads and responses; sealing those results is not business-contract migration or operation interoperability. **G1 未通过。** No successful-envelope acceptance or G-gate result is claimed here.

## 15. Open integration decisions

Before enabling wiring, reconcile this specification with the actual new modules and shared fixtures, including:

- Contract field names and schema versions.
- Authenticated envelope fields, authenticator encoding, and test vectors.
- Exact exported denial codes.
- Finite transport, lifetime, output, and storage limits.
- Actual artifact APIs and protected-root implementation.
- Platform lock support and executable identity checks.
- Native Codex isolation evidence and its expiration rules.
- Every unverified inventory entry.

An unresolved security-relevant mismatch is a reason to keep execution disabled, not permission to guess.
