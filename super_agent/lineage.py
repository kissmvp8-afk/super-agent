"""Durable LOCAL lineage and delivery integrity, not caller authentication.

No network, model, tokens, automatic retry, or live hub integration is implemented.
A trusted ingress must authenticate and authorize genuinely new root work before
calling create_root; child messages must use create_child. Never expose the root
writer to untrusted event payloads. This API is NOT an enforcement boundary against untrusted callers:
parent_event_id is caller-selected. An authenticated scheduler MUST verify the
actual causal parent of every child; otherwise a caller could reattach work to a
root/ancestor to forge a smaller depth. Merely authenticating the sender is not
enough. Never accept lineage or parent identity directly from untrusted payloads.
A process with database/file access can also defeat these checks. Keep the same database across restarts; deleting it is not recovery.

MAX_HOPS bounds causal edges, not model calls or review rounds. Root depth is 0;
children derive their depth from persisted parents, never caller-supplied counters.
A claim is committed before delivery. Crashes therefore leave a quarantined chain,
not a retryable delivery. There are no leases or automatic resets. Reconciliation
requires evidence supplied and verified by the trusted integration; this local
module cannot verify external evidence. Accepted/queued/running are NOT complete.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import re
from pathlib import Path
import secrets
import sqlite3
from typing import Any, Mapping
import uuid

MAX_HOPS = 8


class LineageError(RuntimeError):
    """Fail-closed ledger refusal."""


class DuplicateEvent(LineageError):
    """Identity already exists with identical content; never resend."""


class EventConflict(LineageError):
    """Identity already exists with different content or lineage."""


@dataclass(frozen=True)
class LineageEvent:
    event_id: str
    chain_id: str
    root_event_id: str
    parent_event_id: str | None
    depth: int
    destination: str
    payload_sha256: str
    status: str
    evidence: str | None

    @property
    def completed(self) -> bool:
        return self.status == "completed"


def _text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 4096:
        raise LineageError(f"{label} must be a nonempty string (maximum 4096 characters)")
    return value


def _payload(payload: Mapping[str, Any]) -> tuple[str, str]:
    if not isinstance(payload, Mapping):
        raise LineageError("payload must be a JSON object")
    # Reject non-string keys rather than silently coercing identity-bearing data.
    def validate(value):
        if isinstance(value, dict):
            if any(not isinstance(key, str) for key in value):
                raise ValueError("JSON object keys must be strings")
            for item in value.values():
                validate(item)
        elif isinstance(value, (list, tuple)):
            for item in value:
                validate(item)
    try:
        value = dict(payload)
        validate(value)
        encoded = json.dumps(value, sort_keys=True, separators=(",", ":"),
                             ensure_ascii=True, allow_nan=False)
    except (TypeError, ValueError, OverflowError, RecursionError) as exc:
        raise LineageError("payload must contain only finite JSON-compatible data") from exc
    return encoded, hashlib.sha256(encoded.encode("utf-8")).hexdigest()


class LineageLedger:
    """SQLite transactions serialize independent processes; no shared connection.

    allow_root_creation is an explicit trusted-writer configuration, NOT an auth
    credential. The integration must not choose it from a request body. It must
    also establish that root authorization evidence describes independent work,
    not a continuing child re-labelled to bypass the causal limit.
    """
    def __init__(self, path: str | Path, *, allow_root_creation: bool = False):
        if type(allow_root_creation) is not bool:
            raise LineageError("allow_root_creation must be boolean")
        if str(path) == ":memory:":
            raise LineageError("a persistent database path is required")
        self.path = str(Path(path).absolute())
        self._allow_roots = allow_root_creation
        with self._transaction() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS lineage_events (
                event_id TEXT PRIMARY KEY, chain_id TEXT NOT NULL,
                root_event_id TEXT NOT NULL, parent_event_id TEXT REFERENCES lineage_events(event_id),
                depth INTEGER NOT NULL CHECK(depth BETWEEN 0 AND 8),
                destination TEXT NOT NULL, payload_json TEXT NOT NULL,
                payload_sha256 TEXT NOT NULL, status TEXT NOT NULL,
                nonce TEXT, evidence TEXT,
                CHECK((depth=0 AND parent_event_id IS NULL AND root_event_id=event_id)
                   OR (depth>0 AND parent_event_id IS NOT NULL)))""")
            db.execute("CREATE INDEX IF NOT EXISTS lineage_chain ON lineage_events(chain_id)")
            db.execute("""CREATE TABLE IF NOT EXISTS lineage_audit (
                seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL,
                previous_status TEXT, status TEXT NOT NULL, evidence TEXT)""")

    @contextmanager
    def _transaction(self):
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def _row(db, event_id):
        row = db.execute("SELECT * FROM lineage_events WHERE event_id=?", (event_id,)).fetchone()
        if row is None:
            raise LineageError("unknown event identity")
        return row

    @staticmethod
    def _event(row):
        return LineageEvent(**{key: row[key] for key in LineageEvent.__dataclass_fields__})

    @staticmethod
    def _duplicate(db, event_id, parent, destination, digest):
        row = db.execute("SELECT * FROM lineage_events WHERE event_id=?", (event_id,)).fetchone()
        if row is not None:
            if (row["parent_event_id"], row["destination"], row["payload_sha256"]) != (
                    parent, destination, digest):
                raise EventConflict("event identity conflicts with persisted content or parent; no resend")
            raise DuplicateEvent("event identity already persisted; no new edge or resend")

    @staticmethod
    def _unblocked(db, chain_id):
        if db.execute("SELECT 1 FROM lineage_events WHERE chain_id=? AND status IN ('claimed','uncertain')",
                      (chain_id,)).fetchone():
            raise LineageError("chain quarantined: delivery outcome requires evidence-backed reconciliation")

    def create_root(self, *, event_id: str, payload: Mapping[str, Any],
                    authorized: bool, authorization_evidence: str) -> LineageEvent:
        if not self._allow_roots or authorized is not True:
            raise LineageError("new roots require explicitly authorized trusted ingress")
        event_id = _text(event_id, "event_id")
        evidence = _text(authorization_evidence, "authorization_evidence")
        encoded, digest = _payload(payload)
        with self._transaction() as db:
            self._duplicate(db, event_id, None, "", digest)
            db.execute("INSERT INTO lineage_events VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                       (event_id, str(uuid.uuid4()), event_id, None, 0, "", encoded,
                        digest, "root", None, evidence))
            db.execute("INSERT INTO lineage_audit(event_id,status,evidence) VALUES (?,?,?)",
                       (event_id, "root", evidence))
            return self._event(self._row(db, event_id))

    def create_child(self, *, event_id: str, parent_event_id: str,
                     destination: str, payload: Mapping[str, Any]) -> LineageEvent:
        event_id = _text(event_id, "event_id")
        parent_event_id = _text(parent_event_id, "parent_event_id")
        destination = _text(destination, "destination")
        encoded, digest = _payload(payload)
        with self._transaction() as db:
            self._duplicate(db, event_id, parent_event_id, destination, digest)
            parent = self._row(db, parent_event_id)
            self._unblocked(db, parent["chain_id"])
            if parent["status"] != "root" and not (
                    parent["status"] == "completed" and parent["evidence"]):
                raise LineageError("parent must be a root or completed with execution evidence")
            if parent["depth"] >= MAX_HOPS:
                raise LineageError("MAX_HOPS=8 causal limit reached; no reset or replacement root")
            db.execute("INSERT INTO lineage_events VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                       (event_id, parent["chain_id"], parent["root_event_id"], parent_event_id,
                        parent["depth"] + 1, destination, encoded, digest, "pending", None, None))
            db.execute("INSERT INTO lineage_audit(event_id,status) VALUES (?,?)", (event_id, "pending"))
            return self._event(self._row(db, event_id))

    def get(self, event_id: str) -> LineageEvent:
        with self._transaction() as db:
            return self._event(self._row(db, _text(event_id, "event_id")))

    def claim_delivery(self, event_id: str) -> str:
        """Return a one-use ownership nonce; commit BEFORE making any transport call."""
        with self._transaction() as db:
            row = self._row(db, _text(event_id, "event_id"))
            self._unblocked(db, row["chain_id"])
            if row["status"] != "pending":
                raise LineageError("delivery already claimed or resolved; no resend")
            parent = self._row(db, row["parent_event_id"])
            if parent["status"] != "root" and not (
                    parent["status"] == "completed" and parent["evidence"]):
                raise LineageError("parent no longer has evidenced completion; refusing delivery")
            nonce = secrets.token_hex(32)
            db.execute("UPDATE lineage_events SET status='claimed',nonce=? WHERE event_id=?", (nonce, event_id))
            db.execute("INSERT INTO lineage_audit(event_id,previous_status,status) VALUES (?,?,?)",
                       (event_id, "pending", "claimed"))
            return nonce

    @staticmethod
    def _outcome(status, evidence):
        if status not in {"accepted", "queued", "running", "completed", "error", "duplicate", "uncertain"}:
            raise LineageError("unsupported delivery outcome")
        if evidence is not None:
            _text(evidence, "evidence")
        if status == "completed" and not evidence:
            raise LineageError("completion requires execution evidence, not HTTP acceptance")

    def record_outcome(self, event_id: str, *, nonce: str, status: str,
                       evidence: str | None = None) -> LineageEvent:
        """Record the claim holder's observation. Invalid reports leave quarantine."""
        self._outcome(status, evidence)
        with self._transaction() as db:
            row = self._row(db, _text(event_id, "event_id"))
            if (row["status"] != "claimed" or not isinstance(nonce, str)
                    or not re.fullmatch(r"[0-9a-f]{64}", nonce)
                    or not isinstance(row["nonce"], str)
                    or not secrets.compare_digest(row["nonce"], nonce)):
                raise LineageError("no matching outstanding delivery claim")
            return self._transition(db, row, status, evidence)

    @staticmethod
    def _transition(db, row, status, evidence):
        db.execute("UPDATE lineage_events SET status=?,nonce=NULL,evidence=? WHERE event_id=?",
                   (status, evidence, row["event_id"]))
        db.execute("INSERT INTO lineage_audit(event_id,previous_status,status,evidence) VALUES (?,?,?,?)",
                   (row["event_id"], row["status"], status, evidence))
        return LineageLedger._event(LineageLedger._row(db, row["event_id"]))

    def reconcile(self, event_id: str, *, status: str, evidence: str) -> LineageEvent:
        """Trusted evidence review only. Never reopens delivery or refunds a hop.

        Also records later execution evidence for accepted/queued/running/duplicate events.
        Duplicate ingestion is not a terminal execution outcome.
        Terminal states cannot be overwritten. The integration must verify evidence
        for this exact identity; a nonempty string alone is not authentication.
        """
        self._outcome(status, evidence)
        _text(evidence, "evidence")
        if status == "uncertain":
            raise LineageError("reconciliation must establish a known outcome")
        with self._transaction() as db:
            row = self._row(db, _text(event_id, "event_id"))
            if row["status"] not in {"claimed", "uncertain", "accepted", "queued", "running", "duplicate"}:
                raise LineageError("event is not awaiting reconciliation")
            return self._transition(db, row, status, evidence)
