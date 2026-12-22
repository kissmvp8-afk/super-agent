"""自己补漏掉的模块: a module the outline forgot is proposed while working and joins the plan. Synthetic only; no AI is run."""
import json
from pathlib import Path
import tempfile
import unittest

from super_agent import local_work
from super_agent.local_work import WorkError, WorkLedger
from super_agent.outline_plans import fingerprint, validate

JOBS = {'write': {'provider': 'claude', 'model': 'sonnet'}, 'review': {'provider': 'codex', 'model': None}}
IMPORT = {'folder': 'import-old', 'name': '导入旧账', 'what': '把旧表格读进来', 'why': '没有它，旧账进不来',
          'criteria': ['旧表格的每一行都在']}


def outline(count=2):
    return validate({'goal': '记账小工具', 'questions': [], 'modules': [
        {'name': '模块%d' % n, 'folder': 'm%d' % n, 'what': '做%d' % n, 'criteria': [{'text': '能用', 'check': 'auto'}], 'dispatch': JOBS}
        for n in range(count)]})


def marked(start, end, value):
    return '%s\n%s\n%s' % (start, json.dumps(value, ensure_ascii=False), end)


def wrote(**more):
    return marked(local_work.RESULT_START, local_work.RESULT_END, {'summary': '做好了', 'how_to_try': '打开看', **more})


def checked(**more):
    return marked(local_work.REVIEW_START, local_work.REVIEW_END,
                  {'verdict': 'ok', 'problems': [], 'criteria': [{'index': 1, 'result': 'pass', 'evidence': '看过'}], **more})


class MissingModuleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ledger = WorkLedger(Path(tmp.name) / 'work.sqlite')
        self.addCleanup(self.ledger.close)
        self.now = 1000.0
        self.commits = 0

    def start(self, count=2):
        self.outline = outline(count)
        self.approval = {'version': 1, 'digest': fingerprint(self.outline)}
        self.ledger.start('r', self.approval, self.outline, now=self.now)

    def ahead(self, **options):
        """The next thing that is not putting a finished module into the main work copy."""
        while (step := self.next(**options))['action'] == 'merge':
            self.commits += 1
            self.ledger.merged('r', step['module'], commit='%040x' % (9000 + self.commits), now=self.now)
        return step

    def next(self, **options):
        self.now += 1
        return self.ledger.next('r', '做一个记账小工具', **{'extend': True, **options}, now=self.now)

    def finish(self, step, output, **options):
        self.commits += 1
        more = {'commit': '%040x' % self.commits} if step['action'] == 'write' else {}
        return self.ledger.finish('r', step['step'], 'ok', output=output, now=self.now, **{'extend': True, **more, **options})

    def add(self, step, **options):
        return self.ledger.extend('r', step['number'], True, now=self.now, **{'dispatch': JOBS, 'difficulty': 'normal', **options})

    def drive(self, **options):
        while (step := self.next(**options))['action'] in ('write', 'review', 'merge'):
            if step['action'] == 'merge':
                self.commits += 1
                self.ledger.merged('r', step['module'], commit='%040x' % (9000 + self.commits), now=self.now)
            else:
                self.finish(step, wrote() if step['action'] == 'write' else checked())
        return step

    def state(self):
        return self.ledger.state('r', now=self.now)

    def test_a_writer_gets_the_missing_module_added_waits_for_it_and_goes_on(self):
        self.start()
        first = self.next()
        self.assertIn('new_modules', first['prompt'])
        self.finish(first, wrote(new_modules=[{**IMPORT, 'after': ['m1', 'm0']}], waiting_for=[{'folder': 'import-old', 'why': '要读它的数据'}]))
        step = self.next()
        self.assertEqual((step['action'], step['module']['name'], step['by']['name'], step['changes_goal']), ('extend', '导入旧账', '模块0', False))
        self.assertEqual([p['name'] for p in self.state()['proposals']], ['导入旧账'])
        added = self.add(step)['modules'][2]
        self.assertEqual((added['name'], added['folder'], added['state'], added['difficulty']), ('导入旧账', 'import-old', 'waiting', 'normal'))
        self.assertEqual(added['after'], ['模块1'], 'm0 waits for it: waiting back would never end')
        self.assertEqual(added['added'], {'why': '没有它，旧账进不来', 'by': '模块0'})
        order, prompts = [], {}
        while (step := self.next())['action'] != 'finished':
            if step['action'] == 'merge':
                self.commits += 1
                self.ledger.merged('r', step['module'], commit='%040x' % (9000 + self.commits), now=self.now)
                continue
            if step['action'] == 'write':
                order.append(step['module'])
                prompts[step['module']] = step['prompt']
            self.finish(step, wrote() if step['action'] == 'write' else checked())
        self.assertEqual(order, [1, 2, 0])
        self.assertIn('这次只做模块 3：导入旧账', prompts[2])
        self.assertIn('现在它已经完成', prompts[0])
        self.assertTrue(self.state()['finished'])

    def test_the_approval_still_holds_after_a_module_joined(self):
        self.start()
        self.finish(self.next(), wrote(new_modules=[IMPORT]))
        self.add(self.next())
        self.ledger.stop('r', now=self.now)
        self.assertEqual(self.next()['action'], 'stopped')
        self.assertEqual(len(self.ledger.start('r', self.approval, self.outline, now=self.now)['modules']), 3)
        self.assertEqual(self.drive()['action'], 'finished')

    def test_while_the_user_is_asked_the_rest_goes_on_and_nothing_counts_as_finished(self):
        self.start()
        self.finish(self.next(), wrote(new_modules=[{**IMPORT, 'changes_goal': True}]))
        step = self.next()
        self.assertTrue(step['changes_goal'])
        self.assertEqual(self.drive(asking=[step['number']], final=True)['action'], 'asking')
        self.assertEqual([m['done'] for m in self.state()['modules']], [True, True])
        self.assertFalse(self.state()['finished'])
        self.ledger.extend('r', step['number'], False, reason='用户决定不加', now=self.now)
        with self.assertRaisesRegex(WorkError, '已经决定过'):
            self.add(step)
        self.assertEqual(self.drive()['action'], 'finished')

    def test_turned_down_whoever_waits_goes_on_without_it_and_it_is_not_proposed_again(self):
        self.start()
        self.finish(self.next(), wrote(new_modules=[IMPORT], waiting_for=[{'folder': 'import-old', 'why': '要它'}]))
        self.ledger.extend('r', self.next()['number'], False, reason='用户决定不加', now=self.now)
        step = self.next()
        self.assertEqual((step['action'], step['module']), ('write', 0))
        self.assertIn('不会加进来（用户决定不加）', step['prompt'])
        self.assertNotIn('现在它已经完成', step['prompt'])
        self.finish(step, wrote(new_modules=[IMPORT]))
        self.assertEqual(self.state()['proposals'], [])

    def test_checkers_and_the_first_look_at_the_whole_product_may_propose_too(self):
        self.start()
        self.finish(self.next(), wrote())
        check = self.next()
        while check['action'] != 'review':
            self.finish(check, wrote())
            check = self.next()
        self.assertIn('new_modules', check['prompt'])
        self.finish(check, checked(new_modules=[IMPORT]))
        self.add(self.ahead())
        look = self.drive(final=True)
        self.assertEqual(look['action'], 'final')
        self.assertIn('new_modules', look['prompt'])
        report = lambda look, **more: self.ledger.final('r', look['version'], look['provider'], extend=True, now=self.now, output=marked(
            local_work.FINAL_START, local_work.FINAL_END, {'verdict': 'ok', 'problems': [], **more}))
        self.assertEqual(report(look, new_modules=[{**IMPORT, 'folder': 'export', 'name': '导出'}])['outcome'], 'changes')
        self.assertIsNone(self.add(self.next())['modules'][3]['added']['by'])
        look = self.drive(final=True)
        self.assertNotIn('new_modules', look['prompt'], 'the last look adds nothing: it would never be looked at')
        report(look, new_modules=[{**IMPORT, 'folder': 'more', 'name': '更多'}])
        self.assertEqual(self.drive(final=True)['action'], 'finished')
        self.assertEqual(len(self.state()['modules']), 4)

    def test_bad_known_or_unasked_proposals_are_dropped_and_never_fail_the_step(self):
        self.start()
        step = self.finish(self.next(), wrote(new_modules=['x', {**IMPORT, 'folder': '../x'}, {**IMPORT, 'why': ''}, {**IMPORT, 'criteria': []},
                                                           {**IMPORT, 'folder': 'm1'}]))
        self.assertEqual(step['outcome'], 'ok')
        self.finish(self.next(), checked(new_modules=[IMPORT]), extend=False)
        self.assertEqual(self.state()['proposals'], [])
        self.assertNotIn('new_modules', self.ahead(extend=False)['prompt'])

    def test_a_change_after_delivery_stays_the_size_the_user_asked_for(self):
        self.start()
        self.assertEqual(self.drive()['action'], 'finished')
        self.ledger.applied('r', ['a.txt'], now=self.now)
        self.ledger.tweak('r', 0, '按钮大一点', now=self.now)
        self.ledger.start('r', self.approval, self.outline, now=self.now)
        step = self.next()
        self.assertNotIn('new_modules', step['prompt'])
        self.finish(step, wrote(new_modules=[IMPORT]))
        self.assertEqual(self.state()['proposals'], [])

    def test_a_name_already_taken_gets_a_number(self):
        self.start()
        self.finish(self.next(), wrote(new_modules=[{**IMPORT, 'name': '模块1'}]))
        self.assertEqual(self.add(self.next())['modules'][2]['name'], '模块1（2）')


if __name__ == '__main__':
    unittest.main()
