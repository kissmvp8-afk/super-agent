"""Local repository provisioning contract, tested only with fake providers.

This module implements no network, shell, credential discovery, or workspace
creation. An adapter must use explicitly supplied credentials and prove
creation provenance from authoritative receipts, not repository names/descriptions.
Caller authorization is a trusted assertion, NOT authentication. Registry storage
must be protected by the caller. Losing it loses duplicate-operation protection.
"""
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
import re
import sqlite3
from typing import Protocol
import uuid


class RepositoryError(ValueError):
    """Invalid request or unsafe repository operation."""


class RepositoryConflict(RepositoryError):
    """Request or repository identity was already bound elsewhere."""


@dataclass(frozen=True)
class RemoteRepository:
    repository_id: str
    owner: str
    name: str
    url: str
    private: bool


@dataclass(frozen=True)
class CreationReceipt:
    operation_id: str
    repository: RemoteRepository


class RepositoryProvider(Protocol):
    """Trusted adapter boundary; returned facts must come from remote verification.

    create_private must create NEW, never adopt/reuse an existing repository.
    resolve_creation is read-only and returns a receipt ONLY when authoritative
    evidence links this operation to creation. A 404, name match, caller-written
    marker, or mere existence is not such evidence. None means unresolved.
    """

    def lookup(self, owner: str, name: str) -> RemoteRepository | None: ...
    def create_private(self, owner: str, name: str,
                       operation_id: str) -> CreationReceipt: ...
    def resolve_creation(self, operation_id: str) -> CreationReceipt | None: ...


@dataclass(frozen=True)
class RepositoryBinding:
    request_id: str
    owner: str
    name: str
    operation_id: str
    status: str
    repository_id: str | None
    url: str | None


def _name(value, *, owner=False):
    pattern = r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?' if owner else r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}'
    if (not isinstance(value, str) or not re.fullmatch(pattern, value)
            or '..' in value or value.endswith('.') or value.lower().endswith('.git')
            or (owner and '--' in value)):
        raise RepositoryError('invalid explicit owner or repository name')
    return value.lower()


def _request(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}', value):
        raise RepositoryError('invalid request_id')
    return value


class RepositoryRegistry:
    """One persistent creation attempt per request and owner/name, private only.

    Concurrent/restarted callers observe creating/unknown without resending. A
    crash leaves creating quarantined. Reconciliation can establish success only;
    this version deliberately has no retry/reset route, including after a 404.
    Ready is a recorded creation result, not ongoing permission to use a remote:
    call verify_for_workspace immediately before handing it to an executor.
    """

    def __init__(self, path, *, owner, provider: RepositoryProvider | None = None,
                 enabled=False):
        if type(enabled) is not bool:
            raise RepositoryError('enabled must be a boolean')
        if str(path) == ':memory:':
            raise RepositoryError('persistent database required')
        self.path = str(Path(path).resolve())
        self.owner = _name(owner, owner=True)
        self.provider = provider
        self.enabled = enabled
        with self._transaction() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS repository_bindings (
                request_id TEXT PRIMARY KEY, owner TEXT NOT NULL,
                name TEXT NOT NULL, operation_id TEXT NOT NULL UNIQUE,
                status TEXT NOT NULL CHECK(status IN
                    ('creating','unknown','blocked','ready')),
                repository_id TEXT, url TEXT,
                UNIQUE(owner,name), UNIQUE(repository_id),
                CHECK(status != 'ready' OR (repository_id IS NOT NULL AND url IS NOT NULL))
            )''')
            db.execute('''CREATE TRIGGER IF NOT EXISTS repository_identity_immutable
                BEFORE UPDATE OF request_id,owner,name,operation_id ON repository_bindings
                BEGIN SELECT RAISE(ABORT, 'immutable repository binding'); END''')

    @contextmanager
    def _transaction(self):
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def _get(self, db, request_id):
        row = db.execute('SELECT * FROM repository_bindings WHERE request_id=?',
                         (_request(request_id),)).fetchone()
        if row is None or row['owner'] != self.owner:
            raise RepositoryError('request not found for configured owner')
        return RepositoryBinding(**dict(row))

    def get(self, request_id):
        with self._transaction() as db:
            return self._get(db, request_id)

    def _provider(self):
        if not self.enabled or self.provider is None:
            raise RepositoryError('repository provisioning disabled or provider missing')
        return self.provider

    def _status(self, request_id, status):
        with self._transaction() as db:
            # A concurrent read-only reconciliation may already have succeeded.
            db.execute('''UPDATE repository_bindings SET status=? WHERE request_id=?
                AND owner=? AND status IN ('creating','unknown')''',
                       (status, request_id, self.owner))
            return self._get(db, request_id)

    @staticmethod
    def _validate_remote(binding, remote):
        if (not isinstance(remote, RemoteRepository)
                or not isinstance(remote.repository_id, str)
                or not re.fullmatch(r'[1-9][0-9]*', remote.repository_id)
                or remote.private is not True
                or _name(remote.owner, owner=True) != binding.owner
                or _name(remote.name) != binding.name
                or remote.url != f'https://github.com/{binding.owner}/{binding.name}'):
            raise RepositoryError('remote identity, private visibility, or URL mismatch')

    def _accept(self, binding, receipt):
        if not isinstance(receipt, CreationReceipt) or receipt.operation_id != binding.operation_id:
            raise RepositoryError('missing authoritative creation receipt')
        remote = receipt.repository
        self._validate_remote(binding, remote)
        with self._transaction() as db:
            current = self._get(db, binding.request_id)
            if current.status == 'ready':
                if (current.repository_id, current.url) != (remote.repository_id, remote.url):
                    raise RepositoryConflict('creation receipt changed remote identity')
                return current
            if current.status not in {'creating', 'unknown'}:
                raise RepositoryError('binding cannot be reconciled')
            db.execute('''UPDATE repository_bindings SET status='ready',repository_id=?,url=?
                WHERE request_id=?''', (remote.repository_id, remote.url, binding.request_id))
            return self._get(db, binding.request_id)

    def provision(self, request_id, name, *, authorized=False, private=True):
        """authorized asserts caller approval for this exact owner/name creation.

        Provider exceptions are intentionally not persisted: they may contain
        credentials. Unknown outcomes remain visible in the durable status.
        """
        provider = self._provider()
        request_id, name = _request(request_id), _name(name)
        if authorized is not True or private is not True:
            raise RepositoryError('explicit authorization and private visibility required')
        with self._transaction() as db:
            row = db.execute('SELECT * FROM repository_bindings WHERE request_id=?',
                             (request_id,)).fetchone()
            if row:
                if (row['owner'], row['name']) != (self.owner, name):
                    raise RepositoryConflict('request already bound to another target')
                return self._get(db, request_id)
            try:
                db.execute('''INSERT INTO repository_bindings
                    (request_id,owner,name,operation_id,status) VALUES (?,?,?,?,'creating')''',
                           (request_id, self.owner, name, str(uuid.uuid4())))
            except sqlite3.IntegrityError as exc:
                raise RepositoryConflict('repository target already reserved') from exc
            binding = self._get(db, request_id)
        try:
            if provider.lookup(self.owner, name) is not None:
                return self._status(request_id, 'blocked')
            receipt = provider.create_private(self.owner, name, binding.operation_id)
            return self._accept(binding, receipt)
        except Exception:
            return self._status(request_id, 'unknown')

    def reconcile(self, request_id):
        """Read-only resolution; missing results NEVER release the creation claim."""
        provider = self._provider()
        binding = self.get(request_id)
        if binding.status not in {'creating', 'unknown'}:
            return binding
        try:
            receipt = provider.resolve_creation(binding.operation_id)
            if receipt is not None:
                return self._accept(binding, receipt)
        except Exception:
            pass
        return self._status(request_id, 'unknown')

    def verify_for_workspace(self, request_id):
        """Read-only remote verification, not clone/shell or workspace execution.

        A trusted executor must still enforce credentials, permissions, isolation
        and identity at actual checkout time; this check cannot eliminate TOCTOU.
        """
        provider = self._provider()
        binding = self.get(request_id)
        if binding.status != 'ready':
            raise RepositoryError('creation is not verified')
        try:
            remote = provider.lookup(binding.owner, binding.name)
            self._validate_remote(binding, remote)
            if remote.repository_id != binding.repository_id:
                raise RepositoryError('remote repository was replaced')
        except Exception:
            raise RepositoryError('remote identity could not be verified') from None
        return binding
