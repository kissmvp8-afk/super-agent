import subprocess,sys,tempfile,unittest
from pathlib import Path
class CliTests(unittest.TestCase):
    def test_duplicate_create_fails_cleanly(self):
        with tempfile.TemporaryDirectory() as d:
            p=[sys.executable,'-m','super_agent','--db',str(Path(d)/'db'),'create','task','example']
            self.assertEqual(subprocess.run(p,capture_output=True).returncode,0)
            result=subprocess.run(p,capture_output=True,text=True)
            self.assertEqual(result.returncode,2);self.assertNotIn('Traceback',result.stderr)
    def test_invalid_db_fails_cleanly(self):
        p=[sys.executable,'-m','super_agent','--db','/nonexistent-parent/path/db','status','x']
        result=subprocess.run(p,capture_output=True,text=True)
        self.assertEqual(result.returncode,2);self.assertNotIn('Traceback',result.stderr)
