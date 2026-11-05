"""Offline execution contracts, not live Claude/Codex/Gemini integrations.

Roles and opaque profile references are supplied by the operator. Nothing here
selects a model, changes reasoning settings, reads credentials, starts a process,
or accesses the network. A future integration must implement its own authorization,
revision verification and OS sandbox. ``isolation_enforced`` is always False:
Python object validation is NOT a security boundary against injected Python code.

Only the explicit FakeExecutor is accepted in this prototype. PASS means a fake
transport reported pass for the exact request; it is not an authenticated review,
workflow approval, verified Git revision, or permission to publish/deploy.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
import re


class ContractError(ValueError):
    """Invalid request, binding or transport result; execution must fail closed."""


class Role(str, Enum):
    DEVELOPER = 'developer'
    REVIEWER = 'reviewer'
    VISUAL = 'visual'


class Outcome(str, Enum):
    PASS = 'pass'
    FAIL = 'fail'
    UNKNOWN = 'unknown'
    ERROR = 'error'
    DISABLED = 'disabled'


def _nonempty(value: str, label: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ContractError(f'{label} must be a nonempty string')


def _revision(value: str | None, *, required: bool) -> None:
    # Full Git SHA-1/SHA-256 object IDs only; never a moving branch or tag.
    # Syntax alone does not prove that the object exists or a tree is clean.
    if value is None and not required:
        return
    if not isinstance(value, str) or not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})', value):
        raise ContractError('fixed revision must be a full lowercase 40/64-character object ID')


@dataclass(frozen=True)
class RawArtifact:
    """Named raw bytes; no decoding, normalization, or filesystem access."""
    name: str
    data: bytes

    def __post_init__(self) -> None:
        _nonempty(self.name, 'artifact name')
        if type(self.data) is not bytes:
            raise ContractError('artifact data must be immutable bytes')


@dataclass(frozen=True)
class ExecutionRequest:
    request_id: str
    role: Role
    instruction: bytes
    revision: str | None = None
    artifacts: tuple[RawArtifact, ...] = ()

    def __post_init__(self) -> None:
        _nonempty(self.request_id, 'request_id')
        if not isinstance(self.role, Role):
            raise ContractError('role must be a Role')
        if type(self.instruction) is not bytes:
            raise ContractError('instruction must be immutable bytes')
        _revision(self.revision, required=self.role is not Role.DEVELOPER)
        _artifacts(self.artifacts)


def _artifacts(value: tuple[RawArtifact, ...]) -> None:
    if type(value) is not tuple or any(type(a) is not RawArtifact for a in value):
        raise ContractError('artifacts must be a tuple of RawArtifact objects')
    if len({a.name for a in value}) != len(value):
        raise ContractError('artifact names must be unique')


@dataclass(frozen=True)
class ExecutionResult:
    request_id: str
    role: Role
    revision: str | None
    outcome: Outcome
    raw_report: bytes = b''
    artifacts: tuple[RawArtifact, ...] = ()
    error: str | None = None

    def __post_init__(self) -> None:
        _nonempty(self.request_id, 'request_id')
        if not isinstance(self.role, Role) or not isinstance(self.outcome, Outcome):
            raise ContractError('role and outcome must use the declared enums')
        _revision(self.revision, required=self.role is not Role.DEVELOPER)
        if type(self.raw_report) is not bytes:
            raise ContractError('raw_report must be immutable bytes')
        _artifacts(self.artifacts)
        if self.error is not None:
            _nonempty(self.error, 'error')
            if self.outcome is not Outcome.ERROR:
                raise ContractError('an error cannot accompany a non-error outcome')

    @property
    def passed(self) -> bool:
        return self.outcome is Outcome.PASS and self.error is None

    @property
    def isolation_enforced(self) -> bool:
        return False

    @property
    def simulated(self) -> bool:
        return True


@dataclass(frozen=True)
class FakeExecutor:
    """Fixed fixture response or exception, never a provider SDK or callable.

    A request-bound response makes fake replay and stale-revision errors visible.
    There is intentionally no executable callback or provider fallback.
    """
    response: ExecutionResult | Exception

    def execute(self, request: ExecutionRequest) -> ExecutionResult:
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


@dataclass(frozen=True)
class ExecutionAdapter:
    """Immutable role/profile binding; disabled unless a fake is injected.

    Example: ExecutionAdapter(Role.REVIEWER, 'operator-review-profile', fake).
    A role-specific provider name can live in the opaque profile reference, but
    this adapter never interprets it or adjusts a model or reasoning level.
    """
    role: Role
    profile_ref: str
    executor: FakeExecutor | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.role, Role):
            raise ContractError('role must be a Role')
        _nonempty(self.profile_ref, 'profile_ref')
        if self.executor is not None and type(self.executor) is not FakeExecutor:
            raise ContractError('only an explicit FakeExecutor is supported')

    @property
    def isolation_enforced(self) -> bool:
        return False

    def execute(self, request: ExecutionRequest) -> ExecutionResult:
        if type(request) is not ExecutionRequest:
            raise ContractError('expected ExecutionRequest')
        if request.role is not self.role:
            raise ContractError('request role differs from immutable adapter role')
        if self.executor is None:
            return ExecutionResult(request.request_id, request.role, request.revision,
                                   Outcome.DISABLED)
        try:
            result = self.executor.execute(request)
            if type(result) is not ExecutionResult:
                raise ContractError('invalid executor result')
            if (result.request_id, result.role, result.revision) != (
                    request.request_id, request.role, request.revision):
                raise ContractError('executor result does not match request identity/role/revision')
            return result
        except Exception as exc:
            # Do not expose exception text: a future transport might include secrets.
            return ExecutionResult(request.request_id, request.role, request.revision,
                                   Outcome.ERROR, error=type(exc).__name__)
