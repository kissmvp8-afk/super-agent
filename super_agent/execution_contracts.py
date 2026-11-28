"""Execution Boundary v1 contracts.

Canonical grammar, concatenated without whitespace or collection brackets:
    null        n
    false       f
    true        t
    integer     i<shortest signed decimal>;
    string      s<UTF-8 byte length>:<UTF-8 bytes>
    array       a<element count>:<encoded elements>
    object      o<entry count>:<encoded key><encoded value>...

Keys are nonempty printable ASCII, excluding __proto__, constructor, prototype,
and are sorted by ASCII bytes. Strings undergo no Unicode normalization.
Integers use the interoperable JavaScript safe-integer range.

Digest input:
    b"super-agent/execution-boundary/v1\\0" +
    ASCII-domain + b"\\0" + canonical bytes

Record constructors validate schemas; canonical encoding alone does not.
"""

import dataclasses
import hashlib
import json
import os
import re
from dataclasses import dataclass

MAX_INTEGER = (1 << 53) - 1
MAX_DOCUMENT = 2097152
MAX_STRING = 1048576
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_CAP = re.compile(r"[a-z][a-z0-9_.-]{0,79}\Z")
_DOMAIN = frozenset({
    "action", "profile", "policy", "message", "evidence", "capability",
    "grant", "denial", "result", "challenge",
})
_FORBIDDEN_KEYS = frozenset({"__proto__", "constructor", "prototype"})


class ExecutionDenied(Exception):
    """A classified denial, never an underlying exception's message."""

    def __init__(self, code="execution_denied"):
        if not isinstance(code, str) or not _CAP.fullmatch(code):
            code = "execution_denied"
        self.code = code
        super().__init__(code)


def require(condition, code="invalid_contract"):
    if not condition:
        raise ExecutionDenied(code)


def text(value, *, maximum=4096):
    require(type(value) is str)
    try:
        encoded = value.encode("utf-8", "strict")
    except UnicodeError:
        raise ExecutionDenied("invalid_unicode") from None
    require(len(encoded) <= maximum)
    return value


def nonempty_text(value):
    text(value)
    require(bool(value))
    return value


def identifier(value):
    text(value, maximum=200)
    require(bool(_ID.fullmatch(value)))
    return value


def sha256_id(value):
    require(type(value) is str and bool(_SHA.fullmatch(value)))
    return value


def integer(value, minimum=0, maximum=MAX_INTEGER):
    require(type(value) is int and minimum <= value <= maximum)
    return value


def ordered_names(value):
    require(type(value) is tuple)
    require(all(type(item) is str and _CAP.fullmatch(item) for item in value))
    require(value == tuple(sorted(set(value))))
    return value


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "duplicate_key")
            result[key] = value
        return result

    def invalid_number(_):
        raise ExecutionDenied("invalid_number")

    def parse_integer(token):
        require(token != "-0", "invalid_number")
        return integer(int(token), -MAX_INTEGER, MAX_INTEGER)

    try:
        if isinstance(raw, bytes):
            require(len(raw) <= MAX_DOCUMENT, "document_too_large")
            raw = raw.decode("utf-8", "strict")
        require(type(raw) is str)
        require(len(raw.encode("utf-8")) <= MAX_DOCUMENT, "document_too_large")
        value = json.loads(
            raw,
            object_pairs_hook=pairs,
            parse_int=parse_integer,
            parse_float=invalid_number,
            parse_constant=invalid_number,
        )
        canonical_execution_bytes(value)
        return value
    except ExecutionDenied:
        raise
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise ExecutionDenied("invalid_document") from None


def canonical_execution_bytes(value):
    output = bytearray()

    def emit(data):
        require(len(output) + len(data) <= MAX_DOCUMENT, "document_too_large")
        output.extend(data)

    def encode(item, depth):
        require(depth <= 32, "document_too_deep")
        if item is None:
            emit(b"n")
        elif type(item) is bool:
            emit(b"t" if item else b"f")
        elif type(item) is int:
            integer(item, -MAX_INTEGER, MAX_INTEGER)
            emit(b"i" + str(item).encode("ascii") + b";")
        elif type(item) is str:
            data = text(item, maximum=MAX_STRING).encode("utf-8")
            emit(b"s" + str(len(data)).encode("ascii") + b":")
            emit(data)
        elif type(item) in (list, tuple):
            require(len(item) <= 10000)
            emit(b"a" + str(len(item)).encode("ascii") + b":")
            for part in item:
                encode(part, depth + 1)
        elif type(item) is dict:
            require(len(item) <= 1000)
            for key in item:
                require(type(key) is str and bool(key), "invalid_key")
                text(key, maximum=MAX_STRING)
                require(
                    key not in _FORBIDDEN_KEYS
                    and all(0x21 <= ord(char) <= 0x7e for char in key),
                    "invalid_key",
                )
            emit(b"o" + str(len(item)).encode("ascii") + b":")
            for key in sorted(item):
                encode(key, depth + 1)
                encode(item[key], depth + 1)
        else:
            raise ExecutionDenied("invalid_type")

    try:
        encode(value, 0)
        return bytes(output)
    except RecursionError:
        raise ExecutionDenied("document_too_deep") from None


def execution_digest(domain, value):
    require(type(domain) is str and domain in _DOMAIN)
    return hashlib.sha256(
        b"super-agent/execution-boundary/v1\0"
        + domain.encode("ascii") + b"\0" + canonical_execution_bytes(value)
    ).hexdigest()


def _plain(value):
    if dataclasses.is_dataclass(value):
        return {
            field.name: _plain(getattr(value, field.name))
            for field in dataclasses.fields(value)
        }
    if type(value) is tuple:
        return [_plain(item) for item in value]
    return value


class Record:
    def to_dict(self):
        return _plain(self)

    @property
    def digest(self):
        return execution_digest(self.DOMAIN, self.to_dict())

    @classmethod
    def from_dict(cls, value):
        require(type(value) is dict)
        expected = {field.name for field in dataclasses.fields(cls)}
        require(set(value) == expected, "invalid_schema")
        converted = dict(value)
        for name in getattr(cls, "TUPLES", ()):
            require(type(converted[name]) is list)
            converted[name] = tuple(converted[name])
        return cls(**converted)


@dataclass(frozen=True)
class CapabilityEvidence(Record):
    DOMAIN = "capability"

    name: str
    status: str
    evidence_digest: str
    expires_at_ms: int
    platform: str

    def __post_init__(self):
        nonempty_text(self.name)
        require(
            type(self.status) is str
            and self.status in ("enforced", "observational", "unsupported")
        )
        sha256_id(self.evidence_digest)
        integer(self.expires_at_ms)
        nonempty_text(self.platform)


@dataclass(frozen=True)
class ExecutorProfile(Record):
    """A deliberately narrow stdin-only, no-retry v1 profile.

    argv contains only fixed public arguments. Dynamic model selection belongs
    in a separately digested profile. Credential values never belong here.
    Durations and verification expiries use integer milliseconds.
    """

    DOMAIN = "profile"
    TUPLES = ("argv", "environment_names", "capabilities")

    schema_version: int
    profile_id: str
    provider: str
    model: str
    enabled: bool
    executable_path: str
    executable_sha256: str
    declared_version: str
    verified_version: str
    argv_template_id: str
    argv: tuple
    environment_names: tuple
    environment_policy: str
    cwd_rule: str
    timeout_ms: int
    output_limit_bytes: int
    retry_limit: int
    stop_policy: str
    platform: str
    capabilities: tuple
    verification_expires_at_ms: int

    @classmethod
    def from_dict(cls, value):
        require(type(value) is dict)
        copied = dict(value)
        require(type(copied.get("capabilities")) is list)
        copied["capabilities"] = [
            CapabilityEvidence.from_dict(item)
            for item in copied["capabilities"]
        ]
        return super().from_dict(copied)

    def __post_init__(self):
        require(type(self.schema_version) is int and self.schema_version == 1)
        for value in (
            self.profile_id, self.provider, self.model, self.argv_template_id,
            self.declared_version, self.verified_version, self.platform,
        ):
            identifier(value)
        require(type(self.enabled) is bool)
        text(self.executable_path)
        require(os.path.isabs(self.executable_path))
        require("\0" not in self.executable_path)
        sha256_id(self.executable_sha256)
        require(self.declared_version == self.verified_version)
        require(type(self.argv) is tuple and len(self.argv) <= 64)
        for arg in self.argv:
            text(arg, maximum=1024)
            require("\0" not in arg)
        require(type(self.environment_names) is tuple)
        require(self.environment_names == tuple(sorted(set(self.environment_names))))
        for name in self.environment_names:
            require(
                type(name) is str
                and re.fullmatch(r"[A-Z_][A-Z0-9_]{0,79}", name) is not None
            )
        require(self.environment_policy == "minimal-v1")
        require(self.cwd_rule == "bound-workspace")
        integer(self.timeout_ms, 1)
        integer(self.output_limit_bytes, 1, 2 * 1024 * 1024)
        require(type(self.retry_limit) is int and self.retry_limit == 0)
        require(self.stop_policy == "process-group-best-effort")
        require(type(self.capabilities) is tuple)
        require(all(type(item) is CapabilityEvidence for item in self.capabilities))
        names = tuple(item.name for item in self.capabilities)
        require(len(set(names)) == len(names))
        require(names == tuple(sorted(names, key=lambda name: name.encode("utf-8"))))
        integer(self.verification_expires_at_ms)


@dataclass(frozen=True)
class ActionSpec(Record):
    DOMAIN = "action"
    TUPLES = ("requested_capabilities",)

    schema_version: int
    action_id: str
    requester_ref: str
    request_id: str
    task_id: str
    attempt_id: str
    step_id: str
    kind: str
    outline_version: int
    outline_digest: str
    approval_ref: object
    workspace_id: str
    workspace_baseline_digest: str
    input_artifact_digest: str
    profile_digest: str
    argv_template_id: str
    requested_capabilities: tuple
    expected_output_class: str
    credential_ref: object
    provider: str
    model: str
    profile_id: str

    def __post_init__(self):
        require(type(self.schema_version) is int and self.schema_version == 1)
        for value in (
            self.action_id, self.request_id, self.task_id, self.attempt_id,
            self.step_id, self.workspace_id, self.argv_template_id,
        ):
            identifier(value)
        for value in (
            self.requester_ref, self.provider, self.model, self.profile_id,
        ):
            nonempty_text(value)
        require(
            type(self.kind) is str
            and self.kind in ("plan", "write", "review", "text", "diagnostic")
        )
        if self.approval_ref is None:
            require(self.kind == "diagnostic")
        else:
            nonempty_text(self.approval_ref)
        integer(self.outline_version, 1)
        for value in (
            self.outline_digest, self.workspace_baseline_digest,
            self.input_artifact_digest, self.profile_digest,
        ):
            sha256_id(value)
        ordered_names(self.requested_capabilities)
        require(
            type(self.expected_output_class) is str
            and self.expected_output_class in (
                "text", "report", "workspace-change", "patch",
            )
        )
        if self.credential_ref is not None:
            identifier(self.credential_ref)
            require(self.credential_ref.startswith("credential:"))


@dataclass(frozen=True)
class ExecutionGrant(Record):
    DOMAIN = "grant"

    schema_version: int
    grant_id: str
    action_id: str
    action_digest: str
    executor_profile_digest: str
    policy_digest: str
    owner_session: str
    trusted_issuer_ref: str
    issued_at: int
    expires_at: int
    use_limit: int

    def __post_init__(self):
        require(type(self.schema_version) is int and self.schema_version == 1)
        for value in (
            self.grant_id, self.action_id, self.owner_session,
            self.trusted_issuer_ref,
        ):
            identifier(value)
        require(self.trusted_issuer_ref.startswith("local-main:"))
        for value in (
            self.action_digest, self.executor_profile_digest, self.policy_digest,
        ):
            sha256_id(value)
        integer(self.issued_at, 1)
        integer(self.expires_at, self.issued_at + 1, self.issued_at + 120)
        require(type(self.use_limit) is int and self.use_limit == 1)


@dataclass(frozen=True)
class DenialRecord(Record):
    DOMAIN = "denial"

    code: str
    action_id: object
    at: int

    def __post_init__(self):
        ordered_names((self.code,))
        if self.action_id is not None:
            identifier(self.action_id)
        integer(self.at, 1)


@dataclass(frozen=True)
class ExecutionResult(Record):
    DOMAIN = "result"

    action_id: str
    outcome: str
    evidence_digest: object
    at: int

    def __post_init__(self):
        identifier(self.action_id)
        require(self.outcome in (
            "succeeded", "failed", "uncertain", "not_started", "truncated",
        ))
        if self.evidence_digest is not None:
            sha256_id(self.evidence_digest)
        if self.outcome == "succeeded":
            require(self.evidence_digest is not None, "evidence_required")
        integer(self.at, 1)
