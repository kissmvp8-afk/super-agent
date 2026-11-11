"""Internal planning-to-quarantine bridge. Never publishes cards or releases bytes.

Construct with protected trusted planning/evidence SQLite connections and an
already validated installation pairing. Never expose these methods as JSON APIs.
"""
from dataclasses import asdict
import hashlib,json
from super_agent.asset_quarantine import AssetError
from super_agent.task_asset_requests import TaskAssetRequests,AssetSourceBinding

def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()

class PlanningAssets:
    def __init__(self,intake,receiver,planning_db,*,command_source,athena_endpoint,athena_operator):
        self.intake,self.receiver,self.planning=intake,receiver,planning_db
        self.command_source,self.endpoint,self.operator=command_source,athena_endpoint,athena_operator
        self.bridge=TaskAssetRequests(intake,receiver.q,bindings=[AssetSourceBinding(command_source,receiver.source)])
        self.db=receiver.db
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS asset_proposals(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL,digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS asset_selections(request_id TEXT PRIMARY KEY,question_id TEXT UNIQUE NOT NULL,binding_id TEXT NOT NULL,event_id TEXT NOT NULL,proposal_digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS asset_delivery_receipts(asset_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,task_id TEXT NOT NULL,payload TEXT NOT NULL);
        ''')
    def propose(self,*,command_id,request_id,question_id,ask_digest,approved_choice,media_type,max_bytes,expires):
        """Trusted planner supplies an exact already-issued question, never guesses."""
        if type(approved_choice) is not int or approved_choice<0:raise AssetError('invalid option')
        task=self.intake.get(command_id)
        if task.intent.source!=self.command_source:raise AssetError('wrong task owner')
        q=self.planning.execute('SELECT * FROM planning_questions WHERE id=?',(question_id,)).fetchone()
        if q is None or q['task_id']!=task.task_id or digest(json.loads(q['ask_json']))!=ask_digest:
            raise AssetError('question not bound to task')
        ask=json.loads(q['ask_json'])
        if approved_choice>=len(ask['options']) or ask['options'][approved_choice]!='提供素材':raise AssetError('explicit asset option required')
        scope=dict(command_id=command_id,request_id=request_id,task_id=task.task_id,media_type=media_type,max_bytes=max_bytes,expires=expires)
        if 'asset-request:'+digest(scope) not in ask['text']:raise AssetError('question lacks exact asset scope')
        payload=dict(command_id=command_id,request_id=request_id,task_id=task.task_id,question_id=question_id,
            ask_digest=ask_digest,approved_choice=approved_choice,media_type=media_type,max_bytes=max_bytes,expires=expires)
        self.bridge.register(command_id,request_id=request_id,attachment_source=self.receiver.source,
            media_type=media_type,max_bytes=max_bytes,expires=expires,enabled=True)
        encoded=json.dumps(payload,sort_keys=True,ensure_ascii=False)
        with self.db:
            old=self.db.execute('SELECT payload FROM asset_proposals WHERE request_id=?',(request_id,)).fetchone()
            if old and old[0]!=encoded:raise AssetError('proposal immutable')
            self.db.execute('INSERT OR IGNORE INTO asset_proposals VALUES (?,?,?)',(request_id,encoded,digest(payload)))
        return payload
    def select_from_authenticated_answer(self,request_id,*,validate_only=False):
        # One consistent evidence snapshot, including binding revocation state.
        self.planning.execute("SAVEPOINT asset_evidence")
        try:
            return self._select_from_authenticated_answer(request_id,validate_only=validate_only)
        finally:
            self.planning.execute("RELEASE SAVEPOINT asset_evidence")

    def _select_from_authenticated_answer(self,request_id,*,validate_only=False):
        row=self.db.execute('SELECT * FROM asset_proposals WHERE request_id=?',(request_id,)).fetchone()
        if row is None:raise AssetError('unknown proposal')
        p=json.loads(row['payload']);task=self.intake.get(p['command_id'])
        if task.task_id!=p['task_id'] or task.intent.source!=self.command_source:raise AssetError('task changed')
        q=self.planning.execute('SELECT * FROM planning_questions WHERE id=?',(p['question_id'],)).fetchone()
        a=self.planning.execute('SELECT * FROM planning_answers WHERE question_id=?',(p['question_id'],)).fetchone()
        if q is None or a is None or q['task_id']!=p['task_id'] or a['task_id']!=p['task_id'] or a['status']!='decision_recorded':raise AssetError('accepted exact answer required')
        ask=json.loads(q['ask_json']);answer=json.loads(a['answer_json'])
        if digest(ask)!=p['ask_digest'] or type(answer.get('choice')) is not int or answer['choice']!=p['approved_choice'] or answer.get('text') not in (None,'') or answer.get('by')!=self.operator or answer.get('options')!=ask['options']:
            raise AssetError('choice does not approve exact proposal')
        bindings=self.planning.execute("SELECT * FROM planning_identity_bindings WHERE question_id=? AND state='active'",(p['question_id'],)).fetchall()
        if len(bindings)!=1:raise AssetError('unique trusted binding required')
        b=bindings[0];g=json.loads(b['payload_json'])
        if (g['command_id']!=p['command_id'] or g['task_id']!=p['task_id'] or g['question_id']!=p['question_id'] or
            g['owner']!=asdict(self.command_source) or g['endpoint']!=self.endpoint or g['operator_open_id']!=self.operator or g['card']!=a['card'] or answer['card']!=a['card'] or g['revision']!=q['fingerprint']):
            raise AssetError('identity binding mismatch')
        events=self.planning.execute('SELECT * FROM planning_identity_events WHERE binding_id=?',(b['id'],)).fetchall()
        if len(events)!=1 or events[0]['app_id']!=self.endpoint['app_id'] or events[0]['hub_id']!=self.endpoint['hub_id']:
            raise AssetError('authenticated callback evidence required')
        if not self.planning.execute("SELECT 1 FROM planning_identity_audit WHERE binding_id=? AND action='answer_consumed'",(b['id'],)).fetchone():raise AssetError('consumption audit required')
        if validate_only:
            return {'request_id':request_id,'task_id':p['task_id'],'state':'authorization_verified'}
        values=(request_id,p['question_id'],b['id'],events[0]['event_id'],row['digest'])
        with self.db:
            old=self.db.execute('SELECT * FROM asset_selections WHERE request_id=?',(request_id,)).fetchone()
            if old and tuple(old)!=values:raise AssetError('selection immutable')
            self.db.execute('INSERT OR IGNORE INTO asset_selections VALUES (?,?,?,?,?)',values)
        self.receiver.select_trusted_request(request_id)
        return {'request_id':request_id,'task_id':p['task_id'],'state':'selected'}
    def quarantine_receipt(self,asset_id):
        """Audit-only metadata reference. Never a safe-to-execute/release token."""
        a=self.db.execute('SELECT * FROM assets WHERE asset_id=?',(asset_id,)).fetchone()
        if a is None or a['state']!='quarantined':raise AssetError('quarantined asset required')
        p=self.db.execute('SELECT payload FROM asset_proposals WHERE request_id=?',(a['request_id'],)).fetchone()
        selected=self.db.execute('SELECT * FROM asset_selections WHERE request_id=?',(a['request_id'],)).fetchone()
        if p is None or selected is None:raise AssetError('audited task selection required')
        self.receiver.q._verify_stored(a);proposal=json.loads(p[0])
        receipt={'asset_id':asset_id,'request_id':a['request_id'],'task_id':proposal['task_id'],
          'media_type':a['media_type'],'size':a['size'],'sha256':a['sha256'],'state':'quarantined',
          'malware_scanned':False,'available_for_execution':False,'question_id':selected['question_id'],'event_id':selected['event_id']}
        encoded=json.dumps(receipt,sort_keys=True)
        with self.db:
            old=self.db.execute('SELECT payload FROM asset_delivery_receipts WHERE asset_id=?',(asset_id,)).fetchone()
            if old and old[0]!=encoded:raise AssetError('receipt mismatch')
            self.db.execute('INSERT OR IGNORE INTO asset_delivery_receipts VALUES (?,?,?,?)',(asset_id,a['request_id'],proposal['task_id'],encoded))
        return receipt
