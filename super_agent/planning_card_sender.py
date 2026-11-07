"""Explicit one-shot sending coordinator, never a polling loop or retry policy.

Only installation's fixed app-authenticated SDK sender may be injected. Calling
send_one requires separate authorization for that actual question/recipient.
The durable attempt is recorded before any network call, and never reset on an
error. Callback forwarding must require the resulting active binding.
"""
from .first_module import PlanningError

class PlanningCardSender:
    def __init__(self, delivery, *, send_sdk, acknowledge_delivery, enabled=False):
        if type(enabled) is not bool or not callable(send_sdk) or not callable(acknowledge_delivery):
            raise PlanningError('explicit sender configuration required')
        self.delivery,self.send,self.ack=delivery,send_sdk,acknowledge_delivery
        self.enabled=enabled
        self.db=delivery.w.gate.db
        self.db.execute('''CREATE TABLE IF NOT EXISTS planning_card_send_attempts(
          command_id TEXT NOT NULL, decision_key TEXT NOT NULL, card INTEGER NOT NULL UNIQUE,
          state TEXT NOT NULL CHECK(state IN ('attempted','bound','delivered')),
          message_ref TEXT, PRIMARY KEY(command_id,decision_key))''')
        self.db.commit()

    def send_one(self,command_id,key,hub_card):
        if not self.enabled:raise PlanningError('planning sender disabled')
        if type(hub_card) is not dict:raise PlanningError('hub card object required')
        # An existing attempt (including an uncertain one) cannot be replaced by
        # another hub card or process restart. Reconciliation is a distinct flow.
        if self.db.execute('SELECT 1 FROM planning_card_send_attempts WHERE command_id=? AND decision_key=?',(command_id,key)).fetchone():
            raise PlanningError('delivery already attempted; reconcile without resending')
        reference,body=self.delivery.prepare(command_id,key,hub_card.get('id'),hub_card=hub_card)
        try:
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                self.db.execute('INSERT INTO planning_card_send_attempts VALUES (?,?,?,\'attempted\',NULL)',(command_id,key,hub_card['id']))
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
