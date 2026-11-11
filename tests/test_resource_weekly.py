import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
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


REAL_RUN = subprocess.run

FAKE_AGY = '''#!{python}
# Stands in for the Antigravity CLI in tests: records how it was called, answers from a mode file.
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, 'calls.jsonl'), 'a') as log:
    log.write(json.dumps({{'argv': sys.argv[1:], 'home': os.environ.get('HOME'), 'cwd': os.getcwd(),
                          'token_visible': 'RESOURCE_GITHUB_TOKEN' in os.environ}}) + '\\n')
mode = open(os.path.join(here, 'mode')).read().strip()
if mode == 'fail':
    sys.exit(3)
print(json.dumps({{'status': 'SUCCESS', 'structured_output': {{'response': 'r', 'can_do': '\u505a\u4e8b', 'advantages': '\u5f00\u6e90'}}}}))
'''


def public(repository, revision):
    return {'repository': {'private': False, 'visibility': 'public', 'full_name': repository, 'description': 'd'},
            'readme': 'readme', 'errors': []}


class WeeklyAnalysisTests(unittest.TestCase):
    """The real weekly run and the real analyze, with a stand-in CLI script and a fake GitHub."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.runtime = base / 'runtime'
        self.runtime.mkdir()
        self.tooling = base / 'fake-agy'
        self.tooling.mkdir()
        self.agy = self.tooling / 'agy'
        self.agy.write_text(FAKE_AGY.format(python=sys.executable))
        self.agy.chmod(0o700)
        self.mode('ok')

    def mode(self, value):
        (self.tooling / 'mode').write_text(value)

    def calls(self):
        log = self.tooling / 'calls.jsonl'
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def seed(self, count):
        from super_agent.knowledge import AccessContext, Scope
        from super_agent.resource_catalog import ResourceCatalog
        from super_agent.resource_collector import ResourceCollector
        scope = Scope('project', 'super-agent')
        context = AccessContext('owner-local', 'seed', frozenset([scope]))
        catalog = ResourceCatalog(self.runtime / 'catalog.sqlite')
        try:
            collector = ResourceCollector(catalog)
            return [collector.ingest(context, scope, category='c', summary='s', commit={'sha': '%040x' % (n + 1)},
                                     metadata={'id': n + 1, 'full_name': 'owner/r%d' % n, 'visibility': 'public'})['id']
                    for n in range(count)]
        finally:
            catalog.close()

    def run_weekly(self, **options):
        def only_the_collection_step(command, *arguments, **keywords):
            # weekly.subprocess is the subprocess module itself, so this patch is global: fake the
            # collection command and let every other process (the stand-in CLI) really run.
            if any(str(part).endswith('collect_resource_candidates.py') for part in command):
                return subprocess.CompletedProcess(command, 0, '[]', '')
            return REAL_RUN(command, *arguments, **keywords)
        with patch.object(weekly.subprocess, 'run', side_effect=only_the_collection_step):
            return weekly.run('.', self.runtime, ['owner/r0'], analyze_pending=True, agy_binary=str(self.agy),
                              fetch_metadata=options.pop('fetch_metadata', public), **options)

    def rows(self):
        import sqlite3
        database = sqlite3.connect(self.runtime / 'catalog.sqlite')
        try:
            return {row[0]: (row[1], row[2]) for row in database.execute('SELECT candidate_id,status,attempts FROM resource_analysis_runs')}
        finally:
            database.close()

    def test_one_run_analyzes_at_most_ten_distinct_candidates_once_each(self):
        seeded = self.seed(12)
        self.mode('fail')
        record = self.run_weekly()
        analyzed = [item['candidate_id'] for item in record['analysis']]
        self.assertEqual((len(analyzed), len(set(analyzed))), (10, 10))
        self.assertTrue(set(analyzed) <= set(seeded))
        self.assertEqual(len(self.calls()), 10)                       # a failure is not tried again in the same run
        self.assertEqual({item['status'] for item in record['analysis']}, {'failed'})
        self.assertEqual({item['reason'] for item in record['analysis']}, {'cli_failed'})
        self.assertEqual(record['status'], 'analysis_incomplete')
        self.assertEqual(sorted(self.rows().values()), [('failed', 1)] * 10)

    def test_later_runs_retry_up_to_three_attempts_and_then_stop(self):
        seeded = self.seed(12)
        self.mode('fail')
        second = None
        for number in range(1, 6):
            record = self.run_weekly()
            if number == 2:
                second = [item['candidate_id'] for item in record['analysis']]
        # 12 candidates x 3 attempts = 36 runs of the CLI in total, however many weekly runs follow.
        self.assertEqual(len(self.calls()), 36)
        self.assertEqual(sorted(self.rows().values()), [('failed', 3)] * 12)
        untouched = set(seeded) - set(json.loads(sorted((self.runtime / 'runs').glob('*.json'))[0].read_text())['analysis'][n]['candidate_id'] for n in range(10))
        self.assertTrue(untouched <= set(second[:2]))                 # candidates never tried come before retries
        final = self.run_weekly()
        self.assertEqual((final['analysis'], final['analysis_out_of_attempts'], len(self.calls())), ([], 12, 36))

    def test_completed_candidates_are_not_analyzed_again(self):
        self.seed(12)
        first = self.run_weekly()
        self.assertEqual((len(first['analysis']), first['status']), (10, 'completed'))
        second = self.run_weekly()
        self.assertEqual((len(second['analysis']), second['status'], len(self.calls())), (2, 'completed', 12))
        third = self.run_weekly()
        self.assertEqual((third['analysis'], len(self.calls())), ([], 12))
        self.assertEqual(sorted(self.rows().values()), [('completed', 1)] * 12)

    def test_a_failed_candidate_can_succeed_on_a_later_run(self):
        self.seed(1)
        self.mode('fail')
        self.run_weekly()
        self.mode('ok')
        record = self.run_weekly()
        self.assertEqual([(item['status'], item['attempts']) for item in record['analysis']], [('completed', 2)])

    def test_timeout_and_attempt_limit_reach_the_cli_and_the_selection(self):
        self.seed(1)
        self.run_weekly(agy_timeout_s=77)
        argv = self.calls()[0]['argv']
        self.assertEqual(argv[argv.index('--print-timeout') + 1], '77s')
        self.seed(2)
        self.mode('fail')
        for _ in range(3):
            self.run_weekly(max_attempts=1)
        self.assertEqual(len(self.calls()), 2)                        # one success earlier, one failing attempt, never more
        for options in ({'agy_timeout_s': 0}, {'agy_timeout_s': '300'}, {'max_attempts': 0}, {'agy_timeout_s': True}):
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    self.run_weekly(**options)

    def test_default_timeout_is_300_seconds(self):
        self.seed(1)
        self.run_weekly()
        argv = self.calls()[0]['argv']
        self.assertEqual(argv[argv.index('--print-timeout') + 1], '300s')

    def test_the_cli_gets_the_callers_home_an_empty_workspace_and_no_github_token(self):
        self.seed(1)
        with patch.dict(os.environ, {'HOME': '/home/weekly-user', 'RESOURCE_GITHUB_TOKEN': 'ghp_synthetic'}):
            self.run_weekly()
        call = self.calls()[0]
        self.assertEqual((call['home'], call['token_visible']), ('/home/weekly-user', False))
        self.assertEqual(Path(call['cwd']), (self.runtime / 'analysis-workspace').resolve())
        self.assertNotIn('ghp_synthetic', json.dumps(call))

    def test_without_home_nothing_is_run_and_the_audit_says_why(self):
        self.seed(2)
        environment = {key: value for key, value in os.environ.items() if key != 'HOME'}
        with patch.dict(os.environ, environment, clear=True):
            record = self.run_weekly()
        self.assertEqual(self.calls(), [])
        self.assertEqual([(item['status'], item['reason']) for item in record['analysis']], [('failed', 'home_missing')] * 2)
        audit = json.loads(sorted((self.runtime / 'runs').glob('*.json'))[-1].read_text())
        self.assertEqual(audit['analysis'], record['analysis'])
        self.assertNotIn('PATH', json.dumps(audit))                   # reasons are recorded, the environment is not

    def test_the_real_github_reader_is_the_default_and_tests_never_use_the_network(self):
        self.seed(1)
        built = []

        class FakeReader:
            def __init__(self):
                built.append(self)
                self.asked = []

            def fetch(self, repository, revision):
                self.asked.append((repository, revision))
                return public(repository, revision)

        with patch('super_agent.resource_metadata.PublicGitHubMetadata', FakeReader):
            record = self.run_weekly(fetch_metadata=None)
        self.assertEqual(len(built), 1)
        self.assertEqual(built[0].asked, [('owner/r0', '%040x' % 1)])
        self.assertEqual(record['analysis'][0]['status'], 'completed')


class WeeklyCommandLineTests(unittest.TestCase):
    def invoke(self, *arguments, result=None):
        output, errors = io.StringIO(), io.StringIO()
        with patch.object(weekly, 'run', return_value=result or {'status': 'completed'}) as run, \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            try:
                code = weekly.main(list(arguments))
            except SystemExit as stop:
                code = stop.code
        return code, run, output.getvalue(), errors.getvalue()

    def test_agy_timeout_defaults_to_300_and_is_passed_through(self):
        code, run, _, _ = self.invoke('--runtime', '/r', 'a/b', '--analyze')
        self.assertEqual((code, run.call_args.kwargs['agy_timeout_s'], run.call_args.kwargs['max_attempts']), (0, 300, 3))
        code, run, _, _ = self.invoke('--runtime', '/r', 'a/b', '--analyze', '--agy-timeout', '600', '--max-attempts', '5')
        self.assertEqual((run.call_args.kwargs['agy_timeout_s'], run.call_args.kwargs['max_attempts']), (600, 5))

    def test_invalid_timeout_or_attempts_stop_before_anything_runs(self):
        for flag in ('--agy-timeout', '--max-attempts'):
            for value in ('0', '-5', 'abc', '1.5', '', '300s', '1e3'):
                with self.subTest(flag=flag, value=value):
                    code, run, _, errors = self.invoke('--runtime', '/r', 'a/b', flag, value)
                    self.assertEqual(code, 2)
                    run.assert_not_called()
                    self.assertIn('positive whole number', errors)

    def test_existing_arguments_behave_as_before(self):
        code, run, output, _ = self.invoke('--runtime', '/r', 'a/b', 'c/d')
        self.assertEqual(run.call_args.args[1:], ('/r', ['a/b', 'c/d']))
        self.assertEqual({key: run.call_args.kwargs[key] for key in ('analyze_pending', 'agy_binary', 'discover_pool')},
                         {'analyze_pending': False, 'agy_binary': '/root/.local/bin/agy', 'discover_pool': False})
        self.assertEqual(json.loads(output), {'status': 'completed'})
        code, run, _, _ = self.invoke('--runtime', '/r', '--discover', '--analyze', '--agy', '/opt/agy')
        self.assertEqual((run.call_args.args[2], run.call_args.kwargs['discover_pool'], run.call_args.kwargs['analyze_pending'],
                          run.call_args.kwargs['agy_binary']), ([], True, True, '/opt/agy'))
        self.assertEqual(self.invoke('--runtime', '/r')[0], 2)                      # seeds or --discover still required
        self.assertEqual(self.invoke('a/b')[0], 2)                                  # --runtime still required
        self.assertEqual(self.invoke('--runtime', '/r', 'a/b', result={'status': 'analysis_incomplete'})[0], 1)
        self.assertEqual(self.invoke('--runtime', '/r', 'a/b', result={'status': 'already_running'})[0], 0)

    def test_help_documents_the_new_options(self):
        code, _, output, _ = self.invoke('--help')
        self.assertEqual(code, 0)
        self.assertIn('--agy-timeout SECONDS', output)
        self.assertIn('default 300', output)
        self.assertIn('--max-attempts N', output)
