"""决定卡片: an acceptance that can be undone and has a clear recommendation goes on as recommended; the user answers later."""
from pathlib import Path
import sqlite3
import tempfile
import unittest

from super_agent import local_work
from super_agent.local_work import WorkError, WorkLedger
from tests.test_local_work import APPROVAL, COMMIT, OUTLINE, T0, result, review


class DecisionCardTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def begin(self, now):
        return self.ledger.next('r1', '做一个记账小工具', now=now)

    def write_and_review(self, idx, criteria, now):
        write = self.begin(now)
        self.assertEqual((write['action'], write['module']), ('write', idx))
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT, now=now)
        check = self.begin(now)
        self.assertEqual(check['action'], 'review')
        self.ledger.finish('r1', check['step'], 'ok', output=review(results=criteria), now=now)

    def merge(self, idx, now):
        step = self.begin(now)
        self.assertEqual((step['action'], step['module']), ('merge', idx))
        self.ledger.merged('r1', idx, commit='c' * 40, now=now)

    def build(self, *, go_ahead=True, criteria=('pass', 'pass')):
        self.ledger.start('r1', APPROVAL, OUTLINE, go_ahead=go_ahead, now=T0)
        self.write_and_review(0, ('pass',), T0 + 1)
        self.merge(0, T0 + 1)
        self.write_and_review(1, criteria, T0 + 2)
        return self.ledger.state('r1', now=T0 + 3)

    def test_a_clear_recommendation_goes_on_and_holds_the_finish_until_confirmed(self):
        state = self.build()
        module = state['modules'][1]
        self.assertEqual(module['state'], 'done', 'went on as recommended instead of waiting')
        self.assertEqual([(c['result'], c['decided_by'], c['reason']) for c in module['criteria']],
                         [('pass', 'ai', None), ('pass', 'ai', local_work.GOING_NOTE)])
        [card] = state['decisions']
        self.assertEqual((card['module'], card['status'], card['recommended'], card['reversible']), (1, 'going', 0, True))
        self.assertEqual([o['label'] for o in card['options']], ['通过', '不通过，退回重做'])
        self.assertTrue(all(o['consequence'] for o in card['options']))
        self.assertIn('总数一眼能看清', card['question'])
        self.merge(1, T0 + 3)
        held = self.begin(T0 + 4)
        self.assertEqual((held['action'], held['module'], held['decisions']), ('wait_person', 1, 1))
        self.assertFalse(self.ledger.state('r1', now=T0 + 4)['finished'], 'nothing can be put into the project folder yet')
        with self.assertRaisesRegex(WorkError, '还有模块没做完'):
            self.ledger.applied('r1', ['a.js'], now=T0 + 4)
        # the board reads the same card
        listed = self.ledger.list_progress(['r1'], waiting_modules=True)['r1']
        self.assertEqual([c['number'] for c in listed['decisions']], [card['number']])
        state = self.ledger.answer('r1', card['number'], 0, now=T0 + 5)
        self.assertEqual(state['decisions'][0]['status'], 'answered')
        # 决定史: once answered it leaves the board's open cards and is listed under `decided`, with the option taken
        listed = self.ledger.list_progress(['r1'], waiting_modules=True)['r1']
        self.assertNotIn('decisions', listed)
        self.assertEqual([(c['number'], c['chosen'], c['recommended'], c['answered_at']) for c in listed['decided']], [(card['number'], 0, 0, T0 + 5)])
        self.assertEqual(state['modules'][1]['criteria'][1]['decided_by'], 'user')
        self.assertEqual(self.begin(T0 + 6)['action'], 'finished')
        with self.assertRaisesRegex(WorkError, '处理过了'):
            self.ledger.answer('r1', card['number'], 1, '晚了', now=T0 + 7)

    def test_choosing_the_other_option_later_sends_the_module_back_with_the_users_words(self):
        card = self.build()['decisions'][0]
        self.merge(1, T0 + 3)
        with self.assertRaisesRegex(WorkError, '哪里不行'):
            self.ledger.answer('r1', card['number'], 1, '  ', now=T0 + 4)
        state = self.ledger.answer('r1', card['number'], 1, '数字太小，看不清', now=T0 + 4)
        module = state['modules'][1]
        self.assertEqual((module['state'], module['merged']), ('waiting', False))
        self.assertIn('数字太小，看不清', module['problems'][0])
        self.assertEqual((module['criteria'][1]['result'], module['criteria'][1]['decided_by']), ('fail', 'user'))
        again = self.begin(T0 + 5)
        self.assertEqual((again['action'], again['module']), ('write', 1))
        self.assertIn('数字太小，看不清', again['prompt'])

    def test_answer_all_confirms_every_card_that_went_on(self):
        self.build()
        self.merge(1, T0 + 3)
        state = self.ledger.answer_recommended('r1', now=T0 + 4)
        self.assertEqual([c['status'] for c in state['decisions']], ['answered'])
        self.assertEqual(state['decisions'][0]['chosen'], 0)
        self.assertEqual(self.begin(T0 + 5)['action'], 'finished')
        with self.assertRaisesRegex(WorkError, '没有按推荐'):
            self.ledger.answer_recommended('r1', now=T0 + 6)

    def test_no_clear_recommendation_still_waits_and_the_card_recommends_sending_it_back(self):
        state = self.build(criteria=('pass', 'fail'))
        self.assertEqual(state['modules'][1]['state'], 'accepting')
        [card] = state['decisions']
        self.assertEqual((card['status'], card['recommended']), ('waiting', 1))
        self.assertIn('没满足', card['why'])
        # the 待你处理 cards in the project assistant read a waiting card too: its options and recommendation for 等你验收
        listed = self.ledger.list_progress(['r1'], waiting_modules=True)['r1']
        self.assertEqual([(c['number'], c['status'], c['recommended']) for c in listed['decisions']], [(card['number'], 'waiting', 1)])
        self.assertEqual(self.begin(T0 + 4)['action'], 'wait_person')
        state = self.ledger.answer('r1', card['number'], 0, now=T0 + 5)   # the user looked and it is fine after all
        self.assertEqual((state['modules'][1]['state'], state['decisions'][0]['status']), ('done', 'answered'))

    def test_the_old_acceptance_buttons_close_the_card(self):
        state = self.build(criteria=('pass', 'fail'))
        card = state['decisions'][0]
        state = self.ledger.decide('r1', 1, 2, False, '颜色不对', now=T0 + 4)
        closed = state['decisions'][0]
        self.assertEqual((closed['number'], closed['status'], closed['chosen']), (card['number'], 'answered', 1))
        self.assertIn('颜色不对', closed['reason'])

    def test_without_go_ahead_the_module_waits_as_before(self):
        state = self.build(go_ahead=False)
        self.assertEqual(state['modules'][1]['state'], 'accepting')
        self.assertEqual(state['decisions'][0]['status'], 'waiting')
        self.assertFalse(state['go_ahead'])
        state = self.ledger.decide_all('r1', 1, now=T0 + 4)
        self.assertEqual(state['decisions'][0]['status'], 'answered')

    def test_an_older_ledger_gains_the_cards_table(self):
        path = Path(self.dir.name) / 'old.sqlite'
        WorkLedger(path).close()
        with sqlite3.connect(path) as db:
            db.execute('DROP TABLE work_decisions')
        WorkLedger(path).close()
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM work_decisions').fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
