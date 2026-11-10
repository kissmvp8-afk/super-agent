"""Independent synthetic regression probes. Expected to FAIL on reviewed SHA.
No production files, credentials, messages, model calls, or network requests.
"""
import ast
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--repository', type=Path, required=True,
                    help='isolated checkout of the reviewed source; not a server runtime')
arguments, unittest_arguments = parser.parse_known_args()
REPO = arguments.repository.resolve()
if not (REPO / 'runtimes/resource_review/test_resource_review_recovery.py').is_file():
    parser.error('--repository must contain the reviewed resource_review runtime and fixtures')
sys.path[:0] = [str(REPO), str(REPO / 'runtimes/resource_review')]
from tools import server_inventory as inventory
from test_resource_review_recovery import Fixture
from resource_review_retire import retire


class InventoryProbes(unittest.TestCase):
    def test_sensitive_option_value_is_redacted_even_if_path_shaped(self):
        self.assertNotIn('/FAKEabc123', inventory.redact_arguments(
            ['/usr/bin/worker', '--token', '/FAKEabc123']))

    def test_sensitive_parent_directory_is_not_hashed(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            (root / 'credentials').mkdir()
            (root / 'credentials/session.py').write_text('value = "synthetic-only"')
            entry = inventory.collect_root(root)['files'][0]
            self.assertNotIn('sha256', entry)

    def test_inventory_does_not_execute_git_fsmonitor(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            sentinel = root / 'EXECUTED'
            hook = root / 'fake-fsmonitor'
            hook.write_text('#!/bin/sh\ntouch "' + str(sentinel) + '"\nprintf "v1\\000"\n')
            hook.chmod(0o700)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            subprocess.run(['git', '-C', str(root), 'config', 'core.fsmonitor', str(hook)], check=True)
            inventory.collect_root(root)
            self.assertFalse(sentinel.exists(), 'git status executed the repository fsmonitor')


class DriverContractProbe(unittest.TestCase):
    def test_ledger_recovery_does_not_read_role_credentials(self):
        import resource_queue_card_review as driver
        from super_agent.athena_service import APP
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            state = root / 'state'
            state.mkdir(mode=0o700)
            candidate = 'a' * 64
            attempt = root / 'resource-reviews' / candidate
            attempt.mkdir(mode=0o700, parents=True)
            attempt.parent.chmod(0o700)
            (attempt / 'authorization.json').write_text('{}')
            pair = dict(kind='user_confirmed_installation', platform_cross_app_user_id_verified=False,
                        owner=dict(tenant_id='tenant', app_id='hermes', conversation_id='chat', actor_id='owner'),
                        endpoint=dict(hub_id='hub', app_id=APP, tenant_id='tenant', channel_id='athena'),
                        operator='ou_owner', chat='chat')
            calls = []
            def protected(path, **_):
                calls.append(Path(path).name)
                if Path(path).name == 'role-credentials.json':
                    raise RuntimeError('synthetic credential access refused')
                return json.dumps(pair)
            with mock.patch.object(driver, 'ROOT', root), mock.patch.object(driver, 'STATE', state), \
                 mock.patch.object(driver, 'load_config', return_value=dict(tenant_key='tenant', owner_open_id='ou_owner', chat_id='chat')), \
                 mock.patch.object(driver, 'protected', side_effect=protected), \
                 mock.patch.object(driver, 'recover_commit') as recover, \
                 mock.patch.object(sys, 'argv', ['driver', '--candidate', candidate, '--recover-commit']):
                try:
                    driver.main()
                except RuntimeError:
                    pass
                self.assertNotIn('role-credentials.json', calls)
                recover.assert_called_once()

    def test_queue_selector_accepts_actual_upstream_canonical_card(self):
        ask = dict(title='开发规划确认', text='synthetic resource question', options=['入库', '拒绝', '稍后看'],
                   key='sa-planning-q', about='super-agent:planning:q')
        result = subprocess.run(['node', str(REPO / 'tests/upstream_exact_card_fixture.mjs')],
                                input=json.dumps({'ask': ask, 'task': 'task'}),
                                text=True, capture_output=True, check=True)
        canonical = json.loads(result.stdout)['fresh']['canonical']
        self.assertNotIn('about', canonical)  # actual pinned upstream shape
        tree = ast.parse((REPO / 'runtimes/resource_review/resource_queue_card_review.py').read_text())
        function = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == 'exact_card')
        class DB:
            def execute(self, *_):
                return SimpleNamespace(fetchall=lambda: [{'ask_json': json.dumps(ask)}])
        namespace = {'json': json,
                     'assembly': SimpleNamespace(workbench=SimpleNamespace(gate=SimpleNamespace(db=DB()))),
                     'transports': SimpleNamespace(worker=SimpleNamespace(_call=lambda *_: {'cards': [canonical]})),
                     'roles': {'owner': {'key': 'synthetic'}}}
        exec(compile(ast.Module(body=[function], type_ignores=[]), '<exact_card from reviewed source>', 'exec'), namespace)
        self.assertEqual(namespace['exact_card']()['id'], canonical['id'])


class RetireRaceProbe(Fixture):
    def test_retire_refuses_while_supervisor_and_sender_hold_locks(self):
        candidate = self.propose('synthetic/repo')
        directory = self.attempt(candidate, phase='send_attempted', send='attempted')
        state = Path(self.temporary.name) / 'state'
        state.mkdir(mode=0o700)
        with (self.root / 'supervisor.lock').open('w') as supervisor_lock, \
             (state / 'listener.lock').open('w') as sender_lock:
            fcntl.flock(supervisor_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(sender_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises((ValueError, BlockingIOError)):
                self.read(lambda catalog: retire(catalog, self.context, self.scope, self.root,
                                                candidate, operator='synthetic operator',
                                                evidence='synthetic race; sender has not returned'))
        self.assertFalse((directory / 'retired.json').exists())


class PaginationProbe(Fixture):
    def test_ready_candidate_beyond_first_page_is_not_lost(self):
        candidates = [self.propose('synthetic/r%d' % i, analyzed=False) for i in range(101)]
        last = sorted(candidates)[-1]
        from super_agent.resource_analysis import analyze
        from test_resource_review_recovery import _analysis
        from super_agent.resource_catalog import ResourceCatalog
        catalog = ResourceCatalog(self.catalog_path)
        try:
            analyze(catalog, self.context, self.scope, last, binary='not-executed',
                    cwd=self.temporary.name, execute=_analysis)
        finally:
            catalog.close()
        self.assertEqual(self.action(), ('send', last))


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0], *unittest_arguments], verbosity=2)
