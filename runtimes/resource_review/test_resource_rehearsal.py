"""The queue end to end in an isolated rehearsal: real child processes through their
real command lines, a real hub kernel on a port of its own, the fake SDK, synthetic
data only. See rehearsal_support. Nothing here can reach production: the runtime
refuses every production location when it runs as a rehearsal."""
import fcntl
import sys
import unittest

import rehearsal_support as support
from rehearsal_support import Rehearsal, finish, read_until, wait_for

SENT = 'ATHENA_RESOURCE_REVIEW_ONE_CARD_SENT_AND_BOUND'
needs_node = unittest.skipUnless(support.node_ready(), 'Node 24+ and git required for the pinned hub kernel')


@needs_node
class SendAndAnswerTests(unittest.TestCase):
    def test_send_click_and_commit_in_one_run(self):
        for choice, expected in enumerate(('selected', 'rejected', 'deferred')):
            with self.subTest(choice=choice):
                r = Rehearsal(self)
                first = r.candidates[0]
                r.click(choice)
                done = r.driver(first, listen=20)
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertIn('PLANNING_RESUMED_NO_EXECUTION', done.stdout)
                self.assertEqual(r.catalog_state(first), expected)
                self.assertEqual(r.marker(first, 'completion.json')['resource_state'], expected)
                self.assertEqual(len(r.sent()), 1)
                self.assertEqual((r.phase(first), r.send_states(first)), ('completed', ['delivered']))
                self.assertEqual(r.global_next_calls(), 0)
                self.assertEqual(r.read_classification(first), 'done')

    def test_owner_sees_two_lines_and_three_buttons_only(self):
        r = Rehearsal(self)
        r.click(0)
        self.assertEqual(r.driver(r.candidates[0], listen=20).returncode, 0)
        card = r.sent()[0]
        self.assertEqual(card['receive_id'], support.OPERATOR)
        div = [element for element in card['content']['elements'] if element['tag'] == 'div'][0]
        self.assertEqual(div['text']['content'], '能干什么：在终端协助写代码\n优点：开源，便于定制')
        buttons = [element for element in card['content']['elements'] if element['tag'] == 'action'][0]['actions']
        self.assertEqual([button['text']['content'] for button in buttons], ['入库', '拒绝', '稍后看'])
        shown = str(card['content'])
        for hidden in ('rehearsal/project', 'Apache-2.0', 'resource-choice', '完整分析'):
            self.assertNotIn(hidden, shown)

    def test_a_click_from_someone_else_decides_nothing(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        (r.sdk).mkdir(parents=True, exist_ok=True)
        (r.sdk / 'clicks').mkdir(exist_ok=True)
        (r.sdk / 'clicks' / 'stranger.json').write_text('{"choice": 0, "event_id": "stranger", "operator": "ou_stranger"}')
        done = r.driver(first, listen=2)
        self.assertIn('CALLBACK_REJECTED', done.stdout)
        self.assertIn('EXPIRED_NO_RESEND', done.stdout)
        self.assertEqual((r.catalog_state(first), r.decisions(first)), ('pending', []))
        self.assertEqual(r.read_classification(first), 'resume')


@needs_node
class ListeningTests(unittest.TestCase):
    def test_direct_sender_cannot_send_a_second_card_after_listener_expires(self):
        r = Rehearsal(self, candidates=2)
        first, second = r.candidates
        sent = r.driver(first, listen=1)
        self.assertEqual(sent.returncode, 0, sent.stdout + sent.stderr)
        refused = r.driver(second, listen=1)
        self.assertEqual(refused.returncode, 1, refused.stdout + refused.stderr)
        self.assertEqual(len(r.sent()), 1)
        self.assertFalse(r.attempt(second).exists())
        r.click(0)
        completed = r.driver(first, '--resume-sent', listen=10)
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        self.assertEqual(r.catalog_state(first), 'selected')
        next_card = r.driver(second, listen=1)
        self.assertEqual(next_card.returncode, 0, next_card.stdout + next_card.stderr)
        self.assertEqual(len(r.sent()), 2)

    def test_timeout_then_resume_never_sends_again(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        expired = r.driver(first, listen=1)
        self.assertEqual(expired.returncode, 0, expired.stdout + expired.stderr)
        self.assertIn('EXPIRED_NO_RESEND', expired.stdout)
        self.assertEqual((len(r.sent()), r.phase(first), r.catalog_state(first)), (1, 'sent', 'pending'))
        self.assertEqual(r.read_classification(first), 'resume')
        r.click(2)
        resumed = r.driver(first, '--resume-sent', listen=20, hub_db=False)   # listening needs no hub database
        self.assertEqual(resumed.returncode, 0, resumed.stdout + resumed.stderr)
        self.assertEqual((r.catalog_state(first), len(r.sent())), ('deferred', 1))
        self.assertEqual(r.read_classification(first), 'done')

    def test_resume_is_refused_for_an_attempt_that_was_never_delivered(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        r.send_mode('timeout')
        r.driver(first)
        r.send_mode('ok')
        refused = r.driver(first, '--resume-sent', hub_db=False)
        self.assertEqual(refused.returncode, 1)
        self.assertEqual(len(r.sent()), 1)

    def test_a_retired_attempt_is_never_listened_to_again(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        self.assertEqual(r.driver(first, listen=1).returncode, 0)   # delivered, nobody answered
        self.assertEqual(r.read_classification(first), 'resume')
        (r.attempt(first) / 'retired.json').write_text('{}')
        r.click(0)
        refused = r.driver(first, '--resume-sent', listen=5, hub_db=False)
        self.assertEqual(refused.returncode, 1)
        self.assertNotIn('LISTENER_STARTING', refused.stdout)
        self.assertTrue((r.sdk / 'clicks' / 'click.json').exists(), 'the click must not have been consumed')
        self.assertEqual((r.catalog_state(first), len(r.sent())), ('pending', 1))

    def test_a_second_listener_cannot_start_while_one_is_waiting(self):
        r = Rehearsal(self, candidates=2)
        first, second = r.candidates
        waiting = r.spawn_driver(first, listen=40)
        lines, found = read_until(waiting, SENT)
        self.assertTrue(found, lines)
        other = r.driver(second, listen=2)
        self.assertEqual(other.returncode, 1)
        self.assertIn('START_FAILED_NO_RETRY', other.stdout)
        self.assertFalse(r.attempt(second).exists(), 'a refused start must not consume the candidate')
        self.assertEqual(len(r.sent()), 1)
        r.click(0)
        code, output, error = finish(waiting)
        self.assertEqual(code, 0, error[-1500:])
        self.assertEqual(r.catalog_state(first), 'selected')

    def test_a_held_listener_lock_refuses_before_anything_happens(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        with open(r.root / 'state' / 'listener.lock', 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            refused = r.driver(first)
        self.assertEqual(refused.returncode, 1)
        self.assertFalse(r.attempt(first).exists())
        self.assertEqual((r.sent(), r.catalog_state(first)), ([], 'pending'))
        self.assertEqual(r.driver(first, listen=1).returncode, 0)   # and it was not consumed
        self.assertEqual(len(r.sent()), 1)


@needs_node
class CommitInterruptionTests(unittest.TestCase):
    RECOVER = ("import sys, resource_queue_card_review as driver\n"
               "driver.main(sys.argv[1:])\n"
               "print('SDK_IMPORTED=' + str('lark_oapi' in sys.modules))\n")

    def recover(self, r, candidate):
        import subprocess
        command = [sys.executable, '-c', self.RECOVER, '--candidate', candidate, '--recover-commit',
                   *r.arguments(hub_db=False)]
        return subprocess.run(command, capture_output=True, text=True, timeout=60, env=r.environment(), cwd=support.REPOSITORY)

    def interrupted(self, fault):
        r = Rehearsal(self)
        first = r.candidates[0]
        r.click(0)
        crashed = r.driver(first, listen=20, fault=fault)
        self.assertEqual(crashed.returncode, 70, crashed.stdout + crashed.stderr)   # the process died, it did not fail
        self.assertEqual((r.phase(first), len(r.sent())), ('completed', 1))
        self.assertEqual(r.read_classification(first), 'commit')
        # Recovery needs neither the hub nor any credential: take both away first.
        r.stop_hub()
        r.roles.unlink()
        return r, first

    def test_crash_after_the_answer_was_recorded_but_before_the_catalog(self):
        r, first = self.interrupted('before-catalog')
        self.assertEqual((r.catalog_state(first), r.decisions(first)), ('pending', []))
        done = self.recover(r, first)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn('SDK_IMPORTED=False', done.stdout)
        self.assertEqual((r.catalog_state(first), r.marker(first, 'completion.json')['resource_state']), ('selected', 'selected'))
        self.assertEqual(len(r.sent()), 1)
        self.assertEqual(r.read_classification(first), 'done')

    def test_crash_after_the_catalog_but_before_the_completion_marker(self):
        r, first = self.interrupted('before-marker')
        self.assertEqual((r.catalog_state(first), r.marker(first, 'completion.json')), ('selected', None))
        self.assertEqual(r.read_classification(first), 'commit')
        done = self.recover(r, first)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(r.read_classification(first), 'done')
        self.assertEqual(len(r.decisions(first)), 1)

    def test_a_retired_attempt_is_not_recovered(self):
        r, first = self.interrupted('before-marker')
        (r.attempt(first) / 'retired.json').write_text('{}')
        refused = self.recover(r, first)
        self.assertEqual(refused.returncode, 1)
        self.assertNotIn('RECOVERED', refused.stdout)
        self.assertIsNone(r.marker(first, 'completion.json'))

    def test_recovering_twice_changes_nothing(self):
        r, first = self.interrupted('before-marker')
        self.assertEqual(self.recover(r, first).returncode, 0)
        marker = (r.attempt(first) / 'completion.json').read_bytes()
        self.assertEqual(self.recover(r, first).returncode, 0)
        self.assertEqual((r.attempt(first) / 'completion.json').read_bytes(), marker)
        self.assertEqual((len(r.decisions(first)), len(r.sent())), (1, 1))

    def test_supervisor_finishes_an_interrupted_commit_and_moves_to_the_next_card(self):
        r = Rehearsal(self, candidates=2)
        first, second = r.candidates
        r.click(1)
        self.assertEqual(r.driver(first, listen=20, fault='before-marker').returncode, 70)
        run = r.supervisor(cycles=3, listen=1)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(r.read_classification(first), 'done')
        self.assertEqual(r.catalog_state(first), 'rejected')
        self.assertIn('RESOURCE_QUEUE_COMMIT', run.stdout)
        self.assertEqual((len(r.sent()), r.phase(second)), (2, 'sent'))   # the next card went out only after


@needs_node
class UnknownSendTests(unittest.TestCase):
    def test_an_unknown_send_blocks_the_queue_and_is_never_repeated(self):
        for mode in ('timeout', 'reject', 'wrong-chat'):
            with self.subTest(mode=mode):
                r = Rehearsal(self, candidates=2)
                first, second = r.candidates
                r.send_mode(mode)
                stopped = r.driver(first)
                self.assertEqual(stopped.returncode, 1, stopped.stdout)
                self.assertIn('STOPPED_RECONCILE_NO_RESEND', stopped.stdout)
                self.assertEqual((len(r.sent()), r.send_states(first)), (1, ['attempted']))
                self.assertEqual(r.read_classification(first), 'blocked')
                # Restarting, cycling and re-running never produce another card.
                r.send_mode('ok')
                again = r.driver(first)
                self.assertEqual(again.returncode, 1)
                self.assertEqual(r.driver(first, '--resume-sent', hub_db=False).returncode, 1)
                run = r.supervisor(cycles=3, listen=1)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                self.assertIn('RESOURCE_QUEUE_BLOCKED', run.stdout)
                self.assertEqual(len(r.sent()), 1)
                self.assertFalse(r.attempt(second).exists(), 'the waiting candidate must stay untouched')

    def test_only_a_human_closure_lets_the_queue_continue(self):
        r = Rehearsal(self, candidates=2)
        first, second = r.candidates
        r.send_mode('timeout')
        r.driver(first)
        r.send_mode('ok')
        with open(r.root / 'state' / 'listener.lock', 'w') as lock:   # a sender is still alive
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(r.retire(first).returncode, 1)
        self.assertEqual(r.read_classification(first), 'blocked')
        closed = r.retire(first)
        self.assertEqual(closed.returncode, 0, closed.stdout + closed.stderr)
        self.assertEqual(r.read_classification(first), 'retired')
        self.assertEqual(r.driver(first).returncode, 1)   # a closed attempt cannot be driven again
        r.click(0)
        run = r.supervisor(cycles=2, listen=20)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual((r.catalog_state(first), r.catalog_state(second)), ('pending', 'selected'))
        self.assertEqual(len(r.sent()), 2)


@needs_node
class ProjectionChangeTests(unittest.TestCase):
    def test_one_hub_write_between_the_reads_is_read_again(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        r.click(0)
        done = r.driver(first, listen=20, fault='projection-change-once')
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual((r.catalog_state(first), len(r.sent())), ('selected', 1))

    def test_a_projection_that_keeps_moving_leaves_the_attempt_unsent_and_recoverable(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        stopped = r.driver(first, listen=20, fault='projection-change-always')
        self.assertEqual(stopped.returncode, 3, stopped.stdout + stopped.stderr)
        self.assertIn('CARD_NOT_SELECTED_UNSENT', stopped.stdout)
        self.assertEqual((len(r.sent()), r.phase(first), r.send_states(first)), (0, 'question_acknowledged', []))
        self.assertTrue(r.attempt(first).is_dir())   # the directory exists; it is never deleted to retry
        self.assertEqual(r.read_classification(first), 'unsent')
        r.click(0)
        recovered = r.driver(first, '--send-unsent', listen=20)
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        self.assertEqual((r.catalog_state(first), len(r.sent())), ('selected', 1))

    def test_supervisor_retries_a_bounded_number_of_times_then_blocks(self):
        r = Rehearsal(self)
        first = r.candidates[0]
        run = r.supervisor(cycles=7, interval=0.05, listen=1, fault='projection-change-always')
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(run.stdout.count('CARD_NOT_SELECTED_UNSENT'), 4)   # one send, three bounded retries
        self.assertIn('RESOURCE_QUEUE_UNSENT', run.stdout)
        self.assertIn('RESOURCE_QUEUE_BLOCKED', run.stdout)
        self.assertEqual((r.sent(), r.read_classification(first)), ([], 'blocked'))
        # A new process cannot silently reset an exhausted recovery budget.
        r.click(0)
        later = r.supervisor(cycles=3, listen=1)
        self.assertEqual(later.returncode, 0, later.stdout + later.stderr)
        self.assertNotIn('CARD_NOT_SELECTED_UNSENT', later.stdout)
        self.assertEqual((r.catalog_state(first), len(r.sent())), ('pending', 0))
        closed = r.retire(first)
        self.assertEqual(closed.returncode, 0, closed.stdout + closed.stderr)
        self.assertEqual(r.read_classification(first), 'retired')
        final = r.supervisor(cycles=1, listen=1)
        self.assertIn('RESOURCE_QUEUE_IDLE', final.stdout)
        self.assertEqual(r.sent(), [])

    def test_the_state_the_old_driver_left_behind_is_blocked_and_refused(self):
        # c5c8234 moved the ledger phase BEFORE selecting the card, so a failed
        # selection left 'card_claim_attempted'. That is not provably unsent.
        r = Rehearsal(self)
        first = r.candidates[0]
        r.driver(first, fault='projection-change-always')
        database = r.planning(first)
        with database:
            database.execute("UPDATE athena_active_task SET phase='card_claim_attempted'")
        database.close()
        self.assertEqual(r.read_classification(first), 'blocked')
        refused = r.driver(first, '--send-unsent')
        self.assertEqual(refused.returncode, 1)
        self.assertEqual(r.sent(), [])
        self.assertEqual(r.phase(first), 'card_claim_attempted')


class LayoutTests(unittest.TestCase):
    def test_nested_sdk_link_refuses_cli_before_any_write(self):
        r = Rehearsal(self, hub=False)
        outside = r.base / 'outside'
        outside.mkdir()
        r.sdk.symlink_to(outside, target_is_directory=True)
        result = r.driver(r.candidates[0], hub_db=False)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertFalse(r.reviews.exists())

    """Files only: no hub, no Node needed."""

    def test_sending_needs_the_hub_database_and_does_not_consume_the_candidate(self):
        r = Rehearsal(self, hub=False)
        first = r.candidates[0]
        r.roles.unlink()
        done = r.driver(first, hub_db=False)
        self.assertEqual(done.returncode, 1)
        self.assertFalse(r.attempt(first).exists())
        self.assertEqual(r.sent(), [])

    def test_the_driver_refuses_to_mix_modes_and_unknown_candidates(self):
        r = Rehearsal(self, hub=False)
        self.assertEqual(r.driver(r.candidates[0], '--resume-sent', '--send-unsent', hub_db=False).returncode, 1)
        self.assertEqual(r.driver('../escape', hub_db=False).returncode, 1)

    def test_a_custom_location_without_rehearsal_never_runs(self):
        import subprocess
        r = Rehearsal(self, hub=False)
        command = [sys.executable, str(support.HERE / 'resource_queue_card_review.py'), '--candidate', r.candidates[0],
                   '--runtime-root', str(r.root)]
        done = subprocess.run(command, capture_output=True, text=True, env=r.environment(), cwd=support.REPOSITORY)
        self.assertEqual(done.returncode, 1)
        self.assertFalse(r.reviews.exists())


if __name__ == '__main__':
    unittest.main()
