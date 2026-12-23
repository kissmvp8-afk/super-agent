"""具体步骤 (2026-12-15): the request list can carry one line per module, so a floor's steps list each module and /model 模块2 can
name one, before the work starts too (the outline's modules)."""
from pathlib import Path
import tempfile
import unittest

from super_agent.local_work import WorkLedger
from tests.test_local_work import APPROVAL, COMMIT, OUTLINE, T0, result, review


class ModuleLinesTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def test_modules_are_listed_only_when_asked_for(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        plain = self.ledger.list_progress(['r1', 'r2'])
        self.assertNotIn('modules', plain['r1'])
        listed = self.ledger.list_progress(['r1', 'r2'], modules=True)
        names = [m['name'] for m in OUTLINE['modules']]
        self.assertEqual([{k: m[k] for k in ('index', 'name', 'state')} for m in listed['r1']['modules']],
                         [{'index': n, 'name': name, 'state': 'waiting'} for n, name in enumerate(names)])
        self.assertEqual(listed['r1']['modules'][0]['what'], ' '.join(OUTLINE['modules'][0]['what'].split())[:200])
        self.assertNotIn('modules', listed['r2'], 'a request whose work never started has no module lines here')
        self.assertEqual(listed['r1']['attention'], plain['r1']['attention'], 'the counts are the same either way')


    def test_each_module_says_what_it_is_for_what_was_written_and_what_the_check_found(self):
        # 2026-12-15 用户：不只是训练，每个模块也要写清楚改了什么、查出什么
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        write = self.ledger.next('r1', '做一个记账小工具', now=T0 + 1)
        self.ledger.finish('r1', write['step'], 'ok', output=result(summary='加了记账表单和本地保存\n第二行不显示'), commit=COMMIT,
                           files=['app.js', 'index.html'], now=T0 + 2)
        check = self.ledger.next('r1', '做一个记账小工具', now=T0 + 3)
        self.ledger.finish('r1', check['step'], 'ok', output=review(verdict='changes', problems=['金额可以填负数'], results=('fail',)), now=T0 + 4)
        first = self.ledger.list_progress(['r1'], modules=True)['r1']['modules'][0]
        self.assertEqual(first['wrote'], '加了记账表单和本地保存')
        self.assertEqual(first['files'], ['app.js', 'index.html'])
        self.assertEqual(first['problems'][0], '金额可以填负数')
        self.assertEqual(first['round'], 2)
        self.assertEqual((first['writer'], first['criteria']), (write['provider'], len(OUTLINE['modules'][0]['criteria'])))

    def test_each_module_says_who_ran_it_with_which_model_and_effort_how_long_and_what_it_waits_for(self):
        # 2026-12-17 用户：每一步谁做、哪个模型、用了什么思考强度都要画出来（步骤树）
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        write = self.ledger.next('r1', '做一个记账小工具', now=T0 + 1)
        self.ledger.finish('r1', write['step'], 'ok', output=result(summary='加了记账表单'), commit=COMMIT, files=['app.js'],
                           provider=write['provider'], model='claude-opus-5-5', effort='high', now=T0 + 61)
        check = self.ledger.next('r1', '做一个记账小工具', now=T0 + 62)
        self.ledger.finish('r1', check['step'], 'ok', output=review(verdict='ok'), effort='medium', now=T0 + 92)
        mods = self.ledger.list_progress(['r1'], modules=True)['r1']['modules']
        first = mods[0]
        self.assertEqual(first['write_run'], {'provider': write['provider'], 'model': 'claude-opus-5-5', 'effort': 'high'})
        self.assertEqual(first['check_run']['provider'], check['provider'])
        self.assertEqual(first['check_run'].get('effort'), 'medium')
        self.assertEqual(first['took'], 90.0, 'the write (60 s) and the check (30 s)')
        waits = [m for m, src in zip(mods, OUTLINE['modules']) if src.get('after')]
        self.assertTrue(waits and all(isinstance(i, int) for m in waits for i in m['after']), 'a module that waits for another names it by index')
        self.assertNotIn('after', mods[0], 'a module that waits for nothing has no after')

    def test_the_steps_of_a_module_are_told_in_order_and_whether_another_module_was_worked_on_meanwhile(self):
        # 2026-12-23 并行过程卡 (desktop/src/run-lanes.js): a card only when two modules really went side by side
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)

        def step(no, idx, start, end):
            self.ledger.db.execute('INSERT INTO work_steps (request_id, step_no, idx, kind, round, grant_no, provider, started_at, finished_at, outcome) '
                                   "VALUES ('r1', ?, ?, 'write', 1, 1, 'claude', ?, ?, ?)", (no, idx, start, end, 'ok' if end else None))
        mods = lambda: self.ledger.list_progress(['r1'], modules=True)['r1']['modules']
        step(1, 0, 10, 20)
        step(2, 1, 20, 30)
        self.assertEqual([m.get('beside') for m in mods()[:2]], [None, None], 'one after another')
        self.assertEqual([(s['at'], s['end'], s['outcome']) for s in mods()[0]['log']], [(10, 20, 'ok')])
        step(3, 0, 25, None)
        self.assertEqual([m.get('beside') for m in mods()[:2]], [True, True], 'the one going on now counts')
        for n in range(4, 14):
            step(n, 1, 100 + n, 100.5 + n)
        self.assertEqual((len(mods()[1]['log']), mods()[1]['log_before']), (8, 3))


if __name__ == '__main__':
    unittest.main()
