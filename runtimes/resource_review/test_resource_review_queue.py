import json, sqlite3, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from super_agent.knowledge import AccessContext,Scope
from resource_review_queue import pending_reviews,review_target

class QueueTest(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
  self.ctx=AccessContext('owner-local','installation-owner',frozenset([Scope('project','super-agent')]))
  self.scope=Scope('project','super-agent')
  db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
  db.execute('CREATE TABLE resource_analysis_runs(candidate_id,status,result)')
  self.item=dict(id='a'*64,state='pending',repository='a/b',revision='b'*40,summary='summary',category='tool',license_id='MIT')
  self.cat=SimpleNamespace(db=db,get=lambda *a:dict(self.item),search=lambda *a,**kw:[dict(self.item)])
 def tearDown(self):self.cat.db.close();self.tmp.cleanup()
 def analysis(self,status='completed',**kw):
  value=dict(response='analysis',can_do='用途',advantages='优点');value.update(kw)
  self.cat.db.execute('INSERT INTO resource_analysis_runs VALUES (?,?,?)',('a'*64,status,json.dumps(value)))
 def test_ready(self):
  self.analysis();items=pending_reviews(self.cat,self.ctx,self.scope,self.root)
  self.assertEqual(len(items),1);self.assertEqual(items[0]['directory'],str(self.root/('a'*64)))
 def test_existing_unknown_not_retried(self):
  self.analysis();(self.root/('a'*64)).mkdir();self.assertEqual(pending_reviews(self.cat,self.ctx,self.scope,self.root),[])
 def test_incomplete(self):
  self.analysis(status='running');self.assertEqual(pending_reviews(self.cat,self.ctx,self.scope,self.root),[])
 def test_bad_short(self):
  self.analysis(can_do='x'*101);self.assertEqual(pending_reviews(self.cat,self.ctx,self.scope,self.root),[])
 def test_decided_excluded(self):
  self.analysis();self.item['state']='deferred'
  self.assertEqual(pending_reviews(self.cat,self.ctx,self.scope,self.root),[])
 def test_invalid_id(self):
  with self.assertRaises(ValueError):review_target(self.cat,self.ctx,self.scope,'../x',self.root)
 def test_limit(self):
  with self.assertRaises(ValueError):pending_reviews(self.cat,self.ctx,self.scope,self.root,limit=11)
