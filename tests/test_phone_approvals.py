import copy
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from super_agent.phone_approvals import PhoneApprovals
from super_agent.workflow import Workflow, WorkflowError


class FakeHubWorkerTransport:
    """In-memory stand-in for authenticated result/next-work, NOT a channel."""
    def __init__(self):
        self.asks = []
    def report_result(self, result):
        self.asks.extend(copy.deepcopy(result['ask']))
        return {'rejected': []}
    def owner_answer(self, index=0, card=1, choice=0):
        ask = self.asks[index]
        return dict(card=card, title=ask['title'], options=ask['options'], choice=choice,
                    text=None, about=ask['about'], by='owner', at='2026-11-05T11:00:00Z')


class PhoneApprovalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'work.db'
        self.w = Workflow(self.path)
        self.w.create('task', 'Build a module')
        self.w.submit_revision('task', 'a' * 40)
        self.w.review('task', 'a' * 40, 'pass', b'review evidence', 'review-1')
        self.a = PhoneApprovals(self.w, answerers=('owner',))
        self.hub = FakeHubWorkerTransport()
        self.ask = self.a.prepare('task', '确认该版本进入下一开发阶段')
        self.hub.report_result({'outcome': 'done', 'ask': [self.ask]})
        self.answer = self.hub.owner_answer()
    def tearDown(self):
        self.w.close()
        self.tmp.cleanup()
    def test_result_ask_contract_and_pending_not_approval(self):
        self.assertEqual(set(self.ask), {'title','text','options','key','about'})
        self.assertIn('a' * 40, self.ask['text'])
        self.assertEqual(self.w.db.execute('SELECT state FROM phone_approvals').fetchone()[0], 'pending')
        self.assertEqual(self.w.task('task')['state'], 'review_passed')
    def test_accept_exact_version_is_not_execution(self):
        result = self.a.accept_answer(self.answer)
        self.assertEqual(result['state'], 'approved')
        self.assertFalse(result['execution_verified'])
        self.assertEqual(self.w.task('task')['state'], 'review_passed')
    def test_button_choice_accepts_empty_and_whitespace_text(self):
        for index, text in enumerate(('', '   ', '\t\n', '批准并记录说明')):
            with self.subTest(text=text):
                ask = self.a.prepare('task', f'button-text-{index}')
                answer = dict(self.answer, about=ask['about'], card=index+10, text=text)
                self.assertEqual(self.a.accept_answer(answer)['state'], 'approved')
    def test_free_text_alone_is_not_button_approval(self):
        for choice in (None, '', True):
            with self.subTest(choice=choice):
                answer = dict(self.answer, choice=choice, text='批准')
                with self.assertRaises(WorkflowError): self.a.accept_answer(answer)
    def test_invalid_answer_text_is_refused(self):
        for text in (0, False, [], {}, 'x'*4001):
            with self.subTest(text_type=type(text).__name__):
                with self.assertRaises(WorkflowError):
                    self.a.accept_answer(dict(self.answer, text=text))
    def test_reject(self):
        self.answer['choice'] = 1
        self.assertEqual(self.a.accept_answer(self.answer)['state'], 'rejected')
    def test_prepare_is_idempotent(self):
        self.assertEqual(self.a.prepare('task', '确认该版本进入下一开发阶段'), self.ask)
        self.assertEqual(len(self.w.db.execute('SELECT * FROM phone_approvals').fetchall()), 1)
    def test_replay_survives_restart(self):
        self.a.accept_answer(self.answer)
        self.w.close()
        self.w = Workflow(self.path)
        self.a = PhoneApprovals(self.w, answerers=('owner',))
        self.assertTrue(self.a.accept_answer(self.answer)['duplicate'])
        self.assertEqual(self.w.db.execute("SELECT count(*) FROM events WHERE kind='phone_confirmation_decided'").fetchone()[0], 1)
    def test_conflicting_click_refused(self):
        self.a.accept_answer(self.answer)
        self.answer['choice'] = 1
        with self.assertRaises(WorkflowError): self.a.accept_answer(self.answer)
    def test_changed_card_replay_refused(self):
        self.a.accept_answer(self.answer)
        self.answer['card'] = 2
        with self.assertRaises(WorkflowError): self.a.accept_answer(self.answer)
    def test_no_card_reissue_after_decision(self):
        self.a.accept_answer(self.answer)
        with self.assertRaises(WorkflowError): self.a.prepare('task', '确认该版本进入下一开发阶段')
    def test_untrusted_wrong_or_missing_fields(self):
        for field, value in [('by','intruder'),('about','unknown'),('title','different'),
                             ('options',['批准']),('choice',True),('choice',None),
                             ('card',True),('card',0),('card',9007199254740992)]:
            with self.subTest(field=field, value=value):
                changed = dict(self.answer, **{field:value})
                with self.assertRaises(WorkflowError): self.a.accept_answer(changed)
        for answer in [{'changed':True}, {'state':'decided'}, {'ref':'om_fake'}, {}]:
            with self.assertRaises(WorkflowError): self.a.accept_answer(answer)
    def test_stale_revision_or_state_refused(self):
        for revision, state in [('b'*40,'review_passed'),('a'*40,'building')]:
            self.w.db.execute('UPDATE tasks SET current_revision=?,state=? WHERE id=?',(revision,state,'task'))
            with self.assertRaises(WorkflowError): self.a.accept_answer(self.answer)
    def test_stale_replay_is_not_usable_approval(self):
        self.a.accept_answer(self.answer)
        self.w.db.execute("UPDATE tasks SET current_revision=? WHERE id='task'", ('b'*40,))
        with self.assertRaises(WorkflowError): self.a.accept_answer(self.answer)
    def test_building_task_cannot_request(self):
        self.w.create('building', 'Not yet reviewed')
        with self.assertRaises(WorkflowError): self.a.prepare('building', 'Deploy')
    def test_answer_card_cannot_bind_two_requests(self):
        self.a.accept_answer(self.answer)
        second = self.a.prepare('task', '不同事项')
        self.hub.report_result({'outcome':'done','ask':[second]})
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError): self.a.accept_answer(self.hub.owner_answer(index=1))
        self.assertEqual(self.w.db.execute("SELECT count(*) FROM phone_approvals WHERE state='pending'").fetchone()[0], 1)
    def test_concurrent_replay_only_one_decision(self):
        def consume(_):
            w = Workflow(self.path)
            try:
                return PhoneApprovals(w, answerers=('owner',)).accept_answer(self.answer)
            finally:
                w.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(consume, range(2)))
        self.assertEqual(sum(not r['duplicate'] for r in results), 1)
    def test_database_failure_rolls_back_decision_and_event(self):
        self.w.db.execute("CREATE TRIGGER fail_decision BEFORE INSERT ON events WHEN NEW.kind='phone_confirmation_decided' BEGIN SELECT RAISE(ABORT,'test'); END")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError): self.a.accept_answer(self.answer)
        self.assertEqual(self.w.db.execute('SELECT state,card FROM phone_approvals').fetchone(), ('pending',None))
    def test_two_tasks_independent(self):
        self.w.create('other', 'Other module')
        self.w.submit_revision('other', 'b'*40)
        self.w.review('other', 'b'*40, 'pass', b'other review', 'review')
        self.hub.report_result({'outcome':'done','ask':[self.a.prepare('other','确认版本')]})
        self.a.accept_answer(self.hub.owner_answer(index=1,card=2,choice=1))
        self.assertEqual(self.a.accept_answer(self.answer)['state'], 'approved')

if __name__ == '__main__':
    unittest.main()
