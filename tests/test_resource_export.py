import json,unittest
from super_agent.resource_catalog import ResourceCatalog
from super_agent.resource_collector import ResourceCollector
from super_agent.resource_export import approved_index
from super_agent.knowledge import AccessContext,Scope
class ExportTests(unittest.TestCase):
    def setUp(self):
        self.c=ResourceCatalog(':memory:',decision_verifier=lambda *args:True);self.s=Scope('project','p');self.x=AccessContext('t','owner',frozenset([self.s]))
        self.i=ResourceCollector(self.c).ingest(self.x,self.s,metadata={'id':1,'full_name':'a/b','visibility':'public'},commit={'sha':'a'*40},category='x',summary='Private owner context must not export')
    def tearDown(self):self.c.close()
    def test_pending_not_exported(self):self.assertEqual(approved_index(self.c,self.x,self.s)['count'],0)
    def test_selected_minimal_public_export(self):
        self.c.decide(self.x,self.s,self.i['id'],decision='selected',event_id='private-event',evidence={})
        first=approved_index(self.c,self.x,self.s);self.assertEqual(first,approved_index(self.c,self.x,self.s));self.assertEqual(first['count'],1)
        self.assertNotIn('Private owner',first['content']);self.assertNotIn('private-event',first['content']);self.assertEqual(json.loads(first['content'])['resources'][0]['license_id'],'UNKNOWN')
    def test_state_without_ledger_rejected(self):
        self.c.db.execute("UPDATE resource_candidates SET state='selected'");self.c.db.commit()
        with self.assertRaises(PermissionError):approved_index(self.c,self.x,self.s)
    def test_missing_public_evidence_rejected(self):
        self.c.decide(self.x,self.s,self.i['id'],decision='selected',event_id='e',evidence={})
        self.c.db.execute('DELETE FROM resource_observations');self.c.db.commit()
        with self.assertRaises(PermissionError):approved_index(self.c,self.x,self.s)
