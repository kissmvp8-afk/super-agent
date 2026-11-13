"""Explicit one-shot sending coordinator, never a polling loop or retry policy.

Only installation's fixed app-authenticated SDK sender may be injected. Calling
send_one requires separate authorization for that actual question/recipient: with the RUN v2 gate on
(intake.send_protocol, docs/planning-run-protocol-v2.md) a control document must name this command, decision key, the digest of
the stored question and the recipient, and it is read again after the attempt is recorded and before the network call.
The durable attempt is recorded before any network call, and never reset on an
error. Callback forwarding must require the resulting active binding.
"""
from .first_module import PlanningError
from .planning_card_digest import card_digest, stored_ask

class PlanningCardSender:
    @staticmethod
    def _strict_for(delivery):
        """True when the RUN v2 gate is on for the workbench this sender sends for (workbench test doubles without an intake: off)."""
        try:
            return delivery.w.intake.send_protocol is True
        except AttributeError:
            return False

    def __init__(self, delivery, *, send_sdk, acknowledge_delivery, enabled=False, recipient=None):
        if type(enabled) is not bool or not callable(send_sdk) or not callable(acknowledge_delivery):
            raise PlanningError('explicit sender configuration required')
        # The fixed (tenant, chat, actor) the injected SDK sender delivers to. Needed, and checked against the authorization, only with RUN v2.
        if recipient is not None and (type(recipient) is not tuple or len(recipient) != 3 or any(type(x) is not str or not x for x in recipient)):
            raise PlanningError('recipient must be a (tenant_id, chat_id, actor_id) tuple')
        self.recipient = recipient
        if self._strict_for(delivery) and recipient is None:
            raise PlanningError('the send protocol needs the fixed recipient of the injected sender')
        self.delivery,self.send,self.ack=delivery,send_sdk,acknowledge_delivery
        self.enabled=enabled
        self.db=delivery.w.gate.db
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_card_send_attempts(
          command_id TEXT NOT NULL, decision_key TEXT NOT NULL, card INTEGER NOT NULL UNIQUE,
          state TEXT NOT NULL CHECK(state IN ('attempted','bound','delivered')),
          message_ref TEXT, PRIMARY KEY(command_id,decision_key))''')
        if self._strict_for(delivery):
            self._ledger()
        self.db.commit()

    def _ledger(self):
        # Additive, only with the RUN v2 gate on; HOLD/v1 code never reads it.
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_send_authorizations(
          command_id TEXT NOT NULL, decision_key TEXT NOT NULL, authorization_id TEXT NOT NULL,
          card_sha256 TEXT NOT NULL, used_at REAL NOT NULL, PRIMARY KEY(command_id,decision_key))''')

    def _authorize(self, command_id, key, digest):
        """RUN v2 check of this exact card: returns the authorization or raises PlanningClaimPaused; writes nothing."""
        return self.delivery.w.intake.require_send_grant(command_id, key, card_sha256=digest, recipient=self.recipient)[0]

    def send_one(self,command_id,key,hub_card):
        if not self.enabled:raise PlanningError('planning sender disabled')
        if type(hub_card) is not dict:raise PlanningError('hub card object required')
        strict=self._strict_for(self.delivery)
        if strict:
            # Before anything is prepared, recorded or sent: the stored question (not the hub's copy) must be the authorized card.
            ask=stored_ask(self.db,command_id,key)
            if ask is None:raise PlanningError('no stored question for this card')
            digest=card_digest(command_id,key,ask)
            authorization=self._authorize(command_id,key,digest)
            self._ledger()
        # An existing attempt (including an uncertain one) cannot be replaced by
        # another hub card or process restart. Reconciliation is a distinct flow.
        if self.db.execute('SELECT 1 FROM planning_card_send_attempts WHERE command_id=? AND decision_key=?',(command_id,key)).fetchone():
            raise PlanningError('delivery already attempted; reconcile without resending')
        reference,body=self.delivery.prepare(command_id,key,hub_card.get('id'),hub_card=hub_card)
        try:
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                self.db.execute('INSERT INTO planning_card_send_attempts VALUES (?,?,?,\'attempted\',NULL)',(command_id,key,hub_card['id']))
                if strict:
                    self.db.execute('INSERT INTO planning_send_authorizations VALUES (?,?,?,?,?)',
                                    (command_id,key,authorization.id,digest,self.delivery.w.intake.clock()))
        except Exception:
            raise PlanningError('delivery outcome requires reconciliation; no automatic resend') from None
        if strict:
            # Read the control again between the record and the network call. A refusal here leaves the attempt as 'attempted'
            # (reconcile, never resend); the exception is the control's own refusal, not a delivery outcome.
            again=self._authorize(command_id,key,digest)
            if again.id!=authorization.id:raise PlanningError('authorization changed during the send; reconcile without resending')
        try:
            response=self.send(body)
            self.delivery.accept_successful_send(reference,sent_card=body,sdk_response=response)
            message=response.data.message_id
            with self.db:
                self.db.execute("UPDATE planning_card_send_attempts SET state='bound',message_ref=? WHERE command_id=? AND decision_key=?",(message,command_id,key))
            if self.ack(hub_card['id'],hub_card['version'],message) is not True:
                raise PlanningError('delivery acknowledgement uncertain')
            with self.db:
                self.db.execute("UPDATE planning_card_send_attempts SET state='delivered' WHERE command_id=? AND decision_key=?",(command_id,key))
            return {'status':'delivered_and_bound','card':hub_card['id']}
        except Exception:
            raise PlanningError('delivery outcome requires reconciliation; no automatic resend') from None
