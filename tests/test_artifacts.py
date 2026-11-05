"""Run: python -m unittest discover -s tests -p 'test_artifacts.py' -v"""
import concurrent.futures
import dataclasses
import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from super_agent.artifacts import ArtifactRef, ArtifactStore, IntegrityError, ScopeError


class ArtifactStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = ArtifactStore(self.root / 'source', allowed_scopes={'design', 'review'})

    def test_exact_binary_and_empty_roundtrip(self):
        for data in (b'', bytes(range(256)) + b'\r\n\x00\xff trailing  \n'):
            ref = self.store.put('design', data)
            self.assertEqual(ref.sha256, hashlib.sha256(data).hexdigest())
            self.assertEqual(ref.size, len(data))
            self.assertEqual(self.store.get(ref), data)
            self.assertTrue(self.store.verify(ref))
            self.assertEqual(self.store.put('design', data), ref)
            with self.assertRaises(dataclasses.FrozenInstanceError):
                ref.size = 0

    def test_no_implicit_encoding_or_hash_mismatch(self):
        with self.assertRaises(TypeError):
            self.store.put('design', 'text')
        with self.assertRaises(IntegrityError):
            self.store.put('design', b'raw', expected_sha256='0' * 64)
        self.assertFalse((self.store.root / 'design').exists())

    def test_invalid_or_forbidden_scopes(self):
        for scope in ('../design', '/tmp', 'a/b', 'a\\b', '.', '..', '', 'a\x00b', 'design.foo', 'unapproved'):
            with self.subTest(scope=scope), self.assertRaises(ScopeError):
                self.store.put(scope, b'x')
        with self.assertRaises(TypeError):
            ArtifactStore(self.root / 'other', allowed_scopes='design')
        with self.assertRaises(ValueError):
            ArtifactStore(self.root / 'other', allowed_scopes=[])

    def test_reference_validation(self):
        for digest in ('../x', 'A' * 64, 'x' * 64, '0' * 63):
            with self.assertRaises(ValueError):
                ArtifactRef('design', digest, 0)
        for size in (-1, 1.2, True):
            with self.assertRaises(ValueError):
                ArtifactRef('design', '0' * 64, size)

    def test_scopes_are_isolated(self):
        ref = self.store.put('design', b'x')
        with self.assertRaises(FileNotFoundError):
            self.store.get(ArtifactRef('review', ref.sha256, ref.size))
        other = ArtifactStore(self.store.root, allowed_scopes={'review'})
        with self.assertRaises(ScopeError):
            other.get(ref)

    def test_corruption_and_duplicate_do_not_overwrite(self):
        ref = self.store.put('design', b'good')
        path = self.store.root / ref.scope / ref.sha256
        path.chmod(0o600)
        path.write_bytes(b'evil')
        self.assertFalse(self.store.verify(ref))
        with self.assertRaises(IntegrityError):
            self.store.get(ref)
        with self.assertRaises(IntegrityError):
            self.store.put('design', b'good')
        self.assertEqual(path.read_bytes(), b'evil')
        path.write_bytes(b'shorter or longer')
        self.assertFalse(self.store.verify(ref))

    def test_transfer_preserves_bytes_and_digest(self):
        destination = ArtifactStore(self.root / 'destination', allowed_scopes={'development'})
        data = b'not text\xff\x00\r\n  \n'
        ref = self.store.put('design', data)
        copied = self.store.transfer(ref, destination, destination_scope='development')
        self.assertEqual(copied.sha256, ref.sha256)
        self.assertEqual(destination.get(copied), data)
        self.assertEqual(self.store.get(ref), data)
        with self.assertRaises(ScopeError):
            self.store.transfer(ref, destination, destination_scope='design')

    def test_corrupt_source_is_not_transferred(self):
        target = ArtifactStore(self.root / 'destination', allowed_scopes={'development'})
        ref = self.store.put('design', b'good')
        path = self.store.root / ref.scope / ref.sha256
        path.chmod(0o600)
        path.write_bytes(b'evil')
        with self.assertRaises(IntegrityError):
            self.store.transfer(ref, target, destination_scope='development')
        self.assertFalse((target.root / 'development').exists())

    def test_symlinks_are_rejected(self):
        outside = self.root / 'outside'
        outside.mkdir()
        (self.store.root / 'design').symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.put('design', b'x')
        self.assertEqual(list(outside.iterdir()), [])
        (self.store.root / 'design').unlink()
        ref = self.store.put('design', b'x')
        path = self.store.root / ref.scope / ref.sha256
        path.unlink()
        victim = outside / 'victim'
        victim.write_bytes(b'x')
        path.symlink_to(victim)
        with self.assertRaises(OSError):
            self.store.get(ref)
        with self.assertRaises(OSError):
            self.store.put('design', b'x')
        self.assertEqual(victim.read_bytes(), b'x')

    def test_concurrent_writes_are_atomic_and_idempotent(self):
        data = b'raw\x00\xff' * 10000
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            refs = list(pool.map(lambda _: self.store.put('design', data), range(32)))
        self.assertEqual(len(set(refs)), 1)
        self.assertEqual(self.store.get(refs[0]), data)
        self.assertEqual([p.name for p in (self.store.root / 'design').iterdir()], [refs[0].sha256])

    def test_failed_publication_cleans_temporary_file(self):
        with patch('super_agent.artifacts.os.link', side_effect=OSError('injected failure')):
            with self.assertRaises(OSError):
                self.store.put('design', b'x')
        self.assertEqual(list((self.store.root / 'design').iterdir()), [])

    def test_non_regular_object_is_rejected_without_blocking(self):
        ref = ArtifactRef('design', hashlib.sha256(b'x').hexdigest(), 1)
        directory = self.store.root / 'design'
        directory.mkdir()
        os.mkfifo(directory / ref.sha256)
        with self.assertRaises(IntegrityError):
            self.store.get(ref)


if __name__ == '__main__':
    unittest.main()
