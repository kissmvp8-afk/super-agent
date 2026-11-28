"""Trusted execution boundary. This module never launches a process.

Integration requirements:
* Construct PrivateSession only in trusted backend startup.
* Obtain its 32-byte key from a dedicated inherited pipe.
* Do not register handle() on an unauthenticated ordinary dispatcher.
* Supply a resolver which verifies current outline approval, input bytes,
  workspace identity/baseline, task step, and profile selection.
* Pass receipt verification from ExecutionEvidenceStore.verify.
* Never interpret admission, grant IDs, or ordinary JSON as launch authority.

The authenticated request has exactly six keys:
    {session_id, sequence, operation, payload_digest, payload, mac}

Request HMAC-SHA256 input is:
    b"super-agent/execution-session/v1/request\\0" +
    canonical_execution_bytes(the five request fields other than mac)

Responses have exactly nine keys:
    {session_id, sequence, operation, request_digest, ok, code, payload,
     payload_digest, mac}

Response HMAC-SHA256 input uses the eight fields other than mac and prefix:
    b"super-agent/execution-session/v1/response\\0"

Payload digests use execution_digest("message", payload) in both directions.
The first authenticated sequence 1 binds the peer's 48-character lowercase hex
wire identity. The independently generated session: owner identity stays local.
Authentication failure permanently invalidates this PrivateSession.
Boundary clocks, challenges, grants, and ledger timestamps remain seconds.
"""

import hashlib
import hmac
import os
import re
import secrets
import stat
import time
from dataclasses import dataclass

from .execution_contracts import (
    ActionSpec, ExecutionDenied, ExecutionGrant, ExecutionResult,
    canonical_execution_bytes, execution_digest, identifier, integer, require,
    sha256_id,
)
from .execution_ledger import document
from .execution_policy import ExecutionPolicy, verify_executable


@dataclass(frozen=True)
class _RequestContext:
    session_id: str
    sequence: int
    operation: str
    payload_digest: str


class PrivateSession:
    def __init__(self, key):
        require(type(key) is bytes and len(key) == 32, "invalid_session")
        self.__key = key
        self.session_id = "session:" + secrets.token_hex(24)
        self.__sequence = 0
        self.__bound_session_id = None
        self.__failed = False

    @property
    def bound_session_id(self):
        return self.__bound_session_id

    @property
    def failed(self):
        return self.__failed

    def invalidate(self):
        """Permanently reject further use; retain binding and sequence."""
        self.__failed = True

    @classmethod
    def from_pipe(cls, fd):
        """Consume and close a dedicated inherited FIFO descriptor.

        Trusted startup owns pipe creation, descriptor inheritance, and the
        peer's liveness. No key is accepted from argv or a JSON message.
        """
        try:
            info = os.fstat(fd)
            require(stat.S_ISFIFO(info.st_mode), "invalid_session_pipe")
            os.set_inheritable(fd, False)
            data = bytearray()
            while len(data) < 32:
                chunk = os.read(fd, 32 - len(data))
                require(bool(chunk), "invalid_session_pipe")
                data.extend(chunk)
            return cls(bytes(data))
        except ExecutionDenied:
            raise
        except (OSError, ValueError, TypeError):
            raise ExecutionDenied("invalid_session_pipe") from None
        finally:
            try:
                os.close(fd)
            except (OSError, TypeError):
                pass

    def verify(self, envelope):
        """Authenticate, consume sequence, and return operation/payload/context."""
        try:
            require(not self.__failed, "session_authentication")
            require(type(envelope) is dict, "session_required")
            require(
                set(envelope) == {
                    "session_id", "sequence", "operation",
                    "payload_digest", "payload", "mac",
                },
                "invalid_session_message",
            )
            session_id = envelope["session_id"]
            require(
                type(session_id) is str
                and re.fullmatch(r"[0-9a-f]{48}", session_id) is not None,
                "invalid_session_message",
            )
            sequence = integer(envelope["sequence"], 1)
            operation = envelope["operation"]
            require(
                type(operation) is str and operation.startswith("execution."),
                "invalid_operation",
            )
            payload = envelope["payload"]
            require(type(payload) is dict, "invalid_session_message")
            for name in ("payload_digest", "mac"):
                require(
                    type(envelope[name]) is str
                    and re.fullmatch(r"[0-9a-f]{64}", envelope[name]) is not None,
                    "invalid_session_message",
                )
            payload_digest = envelope["payload_digest"]
            require(
                hmac.compare_digest(
                    execution_digest("message", payload), payload_digest,
                ),
                "session_authentication",
            )
            signed = {
                "session_id": session_id,
                "sequence": sequence,
                "operation": operation,
                "payload_digest": payload_digest,
                "payload": payload,
            }
            expected = hmac.new(
                self.__key,
                b"super-agent/execution-session/v1/request\0"
                + canonical_execution_bytes(signed),
                hashlib.sha256,
            ).hexdigest()
            require(
                hmac.compare_digest(expected, envelope["mac"]),
                "session_authentication",
            )
            if self.__bound_session_id is not None:
                require(
                    session_id == self.__bound_session_id,
                    "session_authentication",
                )
            require(sequence == self.__sequence + 1, "session_sequence")
            context = _RequestContext(
                session_id, sequence, operation, payload_digest,
            )
            if self.__bound_session_id is None:
                self.__bound_session_id = session_id
            self.__sequence = sequence
            return operation, payload, context
        except ExecutionDenied:
            self.invalidate()
            raise
        except Exception:
            self.invalidate()
            raise ExecutionDenied("invalid_session_message") from None

    def sign_response(self, request_context, ok, code, payload):
        """Sign verified request context; encoding errors propagate as F."""
        require(not self.__failed, "session_authentication")
        body = {
            "session_id": request_context.session_id,
            "sequence": request_context.sequence,
            "operation": request_context.operation,
            "request_digest": request_context.payload_digest,
            "ok": ok,
            "code": code,
            "payload": payload,
            "payload_digest": execution_digest("message", payload),
        }
        mac = hmac.new(
            self.__key,
            b"super-agent/execution-session/v1/response\0"
            + canonical_execution_bytes(body),
            hashlib.sha256,
        ).hexdigest()
        return dict(body, mac=mac)


class ExecutionBoundary:
    def __init__(
        self, ledger, *, session=None, profiles=None, binding_resolver=None,
        evidence_verifier=None, code_gate=False, clock=None,
    ):
        require(type(code_gate) is bool)
        require(session is None or type(session) is PrivateSession)
        self.ledger = ledger
        self.session = session
        self.profiles = dict(profiles or {})
        self.binding_resolver = binding_resolver
        self.evidence_verifier = evidence_verifier
        self.code_gate = code_gate
        self.clock = clock or (lambda: int(time.time()))
        self._challenges = {}

    def _now(self):
        return integer(self.clock(), 1)

    def register_action(self, action):
        """Trusted in-process registration; intentionally not a wire method."""
        require(self.session is not None, "session_required")
        require(type(action) is ActionSpec)
        now = self._now()
        with self.ledger.transaction(exclusive=True) as connection:
            self.ledger.check_clock(connection, now)
            self.ledger.put_action(connection, action, self.session.session_id)
            self.ledger.audit(
                connection, now, "register", action.action_id, "action_frozen",
            )

    @staticmethod
    def _fields(payload, *names):
        require(set(payload) == set(names), "invalid_message")

    def _current(self, connection, action_id, now):
        identifier(action_id)
        action, owner = self.ledger.action(connection, action_id)
        require(owner == self.session.session_id, "owner_mismatch")
        policy = ExecutionPolicy.load(self.ledger.root)
        profile = self.profiles.get(action.profile_digest)
        policy.check(profile, action, code_gate=self.code_gate, now=now)
        require(callable(self.binding_resolver), "bindings_unavailable")
        try:
            resolved = self.binding_resolver(action)
        except ExecutionDenied:
            raise
        except Exception:
            raise ExecutionDenied("bindings_unavailable") from None
        require(type(resolved) is ActionSpec, "bindings_unavailable")
        require(resolved.digest == action.digest, "bindings_changed")
        verify_executable(profile)
        return action, policy, profile

    def _live_grant(self, connection, action, policy, now):
        grant, revoked_at = self.ledger.grant(connection, action.action_id)
        require(grant.owner_session == self.session.session_id, "owner_mismatch")
        require(grant.action_digest == action.digest, "action_changed")
        require(
            grant.executor_profile_digest == action.profile_digest,
            "profile_changed",
        )
        require(grant.policy_digest == policy.digest, "policy_changed")
        require(revoked_at is None, "grant_revoked")
        require(grant.issued_at <= now < grant.expires_at, "grant_expired")
        return grant

    def handle(self, envelope):
        """Return authenticated success/B denial; raise only for U/P/F."""
        require(self.session is not None, "session_required")
        operation, payload, context = self.session.verify(envelope)
        try:
            try:
                result = self._handle_authenticated(operation, payload)
                ok, code = True, "OK"
            except ExecutionDenied as error:
                if error.code == "operation_failed":
                    raise
                result = {}
                ok, code = False, "EXECUTION_DENIED"
            # Signing is deliberately outside the business-denial handler.
            return self.session.sign_response(context, ok, code, result)
        except Exception:
            self.session.invalidate()
            raise ExecutionDenied("operation_failed") from None

    def _handle_authenticated(self, operation, payload):
        allowed = {
            "execution.prepare_confirmation", "execution.issue_grant",
            "execution.admit", "execution.claim", "execution.launch_check",
            "execution.receipt", "execution.revoke",
        }
        now = self._now()
        exclusive = operation in {
            "execution.prepare_confirmation", "execution.issue_grant",
            "execution.revoke",
        }
        failure = None
        result = None
        action_id = payload.get("action_id")
        if not isinstance(action_id, str):
            action_id = None
        else:
            try:
                identifier(action_id)
            except ExecutionDenied:
                action_id = None

        with self.ledger.transaction(exclusive=exclusive) as connection:
            # Keep pre-operation denials in the existing audit transaction.
            try:
                self.ledger.check_clock(connection, now)
            except ExecutionDenied as error:
                failure = error
            if failure is None:
                connection.execute("SAVEPOINT execution_operation")
                try:
                    require(operation in allowed, "invalid_operation")
                    result = self._dispatch(connection, operation, payload, now)
                    connection.execute("RELEASE execution_operation")
                except ExecutionDenied as error:
                    connection.execute("ROLLBACK TO execution_operation")
                    connection.execute("RELEASE execution_operation")
                    failure = error
                    # Only a correctly owned, unspent launch token can cause a
                    # rejected final check to record definitely-not-started.
                    if operation == "execution.launch_check":
                        self._record_launch_denial(connection, payload, error.code)
                except Exception:
                    connection.execute("ROLLBACK TO execution_operation")
                    connection.execute("RELEASE execution_operation")
                    failure = ExecutionDenied("operation_failed")

            self.ledger.audit(
                connection, now, operation, action_id,
                failure.code if failure else "accepted",
            )
        if failure:
            raise failure
        return result

    def _record_launch_denial(self, connection, payload, code):
        token = payload.get("launch_token")
        if type(token) is not str or len(token) != 64:
            return
        connection.execute(
            "UPDATE action_intents SET state='not_started',token_hash=NULL,"
            "final_code=? WHERE action_id=? AND owner_session=? "
            "AND state='uncertain' AND token_hash=?",
            (
                code, payload.get("action_id"), self.session.session_id,
                hashlib.sha256(token.encode("utf-8")).hexdigest(),
            ),
        )

    def _dispatch(self, connection, operation, payload, now):
        if operation == "execution.prepare_confirmation":
            self._fields(payload, "action_id")
            action, policy, profile = self._current(
                connection, payload["action_id"], now,
            )
            self._challenges = {
                key: value for key, value in self._challenges.items()
                if value["expires_at"] > now
                and value["action_id"] != action.action_id
            }
            require(len(self._challenges) < 128, "confirmation_limit")
            challenge = secrets.token_hex(32)
            record = {
                "action_id": action.action_id,
                "action_digest": action.digest,
                "policy_digest": policy.digest,
                "expires_at": now + 60,
                "grant_seconds": policy.maximum_grant_seconds,
            }
            self._challenges[challenge] = record
            return {
                "challenge": challenge,
                "expires_at": record["expires_at"],
                "scope": "one_action_one_use",
                "grant_seconds": record["grant_seconds"],
                "action": action.to_dict(),
                "action_digest": action.digest,
                "profile": profile.to_dict(),
                "policy_digest": policy.digest,
            }

        if operation == "execution.issue_grant":
            self._fields(payload, "action_id", "challenge", "confirmed")
            challenge = payload["challenge"]
            require(type(challenge) is str, "challenge_missing")
            # Consume even a declined, expired, or otherwise rejected answer.
            saved = self._challenges.pop(challenge, None)
            require(saved is not None, "challenge_missing")
            require(type(payload["confirmed"]) is bool, "invalid_confirmation")
            require(payload["confirmed"], "confirmation_declined")
            require(saved["action_id"] == payload["action_id"], "challenge_mismatch")
            require(now < saved["expires_at"], "challenge_expired")
            action, policy, _ = self._current(connection, payload["action_id"], now)
            require(saved["action_digest"] == action.digest, "challenge_mismatch")
            require(saved["policy_digest"] == policy.digest, "policy_changed")
            grant = ExecutionGrant(
                schema_version=1,
                grant_id="grant:" + secrets.token_hex(24),
                action_id=action.action_id,
                action_digest=action.digest,
                executor_profile_digest=action.profile_digest,
                policy_digest=policy.digest,
                owner_session=self.session.session_id,
                trusted_issuer_ref="local-main:" + self.session.session_id.split(":")[1],
                issued_at=now,
                expires_at=now + policy.maximum_grant_seconds,
                use_limit=1,
            )
            self.ledger.put_grant(connection, grant)
            return {"grant_id": grant.grant_id, "expires_at": grant.expires_at}

        if operation == "execution.revoke":
            self._fields(payload, "action_id")
            action, owner = self.ledger.action(connection, payload["action_id"])
            require(owner == self.session.session_id, "owner_mismatch")
            grant, revoked = self.ledger.grant(connection, action.action_id)
            if revoked is None:
                connection.execute(
                    "UPDATE execution_grants SET revoked_at=? WHERE grant_id=?",
                    (now, grant.grant_id),
                )
            return {"revoked": True}

        if operation == "execution.receipt":
            self._fields(payload, "action_id", "outcome", "evidence_digest")
            return self._receipt(connection, payload, now)

        if operation == "execution.launch_check":
            self._fields(payload, "action_id", "launch_token")
            sha256_id(payload["launch_token"])
            action, policy, _ = self._current(connection, payload["action_id"], now)
            self._live_grant(connection, action, policy, now)
            row = connection.execute(
                "SELECT * FROM action_intents WHERE action_id=?",
                (action.action_id,),
            ).fetchone()
            require(row is not None, "intent_missing")
            require(row["owner_session"] == self.session.session_id, "owner_mismatch")
            require(row["action_digest"] == action.digest, "action_changed")
            require(row["state"] == "uncertain", "launch_authority_consumed")
            require(now < row["launch_expires_at"], "launch_authority_expired")
            supplied = hashlib.sha256(
                payload["launch_token"].encode("utf-8")
            ).hexdigest()
            require(
                row["token_hash"] is not None
                and hmac.compare_digest(row["token_hash"], supplied),
                "launch_authority_invalid",
            )
            connection.execute(
                "UPDATE action_intents SET token_hash=NULL,state='launch_checked' "
                "WHERE intent_id=?",
                (row["intent_id"],),
            )
            return {
                "launch_allowed": True,
                "action_id": action.action_id,
                "action_digest": action.digest,
            }

        self._fields(payload, "action_id")
        action, policy, _ = self._current(connection, payload["action_id"], now)
        grant = self._live_grant(connection, action, policy, now)
        if operation == "execution.admit":
            unused = connection.execute(
                "SELECT 1 FROM execution_grant_uses WHERE grant_id=?",
                (grant.grant_id,),
            ).fetchone() is None
            require(unused, "grant_consumed")
            return {"admitted": True, "launch_allowed": False}

        require(operation == "execution.claim", "invalid_operation")
        token = secrets.token_hex(32)
        intent_id = "intent:" + secrets.token_hex(24)
        expires = min(now + 15, grant.expires_at)
        self.ledger.consume(
            connection, grant, intent_id=intent_id,
            token_hash=hashlib.sha256(token.encode("ascii")).hexdigest(),
            now=now, launch_expires_at=expires,
        )
        return {
            "intent_id": intent_id,
            "action_id": action.action_id,
            "action_digest": action.digest,
            "launch_token": token,
            "expires_at": expires,
        }

    def _receipt(self, connection, payload, now):
        action, owner = self.ledger.action(connection, payload["action_id"])
        require(owner == self.session.session_id, "owner_mismatch")
        result = ExecutionResult(
            action.action_id, payload["outcome"], payload["evidence_digest"], now,
        )
        row = connection.execute(
            "SELECT state FROM action_intents WHERE action_id=? AND owner_session=?",
            (action.action_id, owner),
        ).fetchone()
        require(row is not None, "intent_missing")
        require(row["state"] != "completed", "receipt_exists")
        if result.outcome in ("succeeded", "failed", "truncated"):
            require(row["state"] == "launch_checked", "launch_not_checked")
        if result.outcome == "not_started":
            require(
                row["state"] in ("uncertain", "not_started"),
                "outcome_ambiguous",
            )
        if result.evidence_digest is not None:
            require(callable(self.evidence_verifier), "evidence_unavailable")
            try:
                evidence = self.evidence_verifier(result.evidence_digest)
            except ExecutionDenied:
                raise
            except Exception:
                raise ExecutionDenied("evidence_unavailable") from None
            require(type(evidence) is dict, "evidence_invalid")
            require(evidence.get("action_id") == action.action_id, "evidence_mismatch")
            require(evidence.get("verified") is True, "evidence_invalid")
            if evidence.get("truncated"):
                require(result.outcome == "truncated", "evidence_truncated")
        connection.execute(
            "INSERT INTO execution_receipts("
            "action_id,receipt_digest,document,recorded_at) VALUES(?,?,?,?)",
            (action.action_id, result.digest, document(result), now),
        )
        state = "uncertain" if result.outcome == "uncertain" else (
            "not_started" if result.outcome == "not_started" else "completed"
        )
        connection.execute(
            "UPDATE action_intents SET state=?,token_hash=NULL,final_code=? "
            "WHERE action_id=?",
            (state, result.outcome, action.action_id),
        )
        return {"receipt_digest": result.digest, "outcome": result.outcome}
