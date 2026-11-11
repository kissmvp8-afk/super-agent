import json,subprocess,tempfile,unittest
from unittest.mock import Mock
from super_agent.resource_analysis import analyze
from super_agent.resource_catalog import ResourceCatalog
from super_agent.knowledge import AccessContext,Scope
class AnalysisTests(unittest.TestCase):
    def setUp(self):
        self.c=ResourceCatalog(':memory:');self.s=Scope('project','p');self.x=AccessContext('t','a',frozenset([self.s]))
        self.i=self.c.propose(self.x,self.s,repository='a/b',revision='a'*40,summary='private-context-not-for-model',category='x')
    def tearDown(self):self.c.close()
    def call(self,ex):return analyze(self.c,self.x,self.s,self.i['id'],binary='/path/agy',cwd='/empty',execute=ex)
    def test_success_keeps_pending_no_model_override(self):
        ex=Mock(return_value=subprocess.CompletedProcess([],0,json.dumps({'status':'SUCCESS','structured_output':{'response':'待核查','can_do':'用于命令行开发辅助','advantages':'开源，便于检查'}}),''))
        self.assertEqual(self.call(ex)['status'],'completed');argv=ex.call_args.args[0]
        self.assertNotIn('--model',argv);self.assertNotIn('--effort',argv);self.assertNotIn('private-context-not-for-model',' '.join(argv))
        self.assertEqual(self.c.get(self.x,self.s,self.i['id'])['state'],'pending')
        self.assertEqual(self.call(ex)['status'],'already_attempted');self.assertEqual(ex.call_count,1)
    def test_timeout_does_not_retry(self):
        ex=Mock(side_effect=subprocess.TimeoutExpired([],110));self.assertEqual(self.call(ex)['status'],'uncertain')
        self.assertEqual(self.call(ex)['status'],'already_attempted');self.assertEqual(ex.call_count,1)
    def test_permission_or_non_success_is_not_success(self):
        ex=Mock(return_value=subprocess.CompletedProcess([],0,'{"status":"WAITING","response":""}',''))
        self.assertEqual(self.call(ex)['status'],'failed')
    def test_future_cards_require_grounded_short_fields(self):
        ex=Mock(return_value=subprocess.CompletedProcess([],0,json.dumps({'status':'SUCCESS','structured_output':{'response':'full','can_do':'x'*101,'advantages':'ok'}}),''))
        self.assertEqual(self.call(ex)['status'],'failed')
    def test_old_free_text_does_not_silently_become_new_card(self):
        ex=Mock(return_value=subprocess.CompletedProcess([],0,json.dumps({'status':'SUCCESS','response':'long unstructured answer'}),''))
        self.assertEqual(self.call(ex)['status'],'failed')
