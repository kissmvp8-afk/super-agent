"""Run the flat-module runtime suites from the standard test entry point.

runtimes/heracles and runtimes/resource_review are deployed as directories of
top-level modules, so their tests import siblings by bare name. Each suite runs
in its own interpreter with that directory first on the path and this
repository's super_agent package behind it.
"""
import os
from pathlib import Path
import re
import subprocess
import sys
import unittest

from tests.test_confined_sqlite import vfs_unavailable_reason

REPOSITORY = Path(__file__).resolve().parent.parent


def run_suite(name):
    directory = REPOSITORY / 'runtimes' / name
    environment = dict(os.environ, PYTHONDONTWRITEBYTECODE='1',
                       PYTHONPATH=os.pathsep.join([str(directory), str(REPOSITORY)]))
    done = subprocess.run([sys.executable, '-W', 'ignore', '-m', 'unittest', 'discover',
                           '-s', str(directory), '-p', 'test_*.py'],
                          cwd=REPOSITORY, env=environment, capture_output=True, text=True)
    return done.returncode, done.stderr


class RuntimeSuiteTests(unittest.TestCase):
    def check(self, name, minimum):
        code, output = run_suite(name)
        self.assertEqual(code, 0, output[-4000:])
        match = re.search(r'Ran (\d+) tests', output)
        self.assertIsNotNone(match, output[-2000:])
        # A suite that silently stops discovering tests must not pass.
        self.assertGreaterEqual(int(match.group(1)), minimum)

    def test_heracles_receiver(self):
        self.check('heracles', 61)

    # The resource review runtime keeps its rehearsal databases behind the
    # confined SQLite VFS and refuses to start without it (fail closed).
    @unittest.skipIf(vfs_unavailable_reason(), vfs_unavailable_reason())
    def test_resource_review_queue(self):
        self.check('resource_review', 139)


if __name__ == '__main__':
    unittest.main()
