import tempfile,unittest,json
from pathlib import Path
from types import SimpleNamespace as N
from unittest.mock import Mock
from super_agent.command_inbox import Source,VerifiedIntent
from super_agent.knowledge import AccessContext,Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_workbench import LocalPlanningWorkbench
from super_agent.planning_identity import DecisionEndpoint
from resource_decision_bridge import candidate_question,production_ask
from resource_lark_sender import ResourceLarkSender
class ProductionTests(unittest.TestCase):
 def setUp(self):
  self.scope=Scope('project','super-agent');self.ctx=AccessContext('owner-local','installation-owner',frozenset([self.scope]))
  self.c={'id':'a'*64,'repository':'owner/repo','revision':'b'*40,'summary':'summary','category':'test','license_id':'UNKNOWN','analysis_source':'manual','state':'pending'}
  self.ask=candidate_question(self.ctx,self.scope,self.c,{'response':'介绍'*200})
 def test_real_workbench_question(self):
  with tempfile.TemporaryDirectory() as t:
   owner=Source('tenant','hermes','chat','owner');key='resource-review:'+self.c['id']
   spec=DecisionRequirement(key,self.scope,self.ask['text'],tuple(self.ask['options']))
   verifier=Mock(verify=Mock(return_value=VerifiedIntent(owner,'m','用户要求资源审核')))
   w=LocalPlanningWorkbench(Path(t)/'p.db',owner=owner,command_verifier=verifier,hub_answers=Mock(),requirements=[spec],askable_keys=[key],decision_options={key:{0,1,2}})
   try:
    req=w.receive_and_start(object(),claim_id='review');packet=w.prepare_question(req.intent.command_id,key)
    self.assertEqual(packet['ask'],production_ask(packet['question_id'],packet['task_id'],self.c['id'],self.ask))
   finally:w.close()
 def test_sender_plain_text_and_receipt(self):
  api=Mock();api.im.v1.message.create.return_value=N(success=lambda:True,data=N(chat_id='chat',msg_type='interactive',deleted=False,sender=N(tenant_key='tenant')))
  sender=ResourceLarkSender(api,endpoint=DecisionEndpoint('hub','athena','tenant','app'),operator='ou_owner',chat='chat',question=self.ask,connection_ready=lambda:True)
  body={'header':{'title':{'tag':'plain_text','content':self.ask['text']}},'elements':[{'tag':'action','actions':[{'tag':'button','text':{'tag':'plain_text','content':x},'value':{'card':9,'choice':i}} for i,x in enumerate(self.ask['options'])]}]}
  sender(body)
  request=api.im.v1.message.create.call_args.args[0]
  payload=json.loads(request.request_body.content)
  self.assertEqual(payload['elements'][0]['text']['content'],self.ask['text'])
  self.assertEqual(payload['elements'][0]['text']['tag'],'plain_text')
  self.assertEqual(request.request_body.receive_id,'ou_owner')
if __name__=='__main__':unittest.main()
