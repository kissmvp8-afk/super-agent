"""Recoverable local bootstrap ledger, not a distributed transaction or executor.

All databases must be retained together. AccessContext and authorization flags are
trusted caller assertions, not authentication. Protect the files externally and
supply non-sensitive requirements only. No AI, checkout, code copying or credential
discovery occurs. Repository operations use the explicitly configured provider.
`ready` means the plan and workflow were registered, never that code was built or
reviewed. An explicitly supplied workspace manager may initialize an empty local
Git directory; it does not clone remote code or build anything. Remote verification is a point-in-time check, not a checkout guarantee.
"""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
from uuid import uuid4

from .knowledge import EntryNotFound, KnowledgeStore, _safe_text
from .modules import _metadata
from .repositories import _name, _request
from .workflow import WorkflowError, _now


class BootstrapError(ValueError):
    pass


def _encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def _plan(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {'purpose', 'modules'}:
        raise BootstrapError('plan requires purpose and modules')
    _safe_text(value['purpose'], 'plan purpose')
    if not isinstance(value['modules'], list) or not value['modules']:
        raise BootstrapError('plan must contain at least one module')
    modules = []
    for module in value['modules']:
        if not isinstance(module, dict) or set(module) != {'purpose', 'interface', 'version', 'dependencies'}:
            raise BootstrapError('module requires purpose, interface, version and dependencies')
        modules.append(_metadata(**module))
    return {'purpose': value['purpose'], 'modules': modules}


class ProjectBootstrap:
    """Serializes local bootstrap attempts; cross-store effects recover by identity.

    One instance per thread. Fixed IDs plus content comparisons recover crashes
    after a downstream commit but before our checkpoint. Unexpected exceptions
    produce a generic blocked reason: provider diagnostic strings may be secret.
    No downstream records are deleted on failure. The checkpoint hook exists for
    deterministic failure tests and receives only a phase name.
    """

    def __init__(self, path, *, repositories, modules, workflow, checkpoint=None, workspace_manager=None):
        if str(path) == ':memory:':
            raise BootstrapError('persistent bootstrap database required')
        self.path = str(Path(path).resolve())
        module_path = modules._db.execute('PRAGMA database_list').fetchone()[2]
        if not module_path or workflow.path == ':memory:':
            raise BootstrapError('all bootstrap stores must be persistent')
        store_paths = [self.path, str(Path(repositories.path).resolve()),
                       str(Path(workflow.path).resolve()), str(Path(module_path).resolve())]
        if len(set(store_paths)) != len(store_paths):
            raise BootstrapError('bootstrap stores require separate databases')
        self.repositories, self.modules, self.workflow = repositories, modules, workflow
        self.workspace_manager = workspace_manager
        self.checkpoint = checkpoint or (lambda phase: None)
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            version = db.execute('PRAGMA user_version').fetchone()[0]
            columns = tuple(row['name'] for row in db.execute('PRAGMA table_info(bootstraps)'))
            expected_columns = ('request_id', 'tenant_id', 'scope_kind', 'scope_id',
                'task_id', 'owner', 'repository_name', 'project_id', 'raw_request',
                'plan_id', 'plan', 'phase', 'status', 'blocked_reason',
                'repository_id', 'provenance_id')
            if (columns and (version not in (1, 2) or columns != expected_columns)) or (not columns and version != 0):
                raise BootstrapError('unsupported bootstrap schema; preserve this database for explicit migration; provenance cannot be inferred')
            self._execute_schema(db, '''CREATE TABLE IF NOT EXISTS bootstraps (
                request_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
                scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
                task_id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL,
                repository_name TEXT NOT NULL, project_id TEXT NOT NULL,
                raw_request TEXT NOT NULL, plan_id TEXT UNIQUE NOT NULL,
                plan TEXT, phase TEXT NOT NULL, status TEXT NOT NULL,
                blocked_reason TEXT, repository_id TEXT, provenance_id TEXT NOT NULL UNIQUE,
                UNIQUE(owner, repository_name));
                CREATE TRIGGER IF NOT EXISTS bootstrap_identity_immutable
                BEFORE UPDATE OF request_id,tenant_id,scope_kind,scope_id,task_id,
                owner,repository_name,project_id,raw_request,plan_id,provenance_id ON bootstraps
                BEGIN SELECT RAISE(ABORT, 'immutable bootstrap identity'); END;
                CREATE TRIGGER IF NOT EXISTS bootstrap_plan_immutable
                BEFORE UPDATE OF plan ON bootstraps WHEN OLD.plan IS NOT NULL
                BEGIN SELECT RAISE(ABORT, 'immutable bootstrap plan'); END;
                CREATE TRIGGER IF NOT EXISTS bootstrap_remote_immutable
                BEFORE UPDATE OF repository_id ON bootstraps WHEN OLD.repository_id IS NOT NULL
                BEGIN SELECT RAISE(ABORT, 'immutable remote identity'); END;
                CREATE TABLE IF NOT EXISTS bootstrap_workspaces (
                    request_id TEXT PRIMARY KEY REFERENCES bootstraps(request_id),
                    base TEXT NOT NULL, record TEXT);
                CREATE TRIGGER IF NOT EXISTS bootstrap_workspace_base_immutable
                BEFORE UPDATE OF request_id,base ON bootstrap_workspaces
                BEGIN SELECT RAISE(ABORT, 'immutable workspace binding'); END;
                CREATE TRIGGER IF NOT EXISTS bootstrap_workspace_record_immutable
                BEFORE UPDATE OF record ON bootstrap_workspaces WHEN OLD.record IS NOT NULL
                BEGIN SELECT RAISE(ABORT, 'immutable workspace result'); END;
                PRAGMA user_version=2;''')
            self.checkpoint('schema')

        # A local provenance record, not an authentication credential. The claim
        # and task are inserted together in the workflow database, never in two
        # separately committed operations. Existing unowned tasks are not adopted.
        self.workflow.db.executescript('''
            CREATE TABLE IF NOT EXISTS bootstrap_task_owners (
                task_id TEXT PRIMARY KEY REFERENCES tasks(id),
                provenance_id TEXT NOT NULL UNIQUE);
            CREATE TRIGGER IF NOT EXISTS bootstrap_task_owner_immutable
                BEFORE UPDATE ON bootstrap_task_owners
                BEGIN SELECT RAISE(ABORT, 'immutable bootstrap task owner'); END;
            CREATE TRIGGER IF NOT EXISTS bootstrap_task_owner_no_delete
                BEFORE DELETE ON bootstrap_task_owners
                BEGIN SELECT RAISE(ABORT, 'immutable bootstrap task owner'); END;
        ''')

    @staticmethod
    def _execute_schema(db, script):
        """Execute DDL without executescript's implicit pre-commit.

        complete_statement keeps trigger bodies intact, including their internal
        semicolons. The caller owns the transaction and its rollback.
        """
        statement = ''
        for line in script.splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                db.execute(statement)
                statement = ''
        if statement.strip():
            raise BootstrapError('incomplete internal schema statement')

    @contextmanager
    def _db(self):
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA synchronous=FULL')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    @staticmethod
    def _scope(context, scope):
        values = KnowledgeStore._scope(context, scope)
        if scope.kind == 'global':
            raise BootstrapError('new projects require a project or client scope')
        return values

    def _get(self, db, context, scope, request_id):
        row = db.execute('''SELECT * FROM bootstraps WHERE request_id=?
            AND tenant_id=? AND scope_kind=? AND scope_id=?''',
            (_request(request_id), *self._scope(context, scope))).fetchone()
        if row is None:
            raise EntryNotFound('Bootstrap not found in requested scope')
        result = dict(row)
        result['plan'] = json.loads(result['plan']) if result['plan'] is not None else None
        workspace = db.execute('SELECT base,record FROM bootstrap_workspaces WHERE request_id=?',
                               (request_id,)).fetchone()
        result['workspace_base'] = workspace['base'] if workspace is not None else None
        result['workspace'] = json.loads(workspace['record']) if workspace is not None and workspace['record'] else None
        return result

    def get(self, context, scope, request_id):
        """Recorded state only; resume revalidates remote identity even when ready."""
        with self._db() as db:
            return self._get(db, context, scope, request_id)

    def start(self, context, scope, *, request_id, task_id, repository_name,
              project_id, raw_request, plan=None, authorized=False):
        scope_values = self._scope(context, scope)
        request_id, task_id = _request(request_id), _request(task_id)
        name = _name(repository_name)
        _safe_text(project_id, 'project_id')
        _safe_text(raw_request, 'raw_request')
        if len(raw_request) > 4096:
            raise BootstrapError('raw request exceeds workflow objective limit')
        if scope.kind == 'project' and scope.identifier != project_id:
            raise BootstrapError('project scope must match project_id')
        plan = _plan(plan)
        if authorized is not True:
            raise BootstrapError('explicit exact repository creation authorization required')
        identity = (request_id, *scope_values, task_id, self.repositories.owner,
                    name, project_id, raw_request)
        plan_id = 'plan-' + hashlib.sha256(_encoded(identity).encode()).hexdigest()
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT * FROM bootstraps WHERE request_id=?', (request_id,)).fetchone()
            if old is not None:
                expected = (*identity, plan_id)
                actual = tuple(old[key] for key in ('request_id', 'tenant_id', 'scope_kind',
                    'scope_id', 'task_id', 'owner', 'repository_name', 'project_id',
                    'raw_request', 'plan_id'))
                if actual != expected or (plan is not None and old['plan'] != _encoded(plan)):
                    raise BootstrapError('request already bound to different immutable inputs')
            else:
                # Do not attach an unrelated task already in the workflow ledger.
                try:
                    self.workflow.task(task_id)
                except WorkflowError:
                    pass
                else:
                    raise BootstrapError('workflow task already exists outside this bootstrap')
                try:
                    db.execute('INSERT INTO bootstraps VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                        (*identity, plan_id, _encoded(plan) if plan is not None else None,
                         'repository', 'pending', None, None, str(uuid4())))
                except sqlite3.IntegrityError:
                    raise BootstrapError('task or repository already bound') from None
        return self.resume(context, scope, request_id)

    def supply_plan(self, context, scope, request_id, plan):
        """Fill a missing plan once; do not replace existing approved requirements."""
        plan = _plan(plan)
        if plan is None:
            raise BootstrapError('nonempty plan required')
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            state = self._get(db, context, scope, request_id)
            if state['plan'] is not None:
                if state['plan'] != plan:
                    raise BootstrapError('plan already bound')
            else:
                db.execute('UPDATE bootstraps SET plan=? WHERE request_id=?', (_encoded(plan), request_id))
        return self.resume(context, scope, request_id)

    def resume(self, context, scope, request_id):
        # Persist the explicit target before any filesystem effect, independently
        # of progress checkpoints. This is not a filesystem/database transaction.
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            state = self._get(db, context, scope, request_id)
            if self.workspace_manager is not None:
                base = str(self.workspace_manager.base)
                if state['workspace_base'] is not None and state['workspace_base'] != base:
                    return self._finish(db, context, scope, request_id, 'workspace', 'blocked', 'workspace_target_changed')
                if state['workspace_base'] is None:
                    db.execute('INSERT INTO bootstrap_workspaces VALUES (?,?,NULL)', (request_id, base))
        # This lock serializes this ledger only. Other databases commit independently.
        with self._db() as db:
            db.execute('BEGIN IMMEDIATE')
            state = self._get(db, context, scope, request_id)
            phase = 'repository'
            try:
                if state['owner'] != self.repositories.owner:
                    raise BootstrapError('configured repository owner differs')
                binding = self.repositories.provision(request_id, state['repository_name'], authorized=True)
                if binding.status in {'unknown', 'creating'}:
                    binding = self.repositories.reconcile(request_id)
                if binding.status != 'ready':
                    return self._finish(db, context, scope, request_id, phase, 'blocked',
                                        'repository_' + binding.status)
                self.repositories.verify_for_workspace(request_id)
                if state['repository_id'] is not None and state['repository_id'] != binding.repository_id:
                    raise BootstrapError('bootstrap remote identity changed')
                if state['repository_id'] is None:
                    db.execute('UPDATE bootstraps SET repository_id=? WHERE request_id=?',
                               (binding.repository_id, request_id))
                self.checkpoint('repository')
                phase = 'plan'
                plan = state['plan']
                if plan is None:
                    return self._finish(db, context, scope, request_id, phase, 'blocked', 'plan_required')
                try:
                    existing = self.modules.get_plan(context, scope, state['plan_id'])
                except EntryNotFound:
                    existing = self.modules.create_plan(context, scope, project_id=state['project_id'],
                        purpose=plan['purpose'], plan_id=state['plan_id'])
                if existing['project_id'] != state['project_id'] or existing['purpose'] != plan['purpose']:
                    raise BootstrapError('existing plan differs')
                expected_ids = [state['plan_id'] + '-module-' + str(i + 1) for i in range(len(plan['modules']))]
                if any(item['id'] not in expected_ids for item in existing['modules']):
                    raise BootstrapError('unrelated modules in plan')
                self.checkpoint('plan')
                phase = 'modules'
                for module_id, metadata in zip(expected_ids, plan['modules']):
                    try:
                        module = self.modules.get_module(context, scope, module_id)
                    except EntryNotFound:
                        module = self.modules.add_module(context, scope, state['plan_id'],
                                                         module_id=module_id, **metadata)
                    if module['plan_id'] != state['plan_id'] or any(module[key] != value for key, value in metadata.items()):
                        raise BootstrapError('existing module differs')
                    self.checkpoint('module')
                phase = 'workflow'
                self._ensure_workflow(state)
                self.checkpoint('workflow')
                # Recheck after downstream work as well, including on a replay.
                phase = 'workspace' if state['workspace_base'] is not None else 'workflow'
                verified = self.repositories.verify_for_workspace(request_id)
                if state['workspace_base'] is not None:
                    # Import platform-specific workspace support only when explicitly used.
                    from .workspaces import Workspace
                    phase = 'workspace'
                    if self.workspace_manager is None:
                        return self._finish(db, context, scope, request_id, phase, 'blocked', 'workspace_manager_required')
                    workspace = self.workspace_manager.prepare(verified, task_id=state['task_id'])
                    if (not isinstance(workspace, Workspace)
                            or workspace.repository_id != verified.repository_id
                            or workspace.task_id != state['task_id']
                            or not workspace.path.is_absolute()
                            or workspace.path.parent != Path(state['workspace_base'])):
                        raise BootstrapError('workspace result identity mismatch')
                    record = dict(path=str(workspace.path), repository_id=workspace.repository_id,
                                  task_id=workspace.task_id, status='prepared', kind='local_git')
                    if state['workspace'] is not None and state['workspace'] != record:
                        raise BootstrapError('workspace result changed')
                    self.checkpoint('workspace')
                    if state['workspace'] is None:
                        db.execute('UPDATE bootstrap_workspaces SET record=? WHERE request_id=?',
                                   (_encoded(record), request_id))
                return self._finish(db, context, scope, request_id, 'ready', 'ready', None)
            except Exception:
                return self._finish(db, context, scope, request_id, phase, 'blocked', phase + '_failed')

    def _ensure_workflow(self, state):
        """Atomic provenance + task creation in Workflow's own SQLite database.

        This intentionally uses the current local Workflow schema; it does not
        promise authorization against a caller able to alter the database itself.
        """
        db = self.workflow.db
        db.execute('BEGIN IMMEDIATE')
        try:
            task = db.execute('SELECT objective FROM tasks WHERE id=?',
                              (state['task_id'],)).fetchone()
            owner = db.execute('SELECT provenance_id FROM bootstrap_task_owners WHERE task_id=?',
                               (state['task_id'],)).fetchone()
            if task is not None:
                if owner is None or owner[0] != state['provenance_id'] or task[0] != state['raw_request']:
                    raise BootstrapError('existing workflow task is not owned by this bootstrap')
            else:
                if owner is not None:
                    raise BootstrapError('orphaned workflow ownership record')
                db.execute('INSERT INTO tasks(id,objective,state,created_at) VALUES (?,?,?,?)',
                           (state['task_id'], state['raw_request'], 'building', _now()))
                db.execute('INSERT INTO bootstrap_task_owners VALUES (?,?)',
                           (state['task_id'], state['provenance_id']))
                self.workflow._event(state['task_id'], 'created', {'objective': state['raw_request']})
            db.commit()
        except BaseException:
            db.rollback()
            raise

    def _finish(self, db, context, scope, request_id, phase, status, reason):
        db.execute('UPDATE bootstraps SET phase=?,status=?,blocked_reason=? WHERE request_id=?',
                   (phase, status, reason, request_id))
        return self._get(db, context, scope, request_id)
