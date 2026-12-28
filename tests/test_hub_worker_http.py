import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from super_agent.autoloop import AdapterError, TransportOutcomeUnknown
from super_agent.autoloop_http import HTTPRejected
from super_agent.hub_worker_http import HubWorkerHTTP


class WorkerHTTPTests(unittest.TestCase):
    def setUp(self):
        test=self
        self.calls=[]; self.status=200; self.delay=0; self.raw=None
        self.response={'job':None,'cancel':[]}
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):self.respond()
            def do_POST(self):self.respond()
            def respond(self):
                content=self.rfile.read(int(self.headers.get('Content-Length','0')))
                test.calls.append((self.command,self.path,self.headers.get('Authorization'),content))
                time.sleep(test.delay)
                self.send_response(test.status)
                if test.status==302:self.send_header('Location','http://127.0.0.1:1/never-follow')
                self.end_headers()
                payload=test.raw if test.raw is not None else json.dumps(test.response).encode()
                try:self.wfile.write(payload)
                except (BrokenPipeError,ConnectionResetError):pass
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True); self.thread.start()
        self.url=f'http://127.0.0.1:{self.server.server_port}'
        self.client=HubWorkerHTTP(self.url,worker_token='synthetic-worker-token',enabled=True,timeout=2)
    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.thread.join()
    def test_real_loopback_get_query_and_authorization(self):
        self.assertEqual(self.client.work(claim='claim + 中文',running=[2,3],capacity=False),self.response)
        method,path,auth,body=self.calls[0]
        self.assertEqual(method,'GET');self.assertEqual(auth,'Bearer synthetic-worker-token');self.assertEqual(body,b'')
        self.assertEqual(parse_qs(urlsplit(path).query)['claim'],['claim + 中文'])
        self.assertEqual(parse_qs(urlsplit(path).query)['capacity'],['0'])
    def test_run_token_not_worker_token_for_result(self):
        self.response={'rejected':[]}
        body={'outcome':'done','summary':'本轮结束'}
        self.assertEqual(self.client.result(3,'synthetic-run-token',body),self.response)
        self.assertEqual(self.calls[0][1],'/v1/runs/3/result')
        self.assertEqual(self.calls[0][2],'Bearer synthetic-run-token')
        self.assertEqual(json.loads(self.calls[0][3]),body)
    def test_disabled_and_missing_token_do_not_send(self):
        for client in (HubWorkerHTTP(self.url,worker_token='key'),HubWorkerHTTP(self.url,enabled=True)):
            with self.assertRaises(AdapterError):client.work(claim='c')
        self.assertEqual(self.calls,[])
    def test_non_loopback_urls_rejected(self):
        for url in ('https://example.com','http://192.168.1.2','http://user:pass@127.0.0.1','http://127.0.0.1/path','http://127.0.0.1?x=1'):
            with self.assertRaises(AdapterError):HubWorkerHTTP(url)
    def test_redirect_not_followed(self):
        self.status=302
        with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
        self.assertEqual(len(self.calls),1)
    def test_403_is_redacted_rejection_no_retry(self):
        self.status=403;self.raw=b'synthetic-secret-body'
        with self.assertRaises(HTTPRejected) as caught:self.client.work(claim='c')
        self.assertEqual(caught.exception.status,403)
        self.assertNotIn('secret',str(caught.exception));self.assertEqual(len(self.calls),1)
    def test_500_is_unknown_no_retry(self):
        self.status=500
        with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
        self.assertEqual(len(self.calls),1)
    def test_http_error_without_fp_keeps_rejection_vs_unknown(self):
        for status, expected in ((403, HTTPRejected), (503, TransportOutcomeUnknown)):
            opener=Mock(open=Mock(side_effect=HTTPError(self.url, status, 'secret', {}, None)))
            client=HubWorkerHTTP(self.url, worker_token='synthetic-key', enabled=True, opener=opener)
            with self.assertRaises(expected): client.work(claim='c')
            self.assertEqual(opener.open.call_count, 1)
    def test_timeout_is_unknown_no_retry(self):
        self.delay=.1
        client=HubWorkerHTTP(self.url,worker_token='synthetic-key',enabled=True,timeout=.02)
        with self.assertRaises(TransportOutcomeUnknown):client.work(claim='c')
        self.assertEqual(len(self.calls),1)
    def test_malformed_duplicate_nonfinite_oversize_responses(self):
        for raw in (b'bad',b'{"job":null,"job":null,"cancel":[]}',b'{"job":NaN,"cancel":[]}',b'x'*1048577):
            self.raw=raw
            with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
    def test_invalid_work_envelope_is_uncertain(self):
        for response in ({'cancel':[]},{'job':None,'cancel':[True]},{'job':{'run':1,'token':'x'},'cancel':[]}):
            self.response=response
            with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
    def test_invalid_inputs_do_not_send(self):
        for args in ({'claim':[]},{'claim':'x','wait':True},{'claim':'x','running':[True]}, {'claim':'x','capacity':1}):
            with self.assertRaises(AdapterError):self.client.work(**args)
        with self.assertRaises(AdapterError):self.client.result(1,'x',{'outcome':'done','events':[]})
        self.assertEqual(self.calls,[])
    def test_result_duplicate_and_rejected_are_not_execution_evidence(self):
        self.response={'rejected':[{'reason':'not allowed'}],'duplicate':True}
        self.assertEqual(self.client.result(1,'x',{'outcome':'done'}),self.response)

    def test_unexpected_success_status_is_unknown_even_with_valid_ack(self):
        for status in (201,202,204,206):
            self.status=status;self.response={'rejected':[]}
            with self.assertRaises(TransportOutcomeUnknown):self.client.result(1,'x',{'outcome':'done'})
        self.assertEqual(len(self.calls),4)
    def test_exponent_overflow_is_rejected_recursively(self):
        payloads=[
          b'{"job":{"run":1,"token":"x","rule":{"name":"planner"},"context":{"events":[{"nested":{"n":1e999}}],"answers":[]}},"cancel":[]}',
          b'{"rejected":[{"reason":"x","card":1e999}]}',
        ]
        self.raw=payloads[0]
        with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
        self.raw=payloads[1]
        with self.assertRaises(TransportOutcomeUnknown):self.client.result(1,'x',{'outcome':'done'})
    def test_invalid_nested_structures_and_unicode_are_unknown(self):
        for rejected in ([None],[1],[{}],[{'reason':4}],[{'reason':'x','card':True}],[{'reason':'x','extra':1}]):
            self.response={'rejected':rejected}
            with self.assertRaises(TransportOutcomeUnknown):self.client.result(1,'x',{'outcome':'done'})
        self.raw=b'{"rejected":[{"reason":"\\ud800"}]}'
        with self.assertRaises(TransportOutcomeUnknown):self.client.result(1,'x',{'outcome':'done'})
        self.raw=None
        self.response={'job':{'run':1,'token':'x','rule':{'name':'planner'},'context':{'events':[None],'answers':[]}},'cancel':[]}
        with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')

    def test_full_documented_job_roundtrip_and_used_member_types(self):
        event=dict(id='e',source='lab',sourceName='测试',type='planning.start',subject='task',summary='',detail='',link='',receivedAt='2026-11-05T00:00:00Z',hops=0)
        answer=dict(card=1,title='问题',options=['一','二'],choice=0,text=None,about='q',by='owner',at='2026-11-05T00:00:00Z')
        job=dict(run=1,token='x',attempt=1,rule={'name':'planner','cwd':'/tmp'},agent={'id':'a','name':'a','use':'command','access':'read'},session=None,askFirst=[],
                 context={'events':[event],'answers':[answer],'timers':[],'waiting':[],'open':[],'decided':[]})
        self.response={'job':job,'cancel':[]}
        self.assertEqual(self.client.work(claim='c'),self.response)
        for field,value in [('summary',{}),('hops',True)]:
            original=event[field];event[field]=value
            with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
            event[field]=original
        answer['options']=[None]
        with self.assertRaises(TransportOutcomeUnknown):self.client.work(claim='c')
    def test_request_body_size_is_enforced_before_io(self):
        ask={'title':'问题','text':'🙂'*4000,'options':['一','二'],'key':'k','about':'q'}
        self.response={'rejected':[]}
        self.client.result(1,'x',{'outcome':'done','ask':[ask]})
        before=len(self.calls)
        with self.assertRaises(AdapterError):self.client.result(1,'x',{'outcome':'done','ask':[ask]*5})
        self.assertEqual(len(self.calls),before)
