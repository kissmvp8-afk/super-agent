"""Local immutable, scoped, content-addressed raw-byte storage (Python stdlib).

Example::

    source = ArtifactStore('/tmp/source', allowed_scopes={'design'})
    target = ArtifactStore('/tmp/target', allowed_scopes={'development'})
    ref = source.put('design', b'exact bytes\r\n')
    copied = source.transfer(ref, target, destination_scope='development')
    assert target.get(copied) == b'exact bytes\r\n'

No model, parser, encoding conversion, network, or credential access is involved.
All reads and duplicate writes verify SHA-256 and size. Publication uses a synced
private temporary file and an atomic no-overwrite hard link, so concurrent writers
cannot replace an existing object. Scope and digest components cannot be paths;
scoped directories and objects are opened without following symbolic links.

This is a local POSIX prototype, not an OS-user security boundary. The configured
root and its parent directories must be trusted; another process with filesystem
write access can corrupt/remove objects (detected on subsequent reads). Scope
allowlists are caller capabilities, not authentication. Transfers are explicit,
local copies and do not infer authorization to share data externally.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import secrets
import stat
from typing import Iterable

_SCOPE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z')
_DIGEST = re.compile(r'[0-9a-f]{64}\Z')


class ScopeError(PermissionError):
    """A scope is invalid or not explicitly allowed by this store."""


class IntegrityError(ValueError):
    """Stored bytes disagree with their content address or declared size."""


def _scope(value: str) -> str:
    if not isinstance(value, str) or not _SCOPE.fullmatch(value):
        raise ScopeError('Scope must be a single 1–64 character alphanumeric/_/- identifier')
    return value


@dataclass(frozen=True)
class ArtifactRef:
    """Immutable byte identity, with an explicit local authorization scope."""

    scope: str
    sha256: str
    size: int

    def __post_init__(self) -> None:
        _scope(self.scope)
        if not isinstance(self.sha256, str) or not _DIGEST.fullmatch(self.sha256):
            raise ValueError('sha256 must be 64 lowercase hexadecimal characters')
        if type(self.size) is not int or self.size < 0:
            raise ValueError('size must be a nonnegative integer')


class ArtifactStore:
    """A store whose allowed scopes must be supplied explicitly at construction.

    Files are stored at ``root/scope/sha256``. There is intentionally no replace,
    rename, delete, text-read, or implicit cross-scope lookup operation.
    """

    def __init__(self, root: str | os.PathLike[str], *, allowed_scopes: Iterable[str]):
        if isinstance(allowed_scopes, str):
            raise TypeError('allowed_scopes must be a collection, not a string')
        self.allowed_scopes = frozenset(_scope(s) for s in allowed_scopes)
        if not self.allowed_scopes:
            raise ValueError('At least one explicit scope is required')
        if not hasattr(os, 'O_NOFOLLOW') or not hasattr(os, 'O_DIRECTORY'):
            raise NotImplementedError('ArtifactStore requires POSIX no-follow directory operations')
        self.root = Path(root).absolute()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        os.close(fd)

    def _authorize(self, scope: str) -> None:
        _scope(scope)
        if scope not in self.allowed_scopes:
            raise ScopeError(f'Scope is not allowed: {scope}')

    def _directory(self, scope: str, *, create: bool = False) -> int:
        self._authorize(scope)
        root_fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if create:
                try:
                    os.mkdir(scope, mode=0o700, dir_fd=root_fd)
                    os.fsync(root_fd)
                except FileExistsError:
                    pass
            return os.open(scope, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        finally:
            os.close(root_fd)

    @staticmethod
    def _read(directory: int, ref: ArtifactRef) -> bytes:
        fd = os.open(ref.sha256, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise IntegrityError('Artifact must be a regular file')
            if info.st_size != ref.size:
                raise IntegrityError('Artifact size mismatch')
            data = stream.read()
        if len(data) != ref.size or hashlib.sha256(data).hexdigest() != ref.sha256:
            raise IntegrityError('Artifact SHA-256 or size mismatch')
        return data

    def put(self, scope: str, data: bytes, *, expected_sha256: str | None = None) -> ArtifactRef:
        """Publish exact immutable bytes; optional expected digest must match first."""
        self._authorize(scope)
        if not isinstance(data, bytes):
            raise TypeError('Artifact data must be bytes; encode explicitly outside the store')
        digest = hashlib.sha256(data).hexdigest()
        if expected_sha256 is not None and expected_sha256 != digest:
            raise IntegrityError('Input does not match expected SHA-256')
        ref = ArtifactRef(scope, digest, len(data))
        directory = self._directory(scope, create=True)
        temporary = '.pending-' + secrets.token_hex(16)
        created = False
        try:
            try:
                self._read(directory, ref)
                return ref
            except FileNotFoundError:
                pass
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=directory)
            created = True
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)
                stream.flush()
                os.fchmod(stream.fileno(), 0o444)
                os.fsync(stream.fileno())
            try:
                os.link(temporary, digest, src_dir_fd=directory, dst_dir_fd=directory,
                        follow_symlinks=False)
                os.fsync(directory)
            except FileExistsError:
                pass
            self._read(directory, ref)
            return ref
        finally:
            try:
                if created:
                    os.unlink(temporary, dir_fd=directory)
            finally:
                os.close(directory)

    def get(self, ref: ArtifactRef) -> bytes:
        """Read exact bytes, raising on missing objects, forbidden scope or corruption."""
        if not isinstance(ref, ArtifactRef):
            raise TypeError('Expected an ArtifactRef')
        directory = self._directory(ref.scope)
        try:
            return self._read(directory, ref)
        finally:
            os.close(directory)

    def verify(self, ref: ArtifactRef) -> bool:
        """Return False for corrupt bytes; authorization and filesystem errors propagate."""
        try:
            self.get(ref)
        except IntegrityError:
            return False
        return True

    def transfer(self, ref: ArtifactRef, destination: ArtifactStore, *, destination_scope: str) -> ArtifactRef:
        """Verify source, then copy bytes into an explicitly authorized destination scope.

        The content address and bytes are preserved, including binary content,
        whitespace and line endings. No AI transformation or external send occurs.
        """
        destination._authorize(destination_scope)
        return destination.put(destination_scope, self.get(ref), expected_sha256=ref.sha256)
