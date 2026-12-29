"""Exact one-resource plain-text card sender, behind durable attempt ledger."""
import hashlib,json
from super_agent.first_module import PlanningError
from resource_decision_bridge import ASK_TITLE

class ResourceLarkSender:
    def __init__(self,api,*,endpoint,operator,chat,question,connection_ready,display_info=None,request_types=None):
        self.api,self.endpoint,self.operator,self.chat=api,endpoint,operator,chat
        self.question,self.ready=question,connection_ready
        self.display_info=display_info
        self.request_types=request_types
    def __call__(self,body):
        if self.ready() is not True:raise PlanningError('sole SDK connection required')
        try:
            card=body['elements'][0]['actions'][0]['value']['card']
            if type(card) is not int or not 1<=card<=9007199254740991:raise ValueError()
            actions=[{'tag':'button','text':{'tag':'plain_text','content':label},
                      'value':{'card':card,'choice':i}} for i,label in enumerate(self.question['options'])]
            # The planning delivery names the card with the fixed ask title, as the live release does.
            expected={'header':{'title':{'tag':'plain_text','content':ASK_TITLE}},
                      'elements':[{'tag':'action','actions':actions}]}
            if body!=expected:raise ValueError()
            from super_agent.resource_card_presentation import concise_resource_text
            if self.display_info is None:raise ValueError('concise display fields required for new cards')
            if set(self.display_info)!={'can_do','advantages'}:raise ValueError()
            visible=concise_resource_text(**self.display_info)
            # The trusted question must explicitly bind the exact displayed text.
            if visible not in self.question['text']:raise ValueError('display not bound to question')
            payload={'header':{'title':{'tag':'plain_text','content':'资源库候选审核'}},
                     'elements':[{'tag':'div','text':{'tag':'plain_text','content':visible}},
                                 {'tag':'action','actions':actions}]}
            if self.request_types is None:
                from lark_oapi.api.im.v1 import CreateMessageRequest,CreateMessageRequestBody
            else:
                CreateMessageRequest,CreateMessageRequestBody=self.request_types
            uuid=hashlib.sha256((self.endpoint.hub_id+':'+str(card)).encode()).hexdigest()[:32]
            request=CreateMessageRequest.builder().receive_id_type('open_id').request_body(CreateMessageRequestBody.builder()
                .receive_id(self.operator).msg_type('interactive').content(json.dumps(payload,ensure_ascii=False)).uuid(uuid).build()).build()
            response=self.api.im.v1.message.create(request)
            if response.success() is not True:raise ValueError()
            d=response.data
            if d.chat_id!=self.chat or d.msg_type!='interactive' or d.deleted is not False or d.sender.tenant_key!=self.endpoint.tenant_id:raise ValueError()
            return response
        except Exception:raise PlanningError('SDK resource delivery unknown or rejected; no retry') from None
