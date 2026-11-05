import tempfile,unittest
from pathlib import Path
from super_agent.handoffs import HandoffQueue,HandoffError
from super_agent.workflow import Workflow
class HandoffFlowTest(unittest.TestCase):
    def test_mediated_review_not_direct(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d); w=Workflow(p/'workflow.db'); q=HandoffQueue(p/'handoff.db')
            try:
                sha='a'*40; w.create('t','original'); w.submit_revision('t',sha)
                q.ingest('e1','t',sha,'developer','reviewer',b'raw output\r\n')
                item=q.claim(task_id='t',code_revision=sha,destination_role='reviewer',worker_id='review-fixture')
                self.assertEqual(item.message,b'raw output\r\n')
                q.acknowledge('e1',task_id='t',code_revision=sha,claim_token=item.claim_token)
                report='审核意见\r\n'.encode();q.ingest('e2','t',sha,'reviewer','developer',report)
                fix=q.claim(task_id='t',code_revision=sha,destination_role='developer',worker_id='dev-fixture')
                self.assertEqual(fix.message,report)
                w.review('t',sha,'changes_requested',fix.message,'review-event-1')
                q.acknowledge('e2',task_id='t',code_revision=sha,claim_token=fix.claim_token)
                self.assertEqual(q.get('e2',task_id='t',code_revision=sha).status,'acknowledged')
                self.assertEqual(w.task('t')['review_count'],1)
                self.assertEqual(w.task('t')['state'],'needs_fix')
                self.assertIsNone(q.claim(task_id='wrong',code_revision=sha,destination_role='developer',worker_id='dev'))
            finally:w.close()
