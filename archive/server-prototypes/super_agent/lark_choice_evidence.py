"""Minimal durable evidence from an already authenticated Lark SDK callback.

No listener, HTTP endpoint, credential discovery, outgoing message or model call.
The installer must wire record_sdk_callback ONLY inside the existing official
SDK authenticated callback, before forwarding that callback to the hub. Calling
it on arbitrary JSON does not authenticate the JSON. Do not expose it as a tool.
One existing callback consumer is reused, never a competing second connection.
"""
from .confined_sqlite import connect as connect_database
from copy import deepcopy
from dataclasses import asdict
import json
import sqlite3

from .first_module import PlanningError, _text
from .planning_identity import DecisionEndpoint, VerifiedAnswerEvidence, _digest, _operator


def _bounded(value, limit, label):
    _text(value, limit, label)
    return value


def _obj(value):
    if type(value) is not dict:
        raise PlanningError('choice event object required')
    return value


class LarkChoiceEvidence:
    """One connection per owning callback/worker thread; protected local DB.

    enabled applies only to recording authenticated SDK callbacks. Read-side
    evidence cannot be fabricated through answer provenance. Existing binding
    authentication remains delegated to the installation's admin verifier.
    """
    def __init__(self, path, *, endpoint, owner_open_id, chat_id, authority,
                 admin_verifier=None, enabled=False):
        if type(endpoint) is not DecisionEndpoint or type(enabled) is not bool:
            raise PlanningError('explicit endpoint and boolean enablement required')
        if not isinstance(path, str) or not path or path == ':memory:':
            raise PlanningError('persistent protected evidence database required')
        _operator(owner_open_id)
        _text(chat_id,500,'private owner chat')
        _text(authority,256,'evidence authority')
        self.endpoint, self.owner, self.chat = endpoint, owner_open_id, chat_id
        self.authority, self.admin_verifier, self.enabled = authority, admin_verifier, enabled
        self._references = {}
        self.db = connect_database(path, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute('''CREATE TABLE IF NOT EXISTS lark_choice_evidence (
            hub TEXT NOT NULL, app TEXT NOT NULL, tenant TEXT NOT NULL,
            event TEXT NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(hub,app,tenant,event))''')
        self.db.commit()

    def close(self):
        self._references.clear()
        self.db.close()

    def record_sdk_callback(self, data):
        """Internal authenticated SDK callback hook, NOT a JSON authentication API.

        Fail closed; persist only bounded identifiers and numeric choice. Tokens,
        form content and the full callback are never saved or returned. Caller
        must not forward an event to hub.answer when this operation fails.
        """
        if not self.enabled:
            raise PlanningError('choice evidence recording disabled')
        try:
            data = _obj(data); header = _obj(data.get('header')); event = _obj(data.get('event'))
            operator = _obj(event.get('operator')); action = _obj(event.get('action'))
            context = _obj(event.get('context')); value = _obj(action.get('value'))
            if (data.get('schema') != '2.0' or header.get('event_type') != 'card.action.trigger'
                or header.get('app_id') != self.endpoint.app_id
                or header.get('tenant_key') != self.endpoint.tenant_id
                or operator.get('tenant_key') != self.endpoint.tenant_id
                or operator.get('open_id') != self.owner
                or context.get('open_chat_id') != self.chat or event.get('host') != 'im_message'):
                raise ValueError()
            if set(value) != {'card','choice'} or type(value['card']) is not int or not 1<=value['card']<=9007199254740991:
                raise ValueError()
            if type(value['choice']) is not int or not 0<=value['choice']<5:
                raise ValueError()
            if any(action.get(field) not in (None,'',{}) for field in ('form_value','input_value')):
                raise ValueError()
            event_id = _bounded(header.get('event_id'),256,'event id')
            message = _bounded(context.get('open_message_id'),500,'delivered card message')
            payload = {'endpoint':asdict(self.endpoint),'event_id':event_id,
                       'operator':self.owner,'chat_id':self.chat,'message_ref':message,
                       'card':value['card'],'choice':value['choice']}
            digest = _digest(payload)
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                row = self.db.execute('SELECT digest FROM lark_choice_evidence WHERE hub=? AND app=? AND tenant=? AND event=?',
                    (self.endpoint.hub_id,self.endpoint.app_id,self.endpoint.tenant_id,event_id)).fetchone()
                if row and row['digest'] != digest:
                    raise ValueError()
                if not row:
                    self.db.execute('INSERT INTO lark_choice_evidence VALUES (?,?,?,?,?,?)',
                        (self.endpoint.hub_id,self.endpoint.app_id,self.endpoint.tenant_id,event_id,digest,
                         json.dumps(payload,ensure_ascii=False)))
            return {'event_id':event_id,'duplicate':row is not None}
        except Exception:
            raise PlanningError('authenticated choice callback rejected') from None

    def reference_for_answer(self, answer):
        """Correlate trusted hub data against separately recorded SDK evidence.

        Requires the installed provenance patch and an existing active binding.
        No identity mapping, binding creation or permission inference is done.
        """
        try:
            answer = deepcopy(_obj(answer))
            if (type(answer.get('choice')) is not int or not 0<=answer['choice']<5
                or type(answer.get('card')) is not int or not 1<=answer['card']<=9007199254740991
                or answer.get('text') is not None):
                raise ValueError()
            provenance = _obj(answer.get('provenance'))
            platform = _obj(provenance.get('platformEvidence'))
            if (type(provenance.get('version')) is not int or provenance['version']!=1
                or type(provenance.get('cardVersion')) is not int or not 1<=provenance['cardVersion']<=9007199254740991
                or type(provenance.get('card')) is not int
                or provenance.get('kind')!='channel_reported' or platform.get('platform')!='lark'
                or platform.get('appId')!=self.endpoint.app_id
                or platform.get('tenantKey')!=self.endpoint.tenant_id
                or platform.get('operatorTenantKey')!=self.endpoint.tenant_id
                or provenance.get('channel')!=self.endpoint.channel_id
                or provenance.get('actor')!=self.owner or answer.get('by')!=self.owner
                or provenance.get('card')!=answer.get('card') or provenance.get('about')!=answer.get('about')
                or provenance.get('acceptedAt')!=answer.get('at')):
                raise ValueError()
            event_id = _bounded(platform.get('eventId'),256,'event id')
            row = self.db.execute('SELECT payload,digest FROM lark_choice_evidence WHERE hub=? AND app=? AND tenant=? AND event=?',
                (self.endpoint.hub_id,self.endpoint.app_id,self.endpoint.tenant_id,event_id)).fetchone()
            if row is None:
                raise ValueError()
            event = json.loads(row['payload'])
            if (_digest(event)!=row['digest'] or event['endpoint']!=asdict(self.endpoint)
                or event['operator']!=self.owner or event['chat_id']!=self.chat
                or event['card']!=answer.get('card') or event['choice']!=answer['choice']
                or event['message_ref']!=provenance.get('ref')):
                raise ValueError()
            matches=[]
            for binding in self.db.execute("SELECT * FROM planning_identity_bindings WHERE state='active'"):
                grant=json.loads(binding['payload_json'])
                if (grant['endpoint']==asdict(self.endpoint) and grant['operator_open_id']==self.owner
                    and grant['card']==event['card'] and grant['message_ref']==event['message_ref']):
                    matches.append((binding,grant))
            if len(matches)!=1:
                raise ValueError()
            binding,grant=matches[0]
            proof=VerifiedAnswerEvidence(self.authority,'sdk-event:'+event_id,event_id,binding['id'],
                binding['version'],self.endpoint,grant['task_id'],grant['revision'],self.owner,event['message_ref'],answer)
            if len(self._references)>=100:
                raise ValueError()
            reference=object();self._references[reference]=proof
            return reference
        except Exception:
            raise PlanningError('independent bound choice evidence unavailable') from None

    def verify_answer(self, reference):
        try:
            return deepcopy(self._references.pop(reference))
        except (KeyError,TypeError):
            raise PlanningError('opaque choice evidence reference required') from None

    def verify_binding(self, reference):
        if self.admin_verifier is None:
            raise PlanningError('independent installation binding verifier required')
        return self.admin_verifier.verify_binding(reference)

    def verify_revocation(self, reference):
        if self.admin_verifier is None:
            raise PlanningError('independent installation revocation verifier required')
        return self.admin_verifier.verify_revocation(reference)
