"""Durable, scoped reuse checks before a planning/development handoff.

Order is fixed: mature modules, resource metadata, the open-source resource
library when one is configured (selected items, read-only), GitHub. Searches never copy
code, execute rules, run models, release attachments, or grant action permission.
The installed GitHub adapter is trusted code, not authentication; it must enforce
its own read authorization and return real evidence or label fixtures simulated.
Claims are one-shot handoffs, NOT proof an action ran. No automatic replay after
an uncertain/lost claim. Existing low-level APIs are not an enforcement boundary;
new planner/developer entrypoints must call this gate before doing their work.
"""
from dataclasses import asdict, dataclass
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import time
from urllib.parse import urlsplit
from uuid import uuid4

from .knowledge import AccessDenied, EntryNotFound, KnowledgeStore, Scope, _safe_text
from .modules import ModuleCatalog
from .resource_catalog import ResourceCatalog


class PreflightError(ValueError):
    pass


def _text(value, name, maximum=2000):
    _safe_text(value, name)
    if len(value) > maximum:
        raise PreflightError(name + ' is too long')
    return value


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)


def _time(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise PreflightError('finite timestamp required')
    return value


@dataclass(frozen=True)
class ActionRequest:
    """Identity and input snapshot from the trusted application, not model text.

    input_sha256 must cover the complete planning/development input. Development
    also requires the exact source revision; existence is verified elsewhere.
    action_id must remain stable across retries, including new preflight runs.
    """
    action_id: str
    task_id: str
    phase: str
    input_sha256: str
    revision: str | None = None

    def __post_init__(self):
        _text(self.action_id, 'action_id', 256)
        _text(self.task_id, 'task_id', 256)
        if self.phase not in ('planning', 'development'):
            raise PreflightError('phase must be planning or development')
        if type(self.input_sha256) is not str or not re.fullmatch('[0-9a-f]{64}', self.input_sha256):
            raise PreflightError('full input SHA-256 required')
        if self.revision is not None or self.phase == 'development':
            if type(self.revision) is not str or not re.fullmatch('(?:[0-9a-f]{40}|[0-9a-f]{64})', self.revision):
                raise PreflightError('development requires a fixed full revision')


@dataclass(frozen=True)
class GitHubSearchEvidence:
    """Returned by the trusted read-only adapter, including empty search evidence.

    References describe the actual search/results, not imported source code.
    simulated=False is an adapter assertion, never independent authentication.
    """
    query: str
    result_count: int
    references: tuple[str, ...]
    summary: str
    observed_at: float
    simulated: bool

    def __post_init__(self):
        _text(self.query, 'query')
        _text(self.summary, 'summary', 4000)
        if type(self.result_count) is not int or not 0 <= self.result_count <= 100:
            raise PreflightError('bounded result count required')
        if type(self.simulated) is not bool:
            raise PreflightError('explicit simulation flag required')
        _time(self.observed_at)
        if (type(self.references) is not tuple or not self.references or
                len(self.references) > 100 or len(set(self.references)) != len(self.references)):
            raise PreflightError('distinct, bounded evidence references required even for no matches')
        for reference in self.references:
            _text(reference, 'evidence reference')
            if not self.simulated:
                url = urlsplit(reference)
                if (url.scheme != 'https' or url.hostname not in ('github.com', 'api.github.com')
                        or url.username or url.password or url.port not in (None, 443)):
                    raise PreflightError('observed GitHub evidence requires an HTTPS GitHub reference')


class ResourceLibrarySource:
    """The open-source resource library (super_agent/resource_catalog.py) as a reuse source: its **selected** items, read-only.

    The library is its own SQLite file (the resource review runtime writes it); it is opened with mode=ro and searched with
    ResourceCatalog.search on that connection, so the query semantics are the catalog's own. Nothing here can write it. The
    installer owns this object (and closes it); one library file per gate. Queries are limited to the catalog's 200 characters.
    """
    MAX_QUERY = 200

    def __init__(self, path):
        real = os.path.realpath(path)
        if not os.path.isfile(real):
            raise PreflightError('resource library database file required')
        self.path = real
        self._db = sqlite3.connect(Path(real).as_uri() + '?mode=ro', uri=True, isolation_level=None, timeout=10)
        try:
            self._db.row_factory = sqlite3.Row
            if self._db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='resource_candidates'").fetchone() is None:
                raise PreflightError('not a resource library database')
        except Exception:
            self._db.close()
            raise
        catalog = object.__new__(ResourceCatalog)   # the catalog's search on the read-only connection; no schema writes
        catalog.db, catalog.verifier = self._db, None
        self._catalog = catalog

    def identity(self):
        return {'path': self.path}

    def search(self, context, scope, query, limit=100):
        return self._catalog.search(context, scope, query=query, state='selected', limit=limit)

    def close(self):
        self._db.close()


class ActionPreflight:
    """One instance per thread, persistent SQLite file shared with both catalogs.

    The project scope is exact. Explicitly including tenant-global lookup is
    allowed only with a grant; other projects and client-wide scopes are rejected.
    No implicit global inheritance. This is not an OS or multi-user boundary.
    """
    def __init__(self, path, *, github_search, mode='simulation', max_age=900, clock=time.time, resource_library=None):
        if str(path) in ('', ':memory:'):
            raise PreflightError('shared persistent database required')
        if mode not in ('simulation', 'observed'):
            raise PreflightError('mode must be simulation or observed')
        if type(max_age) is not int or not 1 <= max_age <= 86400:
            raise PreflightError('max_age must be 1..86400 seconds')
        if github_search is None or not callable(getattr(github_search, 'search', None)):
            raise PreflightError('explicit trusted GitHub search adapter required')
        if resource_library is not None and type(resource_library) is not ResourceLibrarySource:
            raise PreflightError('resource library must be a ResourceLibrarySource')
        self.github_search, self.mode, self.max_age, self.clock = github_search, mode, max_age, clock
        self.resource_library = resource_library
        # The ordered sources of every run of this gate; a run is claimable only by a gate with the same sources.
        self.sources = ('modules', 'resources') + (('resource_library',) if resource_library is not None else ()) + ('github',)
        self.modules = ModuleCatalog(path)
        self.knowledge = KnowledgeStore(path)
        self.db = self.knowledge._db
        self.db.executescript('''
            CREATE TABLE IF NOT EXISTS action_preflights (
                id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
                actor_id TEXT NOT NULL, request_json TEXT NOT NULL, query TEXT NOT NULL,
                lookup_scopes TEXT NOT NULL, rules_json TEXT NOT NULL, mode TEXT NOT NULL,
                created_at REAL NOT NULL, expires_at REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS action_preflight_checks (
                run_id TEXT NOT NULL REFERENCES action_preflights(id),
                position INTEGER NOT NULL, source TEXT NOT NULL,
                status TEXT NOT NULL, evidence_json TEXT NOT NULL,
                recorded_at REAL NOT NULL, PRIMARY KEY(run_id, position));
            CREATE TABLE IF NOT EXISTS action_preflight_claims (
                tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, action_id TEXT NOT NULL,
                run_id TEXT NOT NULL UNIQUE REFERENCES action_preflights(id),
                actor_id TEXT NOT NULL, claimed_at REAL NOT NULL,
                PRIMARY KEY(tenant_id, project_id, action_id));
        ''')
        for table in ('action_preflights', 'action_preflight_checks', 'action_preflight_claims'):
            for operation in ('UPDATE', 'DELETE'):
                self.db.execute(f'''CREATE TRIGGER IF NOT EXISTS {table}_no_{operation}
                    BEFORE {operation} ON {table} BEGIN
                    SELECT RAISE(ABORT, 'preflight evidence is immutable'); END''')
        self.db.commit()

    def close(self):
        self.modules.close()
        self.knowledge.close()

    def _project(self, context, scope):
        self.knowledge._scope(context, scope)
        if scope.kind != 'project':
            raise AccessDenied('action handoff requires an exact project scope')

    def _scopes(self, context, scope, lookup_scopes):
        self._project(context, scope)
        scopes = (scope,) if lookup_scopes is None else tuple(lookup_scopes)
        if scope not in scopes or len(set(scopes)) != len(scopes):
            raise AccessDenied('project scope and distinct explicit lookup scopes required')
        for item in scopes:
            self.knowledge._scope(context, item)
            if item != scope and item.kind != 'global':
                raise AccessDenied('other projects and client-wide lookups are not allowed')
        return scopes

    def _rules(self, context, scopes):
        return [entry for scope in scopes
                for entry in self.knowledge.list_entries(context, scope, kind='rule')
                if entry['status'] == 'confirmed']

    def _local(self, context, scopes, query, source):
        results = []
        for scope in scopes:
            if source == 'modules':
                entries = self.modules.search(context, scope, query, limit=100)
            elif source == 'resource_library':
                entries = self.resource_library.search(context, scope, query, limit=100)
            else:
                entries = self.knowledge.search(context, scope, query, kind='resource', limit=100)
            results.append({'scope': asdict(scope), 'matches': entries})
        return {'query': query, 'limit_per_scope': 100, 'scopes': results,
                'metadata_only': True, 'source_contents_verified': False}

    def _record(self, run_id, position, source, status, evidence):
        with self.db:
            self.db.execute('INSERT INTO action_preflight_checks VALUES (?,?,?,?,?,?)',
                            (run_id, position, source, status, _json(evidence), _time(self.clock())))

    def check(self, context, scope, request, *, query, lookup_scopes=None):
        """Run every source in order (self.sources) and persist success, empty, or failure.

        A search failure is recorded, later sources are not run, and the returned
        run cannot be claimed. Retrying needs a new run; no outcome is fabricated.
        Only query is sent to the GitHub adapter, never private rules/resources.
        """
        self.require_idle()
        scopes = self._scopes(context, scope, lookup_scopes)
        if type(request) is not ActionRequest:
            raise PreflightError('ActionRequest required')
        _text(query, 'query')
        now = _time(self.clock())
        run_id = str(uuid4())
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.db.execute('INSERT INTO action_preflights VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                            (run_id, context.tenant_id, scope.identifier, context.actor_id,
                             _json(asdict(request)), query, _json([asdict(s) for s in scopes]),
                             _json(self._rules(context, scopes)), self.mode, now, now + self.max_age))
        for position, source in enumerate(self.sources, 1):
            try:
                if source != 'github':
                    evidence = self._local(context, scopes, query, source)
                    found = any(item['matches'] for item in evidence['scopes'])
                else:
                    report = self.github_search.search(query)
                    if type(report) is not GitHubSearchEvidence or report.query != query:
                        raise PreflightError('GitHub search evidence does not match query')
                    if report.simulated != (self.mode == 'simulation'):
                        raise PreflightError('simulation and observed evidence cannot be mixed')
                    observed_now = _time(self.clock())
                    if not observed_now - self.max_age <= report.observed_at <= observed_now:
                        raise PreflightError('GitHub search evidence is stale or future-dated')
                    evidence = asdict(report)
                    found = report.result_count > 0
            except Exception:
                # Never persist exception messages: transport errors can contain
                # credentials or private content. Failure is not a no-match.
                self._record(run_id, position, source, 'error', {'reason': 'search failed or evidence invalid'})
                break
            self._record(run_id, position, source, 'matched' if found else 'no_match', evidence)
        return self.get(context, scope, run_id)

    def get(self, context, scope, run_id):
        self._project(context, scope)
        row = self.db.execute('SELECT * FROM action_preflights WHERE id=? AND tenant_id=? AND project_id=?',
                              (run_id, context.tenant_id, scope.identifier)).fetchone()
        if row is None:
            raise EntryNotFound('preflight not found in requested project')
        result = dict(row)
        for field in ('request_json', 'lookup_scopes', 'rules_json'):
            result[field] = json.loads(result[field])
        checks = self.db.execute('SELECT * FROM action_preflight_checks WHERE run_id=? ORDER BY position',
                                 (run_id,)).fetchall()
        result['checks'] = [dict(item, evidence_json=json.loads(item['evidence_json'])) for item in checks]
        result['claimed'] = self.db.execute('SELECT 1 FROM action_preflight_claims WHERE run_id=?',
                                            (run_id,)).fetchone() is not None
        result['checks_complete'] = (len(checks) == len(self.sources)
                                     and all(item['status'] in ('matched', 'no_match') for item in checks))
        result['execution_verified'] = False
        return result

    def claim(self, context, scope, run_id, request, *, mode):
        """Consume complete fresh evidence once, before a matching local action.

        Claiming does NOT approve or execute an action. Installation must enforce
        authorization independently, revalidate input bytes/revision, and never
        replay a claimed action just because its response was lost.
        """
        self.require_idle()
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return self._claim_locked(context, scope, run_id, request, mode=mode)

    def require_idle(self):
        if self.db.in_transaction or self.modules._db.in_transaction:
            raise PreflightError('preflight owns its transaction boundary')

    def require_shared(self, connection):
        """Verify the caller's transaction can atomically claim these catalogs."""
        self.require_idle()
        paths = []
        for db in (self.db, self.modules._db, connection):
            path = next(row[2] for row in db.execute('PRAGMA database_list') if row[1] == 'main')
            if not path:
                raise PreflightError('persistent shared preflight/task database required')
            paths.append(os.path.realpath(path))
        if len(set(paths)) != 1:
            raise PreflightError('preflight and task must use the same database')

    def shared_transaction(self, connection):
        """Internal view; it neither owns nor commits the caller's transaction.

        All knowledge and module reads use this same connection, including under
        WAL. A stale reader on the installation object's connection cannot grant
        a claim. Never close this borrowed view.
        """
        self.require_shared(connection)
        if not connection.in_transaction:
            raise PreflightError('caller must own a shared write transaction')
        view = object.__new__(ActionPreflight)
        view.__dict__ = dict(self.__dict__)
        view.db = connection
        view.knowledge = object.__new__(KnowledgeStore)
        view.knowledge._db = connection
        view.modules = object.__new__(ModuleCatalog)
        view.modules._db = connection
        return view

    def _claim_locked(self, context, scope, run_id, request, *, mode):
        if not self.db.in_transaction:
            raise PreflightError('shared write transaction required')
        self._project(context, scope)
        if type(request) is not ActionRequest:
            raise PreflightError('ActionRequest required')
        run = self.get(context, scope, run_id)
        now = _time(self.clock())
        if run['actor_id'] != context.actor_id or run['request_json'] != asdict(request):
            raise PreflightError('actor or action input differs from checked request')
        if mode != self.mode or mode != run['mode']:
            raise PreflightError('simulation evidence cannot authorize an observed handoff')
        if not run['created_at'] <= now < run['expires_at']:
            raise PreflightError('preflight expired or clock moved backwards')
        if not run['checks_complete']:
            raise PreflightError('all ordered searches must complete successfully')
        if [item['source'] for item in run['checks']] != list(self.sources):
            raise PreflightError('reuse checks must be ordered and from this gate\'s sources')
        github = run['checks'][-1]['evidence_json']
        if not now - self.max_age <= github['observed_at'] <= now:
            raise PreflightError('GitHub evidence expired')
        scopes = self._scopes(context, scope, [Scope(**item) for item in run['lookup_scopes']])
        if self._rules(context, scopes) != run['rules_json']:
            raise PreflightError('confirmed rules changed; fresh checks required')
        for item in run['checks'][:-1]:   # every local source, the resource library included, read again inside this claim
            if self._local(context, scopes, run['query'], item['source']) != item['evidence_json']:
                raise PreflightError('catalog changed; fresh checks required')
        try:
            self.db.execute('INSERT INTO action_preflight_claims VALUES (?,?,?,?,?,?)',
                            (context.tenant_id, scope.identifier, request.action_id, run_id, context.actor_id, now))
        except sqlite3.IntegrityError:
            raise PreflightError('action already claimed; reconcile without replay') from None
        return {'preflight_id': run_id, 'action_id': request.action_id, 'task_id': request.task_id,
                'phase': request.phase, 'mode': mode, 'status': 'claimed_not_executed',
                'execution_verified': False}
