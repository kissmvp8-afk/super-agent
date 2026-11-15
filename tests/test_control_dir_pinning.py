"""The control directory is reached from / one component at a time without following symlinks, then read through its descriptor.

A symlink at any level of the path refuses (not only at the last one); relative paths and '.'/'..' components refuse; and a directory
swapped on the path after it was opened cannot redirect the read, because the file is opened relative to the pinned descriptor.
"""
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock

from tests.run_control import HOLD, run_document, write_control
from super_agent.command_inbox import Source
from super_agent.planning_hold import (PlanningHoldDenied, load_control, read_control, require_planning_consumption,
                                       require_run_authorization)

OWNER = Source('tenant', 'app', 'chat', 'owner')


class ControlDirectoryPinningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()
        self.real = self.base / 'real' / 'control'
        self.real.mkdir(parents=True)
        write_control(self.real, HOLD)

    def refused(self, root):
        with self.assertRaises((OSError, ValueError)):
            load_control(root)
        with self.assertRaises(PlanningHoldDenied) as caught:
            require_run_authorization(root, run_protocol=True)
        self.assertEqual(caught.exception.reason, 'control_unavailable')

    def test_the_plain_path_still_reads(self):
        self.assertEqual(load_control(self.real), HOLD)
        self.assertEqual(read_control(self.real), ('hold', None))

    def test_a_symlink_at_an_intermediate_level_refuses(self):
        (self.base / 'link').symlink_to(self.base / 'real')
        self.refused(self.base / 'link' / 'control')

    def test_a_symlink_as_the_control_directory_itself_refuses(self):
        (self.base / 'control-link').symlink_to(self.real)
        self.refused(self.base / 'control-link')

    def test_a_symlinked_control_file_refuses(self):
        other = self.base / 'other'
        other.mkdir(mode=0o700)
        write_control(other, HOLD)
        (self.real / 'control.json').unlink()
        (self.real / 'control.json').symlink_to(other / 'control.json')
        self.refused(self.real)

    def test_relative_paths_and_dot_components_refuse(self):
        for root in ('relative/control', str(self.real) + '/../control', str(self.real) + '/.', Path('control')):
            with self.subTest(root=root):
                self.refused(root)

    def test_a_directory_swapped_after_it_was_opened_cannot_redirect_the_read(self):
        """Between pinning the directory and opening control.json, an attacker renames the directory away and puts one with a RUN
        document at the same path. The read still goes to the pinned directory (HOLD)."""
        attacker = self.base / 'attacker'
        attacker.mkdir(mode=0o700)
        write_control(attacker, run_document(['cmd'], [OWNER], granted_at=time.time() - 60))
        real_open = os.open
        swapped = []

        def swapping_open(path, flags, mode=0o777, *, dir_fd=None):
            if path == 'control.json' and dir_fd is not None and not swapped:
                os.rename(self.real, self.base / 'real' / 'moved-away')
                os.rename(attacker, self.real)
                swapped.append(True)
            return real_open(path, flags, mode, dir_fd=dir_fd)
        with mock.patch('super_agent.planning_hold.os.open', side_effect=swapping_open):
            kind, _ = read_control(self.real)
        self.assertEqual((swapped, kind), ([True], 'hold'))
        # Without the swap hook, the same path now really is the attacker's directory, and is read as such:
        self.assertEqual(read_control(self.real)[0], 'run')
        with self.assertRaises(PlanningHoldDenied):   # and still refused for the claim: the gate is off
            require_planning_consumption(self.real, command_id='cmd')


if __name__ == '__main__':
    unittest.main()
