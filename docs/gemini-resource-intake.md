# Gemini resource collection: intake interface (stage 6)

**Interface and default-off code only. Nothing runs Gemini, and nothing is scheduled or connected.** Code: `super_agent/resource_intake.py`,
command line `tools/intake_resource_batch.py`.

## 1. What Gemini can do through this interface, and what it cannot

Gemini (or any other collector) hands over **one JSON file**. The interface turns each item into a **pending candidate (待审)** in the
resource catalog's review queue. That's all. It cannot:

- decide, select, reject or defer anything (the intake holds a `ReviewQueueSink` bound to one tenant and scope, exposing only
  `enqueue_batch`; there is no path to `decide`);
- change an existing candidate or a decision (the catalog's proposal step returns an existing candidate unchanged);
- export, publish or push to the public index, deploy, run code, fetch a URL or send a message (the module imports no network,
  process or file-system module; a test checks the imports and the calls);
- set any status: a `state`, `decision` or any other extra field refuses the whole batch.

The owner reviews pending candidates through the existing card flow (resource review queue). An item that Gemini proposes and the
owner never answers stays pending.

## 2. Batch format

```json
{"collector": "gemini", "batch_id": "2026-11-14-a", "generated_at": "2026-11-14T08:00:00Z",
 "items": [{"repository": "owner/tool", "revision": "<40 or 64 lowercase hex: a fixed commit>",
            "summary": "what it does, plain text", "category": "cli", "license_id": "Apache-2.0"}]}
```

- Exactly these keys, at the batch and at each item. Strict JSON: UTF-8, no byte order mark, no duplicate key, no `NaN`.
- `generated_at` must be a **real** date and time (`2026-99-99`, `02-30`, a non-leap `02-29`, `24:00:00` are refused). Nesting too
  deep for the JSON parser is a refusal (`IntakeError`), not a crash.
- At most 256 KiB and 50 items; summary ≤ 2000 characters, category and license ≤ 64; text that `KnowledgeStore` would refuse
  (control characters, …) is refused.
- `repository`: `owner/name` or a GitHub URL of it (normalized to lowercase `owner/name`); anything else is refused. `revision` must be
  a fixed full commit: the owner reviews exactly that version.
- The same `(repository, revision)` twice in one batch is refused.

## 3. Rules

- **All or nothing:** the whole batch is validated before the first write; a single bad item refuses the batch and nothing is written.
  Writing is **one SQLite write transaction** (`BEGIN IMMEDIATE`): the ledger lookup, every proposal and the ledger entry commit
  together or not at all. A failure in the middle (a disk error after some proposals, a failed ledger write) leaves no candidate and
  no ledger entry, and the same batch can be submitted again. Concurrent submissions are serialized by SQLite's write lock.
- **Idempotent, per tenant and scope:** a batch is identified by `(tenant, scope_kind, scope_id, collector, batch_id)`. The same bytes
  again in the same tenant and scope return the first receipt (`repeated: true`) and write nothing; the same id with different content
  is refused there. Another tenant or project using the same batch id is a separate batch and never sees the first one's receipt. The
  ledger (`resource_intake_batches`) is append-only. The ledger's real definition is checked, token by token (`super_agent/sql_tokens.py`: comments and layout do not matter,
  `TEXTNOTNULL` is not `TEXT NOT NULL`), not only its column names: the table's own SQL (key
  order, NOT NULLs, types, defaults, CHECKs, `WITHOUT ROWID`), the two append-only triggers with their exact bodies, and no other
  trigger or index on it. A table of any other layout (e.g. keyed only by collector and batch id, or with a same-named trigger that
  does nothing) is refused rather than reused. A first creation racing another service's is tolerated (`IF NOT EXISTS`, then the
  same strict check). The sink requires the caller's grant for its scope.
- **Provenance:** each candidate records `analysis_source = "<collector>:<batch_id>"`.
- **Default off:** `ResourceIntake(..., enabled=False)`; the command line needs `--enable`.
- Gemini's own text is untrusted. It is stored as the candidate summary for the owner to read; it does not decide anything and is not
  executed or followed.

## 4. Where it plugs in

    <Gemini produces batch.json>  →  python tools/intake_resource_batch.py --db <catalog.sqlite> --tenant <tenant> --file batch.json --enable
                                  →  pending candidates  →  resource review queue (owner's card)  →  owner's decision

Running Gemini itself, its credentials and its schedule are outside this repository. Its output arrives as a file. Before enabling,
the operator decides who may place batch files and which tenant/project the intake writes to.

## 5. Tests (`tests/test_resource_intake.py`)

Every item enters as pending, with provenance and URL normalization; the same batch again changes nothing; a reused id with other
content is refused; an existing decision is never changed; any bad item (status or decision field, short or upper-case revision, a
non-GitHub URL, empty or long text, a missing key) or a bad batch (duplicate key, NaN, other collector, no or too many items, the same
item twice, a bad time, too large, an extra key) refuses everything and writes nothing; off unless enabled; the module reaches nothing
but proposing (imports and calls checked); the ledger is append-only; the command line is off by default.
Ledger layout: eleven tables with the right column names but other constraints (no key, a key without the scope, another order or a
missing part, nullable columns, another type, a default, a CHECK, a hiding UNIQUE, `WITHOUT ROWID`), a same-named no-op trigger, a
missing, extra or differently-bodied trigger and an extra index are each refused with the rolled-back connection left usable; a
first creation that loses a race to another service is accepted. Lexical look-alikes (a run-together type, a run-together column name, a trigger
whose message differs) are refused; the same definition with comments and another layout is accepted. Batch time and nesting: three real dates accepted (including a
leap day), thirteen impossible or mis-formatted ones refused; three deeply nested documents refused as `IntakeError`.
Isolation: the same batch id in another tenant or project is separate (no refusal, no replayed receipt, candidates not visible across
tenants); a sink without a grant for its scope and a ledger without tenant/scope columns are refused. All or nothing: a failure on the
third proposal or a failed ledger write leaves nothing and the batch can be retried; proposing outside a write transaction is refused.
Concurrency (separate connections, released together): six identical submissions take the batch exactly once with one receipt; five
different contents under one id have one winner; overlapping batches create each candidate once; two tenants each get their own batch.
