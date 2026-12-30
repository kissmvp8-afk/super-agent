import subprocess,sys,unittest
class PlatformImportTests(unittest.TestCase):
    def test_bootstrap_import_does_not_require_fcntl_when_workspace_disabled(self):
        code='''import builtins
old=builtins.__import__
def restricted(name,*args,**kwargs):
    if name == "fcntl": raise ImportError("simulated non-POSIX platform")
    return old(name,*args,**kwargs)
builtins.__import__=restricted
import super_agent.bootstrap
'''
        result=subprocess.run([sys.executable,'-c',code],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
