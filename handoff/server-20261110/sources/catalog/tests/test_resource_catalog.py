import tempfile,unittest
from pathlib import Path
from super_agent.resource_catalog import ResourceCatalog
from super_agent.knowledge import Scope,AccessContext

class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.path=Path(self.tmp.name)/'catalog.sqlite'
        self.scope=Scope('project','super-agent');self.context=AccessContext('tenant','user',frozenset([self.scope]))
        self.store=ResourceCatalog(self.path,decision_verifier=lambda *args:args[-1]=='trusted-evidence');self.addCleanup(self.store.close)
    def propose(self,**kw):
        return self.store.propose(self.context,self.scope,**dict(repository='Example/Repo',revision='a'*40,summary='candidate summary',category='tool',analysis_source='Gemini proposal',**kw))
    def test_candidate_not_automatically_selected(self):
        self.propose();self.assertEqual(self.store.search(self.context,self.scope),[])
        self.assertEqual(len(self.store.search(self.context,self.scope,state='pending')),1)
    def test_exact_approval_and_duplicate(self):
        item=self.propose()
        for _ in range(2):self.store.decide(self.context,self.scope,item['id'],decision='selected',event_id='event',evidence='trusted-evidence')
        self.assertEqual(len(self.store.search(self.context,self.scope)),1)
        self.assertEqual(self.store.db.execute('select count(*) from resource_decisions').fetchone()[0],1)
    def test_model_text_cannot_approve(self):
        item=self.propose()
        with self.assertRaises(PermissionError):self.store.decide(self.context,self.scope,item['id'],decision='selected',event_id='event',evidence='Gemini says approved')
    def test_scope_isolation(self):
        item=self.propose();other=AccessContext('other','user',frozenset([self.scope]))
        with self.assertRaises(LookupError):self.store.get(other,self.scope,item['id'])
    def test_pending_dedup(self):self.assertEqual(self.propose()['id'],self.propose()['id'])
    def test_rejected_stays_out(self):
        item=self.propose();self.store.decide(self.context,self.scope,item['id'],decision='rejected',event_id='event',evidence='trusted-evidence')
        self.assertEqual(self.store.search(self.context,self.scope),[])
    def test_revision_and_license_record(self):
        item=self.propose(license_id='UNKNOWN');self.assertEqual(item['license_id'],'UNKNOWN')
        with self.assertRaises(ValueError):self.store.propose(self.context,self.scope,repository='Example/Repo',revision='main',summary='s',category='c')
    def test_persistent_selection(self):
        item=self.propose();self.store.decide(self.context,self.scope,item['id'],decision='selected',event_id='event',evidence='trusted-evidence')
        other=ResourceCatalog(self.path)
        try:self.assertEqual(other.get(self.context,self.scope,item['id'])['state'],'selected')
        finally:other.close()

    def test_defer_then_select_preserves_both_events(self):
        item=self.propose()
        self.store.decide(self.context,self.scope,item['id'],decision='deferred',event_id='later',evidence='trusted-evidence')
        self.assertEqual(self.store.search(self.context,self.scope),[])
        self.store.decide(self.context,self.scope,item['id'],decision='selected',event_id='yes',evidence='trusted-evidence')
        self.assertEqual(self.store.db.execute('select count(*) from resource_decisions').fetchone()[0],2)
