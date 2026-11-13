from tests.historical_planning_fixture import historical_workbench
"""Synthetic integration only: own modules + stdlib loopback HTTP.

No third-party source is imported or executed. Signing keys and hub identities
are fixtures. The fake hub is not proof of Lark/CLI/platform authentication.
"""
from copy import deepcopy
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from urllib.parse import urlsplit

from super_agent.command_inbox import CommandError, Source
from super_agent.first_module import PlanningError
from super_agent.hub_worker_http import HubWorkerHTTP
from super_agent.knowledge import Scope
from super_agent.lark_command_events import LarkHTTPVerifier, WebhookRequest
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_hub_worker import HubJobAnswers, PlanningHubWorker
from super_agent.planning_workbench import LocalPlanningWorkbench
from tools.simulate_owner_planning import SyntheticHub, SyntheticOwnerConfig


class LoopbackHubFixture:
    """Test-only work/result HTTP; card capabilities never exposed as routes.

    ThreadingHTTPServer uses a handler thread per request. This fixture sends
    requests sequentially; tests mutate state only between completed requests.
    It does not test concurrent hub requests. No SDK, real token or platform.
    """
    def __init__(self, owner):
        self.hub = SyntheticHub(SyntheticOwnerConfig(owner, owner.actor_id))
        self.jobs = []
        self.runs = {}
        self.receipts = []
        self.calls = []
        self.drop_result = False
        self.drop_work = False
        fixture = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def reply(self, status, body):
                encoded = json.dumps(body).encode()
                self.send_response(status)
                self.send_header('Content-Length', str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)
            def lose_response(self):
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                self.connection.close()
            def do_GET(self):
                fixture.calls.append(('GET', self.path))
                if self.headers.get('Authorization') != 'Bearer synthetic-worker':
                    return self.reply(403, {'error':'synthetic forbidden'})
                if urlsplit(self.path).path != '/v1/work':
                    return self.reply(404, {})
                job = fixture.jobs.pop(0) if fixture.jobs else None
                if fixture.drop_work:
                    return self.lose_response()
                self.reply(200, {'job':job, 'cancel':[]})
            def do_POST(self):
                fixture.calls.append(('POST', self.path))
                parts = self.path.split('/')
                if len(parts) != 5 or parts[1:3] != ['v1','runs'] or parts[4] != 'result':
                    return self.reply(404, {})
                run = int(parts[3])
                if run not in fixture.runs or self.headers.get('Authorization') != 'Bearer synthetic-run-'+str(run):
                    return self.reply(403, {})
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                fixture.receipts.append((run, deepcopy(body)))
                for ask in body.get('ask', []):
                    card = fixture.hub.add_ask(fixture.hub.worker_session, ask)
                    fixture.hub.delivered(fixture.hub.channel_session, card, 1, 'om_card_'+str(card))
                if fixture.drop_result:
                    return self.lose_response()
                self.reply(200, {'rejected':[]})
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = 'http://127.0.0.1:'+str(self.server.server_port)
    def close(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()
    def enqueue(self, task_id, answers=None):
        run = len(self.runs)+1
        job = {'run':run, 'token':'synthetic-run-'+str(run), 'rule':{'name':'planner'},
               'context':{'events':[{'id':'event-'+str(run),'sourceName':'Synthetic lab','summary':'','detail':'','link':'','receivedAt':'2026-11-05T00:00:00Z','subject':task_id,'source':'lab',
                                    'type':'card.answered' if answers else 'planning.start'}],
                          'answers':deepcopy(answers or [])}}
        self.runs[run] = job
        self.jobs.append(job)
        return run
    def click(self, card=1, **changes):
        values = {'by':self.hub.config.hub_owner_open_id, 'ref':'om_card_'+str(card), 'choice':0}
        values.update(changes)
        return self.hub.answer(self.hub.channel_session, card, **values)
    def answer_context(self, card=1):
        return self.hub.context_answer(self.hub.worker_session, card)


class LocalPlanningE2ETests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)/'workbench.db'
        self.owner = Source('synthetic-tenant','cli_synthetic','oc_owner','ou_owner')
        self.scope = Scope('project','synthetic-project')
        self.verifier = LarkHTTPVerifier(app_id=self.owner.app_id,tenant_key=self.owner.tenant_id,
            encrypt_key='synthetic-encrypt', verification_token='synthetic-verification',
            bot_open_id='ou_bot',clock=lambda:1700000000)
        self.fake = LoopbackHubFixture(self.owner)
        from tests.run_control import authorize   # the hub lease needs a RUN authorization in force
        self.control = Path(self.temp.name)/'control'
        authorize(self.control,['seeded-by-a-historical-claim'],[self.owner])
        self.open()
    def open(self):
        self.source = HubJobAnswers()
        specs = [DecisionRequirement('os',self.scope,'目标系统？',('Windows','Linux')),
                 DecisionRequirement('runtime',self.scope,'运行方式？',('本地','服务'))]
        self.w = LocalPlanningWorkbench(self.path,owner=self.owner,command_verifier=self.verifier,
            hub_answers=self.source,requirements=specs,askable_keys=['os','runtime'],
            decision_options={'os':{0,1},'runtime':{0,1}},control_dir=self.control,run_protocol=True)
        self.client = HubWorkerHTTP(self.fake.url,worker_token='synthetic-worker',enabled=True,timeout=2)
        self.worker = PlanningHubWorker(self.w,self.client,self.source,rule_name='planner',source_name='lab',
                                       initial_event_types=('planning.start',),enabled=True)
    def tearDown(self):
        self.w.close(); self.fake.close(); self.temp.cleanup()
    def request(self, message='om_command', actor='ou_owner'):
        event = {'schema':'2.0','header':{'app_id':self.owner.app_id,'tenant_key':self.owner.tenant_id,
                 'event_type':'im.message.receive_v1','event_id':'evt-'+message,'token':'synthetic-verification'},
                 'event':{'sender':{'sender_type':'user','tenant_key':self.owner.tenant_id,'sender_id':{'open_id':actor}},
                          'message':{'message_id':message,'chat_id':self.owner.conversation_id,'chat_type':'p2p',
                                     'message_type':'text','content':json.dumps({'text':'  开发本地 Agent\n保留原文 🚀  '})}}}
        raw = json.dumps(event,ensure_ascii=False).encode()
        signature = hashlib.sha256(b'1700000000nonce' + b'synthetic-encrypt' + raw).hexdigest()
        return WebhookRequest(raw, {'X-Lark-Request-Timestamp':'1700000000',
            'X-Lark-Request-Nonce':'nonce','X-Lark-Signature':signature})
    def start(self, message='om_command'):
        return historical_workbench(self.w,self.request(message),claim_id='plan-'+message)
    def seed_os(self):
        return self.w.knowledge.add(self.w.context,self.scope,kind='decision',title='os',content='Windows',
                                    source='synthetic owner decision #1',status='confirmed')
    def question(self):
        self.task = self.start(); self.seed_os()
        self.fake.enqueue(self.task.task_id)
        return self.worker.step(claim_id='question')
    def answer(self):
        self.fake.click()
        self.fake.enqueue(self.task.task_id,[self.fake.answer_context()])
        return self.worker.step(claim_id='answer')
    def count(self, table):
        return self.w.gate.db.execute('SELECT count(*) FROM '+table).fetchone()[0]

    def test_signed_command_existing_evidence_http_question_answer_restart(self):
        result = self.question()
        self.assertEqual(result['decision_key'],'runtime')
        resolved = self.w.prepare_question(self.task.intent.command_id,'os')
        self.assertEqual(resolved['status'],'resolved')
        self.assertEqual(resolved['references'][0]['source'],'synthetic owner decision #1')
        self.assertEqual(len(self.fake.hub.cards),1)
        self.assertIn('事项：runtime',self.fake.hub.cards[1]['ask']['text'])
        command, task = self.task.intent.command_id, self.task.task_id
        self.w.close(); self.open()
        self.assertEqual(self.start().task_id,task)
        self.assertEqual(self.count('command_intents'),1)
        self.assertEqual(len(self.w.intake.audit(command)),2)
        self.assertEqual(self.w.prepare_question(command,'runtime')['status'],'awaiting_hub_answer')
        result = self.answer()
        self.assertEqual(result['resume']['status'],'decision_recorded')
        self.assertEqual(result['resume']['intent_text'],'  开发本地 Agent\n保留原文 🚀  ')
        self.assertFalse(result['execution_verified'])
        self.assertEqual(self.source._items,{})
        self.w.close(); self.open()
        self.assertEqual(self.w.prepare_question(command,'runtime')['value'],'本地')
        self.assertEqual(self.count('planning_answers'),1)
        self.assertEqual(len(self.fake.receipts),2)
        self.assertEqual(self.w.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0],'claimed')

    def test_invalid_signature_and_signed_wrong_owner_have_no_effect(self):
        request = self.request(); request.headers['X-Lark-Signature']='0'*64
        for bad in (request,self.request(actor='ou_other')):
            with self.assertRaises(CommandError): self.w.receive_and_start(bad,claim_id='invalid')
        self.assertEqual(self.count('command_intents'),0)
        self.assertEqual(self.count('planning_intake'),0)
        self.assertEqual(self.fake.calls,[])

    def test_wrong_hub_worker_credential_cannot_prepare_or_receive_card(self):
        self.task=self.start(); self.fake.enqueue(self.task.task_id)
        self.worker.client=HubWorkerHTTP(self.fake.url,worker_token='wrong',enabled=True)
        with self.assertRaises(PlanningError):self.worker.step(claim_id='unauthorized')
        self.assertEqual(self.count('planning_questions'),0)
        self.assertEqual(self.fake.hub.cards,{})
        self.assertEqual(len(self.fake.jobs),1)

    def test_wrong_owner_ref_and_command_bot_cannot_supply_answer(self):
        self.question()
        for changes in ({'by':'ou_other'},{'ref':'wrong'}):
            with self.assertRaises(PlanningError):self.fake.click(**changes)
        with self.assertRaises(PlanningError):
            self.w.resume_from_hub(self.task.intent.command_id,'runtime',self.request())
        self.assertEqual(self.count('planning_answers'),0)
        self.assertEqual(len(self.w.knowledge.list_entries(self.w.context,self.scope)),1)
        self.assertEqual(self.answer()['resume']['status'],'decision_recorded')

    def test_lost_question_response_is_not_resent_after_restart(self):
        self.fake.drop_result=True
        with self.assertRaises(PlanningError):self.question()
        self.assertEqual(len(self.fake.hub.cards),1)
        self.assertEqual(len(self.fake.receipts),1)
        self.w.close(); self.open()
        calls=len(self.fake.calls)
        with self.assertRaises(PlanningError):self.worker.step(claim_id='retry')
        self.assertEqual(len(self.fake.calls),calls)
        self.assertEqual(self.w.gate.db.execute('SELECT state FROM planning_hub_runs').fetchone()[0],'uncertain')

    def test_lost_answer_receipt_keeps_knowledge_and_handoff_no_reexecution(self):
        self.question(); self.fake.drop_result=True
        with self.assertRaises(PlanningError):self.answer()
        self.assertEqual(self.count('planning_answers'),1)
        self.assertEqual(self.w.prepare_question(self.task.intent.command_id,'runtime')['value'],'本地')
        self.w.close(); self.open()
        calls=len(self.fake.calls)
        with self.assertRaises(PlanningError):self.worker.step(claim_id='retry')
        with self.assertRaises(PlanningError):
            self.w.answers.claim_resume(self.task.intent.command_id,'runtime',context=self.w.context)
        self.assertEqual(len(self.fake.calls),calls)
        self.assertEqual(self.count('planning_answers'),1)

    def test_lost_work_response_preserves_unknown_lease_without_resending(self):
        self.task=self.start(); self.fake.enqueue(self.task.task_id); self.fake.drop_work=True
        with self.assertRaises(PlanningError):self.worker.step(claim_id='lease')
        self.assertEqual(self.fake.jobs,[])
        self.assertEqual(self.count('planning_questions'),0)
        self.w.close(); self.open()
        with self.assertRaises(PlanningError):self.worker.step(claim_id='retry')
        self.assertEqual(len(self.fake.calls),1)

    def test_duplicate_click_and_new_answer_task_do_not_repeat_decision(self):
        self.question(); self.answer()
        self.assertFalse(self.fake.click(choice=1)['changed'])
        self.fake.enqueue(self.task.task_id,[self.fake.answer_context()])
        with self.assertRaises(PlanningError):self.worker.step(claim_id='duplicate-answer')
        self.assertEqual(self.count('planning_answers'),1)
        self.assertEqual(len(self.fake.receipts),2)
        self.assertEqual(self.w.prepare_question(self.task.intent.command_id,'runtime')['value'],'本地')

    def test_transaction_failure_rolls_back_answer_and_does_not_poll_other_task(self):
        self.question(); other=self.start('om_other')
        self.fake.click(); self.fake.enqueue(self.task.task_id,[self.fake.answer_context()])
        self.fake.enqueue(other.task_id)
        self.w.gate.db.execute("CREATE TEMP TRIGGER fail_resume BEFORE UPDATE ON planning_answers BEGIN SELECT RAISE(ABORT,'synthetic'); END")
        with self.assertRaises(PlanningError):self.worker.step(claim_id='answer')
        self.assertEqual(self.count('planning_answers'),0)
        self.assertEqual(len(self.w.knowledge.list_entries(self.w.context,self.scope)),1)
        self.assertEqual(len(self.fake.receipts),1)
        self.assertEqual(self.source._items,{})
        with self.assertRaises(PlanningError):self.worker.step(claim_id='other-task')
        self.assertEqual(len(self.fake.jobs),1)
        self.assertEqual(self.w.intake.get(other.intent.command_id).state,'planning_claimed')

    def test_all_known_decisions_need_no_http_question(self):
        task=self.start(); self.seed_os()
        self.w.knowledge.add(self.w.context,self.scope,kind='decision',title='runtime',content='本地',
                             source='synthetic owner decision #2',status='confirmed')
        for key in ['os','runtime']:
            packet=self.w.prepare_question(task.intent.command_id,key)
            self.assertEqual(packet['status'],'resolved')
            self.assertTrue(packet['references'])
        self.assertEqual(self.count('planning_questions'),0)
        self.assertEqual(self.fake.calls,[])
        # This proves local no-question resolution, not an automatic plan/run.

    def test_free_text_stays_draft_after_real_http_transport(self):
        self.question()
        self.fake.click(choice=None,text='  想先讨论部署条件  ')
        self.fake.enqueue(self.task.task_id,[self.fake.answer_context()])
        result=self.worker.step(claim_id='free-text')
        self.assertEqual(result['resume']['status'],'needs_interpretation')
        entries=self.w.knowledge.list_entries(self.w.context,self.scope)
        draft=next(e for e in entries if e['status']=='draft')
        self.assertEqual(draft['status'],'draft')
        self.assertEqual(draft['content'],'想先讨论部署条件')
        self.assertFalse(any(e['title']=='runtime' and e['status']=='confirmed' for e in entries))
        pending=self.w.prepare_question(self.task.intent.command_id,'runtime')
        self.assertEqual(pending['status'],'awaiting_hub_answer')
        self.assertNotEqual(pending['status'],'resolved')
        self.assertFalse(result['execution_verified'])

    def test_knowledge_change_after_ask_rejects_stale_answer(self):
        self.question(); self.fake.click()
        self.w.knowledge.add(self.w.context,self.scope,kind='decision',title='runtime',content='服务',
                             source='synthetic later decision',status='confirmed')
        self.fake.enqueue(self.task.task_id,[self.fake.answer_context()])
        with self.assertRaises(PlanningError):self.worker.step(claim_id='stale')
        self.assertEqual(self.count('planning_answers'),0)
        self.assertEqual(self.w.prepare_question(self.task.intent.command_id,'runtime')['value'],'服务')
        self.assertEqual(len(self.fake.receipts),1)
