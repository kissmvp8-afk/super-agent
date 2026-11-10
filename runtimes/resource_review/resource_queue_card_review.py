"""One queued resource review card, no development/model. No retries; bounded listener.

Modes: default sends the one card for a candidate that has no directory yet;
--resume-sent listens again for an already delivered card and never sends;
--recover-commit repeats the local catalog/completion step of an answered
review from the ledgers alone, with no SDK, hub role credential, listener or card.

Sending and resuming need --hub-db: the verified local hub database whose
projection proves which card belongs to this question (see
resource_card_selection). It is never guessed.
"""
import os,sys,json,time,threading,signal,fcntl,logging,argparse
from pathlib import Path
from dataclasses import asdict
from types import SimpleNamespace
from importlib.metadata import version
from super_agent.athena_service import protected,load_config,APP
from super_agent.command_inbox import Source,Intent
from super_agent.planning_identity import DecisionEndpoint,_digest
from super_agent.knowledge import Scope,AccessContext
from super_agent.resource_catalog import ResourceCatalog
from resource_lark_sender import ResourceLarkSender
from resource_decision_bridge import ResourceDecisionVerifier,catalog_question,DECISIONS
from super_agent.planning_decisions import DecisionRequirement
from super_agent.athena_production_transport import HubBindings,BoundLarkSender
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.athena_active_runtime import NoRawCommandAPI
from super_agent.athena_active_task import ScopedActiveTask
from super_agent.lark_command_events import _json

ROOT=Path('/root/workspace/athena-runtime');STATE=ROOT/'state';TEST=ROOT/'resource-review-20261109-one'
CATALOG=Path('/root/workspace/super-agent-runtime/resource-catalog/state/catalog.sqlite')
CANDIDATE=None
from resource_review_queue import review_target
from resource_review_commit import commit_decision,choice_already_accepted,recover_commit,RETIREMENT
from resource_card_selection import exact_card_selector
os.umask(0o077)
lark=P2CardActionTriggerResponse=None

def load_sdk():
 """Import the pinned SDK. Only sending and listening need it, never recovery."""
 global lark,P2CardActionTriggerResponse
 assert version('lark-oapi')=='1.7.5'
 import lark_oapi as sdk
 from lark_oapi.core.log import logger
 from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTriggerResponse as response
 logger.disabled=True
 logging.disable(logging.CRITICAL)
 lark,P2CardActionTriggerResponse=sdk,response

def save(name,data):
 fd=os.open(TEST/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f:json.dump(data,f);f.flush();os.fsync(f.fileno())

def main():
 global CANDIDATE,TEST
 parser=argparse.ArgumentParser()
 parser.add_argument('--candidate',required=True)
 parser.add_argument('--resume-sent',action='store_true')
 parser.add_argument('--recover-commit',action='store_true')
 parser.add_argument('--hub-db',type=Path)
 args=parser.parse_args()
 CANDIDATE=args.candidate
 # No arbitrary paths, no automatic unsent retry, no queue-wide send loop.
 import re
 if not re.fullmatch('[0-9a-f]{64}',CANDIDATE):raise ValueError('candidate')
 parent=ROOT/'resource-reviews'
 parent.mkdir(mode=0o700,exist_ok=True)
 import stat
 st=parent.lstat()
 assert stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o700
 TEST=parent/CANDIDATE
 config=load_config(STATE);pair=json.loads(protected(STATE/'owner-pairing.json',contents=True))
 assert pair['kind']=='user_confirmed_installation' and pair['platform_cross_app_user_id_verified'] is False
 owner=Source(**pair['owner']);endpoint=DecisionEndpoint(**pair['endpoint'])
 assert endpoint.app_id==APP and endpoint.tenant_id==config['tenant_key'] and pair['operator']==config['owner_open_id'] and pair['chat']==config['chat_id']
 resume_unsent = "--resume-unsent" in sys.argv
 resume_sent = "--resume-sent" in sys.argv
 assert not (resume_unsent and resume_sent) and not (args.recover_commit and (resume_unsent or resume_sent))
 existing = resume_unsent or resume_sent or args.recover_commit
 if existing:
  assert TEST.is_dir() and (TEST/"authorization.json").is_file()
 lock=os.open(STATE/'listener.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 # Checked under the lock: an operator closes an attempt only while holding it.
 if (TEST/RETIREMENT).exists() or (TEST/RETIREMENT).is_symlink():raise ValueError('attempt retired')
 catalog_context=AccessContext('owner-local','installation-owner',frozenset([Scope('project','super-agent')]))
 if args.recover_commit:
  # Ledgers only. The catalog verifier re-authenticates the recorded answer;
  # nothing is sent, no secret is read and no connection is opened.
  recover_commit(TEST,CATALOG,owner=owner,endpoint=endpoint,operator=pair['operator'],context=catalog_context,scope=Scope('project','super-agent'),candidate_id=CANDIDATE)
  print('ATHENA_RESOURCE_REVIEW_COMMIT_RECOVERED_NO_SEND',flush=True)
  return
 if args.hub_db is None and not resume_sent:raise ValueError('hub database required to send')
 roles=json.loads(protected(ROOT/'hub/role-credentials.json',contents=True))
 assert roles['worker']['name']=='planning' and roles['channel']['name']=='athena' and roles['source']['name']=='local'
 load_sdk()
 catalog=ResourceCatalog(CATALOG)
 question=review_target(catalog,catalog_context,Scope('project','super-agent'),CANDIDATE,ROOT/'resource-reviews')['question']
 assert catalog.get(catalog_context,Scope('project','super-agent'),CANDIDATE)['state']=='pending'
 catalog.close()
 # Create the lifetime directory only after the listener lock and the candidate
 # checks passed: a failed precondition must not consume the candidate's one
 # send. An existing directory makes this fail, so nothing is ever sent twice.
 if not existing:TEST.mkdir(mode=0o700)
 if resume_unsent or resume_sent:
  prior=json.loads(protected(TEST/'authorization.json',contents=True))
  assert prior['candidate_id']==CANDIDATE and prior['question']==question
 if not (resume_unsent or resume_sent):save('authorization.json',{'origin':'user_authorized_resource_review_queue','candidate_id':CANDIDATE,'question':question,'no_development':True,'single_send':True})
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
    print('ATHENA_RESOURCE_REVIEW_CHOICE_ACCEPTED',flush=True);ready.set()
  except Exception:print('ATHENA_RESOURCE_REVIEW_CALLBACK_REJECTED',flush=True)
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
   print('ATHENA_RESOURCE_REVIEW_CONNECTION_READY',flush=True)
   transports=HubBindings('http://127.0.0.1:3350',roles=roles,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],rule='resource-catalog-review',enabled=True)
   sdk=ResourceLarkSender(api,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],question=question,connection_ready=lambda:ws._conn is not None,display_info=question.get('display_info'))
   def checked_send(body):
    assert body['header']['title']['content']==question['text']
    assert [b['text']['content'] for b in body['elements'][0]['actions']]==question['options']
    return sdk(body)
   spec=DecisionRequirement('resource-review:'+CANDIDATE,Scope('project','super-agent'),question['text'],tuple(question['options']))
   assembly=AthenaPlanningAssembly(TEST/'planning.db',owner=owner,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],command_bot=pair['command_bot_open_id'],confirmation_reference=pair['confirmation_reference'],authority=pair['authority'],command_verifier=NoRawCommandAPI(),requirements=[spec],askable_keys=[spec.key],decision_options={spec.key:{0,1,2}},worker_client=transports.worker,channel_client=transports.channel,send_sdk=checked_send,rule_name='resource-catalog-review',source_name='local',initial_event_types=['planning.start'],excluded_cards=config['excluded_cards'],enabled=True)
   intent=Intent('resource-review-'+CANDIDATE,owner,'user-authorized-resource-review-'+CANDIDATE,'用户要求本人审核资源候选并选择入库、拒绝或稍后看；仅记录资源选择，不触发开发或模型。')
   class DirectTestHandoff:
    target=assembly.workbench.intake
    def transfer_one(self,command_id,*,expected_digest):
     assert command_id==intent.command_id and expected_digest==_digest(asdict(intent))
     # Explicit chat authorization, not a fabricated Hermes platform callback.
     self.target.accept_intent(intent)
     return {'hops':1}
   policy=dict(activation_id='resource-review-'+CANDIDATE,command_id=intent.command_id,intent_digest=_digest(asdict(intent)),question_key=spec.key,question=spec.question,options=list(spec.options),scope=asdict(spec.scope),max_hops=8)
   exact_card=exact_card_selector(assembly,command_id=intent.command_id,question_key=spec.key,rule_name='resource-catalog-review',
    hub_db=args.hub_db,read_state=lambda:transports.worker._call('GET','/v1/state',roles['owner']['key']))
   active=ScopedActiveTask(assembly,DirectTestHandoff(),policy=policy,emit_event=transports.emit,next_card=exact_card,enabled=True,allow_send=True)
   shared['consumer']=assembly.consumer
   if resume_sent:
    db=assembly.workbench.gate.db
    phase=db.execute("SELECT policy_digest,phase FROM athena_active_task").fetchall()
    assert len(phase)==1 and phase[0]["policy_digest"]==active.digest and phase[0]["phase"]=="sent"
    sent=db.execute("SELECT card,state FROM planning_card_send_attempts").fetchall()
    assert len(sent)==1 and sent[0]["state"]=="delivered"
    assert db.execute("SELECT count(*) FROM planning_answers").fetchone()[0]==0
    print("ATHENA_RESOURCE_REVIEW_EXISTING_CARD_RECEIVER_READY",flush=True)
    # The click may have been accepted before a restart. It will not be
    # delivered again, so continue from the ledger instead of waiting.
    if choice_already_accepted(db):ready.set()
   elif resume_unsent:
    db=assembly.workbench.gate.db
    phase=db.execute('SELECT policy_digest,phase FROM athena_active_task').fetchall()
    assert len(phase)==1 and phase[0]['policy_digest']==active.digest and phase[0]['phase']=='send_attempted'
    assert db.execute('SELECT count(*) FROM planning_card_send_attempts').fetchone()[0]==0
    assert db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0]==0
    result=assembly.sender.send_one(intent.command_id,spec.key,exact_card())
    active._phase('send_attempted','sent')
   else:
    active.prepare();active.publish_question();result=active.send_one()
   if not resume_sent:save('delivery-status.json',{'status':result['status'],'card':result['card'],'question':spec.question,'options':list(spec.options),'business_execution':False})
   if not resume_sent:print('ATHENA_RESOURCE_REVIEW_ONE_CARD_SENT_AND_BOUND',flush=True)
   if ready.wait(840):
    result=active.resume_once()
    if result.get('resume',{}).get('status')!='decision_recorded' or result['execution_verified'] is not False:raise ValueError()
    verifier=ResourceDecisionVerifier(assembly.workbench.gate.db,owner_source=owner,endpoint=asdict(endpoint),operator_open_id=pair['operator'],catalog_actor_id='installation-owner',catalog_tenant_id='owner-local')
    catalog=ResourceCatalog(CATALOG,decision_verifier=verifier);verifier.attach_catalog(catalog)
    # Same idempotent step that --recover-commit repeats after a crash here.
    try:commit_decision(assembly.workbench.gate.db,catalog,catalog_context,Scope('project','super-agent'),CANDIDATE,TEST)
    finally:catalog.close()
    print('ATHENA_RESOURCE_REVIEW_PLANNING_RESUMED_NO_EXECUTION',flush=True)
    # Let SDK return its callback ACK before process cleanup.
    time.sleep(3);os.kill(os.getpid(),signal.SIGTERM)
   else:print('ATHENA_RESOURCE_REVIEW_EXPIRED_NO_RESEND',flush=True);os.kill(os.getpid(),signal.SIGTERM)
  except Exception:
   print('ATHENA_RESOURCE_REVIEW_STOPPED_RECONCILE_NO_RESEND',flush=True)
  finally:
   if assembly:assembly.close()
   done.set()
 threading.Thread(target=worker,daemon=True).start()
 signal.signal(signal.SIGTERM,lambda *_:sys.exit(0));signal.alarm(960)
 print('ATHENA_RESOURCE_REVIEW_LISTENER_STARTING',flush=True);ws.start()

if __name__=='__main__':
 try:main()
 except Exception:print('ATHENA_RESOURCE_REVIEW_START_FAILED_NO_RETRY',flush=True);sys.exit(1)
