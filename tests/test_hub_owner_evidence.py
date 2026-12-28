"""Synthetic owner responses only. Does not run upstream source or a hub."""
from copy import deepcopy
import hashlib
import json
import unittest
from unittest.mock import Mock
from urllib.error import HTTPError

import test_planning_hub_reconciliation as fixtures
from super_agent.first_module import PlanningError
from super_agent.hub_owner_evidence import HubOwnerHTTP,OwnerTerminalVerifier,PINNED_COMMIT,_result_digest


class EvidenceTests(unittest.TestCase):
    setUp=fixtures.ReconciliationTests.setUp
    tearDown=fixtures.ReconciliationTests.tearDown
    job=fixtures.ReconciliationTests.job
    step=fixtures.ReconciliationTests.step
    uncertain=fixtures.ReconciliationTests.uncertain
    state=fixtures.ReconciliationTests.state

    def evidence(self):
        self.uncertain()
        task=self.task.task_id
        config={'rules':[{'name':'planner','when':{'source':'lab'},'parallel':2,'to':'agent'}],
                'agents':{'agent':{'worker':'worker'}}}
        claim={'id':1,'state':'claimed','claim':'claim-1','rule':'planner','lane':task,
               'rules_version':1,'agent':'agent','issued':3,'last_issued':None,'last_result':None,
               'last_answer':None,'finished_at':None}
        done=dict(claim,state='done',issued=None,last_issued=3,last_result=_result_digest(self.proof.result_body),
                  last_answer='[]',finished_at='2026-11-05T16:00:00Z')
        def change(table,key,row):return dict(table=table,key=str(key),row=row)
        def fact(seq,kind,changes):return dict(version=1,seq=seq,at=1000+seq,type=kind,changes=changes)
        self.facts=[fact(1,'rules',[change('config','rules',{'version':1,'value':config})]),
                    fact(2,'ingest',[change('events',1,{'id':1,'source':'lab','subject':task}),
                                     change('run_events','1:1',{'run_id':1,'event_id':1})]),
                    fact(3,'claimNext',[change('runs',1,claim)]),
                    fact(4,'finish',[change('runs',1,done)])]
        self.reader=Mock(read_why=lambda run:deepcopy(self.facts))
        self.verifier=OwnerTerminalVerifier(self.w,self.reader,rule_name='planner',source_name='lab',worker_name='worker',enabled=True)
        self.bridge.reconciliation_verifier=self.verifier

    def verify(self):return self.verifier.verify_terminal('claim-1')
    def last(self):return self.facts[-1]['changes'][-1]['row']

    def test_done_from_complete_why_reconciles_without_sending(self):
        self.evidence()
        proof=self.verify()
        self.assertEqual(proof.terminal,'done')
        self.assertEqual(proof.rejected,())
        result=self.bridge.reconcile(claim_id='claim-1',reference='claim-1')
        self.assertEqual(result['status'],'reconciled_done')
        self.assertEqual(len(self.client.receipts),1)

    def test_cancelled_receipt_is_terminal_without_claiming_local_result_accepted(self):
        self.evidence(); self.last()['state']='cancelled'; self.last()['last_result']='b'*64
        proof=self.verify()
        self.assertEqual(proof.terminal,'cancelled');self.assertIsNone(proof.result_body)

    def test_state_summary_and_partial_stream_are_not_why_evidence(self):
        self.evidence()
        for facts in ({'runs':[self.last()]},self.facts[-1:],self.facts[:-1],[]):
            original=self.facts;self.facts=facts
            with self.assertRaises(PlanningError):self.verify()
            self.facts=original

    def test_bindings_and_acceptance_fields_fail_closed(self):
        self.evidence(); original=deepcopy(self.facts)
        for field,value in [('id',True),('claim','wrong'),('rule','other'),('lane','other'),('rules_version',True),
                            ('state','claimed'),('state','unknown'),('state','queued'),('last_answer',None),
                            ('last_answer','[{"reason":"rejected"}]'),('last_result','bad'),('last_issued',True),
                            ('last_issued',99),('issued',3),('finished_at',None)]:
            with self.subTest(field=field,value=value):
                self.facts=deepcopy(original);self.last()[field]=value
                with self.assertRaises(PlanningError):self.verify()
        self.assertEqual(self.state(),'uncertain')

    def test_missing_claim_config_or_events_is_not_accepted(self):
        self.evidence(); original=deepcopy(self.facts)
        for index in (0,1,2):
            self.facts=deepcopy(original);self.facts.pop(index)
            with self.assertRaises(PlanningError):self.verify()

    def test_wrong_worker_source_event_subject_and_parallel_are_refused(self):
        self.evidence(); original=deepcopy(self.facts)
        for kind in ['worker','source','subject','parallel']:
            self.facts=deepcopy(original)
            config=self.facts[0]['changes'][0]['row']['value']
            if kind=='worker':config['agents']['agent']['worker']='other'
            if kind=='parallel':config['rules'][0]['parallel']=True
            if kind=='source':self.facts[1]['changes'][0]['row']['source']='other'
            if kind=='subject':self.facts[1]['changes'][0]['row']['subject']='other'
            with self.assertRaises(PlanningError):self.verify()

    def test_duplicate_out_of_order_invalid_facts_and_tombstones_refused(self):
        self.evidence(); original=deepcopy(self.facts)
        variants=[original+[original[-1]],list(reversed(original)),[dict(original[0],version=True)]+original[1:]]
        removed=deepcopy(original);removed[-1]['changes'][-1]['row']=None;variants.append(removed)
        for variant in variants:
            self.facts=variant
            with self.assertRaises(PlanningError):self.verify()

    def test_latest_nonterminal_overrides_earlier_terminal(self):
        self.evidence()
        latest=deepcopy(self.facts[-1]);latest['seq']=5;latest['type']='claimNext'
        latest['changes'][-1]['row'].update(state='claimed',issued=5)
        self.facts.append(latest)
        with self.assertRaises(PlanningError):self.verify()

    def test_cancelled_with_rejected_receipt_is_refused(self):
        self.evidence();self.last().update(state='cancelled',last_answer='[{}]')
        with self.assertRaises(PlanningError):self.verify()

    def test_raw_fact_reference_and_verifier_failure_cannot_unlock(self):
        self.evidence()
        with self.assertRaises(PlanningError):self.verifier.verify_terminal({'verified':True,'facts':self.facts})
        self.reader.read_why=Mock(side_effect=RuntimeError('private-owner-token'))
        with self.assertRaises(PlanningError) as error:self.verify()
        self.assertNotIn('private-owner-token',str(error.exception))

    def test_digest_matches_fixed_string_subset_and_rejects_general_numbers(self):
        body={'summary':'中文\n"\\😀','outcome':'done'}
        expected='{"outcome":"done","summary":"中文\\n\\"\\\\😀"}'
        self.assertEqual(_result_digest(body),hashlib.sha256(expected.encode()).hexdigest())
        for body in ({'outcome':'done','summary':1},{'outcome':'done','summary':'x','cost':1.0}):
            with self.assertRaises(ValueError):_result_digest(body)


    def test_cancellation_request_and_unbound_terminal_are_refused(self):
        self.evidence(); original=deepcopy(self.facts)
        for change in ({'state':'claimed','cancel_at':'2026-11-05T16:00:00Z'},
                       {'state':'cancelled','issued':3},
                       {'state':'cancelled','last_result':'invalid'},
                       {'state':'cancelled','claim':None}):
            self.facts=deepcopy(original);self.last().update(change)
            with self.assertRaises(PlanningError):self.verify()

    def test_claim_agent_must_match_terminal_agent(self):
        self.evidence();self.facts[2]['changes'][0]['row']['agent']='other'
        with self.assertRaises(PlanningError):self.verify()


    def test_read_deadline_releases_lock_and_late_result_cannot_reconcile(self):
        import threading,time
        self.evidence()
        release=threading.Event(); calls=[]
        facts=json.dumps(self.facts).encode()
        def opened(req,timeout):
            calls.append(req.full_url)
            if req.full_url.endswith('/healthz'):
                return Response(json.dumps({'ok':True,'commit':PINNED_COMMIT}).encode(),req.full_url)
            release.wait(5)
            return Response(facts,req.full_url)
        reader=HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic-owner',enabled=True,
                            opener=Mock(open=opened),deadline=.05)
        self.verifier.reader=reader
        try:
            start=time.monotonic()
            with self.assertRaises(PlanningError):
                self.bridge.reconcile(claim_id='claim-1',reference='claim-1')
            self.assertLess(time.monotonic()-start,.5)
            with self.bridge._exclusive_operation():pass
            with self.assertRaises(PlanningError):reader.read_why(1)
            self.assertEqual(len(calls),2)
            self.assertEqual(self.state(),'uncertain')
        finally:
            release.set();self.assertTrue(reader._flight.wait(2))
        self.assertEqual(self.state(),'uncertain')
        self.assertEqual(self.bridge.db.execute('SELECT COUNT(*) FROM planning_hub_reconciliations').fetchone()[0],0)


class Response:
    def __init__(self,value,url,status=200):self.value,self.url,self.status=value,url,status
    def __enter__(self):return self
    def __exit__(self,*args):pass
    def geturl(self):return self.url
    def read(self,n):return self.value[:n]


class OwnerHTTPTests(unittest.TestCase):
    def reader(self, why=b'[]', status=200, health=None):
        calls=[]
        def opened(req,timeout):
            calls.append(req)
            body=json.dumps(health or {'ok':True,'commit':PINNED_COMMIT}).encode() if req.full_url.endswith('/healthz') else why
            return Response(body,req.full_url,status)
        self.calls=calls
        return HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic-owner-token',enabled=True,opener=Mock(open=opened))

    def test_only_fixed_get_endpoints_and_no_body(self):
        self.assertEqual(self.reader().read_why(1),[])
        self.assertEqual([r.get_method() for r in self.calls],['GET','GET'])
        self.assertEqual([r.full_url for r in self.calls],['http://127.0.0.1:12345/healthz','http://127.0.0.1:12345/v1/runs/1/why'])
        self.assertTrue(all(r.data is None for r in self.calls))

    def test_http_errors_revision_mismatch_and_bad_data_are_not_absence_evidence(self):
        for status in (401,403,404,409,500):
            with self.assertRaises(PlanningError):self.reader(status=status).read_why(1)
        for raw in (b'{}',b'[{"seq":1,"seq":2}]',b'[NaN]',b'[',b' '*1048577):
            with self.assertRaises(PlanningError):self.reader(why=raw).read_why(1)
        with self.assertRaises(PlanningError):self.reader(health={'ok':True,'commit':'dev'}).read_why(1)

    def test_http_error_without_fp_in_get_is_planning_error(self):
        opener=Mock(open=Mock(side_effect=HTTPError('http://127.0.0.1:12345/healthz', 503, 'secret', {}, None)))
        reader=HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic-owner-token',enabled=True,opener=opener)
        with self.assertRaises(PlanningError):reader._get('/healthz')
        self.assertEqual(opener.open.call_count, 1)

    def test_disabled_and_invalid_run_never_send(self):
        opener=Mock()
        reader=HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic',opener=opener)
        with self.assertRaises(PlanningError):reader.read_why(1)
        opener.open.assert_not_called()
        for value in (True,0,-1,'1'):
            reader=self.reader()
            with self.assertRaises(Exception):reader.read_why(value)
            self.assertEqual(self.calls,[])


    def test_one_deadline_covers_both_sequential_requests(self):
        import time
        calls=[]
        def opened(req,timeout):
            calls.append(req.full_url);time.sleep(.04)
            body=json.dumps({'ok':True,'commit':PINNED_COMMIT}).encode() if req.full_url.endswith('/healthz') else b'[]'
            return Response(body,req.full_url)
        reader=HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic',enabled=True,
                            opener=Mock(open=opened),deadline=.06)
        start=time.monotonic()
        with self.assertRaises(PlanningError):reader.read_why(1)
        self.assertLess(time.monotonic()-start,.5)
        self.assertTrue(reader._flight.wait(2))
        self.assertEqual(len(calls),2)

    def test_deadline_parameters_are_bounded(self):
        for deadline in (0,-1,61,True,float('nan'),float('inf'),'10'):
            with self.assertRaises(PlanningError):
                HubOwnerHTTP('http://127.0.0.1:12345',deadline=deadline)


    def test_health_response_after_deadline_does_not_start_why_request(self):
        import threading
        release=threading.Event();calls=[]
        def opened(req,timeout):
            calls.append(req.full_url);release.wait(5)
            return Response(json.dumps({'ok':True,'commit':PINNED_COMMIT}).encode(),req.full_url)
        reader=HubOwnerHTTP('http://127.0.0.1:12345',owner_token='synthetic',enabled=True,
                            opener=Mock(open=opened),deadline=.03)
        try:
            with self.assertRaises(PlanningError):reader.read_why(1)
        finally:
            release.set();self.assertTrue(reader._flight.wait(2))
        self.assertEqual(len(calls),1)

    def test_health_expiry_checked_before_why_even_if_caller_has_not_observed_timeout(self):
        """The worker must enforce the deadline, not rely on caller scheduling."""
        import threading
        from unittest.mock import patch
        now = [100.0]
        calls = []
        def opened(req, timeout):
            calls.append(req.full_url)
            if req.full_url.endswith('/healthz'):
                now[0] = 101.0
                return Response(json.dumps({'ok': True, 'commit': PINNED_COMMIT}).encode(), req.full_url)
            return Response(b'[]', req.full_url)
        reader = HubOwnerHTTP('http://127.0.0.1:12345', owner_token='synthetic', enabled=True,
                              opener=Mock(open=opened), deadline=.5)
        # Simulate the caller not yet running to set its abandoned flag.
        class InlineThread:
            def __init__(self, *, target, **kwargs): self.target = target
            def start(self): self.target()
        with patch('super_agent.hub_owner_evidence.time.monotonic', side_effect=lambda: now[0]), \
                patch('super_agent.hub_owner_evidence.threading.Thread', InlineThread):
            with self.assertRaises(PlanningError):
                reader.read_why(1)
        self.assertEqual(len(calls), 1)

    def test_expired_worker_does_not_start_health_request(self):
        import threading
        from unittest.mock import patch
        reader = self.reader()
        with patch('super_agent.hub_owner_evidence.time.monotonic', return_value=100.5):
            with self.assertRaises(PlanningError):
                reader._read_why(1, threading.Event(), 100.5)
        self.assertEqual(self.calls, [])
