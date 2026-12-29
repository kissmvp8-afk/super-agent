"""Real SQLite I/O at the directory boundary, including callback reconnections."""
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from super_agent.confined_sqlite import connect, database_uri, require_vfs


def vfs_unavailable_reason():
    """Why this interpreter cannot register the directory-FD VFS, or None.

    The VFS needs Linux /proc and an _sqlite3 extension that dynamically links
    libsqlite3 3.31+. Interpreters with SQLite compiled into the binary (some
    container and macOS builds) fail closed by design, so these tests cannot
    run there. CI's Ubuntu setup-python build supports it and runs them all.
    The desktop app never uses the VFS: it only opens ordinary paths.
    """
    try:
        require_vfs()
    except ValueError as error:
        return 'confined SQLite VFS unsupported by this interpreter (%s)' % error
    return None


@unittest.skipIf(vfs_unavailable_reason(), vfs_unavailable_reason())
class ConfinedSQLiteTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.directory = self.base / 'attempt'
        self.outside = self.base / 'outside'
        self.directory.mkdir(mode=0o700)
        self.outside.mkdir(mode=0o700)
        self.fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)
        self.uri = database_uri(self.fd, 'planning.db')

    def initial(self):
        db = connect(self.uri)
        db.execute('CREATE TABLE evidence (value)')
        db.commit()
        return db

    def test_reopening_after_ancestor_replacement_keeps_the_original_directory(self):
        self.initial().close()
        self.directory.rename(self.base / 'original')
        self.directory.symlink_to(self.outside)
        db = connect(self.uri)
        with db:
            db.execute('INSERT INTO evidence VALUES (1)')
        db.close()
        self.assertEqual(list(self.outside.iterdir()), [])
        with sqlite3.connect(self.base / 'original' / 'planning.db') as check:
            self.assertEqual(check.execute('SELECT value FROM evidence').fetchall(), [(1,)])

    def test_main_and_sidecar_links_cannot_create_external_files(self):
        for suffix in ('', '-journal', '-wal', '-shm'):
            with self.subTest(suffix=suffix):
                name = self.directory / ('planning.db' + suffix)
                name.symlink_to(self.outside / ('external' + suffix))
                with self.assertRaises((ValueError, sqlite3.Error)):
                    connect(self.uri)
                name.unlink()
                self.assertEqual(list(self.outside.iterdir()), [])

    def test_journal_link_inserted_after_connect_is_refused_by_sqlite_itself(self):
        db = self.initial()
        (self.directory / 'planning.db-journal').symlink_to(self.outside / 'journal')
        try:
            with self.assertRaises(sqlite3.Error):
                with db:
                    db.execute('INSERT INTO evidence VALUES (1)')
        finally:
            db.close()
        self.assertEqual(list(self.outside.iterdir()), [])

    def test_static_hardlinks_and_special_files_are_refused(self):
        external = self.outside / 'existing'
        external.write_bytes(b'synthetic external bytes')
        local = self.directory / 'planning.db'
        os.link(external, local)
        with self.assertRaises(ValueError):
            connect(self.uri)
        self.assertEqual(external.read_bytes(), b'synthetic external bytes')
        local.unlink()
        os.mkfifo(local, 0o600)
        with self.assertRaises(ValueError):
            connect(self.uri)

    def test_proc_unavailable_is_not_a_plain_path_fallback(self):
        with patch('super_agent.confined_sqlite.os.path.isdir', return_value=False):
            with self.assertRaises(ValueError):
                connect(self.uri)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_normal_production_connection_does_not_register_or_use_the_vfs(self):
        with patch('super_agent.confined_sqlite.require_vfs', side_effect=AssertionError('production')):
            db = connect(self.outside / 'normal.sqlite')
            db.execute('CREATE TABLE normal (n)')
            db.close()


if __name__ == '__main__':
    unittest.main()
