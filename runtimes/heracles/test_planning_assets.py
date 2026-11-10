import json,sqlite3,tempfile,unittest
from pathlib import Path
from dataclasses import asdict
from unittest.mock import Mock
from attachment_event import Owner
import test_attachment_event
from task_receiver import TaskReceiver
from planning_assets import PlanningAssets,digest
from super_agent.command_inbox import Source,CommandInbox,VerifiedIntent
from super_agent.first_module import PlanningIntake
from super_agent.asset_quarantine import AssetError
class BridgeTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);root=Path(tmp.name)
        q=root/'q';q.mkdir(mode=0o700)
        self.command=Source('tenant','hermes','c2','u2')
        box=CommandInbox(root/'inbox',verifier=Mock(verify=lambda x:x),allowed_sources=[self.command]);self.addCleanup(box.close)
        self.intake=PlanningIntake(root/'intake',allowed_sources=[self.command]);self.addCleanup(self.intake.close)
        self.intent=box.receive(VerifiedIntent(self.command,'original','保持原话'));box.dispatch(self.intent.command_id,self.intake,enabled=True)
        self.task=self.intake.get(self.intent.command_id).task_id
        self.r=TaskReceiver(q,Owner('app','tenant','user','chat'),lambda *a,**k:iter([b'\x89PNG\r\n\x1a\nbytes']),clock=lambda:100);self.addCleanup(self.r.close)
        self.db=sqlite3.connect(':memory:');self.db.row_factory=sqlite3.Row;self.addCleanup(self.db.close)
        self.db.executescript('''CREATE TABLE planning_questions(id,task_id,ask_json,fingerprint);CREATE TABLE planning_answers(question_id,task_id,status,answer_json,card);CREATE TABLE planning_identity_bindings(id,question_id,state,payload_json);CREATE TABLE planning_identity_events(binding_id,app_id,hub_id,event_id);CREATE TABLE planning_identity_audit(binding_id,action);''')
        self.endpoint={'app_id':'athena','hub_id':'hub'}
        self.scope=dict(command_id=self.intent.command_id,request_id='r',task_id=self.task,media_type='image/png',max_bytes=64,expires=200)
        self.ask={'text':'请提供素材 asset-request:'+digest(self.scope),'options':['提供素材','暂不提供']}
        self.db.execute('INSERT INTO planning_questions VALUES (?,?,?,?)',('q',self.task,json.dumps(self.ask),'rev'))
        self.bridge=PlanningAssets(self.intake,self.r,self.db,command_source=self.command,athena_endpoint=self.endpoint,athena_operator='athena-user')
    def propose(self):
        return self.bridge.propose(command_id=self.intent.command_id,request_id='r',question_id='q',ask_digest=digest(self.ask),approved_choice=0,media_type='image/png',max_bytes=64,expires=200)
    def evidence(self,choice=0):
        answer={'choice':choice,'text':None,'by':'athena-user','options':self.ask['options'],'card':2}
        grant={'command_id':self.intent.command_id,'task_id':self.task,'question_id':'q','owner':asdict(self.command),'endpoint':self.endpoint,'operator_open_id':'athena-user','card':2,'revision':'rev'}
        self.db.execute('INSERT INTO planning_answers VALUES (?,?,?,?,?)',('q',self.task,'decision_recorded',json.dumps(answer),2))
        self.db.execute('INSERT INTO planning_identity_bindings VALUES (?,?,?,?)',('b','q','active',json.dumps(grant)))
        self.db.execute('INSERT INTO planning_identity_events VALUES (?,?,?,?)',('b','athena','hub','event'))
        self.db.execute('INSERT INTO planning_identity_audit VALUES (?,?)',('b','answer_consumed'));self.db.commit()
    def test_full_audited_metadata_chain(self):
        self.propose();self.evidence();self.bridge.select_from_authenticated_answer('r')
        f=test_attachment_event.EventTests();f.setUp();asset=self.r.receive_authenticated_sdk(f.event,enabled=True)
        receipt=self.bridge.quarantine_receipt(asset['asset_id'])
        self.assertEqual(receipt,self.bridge.quarantine_receipt(asset['asset_id']))
        self.assertEqual(receipt['task_id'],self.task);self.assertFalse(receipt['available_for_execution']);self.assertFalse(receipt['malware_scanned'])
    def test_question_task_changed_rejected(self):
        self.propose();self.evidence()
        self.db.execute("UPDATE planning_questions SET task_id='different'")
        with self.assertRaises(AssetError):self.bridge.select_from_authenticated_answer('r')
    def test_selection_commit_recovery(self):
        self.propose();self.evidence()
        original=self.r.select_trusted_request
        self.r.select_trusted_request=Mock(side_effect=OSError('interrupted'))
        with self.assertRaises(OSError):self.bridge.select_from_authenticated_answer('r')
        self.r.select_trusted_request=original
        self.assertEqual(self.bridge.select_from_authenticated_answer('r')['state'],'selected')
        self.assertEqual(self.r.db.execute('SELECT count(*) FROM asset_selections').fetchone()[0],1)
    def test_exact_controller_pending_selected_receipt(self):
        from task_assets_controller import advance_exact_request
        with self.assertRaises(AssetError):advance_exact_request(self.bridge,'missing')
        self.propose()
        self.assertEqual(advance_exact_request(self.bridge,'r')['state'],'awaiting_authenticated_answer')
        self.evidence()
        self.assertEqual(advance_exact_request(self.bridge,'r')['state'],'awaiting_attachment')
        f=test_attachment_event.EventTests();f.setUp()
        self.r.receive_authenticated_sdk(f.event,enabled=True)
        receipt=advance_exact_request(self.bridge,'r')
        self.assertEqual(receipt['state'],'quarantined')
        self.assertEqual(receipt,advance_exact_request(self.bridge,'r'))
    def test_no_callback_no_selection(self):
        self.propose()
        with self.assertRaises(AssetError):self.bridge.select_from_authenticated_answer('r')
        self.assertEqual(self.r.db.execute('SELECT count(*) FROM selected_asset_request').fetchone()[0],0)
    def test_decline_no_selection(self):
        self.propose();self.evidence(choice=1)
        with self.assertRaises(AssetError):self.bridge.select_from_authenticated_answer('r')
    def test_legacy_test_card_not_asset_scope(self):
        self.ask={'text':'是否继续测试','options':['继续','停止']}
        self.db.execute('UPDATE planning_questions SET ask_json=?',(json.dumps(self.ask),))
        with self.assertRaises(AssetError):self.propose()
    def test_revoked_binding_rejected(self):
        self.propose();self.evidence();self.db.execute("UPDATE planning_identity_bindings SET state='revoked'")
        with self.assertRaises(AssetError):self.bridge.select_from_authenticated_answer('r')
if __name__=='__main__':unittest.main()
