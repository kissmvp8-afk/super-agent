"""Internal authenticated SDK hooks for cross-app identity and send receipts.

Never expose these hooks as JSON endpoints. Authentication belongs to the two
existing SDK sessions and the sole authenticated card sender. Equal tenant-local
user_id (not names/open_id/union_id) must be supplied by both official events.
Missing user_id fails closed and does not authorize requesting another scope.
"""
from .confined_sqlite import connect as connect_database
from copy import deepcopy
from dataclasses import asdict, replace
import json
import sqlite3

from .first_module import PlanningError
from .lark_choice_evidence import _bounded
from .planning_identity import VerifiedBinding, _digest
from .lark_ws_commands import _CallbackVerifier


class LarkBindingEvidence:
    def __init__(self, path, *, owner, endpoint, decision_open_id, decision_chat,
                 command_bot_open_id, authority, enabled=False):
        if type(enabled) is not bool or not path or str(path)==':memory:':
            raise PlanningError('persistent binding evidence configuration required')
        if owner.tenant_id!=endpoint.tenant_id or owner.app_id==endpoint.app_id:
            raise PlanningError('distinct apps in one tenant required')
        self.owner,self.endpoint=owner,endpoint
        self.operator,self.chat=decision_open_id,decision_chat
        self.authority,self.enabled=authority,enabled
        self.command_verifier=_CallbackVerifier(owner.app_id,owner.tenant_id,command_bot_open_id)
        self.refs={}
        self.db=connect_database(path,timeout=10)
        self.db.execute('''CREATE TABLE IF NOT EXISTS lark_binding_facts (
            kind TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(kind,key))''')
        self.db.commit()

    def close(self):
        self.refs.clear();self.db.close()

    def _save(self,kind,key,fact):
        if not self.enabled:raise PlanningError('binding evidence disabled')
        encoded=json.dumps(fact,sort_keys=True,ensure_ascii=False)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            old=self.db.execute('SELECT payload FROM lark_binding_facts WHERE kind=? AND key=?',(kind,key)).fetchone()
            if old and old[0]!=encoded:raise PlanningError('binding evidence conflict')
            if not old:self.db.execute('INSERT INTO lark_binding_facts VALUES (?,?,?)',(kind,key,encoded))

    def _read(self,kind,key):
        row=self.db.execute('SELECT payload FROM lark_binding_facts WHERE kind=? AND key=?',(kind,key)).fetchone()
        if not row:raise PlanningError('independent binding evidence incomplete')
        return json.loads(row[0])

    def record_command_sdk_identity(self,data):
        """Call only within the existing authenticated Hermes event callback."""
        try:
            intent=self.command_verifier.verify(data)
            if intent.source!=self.owner:raise ValueError()
            user=_bounded(data['event']['sender']['sender_id'].get('user_id'),256,'tenant-local user')
            self._save('identity',_digest(asdict(self.owner)),{'user_id':user})
        except Exception:raise PlanningError('authenticated command identity unavailable') from None

    def record_choice_sdk_identity(self,data):
        """Call ONLY after LarkChoiceEvidence accepted this same SDK callback."""
        try:
            h,e=data['header'],data['event'];op=e['operator']
            if (data['schema']!='2.0' or h['event_type']!='card.action.trigger'
                or h['app_id']!=self.endpoint.app_id or h['tenant_key']!=self.endpoint.tenant_id
                or op['tenant_key']!=self.endpoint.tenant_id or op['open_id']!=self.operator
                or e['context']['open_chat_id']!=self.chat):raise ValueError()
            user=_bounded(op.get('user_id'),256,'tenant-local user')
            self._save('identity',_digest([asdict(self.endpoint),self.operator,self.chat]),{'user_id':user})
        except Exception:raise PlanningError('authenticated decision identity unavailable') from None

    def record_successful_send(self,grant,*,sent_card,sdk_response):
        """Sole sender hook after successful create-message call, never a replay API.

        grant comes from current local question preparation; sent_card is the
        exact option card body supplied to that call, not a response to a prompt.
        sdk_response is the actual official SDK result of that same call.
        No extra message read scope, request or credential discovery is needed.
        """
        try:
            if (type(grant) is not VerifiedBinding or grant.owner!=self.owner or grant.endpoint!=self.endpoint
                or grant.operator_open_id!=self.operator or type(grant.card) is not int
                or not 1<=grant.card<=9007199254740991):raise ValueError()
            choices=[]
            def walk(node):
                if type(node) is list:
                    for item in node:walk(item)
                elif type(node) is dict:
                    if node.get('tag') in ('form','input','select_static','select_person','date_picker','time_picker'):
                        raise ValueError()
                    if node.get('tag')=='button':
                        v=node.get('value')
                        if type(v) is not dict or set(v)!={'card','choice'} or type(v['card']) is not int or v['card']!=grant.card or type(v['choice']) is not int:
                            raise ValueError()
                        choices.append(v['choice'])
                    for item in node.values():walk(item)
            walk(sent_card)
            if not choices or len(choices)>5 or sorted(choices)!=list(range(len(choices))):raise ValueError()
            if sdk_response.success() is not True:raise ValueError()
            body=sdk_response.data
            if (body.message_id!=grant.message_ref or body.chat_id!=self.chat
                or body.msg_type!='interactive' or body.deleted is not False):raise ValueError()
            # The fixed app-authenticated sender owns this hook. Never infer
            # app identity from a user-supplied sender_name or guessed ID format.
            self._save('delivery',_digest([asdict(self.endpoint),grant.message_ref]),
                       {'grant':asdict(grant),'card_digest':_digest(sent_card),'choices':choices})
        except Exception:raise PlanningError('authenticated option delivery receipt unavailable') from None

    def reference_for_binding(self,grant):
        try:
            if not self.enabled or type(grant) is not VerifiedBinding:raise ValueError()
            command=self._read('identity',_digest(asdict(self.owner)))
            decision=self._read('identity',_digest([asdict(self.endpoint),self.operator,self.chat]))
            receipt=self._read('delivery',_digest([asdict(self.endpoint),grant.message_ref]))
            if command!=decision or receipt['grant']!=asdict(grant):raise ValueError()
            if len(self.refs)>=100:raise ValueError()
            reference=object()
            self.refs[reference]=replace(grant,authority=self.authority,
                source_ref='sdk-identity-and-send:'+_digest(receipt))
            return reference
        except Exception:raise PlanningError('independent identity and delivery evidence unavailable') from None

    def verify_binding(self,reference):
        try:return deepcopy(self.refs.pop(reference))
        except (KeyError,TypeError):raise PlanningError('opaque binding reference required') from None

    def verify_revocation(self,reference):
        raise PlanningError('independent administrator revocation required')
