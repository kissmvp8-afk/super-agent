"""Bind a single active task to actual HTTP/SDK boundaries, without starting it.

Installer supplies protected pairing, existing role credentials, the exact
reviewed task policy and an already configured sole SDK client. Constructor
performs no external request. No extra source consumption, model or queue scan.
"""
from .command_inbox import Source
from .knowledge import Scope
from .planning_identity import DecisionEndpoint
from .planning_decisions import DecisionRequirement
from .athena_planning_assembly import AthenaPlanningAssembly
from .hermes_planning_handoff import HermesPlanningHandoff
from .athena_active_task import ScopedActiveTask
from .athena_production_transport import HubBindings,BoundLarkSender
from .first_module import PlanningError

class NoRawCommandAPI:
    def verify(self,_):raise PlanningError('only the authenticated Hermes ledger handoff is permitted')

class ProductionActiveRuntime:
    @classmethod
    def from_protected_hub(cls,path,*,hub_db,read_authenticated_state,**configuration):
        """Installer entry with complete protected projection reads.

        Caller must pin the authenticated read callback and database to the same
        verified hub and keep the existing exclusive sender/listener guard held.
        No credential discovery, permission change or automatic activation.
        """
        from .hub_card_evidence import ProtectedHubCardReads
        from pathlib import Path
        import os
        if 'exact_card_reader' in configuration or configuration.get('reuse_binding') is None:
            raise PlanningError('protected hub reads and explicit reuse binding required')
        target=Path(path)
        for source in (hub_db,configuration.get('inbox_path'),configuration.get('intake_path')):
            if source is not None and (target.resolve()==Path(source).resolve()
                or (target.exists() and Path(source).exists() and os.path.samefile(target,source))):
                raise PlanningError('planning target must be distinct from protected source ledgers')
        reads=ProtectedHubCardReads(hub_db,read_authenticated_state=read_authenticated_state,
                                    enabled=configuration.get('enabled',False))
        return cls(path,exact_card_reader=reads.exact_reader(),**configuration)

    def __init__(self,path,*,pairing,policy,roles,api,inbox_path,intake_path,rule_name,hub_url,
                 connection_ready,enabled=False,allow_send=False,excluded_cards=(),excluded_messages=(),reuse_binding=None,exact_card_reader=None,control_dir=None,run_protocol=False,send_protocol=False,listen_protocol=False,
                 reuse_required=False):
        # control_dir/run_protocol: docs/planning-run-protocol.md. Without them every claim is refused (HOLD).
        if enabled is not True:raise PlanningError('active runtime disabled')
        if (pairing.get('kind')!='user_confirmed_installation' or pairing.get('platform_cross_app_user_id_verified') is not False
            or roles['channel']['name']!='athena' or roles['worker']['name']!='planning'):
            raise PlanningError('existing installation pairing and bounded roles required')
        from .planning_exact_card import ExactTaskCardReader
        if exact_card_reader is not None and type(exact_card_reader) is not ExactTaskCardReader:
            raise PlanningError('installer-owned exact card reader required')
        if allow_send and (exact_card_reader is None or exact_card_reader.enabled is not True):
            raise PlanningError('sending requires enabled exact task card reads before activation')
        owner=Source(**pairing['owner']);endpoint=DecisionEndpoint(**pairing['endpoint'])
        if reuse_binding is not None:
            from .preflight_bindings import ReuseCheckBinding
            if (type(reuse_binding) is not ReuseCheckBinding or reuse_binding.gate.mode!='observed'
                or (reuse_binding.context.tenant_id,reuse_binding.context.actor_id)!=(owner.tenant_id,owner.actor_id)):
                raise PlanningError('production planning requires owner-bound observed reuse checks')
        if type(reuse_required) is not bool:raise PlanningError('reuse_required must be boolean')
        # docs/preplanning-reuse-check.md: when required, production checks every source, the open-source library included.
        if reuse_required and (reuse_binding is None or reuse_binding.gate.resource_library is None):
            raise PlanningError('required reuse checks need a reuse binding whose gate searches the resource library')
        self.transports=HubBindings(hub_url,roles=roles,endpoint=endpoint,operator=pairing['operator'],chat=pairing['chat'],rule=rule_name,enabled=True)
        self.sdk_sender=BoundLarkSender(api,endpoint=endpoint,operator=pairing['operator'],chat=pairing['chat'],enabled=allow_send,connection_ready=connection_ready)
        spec=DecisionRequirement(policy['question_key'],Scope(**policy['scope']),policy['question'],tuple(policy['options']))
        self.assembly=AthenaPlanningAssembly(path,owner=owner,endpoint=endpoint,operator=pairing['operator'],chat=pairing['chat'],
            command_bot=pairing['command_bot_open_id'],confirmation_reference=pairing['confirmation_reference'],authority=pairing['authority'],
            command_verifier=NoRawCommandAPI(),requirements=[spec],askable_keys=[spec.key],decision_options={spec.key:set(range(len(spec.options)))},
            worker_client=self.transports.worker,channel_client=self.transports.channel,send_sdk=self.sdk_sender,
            rule_name=rule_name,source_name=roles['source']['name'],initial_event_types=['planning.start'],
            excluded_cards=excluded_cards,excluded_messages=excluded_messages,enabled=True,control_dir=control_dir,run_protocol=run_protocol,send_protocol=send_protocol,listen_protocol=listen_protocol,
            reuse_required=reuse_required)
        try:
            handoff=HermesPlanningHandoff(inbox_path,intake_path,owner=owner,target=self.assembly.workbench.intake,enabled=True)
            def select_card():
                if exact_card_reader is None:
                    raise PlanningError('exact task card reads not configured; global queue selection forbidden')
                return exact_card_reader.select(self.assembly, command_id=policy['command_id'],
                    question_key=policy['question_key'], rule_name=rule_name)
            self.active=ScopedActiveTask(self.assembly,handoff,policy=policy,emit_event=self.transports.emit,next_card=select_card,enabled=True,allow_send=allow_send,reuse_binding=reuse_binding)
        except Exception:self.assembly.close();raise
    def attach_to_existing_sdk_builder(self,builder):
        return self.assembly.consumer.attach_to_builder(builder)
    def close(self):self.assembly.close()
