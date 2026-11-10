import json
import unittest
from unittest.mock import patch

from super_agent.action_preflight import PreflightError
from super_agent.github_search import PublicGitHubSearch


class Response:
    status=200
    def __init__(self, body): self.body=body;self.url=None
    def geturl(self): return self.url
    def read(self, limit): return self.body[:limit]
    def __enter__(self):return self
    def __exit__(self,*_):pass


class Transport:
    def __init__(self,response):self.response=response;self.calls=[]
    def open(self,request,**kwargs):
        self.calls.append((request,kwargs))
        if isinstance(self.response,Exception):raise self.response
        if self.response.url is None:self.response.url=request.full_url
        return self.response


class PublicSearchTests(unittest.TestCase):
    def setUp(self):
        self.repo={'id':1,'owner':{'login':'sqlite'},'name':'sqlite','full_name':'sqlite/sqlite',
                   'private':False,'html_url':'https://github.com/sqlite/sqlite'}
    def make(self,payload=None,**kwargs):
        if payload is None:payload={'total_count':1,'incomplete_results':False,'items':[self.repo]}
        response=Response(payload if type(payload) is bytes else json.dumps(payload).encode())
        transport=Transport(response)
        adapter=PublicGitHubSearch(allowed_queries=['sqlite'],opener=transport,enabled=True,clock=lambda:1000,**kwargs)
        return adapter,transport
    def test_one_fixed_get_without_credentials_or_payload(self):
        adapter,transport=self.make();evidence=adapter.search('sqlite')
        self.assertTrue(evidence.simulated)
        self.assertEqual(evidence.result_count,1)
        self.assertEqual(evidence.references[1],'https://github.com/sqlite/sqlite')
        req,opts=transport.calls[0]
        self.assertEqual(req.get_method(),'GET');self.assertIsNone(req.data)
        self.assertNotIn('Authorization',dict(req.header_items()))
        self.assertNotIn('Cookie',dict(req.header_items()))
        self.assertEqual(req.full_url,'https://api.github.com/search/repositories?q=sqlite+is%3Apublic&per_page=10&page=1')
        self.assertEqual(opts,{'timeout':10});self.assertEqual(len(transport.calls),1)
    def test_empty_search_retains_actual_request_reference(self):
        adapter,_=self.make({'total_count':0,'incomplete_results':False,'items':[]})
        evidence=adapter.search('sqlite')
        self.assertEqual(evidence.result_count,0);self.assertEqual(len(evidence.references),1)
    def test_disabled_or_unapproved_query_never_calls_transport(self):
        adapter,transport=self.make()
        with self.assertRaises(PreflightError):adapter.search('private customer project')
        adapter.enabled=False
        with self.assertRaises(PreflightError):adapter.search('sqlite')
        self.assertEqual(transport.calls,[])
    def test_default_transport_can_record_observed_branch_but_fixture_is_not_live_proof(self):
        _,transport=self.make()
        with patch('super_agent.github_search.build_opener',return_value=transport):
            adapter=PublicGitHubSearch(allowed_queries=['sqlite'],enabled=True,clock=lambda:1000)
            self.assertFalse(adapter.search('sqlite').simulated)
    def test_redirect_response_is_rejected(self):
        adapter,transport=self.make();transport.response.url='https://example.com/redirect'
        with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_failures_do_not_retry_or_leak_transport_detail(self):
        for error in (TimeoutError('sensitive detail'),ValueError('secret body')):
            adapter,transport=self.make();transport.response=error
            with self.assertRaisesRegex(PreflightError,'no successful evidence') as cm:adapter.search('sqlite')
            self.assertNotIn('sensitive',str(cm.exception));self.assertEqual(len(transport.calls),1)
    def test_status_failures_not_empty_results(self):
        for status in (301,401,403,404,429,500):
            adapter,transport=self.make();transport.response.status=status
            with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_incomplete_duplicate_or_malformed_json_rejected(self):
        for data in (b'{"total_count":0,"total_count":1}',b'not json',b'[]',
                     {'total_count':1,'incomplete_results':True,'items':[self.repo]},
                     {'total_count':1,'incomplete_results':False,'items':[]},
                     {'total_count':True,'incomplete_results':False,'items':[]}):
            adapter,_=self.make(data)
            with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_oversized_response_is_rejected(self):
        adapter,_=self.make(b' '*(PublicGitHubSearch.MAX_BYTES+1))
        with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_private_wrong_identity_or_wrong_host_rejected(self):
        for change in ({'private':True},{'html_url':'https://evil.test/sqlite/sqlite'},
                       {'full_name':'other/repo'},{'id':False},{'owner':{'login':'../evil'}}):
            repo=dict(self.repo,**change)
            adapter,_=self.make({'total_count':1,'incomplete_results':False,'items':[repo]})
            with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_duplicate_result_or_too_many_items_rejected(self):
        for items,total in (([self.repo,self.repo],2),([self.repo],0)):
            adapter,_=self.make({'total_count':total,'incomplete_results':False,'items':items})
            with self.assertRaises(PreflightError):adapter.search('sqlite')
    def test_configuration_rejects_secrets_unbounded_or_implicit_queries(self):
        for args in ({'allowed_queries':[]},{'allowed_queries':'sqlite'}, {'allowed_queries':['password=bad']},
                     {'allowed_queries':['sqlite'],'limit':100}, {'allowed_queries':['sqlite'],'timeout':float('nan')}):
            with self.assertRaises(ValueError):PublicGitHubSearch(**args)


if __name__=='__main__':unittest.main()
