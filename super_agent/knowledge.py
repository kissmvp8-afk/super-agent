"""Local, tenant-scoped knowledge and immutable decision history.

The trusted application must construct AccessContext from its authentication and
policy layer, never from untrusted request fields. This module does not authenticate
users. Global means tenant-global, not public. There is no implicit scope inheritance.
Do not put credentials in knowledge: the conservative detector catches common labeled
secrets, not every possible secret. No network calls or AI inference are performed.
"""
from .confined_sqlite import connect as connect_database
from dataclasses import dataclass
from datetime import datetime, timezone
import re
import sqlite3
from uuid import uuid4


class AccessDenied(PermissionError):
    """The caller has not been granted this exact scope."""


class EntryNotFound(LookupError):
    """No entry is visible with this id in the requested scope."""


def _required(value, name):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must be a nonempty string")
    return value


@dataclass(frozen=True)
class Scope:
    kind: str
    identifier: str = ""

    def __post_init__(self):
        if self.kind not in {"global", "project", "client"}:
            raise ValueError("scope kind must be global, project, or client")
        if self.kind == "global":
            if self.identifier != "":
                raise ValueError("global scope must have an empty identifier")
        else:
            _required(self.identifier, "scope identifier")


@dataclass(frozen=True)
class AccessContext:
    tenant_id: str
    actor_id: str
    allowed_scopes: frozenset = frozenset()

    def __post_init__(self):
        _required(self.tenant_id, "tenant_id")
        _required(self.actor_id, "actor_id")
        scopes = frozenset(self.allowed_scopes)
        if any(not isinstance(scope, Scope) for scope in scopes):
            raise ValueError("allowed_scopes must contain Scope objects")
        object.__setattr__(self, "allowed_scopes", scopes)


_SECRET = re.compile(
    r"(?:password|passwd|api[_ -]?key|client[_ -]?secret|access[_ -]?token|"
    r"refresh[_ -]?token|密码|密钥)\s*[\"']?\s*[:=：]\s*\S+|"
    r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|"
    r"\bBearer\s+[A-Za-z0-9._~+/=-]+",
    re.IGNORECASE,
)


def _safe_text(value, name):
    _required(value, name)
    if _SECRET.search(value):
        raise ValueError("Credential-like content is not permitted in knowledge storage")
    return value


class KnowledgeStore:
    """SQLite repository. Use one instance per thread; call close() when finished."""

    def __init__(self, path=":memory:"):
        self._db = connect_database(path)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys = ON")
        self._db.executescript("""
            CREATE TABLE IF NOT EXISTS knowledge_entries (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL, scope_kind TEXT NOT NULL,
                scope_id TEXT NOT NULL, kind TEXT NOT NULL,
                title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
                status TEXT NOT NULL, actor_id TEXT NOT NULL, created_at TEXT NOT NULL,
                version INTEGER NOT NULL, root_id TEXT NOT NULL,
                supersedes_id TEXT UNIQUE REFERENCES knowledge_entries(id)
            );
            CREATE INDEX IF NOT EXISTS knowledge_scope_idx ON knowledge_entries
                (tenant_id, scope_kind, scope_id, created_at);
            CREATE TABLE IF NOT EXISTS knowledge_audit (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                tenant_id TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
                entry_id TEXT NOT NULL REFERENCES knowledge_entries(id),
                actor_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL,
                source TEXT NOT NULL
            );
        """)
        # Additive protection for existing databases. This prevents accidental
        # SQL mutation, not a database owner from dropping these triggers.
        for table in ("knowledge_entries", "knowledge_audit"):
            for operation in ("UPDATE", "DELETE"):
                self._db.execute(f"""CREATE TRIGGER IF NOT EXISTS {table}_no_{operation}
                    BEFORE {operation} ON {table} BEGIN
                    SELECT RAISE(ABORT, 'knowledge records are immutable'); END""")
        self._db.commit()

    def close(self):
        self._db.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    @staticmethod
    def _scope(context, scope):
        if not isinstance(context, AccessContext) or not isinstance(scope, Scope):
            raise AccessDenied("An explicit caller context and scope are required")
        if scope not in context.allowed_scopes:
            raise AccessDenied("Caller has no grant for this scope")
        return context.tenant_id, scope.kind, scope.identifier

    def add(self, context, scope, *, kind, title, content, source, status="draft"):
        """Append knowledge, a decision, rule, or resource metadata with a source.

        Rule text is evidence, not executable policy or authorization. Resource
        entries are metadata only; this does not upload, approve or release files.
        """
        self._scope(context, scope)
        with self._db:
            return self._insert(context, scope, kind=kind, title=title, content=content,
                                source=source, status=status)

    def _insert(self, context, scope, *, kind, title, content, source, status, previous=None):
        if kind not in {"knowledge", "decision", "rule", "resource"}:
            raise ValueError("kind must be knowledge, decision, rule, or resource")
        if status not in {"draft", "confirmed", "rejected"}:
            raise ValueError("status must be draft, confirmed, or rejected")
        for name, value in (("title", title), ("content", content), ("source", source)):
            _safe_text(value, name)
        entry_id = str(uuid4())
        timestamp = datetime.now(timezone.utc).isoformat()
        values = (entry_id, *self._scope(context, scope), kind, title, content, source,
                  status, context.actor_id, timestamp,
                  previous["version"] + 1 if previous else 1,
                  previous["root_id"] if previous else entry_id,
                  previous["id"] if previous else None)
        self._db.execute("INSERT INTO knowledge_entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", values)
        self._db.execute("""INSERT INTO knowledge_audit
            (tenant_id, scope_kind, scope_id, entry_id, actor_id, action, created_at, source)
            VALUES (?,?,?,?,?,?,?,?)""",
            (*self._scope(context, scope), entry_id, context.actor_id,
             "supersede" if previous else "create", timestamp, source))
        return self.get(context, scope, entry_id)

    def get(self, context, scope, entry_id):
        params = (*self._scope(context, scope), entry_id)
        row = self._db.execute("""SELECT e.*, EXISTS (
            SELECT 1 FROM knowledge_entries n WHERE n.supersedes_id=e.id
            AND n.tenant_id=e.tenant_id AND n.scope_kind=e.scope_kind AND n.scope_id=e.scope_id
            ) AS is_superseded FROM knowledge_entries e
            WHERE tenant_id=? AND scope_kind=? AND scope_id=? AND id=?""", params).fetchone()
        if row is None:
            raise EntryNotFound("Entry not found in the requested scope")
        return dict(row)

    def list_entries(self, context, scope, *, kind=None, include_superseded=False):
        params = list(self._scope(context, scope))
        query = "SELECT id FROM knowledge_entries e WHERE tenant_id=? AND scope_kind=? AND scope_id=?"
        if kind is not None:
            if kind not in {"knowledge", "decision", "rule", "resource"}:
                raise ValueError("Invalid kind")
            query += " AND kind=?"
            params.append(kind)
        if not include_superseded:
            query += " AND NOT EXISTS (SELECT 1 FROM knowledge_entries n WHERE n.supersedes_id=e.id)"
        query += " ORDER BY created_at, id"
        return [self.get(context, scope, row["id"]) for row in self._db.execute(query, params)]

    def search(self, context, scope, phrase, *, kind=None, confirmed_only=True, limit=25):
        """Literal casefolded substring search in an exact authorized scope.

        Returned matches are evidence, not automatically applicable decisions.
        No semantic inference, cross-scope search, or authorization is implied.
        """
        _required(phrase, "phrase")
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError("limit must be an integer between 1 and 100")
        if type(confirmed_only) is not bool:
            raise ValueError("confirmed_only must be boolean")
        needle = phrase.casefold()
        entries = self.list_entries(context, scope, kind=kind)
        return [entry for entry in entries
                if (not confirmed_only or entry["status"] == "confirmed")
                and (needle in entry["title"].casefold() or needle in entry["content"].casefold())][:limit]

    def supersede(self, context, scope, entry_id, *, content, source, title=None, status="confirmed"):
        """Append a version; never overwrite the original. Only the tip can be replaced."""
        self._scope(context, scope)
        with self._db:
            # Lock before checking the chain tip so concurrent writers cannot fork it.
            self._db.execute("BEGIN IMMEDIATE")
            previous = self.get(context, scope, entry_id)
            if previous["is_superseded"]:
                raise ValueError("Entry already superseded; replace the latest version")
            if previous["status"] == "confirmed" and status == "draft":
                raise ValueError("A draft cannot supersede a confirmed entry; add a separate proposal")
            return self._insert(context, scope, kind=previous["kind"],
                                title=previous["title"] if title is None else title,
                                content=content, source=source, status=status, previous=previous)

    def history(self, context, scope, entry_id):
        entry = self.get(context, scope, entry_id)
        rows = self._db.execute("""SELECT id FROM knowledge_entries
            WHERE tenant_id=? AND scope_kind=? AND scope_id=? AND root_id=? ORDER BY version""",
            (*self._scope(context, scope), entry["root_id"]))
        return [self.get(context, scope, row["id"]) for row in rows]

    def audit(self, context, scope):
        """Return scoped append-only creation/supersession events, not read-access logs."""
        rows = self._db.execute("""SELECT * FROM knowledge_audit
            WHERE tenant_id=? AND scope_kind=? AND scope_id=? ORDER BY sequence""",
            self._scope(context, scope))
        return [dict(row) for row in rows]
