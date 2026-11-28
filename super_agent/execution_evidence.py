"""Restricted raw evidence and verified sanitized ArtifactStore derivatives.

The dossier does not expose ArtifactStore's methods. This module intentionally
does not invent them. Trusted integration supplies:
    artifact_put(store, data: bytes) -> None
    artifact_get(store, sha256_hex: str) -> bytes

Both callbacks operate on the supplied existing ArtifactStore. put must persist
content addressably and durably before returning. get must retrieve by SHA-256.
Every write is read back and checked. A missing adapter denies ingestion.

Raw bytes are never sent to these callbacks: they are retained in a separate
0700/0600 restricted spool. ArtifactStore receives only sanitized derivatives.
The raw spool and manifests have their own content-integrity checks.

A trusted sanitizer is mandatory. Desktop integration should supply output
already processed with scrubText, then apply exact-secret suppression here.
This Python-only tranche makes no claim that arbitrary secrets are detectable.
"""

import hashlib
import json
import os
import re
import secrets

from .artifacts import ArtifactStore
from .execution_contracts import (
    ExecutionDenied, execution_digest, identifier, integer, require,
    sha256_id, strict_json, text,
)
from .execution_policy import protected_root, read_private


class ExecutionEvidenceStore:
    def __init__(
        self, root, *, artifact_store, artifact_put=None, artifact_get=None,
        sanitizer=None, output_limit=2 * 1024 * 1024,
    ):
        self.root = protected_root(root)
        require(isinstance(artifact_store, ArtifactStore), "artifact_store_required")
        self.artifact_store = artifact_store
        self.artifact_put = artifact_put
        self.artifact_get = artifact_get
        self.sanitizer = sanitizer
        self.output_limit = integer(output_limit, 1, 2 * 1024 * 1024)
        self.raw_root = self._directory("raw")
        self.manifest_root = self._directory("manifests")

    def _directory(self, name):
        path = self.root / name
        try:
            path.mkdir(mode=0o700)
            self._sync_directory(self.root)
        except FileExistsError:
            pass
        except OSError:
            raise ExecutionDenied("evidence_storage_unavailable") from None
        return protected_root(path)

    @staticmethod
    def _sync_directory(path):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    @staticmethod
    def _hash(data):
        return hashlib.sha256(data).hexdigest()

    def _persist(self, directory, name, data):
        protected_root(directory)
        path = directory / name
        if os.path.lexists(path):
            require(
                read_private(path, 2 * 1024 * 1024 + 16384) == data,
                "evidence_integrity",
            )
            return
        temporary = directory / (".pending-" + secrets.token_hex(20))
        fd = None
        try:
            fd = os.open(
                temporary,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL
                | os.O_NOFOLLOW | os.O_CLOEXEC,
                0o600,
            )
            offset = 0
            while offset < len(data):
                written = os.write(fd, data[offset:])
                require(written > 0, "evidence_storage_unavailable")
                offset += written
            os.fsync(fd)
            os.close(fd)
            fd = None
            # link is an atomic no-overwrite publication. Remove the temporary
            # alias before accepting the final object's single-link identity.
            try:
                os.link(temporary, path, follow_symlinks=False)
            except FileExistsError:
                pass
            os.unlink(temporary)
            self._sync_directory(directory)
            require(
                read_private(path, 2 * 1024 * 1024 + 16384) == data,
                "evidence_integrity",
            )
        except ExecutionDenied:
            raise
        except (OSError, ValueError):
            raise ExecutionDenied("evidence_storage_unavailable") from None
        finally:
            if fd is not None:
                os.close(fd)
            try:
                temporary.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                pass

    @staticmethod
    def _suppress(value, secret_values):
        # Longest first prevents shorter configured credentials from exposing
        # a suffix of a longer configured credential.
        for secret in sorted(secret_values, key=len, reverse=True):
            value = value.replace(secret, "[REDACTED]")
        return value

    def ingest(
        self, action_id, raw, *, secret_values=(), truncated=False,
        representation="text",
    ):
        identifier(action_id)
        require(type(raw) is bytes, "invalid_evidence")
        require(type(truncated) is bool, "invalid_evidence")
        require(representation == "text", "unsafe_export_representation")
        require(type(secret_values) is tuple, "invalid_secret_configuration")
        for secret in secret_values:
            text(secret, maximum=4096)
            require(bool(secret), "invalid_secret_configuration")
        require(callable(self.sanitizer), "sanitizer_unavailable")
        require(
            callable(self.artifact_put) and callable(self.artifact_get),
            "artifact_adapter_unavailable",
        )

        was_truncated = truncated or len(raw) > self.output_limit
        bounded = raw[:self.output_limit]
        raw_digest = self._hash(bounded)
        self._persist(self.raw_root, raw_digest, bounded)

        # Suppression before truncation prevents a configured secret crossing
        # the output boundary from becoming an exposed credential prefix.
        # At the boundary we withhold at least the longest secret's length.
        withheld = 0
        safe_input = bounded
        if was_truncated and secret_values:
            withheld = min(len(bounded), max(
                len(secret.encode("utf-8")) for secret in secret_values
            ))
            safe_input = bounded[:len(bounded) - withheld]

        decoded = safe_input.decode("utf-8", "replace")
        decoded = self._suppress(decoded, secret_values)
        try:
            sanitized = self.sanitizer(decoded)
        except Exception:
            raise ExecutionDenied("sanitization_failed") from None
        text(sanitized, maximum=self.output_limit * 4)
        sanitized = self._suppress(sanitized, secret_values)
        # Defense in depth for common credential-shaped output. The injected
        # sanitizer remains responsible for the repository's broader rules.
        sanitized = re.sub(
            r"(?i)\b(authorization\s*:\s*bearer\s+)[^\s]+",
            r"\1[REDACTED]",
            sanitized,
        )
        data = sanitized.encode("utf-8")
        require(len(data) <= self.output_limit, "sanitized_output_too_large")
        sanitized_digest = self._hash(data)
        try:
            self.artifact_put(self.artifact_store, data)
            recovered = self.artifact_get(self.artifact_store, sanitized_digest)
        except Exception:
            raise ExecutionDenied("artifact_storage_unavailable") from None
        require(
            type(recovered) is bytes and recovered == data,
            "evidence_integrity",
        )

        manifest = {
            "schema_version": 1,
            "action_id": action_id,
            "raw_digest": raw_digest,
            "raw_size": len(bounded),
            "sanitized_digest": sanitized_digest,
            "sanitized_size": len(data),
            "representation": "text",
            "truncated": was_truncated,
            "withheld_bytes": withheld,
        }
        digest = execution_digest("evidence", manifest)
        encoded = json.dumps(
            manifest, sort_keys=True, separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
        self._persist(self.manifest_root, digest, encoded)
        self.verify(digest)
        return digest

    def verify(self, digest):
        sha256_id(digest)
        protected_root(self.root)
        protected_root(self.raw_root)
        protected_root(self.manifest_root)
        manifest = strict_json(read_private(self.manifest_root / digest, 16384))
        require(type(manifest) is dict, "evidence_integrity")
        require(
            set(manifest) == {
                "schema_version", "action_id", "raw_digest", "raw_size",
                "sanitized_digest", "sanitized_size", "representation",
                "truncated", "withheld_bytes",
            },
            "evidence_integrity",
        )
        require(
            type(manifest["schema_version"]) is int
            and manifest["schema_version"] == 1,
            "evidence_integrity",
        )
        identifier(manifest["action_id"])
        sha256_id(manifest["raw_digest"])
        sha256_id(manifest["sanitized_digest"])
        integer(manifest["raw_size"], 0, self.output_limit)
        integer(manifest["sanitized_size"], 0, self.output_limit)
        integer(manifest["withheld_bytes"], 0, manifest["raw_size"])
        require(type(manifest["truncated"]) is bool, "evidence_integrity")
        require(manifest["representation"] == "text", "evidence_integrity")
        require(
            execution_digest("evidence", manifest) == digest,
            "evidence_integrity",
        )
        raw = read_private(
            self.raw_root / manifest["raw_digest"], self.output_limit,
        )
        require(
            len(raw) == manifest["raw_size"]
            and self._hash(raw) == manifest["raw_digest"],
            "evidence_integrity",
        )
        require(callable(self.artifact_get), "artifact_adapter_unavailable")
        try:
            sanitized = self.artifact_get(
                self.artifact_store, manifest["sanitized_digest"],
            )
        except Exception:
            raise ExecutionDenied("artifact_storage_unavailable") from None
        require(
            type(sanitized) is bytes
            and len(sanitized) == manifest["sanitized_size"]
            and self._hash(sanitized) == manifest["sanitized_digest"],
            "evidence_integrity",
        )
        try:
            sanitized.decode("utf-8", "strict")
        except UnicodeError:
            raise ExecutionDenied("evidence_integrity") from None
        return {
            "action_id": manifest["action_id"],
            "verified": True,
            "truncated": manifest["truncated"],
            "representation": "text",
            "sanitized_digest": manifest["sanitized_digest"],
        }

    def export_text(self, digest):
        verified = self.verify(digest)
        try:
            data = self.artifact_get(
                self.artifact_store, verified["sanitized_digest"],
            )
        except Exception:
            raise ExecutionDenied("artifact_storage_unavailable") from None
        require(
            type(data) is bytes
            and self._hash(data) == verified["sanitized_digest"],
            "evidence_integrity",
        )
        try:
            return data.decode("utf-8", "strict")
        except UnicodeError:
            raise ExecutionDenied("evidence_integrity") from None
