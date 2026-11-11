"""Bind new planning questions to their own successful Lark card deliveries.

No message sending, network, listener or identity discovery. Installation supplies
its independently verified owner mapping and receipt verifier. Smoke-test choices
are never imported as planning answers. Opaque preparation refs are process-local;
losing one requires delivery reconciliation, never automatic resending.
"""
from copy import deepcopy
from dataclasses import replace
from uuid import uuid4

from .first_module import PlanningError
from .planning_identity import VerifiedBinding, _operator, _digest


class PlanningCardDelivery:
    def __init__(self, workbench, *, evidence, operator_open_id, authority,
                 excluded_cards=(), excluded_messages=(), enabled=False):
        _operator(operator_open_id)
        if type(enabled) is not bool:raise PlanningError('explicit enablement required')
        self.w,self.evidence=workbench,evidence
        self.actor,self.authority=operator_open_id,authority
        self.excluded_cards=frozenset(excluded_cards)
        self.excluded_messages=frozenset(excluded_messages)
        self.enabled=enabled;self.pending={}

    def prepare(self,command_id,key,card,*,hub_card=None):
        """Called by the sole existing channel with its newly assigned hub card ID.

        Does not create/claim another question or send anything. A question must
        already be claimed by the existing worker and current local task version.
        """
        if not self.enabled:raise PlanningError('planning delivery binding disabled')
        if type(card) is not int or not 1<=card<=9007199254740991 or card in self.excluded_cards:
            raise PlanningError('new planning card required; smoke card forbidden')
        if len(self.pending)>=100:raise PlanningError('delivery preparation limit reached')
        self.w.gate._check_connections(require_shared=True)
        with self.w.gate.db:
            self.w.gate.db.execute('BEGIN IMMEDIATE')
            request,spec,refs,fingerprint,question,ask=self.w.answers._question(command_id,key,self.w.context)
            if question['state']!='claimed':raise PlanningError('question not claimed by worker')
            if hub_card is not None:
                if (type(hub_card) is not dict or hub_card.get('id')!=card or hub_card.get('kind')!='ask'
                    or type(hub_card.get('version')) is not int or hub_card['version']<1
                    or any(hub_card.get(field)!=ask[field] for field in ('title','text','options','about'))
                    or ('key' in hub_card and hub_card['key']!=ask['key'])):
                    raise PlanningError('hub card does not match current local question')
            if self.w.gate.db.execute('SELECT 1 FROM planning_answers WHERE question_id=?',(question['id'],)).fetchone():
                raise PlanningError('answered question must not be delivered again')
            if self.w.gate.db.execute("SELECT 1 FROM planning_identity_bindings WHERE question_id=? AND state='active'",(question['id'],)).fetchone():
                raise PlanningError('question already has an active delivery binding')
            grant=VerifiedBinding(self.authority,uuid4().hex,'pending-delivery',command_id,key,
                request.task_id,request.claim_id,question['id'],fingerprint,request.intent.source,
                self.w.identity.endpoint,self.actor,card,'')
            # Exact local ask snapshot binds displayed choices to the question.
            body={'header':{'title':{'tag':'plain_text','content':spec.question}},
                  'elements':[{'tag':'action','actions':[{'tag':'button',
                      'text':{'tag':'plain_text','content':label},
                      'value':{'card':card,'choice':i}} for i,label in enumerate(ask['options'])]}]}
            for old,_ in self.pending.values():
                if old.question_id==grant.question_id or old.card==card:
                    raise PlanningError('delivery already pending; reconcile first')
            reference=object();self.pending[reference]=(grant,deepcopy(body))
        return reference,deepcopy(body)

    def accept_successful_send(self,reference,*,sent_card,sdk_response):
        """Internal sole-sender hook after authenticated send, NOT a JSON API.

        Use only the actual SDK result and exact card body passed to that call.
        Consume once even if validation fails: an external send may have happened.
        The evidence provider independently authenticates owner mapping/receipt.
        """
        if not self.enabled:raise PlanningError('planning delivery binding disabled')
        try:grant,expected=self.pending.pop(reference)
        except (KeyError,TypeError):raise PlanningError('opaque pending delivery required') from None
        try:
            if _digest(sent_card)!=_digest(expected):raise ValueError()
            message=sdk_response.data.message_id
            if message in self.excluded_messages:raise ValueError()
            grant=replace(grant,message_ref=message)
            # Establish validates current task/question revision again after send.
            self.evidence.record_successful_send(grant,sent_card=deepcopy(expected),sdk_response=sdk_response)
            verified=self.evidence.reference_for_binding(grant)
            return self.w.identity.establish(verified,context=self.w.context)
        except Exception:
            raise PlanningError('sent card not bound; reconcile delivery, never resend blindly') from None
