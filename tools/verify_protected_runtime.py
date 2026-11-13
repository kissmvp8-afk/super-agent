"""Actual protected runtime and loopback hub; synthetic identities and SDK only."""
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
from super_agent.action_preflight import ActionPreflight
from super_agent.preflight_bindings import ReuseCheckBinding
from super_agent.knowledge import AccessContext
from tests.test_action_preflight import FixtureGitHub
import time
url=sys.argv[1];hub_db=Path(sys.argv[2]);
assert hub_db.parent.name.startswith('athena-contract-') and hub_db.name=='hub.db'
owner=Source('tenant','command-app','command-chat','ou_command_owner');endpoint=DecisionEndpoint('synthetic-hub','athena','tenant','decision-app')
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
 from tests.run_control import authorize  # synthetic RUN authorization in this temporary directory only
 authorize(root/'control',[intent.command_id],[owner])
 for path in root.glob('*.db'):os.chmod(path,0o600)
 policy={'activation_id':'synthetic-active','command_id':intent.command_id,'intent_digest':_digest(asdict(intent)),'question_key':'os','question':'Synthetic target?','options':['Windows','Linux'],'scope':asdict(Scope('project','synthetic')),'max_hops':8}
 gate=ActionPreflight(root/'athena.db',github_search=FixtureGitHub(time.time,simulated=False),mode='observed')
 binding=ReuseCheckBinding(gate,AccessContext(owner.tenant_id,owner.actor_id,{Scope(**policy['scope'])}),Scope(**policy['scope']),'sqlite')
 runtime=ProductionActiveRuntime.from_protected_hub(root/'athena.db',pairing=pairing,policy=policy,roles=roles,api=api,inbox_path=root/'hermes-inbox.db',intake_path=root/'hermes-intake.db',rule_name='planner',hub_url=url,hub_db=hub_db,read_authenticated_state=lambda:runtime.transports.worker._call('GET','/v1/state',roles['owner']['key']),connection_ready=lambda:True,enabled=True,allow_send=True,reuse_binding=binding,control_dir=root/'control',run_protocol=True,send_protocol=True,listen_protocol=True)
 try:
  active=runtime.active;active.prepare();active.publish_question()
  runtime.transports.next_card=lambda:(_ for _ in ()).throw(AssertionError('global next forbidden'))
  active.db.execute("UPDATE athena_active_task SET phase='event_confirmed'");active.db.commit()
  assert active.recover_confirmed_local_phase()['phase']=='question_acknowledged'
  from tests.run_control import allow_card_answer  # synthetic RUN v3 authorization of this one card (send and answer), temporary directory only
  allow_card_answer(runtime.assembly,root/'control',intent.command_id,'os',[owner])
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
  print('PROTECTED_CARD_RUNTIME_REAL_HTTP_SYNTHETIC_END_TO_END_PASS')
  print('real=hub_http,projection_sqlite,exact_card_adapter; synthetic=github_search,lark_sdk,callback,identities; models=0')
 finally:runtime.close();gate.close()
