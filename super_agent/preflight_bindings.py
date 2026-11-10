"""Trusted per-task reuse binding for existing planning/development entrypoints.

No network adapter, model selection, service startup or deployment. Guards apply
only to explicitly enrolled, not-yet-started tasks and survive restarts. Removing
an in-memory binding cannot bypass the recorded requirement. Authorization and
installation configuration remain the caller's responsibility.
"""
from dataclasses import asdict, dataclass
import hashlib
import json

from .action_preflight import ActionPreflight, ActionRequest, PreflightError
from .knowledge import AccessContext, Scope, _safe_text


def encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)


@dataclass(frozen=True)
class ReuseCheckBinding:
    gate: ActionPreflight
    context: AccessContext
    scope: Scope
    query: str
    lookup_scopes: tuple = ()
    local_reuse: tuple = ()  # (source, record id, suitability reason), trusted per-task choice

    def __post_init__(self):
        if type(self.gate) is not ActionPreflight or type(self.context) is not AccessContext:
            raise PreflightError('trusted preflight gate and access context required')
        _safe_text(self.query, 'query')
        if len(self.query) > 2000:
            raise PreflightError('query is too long')
        scopes = self.gate._scopes(self.context, self.scope, self.lookup_scopes or None)
        object.__setattr__(self, 'lookup_scopes', scopes)
        if self.local_reuse:
            if (type(self.local_reuse) is not tuple or len(self.local_reuse) != 3
                    or self.local_reuse[0] not in ('modules', 'resources')):
                raise PreflightError('exact local reuse selection required')
            for value in self.local_reuse:
                _safe_text(value, 'local reuse')

    def identity(self):
        identity = {'tenant': self.context.tenant_id, 'actor': self.context.actor_id,
                'scope': asdict(self.scope), 'query': self.query, 'mode': self.gate.mode,
                'lookup_scopes': [asdict(scope) for scope in self.lookup_scopes]}
        if self.local_reuse:
            identity['local_reuse'] = dict(zip(('source', 'id', 'reason'), self.local_reuse))
        return identity

    def check(self, request):
        return self.gate.check(self.context, self.scope, request, query=self.query,
                               lookup_scopes=self.lookup_scopes, local_reuse=self.identity().get('local_reuse'))


def initialize_guards(db):
    db.execute('''CREATE TABLE IF NOT EXISTS action_entry_guards (
        entry_kind TEXT NOT NULL, entry_id TEXT NOT NULL,
        binding_json TEXT NOT NULL, request_json TEXT NOT NULL,
        PRIMARY KEY(entry_kind,entry_id))''')
    for operation in ('UPDATE', 'DELETE'):
        db.execute(f'''CREATE TRIGGER IF NOT EXISTS action_entry_guards_no_{operation}
            BEFORE {operation} ON action_entry_guards BEGIN
            SELECT RAISE(ABORT, 'entry reuse requirement is immutable'); END''')
    db.commit()


def enroll_locked(db, kind, entry_id, binding, request):
    if not db.in_transaction or type(binding) is not ReuseCheckBinding:
        raise PreflightError('trusted binding and owned transaction required')
    binding.gate.require_shared(db)
    expected = (encoded(binding.identity()), encoded(asdict(request)))
    row = db.execute('SELECT binding_json,request_json FROM action_entry_guards WHERE entry_kind=? AND entry_id=?',
                     (kind, entry_id)).fetchone()
    if row is not None:
        if tuple(row) != expected:
            raise PreflightError('entry reuse requirement or input changed')
    else:
        db.execute('INSERT INTO action_entry_guards VALUES (?,?,?,?)', (kind, entry_id, *expected))


def claim_locked(db, kind, entry_id, binding, run_id, request):
    """Called inside the same transaction as the consumer's state transition."""
    if not db.in_transaction:
        raise PreflightError('owned entry transaction required')
    row = db.execute('SELECT binding_json,request_json FROM action_entry_guards WHERE entry_kind=? AND entry_id=?',
                     (kind, entry_id)).fetchone()
    if row is None:
        if binding is not None or run_id is not None:
            raise PreflightError('enroll this task before supplying reuse evidence')
        return None
    if type(binding) is not ReuseCheckBinding or not run_id:
        raise PreflightError('this task requires its configured reuse checks before starting')
    if (row['binding_json'], row['request_json']) != (encoded(binding.identity()), encoded(asdict(request))):
        raise PreflightError('entry reuse requirement or input changed')
    gate = binding.gate.shared_transaction(db)
    run = gate.get(binding.context, binding.scope, run_id)
    identity = binding.identity()
    if run['query'] != identity['query'] or run['lookup_scopes'] != identity['lookup_scopes']:
        raise PreflightError('preflight query or lookup scopes differ from task policy')
    recorded_reuse = run['checks'][-1]['evidence_json'].get('local_reuse') if run['checks'] else None
    if recorded_reuse != identity.get('local_reuse'):
        raise PreflightError('local reuse selection differs from task policy')
    return gate._claim_locked(binding.context, binding.scope, run_id, request, mode=identity['mode'])


def planning_request(task, claim_id):
    # The source identity, command/message IDs and exact text are all included;
    # a caller cannot check convenient text while claiming a different intake.
    payload = {'task_id': task.task_id, 'intent': asdict(task.intent), 'claim_id': claim_id}
    digest = hashlib.sha256(encoded(payload).encode()).hexdigest()
    return ActionRequest('planning:' + task.task_id, task.task_id, 'planning', digest)


def development_request(task_id, request, fingerprint):
    # fingerprint is the queue's existing hash over instruction/artifacts,
    # revision, immutable profile, role and route, never a caller-supplied digest.
    return ActionRequest('development:' + request.request_id, task_id, 'development',
                         fingerprint, request.revision)
