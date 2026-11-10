import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('weekly', Path(__file__).parents[1]/'tools/resource_weekly.py')
weekly=importlib.util.module_from_spec(spec);spec.loader.exec_module(weekly)

class WeeklyTests(unittest.TestCase):
    def test_success_audit_and_fixed_argv(self):
        with tempfile.TemporaryDirectory() as d, patch.object(weekly.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'[{"status":"pending"}]','secret')) as execute:
            result=weekly.run('.',d,['google-gemini/gemini-cli'])
            self.assertEqual(result['status'],'completed')
            argv=execute.call_args.args[0]
            self.assertEqual(argv[-1],'google-gemini/gemini-cli')
            self.assertNotIn('shell',execute.call_args.kwargs)
            self.assertNotIn('secret',next((Path(d)/'runs').glob('*.json')).read_text())
    def test_timeout_is_recorded_not_retried(self):
        with tempfile.TemporaryDirectory() as d, patch.object(weekly.subprocess,'run',side_effect=subprocess.TimeoutExpired([],480)) as execute:
            result=weekly.run('.',d,['a/b'])
            self.assertEqual(result['status'],'timed_out');self.assertEqual(execute.call_count,1)
    def test_invalid_output_is_failure(self):
        with tempfile.TemporaryDirectory() as d, patch.object(weekly.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'bad','')):
            self.assertEqual(weekly.run('.',d,['a/b'])['status'],'failed')
    def test_lock_rejects_concurrent_run(self):
        with tempfile.TemporaryDirectory() as d:
            with (Path(d)/'collection.lock').open('a') as lock:
                weekly.fcntl.flock(lock,weekly.fcntl.LOCK_EX|weekly.fcntl.LOCK_NB)
                with patch.object(weekly.subprocess,'run') as execute:
                    self.assertEqual(weekly.run('.',d,['a/b'])['status'],'already_running');execute.assert_not_called()

    def test_discovery_failure_is_not_fake_seed_success(self):
        with tempfile.TemporaryDirectory() as d, patch('super_agent.resource_discovery.discover', return_value={'status':'unavailable','top':[]}), patch.object(weekly.subprocess,'run') as execute:
            result=weekly.run('.',d,[],discover_pool=True)
            self.assertEqual(result['status'],'discovery_unavailable');execute.assert_not_called()
    def test_discovered_pool_passes_exact_names(self):
        discovery={'status':'ranked','scope':'covered pool only','top':[{'repository':'a/b'}]}
        with tempfile.TemporaryDirectory() as d, patch('super_agent.resource_discovery.discover', return_value=discovery), patch.object(weekly.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'[]','')) as execute:
            result=weekly.run('.',d,[],discover_pool=True)
            self.assertEqual(execute.call_args.args[0][-1],'a/b');self.assertEqual(result['coverage'],'covered pool only')
