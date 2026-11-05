from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
import sqlite3
import multiprocessing
import tempfile
import threading
import unittest

from super_agent.repositories import (
    CreationReceipt, RemoteRepository, RepositoryConflict, RepositoryError,
    RepositoryRegistry,
)


class FakeProvider:
    """Simulation only: no credentials, network, subprocesses or GitHub calls."""

    def __init__(self):
        self.remote = None
        self.receipt = None
        self.calls = 0
        self.fail_after_create = False
        self.return_bad_receipt = False
        self.entered = threading.Event()
        self.release = threading.Event()
        self.release.set()

    def lookup(self, owner, name):
        return self.remote

    def create_private(self, owner, name, operation_id):
        self.calls += 1
        self.entered.set()
        self.release.wait(10)
        if self.remote is not None:
            raise RuntimeError('already exists: never adopt it')
        self.remote = RemoteRepository('123', owner, name,
                                       f'https://github.com/{owner}/{name}', True)
        self.receipt = CreationReceipt(operation_id, self.remote)
        if self.fail_after_create:
            raise TimeoutError('unknown result; would contain secret diagnostic text')
        if self.return_bad_receipt:
            return replace(self.receipt, operation_id='wrong')
        return self.receipt

    def resolve_creation(self, operation_id):
        return self.receipt


def _provision_in_process(path):
    provider = FakeProvider()
    registry = RepositoryRegistry(path, owner='example-org', provider=provider, enabled=True)
    result = registry.provision('request-1', 'new-app', authorized=True)
    return result.status, provider.calls


class RepositoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'registry.sqlite3'
        self.provider = FakeProvider()
        self.registry = self.reopen()

    def reopen(self, **kwargs):
        args = dict(owner='Example-Org', provider=self.provider, enabled=True)
        args.update(kwargs)
        return RepositoryRegistry(self.path, **args)

    def provision(self, **kwargs):
        args = dict(request_id='request-1', name='New-App', authorized=True)
        args.update(kwargs)
        return self.registry.provision(**args)

    def test_disabled_by_default_and_no_provider(self):
        for registry in [RepositoryRegistry(self.path, owner='example-org', provider=self.provider),
                         self.reopen(provider=None)]:
            with self.assertRaises(RepositoryError):
                registry.provision('request-1', 'app', authorized=True)
        self.assertEqual(self.provider.calls, 0)

    def test_authorization_and_private_are_explicit_booleans(self):
        for args in [dict(authorized=False), dict(authorized=1),
                     dict(private=False), dict(private=1), dict(private='true')]:
            with self.subTest(args=args), self.assertRaises(RepositoryError):
                self.provision(**args)
        self.assertEqual(self.provider.calls, 0)

    def test_success_persistence_duplicate_and_workspace_verification(self):
        binding = self.provision()
        self.assertEqual(binding.status, 'ready')
        self.assertEqual(binding.url, 'https://github.com/example-org/new-app')
        self.assertEqual(binding.repository_id, '123')
        self.assertEqual(binding, self.provision())
        reopened = self.reopen()
        self.assertEqual(binding, reopened.get('request-1'))
        self.assertEqual(binding, reopened.verify_for_workspace('request-1'))
        self.assertEqual(self.provider.calls, 1)

    def test_conflicting_request_target_and_owner_are_rejected(self):
        self.provision()
        with self.assertRaises(RepositoryConflict):
            self.provision(name='other-app')
        with self.assertRaises(RepositoryConflict):
            self.reopen(owner='another-org').provision('request-1', 'new-app', authorized=True)
        with self.assertRaises(RepositoryError):
            self.reopen(owner='another-org').get('request-1')

    def test_target_cannot_be_reused_for_another_request_case_insensitive(self):
        self.provision()
        with self.assertRaises(RepositoryConflict):
            self.provision(request_id='other', name='NEW-APP')

    def test_preexisting_repository_is_not_adopted(self):
        self.provider.remote = RemoteRepository('123', 'example-org', 'new-app',
                                                'https://github.com/example-org/new-app', True)
        self.assertEqual(self.provision().status, 'blocked')
        self.assertEqual(self.registry.reconcile('request-1').status, 'blocked')
        self.assertEqual(self.provider.calls, 0)
        with self.assertRaises(RepositoryError):
            self.registry.verify_for_workspace('request-1')

    def test_uncertain_success_never_resends_and_can_resolve_read_only(self):
        self.provider.fail_after_create = True
        self.assertEqual(self.provision().status, 'unknown')
        self.registry = self.reopen()
        self.assertEqual(self.provision().status, 'unknown')
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(self.registry.reconcile('request-1').status, 'ready')
        self.assertEqual(self.provider.calls, 1)
        self.assertNotIn(b'secret diagnostic', self.path.read_bytes())

    def test_absence_or_404_does_not_authorize_retry(self):
        self.provider.fail_after_create = True
        self.provision()
        self.provider.receipt = None
        self.provider.remote = None
        self.assertEqual(self.registry.reconcile('request-1').status, 'unknown')
        self.assertEqual(self.provision().status, 'unknown')
        self.assertEqual(self.provider.calls, 1)

    def test_unrelated_resolution_receipt_cannot_claim_success(self):
        self.provider.return_bad_receipt = True
        self.assertEqual(self.provision().status, 'unknown')
        self.provider.receipt = replace(self.provider.receipt, operation_id='unrelated')
        self.assertEqual(self.registry.reconcile('request-1').status, 'unknown')

    def test_malicious_names_rejected_before_provider(self):
        for name in ['../repo', 'repo/other', '-flag', 'repo;id', 'repo\n',
                     'https://evil.test', 'repo.git', 'repo..x', 'x' * 101, '']:
            with self.subTest(name=name), self.assertRaises(RepositoryError):
                self.provision(name=name)
        for owner in ['../owner', 'bad/org', 'a--b', '-owner', 'owner.', 'x' * 40]:
            with self.subTest(owner=owner), self.assertRaises(RepositoryError):
                self.reopen(owner=owner)
        self.assertEqual(self.provider.calls, 0)

    def test_concurrent_instances_make_only_one_create(self):
        self.provider.release.clear()
        with ThreadPoolExecutor(max_workers=8) as pool:
            first = pool.submit(self.provision)
            self.assertTrue(self.provider.entered.wait(5))
            remaining = list(pool.map(lambda _: self.reopen().provision(
                'request-1', 'new-app', authorized=True), range(12)))
            self.assertTrue(all(item.status == 'creating' for item in remaining))
            self.assertEqual(self.provider.calls, 1)
            self.provider.release.set()
            self.assertEqual(first.result().status, 'ready')

    def test_crashed_claim_never_replays(self):
        # Simulate a process dying after durable claim and before dispatch.
        with sqlite3.connect(self.path) as db:
            db.execute("""INSERT INTO repository_bindings
                (request_id,owner,name,operation_id,status)
                VALUES ('request-1','example-org','new-app','crashed','creating')""")
        self.assertEqual(self.provision().status, 'creating')
        self.assertEqual(self.registry.reconcile('request-1').status, 'unknown')
        self.assertEqual(self.provider.calls, 0)

    def test_concurrent_processes_make_only_one_create(self):
        with ProcessPoolExecutor(max_workers=4,
                                 mp_context=multiprocessing.get_context('spawn')) as pool:
            results = list(pool.map(_provision_in_process, [self.path] * 8))
        self.assertEqual(sum(calls for _, calls in results), 1)
        self.assertTrue(all(status in {'creating', 'ready'} for status, _ in results))
        self.assertEqual(self.registry.get('request-1').status, 'ready')

    def test_workspace_rejects_replacement_public_owner_and_url_drift(self):
        self.provision()
        original = self.provider.remote
        for args in [dict(repository_id='456'), dict(private=False),
                     dict(owner='other'), dict(name='other'),
                     dict(url='https://evil.test/repo')]:
            self.provider.remote = replace(original, **args)
            with self.subTest(args=args), self.assertRaises(RepositoryError):
                self.registry.verify_for_workspace('request-1')
        self.provider.remote = None
        with self.assertRaises(RepositoryError):
            self.registry.verify_for_workspace('request-1')

    def test_receipt_requires_private_matching_remote(self):
        self.provider.fail_after_create = True
        self.provision()
        original = self.provider.receipt
        for args in [dict(private=False), dict(owner='elsewhere'),
                     dict(repository_id=''), dict(url='file:///tmp/repo')]:
            self.provider.receipt = replace(original, repository=replace(original.repository, **args))
            self.assertEqual(self.registry.reconcile('request-1').status, 'unknown')

    def test_lookup_failure_is_conservative_and_has_no_create(self):
        def fail(*args):
            raise TimeoutError('cannot establish absence')
        self.provider.lookup = fail
        self.assertEqual(self.provision().status, 'unknown')
        self.assertEqual(self.provision().status, 'unknown')
        self.assertEqual(self.provider.calls, 0)

    def test_database_identity_is_immutable(self):
        self.provision()
        with sqlite3.connect(self.path) as db:
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE repository_bindings SET owner='other'")


if __name__ == '__main__':
    unittest.main()
