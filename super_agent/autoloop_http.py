"""Disabled-by-default source client for agent-autoloop POST /v1/events.

Protocol and Event schema reviewed at upstream commit
22312e16419fc9f542a58044cfbb76f4aec80623 (docs/protocol.md and
protocol/schema.json). No live interoperability testing has been performed.

This is intentionally NOT autoloop.EventTransport: the actual HTTP response has
only event/duplicate/routed, not trace IDs, hop counts, or completion evidence.
submit_event preserves that distinction. A caller must maintain its own durable
hop/deduplication guard and supply hops explicitly; this module never resets it.
Source credentials are injected in memory only; no credential setup/discovery,
storage, logging, work claiming, execution, or completion polling is implemented.
Enabling the client is a code switch, not authorization to send real data.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
import re
from typing import Any, Mapping
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .autoloop import AdapterError, TransportOutcomeUnknown


class HTTPRejected(AdapterError):
    """HTTP failure; response body deliberately excluded to avoid leaking secrets."""

    def __init__(self, status: int):
        self.status = status
        super().__init__(f"event endpoint returned HTTP {status}; no retry performed")


@dataclass(frozen=True)
class HubEventReceipt:
    """Acknowledgment of ingestion only, never evidence of agent execution.

    duplicate and routed are independent: a duplicate can also have no routes.
    disposition gives duplicate precedence without discarding the routing list.
    """
    event: int
    duplicate: bool
    routed: tuple[str, ...]

    @property
    def disposition(self) -> str:
        return "duplicate" if self.duplicate else ("accepted" if self.routed else "unrouted")

    @property
    def execution_verified(self) -> bool:
        return False


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _endpoint(base_url: str) -> str:
    if not isinstance(base_url, str) or any(ord(c) <= 32 or ord(c) >= 127 for c in base_url):
        raise AdapterError("base URL must be plain ASCII without whitespace")
    try:
        parts = urlsplit(base_url)
        port = parts.port
    except ValueError:
        raise AdapterError("invalid loopback base URL") from None
    if (parts.scheme != "http" or parts.hostname not in {"127.0.0.1", "::1", "localhost"}
            or parts.username is not None or parts.password is not None
            or parts.path not in {"", "/"} or parts.query or parts.fragment
            or "?" in base_url or "#" in base_url or (port is not None and port < 1)):
        raise AdapterError("only loopback HTTP origins without credentials, path, query, or fragment are allowed")
    # Never resolve localhost through DNS or a user-controlled hosts entry.
    host = "[::1]" if parts.hostname == "::1" else "127.0.0.1"
    return f"http://{host}" + (f":{port}" if port is not None else "") + "/v1/events"


def _event_body(event: Mapping[str, Any]) -> bytes:
    if not isinstance(event, Mapping):
        raise AdapterError("event must be an object")
    event = dict(event)
    allowed = {"id", "type", "subject", "summary", "detail", "link", "hops"}
    if set(event) - allowed or not {"id", "type", "hops"} <= set(event):
        raise AdapterError("event requires id, type, explicit hops and only documented fields")
    for key, limit in (("id", 200), ("type", 64), ("subject", 100),
                       ("summary", 200), ("detail", 4000), ("link", 500)):
        value = event.get(key)
        if value is None and key not in {"id", "type"}:
            continue
        if not isinstance(value, str) or len(value) > limit or (key in {"id", "type"} and not value):
            raise AdapterError(f"invalid event {key}")
    if not re.fullmatch(r"[a-z][a-z0-9_.-]{0,63}", event["type"]):
        raise AdapterError("invalid event type")
    if event.get("subject") is not None and not re.fullmatch(r"[A-Za-z0-9#._:/@-]*", event["subject"]):
        raise AdapterError("invalid event subject")
    if event.get("link") and not re.fullmatch(r"https?://[\x21-\x7e]+", event["link"]):
        raise AdapterError("invalid event link")
    # The wire accepts larger depths but does not dispatch depths above eight.
    # Reject locally rather than submitting work known to exceed the guard.
    if type(event["hops"]) is not int or not 0 <= event["hops"] <= 8:
        raise AdapterError("hops must be an explicit integer from 0 through 8")
    return json.dumps(event, ensure_ascii=True, allow_nan=False).encode("utf-8")


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON field")
        result[key] = value
    return result


class EventsHTTPTransport:
    """Source endpoint client. opener, when supplied, must implement open().

    The default opener disables proxies and redirects. An injected opener is a
    trusted test/transport boundary and must enforce equivalent connection rules;
    this class cannot stop arbitrary injected code from doing I/O elsewhere.
    Calls never retry. Transport errors, malformed acknowledgments, and redirects
    mean an unknown outcome: reconcile externally before attempting another send.
    HTTP errors retain only their status, not body or original exception context.
    """
    def __init__(self, base_url: str = "http://127.0.0.1:8080", *,
                 token: str | None = None, enabled: bool = False,
                 timeout: float = 10.0, opener=None):
        if type(enabled) is not bool:
            raise AdapterError("enabled must be boolean")
        self._url = _endpoint(base_url)
        if token is not None and (not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9\-._~+/]+=*", token)):
            raise AdapterError("invalid Bearer token syntax")
        if type(timeout) not in {int, float} or not math.isfinite(timeout) or timeout <= 0:
            raise AdapterError("timeout must be positive and finite")
        self._token = token
        self._enabled = enabled
        self._timeout = timeout
        self._opener = opener

    def submit_event(self, event: Mapping[str, Any]) -> HubEventReceipt:
        if not self._enabled:
            raise AdapterError("HTTP event transport is disabled")
        if not self._token:
            raise AdapterError("caller-provided source Bearer token required")
        body = _event_body(event)
        request = Request(self._url, data=body, method="POST", headers={
            "Authorization": "Bearer " + self._token,
            "Content-Type": "application/json", "Accept": "application/json",
        })
        opener = self._opener or build_opener(ProxyHandler({}), _RejectRedirects())
        try:
            with opener.open(request, timeout=self._timeout) as response:
                status = response.status
                if response.geturl() != self._url:
                    raise TransportOutcomeUnknown("redirected response rejected; outcome unknown")
                if status != 200:
                    raise HTTPRejected(status)
                data = response.read(65537)
                if len(data) > 65536:
                    raise ValueError("response too large")
                decoded = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_object)
                if (not isinstance(decoded, dict) or type(decoded.get("event")) is not int
                        or not 1 <= decoded["event"] <= 9007199254740991
                        or type(decoded.get("duplicate")) is not bool
                        or not isinstance(decoded.get("routed"), list)
                        or any(not isinstance(x, str) or not x or len(x) > 200 for x in decoded["routed"])):
                    raise ValueError("invalid event acknowledgment")
                return HubEventReceipt(decoded["event"], decoded["duplicate"], tuple(decoded["routed"]))
        except HTTPError as exc:
            status = exc.code
            try:
                exc.close()
            except Exception:
                pass  # Python 3.10/3.11 HTTPError(fp=None).close() raises KeyError; keep HTTP mapping
            if 300 <= status < 400 or status >= 500:
                raise TransportOutcomeUnknown(f"HTTP {status}; outcome unknown, no retry performed") from None
            raise HTTPRejected(status) from None
        except HTTPRejected as exc:
            if 300 <= exc.status < 400 or exc.status >= 500:
                raise TransportOutcomeUnknown(f"HTTP {exc.status}; outcome unknown, no retry performed") from None
            raise
        except Exception:
            # Do not propagate injected opener messages: they may contain tokens.
            raise TransportOutcomeUnknown("event acknowledgment unavailable or invalid; outcome unknown, no retry performed") from None
