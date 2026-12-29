import tempfile, unittest
from pathlib import Path
from super_agent.workflow import Workflow
from super_agent.artifacts import ArtifactStore
class DemoTest(unittest.TestCase):
    def test_local_simulated_review_handoff(self):
        with tempfile.TemporaryDirectory() as d:
            store=ArtifactStore(Path(d)/'artifacts',allowed_scopes=('task-1',))
            objective='原始需求：设计一个简易 Agent\r\n'.encode(); ref=store.put('task-1',objective)
            w=Workflow(Path(d)/'state.db')
            try:
                self.assertEqual(store.get(ref),objective)
                w.create('task-1',objective.decode()); revision='a'*40;w.submit_revision('task-1',revision)
                report='测试审核：发现 1 个问题\r\n'.encode(); out=w.review('task-1',revision,'changes_requested',report,'review-1')
                self.assertEqual(out['state'],'needs_fix'); self.assertEqual(w.reviews('task-1')[0]['report'],report)
                revision2='b'*40;w.submit_revision('task-1',revision2)
                self.assertEqual(w.review('task-1',revision2,'pass',b'pass','review-2')['state'],'review_passed')
            finally:w.close()
