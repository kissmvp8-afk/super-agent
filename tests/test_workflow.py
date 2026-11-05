import tempfile, unittest
from pathlib import Path
from super_agent.workflow import Workflow, WorkflowError

class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.p=Path(self.tmp.name)/'db.sqlite'; self.w=Workflow(self.p);self.w.create('t','用户原话')
    def tearDown(self):self.w.close();self.tmp.cleanup()
    def test_review_binding_and_verbatim(self):
        sha='a'*40; self.w.submit_revision('t',sha)
        with self.assertRaises(WorkflowError):self.w.review('t','b'*40,'pass',b'ok','r1')
        self.w.review('t',sha,'pass','审核\r\n原文'.encode(),'r1')
        self.assertEqual(self.w.reviews('t')[0]['report'],'审核\r\n原文'.encode())
        self.assertEqual(self.w.task('t')['state'],'review_passed')
    def test_eight_rounds_and_no_ninth(self):
        for n in range(1,9):
            sha=f'{n:040x}';self.w.submit_revision('t',sha);r=self.w.review('t',sha,'changes_requested',b'bad',f'key{n}')
        self.assertEqual(r['state'],'awaiting_owner')
        with self.assertRaises(WorkflowError):self.w.submit_revision('t','f'*40)
        self.assertEqual(self.w.task('t')['review_count'],8)
    def test_repeated_receipt_is_idempotent_and_conflicts_fail(self):
        sha='a'*40;self.w.submit_revision('t',sha);self.w.review('t',sha,'changes_requested',b'bad','k')
        self.assertTrue(self.w.review('t',sha,'changes_requested',b'bad','k')['duplicate'])
        with self.assertRaises(WorkflowError):self.w.review('t',sha,'pass',b'good','k')
        self.assertEqual(self.w.task('t')['review_count'],1)
    def test_persist(self):
        self.w.close(); self.w=Workflow(self.p);self.assertEqual(self.w.task('t')['objective'],'用户原话')

class ConcurrentWorkflowTests(unittest.TestCase):
    def test_concurrent_distinct_receipts_only_one_wins(self):
        import threading
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'db';w=Workflow(path);w.create('job','test');sha='a'*40;w.submit_revision('job',sha);w.close()
            barrier=threading.Barrier(2); outcomes=[]
            def worker(key):
                local=Workflow(path)
                try:
                    barrier.wait()
                    try: outcomes.append(local.review('job',sha,'changes_requested',b'issue',key)['state'])
                    except WorkflowError: outcomes.append('refused')
                finally:local.close()
            threads=[threading.Thread(target=worker,args=(k,)) for k in ('a','b')]
            [t.start() for t in threads];[t.join() for t in threads]
            final=Workflow(path)
            try:self.assertCountEqual(outcomes,['needs_fix','refused']);self.assertEqual(final.task('job')['review_count'],1)
            finally:final.close()
    def test_event_failure_rolls_back_review(self):
        with tempfile.TemporaryDirectory() as d:
            w=Workflow(Path(d)/'db');w.create('job','test');sha='a'*40;w.submit_revision('job',sha)
            old=w._event
            def fail(*args):raise RuntimeError('simulated failure')
            w._event=fail
            try:
                with self.assertRaises(RuntimeError):w.review('job',sha,'pass',b'ok','k')
                self.assertEqual(w.task('job')['state'],'awaiting_review');self.assertEqual(w.task('job')['review_count'],0);self.assertEqual(w.reviews('job'),[])
            finally:w._event=old;w.close()
