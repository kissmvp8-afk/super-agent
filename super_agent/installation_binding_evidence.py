"""User-confirmed installation pairing, NOT cross-app platform user_id proof.

Construct only from protected installation configuration populated from BOTH
independently authenticated app callbacks and the user's explicit confirmations.
Never expose construction, record_successful_send or references as JSON APIs.
This adds no tenant/app identities and grants no new Lark scopes or audience.
"""
from copy import deepcopy
from dataclasses import asdict,replace
from .first_module import PlanningError
from .lark_binding_evidence import LarkBindingEvidence
from .lark_choice_evidence import _bounded
from .planning_identity import VerifiedBinding,_digest

class ConfirmedInstallationBindingEvidence(LarkBindingEvidence):
    def __init__(self,*args,confirmation_reference,**kwargs):
        # The reference documents authorization, not a bearer credential.
        self.confirmation=_bounded(confirmation_reference,500,'user pairing confirmation')
        super().__init__(*args,**kwargs)
        self.pairing={'kind':'user_confirmed_installation','confirmation':self.confirmation,
                      'owner':asdict(self.owner),'endpoint':asdict(self.endpoint),
                      'operator':self.operator,'chat':self.chat}
        if self.enabled:self._save('installation_pairing',self.authority,self.pairing)

    def reference_for_binding(self,grant):
        try:
            if not self.enabled or type(grant) is not VerifiedBinding:raise ValueError()
            if (grant.owner!=self.owner or grant.endpoint!=self.endpoint
                or grant.operator_open_id!=self.operator):raise ValueError()
            if self._read('installation_pairing',self.authority)!=self.pairing:raise ValueError()
            receipt=self._read('delivery',_digest([asdict(self.endpoint),grant.message_ref]))
            if receipt['grant']!=asdict(grant) or len(self.refs)>=100:raise ValueError()
            reference=object()
            self.refs[reference]=replace(grant,authority=self.authority,
                source_ref='user-confirmed-installation-and-send:'+_digest([self.pairing,receipt]))
            return reference
        except Exception:raise PlanningError('confirmed installation pairing and delivery evidence required') from None

    def record_command_sdk_identity(self,data):
        raise PlanningError('installation pairing does not infer platform user_id')
    def record_choice_sdk_identity(self,data):
        raise PlanningError('installation pairing does not infer platform user_id')
