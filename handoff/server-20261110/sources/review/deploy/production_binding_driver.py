"""Real production binding, real loopback hub, synthetic SDK and Hermes data."""
import sys,tempfile,os,json
from copy import deepcopy
from pathlib import Path
from dataclasses import asdict
from types import SimpleNamespace
from super_agent.command_inbox import Source,VerifiedIntent,CommandInbox
from super_agent.first_module import PlanningIntake
from super_agent.knowledge import Scope
from super_agent.planning_identity import DecisionEndpoint,_digest
from super_agent.athena_active_runtime import ProductionActiveRuntime
url=sys.argv[1];owner=Source('tenant','command-app','command-chat','ou_command_owner');endpoint=DecisionEndpoint('synthetic-hub','athena','tenant','decision-app')
envelope=object()
class Verifier:
 def verify(self,value):
  if value is not envelope:raise ValueError()
  return VerifiedIntent(owner,'synthetic-root-message','Synthetic original intent\n  unchanged  ')
sent=[]
def create(req):
 assert req.receive_id_type=='open_id' and req.request_body.receive_id=='ou_decision_owner' and req.request_body.msg_type=='interactive'
 sent.append(json.loads(req.request_body.content))
 return SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om_synthetic',chat_id='oc_owner',msg_type='interactive',deleted=False,sender=SimpleNamespace(tenant_key='tenant')))
api=SimpleNamespace(im=SimpleNamespace(v1=SimpleNamespace(message=SimpleNamespace(create=create))))
roles={kind:{'name':name,'key':'synthetic-'+kind} for kind,name in [('source','lab'),('worker','planning'),('channel','athena'),('owner','owner')]}
pairing={'kind':'user_confirmed_installation','platform_cross_app_user_id_verified':False,'owner':asdict(owner),'endpoint':asdict(endpoint),'operator':'ou_decision_owner','chat':'oc_owner','authority':'synthetic-authority','confirmation_reference':'synthetic-confirmation','command_bot_open_id':'ou_bot'}
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp);inbox=CommandInbox(root/'hermes-inbox.db',verifier=Verifier(),allowed_sources=[owner]);intake=PlanningIntake(root/'hermes-intake.db',allowed_sources=[owner])
 intent=inbox.receive(envelope);inbox.dispatch(intent.command_id,intake,enabled=True);inbox.close();intake.close()
 for path in root.glob('*.db'):os.chmod(path,0o600)
 policy={'activation_id':'synthetic-active','command_id':intent.command_id,'intent_digest':_digest(asdict(intent)),'question_key':'os','question':'Synthetic target?','options':['Windows','Linux'],'scope':asdict(Scope('project','synthetic')),'max_hops':8}
 runtime=ProductionActiveRuntime(root/'athena.db',pairing=pairing,policy=policy,roles=roles,api=api,inbox_path=root/'hermes-inbox.db',intake_path=root/'hermes-intake.db',rule_name='planner',hub_url=url,connection_ready=lambda:True,enabled=True,allow_send=True)
 try:
  active=runtime.active;active.prepare();active.publish_question()
  active.db.execute("UPDATE athena_active_task SET phase='event_confirmed'");active.db.commit()
  assert active.recover_confirmed_local_phase()['phase']=='question_acknowledged'
  active.send_one()
  active.db.execute("UPDATE athena_active_task SET phase='send_attempted'");active.db.commit()
  assert active.recover_confirmed_local_phase()['phase']=='sent'
  assert active.resume_once()['status']=='waiting_for_choice'
  card=sent[0]['elements'][0]['actions'][0]['value']['card']
  event={'schema':'2.0','header':{'event_type':'card.action.trigger','app_id':'decision-app','tenant_key':'tenant','event_id':'synthetic-active-event'},'event':{'host':'im_message','operator':{'tenant_key':'tenant','open_id':'ou_decision_owner'},'context':{'open_message_id':'om_synthetic','open_chat_id':'oc_owner'},'action':{'value':{'card':card,'choice':1}}}}
  assert runtime.assembly.consumer.receive_sdk_callback(event)['status']=='accepted_by_hub'
  second=deepcopy(event);second['header']['event_id']='synthetic-second-click';second['event']['action']['value']['choice']=0
  assert runtime.assembly.consumer.receive_sdk_callback(second)['status']=='choice_already_recorded'
  result=active.resume_once();assert result['resume']['status']=='decision_recorded' and result['execution_verified'] is False
  active.db.execute("UPDATE athena_active_task SET phase='answer_attempted'");active.db.commit()
  assert active.recover_confirmed_local_phase()['phase']=='completed'
  assert runtime.assembly.workbench.intake.get(intent.command_id).intent==intent and len(sent)==1
  assert runtime.assembly.workbench.gate.db.execute('SELECT phase FROM athena_active_task').fetchone()[0]=='completed'
  assert runtime.assembly.consumer.receive_sdk_callback(event)['status']=='already_accepted'
  print('ATHENA_PRODUCTION_BINDING_SYNTHETIC_END_TO_END_PASS')
 finally:runtime.close()
