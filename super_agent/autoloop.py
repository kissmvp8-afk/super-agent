"""Opt-in boundary for a caller-supplied agent-autoloop transport.

SUPPORTED: the *local normalized contract* below, exercised with an injected fake.
NOT VERIFIED: any live agent-autoloop endpoint, authentication scheme, response
schema, delivery guarantee, or execution outcome. No HTTP client, shell execution,
credential discovery, automatic retries, or real-action implementation is included.
A separately reviewed transport must translate its verified upstream API into this
contract. Enabling this adapter does not authorize the transport's external actions.

Transport.send receives a JSON-compatible envelope and returns a mapping containing
matching event_id, trace_id, destination, max_hops, a nondecreasing hop_count, and a
status in accepted/queued/running/completed/error/duplicate. error and duplicate
remain distinct. A reported completed status requires evidence, but is still only
an upstream assertion, not locally verified execution. Errors/unknown outcomes are
never converted into completion and consumed hop budgets are never rolled back.
Hop and deduplication memory lasts only for this adapter instance. Cross-process
or restart durability must be supplied by the enclosing orchestrator.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import json
from threading import RLock
from typing import Any, Mapping, Protocol


class AdapterError(RuntimeError):
    """Fail-closed local refusal or invalid upstream response."""


class TransportOutcomeUnknown(AdapterError):
    """Transport raised after dispatch; do not blindly retry the event."""


class EventTransport(Protocol):
    def send(self, envelope: Mapping[str, Any]) -> Mapping[str, Any]:
        """Translate a normalized envelope to a separately verified upstream API."""
        ...


@dataclass(frozen=True)
class EventReceipt:
    event_id: str
    trace_id: str
    destination: str
    hop_count: int
    max_hops: int
    status: str
    error: Any = None
    duplicate: bool = False
    evidence: str | None = None
    execution_verified: bool = False


def _identifier(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 256:
        raise AdapterError(f"{name} must be a nonempty string of at most 256 characters")
    return value


def _integer(value: Any, name: str, minimum: int = 0) -> int:
    if type(value) is not int or value < minimum:
        raise AdapterError(f"{name} must be an integer >= {minimum}")
    return value


class AutoLoopAdapter:
    """Serial, explicit-routing boundary; disabled unless enabled=True.

    allowed_destinations contains opaque configured route IDs, not URLs. Only the
    injected transport knows how to resolve them. All sends consume a hop before
    calling transport, including exceptions and malformed responses. Reusing an
    event ID is rejected without resending. Unknown/malformed outcomes quarantine
    their trace; this adapter has no reset or automatic recovery operation.
    For a continuing trace, pass its latest
    hop count; stale values cannot reset the local high-water mark.
    """

    def __init__(self, transport: EventTransport | None = None, *,
                 enabled: bool = False, allowed_destinations: tuple[str, ...] = (),
                 max_hops: int = 8):
        if type(enabled) is not bool:
            raise AdapterError("enabled must be a boolean")
        self._max_hops = _integer(max_hops, "max_hops", 1)
        if isinstance(allowed_destinations, str):
            raise AdapterError("allowed_destinations must be a collection of route IDs")
        self._routes = frozenset(_identifier(x, "destination") for x in allowed_destinations)
        self._enabled = enabled
        self._transport = transport
        self._hops: dict[str, int] = {}
        self._seen: set[str] = set()
        self._uncertain: set[str] = set()
        self._lock = RLock()

    def send(self, *, event_id: str, trace_id: str, destination: str,
             payload: Mapping[str, Any], hop_count: int = 0) -> EventReceipt:
        with self._lock:
            if not self._enabled or self._transport is None:
                raise AdapterError("agent-autoloop adapter is disabled or has no transport")
            event_id = _identifier(event_id, "event_id")
            trace_id = _identifier(trace_id, "trace_id")
            destination = _identifier(destination, "destination")
            if destination not in self._routes:
                raise AdapterError("destination is not explicitly allowed")
            hop_count = _integer(hop_count, "hop_count")
            if event_id in self._seen:
                raise AdapterError("event_id already attempted; refusing automatic resend")
            if trace_id in self._uncertain:
                raise AdapterError("trace has an unverified outcome; reconciliation required")
            previous = self._hops.get(trace_id, 0)
            if hop_count < previous:
                raise AdapterError("hop_count would reset the trace high-water mark")
            next_hop = hop_count + 1
            if next_hop > self._max_hops:
                raise AdapterError("trace hop limit exceeded")
            if not isinstance(payload, Mapping):
                raise AdapterError("payload must be a JSON object")
            try:
                # Strict JSON roundtrip detaches caller objects and rejects NaN.
                payload_copy = json.loads(json.dumps(dict(payload), allow_nan=False))
            except (TypeError, ValueError, OverflowError) as exc:
                raise AdapterError("payload must contain only JSON-compatible data") from exc
            envelope = dict(event_id=event_id, trace_id=trace_id,
                            destination=destination, payload=payload_copy,
                            hop_count=next_hop, max_hops=self._max_hops)
            self._hops[trace_id] = next_hop
            self._seen.add(event_id)
            try:
                response = self._transport.send(deepcopy(envelope))
            except Exception as exc:
                self._uncertain.add(trace_id)
                raise TransportOutcomeUnknown(
                    "transport failed; delivery outcome unknown, event and hop remain consumed"
                ) from exc
            try:
                receipt = self._parse(response, envelope)
            except Exception:
                self._uncertain.add(trace_id)
                raise
            self._hops[trace_id] = receipt.hop_count
            return receipt

    @staticmethod
    def _parse(response: Mapping[str, Any], request: Mapping[str, Any]) -> EventReceipt:
        if not isinstance(response, Mapping):
            raise AdapterError("transport response must be a mapping; outcome unverified")
        for key in ("event_id", "trace_id", "destination", "max_hops"):
            if response.get(key) != request[key] or type(response.get(key)) is not type(request[key]):
                raise AdapterError(f"response {key} does not match request")
        hops = _integer(response.get("hop_count"), "response hop_count")
        if not request["hop_count"] <= hops <= request["max_hops"]:
            raise AdapterError("response hop_count regressed or exceeded limit")
        status = response.get("status")
        if not isinstance(status, str) or status not in {
            "accepted", "queued", "running", "completed", "error", "duplicate"
        }:
            raise AdapterError("missing or unsupported response status")
        duplicate = response.get("duplicate", status == "duplicate")
        if type(duplicate) is not bool or (status == "duplicate" and not duplicate):
            raise AdapterError("invalid duplicate marker")
        error = deepcopy(response.get("error"))
        if status == "error" and error is None:
            raise AdapterError("error response requires error details")
        if error is not None and status not in {"error", "duplicate"}:
            raise AdapterError("conflicting success status and error details")
        evidence = response.get("evidence")
        if evidence is not None and (not isinstance(evidence, str) or not evidence.strip()):
            raise AdapterError("evidence must be a nonempty string when provided")
        if status == "completed" and not evidence:
            raise AdapterError("completed response requires upstream evidence")
        return EventReceipt(event_id=request["event_id"], trace_id=request["trace_id"],
                            destination=request["destination"], hop_count=hops,
                            max_hops=request["max_hops"], status=status, error=error,
                            duplicate=duplicate, evidence=evidence)
