"""One user-approved test, no development/model. No retries; bounded listener."""
import os,sys,json,time,threading,signal,fcntl,logging
from pathlib import Path
from dataclasses import asdict
from types import SimpleNamespace
from importlib.metadata import version
from super_agent.athena_service import protected,load_config,APP
from super_agent.command_inbox import Source,Intent
from super_agent.planning_identity import DecisionEndpoint,_digest
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.athena_production_transport import HubBindings,BoundLarkSender
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.athena_active_runtime import NoRawCommandAPI
from super_agent.athena_active_task import ScopedActiveTask
from super_agent.lark_command_events import _json

ROOT=Path('/root/workspace/athena-runtime');STATE=ROOT/'state';TEST=ROOT/'real-test-20261106-one'
os.umask(0o077)
assert version('lark-oapi')=='1.7.5'
import lark_oapi as lark
from lark_oapi.core.log import logger
from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTriggerResponse
logger.disabled=True
logging.disable(logging.CRITICAL)

def save(name,data):
 fd=os.open(TEST/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f:json.dump(data,f);f.flush();os.fsync(f.fileno())

def main():
 config=load_config(STATE);pair=json.loads(protected(STATE/'owner-pairing.json',contents=True))
 roles=json.loads(protected(ROOT/'hub/role-credentials.json',contents=True))
 assert pair['kind']=='user_confirmed_installation' and pair['platform_cross_app_user_id_verified'] is False
 owner=Source(**pair['owner']);endpoint=DecisionEndpoint(**pair['endpoint'])
 assert endpoint.app_id==APP and endpoint.tenant_id==config['tenant_key'] and pair['operator']==config['owner_open_id'] and pair['chat']==config['chat_id']
 assert roles['worker']['name']=='planning' and roles['channel']['name']=='athena' and roles['source']['name']=='local'
 TEST.mkdir(mode=0o700)
 lock=os.open(STATE/'listener.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 save('authorization.json',{'origin':'direct_user_confirmation','question':'是否继续测试','options':['继续','停止'],'no_development':True,'single_send':True})
 secret=protected(config['secret_path'],contents=True)
 api=lark.Client.builder().app_id(APP).app_secret(secret).domain(lark.LARK_DOMAIN).log_level(lark.LogLevel.ERROR).build()
 ready=threading.Event();done=threading.Event();shared={}
 def callback(event):
  try:
   raw=lark.JSON.marshal(event)
   if type(raw) is not str or len(raw.encode())>131072:raise ValueError()
   data=_json(raw)
   if data.get('event',{}).get('action',{}).get('value',{}).get('card') in config['excluded_cards']:return P2CardActionTriggerResponse({})
   consumer=shared.get('consumer')
   if consumer is None:raise ValueError()
   result=consumer.receive_sdk_callback(data)
   if result['status'] in ('accepted_by_hub','already_accepted'):
    print('ATHENA_REAL_TEST_CHOICE_ACCEPTED',flush=True);ready.set()
  except Exception:print('ATHENA_REAL_TEST_CALLBACK_REJECTED',flush=True)
  return P2CardActionTriggerResponse({})
 handler=lark.EventDispatcherHandler.builder('','').register_p2_card_action_trigger(callback).build()
 ws=lark.ws.Client(APP,secret,domain=lark.LARK_DOMAIN,event_handler=handler,log_level=lark.LogLevel.ERROR,auto_reconnect=False)
 del secret
 def worker():
  assembly=None
  try:
   end=time.monotonic()+45
   while ws._conn is None and time.monotonic()<end:time.sleep(.25)
   if ws._conn is None:raise ValueError()
   print('ATHENA_REAL_TEST_CONNECTION_READY',flush=True)
   transports=HubBindings('http://127.0.0.1:3350',roles=roles,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],rule='athena-single-test',enabled=True)
   sdk=BoundLarkSender(api,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],enabled=True,connection_ready=lambda:ws._conn is not None)
   def checked_send(body):
    assert body['header']['title']['content']=='是否继续测试'
    assert [b['text']['content'] for b in body['elements'][0]['actions']]==['继续','停止']
    return sdk(body)
   spec=DecisionRequirement('continue-test',Scope('project','athena-authorized-test'),'是否继续测试',('继续','停止'))
   assembly=AthenaPlanningAssembly(TEST/'planning.db',owner=owner,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],command_bot=pair['command_bot_open_id'],confirmation_reference=pair['confirmation_reference'],authority=pair['authority'],command_verifier=NoRawCommandAPI(),requirements=[spec],askable_keys=[spec.key],decision_options={spec.key:{0,1}},worker_client=transports.worker,channel_client=transports.channel,send_sdk=checked_send,rule_name='athena-single-test',source_name='local',initial_event_types=['planning.start'],excluded_cards=config['excluded_cards'],enabled=True)
   intent=Intent('athena-direct-authorized-test-20261106',owner,'direct-user-confirmation-one-card-20261106','用户明确批准的单次卡片测试，不触发开发或模型。')
   class DirectTestHandoff:
    target=assembly.workbench.intake
    def transfer_one(self,command_id,*,expected_digest):
     assert command_id==intent.command_id and expected_digest==_digest(asdict(intent))
     # Explicit chat authorization, not a fabricated Hermes platform callback.
     self.target.accept_intent(intent)
     return {'hops':1}
   policy=dict(activation_id='athena-authorized-one-card-20261106',command_id=intent.command_id,intent_digest=_digest(asdict(intent)),question_key=spec.key,question=spec.question,options=list(spec.options),scope=asdict(spec.scope),max_hops=8)
   active=ScopedActiveTask(assembly,DirectTestHandoff(),policy=policy,emit_event=transports.emit,next_card=transports.next_card,enabled=True,allow_send=True)
   shared['consumer']=assembly.consumer
   active.prepare();active.publish_question();result=active.send_one()
   save('delivery-status.json',{'status':result['status'],'card':result['card'],'question':spec.question,'options':list(spec.options),'business_execution':False})
   print('ATHENA_REAL_TEST_ONE_CARD_SENT_AND_BOUND',flush=True)
   if ready.wait(840):
    result=active.resume_once()
    if result.get('resume',{}).get('status')!='decision_recorded' or result['execution_verified'] is not False:raise ValueError()
    save('completion.json',{'status':'decision_recorded','execution_verified':False,'question_sent_once':True})
    print('ATHENA_REAL_TEST_PLANNING_RESUMED_NO_EXECUTION',flush=True)
    # Let SDK return its callback ACK before process cleanup.
    time.sleep(3);os.kill(os.getpid(),signal.SIGTERM)
   else:print('ATHENA_REAL_TEST_EXPIRED_NO_RESEND',flush=True);os.kill(os.getpid(),signal.SIGTERM)
  except Exception:
   print('ATHENA_REAL_TEST_STOPPED_RECONCILE_NO_RESEND',flush=True)
  finally:
   if assembly:assembly.close()
   done.set()
 threading.Thread(target=worker,daemon=True).start()
 signal.signal(signal.SIGTERM,lambda *_:sys.exit(0));signal.alarm(960)
 print('ATHENA_REAL_TEST_LISTENER_STARTING',flush=True);ws.start()

if __name__=='__main__':
 try:main()
 except Exception:print('ATHENA_REAL_TEST_START_FAILED_NO_RETRY',flush=True);sys.exit(1)
