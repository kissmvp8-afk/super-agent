"""Explicit production transports; no listener, automatic send, or credential discovery."""
from dataclasses import asdict
import hashlib
import json
from .first_module import PlanningError
from .hub_worker_http import HubWorkerHTTP
from .hub_channel_http import HubChannelHTTP

class HubBindings:
    def __init__(self,url,*,roles,endpoint,operator,chat,rule,enabled=False):
        self.worker=HubWorkerHTTP(url,worker_token=roles['worker']['key'],enabled=enabled)
        self.channel=HubChannelHTTP(url,channel_token=roles['channel']['key'],endpoint=endpoint,owner_open_id=operator,chat_id=chat,enabled=enabled)
        self.source=roles['source']['key'];self.rule=rule
    def emit(self,event):
        if (type(event) is not dict or set(event)!={'id','type','subject','summary','hops'}
            or event['type']!='planning.start' or type(event['hops']) is not int or event['hops']!=1):
            raise PlanningError('one selected root handoff event required')
        result=self.worker._call('POST','/v1/events',self.source,event)
        if (type(result) is not dict or set(result)!={'event','duplicate','routed'}
            or type(result['event']) is not int or result['event']<1 or result['duplicate'] is not False
            or result['routed']!=[self.rule]):raise PlanningError('event acknowledgement uncertain or wrong route')
        return True
    def next_card(self):
        result=self.channel.transport._call('GET','/v1/cards/next?wait=0',self.channel.token)
        if type(result) is not dict or set(result)!={'card'} or type(result['card']) is not dict:
            raise PlanningError('no exact pending card; reconcile without retry')
        return result['card']

class BoundLarkSender:
    """Only the installer can provide the fixed app-authenticated SDK client.

    This method cannot be exposed as a model tool/JSON API. The durable sender
    coordinator must record its attempt first. It never accepts a recipient.
    """
    def __init__(self,api,*,endpoint,operator,chat,enabled=False,connection_ready=lambda:False):
        if type(enabled) is not bool or not callable(connection_ready):raise PlanningError('explicit SDK sender gate required')
        self.api,self.endpoint,self.operator,self.chat=api,endpoint,operator,chat
        self.enabled,self.ready=enabled,connection_ready
    def __call__(self,body):
        if not self.enabled or self.ready() is not True:raise PlanningError('authorized sender and sole callback connection must be ready')
        try:
            if type(body) is not dict or set(body)!={'header','elements'}:raise ValueError()
            h=body['header']
            if set(h)!={'title'} or set(h['title'])!={'tag','content'} or h['title']['tag']!='plain_text':raise ValueError()
            title=h['title']['content']
            if type(title) is not str or not title.strip() or len(title)>200:raise ValueError()
            elements=body['elements']
            if type(elements) is not list or len(elements)!=1 or set(elements[0])!={'tag','actions'} or elements[0]['tag']!='action':raise ValueError()
            buttons=elements[0]['actions']
            if type(buttons) is not list or not 2<=len(buttons)<=5:raise ValueError()
            card=None
            for i,b in enumerate(buttons):
                if (set(b)!={'tag','text','value'} or b['tag']!='button' or set(b['text'])!={'tag','content'}
                    or b['text']['tag']!='plain_text' or type(b['text']['content']) is not str or not b['text']['content'].strip()
                    or len(b['text']['content'])>200 or set(b['value'])!={'card','choice'}
                    or type(b['value']['choice']) is not int or b['value']['choice']!=i):raise ValueError()
                n=b['value']['card']
                if type(n) is not int or not 1<=n<=9007199254740991 or card not in (None,n):raise ValueError()
                card=n
            from lark_oapi.api.im.v1 import CreateMessageRequest,CreateMessageRequestBody
            uuid=hashlib.sha256((self.endpoint.hub_id+':'+str(card)).encode()).hexdigest()[:32]
            request=CreateMessageRequest.builder().receive_id_type('open_id').request_body(CreateMessageRequestBody.builder()
                .receive_id(self.operator).msg_type('interactive').content(json.dumps(body,ensure_ascii=False)).uuid(uuid).build()).build()
            response=self.api.im.v1.message.create(request)
            if response.success() is not True:raise ValueError()
            d=response.data
            if (d.chat_id!=self.chat or d.msg_type!='interactive' or d.deleted is not False
                or d.sender.tenant_key!=self.endpoint.tenant_id):raise ValueError()
            return response
        except Exception:raise PlanningError('SDK delivery unknown or rejected; no retry') from None
