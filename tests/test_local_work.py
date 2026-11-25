"""The desktop app's work on an approved outline: grants, steps, review rounds, the user's acceptance. Synthetic only; no AI is run."""
import json
from pathlib import Path
import tempfile
import unittest

from super_agent import local_work
from super_agent.local_backend import handle
from super_agent.local_channel import LocalChannel
from super_agent.local_work import WorkError, WorkLedger, dispatch_table, parse_result, parse_review
from super_agent.outline_plans import OutlineError, fingerprint, validate

# Who does each module is written in the outline: module 1 (normal) Sonnet, module 2 (hard) Opus; Codex checks both.
DISPATCH = [{'write': {'provider': 'claude', 'model': 'sonnet'}, 'review': {'provider': 'codex', 'model': None}},
            {'write': {'provider': 'claude', 'model': 'opus'}, 'review': {'provider': 'codex', 'model': 'gpt-x'}}]
OUTLINE = validate({
    'goal': '一个记录每天花销的小工具。',
    'modules': [
        {'name': '记一笔账', 'folder': 'ledger-entry', 'what': '填日期、金额、用途就记下来。', 'criteria': [{'text': '保存后再打开还在', 'check': 'auto'}],
         'dispatch': DISPATCH[0], 'tech': 'saveEntry({date, amount, use}) 存进 localStorage 的 entries 数组',
         'reuse': [{'id': 'm-0123456789abcdef', 'name': '记账表格', 'source': 'public', 'why': '表格现成'}]},
        {'name': '按月看总数', 'folder': 'monthly-total', 'what': '选一个月看总数。', 'level': 'hard', 'dispatch': DISPATCH[1],
         'criteria': [{'text': '11 月总数和手算一致', 'check': 'auto'}, {'text': '总数一眼能看清', 'check': 'screenshot'}]},
    ],
    'questions': [{'text': '要同步吗？', 'options': ['不用', '要'], 'answer': '不用'}],
    'technical': '单页网页，原生 JavaScript，不用框架',
})
APPROVAL = {'version': 3, 'digest': fingerprint(OUTLINE)}
COMMIT = 'a' * 40
T0 = 1_800_000_000.0


def result(summary='做好了', how='打开就能用', parts=None):
    value = {'summary': summary, 'how_to_try': how}
    if parts is not None:
        value['parts'] = parts
    return '过程……\n%s\n%s\n%s\n' % (local_work.RESULT_START, json.dumps(value, ensure_ascii=False), local_work.RESULT_END)


def review(verdict='ok', problems=(), results=('pass',)):
    value = {'verdict': verdict, 'problems': list(problems),
             'criteria': [{'index': n, 'result': r, 'evidence': '看了 app.js，测试通过'} for n, r in enumerate(results, 1)]}
    return '%s\n%s\n%s' % (local_work.REVIEW_START, json.dumps(value, ensure_ascii=False), local_work.REVIEW_END)


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def start(self, now=T0):
        return self.ledger.start('r1', APPROVAL, OUTLINE, now=now)

    def begin(self, now=T0 + 1):
        return self.ledger.next('r1', '做一个记账小工具', now=now)

    def finish_module(self, idx, criteria=('pass',), now=T0 + 2):
        write = self.begin(now)
        self.assertEqual((write['action'], write['module']), ('write', idx))
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT, now=now)
        check = self.begin(now)
        self.assertEqual((check['action'], check['commit']), ('review', COMMIT))
        self.ledger.finish('r1', check['step'], 'ok', output=review(results=criteria), now=now)

    def test_a_grant_is_bound_to_the_approved_outline_and_lasts_two_hours(self):
        changed = json.loads(json.dumps(OUTLINE))
        changed['goal'] = '别的目标'
        with self.assertRaisesRegex(WorkError, '对不上'):
            self.ledger.start('r1', APPROVAL, changed, now=T0)
        state = self.start()
        self.assertEqual(state['grant'], {'active': True, 'expires_at': T0 + 2 * 3600, 'ended': None})
        self.assertEqual([m['state'] for m in state['modules']], ['waiting', 'waiting'])
        self.assertEqual([m['level'] for m in state['modules']], ['normal', 'hard'])
        with self.assertRaisesRegex(WorkError, '正在做'):
            self.start(T0 + 10)
        with self.assertRaisesRegex(WorkError, '对不上'):   # a later start must name the same outline as the first
            self.ledger.start('r1', {'version': 4, 'digest': fingerprint(changed)}, changed, now=T0 + 3 * 3600)

    def test_no_step_begins_without_a_grant_and_each_step_goes_to_the_model_its_module_was_dispatched_to(self):
        with self.assertRaisesRegex(WorkError, '还没有开工'):
            self.begin()
        self.start()
        first = self.begin()
        self.assertEqual((first['action'], first['provider'], first['model'], first['level']), ('write', 'claude', 'sonnet', 'normal'))
        self.assertIn('这次只做模块 1：记一笔账', first['prompt'])
        self.assertIn('做一个记账小工具', first['prompt'])
        self.assertIn('要同步吗？ 回答：不用', first['prompt'])
        self.assertIn('整个项目的技术规则（必须遵守）：\n单页网页，原生 JavaScript，不用框架', first['prompt'])
        self.assertIn('这个模块的技术要求（接口、数据格式等，必须遵守）：\nsaveEntry', first['prompt'])
        self.assertIn('.super-agent-reuse/<编号>/', first['prompt'])
        self.assertIn('- m-0123456789abcdef「记账表格」：表格现成', first['prompt'])
        self.assertEqual(self.begin()['action'], 'busy')   # one step at a time
        self.ledger.finish('r1', first['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
        check = self.begin()
        self.assertEqual((check['action'], check['provider'], check['model']), ('review', 'codex', None))
        self.assertIn('做好了', check['prompt'])
        self.ledger.finish('r1', check['step'], 'ok', output=review(), now=T0 + 3)
        second = self.begin()
        self.assertEqual((second['module'], second['model'], second['level']), (1, 'opus', 'hard'))
        self.ledger.finish('r1', second['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 4)
        check = self.begin()
        self.assertEqual((check['action'], check['provider'], check['model']), ('review', 'codex', 'gpt-x'))

    def test_the_dispatch_comes_from_the_outline_and_every_module_must_be_handed_out(self):
        missing = json.loads(json.dumps(OUTLINE))
        missing['modules'][1]['dispatch'] = None
        missing = validate(missing)
        with self.assertRaisesRegex(WorkError, '模块 2「按月看总数」还没分配由谁来做'):
            self.ledger.start('r1', {'version': 1, 'digest': fingerprint(missing)}, missing, now=T0)
        state = self.start()
        self.assertEqual([m['dispatch'] for m in state['modules']], DISPATCH)
        self.ledger.stop('r1', now=T0 + 1)
        state = self.start(T0 + 2)
        self.assertEqual([m['dispatch'] for m in state['modules']], DISPATCH)
        self.assertEqual(self.begin(T0 + 3)['model'], 'sonnet')

    def test_stop_lets_the_running_step_finish_and_begins_nothing_new(self):
        self.start()
        running = self.begin()
        self.assertEqual(self.ledger.stop('r1', now=T0 + 5), {'stopped': True, 'running': True})
        self.ledger.finish('r1', running['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 6)   # finishes after the stop
        self.assertEqual(self.begin(T0 + 7), {'action': 'stopped'})
        state = self.ledger.state('r1', now=T0 + 7)
        self.assertEqual((state['grant']['active'], state['grant']['ended']), (False, 'stopped'))
        self.assertEqual(state['modules'][0]['state'], 'reviewing')
        self.start(T0 + 8)   # a new approval continues where it stopped
        self.assertEqual(self.begin(T0 + 9)['action'], 'review')

    def test_after_two_hours_the_app_must_ask_again(self):
        self.start()
        running = self.begin(T0 + 7199)
        self.assertEqual(self.begin(T0 + 7300)['action'], 'busy')
        self.ledger.finish('r1', running['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 7300)
        self.assertEqual(self.begin(T0 + 7301), {'action': 'ask_again'})
        self.assertEqual(self.ledger.state('r1', now=T0 + 7301)['grant']['ended'], 'expired')
        self.ledger.stop('r1', now=T0 + 7302)   # stopping after expiry keeps it "expired"
        self.assertEqual(self.begin(T0 + 7303), {'action': 'ask_again'})
        self.start(T0 + 7400)
        self.assertEqual(self.begin(T0 + 7401)['action'], 'review')

    def test_a_stopped_or_abandoned_step_counts_for_nothing(self):
        self.start()
        first = self.begin()
        self.ledger.finish('r1', first['step'], 'stopped', now=T0 + 2)
        again = self.begin(T0 + 3)
        self.assertEqual((again['action'], again['module'], again['round']), ('write', 0, 1))
        self.assertEqual(self.ledger.abandon_running('r1', now=T0 + 4), {'abandoned': 1})
        state = self.ledger.state('r1', now=T0 + 5)
        self.assertEqual([s['outcome'] for s in state['modules'][0]['steps']], ['stopped', 'stopped'])
        self.assertEqual(state['modules'][0]['state'], 'waiting')
        with self.assertRaisesRegex(WorkError, '已经结束'):
            self.ledger.finish('r1', again['step'], 'ok', output=result(), commit=COMMIT)

    def test_review_changes_go_back_to_write_and_three_rounds_then_ask_the_user(self):
        self.start()
        for round_ in (1, 2, 3):
            write = self.begin()
            self.assertEqual(write['round'], round_)
            if round_ > 1:
                self.assertIn('保存后不会提示', write['prompt'])   # the problems found go to the writer
            self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT)
            check = self.begin()
            self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['保存后不会提示'], ('pass',)))
        blocked = self.begin()
        self.assertEqual(blocked['action'], 'blocked')
        self.assertIn('检查了 3 轮还有问题', blocked['reason'])
        self.ledger.retry('r1', 0, note='提示用绿色')
        again = self.begin()
        self.assertEqual((again['action'], again['round']), ('write', 1))
        self.assertIn('用户补充：提示用绿色', again['prompt'])

    def test_a_module_stays_in_its_own_folder(self):
        self.start()
        first = self.begin()
        self.assertIn('这个模块的文件夹：modules/ledger-entry/', first['prompt'])
        self.assertIn('绝对不要改别的模块的文件夹', first['prompt'])
        # another module's folder: sent back to writing, the files named; this round does not count as written
        outcome = self.ledger.finish('r1', first['step'], 'ok', output=result(), commit=COMMIT,
                                     files=['modules/ledger-entry/form.js', 'modules/monthly-total/sum.js'])
        self.assertEqual(outcome['outcome'], 'changes')
        again = self.begin()
        self.assertEqual((again['action'], again['round']), ('write', 2))
        self.assertIn('改了别的模块的文件夹里的文件', again['prompt'])
        self.assertIn('modules/monthly-total/sum.js', again['prompt'])
        # its own folder, shared/ and the root are fine; anything else goes to the checking AI to judge
        files = ['modules/ledger-entry/form.js', 'shared/storage.js', 'index.html', 'src/legacy.js']
        self.assertEqual(self.ledger.finish('r1', again['step'], 'ok', output=result(), commit=COMMIT, files=files)['outcome'], 'ok')
        check = self.begin()
        self.assertIn('- src/legacy.js', check['prompt'])
        self.assertNotIn('- shared/storage.js', check['prompt'])
        self.assertEqual(local_work.outside_folder(OUTLINE, 0, files), ([], ['src/legacy.js']))
        with self.assertRaises(WorkError):
            self.ledger.finish('r1', check['step'], 'ok', output=review(), files='not a list')

    def test_an_automatic_criterion_judged_failed_is_a_change_even_if_the_verdict_says_ok(self):
        self.start()
        write = self.begin()
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT)
        check = self.begin()
        self.assertEqual(self.ledger.finish('r1', check['step'], 'ok', output=review('ok', [], ('fail',)))['outcome'], 'changes')
        again = self.begin()
        self.assertEqual((again['action'], again['round']), ('write', 2))
        self.assertIn('验收标准 1 没有满足', again['prompt'])

    def test_screenshot_and_person_criteria_wait_for_the_user(self):
        self.start()
        self.finish_module(0)
        self.finish_module(1, criteria=('pass', 'pass'))
        state = self.ledger.state('r1', now=T0 + 3)
        self.assertEqual(state['modules'][0]['parts'], [])   # this writer reported no parts
        module = state['modules'][1]
        self.assertEqual(module['state'], 'accepting')
        self.assertEqual([(c['result'], c['decided_by']) for c in module['criteria']], [('pass', 'ai'), ('pending', None)])
        self.assertEqual(self.begin()['action'], 'wait_person')
        with self.assertRaisesRegex(WorkError, '不需要你验收'):
            self.ledger.decide('r1', 1, 1, True)   # an automatic criterion is not the user's to decide
        with self.assertRaisesRegex(WorkError, '哪里不行'):
            self.ledger.decide('r1', 1, 2, False)
        self.ledger.decide('r1', 1, 2, False, '数字太小了')
        again = self.begin()
        self.assertEqual((again['action'], again['module']), ('write', 1))
        self.assertIn('数字太小了', again['prompt'])
        self.ledger.finish('r1', again['step'], 'ok', output=result(), commit='b' * 40)
        check = self.begin()
        self.ledger.finish('r1', check['step'], 'ok', output=review(results=('pass', 'pass')))
        self.ledger.decide('r1', 1, 2, True)
        self.assertEqual(self.begin(), {'action': 'finished'})
        state = self.ledger.state('r1')
        self.assertTrue(state['finished'])
        self.assertEqual((state['grant']['active'], state['grant']['ended']), (False, 'finished'))
        self.assertEqual(self.ledger.summary('r1'), {'done': 2, 'total': 2, 'finished': True, 'applied': False})
        with self.assertRaisesRegex(WorkError, '全部做完'):
            self.start(T0 + 9000)
        self.ledger.applied('r1', ['app.js'])
        with self.assertRaisesRegex(WorkError, '已经放进'):
            self.ledger.applied('r1', ['app.js'])

    def test_feedback_is_atomic_and_bound_to_one_review_even_if_the_commit_is_reused(self):
        criteria = [{'text': '金额对齐', 'check': 'screenshot'}, {'text': '能用键盘打开', 'check': 'person'},
                    {'text': '能保存', 'check': 'auto'}]
        outline = {**OUTLINE, 'modules': [{**OUTLINE['modules'][0], 'criteria': criteria}]}
        self.ledger.start('r1', {'version': 1, 'digest': fingerprint(outline)}, outline, now=T0)
        self.finish_module(0, criteria=('pass',) * 3)
        state = self.ledger.state('r1')['modules'][0]
        first_review = state['steps'][-1]['step_no']
        feedback = [{'criterion': 1, 'passed': False, 'reason': '小数点没有对齐'},
                    {'criterion': 2, 'passed': False, 'reason': '回车没有反应'}]
        for invalid in [feedback[0], {'criterion': 3, 'passed': True}, {'criterion': 2, 'passed': False, 'reason': ' '}]:
            with self.subTest(invalid=invalid), self.assertRaises(WorkError):
                self.ledger.decide_many('r1', 0, [feedback[0], invalid], review_step=first_review)
            self.assertEqual(self.ledger.state('r1')['modules'][0], state)
        self.ledger.decide_many('r1', 0, feedback, review_step=first_review)
        write = self.begin()
        for item in feedback:
            self.assertIn(item['reason'], write['prompt'])
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT)
        next_review = self.begin()['step']
        self.ledger.finish('r1', next_review, 'ok', output=review(results=('pass',) * 3))
        passes = [{'criterion': n, 'passed': True} for n in (1, 2)]
        with self.assertRaisesRegex(WorkError, '验收版本已更新'):
            self.ledger.decide_many('r1', 0, passes, review_step=first_review)
        self.assertEqual(self.begin()['action'], 'wait_person')
        self.ledger.decide_many('r1', 0, passes, review_step=next_review)
        self.assertEqual(self.begin()['action'], 'finished')

    def test_applying_before_everything_is_done_is_refused(self):
        self.start()
        with self.assertRaisesRegex(WorkError, '还有模块没做完'):
            self.ledger.applied('r1', ['app.js'])

    def test_a_program_that_fails_twice_needs_the_user(self):
        self.start()
        first = self.begin()
        self.ledger.finish('r1', first['step'], 'failed', message='可能需要重新登录')
        second = self.begin()
        self.assertEqual(second['action'], 'write')
        self.ledger.finish('r1', second['step'], 'ok', output='没有按格式', commit=COMMIT)   # no usable report counts as a failure
        blocked = self.begin()
        self.assertEqual(blocked['action'], 'blocked')
        self.assertIn('连续 2 次', blocked['reason'])
        self.assertIn('没有按要求的格式汇报', blocked['reason'])

    def test_a_write_without_a_saved_version_is_not_accepted(self):
        self.start()
        write = self.begin()
        self.assertEqual(self.ledger.finish('r1', write['step'], 'ok', output=result(), commit='not-a-commit')['outcome'], 'failed')


class ParsingTests(unittest.TestCase):
    def test_reports_are_parsed_strictly(self):
        self.assertEqual(parse_result(result('a', 'b')), {'summary': 'a', 'how_to_try': 'b', 'parts': []})
        bad = [
            '没有标记',
            '%s\n{"summary": "a", "summary": "b", "how_to_try": "c"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
            '%s\n{"summary": "a"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
            '%s\n{"summary": "a", "how_to_try": "b", "extra": 1}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
            '%s\n{"summary": "", "how_to_try": "b"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
        ]
        for output in bad:
            with self.assertRaises(WorkError, msg=output):
                parse_result(output)

    def test_a_review_must_judge_every_criterion_exactly_once(self):
        self.assertEqual(parse_review(review(results=('pass', 'fail')), 2)['criteria'][1]['result'], 'fail')
        for output, count in [(review(results=('pass',)), 2), (review(results=('pass', 'pass')), 1),
                              (review('changes', [], ('pass',)), 1), (review('maybe', [], ('pass',)), 1),
                              (review(results=('unsure',)), 1),
                              (review().replace('"index": 1', '"index": 1.0'), 1),
                              (review(results=('pass', 'pass')).replace('"index": 2', '"index": 1'), 2),
                              (review().replace('"pass"', 'NaN'), 1)]:
            with self.assertRaises(WorkError, msg=output):
                parse_review(output, count)

    def test_a_module_level_is_normal_or_hard_and_an_old_outline_reads_as_normal(self):
        old = {'goal': 'g', 'modules': [{'name': 'a', 'what': 'b', 'criteria': [{'text': 'c', 'check': 'auto'}]}]}
        self.assertEqual(validate(old)['modules'][0]['level'], 'normal')
        for level in ['medium', None, 1, 'HARD']:
            bad = json.loads(json.dumps(old))
            bad['modules'][0]['level'] = level
            with self.assertRaisesRegex(Exception, '普通|难'):
                validate(bad)
        self.assertNotIn('难度', local_work.write_prompt('x', OUTLINE, 1, []))   # the user no longer sees or sets a difficulty

    def test_a_module_lists_its_planned_parts_and_the_writer_reports_the_real_ones_with_files_and_lines(self):
        planned = json.loads(json.dumps(OUTLINE))
        planned['modules'][0]['parts'] = [{'name': 'EntryForm 组件', 'what': '填写并校验一笔账'}]
        clean = validate(planned)
        self.assertIn('- EntryForm 组件：填写并校验一笔账', local_work.write_prompt('x', clean, 0, []))
        for bad in [[{'name': 'x'}], [{'name': 'x', 'what': 'y', 'extra': 1}], [{'name': '', 'what': 'y'}],
                    [{'name': 'x', 'what': 'y'}] * 13]:
            changed = json.loads(json.dumps(planned))
            changed['modules'][0]['parts'] = bad
            with self.assertRaises(OutlineError):
                validate(changed)
        part = {'name': 'saveEntry() 接口', 'what': '写入 localStorage', 'file': 'src/ledger.js', 'start': 3, 'end': 18}
        self.assertEqual(parse_result(result(parts=[part]))['parts'], [part])
        for bad in [dict(part, file='../x.js'), dict(part, file='/etc/passwd'), dict(part, file='a/./b'), dict(part, file='C:\\x'),
                    dict(part, start=0), dict(part, start=9, end=3), dict(part, start='1'), {**part, 'extra': 1}]:
            with self.assertRaises(WorkError, msg=bad):
                parse_result(result(parts=[bad]))

    def test_model_names_in_the_dispatch_are_checked(self):
        self.assertEqual(dispatch_table(OUTLINE), DISPATCH)
        for model in ['opus 5', 'a&b', '"x"', '-rf', 'x' * 81, '', 'a|b', 'a;b', '%PATH%']:
            bad = json.loads(json.dumps(OUTLINE))
            bad['modules'][1]['dispatch']['write']['model'] = model
            with self.assertRaises(OutlineError, msg=model):
                validate(bad)
        opencode = json.loads(json.dumps(OUTLINE))
        opencode['modules'][0]['dispatch']['write'] = {'provider': 'deepseek', 'model': 'zhipuai/glm-5.3'}
        with self.assertRaisesRegex(OutlineError, 'deepseek/'):   # an API-key provider's key only ever goes with its own models
            validate(opencode)
        opencode['modules'][0]['dispatch']['write']['model'] = 'deepseek/deepseek-v4-flash'
        self.assertEqual(dispatch_table(validate(opencode))[0]['write']['model'], 'deepseek/deepseek-v4-flash')


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.data = Path(self.dir.name) / 'data'
        self.folder = Path(self.dir.name) / 'project'
        self.folder.mkdir()
        self.channel = LocalChannel(self.data)
        self.calls = 0

    def tearDown(self):
        self.dir.cleanup()

    def call(self, method, **params):
        self.calls += 1
        reply = handle(self.channel, {'id': self.calls, 'method': method, 'params': {'folder': str(self.folder), **params}})
        return reply.get('result'), reply.get('error')

    def test_work_needs_an_approved_outline_and_runs_through_the_backend(self):
        request, _ = self.call('request.submit', text='做一个记账小工具')
        rid = request['id']
        _, error = self.call('work.start', request=rid)
        self.assertEqual(error, {'message': '请先确认大纲'})
        version, _ = self.call('outline.edit', request=rid, outline=OUTLINE)
        self.call('outline.approve', request=rid, version=version['version'], digest=version['digest'])
        state, error = self.call('work.start', request=rid)
        self.assertIsNone(error)
        self.assertTrue(state['grant']['active'])
        begun, _ = self.call('work.next', request=rid)
        self.assertEqual(begun['action'], 'write')
        _, error = self.call('work.finish', request=rid, step='1', outcome='ok')
        self.assertEqual(error, {'message': '不支持的操作'})
        done, _ = self.call('work.finish', request=rid, step=begun['step'], outcome='ok', output=result(), commit=COMMIT)
        self.assertEqual(done['outcome'], 'ok')
        listed, _ = self.call('request.list')
        self.assertEqual(listed[0]['work'], {'done': 0, 'total': 2, 'finished': False, 'applied': False})
        stopped, _ = self.call('work.stop', request=rid)
        self.assertEqual(stopped, {'stopped': True, 'running': False})
        self.assertEqual(self.call('work.next', request=rid)[0], {'action': 'stopped'})
        _, error = self.call('work.decide', request=rid, module=0, criterion=1, passed=True)
        self.assertEqual(error, {'message': '这一条现在不需要你验收'})
        _, error = self.call('work.next', request='someone-else')
        self.assertEqual(error, {'message': '找不到这条需求'})
        self.assertEqual(sorted(p.name for p in self.data.iterdir()), ['command-inbox.sqlite', 'outlines.sqlite', 'work.sqlite'])


if __name__ == '__main__':
    unittest.main()
