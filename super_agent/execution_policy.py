"""Protected execution policy, independent of control.json.

No policy is created automatically. Missing, insecure, or malformed policy
denies execution. Permission enforcement currently requires POSIX semantics.

The existing policy/boundary clock and grant lifetimes remain integer seconds.
Only comparisons with profile/capability verification timestamps convert that
clock to integer Unix epoch milliseconds.
"""

import hashlib
import os
import stat
import sys
from dataclasses import dataclass
from pathlib import Path

from .execution_contracts import (
    ExecutionDenied, ExecutorProfile, execution_digest, integer, require,
    sha256_id, strict_json,
)


def protected_root(root):
    """Validate an existing, canonical, owner-only directory without aliases."""
    try:
        require(os.name == "posix", "unsupported_storage_platform")
        raw = os.fspath(root)
        require(type(raw) is str and os.path.isabs(raw), "unsafe_root")
        path = Path(raw)
        require(str(path) == raw, "unsafe_root")
        require(path.resolve(strict=True) == path, "storage_alias")
        current = Path(path.anchor)
        for part in path.parts[1:]:
            current = current / part
            info = current.lstat()
            require(not stat.S_ISLNK(info.st_mode), "storage_alias")
            require(stat.S_ISDIR(info.st_mode), "unsafe_root")
        info = path.stat()
        require(info.st_uid == os.geteuid(), "unsafe_owner")
        require(stat.S_IMODE(info.st_mode) == 0o700, "unsafe_permissions")
        return path
    except ExecutionDenied:
        raise
    except (OSError, ValueError, TypeError):
        raise ExecutionDenied("storage_unavailable") from None


def private_file_info(path):
    try:
        info = Path(path).lstat()
        require(stat.S_ISREG(info.st_mode), "storage_alias")
        require(info.st_nlink == 1, "storage_alias")
        require(info.st_uid == os.geteuid(), "unsafe_owner")
        require(stat.S_IMODE(info.st_mode) == 0o600, "unsafe_permissions")
        return info
    except ExecutionDenied:
        raise
    except OSError:
        raise ExecutionDenied("storage_unavailable") from None


def read_private(path, maximum):
    """Read one protected file, checking the opened inode against lstat."""
    fd = None
    try:
        before = private_file_info(path)
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
        fd = os.open(path, flags)
        opened = os.fstat(fd)
        require(
            (before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino),
            "storage_changed",
        )
        require(opened.st_size <= maximum, "document_too_large")
        chunks = []
        remaining = maximum + 1
        while remaining:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b"".join(chunks)
        require(len(data) <= maximum, "document_too_large")
        after = os.fstat(fd)
        require(
            (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns)
            == (after.st_size, after.st_mtime_ns, after.st_ctime_ns),
            "storage_changed",
        )
        final = private_file_info(path)
        require(
            (opened.st_dev, opened.st_ino) == (final.st_dev, final.st_ino),
            "storage_changed",
        )
        return data
    except ExecutionDenied:
        raise
    except (OSError, AttributeError):
        raise ExecutionDenied("storage_unavailable") from None
    finally:
        if fd is not None:
            os.close(fd)


@dataclass(frozen=True)
class ExecutionPolicy:
    schema_version: int
    version: int
    enabled: bool
    allowed_profiles: tuple
    maximum_grant_seconds: int

    @classmethod
    def from_dict(cls, document):
        require(type(document) is dict)
        require(
            set(document) == {
                "schema_version", "version", "execution",
                "allowed_profiles", "maximum_grant_seconds",
            },
            "invalid_policy",
        )
        execution = document["execution"]
        require(type(execution) is dict and set(execution) == {"enabled"})
        require(type(execution["enabled"]) is bool)
        require(type(document["schema_version"]) is int)
        require(document["schema_version"] == 1)
        integer(document["version"], 1)
        integer(document["maximum_grant_seconds"], 1, 120)
        profiles = document["allowed_profiles"]
        require(type(profiles) is list)
        for digest in profiles:
            sha256_id(digest)
        require(profiles == sorted(set(profiles)), "invalid_policy")
        return cls(
            1, document["version"], execution["enabled"], tuple(profiles),
            document["maximum_grant_seconds"],
        )

    @classmethod
    def load(cls, root):
        root = protected_root(root)
        return cls.from_dict(
            strict_json(read_private(root / "execution-control.json", 16384))
        )

    def to_dict(self):
        return {
            "schema_version": self.schema_version,
            "version": self.version,
            "execution": {"enabled": self.enabled},
            "allowed_profiles": list(self.allowed_profiles),
            "maximum_grant_seconds": self.maximum_grant_seconds,
        }

    @property
    def digest(self):
        return execution_digest("policy", self.to_dict())

    def check(self, profile, action, *, code_gate=False, now):
        integer(now, 1)
        require(type(code_gate) is bool and code_gate, "code_gate_disabled")
        require(self.enabled, "execution_disabled")
        require(type(profile) is ExecutorProfile, "profile_unavailable")
        require(profile.enabled, "profile_disabled")
        require(profile.provider == "codex", "unsupported_provider")
        require(profile.digest in self.allowed_profiles, "profile_not_allowed")
        require(
            profile.digest == action.profile_digest
            and profile.provider == action.provider
            and profile.model == action.model
            and profile.profile_id == action.profile_id,
            "profile_changed",
        )
        require(profile.argv_template_id == action.argv_template_id, "profile_changed")
        require(profile.platform == sys.platform, "unsupported_profile_platform")
        now_ms = integer(now * 1000)
        require(
            now_ms < profile.verification_expires_at_ms,
            "capability_evidence_expired",
        )
        available = {item.name: item for item in profile.capabilities}
        for name in action.requested_capabilities:
            item = available.get(name)
            require(item is not None, "capability_unsupported")
            require(item.status == "enforced", "capability_unsupported")
            require(item.platform == sys.platform, "capability_unsupported")
            require(now_ms < item.expires_at_ms, "capability_evidence_expired")


def verify_executable(profile):
    """Hash only; never spawn a version probe or diagnostic program."""
    fd = None
    try:
        path = Path(profile.executable_path)
        require(path.resolve(strict=True) == path, "executable_changed")
        before = path.lstat()
        require(stat.S_ISREG(before.st_mode), "executable_changed")
        require(before.st_nlink == 1, "executable_changed")
        require(before.st_uid in (0, os.geteuid()), "executable_changed")
        require(not (before.st_mode & 0o022), "executable_changed")
        require(bool(before.st_mode & 0o111), "executable_changed")
        require(before.st_size <= 128 * 1024 * 1024, "executable_changed")
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        opened = os.fstat(fd)
        require(
            (before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino),
            "executable_changed",
        )
        digest = hashlib.sha256()
        total = 0
        while True:
            data = os.read(fd, 65536)
            if not data:
                break
            total += len(data)
            require(total <= 128 * 1024 * 1024, "executable_changed")
            digest.update(data)
        after = os.fstat(fd)
        final = path.lstat()
        require(
            (opened.st_dev, opened.st_ino, opened.st_size,
             opened.st_mtime_ns, opened.st_ctime_ns)
            == (after.st_dev, after.st_ino, after.st_size,
                after.st_mtime_ns, after.st_ctime_ns),
            "executable_changed",
        )
        require(
            (opened.st_dev, opened.st_ino) == (final.st_dev, final.st_ino),
            "executable_changed",
        )
        require(digest.hexdigest() == profile.executable_sha256, "executable_changed")
    except ExecutionDenied:
        raise
    except (OSError, AttributeError, ValueError):
        raise ExecutionDenied("executable_unavailable") from None
    finally:
        if fd is not None:
            os.close(fd)
