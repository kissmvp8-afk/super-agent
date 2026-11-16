"""Answer consumption and revocation are linearized by the control lock (super_agent/control_lock.py).

PlanningIdentityBridge.accept / claim_resume and the identity workbench's batch hold the SHARED control lock from the RUN v3 read
until their COMMIT; a writer replaces the control document under the EXCLUSIVE lock. So a revocation either lands before the read
(the consumption refuses, nothing is written) or waits until the consumption's commit is durable (the consumption is ordered before
it). The final check names the card, the tenant, the operator AND the installation's decision chat.
"""
import json
import os
import stat
from pathlib import Path
import tempfile
import threading
import time
import unittest

from tests import test_planning_identity as identity_fixture
from tests.historical_planning_fixture import historical_answer_control
from tests import lock_probe
from tests.run_control import HOLD, answer_grant, authorize, authorize_v3, write_control
from super_agent import control_lock
from super_agent.command_inbox import Source
from super_agent.planning_hold import PlanningHoldDenied, require_planning_consumption
from super_agent.first_module import PlanningClaimPaused, PlanningError
from super_agent.planning_identity import PlanningIdentityBridge

OPERATOR = ('tenant', 'decision-chat', 'ou_decision_owner')


class AnswerGrantLinearizationTests(unittest.TestCase):
    setUp = identity_fixture.PlanningIdentityTests.setUp
    tearDown = identity_fixture.PlanningIdentityTests.tearDown
    bind = identity_fixture.PlanningIdentityTests.bind
    proof = identity_fixture.PlanningIdentityTests.proof

    def count(self, table):
        return self.gate.db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]

    def nothing_consumed(self):
        self.assertEqual((self.count('planning_answers'), self.count('planning_identity_events'),
                          len(self.knowledge.list_entries(self.context, self.scope))), (0, 0, 0))
        self.assertFalse(self.gate.db.in_transaction)

    def revoke_during(self, owner, name):
        """Right after owner.name returns (writes done, COMMIT not yet), start a revocation in ANOTHER PROCESS (tests/lock_probe.py)
        and synchronize on what it reports: its non-blocking attempt must find the lock held ('blocked'), it then waits ('waiting'),
        and it must not report 'written' within a bounded 1 s while the consumption is still open. The consuming thread stays the
        database's own thread; the revoker is joined (bounded) after the commit."""
        seen = {}
        original = getattr(owner, name)

        def wrapped(*args, **kwargs):
            result = original(*args, **kwargs)
            revoker = lock_probe.Writer(self, self.intake.control_dir, HOLD)
            revoker.expect('started')
            seen['first_attempt'] = revoker.expect('blocked').split()[0]
            revoker.expect('waiting')
            seen['still_blocked_inside_the_consumption'] = revoker.silent_for(1.0)
            seen['revoker'] = revoker
            return result
        setattr(owner, name, wrapped)
        self.addCleanup(setattr, owner, name, original)
        return seen

    # -- the linearization point ------------------------------------------------------------------------------
    def test_a_revocation_after_the_last_read_and_before_the_commit_waits_and_is_ordered_after(self):
        binding = self.bind()
        seen = self.revoke_during(self.answers, '_accept_answer_locked')
        receipt = self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(seen['first_attempt'], 'blocked')                 # the lock was held while the consumption was open
        self.assertTrue(seen['still_blocked_inside_the_consumption'])      # nothing was written before the commit
        seen['revoker'].expect('written')                                   # and the revocation made progress right after it
        self.assertEqual(seen['revoker'].finish(), 0)
        self.assertEqual(receipt['status'], 'decision_recorded')   # ordered before the revocation: recorded
        self.assertEqual(self.count('planning_answers'), 1)
        with self.assertRaises(PlanningClaimPaused):                # everything after the revocation refuses
            self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'pending')

    def test_a_revocation_waiting_on_a_resume_claim_is_ordered_after_it(self):
        binding = self.bind()
        self.bridge.accept(self.proof(binding), context=self.context)
        seen = self.revoke_during(self.answers, '_claim_resume_locked')
        result = self.bridge.claim_resume(binding['binding_id'], binding['version'], context=self.context)
        self.assertEqual(seen['first_attempt'], 'blocked')
        self.assertTrue(seen['still_blocked_inside_the_consumption'])
        seen['revoker'].expect('written')
        self.assertEqual(seen['revoker'].finish(), 0)
        self.assertEqual(result['command_id'], 'cmd')
        self.assertEqual(self.gate.db.execute('SELECT resume_state FROM planning_answers').fetchone()[0], 'claimed')

    def test_a_revocation_before_the_read_refuses_and_writes_nothing(self):
        binding = self.bind()
        write_control(self.intake.control_dir, HOLD)
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(caught.exception.reason, 'hold')
        self.nothing_consumed()
        historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)   # authorized again: the same answer is accepted once
        self.assertEqual(self.bridge.accept(self.proof(binding), context=self.context)['status'], 'decision_recorded')

    def test_the_locked_steps_refuse_without_the_shared_lock(self):
        binding = self.bind()
        with self.gate.db:
            self.gate.db.execute('BEGIN IMMEDIATE')
            with self.assertRaisesRegex(PlanningError, 'shared control lock'):
                self.bridge._accept_verified_locked(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_a_missing_lock_file_refuses(self):
        binding = self.bind()
        os.unlink(control_lock.lock_path(self.intake.control_dir))
        with self.assertRaises(PlanningClaimPaused) as caught:
            self.bridge.accept(self.proof(binding), context=self.context)
        self.assertEqual(caught.exception.reason, 'control_unavailable')
        self.nothing_consumed()

    # -- what the final check names ---------------------------------------------------------------------------
    def test_the_same_authorization_id_for_another_chat_is_refused(self):
        binding = self.bind()
        for name, operator in (('another chat', ('tenant', 'another-chat', 'ou_decision_owner')),
                               ('another operator', ('tenant', 'decision-chat', 'someone-else')),
                               ('another tenant', ('other', 'decision-chat', 'ou_decision_owner'))):
            with self.subTest(case=name):
                historical_answer_control(self.intake, 'cmd', 'os', operator)   # same authorization id every time
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.bridge.accept(self.proof(binding), context=self.context)
                self.assertEqual(caught.exception.reason, 'answer_not_authorized')
                self.nothing_consumed()

    def test_a_bridge_without_the_installations_decision_chat_consumes_nothing(self):
        binding = self.bind()
        unbound = PlanningIdentityBridge(self.answers, verifier=identity_fixture.TestOnlyVerifier(), decision_endpoint=self.endpoint,
                                         authorities=['trusted-verifier'])
        with self.assertRaises(PlanningClaimPaused):
            unbound.accept(self.proof(binding), context=self.context)
        self.nothing_consumed()

    def test_gates_off_or_another_card_refuse_before_any_write(self):
        binding = self.bind()
        for name, (stop, reason) in {
                'gates off': (lambda: setattr(self.intake, 'listen_protocol', False), 'control_unavailable'),
                'another card': (lambda: authorize_v3(self.intake.control_dir, ['cmd'], [self.source], [],
                                                      [answer_grant('cmd', 'os', 'b' * 64, OPERATOR)]), 'card_changed')}.items():
            with self.subTest(case=name):
                historical_answer_control(self.intake, 'cmd', 'os', OPERATOR)
                stop()
                with self.assertRaises(PlanningClaimPaused) as caught:
                    self.bridge.accept(self.proof(binding), context=self.context)
                self.assertEqual(caught.exception.reason, reason)
                self.nothing_consumed()

    def test_a_writer_in_another_process_is_excluded_while_a_consumer_holds_the_shared_lock_and_then_progresses(self):
        with control_lock.shared(self.intake.control_dir):
            writer = lock_probe.Writer(self, self.intake.control_dir, HOLD)
            writer.expect('blocked')
            writer.expect('waiting')
            self.assertTrue(writer.silent_for(1.0))   # bounded: it did not get the lock while the shared one is held
        writer.expect('written')                      # progress once the consumer is done
        self.assertEqual(writer.finish(), 0)


class DirectoryIdentityTests(unittest.TestCase):
    """The lock and the read are on one directory: replacing the directory behind a held lock can never pair the old directory's
    lock with the new directory's document (super_agent/control_lock.py, "One directory identity")."""
    OWNER = Source('tenant', 'app', 'chat', 'owner')

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.control = self.base / 'control'
        authorize(self.control, ['cmd'], [self.OWNER])

    def consume(self):
        return require_planning_consumption(self.control, command_id='cmd', run_protocol=True)

    def replace_directory(self, document=None):
        """What an operator who skips the protocol does: rename the directory away and put another one in its place, writing its
        document directly (no lock: the lock is held by the consumer under test)."""
        from tests.run_control import run_document
        os.rename(self.control, self.base / 'control.old')
        self.control.mkdir(mode=0o700)
        if document is None:
            document = run_document(['cmd'], [self.OWNER], granted_at=time.time() - 60, authorization_id='auth-test')
        path = self.control / 'control.json'
        path.write_text(json.dumps(document))
        path.chmod(0o600)

    def test_without_a_replacement_the_locked_read_works(self):
        with control_lock.shared(self.control):
            self.assertEqual(self.consume().id, 'auth-test')

    def test_replacing_the_directory_behind_the_lock_refuses_the_read(self):
        with control_lock.shared(self.control):
            self.replace_directory()   # the new directory holds an authorization too: it must not be read under the old lock
            with self.assertRaises(PlanningHoldDenied) as caught:
                self.consume()
        self.assertEqual(caught.exception.reason, 'control_unavailable')

    def test_the_old_directory_is_not_read_through_the_new_path_either(self):
        with control_lock.shared(self.control):
            self.replace_directory(HOLD)   # a revocation written into the replacement directory
            with self.assertRaises(PlanningHoldDenied):
                self.consume()   # refused as unavailable: not the old document, not the new one

    def test_a_replacement_before_the_lock_is_locked_and_read_consistently(self):
        self.replace_directory()
        with control_lock.shared(self.control):
            self.assertEqual(self.consume().id, 'auth-test')   # both lock and read are on the new directory

    def test_the_read_goes_through_the_pinned_descriptor(self):
        """Even a rename-and-restore of the same directory is the same inode, so it reads; a different inode never does."""
        with control_lock.shared(self.control):
            os.rename(self.control, self.base / 'moved')
            with self.assertRaises(PlanningHoldDenied):
                self.consume()   # the path leads nowhere
            os.rename(self.base / 'moved', self.control)
            self.assertEqual(self.consume().id, 'auth-test')

    def test_the_lock_is_outside_the_directory_so_a_replacement_cannot_split_it(self):
        """Regression (fails with a lock file inside the control directory): a consumer holds the shared lock; the directory is
        replaced by one with its own files; a writer in another process must STILL be excluded, because both use one lock file in
        the parent, and once it gets the lock it writes into the directory now in force."""
        lock = control_lock.lock_path(self.control)
        self.assertEqual(os.path.dirname(lock), str(self.base))
        self.assertNotIn(self.control.name + '.control.lock', os.listdir(self.control))
        before = os.stat(lock).st_ino
        with control_lock.shared(self.control):
            self.replace_directory()   # a whole new generation of the directory
            self.assertEqual(os.stat(lock).st_ino, before)   # the lock file did not move with it
            writer = lock_probe.Writer(self, self.control, HOLD)
            writer.expect('blocked')                          # excluded across the replacement
            writer.expect('waiting')
            self.assertTrue(writer.silent_for(1.0))
        writer.expect('written')
        self.assertEqual(writer.finish(), 0)
        with self.assertRaises(PlanningHoldDenied):
            self.consume()   # the directory in force now says HOLD
        old = json.loads((self.base / 'control.old' / 'control.json').read_text())
        self.assertEqual(old['mode'], 'run')   # the replaced generation was not written

    def test_a_holder_that_waited_while_the_parent_was_replaced_refuses(self):
        """The parent is the stable anchor; if it is replaced while a holder waits for the lock, the holder refuses."""
        from unittest import mock
        from super_agent import stable_lock
        holder = lock_probe.Holder(self, self.control)
        holder.expect('held')
        waiting, outcome, real_wait = threading.Event(), {}, stable_lock._wait

        def wait(*args, **kwargs):
            waiting.set()   # the consumer has pinned the parent and opened the lock file: now it waits
            return real_wait(*args, **kwargs)

        def consumer():
            try:
                with stable_lock.held(self.control, purpose='control', exclusive=False, timeout=20):
                    outcome['held'] = True
            except stable_lock.LockUnavailable as error:
                outcome['refused'] = str(error)
        with mock.patch.object(stable_lock, '_wait', wait):
            thread = threading.Thread(target=consumer)
            thread.start()
            self.assertTrue(waiting.wait(10))
            os.rename(self.base, str(self.base) + '-old')   # the whole parent is replaced while the consumer waits
            self.addCleanup(lambda: os.path.exists(str(self.base) + '-old') and os.rename(str(self.base) + '-old', self.base)
                            if not self.base.exists() else None)
            self.base.mkdir(mode=0o700)
            holder.release()
            holder.expect('released')
            thread.join(20)
        self.assertFalse(thread.is_alive())
        self.assertIn('parent directory was replaced', outcome.get('refused', ''))
        os.rmdir(self.base)
        os.rename(str(self.base) + '-old', self.base)

    def test_a_lock_file_that_is_not_private_refuses_the_consumer(self):
        lock = control_lock.lock_path(self.control)
        for mode in (0o644, 0o640, 0o700):
            with self.subTest(mode=oct(mode)):
                os.chmod(lock, mode)
                with self.assertRaises(PlanningHoldDenied):
                    with control_lock.shared(self.control):
                        self.fail('a consumer must not trust a shared-writable lock file')
        os.chmod(lock, 0o600)
        write_control(self.control, HOLD)   # the writer repairs the mode it creates (0600)
        self.assertEqual(stat.S_IMODE(os.stat(lock).st_mode), 0o600)

    def test_the_writer_writes_through_the_locked_descriptor(self):
        """The document is replaced inside the directory the writer locked and opened, and atomically (temp + rename)."""
        write_control(self.control, HOLD)
        self.assertEqual(sorted(os.listdir(self.control)), ['control.json'])
        self.assertEqual(stat.S_IMODE(os.stat(self.control / 'control.json').st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(control_lock.lock_path(self.control)).st_mode), 0o600)

    def test_one_normalized_key_for_every_spelling_of_the_path(self):
        """Regression (the anchor used str(Path(...)) while the lock used abspath): whatever spelling the consumer locked with, a
        read with another spelling goes through the same anchor, so a replacement behind the lock is refused for all of them."""
        spellings = [str(self.control), str(self.control) + '/', str(self.control.parent) + '//' + self.control.name,
                     str(self.control.parent / '.' / self.control.name), str(self.control.parent / 'x' / '..' / self.control.name)]
        cwd = os.getcwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.base)
        spellings.append(self.control.name)   # relative
        for locked in spellings:
            for read in spellings:
                with self.subTest(locked=locked, read=read):
                    with control_lock.shared(locked):
                        self.assertTrue(control_lock.holding(read))
                        os.rename(self.control, self.base / 'moved')
                        try:
                            with self.assertRaises(PlanningHoldDenied):   # read through the anchor: the path leads nowhere now
                                require_planning_consumption(read, command_id='cmd', run_protocol=True)
                        finally:
                            os.rename(self.base / 'moved', self.control)
                        self.assertEqual(require_planning_consumption(read, command_id='cmd', run_protocol=True).id, 'auth-test')

    def test_a_symlink_at_any_level_of_the_control_path_refuses(self):
        link = self.base / 'link'
        link.symlink_to(self.control)
        parent = self.base / 'parent'
        parent.symlink_to(self.base)
        for path in (link, parent / 'control'):
            with self.subTest(path=str(path)), self.assertRaises(PlanningHoldDenied) as caught:
                with control_lock.shared(path):
                    self.fail('the lock must not be taken through a link')
            self.assertEqual(caught.exception.reason, 'control_unavailable')
            with self.subTest(writer=str(path)), self.assertRaises(PlanningHoldDenied):
                with control_lock.exclusive(path, timeout=0.2):
                    self.fail('the writer must not lock through a link')

    def test_no_control_directory_raises_the_callers_refusal(self):
        for refusal in (PlanningClaimPaused, PlanningHoldDenied):
            with self.subTest(refusal=refusal.__name__), self.assertRaises(refusal) as caught:
                with control_lock.shared(None, refusal=refusal):
                    self.fail('no lock without a directory')
            self.assertEqual(caught.exception.reason, 'control_unavailable')
        with self.assertRaises(PlanningHoldDenied):
            with control_lock.exclusive(None):
                pass
        self.assertFalse(control_lock.holding(None))

    def test_the_anchor_is_released_with_the_lock(self):
        from super_agent.planning_hold import _anchors
        with control_lock.shared(self.control):
            self.assertTrue(_anchors.pinned)
            with control_lock.shared(self.control):   # nested: same anchor, no second lock
                self.assertEqual(len(_anchors.pinned), 1)
            self.assertTrue(_anchors.pinned)
        self.assertEqual(_anchors.pinned, {})
        self.assertEqual(self.consume().id, 'auth-test')   # outside the lock the path read still works


if __name__ == '__main__':
    unittest.main()
