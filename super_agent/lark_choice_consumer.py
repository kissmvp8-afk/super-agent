"""Attach to the sole authenticated SDK dispatcher; never opens a connection.

Installation must replace the old card callback, not register two consumers.
The injected hub sink uses the existing authenticated channel transport. It must
not send messages, create cards or fall back to a second SDK connection. Unknown
forwarding outcomes are quarantined, never retried by this module.
"""
from importlib.metadata import version
import json

from .first_module import PlanningError
from .lark_choice_evidence import LarkChoiceEvidence
from .lark_command_events import _json
from .lark_sdk_decryptor import SDK_VERSION


class LarkChoiceConsumer:
    def __init__(self, path, *, endpoint, owner_open_id, chat_id, authority,
                 hub_sink, enabled=False, authorize=None):
        if not callable(hub_sink) or type(enabled) is not bool:
            raise PlanningError('explicit choice sink and enablement required')
        self.path, self.sink = path, hub_sink
        # RUN v3 (docs/planning-run-protocol-v3.md): authorize(card, message_ref, operator, chat) -> authorization id, or raises. None: unchecked.
        if authorize is not None and not callable(authorize):
            raise PlanningError('authorize must be callable')
        self.authorize = authorize
        self.config = dict(endpoint=endpoint, owner_open_id=owner_open_id,
                           chat_id=chat_id, authority=authority, enabled=enabled)
        self.enabled = enabled

    def receive_sdk_callback(self, data):
        """Internal SDK hook only. JSON fields are NOT authentication.

        Opens SQLite on the callback thread. The durable attempt marker precedes
        the external call, so crash/replay cannot silently duplicate hub writes.
        Only independently checked minimal evidence reaches the sink, no tokens.
        """
        if not self.enabled:
            raise PlanningError('choice consumer disabled')
        authorized = None
        if self.authorize is not None:
            # Before any durable write: a click that no authorization covers is dropped and leaves nothing behind (the owner may click again).
            try:
                event = data['event']   # already the parsed callback (see attach_to_builder); not trusted, only used to find the card
                referenced = (event['action']['value']['card'], event['context']['open_message_id'],
                              event['operator']['open_id'], event['context']['open_chat_id'])
            except Exception:
                raise PlanningError('callback not readable; no answer is accepted') from None
            authorized = self.authorize(*referenced)
        store = LarkChoiceEvidence(self.path, **self.config)
        try:
            result = store.record_sdk_callback(data)
            endpoint = self.config['endpoint']
            key = (endpoint.hub_id, endpoint.app_id, endpoint.tenant_id, result['event_id'])
            store.db.execute('''CREATE TABLE IF NOT EXISTS lark_choice_forwarding (
                hub TEXT, app TEXT, tenant TEXT, event TEXT,
                state TEXT NOT NULL CHECK(state IN ('attempted','accepted')),
                PRIMARY KEY(hub,app,tenant,event))''')
            store.db.execute('''CREATE TABLE IF NOT EXISTS lark_choice_card_claims (
                hub TEXT, app TEXT, tenant TEXT, card INTEGER, message_ref TEXT, event TEXT NOT NULL,
                PRIMARY KEY(hub,app,tenant,card,message_ref))''')
            store.db.commit()
            with store.db:
                store.db.execute('BEGIN IMMEDIATE')
                row = store.db.execute('SELECT state FROM lark_choice_forwarding WHERE hub=? AND app=? AND tenant=? AND event=?',key).fetchone()
                if row:
                    if row['state']=='accepted':
                        return {'status':'already_accepted'}
                    raise PlanningError('choice forwarding outcome uncertain; reconciliation required')
                evidence=store.db.execute('SELECT payload FROM lark_choice_evidence WHERE hub=? AND app=? AND tenant=? AND event=?',key).fetchone()
                payload=json.loads(evidence['payload'])
                card_key=(*key[:3],payload['card'],payload['message_ref'])
                prior=store.db.execute('SELECT event FROM lark_choice_card_claims WHERE hub=? AND app=? AND tenant=? AND card=? AND message_ref=?',card_key).fetchone()
                # Also consider pre-migration forwarding rows: an upgrade cannot
                # silently permit a second write for a card handled by old code.
                if prior is None:
                    old=store.db.execute('''SELECT e.event FROM lark_choice_evidence e
                        JOIN lark_choice_forwarding f ON e.hub=f.hub AND e.app=f.app AND e.tenant=f.tenant AND e.event=f.event
                        WHERE e.hub=? AND e.app=? AND e.tenant=? AND json_extract(e.payload,'$.card')=?
                        AND json_extract(e.payload,'$.message_ref')=?''',card_key).fetchall()
                    if len(old)>1:raise PlanningError('legacy card outcomes need reconciliation')
                    if old:prior=old[0]
                if prior is not None and prior['event']!=key[3]:
                    state=store.db.execute('SELECT state FROM lark_choice_forwarding WHERE hub=? AND app=? AND tenant=? AND event=?',(*key[:3],prior['event'])).fetchone()
                    if state and state['state']=='accepted':return {'status':'choice_already_recorded'}
                    raise PlanningError('earlier card forwarding uncertain; no second choice write')
                if prior is None:
                    store.db.execute('INSERT INTO lark_choice_card_claims VALUES (?,?,?,?,?,?)',(*card_key,key[3]))
                store.db.execute('INSERT INTO lark_choice_forwarding VALUES (?,?,?,?,?)',(*key,'attempted'))
            if self.authorize is not None:
                # Again after the marker and before the hub is written: a revocation here leaves the marker 'attempted' (reconcile, never
                # resend) and nothing is forwarded.
                if self.authorize(*referenced) != authorized:
                    raise PlanningError('authorization changed during the answer; reconcile without forwarding')
            # The sink must synchronously confirm acceptance, not queue-and-guess.
            if self.sink(json.loads(evidence['payload'])) is not True:
                raise PlanningError('choice forwarding outcome uncertain; reconciliation required')
            with store.db:
                store.db.execute("UPDATE lark_choice_forwarding SET state='accepted' WHERE hub=? AND app=? AND tenant=? AND event=?",key)
            return {'status':'accepted_by_hub'}
        except Exception:
            raise PlanningError('choice forwarding unavailable; inspect non-secret local state') from None
        finally:
            store.close()

    def attach_to_builder(self, builder):
        """Register on existing builder before build(), without a client/socket.

        Caller must ensure no previous card.action.trigger handler exists. SDK
        version check prevents silently using a changed callback representation.
        The supplied builder is an installation object, never request data.
        """
        if not self.enabled:
            raise PlanningError('choice consumer disabled')
        try:
            if version('lark-oapi') != SDK_VERSION:
                raise ValueError()
            import lark_oapi as lark
            from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTriggerResponse
        except Exception:
            raise PlanningError('compatible official SDK required') from None

        def callback(event):
            try:
                raw=lark.JSON.marshal(event)
                if type(raw) is not str or len(raw.encode('utf-8'))>131072:
                    raise ValueError()
                self.receive_sdk_callback(_json(raw))
                return P2CardActionTriggerResponse({})
            except Exception:
                raise PlanningError('SDK choice callback rejected') from None
        return builder.register_p2_card_action_trigger(callback)
