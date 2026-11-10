"""Synthetic SDK boundaries, real upstream loopback HTTP and actual planner."""
import sys,tempfile
from pathlib import Path
from types import SimpleNamespace
from super_agent.athena_planning_assembly import AthenaPlanningAssembly
from super_agent.command_inbox import Source,VerifiedIntent
from super_agent.planning_identity import DecisionEndpoint
from super_agent.planning_decisions import DecisionRequirement
from super_agent.knowledge import Scope
from super_agent.hub_worker_http import HubWorkerHTTP
from super_agent.hub_channel_http import HubChannelHTTP

url=sys.argv[1];owner=Source('tenant','command-app','command-chat','ou_command_owner')
endpoint=DecisionEndpoint('synthetic-hub','athena','tenant','decision-app');envelope=object()
class Verifier:
    def verify(self,x):
        if x is not envelope:raise ValueError()
        return VerifiedIntent(owner,'synthetic-message','Synthetic task only')
worker=HubWorkerHTTP(url,worker_token='synthetic-worker',enabled=True)
channel=HubChannelHTTP(url,channel_token='synthetic-channel',endpoint=endpoint,owner_open_id='ou_decision_owner',chat_id='oc_owner',enabled=True)
sent=[]
def sdk(body):
    sent.append(body)
    return SimpleNamespace(success=lambda:True,data=SimpleNamespace(message_id='om_synthetic',chat_id='oc_owner',msg_type='interactive',deleted=False))
with tempfile.TemporaryDirectory() as temp:
    a=AthenaPlanningAssembly(Path(temp)/'planning.db',owner=owner,endpoint=endpoint,operator='ou_decision_owner',chat='oc_owner',command_bot='ou_bot',confirmation_reference='synthetic-confirmation',authority='synthetic-authority',command_verifier=Verifier(),requirements=[DecisionRequirement('os',Scope('project','synthetic'),'Synthetic target?',('Windows','Linux'))],askable_keys=['os'],decision_options={'os':{0,1}},worker_client=worker,channel_client=channel,send_sdk=sdk,rule_name='planner',source_name='lab',initial_event_types=['planning.start'],enabled=True)
    try:
        task=a.workbench.receive_and_start(envelope,claim_id='synthetic-local')
        worker._call('POST','/v1/events','synthetic-source',{'id':'synthetic-root','type':'planning.start','subject':task.task_id,'summary':'Synthetic'})
        result=a.worker.step(claim_id='synthetic-question');assert result['status']=='acknowledged'
        card=channel.transport._call('GET','/v1/cards/next?wait=0','synthetic-channel')['card']
        assert card and card['kind']=='ask' and card['about']
        a.sender.send_one(task.intent.command_id,'os',card)
        event={'schema':'2.0','header':{'event_type':'card.action.trigger','app_id':'decision-app','tenant_key':'tenant','event_id':'synthetic-event'},'event':{'host':'im_message','operator':{'tenant_key':'tenant','open_id':'ou_decision_owner'},'context':{'open_message_id':'om_synthetic','open_chat_id':'oc_owner'},'action':{'value':{'card':card['id'],'choice':1}}}}
        assert a.consumer.receive_sdk_callback(event)['status']=='accepted_by_hub'
        result=a.worker.step(claim_id='synthetic-answer')
        assert result['resume']['status']=='decision_recorded' and result['execution_verified'] is False
        assert len(sent)==1
        assert a.consumer.receive_sdk_callback(event)['status']=='already_accepted'
        print('ATHENA_PYTHON_REAL_HTTP_PLANNING_LOOP_PASS')
    finally:a.close()
