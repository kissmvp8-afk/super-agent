"""Version-pinned GitHub resource catalog. No downloads, inference or execution.

Gemini/other discovery outputs are untrusted proposals. Selection requires a
trusted host verifier for the exact candidate and decision event. This catalog
records selection, never certifies license compatibility or code safety.
"""
from .confined_sqlite import connect as connect_database
import hashlib,json,re,sqlite3
from datetime import datetime,timezone
from .knowledge import AccessContext,Scope,KnowledgeStore,_safe_text

_REPOSITORY=re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9_.-]{1,100}')
_ALIAS=re.compile(r'(?:https?://(?:www\.)?github\.com/|ssh://git@github\.com/|git@github\.com:|(?:www\.)?github\.com/)'
                  r'([^/\s]+/[^/\s]+?)(?:\.git)?/?',re.IGNORECASE)
# A new revision of a repository in one of these states is not a new candidate: it is waiting for,
# or already has, the owner's answer, and proposing it again returns that candidate unchanged. A deferred one
# may be asked about again (a new proposal becomes a new candidate). docs/resource-review-status.md, "Revisions".
HELD_STATES=('pending','selected','rejected')
# The review status of a candidate (docs/resource-review-status.md). The column is `state`; new catalogs enforce these four values with
# a CHECK constraint, older ones get it from tools/migrate_resource_catalog.py.
REVIEW_STATUSES=('pending','selected','rejected','deferred')
REVIEW_LABELS={'pending':'待审','selected':'入库','rejected':'拒绝','deferred':'稍后看'}
CANDIDATES_TABLE='''CREATE TABLE IF NOT EXISTS resource_candidates (
          id TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope_kind TEXT NOT NULL,
          scope_id TEXT NOT NULL, payload TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('pending','selected','rejected','deferred')))'''

def normalize_repository(value):
    """The one lowercase owner/repository identity for a name or a GitHub URL alias of it."""
    if not isinstance(value,str):raise ValueError('owner/repository required')
    alias=_ALIAS.fullmatch(value)
    name=alias[1] if alias else value
    if not _REPOSITORY.fullmatch(name):raise ValueError('owner/repository required')
    return name.lower()

class ResourceCatalog:
    def __init__(self,path,*,decision_verifier=None):
        self.db=connect_database(path);self.db.row_factory=sqlite3.Row
        self.verifier=decision_verifier
        self.db.executescript(CANDIDATES_TABLE+''';
        CREATE TABLE IF NOT EXISTS resource_decisions (
          tenant TEXT NOT NULL, event_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
          decision TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
          PRIMARY KEY(tenant,event_id));
        ''')
    def close(self):self.db.close()
    def propose(self,context,scope,**fields):
        # Look and insert under one write lock: two collectors cannot both find nothing and both insert.
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            cid=self._propose_locked(context,scope,**fields)
        return self.get(context,scope,cid)
    def _propose_locked(self,context,scope,*,repository,revision,summary,category,license_id='UNKNOWN',analysis_source='manual'):
        """propose inside a write transaction the caller already holds (BEGIN IMMEDIATE); returns the candidate id. Commits nothing."""
        if not self.db.in_transaction:raise RuntimeError('a write transaction is required')
        identity=KnowledgeStore._scope(context,scope)
        repository=normalize_repository(repository)
        if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}',revision):raise ValueError('fixed full commit required')
        for name,value in [('summary',summary),('category',category),('license',license_id),('analysis_source',analysis_source)]:
            _safe_text(value,name)
            if len(value)>8000:raise ValueError('bounded resource metadata required')
        payload=dict(repository=repository,revision=revision,summary=summary,category=category,license_id=license_id,analysis_source=analysis_source)
        raw=json.dumps(payload,ensure_ascii=False,sort_keys=True)
        cid=hashlib.sha256(json.dumps([identity,payload],sort_keys=True).encode()).hexdigest()
        existing=self._existing(identity,cid,repository)
        if existing is not None:return existing
        self.db.execute('INSERT INTO resource_candidates (id,tenant,scope_kind,scope_id,payload,state) VALUES (?,?,?,?,?,?)',(cid,*identity,raw,'pending'))
        return cid
    def _existing(self,identity,cid,repository):
        """The candidate a proposal collapses into, or None: the same proposal, else this repository's held one."""
        if self.db.execute('SELECT 1 FROM resource_candidates WHERE id=?',(cid,)).fetchone():return cid
        rows=self.db.execute('SELECT id,payload FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? '
                             'AND state IN (?,?,?) AND instr(lower(payload),?)>0 ORDER BY state=\'pending\',id',
                             (*identity,*HELD_STATES,repository)).fetchall()
        for row in rows:
            if str(json.loads(row['payload']).get('repository','')).lower()==repository:return row['id']
        return None
    def duplicate_repositories(self,context,scope):
        """Read-only report: repositories with more than one candidate, e.g. from before duplicates were refused."""
        identity=KnowledgeStore._scope(context,scope)
        groups={}
        for row in self.db.execute('SELECT id,state,payload FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? ORDER BY id',identity):
            payload=json.loads(row['payload'])
            groups.setdefault(str(payload.get('repository','')).lower(),[]).append(dict(id=row['id'],state=row['state'],revision=payload.get('revision')))
        return {name:items for name,items in sorted(groups.items()) if len(items)>1}
    def get(self,context,scope,candidate_id):
        identity=KnowledgeStore._scope(context,scope)
        row=self.db.execute('SELECT * FROM resource_candidates WHERE id=? AND tenant=? AND scope_kind=? AND scope_id=?',(candidate_id,*identity)).fetchone()
        if row is None:raise LookupError('resource not visible')
        return dict(id=row['id'],state=row['state'],**json.loads(row['payload']))
    def decide(self,context,scope,candidate_id,*,decision,event_id,evidence):
        self.get(context,scope,candidate_id)
        if decision not in ('selected','rejected','deferred'):raise ValueError('explicit item decision required')
        if not isinstance(event_id,str) or not 1<=len(event_id)<=256:raise ValueError('bounded event identity required')
        if self.verifier is None or self.verifier(context,scope,candidate_id,decision,event_id,evidence) is not True:
            raise PermissionError('authenticated exact user decision required')
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old=self.db.execute('SELECT candidate_id,decision,actor FROM resource_decisions WHERE tenant=? AND event_id=?',(context.tenant_id,event_id)).fetchone()
            if old:
                if tuple(old)!=(candidate_id,decision,context.actor_id):raise ValueError('decision event conflict')
                return self.get(context,scope,candidate_id)
            if self.get(context,scope,candidate_id)['state'] not in ('pending','deferred'):raise ValueError('item already decided; create a new proposal for changes')
            self.db.execute('INSERT INTO resource_decisions (tenant,event_id,candidate_id,decision,actor,created_at) VALUES (?,?,?,?,?,?)',(context.tenant_id,event_id,candidate_id,decision,context.actor_id,datetime.now(timezone.utc).isoformat()))
            self.db.execute('UPDATE resource_candidates SET state=? WHERE id=?',(decision,candidate_id))
        return self.get(context,scope,candidate_id)
    def review_counts(self,context,scope):
        """How many candidates of this scope are in each review status, with the owner-facing label."""
        identity=KnowledgeStore._scope(context,scope)
        counts=dict(self.db.execute('SELECT state,count(*) FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? GROUP BY state',identity).fetchall())
        return {status:{'label':REVIEW_LABELS[status],'count':counts.get(status,0)} for status in REVIEW_STATUSES}
    def search(self,context,scope,*,query='',state='selected',limit=50):
        identity=KnowledgeStore._scope(context,scope)
        if state not in ('pending','selected','rejected','deferred') or type(limit) is not int or not 1<=limit<=100:raise ValueError('bounded catalog search required')
        if type(query) is not str or len(query)>200:raise ValueError('bounded search query required')
        # Literal substring, not caller-controlled SQL wildcard expansion.
        rows=self.db.execute('SELECT id FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state=? AND instr(lower(payload),lower(?))>0 ORDER BY id LIMIT ?',(*identity,state,query,limit)).fetchall()
        return [self.get(context,scope,r['id']) for r in rows]
