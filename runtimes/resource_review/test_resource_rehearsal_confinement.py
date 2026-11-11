"""A rehearsal may never read or write outside its own root, whatever is linked inside it.

from_arguments() checks --runtime-root, --catalog and --hub-db themselves, but a
rehearsal root can contain links: resource-reviews, state, hub, fake-sdk may point
at a production directory. These tests stand in for production with a directory
of their own, link the rehearsal's subdirectories to it, and require every program
(driver, supervisor, retire) to refuse AND to leave that directory byte for byte
as it was: no new file, no new lock file, no new directory, no changed content.
The programs run as real child processes through their real command lines.

Only files are involved: nothing here needs the hub, Node or the SDK.
"""
import json
import os
from pathlib import Path
import shutil
import stat
import unittest

import rehearsal_support as support
from rehearsal_support import Rehearsal, finish, read_until

needs_node = unittest.skipUnless(support.node_ready(), 'Node 24+ and git required for the pinned hub kernel')

LINKED = ('resource-reviews', 'state', 'hub')


def snapshot(path):
    """Everything under path without following links: kind, size and content of each entry."""
    entries = {}
    for directory, names, files in os.walk(path, followlinks=False):
        for name in names + files:
            entry = Path(directory) / name
            info = entry.lstat()
            content = entry.read_bytes() if stat.S_ISREG(info.st_mode) else None
            entries[str(entry.relative_to(path))] = (stat.S_IFMT(info.st_mode), info.st_size, content)
    return entries


class ConfinementCase(unittest.TestCase):
    def setUp(self):
        self.r = Rehearsal(self, hub=False)
        self.first = self.r.candidates[0]
        # Stands in for the production runtime directory.
        self.outside = self.r.base / 'production-like'
        self.outside.mkdir(mode=0o700)

    def blocked_attempt(self):
        """An attempt that retire would accept, written wherever resource-reviews currently points."""
        self.r.reviews.mkdir(mode=0o700, exist_ok=True)   # parents of mkdir(parents=True) would not be private
        attempt = self.r.reviews / self.first
        attempt.mkdir(mode=0o700, exist_ok=True)
        (attempt / 'authorization.json').write_text('{}')
        return attempt

    def link(self, name):
        """Replace the rehearsal's own directory by a link to a faithful copy outside the root."""
        real, target = self.r.root / name, self.outside / name
        if real.exists():
            shutil.copytree(real, target)
            shutil.rmtree(real)
        else:
            target.mkdir(mode=0o700)
        real.symlink_to(target)
        return target

    def assert_untouched(self, before):
        self.assertEqual(snapshot(self.outside), before, 'the directory outside the rehearsal root changed')


class RetireConfinementTests(ConfinementCase):
    def test_control_without_any_link_retire_works(self):
        self.blocked_attempt()
        done = self.r.retire(self.first)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertTrue((self.r.reviews / self.first / 'retired.json').exists())

    def test_retire_refuses_when_a_directory_it_uses_is_a_link_out_of_the_root(self):
        for name in LINKED:
            with self.subTest(linked=name):
                self.setUp()
                if name == 'resource-reviews':
                    self.link(name)
                    self.blocked_attempt()   # lands inside the linked directory
                else:
                    self.blocked_attempt()
                    self.link(name)
                before = snapshot(self.outside)
                done = self.r.retire(self.first)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assert_untouched(before)


class SupervisorConfinementTests(ConfinementCase):
    def test_supervisor_refuses_a_linked_directory_and_touches_nothing_outside(self):
        for name in LINKED:
            with self.subTest(linked=name):
                self.setUp()
                self.link(name)
                before = snapshot(self.outside)
                done = self.r.supervisor(cycles=2, listen=1)
                self.assertNotEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assert_untouched(before)
                self.assertFalse(self.r.attempt(self.first).exists(), 'no attempt may be started')
                self.assertEqual(self.r.sent(), [])


class DriverConfinementTests(ConfinementCase):
    def test_driver_refuses_a_linked_directory_and_touches_nothing_outside(self):
        for name in LINKED + ('fake-sdk',):
            with self.subTest(linked=name):
                self.setUp()
                self.link(name)
                before = snapshot(self.outside)
                done = self.r.driver(self.first, listen=1)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn('START_FAILED_NO_RETRY', done.stdout)
                self.assertNotIn('LISTENER_STARTING', done.stdout)
                self.assert_untouched(before)
                self.assertFalse(self.r.attempt(self.first).exists(), 'the candidate must not be consumed')

    def test_the_production_role_credentials_are_never_read_through_a_linked_hub_directory(self):
        target = self.link('hub')
        credentials = json.loads((target / 'role-credentials.json').read_text())
        self.assertEqual(credentials['worker']['name'], 'planning')   # a readable, valid copy lies outside
        done = self.r.driver(self.first, listen=1)
        self.assertEqual(done.returncode, 1)
        self.assertNotIn('CONNECTION_READY', done.stdout)   # it must not get as far as using them
        self.assertFalse(self.r.attempt(self.first).exists())


class SwapAfterStartTests(ConfinementCase):
    """Checked again at each use, not only at startup."""

    def test_a_directory_swapped_for_a_link_while_the_supervisor_runs_stops_it(self):
        r = Rehearsal(self, candidates=0, hub=False)   # nothing pending: the supervisor idles and cycles
        outside = r.base / 'production-like'
        outside.mkdir(mode=0o700)
        process = r.spawn_supervisor(cycles=200, interval=0.1)
        try:
            lines, found = read_until(process, 'RESOURCE_QUEUE_IDLE')
            self.assertTrue(found, lines)
            before = snapshot(outside)
            (r.root / 'hub').rename(r.base / 'hub.moved')
            (r.root / 'hub').symlink_to(outside)
            code, output, error = finish(process, timeout=30)
        finally:
            if process.poll() is None:
                process.kill()
        self.assertNotEqual(code, 0, output + error)
        self.assertEqual(snapshot(outside), before)

    @needs_node
    def test_the_attempt_directory_swapped_for_a_link_before_the_commit_is_not_written_through(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        outside = r.base / 'production-like'
        outside.mkdir(mode=0o700)
        waiting = r.spawn_driver(first, listen=40)
        lines, found = read_until(waiting, 'ONE_CARD_SENT_AND_BOUND')
        self.assertTrue(found, lines)
        before = snapshot(outside)
        (r.reviews / first).rename(r.reviews / 'moved-away')
        (r.reviews / first).symlink_to(outside)
        r.click(0)
        code, output, error = finish(waiting)
        self.assertEqual(code, 1, output + error)
        self.assertEqual(snapshot(outside), before)
        self.assertEqual((r.catalog_state(first), r.decisions(first)), ('pending', []))
        self.assertFalse((r.reviews / 'moved-away' / 'completion.json').exists())


class RootAndPermissionTests(ConfinementCase):
    def test_a_root_that_is_itself_a_link_is_refused(self):
        alias = self.r.base / 'alias-of-the-root'
        alias.symlink_to(self.r.root)
        command_root = self.r.root
        self.r.root = alias
        try:
            done = self.r.driver(self.first, listen=1)
        finally:
            self.r.root = command_root
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertNotIn('LISTENER_STARTING', done.stdout)
        self.assertFalse(self.r.reviews.exists())

    def test_directories_open_to_group_or_others_are_refused(self):
        for name in ('hub', 'fake-sdk'):
            with self.subTest(directory=name):
                self.setUp()
                directory = self.r.root / name
                directory.mkdir(exist_ok=True, mode=0o700)
                os.chmod(directory, 0o755)
                done = self.r.driver(self.first, listen=1)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertNotIn('LISTENER_STARTING', done.stdout)
                self.assertFalse(self.r.attempt(self.first).exists())


if __name__ == '__main__':
    unittest.main()
