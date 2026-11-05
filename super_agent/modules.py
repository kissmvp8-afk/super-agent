"""Local modular plans and a metadata-only reusable knowledge catalog.

AccessContext and promotion flags are trusted caller assertions, NOT authentication
or real tenant isolation. Protect the SQLite file externally. Evidence references
are recorded attestations, not fetched, executed, or independently verified. Full
SHA syntax is checked; commit existence is not. Dependency names/versions are
caller declarations, not independently verified or enforced lockfile pins; a later
verifier must check actual dependency resolution. No network, AI, or code copying.
Use one connection per thread. Writes lock before reading and commit atomically.
"""
import json
import re
import sqlite3
from uuid import uuid4

from .knowledge import AccessDenied, EntryNotFound, KnowledgeStore, Scope, _safe_text


_SHA = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})\Z')


def _text(value, name):
    return _safe_text(value, name)


def _revision(value):
    if not isinstance(value, str) or not _SHA.fullmatch(value):
        raise ValueError('revision must be a full lowercase 40- or 64-character SHA')
    return value


def _metadata(purpose, interface, version, dependencies):
    for name, value in [('purpose', purpose), ('interface', interface), ('version', version)]:
        _text(value, name)
    if not isinstance(dependencies, dict):
        raise ValueError('dependencies must map module/package names to declared versions')
    for name, version_value in dependencies.items():
        _text(name, 'dependency name')
        _text(version_value, 'dependency version')
    return dict(purpose=purpose, interface=interface, version=version,
                dependencies=dict(sorted(dependencies.items())))


def _evidence(values):
    if not isinstance(values, (list, tuple)) or not values:
        raise ValueError('explicit nonempty evidence references are required')
    for value in values:
        _text(value, 'evidence reference')
    if len(set(values)) != len(values):
        raise ValueError('evidence references must be distinct')
    return list(values)


class ModuleCatalog:
    """Append-only catalog of declared, revision-bound module knowledge.

    A plan belongs to one exact scope and originating project. Project scopes
    must match that originating project. Client scopes are customer-wide sharing
    boundaries and may contain multiple projects; they do not isolate projects. Each module is
    optionally pinned on creation; unpinned candidates bind their SHA at verification.
    Changed code/interfaces require a new module record.
    Only candidate -> verified -> retired (or candidate -> retired) is allowed.
    Search is literal keyword matching, deterministic by plan/module ID, and
    returns verified metadata only. It never silently includes global records.
    """

    def __init__(self, path=':memory:'):
        self._db = sqlite3.connect(path, timeout=10)
        self._db.row_factory = sqlite3.Row
        self._db.execute('PRAGMA foreign_keys=ON')
        self._db.executescript('''
            CREATE TABLE IF NOT EXISTS module_plans (
                id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
                scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
                project_id TEXT NOT NULL, purpose TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS planned_modules (
                id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES module_plans(id),
                position INTEGER NOT NULL, revision TEXT NOT NULL,
                metadata TEXT NOT NULL, UNIQUE(plan_id, position));
            CREATE TABLE IF NOT EXISTS module_versions (
                module_id TEXT NOT NULL REFERENCES planned_modules(id),
                sequence INTEGER NOT NULL, maturity TEXT NOT NULL
                    CHECK(maturity IN ('candidate','verified','retired')),
                evidence TEXT NOT NULL, revision TEXT, PRIMARY KEY(module_id,sequence));
            CREATE TABLE IF NOT EXISTS module_audit (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                tenant_id TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
                actor_id TEXT NOT NULL, action TEXT NOT NULL, record_id TEXT NOT NULL,
                detail TEXT NOT NULL);
        ''')
        # Backward-compatible additive migration. Earlier immutable candidates and
        # verified records retain their originally pinned planned_modules revision.
        self._db.execute('BEGIN IMMEDIATE')
        columns = {row['name'] for row in self._db.execute('PRAGMA table_info(module_versions)')}
        if 'revision' not in columns:
            self._db.execute('ALTER TABLE module_versions ADD COLUMN revision TEXT')
        # Database-level append-only protection against accidental SQL mutation.
        # An owner of the database can remove these: this is not a security barrier.
        for table in ('module_plans', 'planned_modules', 'module_versions', 'module_audit'):
            for operation in ('UPDATE', 'DELETE'):
                self._db.execute(f'''CREATE TRIGGER IF NOT EXISTS {table}_no_{operation}
                    BEFORE {operation} ON {table} BEGIN
                    SELECT RAISE(ABORT, 'module catalog records are immutable'); END''')
        self._db.commit()

    def close(self):
        self._db.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    @staticmethod
    def _scope(context, scope):
        return KnowledgeStore._scope(context, scope)

    def _audit(self, context, scope, action, record_id, detail):
        self._db.execute('''INSERT INTO module_audit
            (tenant_id,scope_kind,scope_id,actor_id,action,record_id,detail)
            VALUES (?,?,?,?,?,?,?)''', (*self._scope(context, scope), context.actor_id,
                                       action, record_id, json.dumps(detail, sort_keys=True)))

    def create_plan(self, context, scope, *, project_id, purpose, plan_id=None):
        self._scope(context, scope)
        if scope.kind == 'project' and scope.identifier != project_id:
            raise AccessDenied('Project scope must match the originating project')
        for name, value in [('project_id', project_id), ('purpose', purpose)]:
            _text(value, name)
        plan_id = str(uuid4()) if plan_id is None else _text(plan_id, 'plan_id')
        with self._db:
            self._db.execute('BEGIN IMMEDIATE')
            self._db.execute('INSERT INTO module_plans VALUES (?,?,?,?,?,?)',
                             (plan_id, *self._scope(context, scope), project_id, purpose))
            self._audit(context, scope, 'create_plan', plan_id, {'purpose': purpose})
        return self.get_plan(context, scope, plan_id)

    def get_plan(self, context, scope, plan_id):
        row = self._db.execute('''SELECT * FROM module_plans WHERE
            tenant_id=? AND scope_kind=? AND scope_id=? AND id=?''',
            (*self._scope(context, scope), plan_id)).fetchone()
        if row is None:
            raise EntryNotFound('Plan not found in requested scope')
        plan = dict(row)
        ids = self._db.execute('SELECT id FROM planned_modules WHERE plan_id=? ORDER BY position',
                               (plan_id,)).fetchall()
        plan['modules'] = [self.get_module(context, scope, item['id']) for item in ids]
        return plan

    def _insert_module(self, context, scope, plan_id, module_id, revision, metadata):
        # Scope checked before inspecting or changing this plan.
        self.get_plan(context, scope, plan_id)
        position = self._db.execute('SELECT COALESCE(MAX(position),0)+1 FROM planned_modules WHERE plan_id=?',
                                    (plan_id,)).fetchone()[0]
        self._db.execute('INSERT INTO planned_modules VALUES (?,?,?,?,?)',
                         (module_id, plan_id, position, revision or '', json.dumps(metadata, sort_keys=True)))
        self._db.execute('INSERT INTO module_versions (module_id,sequence,maturity,evidence,revision) VALUES (?,1,?,?,?)',
                         (module_id, 'candidate', '[]', revision))
        self._audit(context, scope, 'add_module', module_id, {'plan_id': plan_id, 'revision': revision})

    def add_module(self, context, scope, plan_id, *, purpose, interface, version,
                   dependencies, revision=None, module_id=None):
        self._scope(context, scope)
        if scope.kind == 'global':
            raise AccessDenied('Global modules require explicit promote_global authorization')
        metadata = _metadata(purpose, interface, version, dependencies)
        if revision is not None:
            _revision(revision)
        module_id = str(uuid4()) if module_id is None else _text(module_id, 'module_id')
        with self._db:
            self._db.execute('BEGIN IMMEDIATE')
            self._insert_module(context, scope, plan_id, module_id, revision, metadata)
        return self.get_module(context, scope, module_id)

    def get_module(self, context, scope, module_id):
        row = self._db.execute('''SELECT m.*,p.tenant_id,p.scope_kind,p.scope_id,p.project_id,
            v.sequence,v.maturity,v.evidence,
            COALESCE(v.revision,NULLIF(m.revision,'')) AS effective_revision FROM planned_modules m
            JOIN module_plans p ON p.id=m.plan_id
            JOIN module_versions v ON v.module_id=m.id
            WHERE p.tenant_id=? AND p.scope_kind=? AND p.scope_id=? AND m.id=?
            ORDER BY v.sequence DESC LIMIT 1''', (*self._scope(context, scope), module_id)).fetchone()
        if row is None:
            raise EntryNotFound('Module not found in requested scope')
        result = dict(row)
        result['revision'] = result.pop('effective_revision')
        result.update(json.loads(result.pop('metadata')))
        result['evidence'] = json.loads(result['evidence'])
        return result

    def verify_module(self, context, scope, module_id, *, revision, evidence):
        """Bind an unpinned candidate, or attest to its exact existing pinned SHA."""
        _revision(revision)
        evidence = _evidence(evidence)
        return self._transition(context, scope, module_id, 'verified', revision, evidence)

    def retire_module(self, context, scope, module_id, *, reason):
        _text(reason, 'reason')
        return self._transition(context, scope, module_id, 'retired', None, None, reason)

    def _transition(self, context, scope, module_id, maturity, revision, evidence, reason=None):
        self._scope(context, scope)
        with self._db:
            self._db.execute('BEGIN IMMEDIATE')
            previous = self.get_module(context, scope, module_id)
            if previous['maturity'] == 'retired' or (maturity == 'verified' and previous['maturity'] != 'candidate'):
                raise ValueError('Invalid maturity transition')
            if maturity == 'verified' and previous['revision'] is not None and revision != previous['revision']:
                raise ValueError('Evidence revision must match the pinned module revision')
            refs = previous['evidence'] if evidence is None else evidence
            bound_revision = revision if maturity == 'verified' else previous['revision']
            self._db.execute('INSERT INTO module_versions (module_id,sequence,maturity,evidence,revision) VALUES (?,?,?,?,?)',
                             (module_id, previous['sequence'] + 1, maturity, json.dumps(refs), bound_revision))
            self._audit(context, scope, maturity, module_id,
                        {'revision': bound_revision, 'evidence': refs, 'reason': reason})
        return self.get_module(context, scope, module_id)

    def search(self, context, scope, phrase, *, limit=25):
        """Return metadata only, never fetch code or apply a module automatically."""
        _text(phrase, 'phrase')
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError('limit must be an integer between 1 and 100')
        ids = self._db.execute('''SELECT m.id FROM planned_modules m JOIN module_plans p
            ON p.id=m.plan_id WHERE p.tenant_id=? AND p.scope_kind=? AND p.scope_id=?
            ORDER BY p.id,m.position,m.id''', self._scope(context, scope)).fetchall()
        needle = phrase.casefold()
        matches = []
        for row in ids:
            module = self.get_module(context, scope, row['id'])
            haystack = ' '.join([module['id'], module['purpose'], module['interface'],
                                 module['version'], *module['dependencies']]).casefold()
            if module['maturity'] == 'verified' and needle in haystack:
                matches.append(module)
        return matches[:limit]

    def promote_global(self, context, source_scope, module_id, *, global_plan_id,
                       purpose, interface, version, dependencies, evidence,
                       promotion_authorized=False, data_authorized=False, new_module_id=None):
        """Publish ONLY explicitly supplied approved metadata and evidence references.

        Both flags must be literal True from a trusted policy layer. The caller
        must authorize disclosure of ALL supplied fields plus the source revision.
        Source client/project IDs, original text, and source evidence are not
        copied into global records. Private provenance is audited in source scope.
        The global plan's project_id must itself be suitable for global readers.
        """
        self._scope(context, source_scope)
        global_scope = Scope('global')
        self._scope(context, global_scope)
        if source_scope.kind == 'global':
            raise ValueError('Source must be a non-global scope')
        if promotion_authorized is not True or data_authorized is not True:
            raise AccessDenied('Explicit promotion and data-sharing authorization required')
        metadata = _metadata(purpose, interface, version, dependencies)
        refs = _evidence(evidence)
        new_id = str(uuid4()) if new_module_id is None else _text(new_module_id, 'new_module_id')
        with self._db:
            self._db.execute('BEGIN IMMEDIATE')
            source = self.get_module(context, source_scope, module_id)
            if source['maturity'] != 'verified':
                raise ValueError('Only verified modules can be promoted')
            self._insert_module(context, global_scope, global_plan_id, new_id, source['revision'], metadata)
            self._db.execute('INSERT INTO module_versions (module_id,sequence,maturity,evidence,revision) VALUES (?,2,?,?,?)',
                             (new_id, 'verified', json.dumps(refs), source['revision']))
            self._audit(context, global_scope, 'verified', new_id,
                        {'revision': source['revision'], 'evidence': refs})
            self._audit(context, source_scope, 'promote_global', module_id, {'global_module_id': new_id})
        return self.get_module(context, global_scope, new_id)

    def audit(self, context, scope):
        rows = self._db.execute('''SELECT * FROM module_audit WHERE
            tenant_id=? AND scope_kind=? AND scope_id=? ORDER BY sequence''', self._scope(context, scope))
        result = []
        for row in rows:
            entry = dict(row)
            entry['detail'] = json.loads(entry['detail'])
            result.append(entry)
        return result
