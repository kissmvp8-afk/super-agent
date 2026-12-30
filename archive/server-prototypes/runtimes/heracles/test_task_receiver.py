import tempfile,time,unittest
from pathlib import Path
import test_attachment_event
from task_receiver import TaskReceiver
from super_agent.asset_quarantine import AssetError
from super_agent.command_inbox import Source,CommandInbox,VerifiedIntent
from super_agent.first_module import PlanningIntake
from super_agent.task_asset_requests import TaskAssetRequests,AssetSourceBinding
from unittest.mock import Mock
class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        root=Path(self.tmp.name);fixture=test_attachment_event.EventTests();fixture.setUp();self.event=fixture.event;self.calls=0
        def download(ref,max_bytes):self.calls+=1;yield b'\x89PNG\r\n\x1a\nsynthetic'
        self.receiver=TaskReceiver(root,fixture.owner,download,clock=lambda:100);self.addCleanup(self.receiver.close)
    def request(self):
        q=self.receiver.q;q.request('r',task_id='t',source=self.receiver.source,media_type='image/png',max_bytes=64,expires=200)
        self.receiver.select_trusted_request('r')
    def test_explicit_task_and_duplicate(self):
        self.request();a=self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        b=self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(a,b);self.assertEqual(self.calls,1);self.assertEqual(a['state'],'quarantined')
    def test_unbound_and_disabled(self):
        for enabled in (False,True):
            with self.assertRaises(AssetError):self.receiver.receive_authenticated_sdk(self.event,enabled=enabled)
        self.assertEqual(self.calls,0)
    def test_changed_event_cannot_fill_twice(self):
        self.request();self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.event['event']['message']['message_id']='other'
        with self.assertRaises(Exception):self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(self.calls,1)
    def test_uncertain_download_not_retried(self):
        self.request()
        def fail(*a,**k):self.calls+=1;raise OSError('synthetic')
        self.receiver.download=fail
        with self.assertRaises(OSError):self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        with self.assertRaises(AssetError):self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(self.calls,1)
    def reopen(self):
        old=self.receiver
        root=Path(self.tmp.name)
        old.close()
        self.receiver=TaskReceiver(root,old.owner,old.download,clock=lambda:100)
        self.addCleanup(self.receiver.close)
    def next_request(self):
        self.receiver.q.request('next',task_id='next-task',source=self.receiver.source,media_type='image/png',max_bytes=64,expires=200)
    def test_restart_deduplicates(self):
        self.request();a=self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.reopen()
        self.assertEqual(a,self.receiver.receive_authenticated_sdk(self.event,enabled=True))
        self.assertEqual(self.calls,1)
    def test_restart_uncertain_attempt_blocks_switch(self):
        self.request()
        def fail(*a,**k):self.calls+=1;raise OSError('synthetic')
        self.receiver.download=fail
        with self.assertRaises(OSError):self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.reopen();self.next_request();self.receiver.q.cancel('r')
        with self.assertRaises(AssetError):self.receiver.select_trusted_request('next')
        self.assertEqual(self.calls,1)
    def test_cancel_without_download_allows_switch(self):
        self.request();self.next_request()
        with self.assertRaises(AssetError):self.receiver.select_trusted_request('next')
        self.receiver.q.cancel('r');self.receiver.select_trusted_request('next')
        a=self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(a['request_id'],'next')
    def test_completed_request_allows_switch_not_reassignment(self):
        self.request();self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.next_request();self.receiver.select_trusted_request('next')
        with self.assertRaises(AssetError):self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(self.calls,1)
    def test_real_task_registration(self):
        root=Path(self.tmp.name);command=Source('tenant','hermes','chat2','user2')
        inbox=CommandInbox(root/'inbox',verifier=Mock(verify=lambda x:x),allowed_sources=[command]);self.addCleanup(inbox.close)
        intake=PlanningIntake(root/'intake',allowed_sources=[command]);self.addCleanup(intake.close)
        intent=inbox.receive(VerifiedIntent(command,'msg','原话不变'))
        inbox.dispatch(intent.command_id,intake,enabled=True)
        bridge=TaskAssetRequests(intake,self.receiver.q,bindings=[AssetSourceBinding(command,self.receiver.source)])
        task=bridge.register(intent.command_id,request_id='r',attachment_source=self.receiver.source,media_type='image/png',max_bytes=64,expires=200,enabled=True)
        self.receiver.select_trusted_request('r');self.receiver.receive_authenticated_sdk(self.event,enabled=True)
        self.assertEqual(intake.get(intent.command_id).task_id,task)
        self.assertEqual(intake.get(intent.command_id).intent.text,'原话不变')
if __name__=='__main__':unittest.main()
