import concurrent.futures
import hashlib
import multiprocessing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from super_agent.handoffs import HandoffQueue, HandoffError, HandoffConflict


def _claim_in_process(path):
    return HandoffQueue(path).claim(task_id="task-a", code_revision="a" * 40,
                                    destination_role="reviewer", worker_id="process")


class HandoffTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'queue.sqlite3'
        self.queue = HandoffQueue(self.path)
        self.scope = {'task_id': 'task-a', 'code_revision': 'a' * 40}

    def ingest(self, key='event-a', **kwargs):
        args = dict(event_key=key, source_role='developer', destination_role='reviewer',
                    message=b'\x00\xff\r\n exact \n', **self.scope)
        args.update(kwargs)
        return self.queue.ingest(**args)

    def claim(self, queue=None, **kwargs):
        args = dict(**self.scope, destination_role='reviewer', worker_id='worker-a')
        args.update(kwargs)
        return (queue or self.queue).claim(**args)

    def test_raw_bytes_persistence_and_duplicate(self):
        original = self.ingest()
        self.assertEqual(original, self.ingest())
        reopened = HandoffQueue(self.path)
        self.assertEqual(original, reopened.get('event-a', **self.scope))
        self.assertEqual(original.sha256, hashlib.sha256(original.message).hexdigest())
        with self.assertRaises(HandoffError):
            self.ingest('bad', message='string')
        self.assertEqual(self.ingest('empty', message=b'').message, b'')

    def test_conflicting_metadata_and_message_are_rejected(self):
        self.ingest()
        for replacement in [dict(message=b'different'), dict(task_id='task-b'),
                            dict(code_revision='b' * 40),
                            dict(source_role='reviewer', destination_role='developer')]:
            with self.subTest(replacement=replacement), self.assertRaises(HandoffConflict):
                self.ingest(**replacement)

    def test_allowed_routes_only(self):
        for source in ['developer', 'reviewer', 'visual', 'admin']:
            for destination in ['developer', 'reviewer', 'visual', 'admin']:
                args = dict(source_role=source, destination_role=destination)
                if (source, destination) in {('developer', 'reviewer'),
                                            ('reviewer', 'developer'), ('visual', 'developer')}:
                    self.ingest(source + destination, **args)
                else:
                    with self.assertRaises(HandoffError):
                        self.ingest(source + destination, **args)

    def test_atomic_concurrent_ingestion_and_claim(self):
        def ingest(_):
            return HandoffQueue(self.path).ingest('race', 'task-a', 'a' * 40,
                                                  'developer', 'reviewer', b'race')
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(ingest, range(16)))
        self.assertEqual(len(set(results)), 1)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            claims = list(pool.map(lambda _: self.claim(HandoffQueue(self.path)), range(16)))
        self.assertEqual(sum(item is not None for item in claims), 1)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM handoffs').fetchone()[0], 1)

    def test_claim_is_exclusive_across_processes(self):
        self.ingest()
        with concurrent.futures.ProcessPoolExecutor(
                max_workers=4, mp_context=multiprocessing.get_context('spawn')) as pool:
            claims = list(pool.map(_claim_in_process, [self.path] * 8))
        self.assertEqual(sum(item is not None for item in claims), 1)
        self.assertIsNone(self.claim())

    def test_ack_idempotent_and_no_replay_after_reopen(self):
        self.ingest()
        claim = self.claim()
        args = dict(**self.scope, claim_token=claim.claim_token)
        acknowledged = self.queue.acknowledge(claim.event_key, **args)
        self.assertEqual(acknowledged, self.queue.acknowledge(claim.event_key, **args))
        self.assertEqual(self.ingest().status, 'acknowledged')
        self.assertIsNone(self.claim(HandoffQueue(self.path)))

    def test_crash_claim_not_automatically_replayed(self):
        self.ingest()
        claim = self.claim()
        reopened = HandoffQueue(self.path)
        self.assertIsNone(self.claim(reopened))
        self.assertEqual(reopened.get(claim.event_key, **self.scope).status, 'claimed')

    def test_unknown_blocks_replay_until_manual_reconciliation(self):
        self.ingest()
        claim = self.claim()
        args = dict(**self.scope, claim_token=claim.claim_token)
        self.queue.mark_unknown(claim.event_key, **args)
        self.assertIsNone(self.claim(HandoffQueue(self.path)))
        self.assertEqual(self.ingest().status, 'unknown')
        with self.assertRaises(HandoffError):
            self.queue.acknowledge(claim.event_key, **args)
        with self.assertRaises(HandoffError):
            self.queue.reconcile(claim.event_key, **self.scope, outcome='not_delivered',
                                 operator='human', evidence='')
        self.queue.reconcile(claim.event_key, **self.scope, outcome='not_delivered',
                             operator='human', evidence='Recipient confirmed execution never began')
        retry = self.claim()
        self.assertNotEqual(claim.claim_token, retry.claim_token)
        with self.assertRaises(HandoffError):
            self.queue.acknowledge(claim.event_key, **args)
        self.queue.acknowledge(retry.event_key, **self.scope, claim_token=retry.claim_token)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM handoff_reconciliations').fetchone()[0], 1)

    def test_reconciliation_delivered_does_not_replay(self):
        self.ingest()
        claim = self.claim()
        self.queue.mark_unknown(claim.event_key, **self.scope, claim_token=claim.claim_token)
        result = self.queue.reconcile(claim.event_key, **self.scope, outcome='delivered',
                                      operator='human', evidence='Verified recipient receipt')
        self.assertEqual(result.status, 'acknowledged')
        self.assertIsNone(self.claim())
        with self.assertRaises(HandoffError):
            self.queue.reconcile(claim.event_key, **self.scope, outcome='not_delivered',
                                 operator='human', evidence='Conflicting second resolution')

    def test_task_revision_and_token_isolation(self):
        self.ingest()
        self.assertIsNone(self.claim(task_id='other'))
        self.assertIsNone(self.claim(code_revision='b' * 40))
        self.assertIsNone(self.claim(destination_role='developer'))
        claim = self.claim()
        for bad_scope in [dict(task_id='other', code_revision='a' * 40),
                          dict(task_id='task-a', code_revision='b' * 40)]:
            with self.assertRaises(HandoffError):
                self.queue.get(claim.event_key, **bad_scope)
            for method in [self.queue.acknowledge, self.queue.mark_unknown]:
                with self.assertRaises(HandoffError):
                    method(claim.event_key, **bad_scope, claim_token=claim.claim_token)
            with self.assertRaises(HandoffError):
                self.queue.reconcile(claim.event_key, **bad_scope, outcome='delivered',
                                     operator='human', evidence='Receipt')
        with self.assertRaises(HandoffError):
            self.queue.acknowledge(claim.event_key, **self.scope, claim_token='wrong')
        self.assertEqual(self.queue.get(claim.event_key, **self.scope).status, 'claimed')
        self.ingest('second', task_id='task-b')
        self.assertEqual(self.claim(task_id='task-b').event_key, 'second')

    def test_revision_must_be_full_lowercase_sha_at_all_entrypoints(self):
        self.ingest()
        claimed = self.claim()
        for revision in ['HEAD', 'main', 'a' * 39, 'a' * 41, 'a' * 63,
                         'a' * 65, 'A' * 40, 'g' * 40, ' ' + 'a' * 40]:
            with self.subTest(revision=revision):
                scope = dict(task_id='task-a', code_revision=revision)
                with self.assertRaises(HandoffError):
                    self.ingest('invalid', code_revision=revision)
                with self.assertRaises(HandoffError):
                    self.queue.get('event-a', **scope)
                with self.assertRaises(HandoffError):
                    self.claim(code_revision=revision)
                for method in [self.queue.acknowledge, self.queue.mark_unknown]:
                    with self.assertRaises(HandoffError):
                        method('event-a', **scope, claim_token=claimed.claim_token)
                with self.assertRaises(HandoffError):
                    self.queue.reconcile('event-a', **scope, outcome='delivered',
                                         operator='human', evidence='Receipt')
        # Both full Git object formats are accepted; repository existence is not checked.
        record = self.ingest('sha256', code_revision='b' * 64)
        self.assertEqual(record.code_revision, 'b' * 64)
        self.assertIsNotNone(self.claim(code_revision='b' * 64))

    def test_database_identity_immutable(self):
        self.ingest()
        with sqlite3.connect(self.path) as db:
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE handoffs SET code_revision='other'")
        self.assertEqual(self.queue.get('event-a', **self.scope).code_revision, 'a' * 40)


if __name__ == '__main__':
    unittest.main()
