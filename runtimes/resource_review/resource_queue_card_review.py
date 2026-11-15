"""One queued resource review card, no development/model. No retries; bounded listener.

Modes (exactly one):
  default          send the one card for a candidate that has no directory yet
  --resume-sent    listen again for an already delivered card; never sends
  --send-unsent    send a card whose question is published but whose send was
                   provably never started (see supervisor 'unsent'); never
                   touches a delivered, attempted or answered card
  --recover-commit repeat the local catalog/completion step of an answered review
                   from the ledgers alone: no SDK, hub credential, listener or card

Sending needs --hub-db: the verified local hub database whose projection proves
which card belongs to this question (see resource_card_selection). It is never
guessed. Production takes no other location. --rehearsal runs the same code in an
isolated layout with a fake SDK (see resource_review_runtime).
"""
import os,sys,json,time,threading,signal,fcntl,logging,argparse,re,stat
from contextlib import ExitStack
from pathlib import Path
from dataclasses import asdict
from types import SimpleNamespace
from importlib.metadata import version
import urllib.request
from super_agent.command_inbox import Source,Intent
from super_agent.first_module import PlanningError
from super_agent.planning_identity import DecisionEndpoint,_digest
from super_agent.knowledge import Scope,AccessContext
from super_agent.resource_catalog import ResourceCatalog
from resource_lark_sender import ResourceLarkSender
from resource_decision_bridge import ResourceDecisionVerifier,ASK_TITLE
from super_agent.planning_decisions import DecisionRequirement
from super_agent.athena_production_transport import HubBindings
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.athena_active_runtime import NoRawCommandAPI
from super_agent.athena_active_task import ScopedActiveTask
from super_agent.lark_command_events import _json
from resource_review_queue import review_target
from resource_review_commit import commit_decision,choice_already_accepted,recover_commit,RETIREMENT
from resource_review_commit import read_marker,require_commit_authorization,COMMIT_PAUSED
from super_agent.planning_hold import PlanningHoldDenied
import resource_review_supervisor as supervisor
from resource_card_selection import exact_card_selector
import resource_review_runtime as rt

SELECT_ATTEMPTS=5;SELECT_DELAY=1.0
SCOPE=Scope('project','super-agent')

class CardNotSelected(Exception):
 """No complete, consistent hub evidence for our card. Nothing was claimed or sent."""

def wait_for_card_authorization(assembly,command_id,key,*,timeout=30,sleep=time.sleep,clock=time.monotonic):
   """Rehearsal only. Poll, read only, until a RUN v2 document in the control directory names this card (command, key, the digest
   of the stored question, the sender's recipient). The driver never writes a control document; whoever plays the operator previews
   the question (planning_card_preview) and writes it. Gives up silently after `timeout`: send_one then refuses, nothing is sent."""
   from super_agent.first_module import PlanningClaimPaused
   from super_agent.planning_card_digest import card_digest,stored_ask
   deadline=clock()+timeout
   while clock()<deadline:
    ask=stored_ask(assembly.workbench.gate.db,command_id,key)
    if ask is not None:
     try:
      assembly.workbench.intake.require_send_grant(command_id,key,card_sha256=card_digest(command_id,key,ask),recipient=assembly.sender.recipient);return
     except PlanningClaimPaused:pass
    sleep(0.05)
def select_card(selector,*,attempts=SELECT_ATTEMPTS,delay=SELECT_DELAY,sleep=time.sleep):
 """Read-only selection with bounded re-reads, always BEFORE any ledger phase moves.

 A hub write between the state read and the projection read makes the evidence
 inconsistent and the reader refuses. That is not an error of the card: read
 again. Only after every re-read failed does the driver stop, still unsent.
 """
 for number in range(attempts):
  try:return selector()
  except PlanningError:
   if number+1<attempts:sleep(delay)
 raise CardNotSelected()

def load_sdk(runtime,config,pair):
 """Production: the pinned SDK. Rehearsal: the in-process fake. Recovery needs neither."""
 if runtime.rehearsal:
  from resource_fake_sdk import FakeSDK
  fake=FakeSDK(runtime,app_id=config['app_id'],tenant=config['tenant_key'],chat=pair['chat'],operator=pair['operator'])
  return SimpleNamespace(lark=fake,response=fake.P2CardActionTriggerResponse,request_types=fake.request_types)
 assert version('lark-oapi')=='1.7.5'
 import lark_oapi as lark
 from lark_oapi.core.log import logger
 from lark_oapi.event.callback.model.p2_card_action_trigger import P2CardActionTriggerResponse
 logger.disabled=True
 logging.disable(logging.CRITICAL)
 return SimpleNamespace(lark=lark,response=P2CardActionTriggerResponse,request_types=None)

def save(runtime,candidate,name,data):
 """Create a new file in the attempt directory, which is validated again right now."""
 fd=runtime.open_file(('resource-reviews',candidate),name,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
 with os.fdopen(fd,'w') as f:json.dump(data,f);f.flush();os.fsync(f.fileno())

def bump_hub(url):
 """Rehearsal fault: a real write to the isolated hub, so its projection moves on."""
 request=urllib.request.Request(url+'/__rehearsal/bump',method='POST',data=b'')
 with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=10) as response:response.read()

def main(argv=None):
 with ExitStack() as resources:
  return _main(argv,resources)

def _main(argv,resources):
 os.umask(0o077)
 parser=argparse.ArgumentParser()
 parser.add_argument('--candidate',required=True)
 parser.add_argument('--resume-sent',action='store_true')
 parser.add_argument('--send-unsent',action='store_true')
 parser.add_argument('--recover-commit',action='store_true')
 rt.add_arguments(parser)
 args=parser.parse_args(argv)
 runtime=rt.from_arguments(args)
 runtime.validate_layout()   # a link or an open directory anywhere in a rehearsal ends it here
 candidate=args.candidate
 # No arbitrary paths, no automatic retry of a send, no queue-wide send loop.
 if not re.fullmatch('[0-9a-f]{64}',candidate):raise ValueError('candidate')
 if sum((args.resume_sent,args.send_unsent,args.recover_commit))>1:raise ValueError('one mode only')
 # Before path(create=True), open_lock(), or recovery-budget publication.
 if args.recover_commit:supervisor.require_recovery_authorization(runtime,candidate)
 existing=args.resume_sent or args.send_unsent or args.recover_commit
 parent=runtime.path('resource-reviews',create=True)
 st=parent.lstat()
 assert stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o700
 attempt=runtime.path('resource-reviews',candidate) if existing else parent/candidate
 pair=json.loads(runtime.read_protected(('state',),'owner-pairing.json'))
 assert pair['kind']=='user_confirmed_installation' and pair['platform_cross_app_user_id_verified'] is False
 owner=Source(**pair['owner']);endpoint=DecisionEndpoint(**pair['endpoint'])
 lock=runtime.open_lock(('state',),'listener.lock');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 resources.callback(os.close,lock)
 # Checked under the lock: an operator closes an attempt only while holding it.
 if existing:
  with runtime.directory('resource-reviews',candidate) as handle:
   if read_marker(attempt,RETIREMENT,directory_fd=handle) is not None:raise ValueError('attempt retired')
 catalog_context=AccessContext('owner-local','installation-owner',frozenset([SCOPE]))
 catalog=supervisor.ReadCatalog(runtime.catalog,runtime=runtime)
 try:
  # Direct CLI invocations obey the same durable one-outstanding-card rule.
  with runtime.directory('resource-reviews') as parent_fd:
   names=os.listdir(parent_fd)
  for name in names:
   if name==candidate or not re.fullmatch('[0-9a-f]{64}',name):continue
   state=catalog.get(catalog_context,SCOPE,name)['state']
   if supervisor.classify(parent/name,state,runtime=runtime) not in supervisor.RESOLVED:
    raise ValueError('another unresolved review requires reconciliation')
  state=catalog.get(catalog_context,SCOPE,candidate)['state']
  if args.recover_commit or args.send_unsent:
   status=supervisor.classify(attempt,state,runtime=runtime)
   wanted='commit' if args.recover_commit else 'unsent'
   if args.recover_commit and status=='done':pass   # idempotent verification only
   elif status!=wanted:raise ValueError('attempt does not authorize this recovery')
   elif args.send_unsent:
    supervisor.reserve_retry(runtime,candidate,wanted)
   # A commit recovery reserves its decision budget later, inside the control lock and only once its authorization read has
   # succeeded (before_decision below): a pause reserves nothing, and a completion-only recovery (the catalog already holds the
   # decision) reserves nothing either.
  if not args.recover_commit:
   question=review_target(catalog,catalog_context,SCOPE,candidate,parent)['question']
 finally:catalog.close()
 if args.recover_commit:
  # Ledgers only. The catalog verifier re-authenticates the recorded answer;
  # nothing is sent, no secret is read and no connection is opened.
  if runtime.rehearsal and runtime.fault=='pause-before-recovery':   # rehearsal only: let the harness revoke now
   print('ATHENA_RESOURCE_REVIEW_RECOVERING',flush=True);time.sleep(3)
  with runtime.directory('resource-reviews',candidate) as handle:
   # A pause (the control's own refusal, exit code COMMIT_PAUSED) happens before the reservation: nothing to refund.
   recover_commit(attempt,runtime.catalog,owner=owner,endpoint=endpoint,operator=pair['operator'],context=catalog_context,scope=SCOPE,candidate_id=candidate,directory_fd=handle,runtime=runtime,
                  before_decision=lambda:supervisor.reserve_retry(runtime,candidate,'commit'),
                  after_catalog=(lambda:os._exit(70)) if runtime.rehearsal and runtime.fault=='before-marker' else None)   # rehearsal fault: a crash
  print('ATHENA_RESOURCE_REVIEW_COMMIT_RECOVERED_NO_SEND',flush=True)
  return
 config=rt.load_config(runtime)
 assert endpoint.app_id==config['app_id'] and endpoint.tenant_id==config['tenant_key'] and pair['operator']==config['owner_open_id'] and pair['chat']==config['chat_id']
 if runtime.hub_db is None and not args.resume_sent:raise ValueError('hub database required to send')
 roles=json.loads(runtime.read_protected(('hub',),'role-credentials.json'))
 assert roles['worker']['name']=='planning' and roles['channel']['name']=='athena' and roles['source']['name']=='local'
 sdk=load_sdk(runtime,config,pair);lark=sdk.lark
 # Create the lifetime directory only after the listener lock and the candidate
 # checks passed: a failed precondition must not consume the candidate's one
 # send. An existing directory makes this fail, so nothing is ever sent twice.
 if not existing:attempt=runtime.path('resource-reviews',candidate,create=True,exclusive=True)
 if existing:
  prior=json.loads(runtime.read_protected(('resource-reviews',candidate),'authorization.json'))
  assert prior['candidate_id']==candidate and prior['question']==question
 else:save(runtime,candidate,'authorization.json',{'origin':'user_authorized_resource_review_queue','candidate_id':candidate,'question':question,'no_development':True,'single_send':True})
 # The ledger is reopened by path for every callback: pin the attempt directory so a
 # swap of its name for a link after this point cannot redirect those writes.
 attempt_handle=resources.enter_context(runtime.directory('resource-reviews',candidate))
 ledger=runtime.sqlite_path(attempt_handle,'planning.db',attempt/'planning.db')
 secret=runtime.read_secret(config['secret_path'])
 api=lark.Client.builder().app_id(config['app_id']).app_secret(secret).domain(lark.LARK_DOMAIN).log_level(lark.LogLevel.ERROR).build()
 ready=threading.Event();shared={};outcome={'code':0}
 def callback(event):
  try:
   raw=lark.JSON.marshal(event)
   if type(raw) is not str or len(raw.encode())>131072:raise ValueError()
   data=_json(raw)
   if data.get('event',{}).get('action',{}).get('value',{}).get('card') in config['excluded_cards']:return sdk.response({})
   consumer=shared.get('consumer')
   if consumer is None:raise ValueError()
   result=consumer.receive_sdk_callback(data)
   if result['status'] in ('accepted_by_hub','already_accepted'):
    print('ATHENA_RESOURCE_REVIEW_CHOICE_ACCEPTED',flush=True);ready.set()
  except Exception:print('ATHENA_RESOURCE_REVIEW_CALLBACK_REJECTED',flush=True)
  return sdk.response({})
 handler=lark.EventDispatcherHandler.builder('','').register_p2_card_action_trigger(callback).build()
 ws=lark.ws.Client(config['app_id'],secret,domain=lark.LARK_DOMAIN,event_handler=handler,log_level=lark.LogLevel.ERROR,auto_reconnect=False)
 del secret
 def fault_exit(name):
  if runtime.fault==name:os._exit(70)   # a crash, not an error: nothing after this runs
 def worker():
  assembly=None
  try:
   end=time.monotonic()+45
   while ws._conn is None and time.monotonic()<end:time.sleep(.05 if runtime.rehearsal else .25)
   if ws._conn is None:raise ValueError()
   print('ATHENA_RESOURCE_REVIEW_CONNECTION_READY',flush=True)
   transports=HubBindings(runtime.hub_url,roles=roles,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],rule='resource-catalog-review',enabled=True)
   sender=ResourceLarkSender(api,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],question=question,connection_ready=lambda:ws._conn is not None,display_info=question.get('display_info'),request_types=sdk.request_types)
   def checked_send(body):
    assert body['header']['title']['content']==ASK_TITLE
    assert [b['text']['content'] for b in body['elements'][0]['actions']]==question['options']
    return sender(body)
   spec=DecisionRequirement('resource-review:'+candidate,SCOPE,question['text'],tuple(question['options']))
   assembly=AthenaPlanningAssembly(ledger,owner=owner,endpoint=endpoint,operator=pair['operator'],chat=pair['chat'],command_bot=pair['command_bot_open_id'],confirmation_reference=pair['confirmation_reference'],authority=pair['authority'],command_verifier=NoRawCommandAPI(),requirements=[spec],askable_keys=[spec.key],decision_options={spec.key:{0,1,2}},worker_client=transports.worker,channel_client=transports.channel,send_sdk=checked_send,rule_name='resource-catalog-review',source_name='local',initial_event_types=['planning.start'],excluded_cards=config['excluded_cards'],enabled=True,control_dir=runtime.control_dir,run_protocol=runtime.run_protocol,send_protocol=runtime.send_protocol,listen_protocol=runtime.listen_protocol)
   intent=Intent('resource-review-'+candidate,owner,'user-authorized-resource-review-'+candidate,'用户要求本人审核资源候选并选择入库、拒绝或稍后看；仅记录资源选择，不触发开发或模型。')
   class DirectTestHandoff:
    target=assembly.workbench.intake
    def transfer_one(self,command_id,*,expected_digest):
     assert command_id==intent.command_id and expected_digest==_digest(asdict(intent))
     # Explicit chat authorization, not a fabricated Hermes platform callback.
     self.target.accept_intent(intent)
     return {'hops':1}
   policy=dict(activation_id='resource-review-'+candidate,command_id=intent.command_id,intent_digest=_digest(asdict(intent)),question_key=spec.key,question=spec.question,options=list(spec.options),scope=asdict(spec.scope),max_hops=8)
   changed=[]
   def read_state():
    state_view=transports.worker._call('GET','/v1/state',roles['owner']['key'])
    if runtime.fault=='projection-change-always' or (runtime.fault=='projection-change-once' and not changed):
     changed.append(1);bump_hub(runtime.hub_url)   # the hub moves on between our two reads
    return state_view
   selector=exact_card_selector(assembly,command_id=intent.command_id,question_key=spec.key,rule_name='resource-catalog-review',hub_db=runtime.hub_db,read_state=read_state,runtime=runtime)
   chosen={}
   # The card is chosen before send_one moves the ledger phase, so a failed
   # selection leaves the attempt exactly where it was: published, never sent.
   active=ScopedActiveTask(assembly,DirectTestHandoff(),policy=policy,emit_event=transports.emit,next_card=lambda:chosen['card'],enabled=True,allow_send=True)
   shared['consumer']=assembly.consumer
   db=assembly.workbench.gate.db
   def sends():return db.execute("SELECT card,state FROM planning_card_send_attempts").fetchall()
   if args.resume_sent:
    phase=db.execute("SELECT policy_digest,phase FROM athena_active_task").fetchall()
    assert len(phase)==1 and phase[0]["policy_digest"]==active.digest and phase[0]["phase"]=="sent"
    sent=sends()
    assert len(sent)==1 and sent[0]["state"]=="delivered"
    assert db.execute("SELECT count(*) FROM planning_answers").fetchone()[0]==0
    print("ATHENA_RESOURCE_REVIEW_EXISTING_CARD_RECEIVER_READY",flush=True)
    if runtime.rehearsal:lark.mark_listening()
    # The click may have been accepted before a restart. It will not be
    # delivered again, so continue from the ledger instead of waiting.
    if choice_already_accepted(db):ready.set()
   else:
    if args.send_unsent:
     phase=db.execute('SELECT policy_digest,phase FROM athena_active_task').fetchall()
     assert len(phase)==1 and phase[0]['policy_digest']==active.digest and phase[0]['phase']=='question_acknowledged'
     assert not sends() and db.execute('SELECT count(*) FROM planning_identity_bindings').fetchone()[0]==0
     assert db.execute('SELECT count(*) FROM planning_answers').fetchone()[0]==0
    else:
     active.prepare();active.publish_question()
    chosen['card']=select_card(selector,delay=0.05 if runtime.rehearsal else SELECT_DELAY)
    if runtime.send_protocol:wait_for_card_authorization(assembly,intent.command_id,spec.key,timeout=min(30,max(10,runtime.listen_seconds)))   # rehearsal: someone else writes it
    result=active.send_one()
    save(runtime,candidate,'delivery-status.json',{'status':result['status'],'card':result['card'],'question':spec.question,'options':list(spec.options),'business_execution':False})
    print('ATHENA_RESOURCE_REVIEW_ONE_CARD_SENT_AND_BOUND',flush=True)
    if runtime.rehearsal:lark.mark_listening()
   if ready.wait(runtime.listen_seconds):
    result=active.resume_once()
    if result.get('resume',{}).get('status')!='decision_recorded' or result['execution_verified'] is not False:raise ValueError()
    fault_exit('before-catalog')
    verifier=ResourceDecisionVerifier(db,owner_source=owner,endpoint=asdict(endpoint),operator_open_id=pair['operator'],catalog_actor_id='installation-owner',catalog_tenant_id='owner-local')
    # Same idempotent step that --recover-commit repeats after a crash here.
    # The attempt directory is validated again now: the click may have taken minutes.
    require_commit_authorization(candidate,owner=owner,runtime=runtime)
    with runtime.directory('resource-reviews',candidate) as attempt_fd, runtime.sqlite_location(runtime.catalog) as catalog_path:
     decided=ResourceCatalog(catalog_path,decision_verifier=verifier);verifier.attach_catalog(decided)
     try:commit_decision(db,decided,catalog_context,SCOPE,candidate,attempt,after_catalog=lambda:fault_exit('before-marker'),directory_fd=attempt_fd,owner=owner,runtime=runtime)
     finally:decided.close()
    print('ATHENA_RESOURCE_REVIEW_PLANNING_RESUMED_NO_EXECUTION',flush=True)
    # Let SDK return its callback ACK before process cleanup.
    time.sleep(0.2 if runtime.rehearsal else 3)
   else:print('ATHENA_RESOURCE_REVIEW_EXPIRED_NO_RESEND',flush=True)
  except CardNotSelected:
   outcome['code']=3
   print('ATHENA_RESOURCE_REVIEW_CARD_NOT_SELECTED_UNSENT',flush=True)
  except PlanningHoldDenied as error:
   outcome['code']=COMMIT_PAUSED
   print('ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason='+error.reason,flush=True)
  except Exception as error:
   outcome['code']=1
   print('ATHENA_RESOURCE_REVIEW_STOPPED_RECONCILE_NO_RESEND',flush=True)
   if runtime.rehearsal:   # synthetic data only; production output stays generic on purpose
    import traceback
    while error is not None:   # the real cause is usually hidden behind "from None"
     traceback.print_exception(type(error),error,error.__traceback__,file=sys.stderr);error=error.__context__
  finally:
   if assembly:assembly.close()
   # Whatever happened, nothing is left to wait for: end the process (and with it
   # the listener lock) instead of idling until the alarm.
   os.kill(os.getpid(),signal.SIGTERM)
 threading.Thread(target=worker,daemon=True).start()
 signal.signal(signal.SIGTERM,lambda *_:sys.exit(outcome['code']));signal.alarm(runtime.listen_seconds+120)
 print('ATHENA_RESOURCE_REVIEW_LISTENER_STARTING',flush=True);ws.start()

if __name__=='__main__':
 try:main()
 except PlanningHoldDenied as error:
  print('ATHENA_RESOURCE_REVIEW_COMMIT_PAUSED reason='+error.reason,flush=True)
  sys.exit(COMMIT_PAUSED)
 except Exception:print('ATHENA_RESOURCE_REVIEW_START_FAILED_NO_RETRY',flush=True);sys.exit(1)
