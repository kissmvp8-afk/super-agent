from copy import deepcopy
from types import SimpleNamespace
import unittest
from super_agent.athena_production_transport import BoundLarkSender,HubBindings
from super_agent.planning_identity import DecisionEndpoint
from super_agent.first_module import PlanningError
class TransportTests(unittest.TestCase):
 def setUp(self):
  self.endpoint=DecisionEndpoint('hub','athena','tenant','app');self.calls=[]
  self.response=SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om',chat_id='oc',msg_type='interactive',deleted=False,sender=SimpleNamespace(tenant_key='tenant')))
  def create(req):self.calls.append(req);return self.response
  api=SimpleNamespace(im=SimpleNamespace(v1=SimpleNamespace(message=SimpleNamespace(create=create))))
  self.sender=BoundLarkSender(api,endpoint=self.endpoint,operator='ou_owner',chat='oc',enabled=True,connection_ready=lambda:True)
  self.card={'header':{'title':{'tag':'plain_text','content':'Question'}},'elements':[{'tag':'action','actions':[{'tag':'button','text':{'tag':'plain_text','content':str(i)},'value':{'card':1,'choice':i}} for i in range(2)]}]}
 def test_real_sdk_request_shape_has_fixed_recipient(self):
  try:import lark_oapi
  except ImportError:self.skipTest('official SDK unavailable')
  self.assertIs(self.sender(self.card),self.response)
  request=self.calls[0];self.assertEqual(request.receive_id_type,'open_id');self.assertEqual(request.request_body.receive_id,'ou_owner');self.assertEqual(request.request_body.msg_type,'interactive')
 def test_not_ready_or_disabled_never_calls_sdk(self):
  self.sender.ready=lambda:False
  with self.assertRaises(PlanningError):self.sender(self.card)
  self.sender.ready=lambda:True;self.sender.enabled=False
  with self.assertRaises(PlanningError):self.sender(self.card)
  self.assertFalse(self.calls)
 def test_url_text_form_and_mixed_card_ids_rejected(self):
  for field,value in [('url','https://example.com'),('input_value','raw')]:
   card=deepcopy(self.card);card['elements'][0]['actions'][0][field]=value
   with self.assertRaises(PlanningError):self.sender(card)
  card=deepcopy(self.card);card['elements'][0]['actions'][1]['value']['card']=2
  with self.assertRaises(PlanningError):self.sender(card)
  self.assertFalse(self.calls)
 def test_wrong_tenant_after_call_is_uncertain_not_retried(self):
  try:import lark_oapi
  except ImportError:self.skipTest('official SDK unavailable')
  self.response.data.sender.tenant_key='other'
  with self.assertRaises(PlanningError):self.sender(self.card)
  self.assertEqual(len(self.calls),1)
 def test_hub_source_strict_routing_and_hop(self):
  roles={k:{'key':'synthetic','name':k} for k in ['worker','channel','source']}
  hub=HubBindings('http://127.0.0.1:3350',roles=roles,endpoint=self.endpoint,operator='ou_owner',chat='oc',rule='planner',enabled=True)
  calls=[]
  def call(*args):calls.append(args);return {'event':1,'duplicate':False,'routed':['planner']}
  hub.worker._call=call
  event={'id':'one','type':'planning.start','subject':'task','summary':'Selected','hops':1}
  self.assertTrue(hub.emit(event))
  with self.assertRaises(PlanningError):hub.emit(dict(event,hops=0))
  self.assertEqual(len(calls),1)
  hub.worker._call=lambda *a:{'event':1,'duplicate':True,'routed':['planner']}
  with self.assertRaises(PlanningError):hub.emit(event)
