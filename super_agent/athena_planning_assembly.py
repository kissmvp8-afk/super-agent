"""Model-free composition, explicit operations only; no auto-send/poll/start.

One installation supplies protected owner pairing, verified command intake and
fixed authenticated transports. Callback threads open their own evidence/SQLite
connections. Only SDK callback attachment authenticates incoming platform data.
"""
from .confined_sqlite import connect as connect_database
from dataclasses import asdict
import json
import sqlite3
from .first_module import PlanningError
from .installation_binding_evidence import ConfirmedInstallationBindingEvidence
from .lark_choice_evidence import LarkChoiceEvidence
from .lark_choice_consumer import LarkChoiceConsumer
from .planning_identity_workbench import IdentityBoundPlanningWorkbench
from .planning_hub_worker import HubJobAnswers,PlanningHubWorker
from .planning_card_delivery import PlanningCardDelivery
from .planning_card_sender import PlanningCardSender

class BoundChoiceForwarder:
    def __init__(self,path,*,endpoint,operator,chat,channel):
        self.path,self.endpoint,self.operator,self.chat,self.channel=path,endpoint,operator,chat,channel
    def __call__(self,evidence):
        db=connect_database(self.path,timeout=10);db.row_factory=sqlite3.Row
        try:
            if (evidence['endpoint']!=asdict(self.endpoint) or evidence['operator']!=self.operator
                or evidence['chat_id']!=self.chat):raise ValueError()
            matches=[]
            for row in db.execute("SELECT payload_json FROM planning_identity_bindings WHERE state='active'"):
                g=json.loads(row['payload_json'])
                if (g['endpoint']==asdict(self.endpoint) and g['operator_open_id']==self.operator
                    and g['card']==evidence['card'] and g['message_ref']==evidence['message_ref']):matches.append(g)
            if len(matches)!=1:raise ValueError()
            g=matches[0]
            sent=db.execute("SELECT state,message_ref FROM planning_card_send_attempts WHERE command_id=? AND decision_key=? AND card=?",(g['command_id'],g['decision_key'],g['card'])).fetchone()
            if not sent or sent['state']!='delivered' or sent['message_ref']!=g['message_ref']:raise ValueError()
            q=db.execute('SELECT fingerprint,ask_json FROM planning_questions WHERE id=?',(g['question_id'],)).fetchone()
            if not q or q['fingerprint']!=g['revision']:raise ValueError()
            choices=json.loads(q['ask_json'])['options']
            if type(evidence['choice']) is not int or not 0<=evidence['choice']<len(choices):raise ValueError()
        except Exception:raise PlanningError('choice lacks a current successfully delivered binding') from None
        finally:db.close()
        return self.channel.answer_verified_choice(evidence)

class AthenaPlanningAssembly:
    def __init__(self,path,*,owner,endpoint,operator,chat,command_bot,confirmation_reference,authority,
                 command_verifier,requirements,askable_keys,decision_options,worker_client,channel_client,send_sdk,
                 rule_name,source_name,initial_event_types,excluded_cards=(),excluded_messages=(),enabled=False,control_dir=None,run_protocol=False,send_protocol=False):
        if type(enabled) is not bool or not enabled:raise PlanningError('assembly requires explicit enablement')
        self.path=str(path)
        self.binding=ConfirmedInstallationBindingEvidence(self.path,owner=owner,endpoint=endpoint,
            decision_open_id=operator,decision_chat=chat,command_bot_open_id=command_bot,authority=authority,
            confirmation_reference=confirmation_reference,enabled=True)
        self.evidence=LarkChoiceEvidence(self.path,endpoint=endpoint,owner_open_id=operator,chat_id=chat,
            authority=authority,admin_verifier=self.binding,enabled=True)
        self.answers=HubJobAnswers()
        self.workbench=IdentityBoundPlanningWorkbench(self.path,proof_source=self.evidence,identity_verifier=self.evidence,
            decision_endpoint=endpoint,authorities=[authority],owner=owner,command_verifier=command_verifier,
            hub_answers=self.answers,requirements=requirements,askable_keys=askable_keys,decision_options=decision_options,
            control_dir=control_dir,run_protocol=run_protocol,send_protocol=send_protocol)
        self.worker=PlanningHubWorker(self.workbench,worker_client,self.answers,rule_name=rule_name,
            source_name=source_name,initial_event_types=initial_event_types,enabled=True)
        self.delivery=PlanningCardDelivery(self.workbench,evidence=self.binding,operator_open_id=operator,authority=authority,
            excluded_cards=excluded_cards,excluded_messages=excluded_messages,enabled=True)
        self.sender=PlanningCardSender(self.delivery,send_sdk=send_sdk,acknowledge_delivery=channel_client.delivered,enabled=True,
            recipient=(endpoint.tenant_id,chat,operator))   # the fixed decision chat and operator the injected SDK sender delivers to
        self.forwarder=BoundChoiceForwarder(self.path,endpoint=endpoint,operator=operator,chat=chat,channel=channel_client)
        self.consumer=LarkChoiceConsumer(self.path,endpoint=endpoint,owner_open_id=operator,chat_id=chat,
            authority=authority,hub_sink=self.forwarder,enabled=True)
    def close(self):
        self.workbench.close();self.evidence.close();self.binding.close()
