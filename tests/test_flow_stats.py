"""流程统计 (super_agent/flow_stats.py): what formats, limits and questions cost a request, counted and never acted on."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from super_agent import flow_stats, local_work
from super_agent.local_work import WorkLedger
from super_agent.outline_plans import fingerprint
from tests.test_local_work import APPROVAL, COMMIT, OUTLINE, T0, result, review

HELPERS = [{'provider': 'kimi', 'model': None}]


class CauseTests(unittest.TestCase):
    def test_every_message_the_ledger_raises_for_an_unreadable_report_is_a_format_problem(self):
        broken = [
            lambda: local_work.parse_result(None), lambda: local_work.parse_result('做好了'),
            lambda: local_work.parse_result('%s\n{"a":1,"a":2}\n%s' % (local_work.RESULT_START, local_work.RESULT_END)),
            lambda: local_work.parse_result('%s\nnot json\n%s' % (local_work.RESULT_START, local_work.RESULT_END)),
            lambda: local_work.parse_result(result(summary='')),
            lambda: local_work.parse_result(result(parts='x')),
            lambda: local_work.parse_result(result(waiting_for='x')),
            lambda: local_work.parse_result(result(contract_changes='x')),
            lambda: local_work.parse_result(result(messages=[{'to': 1}])),
            lambda: local_work.parse_review(review(verdict='maybe'), 1),
            lambda: local_work.parse_review(review(verdict='changes'), 1),
            lambda: local_work.parse_review(review(results=()), 1),
        ]
        seen = 0
        for call in broken:
            try:
                call()
            except local_work.WorkError as error:
                seen += 1
                self.assertEqual(flow_stats.cause_of(str(error)), 'format', str(error))
        self.assertGreaterEqual(seen, 8)   # the rest are read leniently: a bad extra line is dropped, the report stands

    def test_time_quota_rounds_and_everything_else(self):
        for text, cause in {
            'AI 太久没有完成（超过 45 分钟），已停止': 'time', 'AI 太久没有回答，已停止': 'time',
            'Claude 的额度用完了': 'quota', 'HTTP 429 Too Many Requests': 'quota',
            'Kimi 没有正常完成（可能需要重新登录，或额度用完了）': 'program',   # it did not say: not counted as a used-up quota
            'AI 连续 2 次没能完成这一步：AI 的汇报格式不对': 'format',
            'AI 连续 2 次没能完成这一步：AI 太久没有完成（超过 15 分钟），已停止': 'time',
            '换了一家 AI 换思路修了 2 次还是没通过：测试没过': 'rounds',
            'ChatGPT 需要重新登录': 'program', '': 'program', None: 'program',
        }.items():
            self.assertEqual(flow_stats.cause_of(text), cause, text)


class LedgerStatsTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / 'work.sqlite'
        self.ledger = WorkLedger(self.path)
        self.now = T0

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def tick(self):
        self.now += 10
        return self.now

    def step(self, helpers=(), **answer):
        step = self.ledger.next('r1', '记账', helpers=helpers, now=self.tick())
        self.ledger.finish('r1', step['step'], now=self.tick(), **answer)
        return step

    def write(self, helpers=()):
        return self.step(helpers, outcome='ok', output=result(), commit=COMMIT, files=[])

    def test_none_before_the_work_starts_and_zeros_when_nothing_went_wrong(self):
        self.assertIsNone(self.ledger.flow_stats('r1'))
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        self.write()
        self.step(outcome='ok', output=review())
        stats = self.ledger.flow_stats('r1')
        self.assertEqual((stats['steps'], sum(stats['lost'].values()), stats['asked']), (2, 0, {'stops': 0, 'cards': 0, 'judged': 0}))
        self.assertEqual(stats['first_pass'], {'passed': 1, 'modules': 1})

    def test_an_unreadable_check_stops_the_module_and_the_user_sets_it_going(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        self.write()
        for _ in range(local_work.MAX_FAILURES):
            self.step(outcome='ok', output='看过了，没问题')
        stats = self.ledger.flow_stats('r1')
        self.assertEqual(stats['lost'], {'format': 2, 'time': 0, 'quota': 0, 'program': 0})
        self.assertEqual((stats['stops']['user']['format'], stats['asked']['stops']), (1, 1))   # still open: it waits for the user
        stopped = self.now
        self.assertEqual(stats['waits'], [[stopped, None]])
        self.ledger.retry('r1', 0, now=self.tick())
        self.assertEqual(self.ledger.flow_stats('r1')['waits'], [[stopped, self.now]])
        stats = self.ledger.flow_stats('r1')
        self.assertEqual((stats['stops']['user']['format'], sum(stats['stops']['ai'].values())), (1, 0))

    def test_a_takeover_by_another_ai_or_by_the_app_never_counts_as_asking_the_user(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        for _ in range(local_work.MAX_FAILURES):
            self.step(outcome='failed', message='AI 太久没有完成（超过 45 分钟），已停止')
        self.write(HELPERS)   # next() fails over to the helper by itself
        stats = self.ledger.flow_stats('r1')
        self.assertEqual((stats['stops']['ai']['time'], stats['asked']['stops']), (1, 0))
        for _ in range(local_work.MAX_FAILURES):
            self.step(outcome='failed', message='Claude 的额度用完了')
        self.ledger.retry('r1', 0, by='ai', now=self.tick())
        stats = self.ledger.flow_stats('r1')
        self.assertEqual(stats['waits'], [])
        self.assertEqual((stats['stops']['ai']['quota'], stats['asked']['stops'], stats['lost']['quota']), (1, 0, 2))

    def test_the_round_limit_is_counted_once_for_the_takeover_and_once_when_it_reaches_the_user(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        for _ in range(local_work.MAX_ROUNDS):
            self.write(HELPERS)
            self.step(HELPERS, outcome='ok', output=review('changes', ['还是不对'], ('fail',)))
        self.assertEqual(self.ledger.flow_stats('r1')['stops']['ai']['rounds'], 1)
        for _ in range(local_work.MAX_RESCUES):
            self.write(HELPERS)
            self.step(HELPERS, outcome='ok', output=review('changes', ['还是不对'], ('fail',)))
        stats = self.ledger.flow_stats('r1')
        self.assertEqual((stats['stops']['ai']['rounds'], stats['stops']['user']['rounds']), (1, 1))
        self.assertEqual(stats['first_pass'], {'passed': 0, 'modules': 1})

    def test_only_codes_counts_and_times_come_out(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        self.step(outcome='failed', message='秘密路径 /home/someone 打不开')
        self.assertNotIn('秘密', json.dumps(self.ledger.flow_stats('r1'), ensure_ascii=False))

    def test_a_ledger_from_before_gets_the_table_and_keeps_its_rows(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        self.step(outcome='failed', message='AI 的汇报格式不对')
        self.ledger.close()
        old = sqlite3.connect(self.path)
        old.execute('DROP TABLE work_stops')
        old.commit()
        old.close()
        self.ledger = WorkLedger(self.path)
        stats = self.ledger.flow_stats('r1')
        self.assertEqual((stats['steps'], stats['lost']['format'], stats['asked']['stops']), (1, 1, 0))


if __name__ == '__main__':
    unittest.main()
