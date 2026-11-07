from copy import deepcopy
from dataclasses import asdict
import json
import unittest
from super_agent.hub_channel_http import HubChannelHTTP
from super_agent.planning_identity import DecisionEndpoint
from super_agent.autoloop import AdapterError,TransportOutcomeUnknown

class HubChannelHTTPTests(unittest.TestCase):
    def setUp(self):
        self.endpoint=DecisionEndpoint('hub','athena','tenant','app')
        self.client=HubChannelHTTP('http://127.0.0.1:3350',channel_token='synthetic',endpoint=self.endpoint,owner_open_id='ou_owner',chat_id='chat',enabled=True)
        self.calls=[];self.result={'changed':True,'state':'decided'}
        def call(*args):self.calls.append(args);return self.result
        self.client.transport._call=call
        self.evidence=dict(endpoint=asdict(self.endpoint),event_id='ev',operator='ou_owner',chat_id='chat',message_ref='om_new',card=1,choice=0)
    def test_correct_choice_preserves_minimal_provenance(self):
        self.assertTrue(self.client.answer_verified_choice(self.evidence))
        method,path,token,body=self.calls[0]
        self.assertEqual(path,'/v1/cards/1/answer');self.assertEqual(body['platformEvidence']['eventId'],'ev')
        self.assertEqual(set(body),{'choice','by','ref','platformEvidence'})
    def test_foreign_or_text_evidence_rejected_without_call(self):
        for field,value in [('operator','ou_other'),('chat_id','other'),('choice',True),('card',True),('event_id',' ')]:
            bad=deepcopy(self.evidence);bad[field]=value
            with self.assertRaises(AdapterError):self.client.answer_verified_choice(bad)
        bad=dict(self.evidence,text='free text')
        with self.assertRaises(AdapterError):self.client.answer_verified_choice(bad)
        self.assertFalse(self.calls)
    def test_duplicate_or_malformed_ack_not_assumed_accepted(self):
        for result in ({'changed':False,'state':'decided'},{'ok':True}):
            self.result=result
            with self.assertRaises(TransportOutcomeUnknown):self.client.answer_verified_choice(self.evidence)
        self.assertEqual(len(self.calls),2)
    def test_delivery_ack_is_strict(self):
        self.result={'ok':True};self.assertTrue(self.client.delivered(1,2,'om_new'))
        self.assertEqual(self.calls[0][3],{'version':2,'ref':'om_new'})
        self.result={}
        with self.assertRaises(TransportOutcomeUnknown):self.client.delivered(1,2,'om_new')
    def test_no_remote_or_missing_configuration(self):
        with self.assertRaises(AdapterError):HubChannelHTTP('https://example.com',endpoint=self.endpoint,owner_open_id='ou_owner',chat_id='chat')
