"""Version-pinned GitHub resource catalog. No downloads, inference or execution.

Gemini/other discovery outputs are untrusted proposals. Selection requires a
trusted host verifier for the exact candidate and decision event. This catalog
records selection, never certifies license compatibility or code safety.
"""
from .confined_sqlite import connect as connect_database
import hashlib,json,re,sqlite3
from datetime import datetime,timezone
from .knowledge import AccessContext,Scope,KnowledgeStore,_safe_text

class ResourceCatalog:
    def __init__(self,path,*,decision_verifier=None):
        self.db=connect_database(path);self.db.row_factory=sqlite3.Row
        self.verifier=decision_verifier
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS resource_candidates (
          id TEXT PRIMARY KEY, tenant TEXT NOT NULL, scope_kind TEXT NOT NULL,
          scope_id TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS resource_decisions (
          tenant TEXT NOT NULL, event_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
          decision TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
          PRIMARY KEY(tenant,event_id));
        ''')
    def close(self):self.db.close()
    def propose(self,context,scope,*,repository,revision,summary,category,license_id='UNKNOWN',analysis_source='manual'):
        identity=KnowledgeStore._scope(context,scope)
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9_.-]{1,100}',repository):raise ValueError('owner/repository required')
        if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}',revision):raise ValueError('fixed full commit required')
        for name,value in [('summary',summary),('category',category),('license',license_id),('analysis_source',analysis_source)]:
            _safe_text(value,name)
            if len(value)>8000:raise ValueError('bounded resource metadata required')
        payload=dict(repository=repository.lower(),revision=revision,summary=summary,category=category,license_id=license_id,analysis_source=analysis_source)
        raw=json.dumps(payload,ensure_ascii=False,sort_keys=True)
        cid=hashlib.sha256(json.dumps([identity,payload],sort_keys=True).encode()).hexdigest()
        with self.db:self.db.execute('INSERT OR IGNORE INTO resource_candidates VALUES (?,?,?,?,?,?)',(cid,*identity,raw,'pending'))
        return self.get(context,scope,cid)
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
            self.db.execute('INSERT INTO resource_decisions VALUES (?,?,?,?,?,?)',(context.tenant_id,event_id,candidate_id,decision,context.actor_id,datetime.now(timezone.utc).isoformat()))
            self.db.execute('UPDATE resource_candidates SET state=? WHERE id=?',(decision,candidate_id))
        return self.get(context,scope,candidate_id)
    def search(self,context,scope,*,query='',state='selected',limit=50):
        identity=KnowledgeStore._scope(context,scope)
        if state not in ('pending','selected','rejected','deferred') or type(limit) is not int or not 1<=limit<=100:raise ValueError('bounded catalog search required')
        if type(query) is not str or len(query)>200:raise ValueError('bounded search query required')
        # Literal substring, not caller-controlled SQL wildcard expansion.
        rows=self.db.execute('SELECT id FROM resource_candidates WHERE tenant=? AND scope_kind=? AND scope_id=? AND state=? AND instr(lower(payload),lower(?))>0 ORDER BY id LIMIT ?',(*identity,state,query,limit)).fetchall()
        return [self.get(context,scope,r['id']) for r in rows]
