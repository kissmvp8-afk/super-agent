import json,sqlite3,tempfile,unittest
from pathlib import Path
from resource_review_supervisor import classify
class SupervisorTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.p=Path(self.temp.name)/('a'*64);self.p.mkdir(mode=0o700)
 def tearDown(self):self.temp.cleanup()
 def ledger(self,phase='sent',send='delivered',answers=0):
  db=sqlite3.connect(self.p/'planning.db')
  db.executescript('CREATE TABLE athena_active_task(phase);CREATE TABLE planning_card_send_attempts(state);CREATE TABLE planning_answers(value);')
  db.execute('INSERT INTO athena_active_task VALUES (?)',(phase,));db.execute('INSERT INTO planning_card_send_attempts VALUES (?)',(send,))
  for _ in range(answers):db.execute('INSERT INTO planning_answers VALUES (1)')
  db.commit();db.close()
 def test_resume(self):
  self.ledger();self.assertEqual(classify(self.p,'pending'),'resume')
 def test_unknown_send_blocks(self):
  self.ledger(send='attempted');self.assertEqual(classify(self.p,'pending'),'blocked')
 def test_accepted_but_uncommitted_blocks(self):
  self.ledger(answers=1);self.assertEqual(classify(self.p,'pending'),'blocked')
 def test_empty_blocks(self):self.assertEqual(classify(self.p,'pending'),'blocked')
 def test_all_decisions_complete(self):
  for state in ('selected','rejected','deferred'):
   (self.p/'completion.json').write_text(json.dumps(dict(candidate_id=self.p.name,status='decision_recorded',resource_state=state)))
   self.assertEqual(classify(self.p,state),'done')
 def test_mismatch_blocks(self):
  (self.p/'completion.json').write_text(json.dumps(dict(candidate_id=self.p.name,status='decision_recorded',resource_state='selected')))
  self.assertEqual(classify(self.p,'pending'),'blocked')
