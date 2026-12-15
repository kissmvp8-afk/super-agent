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


if __name__ == '__main__':
    unittest.main()
