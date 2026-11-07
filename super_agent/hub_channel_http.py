"""Loopback-only channel transport. No polling loop, retries or message sending.
Evidence is accepted only from the sole authenticated callback consumer; this
transport validates fields but does not authenticate arbitrary JSON as Lark.
"""
from dataclasses import asdict
from .autoloop import AdapterError, TransportOutcomeUnknown
from .hub_worker_http import HubWorkerHTTP, _run
from .planning_identity import DecisionEndpoint

class HubChannelHTTP:
    def __init__(self, base_url, *, channel_token=None, endpoint, owner_open_id, chat_id,
                 enabled=False, timeout=10, opener=None):
        if type(endpoint) is not DecisionEndpoint:
            raise AdapterError('fixed decision endpoint required')
        self.endpoint,self.owner,self.chat=endpoint,owner_open_id,chat_id
        self.transport=HubWorkerHTTP(base_url,worker_token=channel_token,enabled=enabled,timeout=timeout,opener=opener)
        self.token=channel_token
    def delivered(self,card,version,message):
        _run(card);_run(version)
        if type(message) is not str or not message.strip() or len(message)>500:
            raise AdapterError('successful message receipt required')
        result=self.transport._call('POST',f'/v1/cards/{card}/delivered',self.token,{'version':version,'ref':message})
        if type(result) is not dict or set(result)!={'ok'} or result['ok'] is not True:raise TransportOutcomeUnknown('delivery acknowledgement uncertain; no retry')
        return True
    def answer_verified_choice(self,evidence):
        try:
            if (type(evidence) is not dict or set(evidence)!={'endpoint','event_id','operator','chat_id','message_ref','card','choice'}
                or evidence['endpoint']!=asdict(self.endpoint) or evidence['operator']!=self.owner
                or evidence['chat_id']!=self.chat or type(evidence['choice']) is not int
                or not 0<=evidence['choice']<5):raise ValueError()
            _run(evidence['card'])
            for field,limit in [('event_id',256),('message_ref',500)]:
                if type(evidence[field]) is not str or not evidence[field].strip() or len(evidence[field])>limit:raise ValueError()
        except Exception:raise AdapterError('invalid bound SDK choice evidence') from None
        body={'choice':evidence['choice'],'by':self.owner,'ref':evidence['message_ref'],
              'platformEvidence':{'platform':'lark','eventId':evidence['event_id'],'appId':self.endpoint.app_id,
                                  'tenantKey':self.endpoint.tenant_id,'operatorTenantKey':self.endpoint.tenant_id}}
        result=self.transport._call('POST',f"/v1/cards/{evidence['card']}/answer",self.token,body)
        # A duplicate acknowledgement alone is not proof THIS event was stored.
        if (type(result) is not dict or set(result)!={'changed','state'}
            or result['changed'] is not True or result['state']!='decided'):
            raise TransportOutcomeUnknown('choice acceptance uncertain; reconcile without retry')
        return True
