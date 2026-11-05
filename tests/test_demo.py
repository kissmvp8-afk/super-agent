import tempfile,unittest
from super_agent.demo import run_demo
class DemoTest(unittest.TestCase):
    def test_simulated_adapters_are_connected(self):
        with tempfile.TemporaryDirectory() as d:
            r=run_demo(d)
            self.assertTrue(r['simulated']);self.assertFalse(r['real_execution'])
            self.assertTrue(r['raw_review_preserved']);self.assertEqual(r['task']['state'],'review_passed')
    def test_repeat_in_same_directory_uses_distinct_tasks(self):
        with tempfile.TemporaryDirectory() as d:
            one=run_demo(d);two=run_demo(d)
            self.assertNotEqual(one['task']['id'],two['task']['id'])
