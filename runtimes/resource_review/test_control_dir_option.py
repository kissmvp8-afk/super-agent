"""--control-dir: the driver only reads a control directory a person wrote, only in an isolated rehearsal, and production stays HOLD.

Parsing and layout checks need no Node. The driver runs (real child process, real hub kernel, fake SDK, synthetic data) need Node.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
import time
import unittest

import rehearsal_support as support
import resource_review_runtime as rt
from rehearsal_support import Rehearsal
from super_agent.command_inbox import Source
from tests.run_control import HOLD, authorize, write_control

needs_node = unittest.skipUnless(support.node_ready(), 'Node 24+ and git required for the pinned hub kernel')
REPOSITORY = Path(__file__).resolve().parents[2]


def parse(*arguments):
    parser = argparse.ArgumentParser()
    rt.add_arguments(parser)
    return rt.from_arguments(parser.parse_args(list(arguments)))


class ParsingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / 'runtime'
        self.root.mkdir(mode=0o700)
        (self.root / 'control').mkdir(mode=0o700)
        (self.base / 'elsewhere').mkdir(mode=0o700)
        (self.root / 'link').symlink_to(self.base / 'elsewhere')
        self.rehearsal = ['--rehearsal', '--runtime-root', str(self.root), '--catalog', str(self.base / 'c.sqlite'),
                          '--hub-url', 'http://127.0.0.1:39999']

    def test_production_refuses_the_option_and_the_gate_is_off(self):
        with self.assertRaises(rt.RuntimeConfigError):
            parse('--control-dir', str(self.root / 'control'))
        production = parse()
        self.assertEqual((production.control_dir, production.run_protocol, production.send_protocol, production.listen_protocol), (None, False, False, False))

    def test_a_production_runtime_can_never_report_the_gate_on(self):
        for control in (None, self.root / 'control', Path('/etc')):
            runtime = rt.Runtime(rt.PRODUCTION_ROOT, rt.PRODUCTION_CATALOG, rt.PRODUCTION_HUB_URL, None, False, 840, None, control)
            self.assertIs(runtime.run_protocol, False)
            self.assertIs(runtime.send_protocol, False)
            self.assertIs(runtime.listen_protocol, False)

    def test_a_rehearsal_without_the_option_has_the_gate_off(self):
        runtime = parse(*self.rehearsal)
        self.assertEqual((runtime.control_dir, runtime.run_protocol, runtime.send_protocol, runtime.listen_protocol), (None, False, False, False))

    def test_a_rehearsal_with_a_directory_inside_its_root_has_the_gate_on(self):
        runtime = parse(*self.rehearsal, '--control-dir', str(self.root / 'control'))
        self.assertEqual((runtime.control_dir, runtime.run_protocol, runtime.send_protocol, runtime.listen_protocol), (self.root / 'control', True, True, True))

    def test_directories_that_are_not_a_real_directory_inside_the_root_are_refused(self):
        for label, value in (('outside', self.base / 'elsewhere'), ('the root itself', self.root), ('a link', self.root / 'link'),
                             ('relative', Path('control')), ('production', rt.PRODUCTION_ROOT / 'control')):
            with self.subTest(label=label), self.assertRaises(rt.RuntimeConfigError):
                parse(*self.rehearsal, '--control-dir', str(value))

    def test_a_path_that_cannot_even_be_examined_is_refused_not_raised(self):
        # CI runs as a user that may not look inside the production tree; this must not depend on who runs the test.
        from unittest import mock
        with mock.patch('pathlib.Path.lstat', side_effect=PermissionError('denied')), \
                mock.patch('os.lstat', side_effect=PermissionError('denied')), \
                self.assertRaises(rt.RuntimeConfigError):
            parse(*self.rehearsal, '--control-dir', str(rt.PRODUCTION_ROOT / 'control'))

    def test_children_are_given_the_option_only_in_a_rehearsal(self):
        rehearsal = parse(*self.rehearsal, '--control-dir', str(self.root / 'control'))
        self.assertEqual(rt.forwarded(rehearsal)[rt.forwarded(rehearsal).index('--control-dir') + 1], str(self.root / 'control'))
        self.assertNotIn('--control-dir', rt.forwarded(parse(*self.rehearsal)))
        self.assertNotIn('--control-dir', rt.forwarded(parse()))

    def test_no_shipped_file_writes_a_control_document(self):
        """Only planning_hold reads control.json; elsewhere it appears only in help text. Nothing shipped writes one."""
        lines = []
        for directory in ('super_agent', 'tools', 'runtimes'):
            for path in (REPOSITORY / directory).rglob('*.py'):
                if path.name.startswith('test_'):
                    continue
                for number, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
                    if 'control.json' in line:
                        lines.append((str(path.relative_to(REPOSITORY)), number, line))
        for file, number, line in lines:
            if file == 'super_agent/planning_hold.py':
                self.assertNotRegex(line, r"open\(.*(O_WRONLY|O_RDWR|O_CREAT|'w'|\"w\")|write_text|write_bytes", file)
            else:
                self.assertTrue('help=' in line or line.lstrip().startswith(('control_dir:', '#')) and '#' in line,
                                '%s:%d (only help text or a comment may mention it)' % (file, number))
        self.assertIn('super_agent/planning_hold.py', {file for file, _, _ in lines})
        text = (REPOSITORY / 'super_agent/planning_hold.py').read_text(encoding='utf-8')
        reader = text.split('def _read_document')[1].split('def load_control')[0]
        for forbidden in ('O_WRONLY', 'O_RDWR', 'O_CREAT', 'O_TRUNC', 'write'):
            self.assertNotIn(forbidden, reader)


@needs_node
class DriverTests(unittest.TestCase):
    def nothing_happened(self, r, candidate, done):
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn('规划领取已暂停', done.stdout + done.stderr)
        self.assertEqual(r.sent(), [])
        self.assertFalse((r.attempt(candidate) / 'planning.db').exists() and r.planning(candidate).execute(
            "SELECT count(*) FROM sqlite_master WHERE name='athena_active_task'").fetchone()[0]
            and r.planning(candidate).execute('SELECT count(*) FROM athena_active_task').fetchone()[0])

    def test_without_an_authorization_nothing_is_claimed_or_sent(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        (r.control / 'control.json').unlink()
        self.nothing_happened(r, first, r.driver(first))

    def test_hold_a_foreign_command_and_an_expired_window_all_refuse(self):
        owner = Source('tenant', 'hermes', 'chat', 'ou_command_owner')
        cases = {'hold': lambda r: write_control(r.control, HOLD),
                 'foreign command': lambda r: authorize(r.control, ['resource-review-' + 'f' * 64], [owner]),
                 'expired': lambda r: authorize(r.control, ['resource-review-' + r.candidates[0]], [owner], ttl=1)}
        for label, change in cases.items():
            with self.subTest(label=label):
                r = Rehearsal(self)
                change(r)
                self.nothing_happened(r, r.candidates[0], r.driver(r.candidates[0]))

    def test_a_full_run_leaves_the_control_directory_untouched(self):
        r = Rehearsal(self)
        first = r.candidates[0]

        # The harness plays the operator: it alone writes control documents (the v1 claim authorization at the start, then one RUN v2
        # document naming the previewed card for its send and its answer). The driver only waits for and reads them. So after the run the directory must hold
        # exactly the last document the harness wrote, with its private mode and nothing else; a write by the driver would change it.
        from tests.run_control import control_bytes
        initial = control_bytes(r.control)
        self.assertEqual(json.loads(initial)['protocol'], 1)
        r.click(0)
        done = r.driver(first, listen=20)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(len(r.sent()), 1)
        self.assertEqual(len(r.written), 1)   # one v3 document: this candidate's card
        # The linearization lock is OUTSIDE the control directory (super_agent/control_lock.py, stable_lock.py): only the document
        # is inside it, and the lock file sits next to it in the parent.
        self.assertEqual(sorted(p.name for p in r.control.iterdir()), ['control.json'])
        from super_agent.control_lock import lock_path
        self.assertTrue(Path(lock_path(r.control)).is_file())
        self.assertEqual(control_bytes(r.control), r.written[-1])
        self.assertEqual(oct((r.control / 'control.json').stat().st_mode & 0o777), '0o600')
        self.assertEqual(json.loads(r.written[-1])['protocol'], 3)   # the card's send and its answer, for the fixed operator


    def test_without_a_document_naming_the_card_the_question_is_published_but_nothing_is_sent(self):
        """A v1 claim authorization lets the task be claimed and its question published; it never lets the card go out."""
        r = Rehearsal(self, authorize_sends=False)
        first = r.candidates[0]
        r.click(0)
        done = r.driver(first, listen=2, timeout=120)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertEqual(r.sent(), [])
        self.assertEqual((r.phase(first), r.send_states(first)), ('question_acknowledged', []))


if __name__ == '__main__':
    unittest.main()
