import tempfile,unittest,sqlite3
from pathlib import Path
from super_agent.resource_catalog import ResourceCatalog
from super_agent.resource_collector import ResourceCollector,backup_catalog
from super_agent.knowledge import Scope,AccessContext

class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
        self.catalog=ResourceCatalog(self.root/'db');self.addCleanup(self.catalog.close)
        self.collector=ResourceCollector(self.catalog);self.scope=Scope('project','p');self.context=AccessContext('t','a',frozenset([self.scope]))
        self.metadata={'id':123,'repository_full_name':'example/repo','visibility':'public'}
    def ingest(self):return self.collector.ingest(self.context,self.scope,metadata=self.metadata,commit={'sha':'a'*40},category='tool',summary='Observed candidate')
    def test_ingest_pending_and_id_recorded(self):
        self.assertEqual(self.ingest()['state'],'pending')
        self.assertEqual(self.catalog.db.execute('SELECT repository_id FROM resource_observations').fetchone()[0],'123')
        self.assertEqual(self.catalog.search(self.context,self.scope),[])
    def test_private_refused(self):
        self.metadata['visibility']='private'
        with self.assertRaises(ValueError):self.ingest()
    def test_repeated_observation_idempotent(self):
        self.ingest();self.ingest()
        self.assertEqual(self.catalog.db.execute('SELECT count(*) FROM resource_observations').fetchone()[0],1)
    def test_snapshot_restores_data(self):
        self.ingest();backup=self.root/'backup.sqlite';backup_catalog(self.catalog,backup)
        restored=ResourceCatalog(backup)
        try:self.assertEqual(len(restored.search(self.context,self.scope,state='pending')),1)
        finally:restored.close()
        with self.assertRaises(FileExistsError):backup_catalog(self.catalog,backup)
