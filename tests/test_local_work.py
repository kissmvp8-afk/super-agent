"""The desktop app's work on an approved outline: grants, steps, review rounds, the user's acceptance. Synthetic only; no AI is run."""
import json
from pathlib import Path
import sqlite3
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
        {'name': '按月看总数', 'folder': 'monthly-total', 'what': '选一个月看总数。', 'level': 'hard', 'dispatch': DISPATCH[1], 'after': ['ledger-entry'],
         'criteria': [{'text': '11 月总数和手算一致', 'check': 'auto'}, {'text': '总数一眼能看清', 'check': 'screenshot'}]},
    ],
    'questions': [{'text': '要同步吗？', 'options': ['不用', '要'], 'answer': '不用'}],
    'technical': '单页网页，原生 JavaScript，不用框架',
})
APPROVAL = {'version': 3, 'digest': fingerprint(OUTLINE)}
COMMIT = 'a' * 40
T0 = 1_800_000_000.0


def result(summary='做好了', how='打开就能用', parts=None, messages=None, **more):
    value = {'summary': summary, 'how_to_try': how, **more}
    if parts is not None:
        value['parts'] = parts
    if messages is not None:
        value['messages'] = messages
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
        if self.ledger.state('r1', now=now)['modules'][idx]['state'] == 'done':
            self.merge(idx, now)

    def test_story_keeps_every_delivery_even_when_a_tweak_clears_the_last_one(self):
        self.start()
        self.finish_module(0)
        self.finish_module(1, criteria=tuple('pass' for _ in OUTLINE['modules'][1]['criteria']))
        for card in self.ledger.story('r1')['decisions']:
            self.assertEqual(card['status'], 'waiting')
        while self.ledger.state('r1', now=T0 + 3)['modules'][1]['state'] == 'accepting':
            self.ledger.decide_all('r1', 1, now=T0 + 3)
        self.merge(1, T0 + 3)
        self.begin(T0 + 4)
        self.ledger.applied('r1', ['a.js'], now=T0 + 5)
        self.ledger.tweak('r1', 0, '按钮大一点', now=T0 + 6)
        story = self.ledger.story('r1')
        self.assertIsNone(story['applied'])
        self.assertEqual(story['marks'], [{'kind': 'applied', 'at': T0 + 5}])
        self.assertEqual(story['tweaks'], [{'module': 0, 'at': T0 + 6, 'applied': None}])
        # a delivery made before the marks were kept is read back from the plan
        self.ledger.db.execute('DELETE FROM work_marks')
        self.ledger.db.execute('UPDATE work_plans SET applied_at=?', (T0 + 5,))
        self.assertEqual(self.ledger.story('r1')['marks'], [{'kind': 'applied', 'at': T0 + 5}])

    def test_a_change_elsewhere_in_the_project_reaches_the_modules_and_a_clash_goes_back_without_a_round(self):
        self.start()
        self.finish_module(0)
        note = [{'module': None, 'text': '接口改成 v2'}]
        messages = self.ledger.align('r1', notes=note, now=T0 + 3)['messages']
        self.assertEqual([(m['to'], m['from_name'], m['role']) for m in messages], [(1, '项目总管', 'coordinator')])   # only what is not done
        clash = {'module': 0, 'commit': 'c' * 40, 'files': ['app.js'], 'what': '「登录」交付了的改动'}
        state = self.ledger.align('r1', conflict=clash, now=T0 + 4)
        module = state['modules'][0]
        self.assertEqual((module['state'], module['commit'], module['merged'], module['round']), ('waiting', 'c' * 40, False, 1))
        self.assertIn('「登录」交付了的改动和它改到了同一处：app.js', module['problems'][0])
        for bad in ({'conflict': clash}, {}, {'notes': [{'module': 9, 'text': 'x'}]}, {'notes': [{'module': 0, 'text': ' '}]},
                    {'notes': [{'module': 0, 'text': 'x' * 301}]}, {'conflict': {**clash, 'commit': 'x'}}):
            with self.assertRaises(local_work.WorkError):
                self.ledger.align('r1', now=T0 + 5, **bad)

    def merge(self, idx, now=T0 + 2):
        step = self.begin(now)
        self.assertEqual((step['action'], step['module']), ('merge', idx))
        self.ledger.merged('r1', idx, commit='c' * 40, now=now)

    def test_a_grant_is_bound_to_the_approved_outline_and_lasts_two_hours(self):
        changed = json.loads(json.dumps(OUTLINE))
        changed['goal'] = '别的目标'
        with self.assertRaisesRegex(WorkError, '对不上'):
            self.ledger.start('r1', APPROVAL, changed, now=T0)
        state = self.start()
        self.assertEqual(state['grant'], {'active': True, 'expires_at': T0 + 2 * 3600, 'ended': None, 'scope': 'hours'})
        self.assertEqual([m['state'] for m in state['modules']], ['waiting', 'waiting'])
        self.assertEqual([m['level'] for m in state['modules']], ['normal', 'hard'])
        with self.assertRaisesRegex(WorkError, '正在做'):
            self.start(T0 + 10)
        with self.assertRaisesRegex(WorkError, '对不上'):   # a later start must name the same outline as the first
            self.ledger.start('r1', {'version': 4, 'digest': fingerprint(changed)}, changed, now=T0 + 3 * 3600)

    def test_details_keep_full_scores_and_file_history_while_only_showing_thirty_steps(self):
        self.start()
        db = self.ledger.db
        with db:
            for n in range(1, 36):
                write = n % 2 == 1
                db.execute('''INSERT INTO work_steps
                    (request_id, idx, step_no, kind, round, grant_no, provider, started_at, finished_at, outcome, files)
                    VALUES ('r1', 1, ?, ?, 1, 1, ?, ?, ?, ?, ?)''',
                    (n, 'write' if write else 'review', 'claude' if write else 'codex', T0+n, T0+n+1,
                     'changes' if n == 2 else 'ok', json.dumps(['shared.py', f'f{n}.py']) if write else None))
            db.execute("""UPDATE work_steps SET parts='[{"file":"part.py"}]', exports='[{"name":"old"}]' WHERE step_no=1""")
            db.execute("UPDATE work_steps SET parts='[]', exports='[]' WHERE step_no=33")
        queries = []
        db.set_trace_callback(queries.append)
        empty, used = self.ledger.state('r1', now=T0+60)['modules']
        db.set_trace_callback(None)
        self.assertEqual((empty['steps'], empty['files'], empty['exports']), ([], [], []))
        self.assertEqual([s['step_no'] for s in used['steps']], list(range(6, 36)))
        self.assertEqual(used['performance'][0]['first'], 'failure')  # the first review is outside the display window
        self.assertEqual(used['files'], ['shared.py', *[f'f{n}.py' for n in range(35, 0, -2)], 'part.py'])
        self.assertEqual((used['parts'], used['exports']), ([{'file': 'part.py'}], []))
        self.assertEqual(sum('FROM work_checks' in q for q in queries), 1)
        self.assertEqual(sum('FROM work_steps' in q and 'files' in q for q in queries), 1)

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
        self.assertIn('这个模块的技术要求（接口、数据格式和要对外提供的东西必须遵守；怎么实现只是建议，你有更好的做法可以换，在汇报里说明）：\nsaveEntry', first['prompt'])
        self.assertIn('.super-agent-reuse/<编号>/', first['prompt'])
        self.assertIn('- m-0123456789abcdef「记账表格」：表格现成', first['prompt'])
        self.assertEqual(self.begin()['action'], 'busy')   # one step at a time
        self.ledger.finish('r1', first['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
        check = self.begin()
        self.assertEqual((check['action'], check['provider'], check['model']), ('review', 'codex', None))
        self.assertNotIn('写代码的 AI 说它做了', check['prompt'])
        self.ledger.finish('r1', check['step'], 'ok', output=review(), now=T0 + 3)
        self.merge(0, T0 + 3)   # module 2 waits for module 1 (its outline `after`): it begins once module 1 is in the main work copy
        second = self.begin()
        self.assertEqual((second['module'], second['model'], second['level']), (1, 'opus', 'hard'))
        self.ledger.finish('r1', second['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 4)
        check = self.begin()
        self.assertEqual((check['action'], check['provider'], check['model']), ('review', 'codex', 'gpt-x'))

    def test_blind_review_uses_actual_writer_and_gate_never_the_writers_report(self):
        self.start()
        write = self.begin()
        self.ledger.finish('r1', write['step'], 'ok', commit=COMMIT, provider='claude', model='opus',
                           output=result('作者自述标记', '作者试用方法', weak=['作者辩解标记']),
                           tests_passed=True, gate_evidence='项目自动测试通过')
        check = self.begin()
        self.assertEqual(('claude', 'opus'), (check['last_writer'], check['last_writer_model']))
        self.assertEqual({'ok': True, 'testsPassed': True}, check['preflight'])
        for phrase in ('作者自述标记', '作者试用方法', '作者辩解标记', '写代码的 AI 说'):
            self.assertNotIn(phrase, check['prompt'])
        self.assertIn('做一个记账小工具', check['prompt'])
        self.assertIn('项目自动测试通过', check['prompt'])
        self.ledger.finish('r1', check['step'], 'ok', output=review(), provider='claude', model='sonnet', review_mode='degraded')
        state = self.ledger.state('r1')
        self.assertTrue(state['degraded_review'])
        self.assertIn('作者自述标记', state['modules'][0]['steps'][0]['summary'])

    def test_skipped_tests_and_an_unknown_cli_default_are_not_evidence(self):
        self.start()
        write = self.begin()
        self.ledger.finish('r1', write['step'], 'ok', commit=COMMIT, model_default=True, output=result(), tests_passed=False)
        check = self.begin()
        self.assertIsNone(check['last_writer_model'])
        self.assertEqual({'ok': True, 'testsPassed': False}, check['preflight'])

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

    def test_recovery_closes_only_the_steps_observed_before_restoring_the_work_copy(self):
        self.start()
        first = self.begin()
        pending = self.ledger.interrupted('r1')['steps']
        self.assertEqual(pending, [first['step']])
        self.assertEqual(self.ledger.interrupted('r1')['steps'], pending)
        self.ledger.finish('r1', first['step'], 'stopped', now=T0 + 2)
        second = self.begin(T0 + 3)
        self.assertEqual(self.ledger.abandon_running('r1', steps=pending), {'abandoned': 0})
        self.assertEqual(self.ledger.abandon_running('r1', steps=[]), {'abandoned': 0})
        for invalid in ([True], [2**63]):
            with self.assertRaises(WorkError):
                self.ledger.abandon_running('r1', steps=invalid)
        self.assertEqual(self.ledger.interrupted('r1')['steps'], [second['step']])
        self.assertEqual(self.ledger.abandon_running('r1', steps=[second['step']] * 2), {'abandoned': 1})
        self.assertEqual(self.ledger.interrupted('r1')['steps'], [])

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
        # 出错先自救: no other AI offered, so its own writer tries twice more with a different approach before the user is asked
        for round_ in (4, 5):
            write = self.begin()
            self.assertEqual((write['action'], write['round'], write['provider']), ('write', round_, 'claude'))
            self.assertIn('换一种思路', write['prompt'])
            self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT)
            check = self.begin()
            self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['保存后不会提示'], ('pass',)))
        blocked = self.begin()
        self.assertEqual(blocked['action'], 'blocked')
        self.assertIn('换思路修了 2 次还是没通过', blocked['reason'])
        self.ledger.retry('r1', 0, note='提示用绿色')
        again = self.begin()
        self.assertEqual((again['action'], again['round']), ('write', 1))
        self.assertIn('用户补充：提示用绿色', again['prompt'])

    def test_a_round_after_a_failed_check_sends_only_the_problems_and_the_checker_sees_what_changed(self):
        self.start()
        first, second = 'a' * 40, 'b' * 40
        write = self.begin()
        self.assertNotIn('这是返工', write['prompt'])
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=first, files=['modules/ledger-entry/app.js'])
        check = self.begin()
        self.assertNotIn('这是复查', check['prompt'])
        self.assertNotIn('since', check)   # a first check looks at everything
        self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['保存后不会提示'], ('pass',)))
        again = self.begin()
        self.assertIn('这是返工', again['prompt'])
        self.assertIn('modules/ledger-entry/app.js', again['prompt'])
        self.assertIn('保存后不会提示', again['prompt'])
        self.ledger.finish('r1', again['step'], 'ok', output=result(), commit=second, files=['modules/ledger-entry/app.js'])
        recheck = self.begin()
        self.assertEqual(recheck['action'], 'review')
        self.assertIn('这是复查', recheck['prompt'])
        self.assertIn('保存后不会提示', recheck['prompt'])
        self.assertEqual((recheck['since'], recheck['commit']), (first, second))   # the app shows the checker this diff

    def test_the_same_writer_can_go_on_in_its_own_session_with_a_shorter_prompt(self):
        self.start()
        write = self.begin()
        follow = write['followup']   # offered from the first round: the desktop only uses it when it holds a session to go on with
        self.assertIn('接着上一轮的会话', follow)
        self.assertNotIn('做一个记账小工具', follow)   # the request is already in that session
        self.assertIn(local_work.RESULT_START, follow)   # still reports in the marked format
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit='a' * 40, files=['modules/ledger-entry/app.js'])
        check = self.begin()
        self.assertNotIn('followup', check)   # a checker always starts afresh
        self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['保存后不会提示'], ('pass',)))
        again = self.begin()
        self.assertIn('这是返工', again['followup'])
        self.assertIn('保存后不会提示', again['followup'])
        self.assertIn('modules/ledger-entry/', again['followup'])   # the folder rule is said every round
        self.assertLess(len(again['followup']), len(again['prompt']))

    def test_an_ai_taking_a_module_over_gets_no_session_to_go_on_with(self):
        self.start()
        helpers = [{'provider': 'claude', 'model': 'opus'}, {'provider': 'codex', 'model': None}, {'provider': 'antigravity', 'model': 'g'}]
        self.fail_three_rounds(helpers)
        rescue = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 5)
        self.assertEqual(rescue['action'], 'write')
        self.assertNotIn('followup', rescue)

    def fail_three_rounds(self, helpers=()):
        for _ in range(3):
            write = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 1)
            self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
            check = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 3)
            self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['金额是负数时没提示'], ('pass',)), now=T0 + 4)

    def test_another_ai_rescues_with_a_new_approach_and_then_asks_in_plain_words(self):
        self.start()
        helpers = [{'provider': 'claude', 'model': 'opus'}, {'provider': 'codex', 'model': None}, {'provider': 'antigravity', 'model': 'g'}]
        self.fail_three_rounds(helpers)
        # neither the writer (claude) nor the checker (codex): Antigravity takes it over, with the problems and a new approach
        rescue = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 5)
        self.assertEqual((rescue['action'], rescue['provider'], rescue['model'], rescue['round']), ('write', 'antigravity', 'g', 4))
        self.assertIn('换一种思路', rescue['prompt'])
        self.assertIn('金额是负数时没提示', rescue['prompt'])
        self.ledger.finish('r1', rescue['step'], 'ok', commit=COMMIT, now=T0 + 6, output='%s\n%s\n%s' % (
            local_work.RESULT_START, json.dumps({'summary': '换了校验写法', 'how_to_try': '输入 -5', 'question': '金额能不能是负数（比如退款）？'},
                                                ensure_ascii=False), local_work.RESULT_END))
        check = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 7)
        self.assertEqual((check['action'], check['provider']), ('review', 'codex'))   # still checked by the checker, not the rescuer
        self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['还是没提示'], ('pass',)), now=T0 + 8)
        second = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 9)
        self.assertEqual((second['action'], second['provider'], second['round']), ('write', 'antigravity', 5))
        self.ledger.finish('r1', second['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 10)
        check = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 11)
        self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['还是没提示'], ('pass',)), now=T0 + 12)
        blocked = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 13)
        self.assertEqual(blocked['action'], 'blocked')
        self.assertIn('想问你：金额能不能是负数（比如退款）？', blocked['reason'])
        module = self.ledger.state('r1', now=T0 + 13)['modules'][0]
        self.assertEqual((module['rescues'], module['rescuer']['provider']), (2, 'antigravity'))

    def test_a_rescuer_that_is_also_the_checker_is_checked_by_the_original_writer(self):
        self.start()
        helpers = [{'provider': 'claude', 'model': 'opus'}, {'provider': 'codex', 'model': 'gpt-x'}]
        self.fail_three_rounds(helpers)
        rescue = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 5)
        self.assertEqual(rescue['provider'], 'codex')
        self.ledger.finish('r1', rescue['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 6)
        check = self.ledger.next('r1', '做一个记账小工具', helpers=helpers, now=T0 + 7)
        self.assertEqual((check['action'], check['provider'], check['model']), ('review', 'claude', 'sonnet'))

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
        for next_round, problems in [(2, []), (3, ['保存后提示不对'])]:
            self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT)
            check = self.begin()
            report = self.ledger.finish('r1', check['step'], 'ok', output=review('ok', problems, ('fail',)))
            self.assertEqual(report['outcome'], 'changes')
            write = self.begin()
            self.assertEqual((write['action'], write['round']), ('write', next_round))
            self.assertIn('验收标准 1 没有满足', write['prompt'])
            for problem in problems:
                self.assertIn(problem, write['prompt'])

    def test_conflicting_pass_stays_with_the_same_reviewer_across_restart_and_grant_expiry(self):
        self.start()
        write = self.begin()
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
        first = self.begin(T0 + 3)
        findings = ['导出首行重复。' + '甲' * 275, '第二处是金额未对齐。' + '乙' * 275]
        conflict = review('ok', findings)
        self.assertEqual(self.ledger.finish('r1', first['step'], 'ok', output=conflict, now=T0 + 4)['outcome'], 'failed')

        self.ledger.close()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')
        later = T0 + local_work.WINDOW_SECONDS + 1
        self.assertEqual(self.begin(later)['action'], 'ask_again')
        self.start(later + 1)
        retry = self.begin(later + 2)
        for field in ('action', 'provider', 'model', 'commit', 'round', 'role'):
            self.assertEqual(retry[field], first[field], field)
        for finding in findings:
            self.assertIn(finding, retry['prompt'])
        self.assertEqual(self.ledger.state('r1', now=later + 2)['modules'][0]['steps'][-2]['outcome'], 'recheck')
        self.assertEqual(self.ledger.state('r1', now=later + 2)['modules'][0]['state'], 'reviewing', 'not counted as an AI failure')
        # contradicting itself a second time: to be safe, the listed items go back to the writer
        self.assertEqual(self.ledger.finish('r1', retry['step'], 'ok', output=conflict, now=later + 3)['outcome'], 'changes')
        again = self.begin(later + 4)
        self.assertEqual((again['action'], again['round']), ('write', 2))
        self.assertIn(findings[-1][:20], again['prompt'])
        self.ledger.finish('r1', again['step'], 'ok', output=result(), commit=COMMIT, now=later + 5)
        self.assertNotIn(local_work.RECHECK, self.begin(later + 6)['prompt'], 'the old note does not follow the next review')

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
        self.merge(1, T0 + 4)
        self.assertEqual(self.begin(), {'action': 'finished'})
        state = self.ledger.state('r1')
        self.assertTrue(state['finished'])
        self.assertEqual((state['grant']['active'], state['grant']['ended']), (False, 'finished'))
        summary = self.ledger.summary('r1')
        self.assertIsInstance(summary.pop('finished_at'), float)
        self.assertIsInstance(summary.pop('started_at'), float)
        self.assertEqual(summary, {'done': 2, 'total': 2, 'finished': True, 'applied': False, 'applied_at': None})
        with self.assertRaisesRegex(WorkError, '全部做完'):
            self.start(T0 + 9000)
        self.ledger.applied('r1', ['app.js'])
        self.assertIsInstance(self.ledger.summary('r1')['applied_at'], float)
        with self.assertRaisesRegex(WorkError, '已经放进'):
            self.ledger.applied('r1', ['app.js'])

    def test_pointing_at_a_finished_preview_reopens_only_the_exact_reviewed_module(self):
        self.deliver()
        state = self.ledger.state('r1')
        module = state['modules'][1]
        step = module['steps'][-1]['step_no']
        with self.assertRaisesRegex(WorkError, '版本'):
            self.ledger.point_revision('r1', 1, step - 1, module['commit'], '把按钮变大')
        updated = self.ledger.point_revision('r1', 1, step, module['commit'], '把按钮变大')
        self.assertEqual([m['state'] for m in updated['modules']], ['done', 'waiting'])
        self.assertFalse(updated['grant']['active'])
        with self.assertRaisesRegex(WorkError, '版本'):
            self.ledger.point_revision('r1', 1, step, module['commit'], '再次发送')

    def deliver(self):
        self.start()
        self.finish_module(0)
        self.finish_module(1, criteria=('pass', 'pass'))
        self.ledger.decide('r1', 1, 2, True)
        self.merge(1, T0 + 4)
        self.assertEqual(self.begin(T0 + 5), {'action': 'finished'})
        self.ledger.applied('r1', ['index.html', 'modules/monthly-total/sum.js'], now=T0 + 6)

    def test_pr_review_receipt_is_atomic_and_survives_reopening_the_ledger(self):
        self.deliver()
        key = 'a' * 64
        with self.assertRaises(WorkError):
            self.ledger.tweak('r1', 99, '外部反馈', feedback_key=key)
        state = self.ledger.tweak('r1', 1, '核对总数', feedback_key=key)
        self.assertEqual(state['pr_feedback'], [key])
        self.assertEqual([m['state'] for m in state['modules']], ['done', 'waiting'])
        with self.assertRaisesRegex(WorkError, '已经交回'):
            self.ledger.tweak('r1', 1, '核对总数', feedback_key=key)
        self.assertEqual(len(self.ledger.state('r1')['tweaks']), 1)

    def test_one_sentence_after_delivery_goes_to_that_modules_ai_and_is_delivered_again(self):
        with self.assertRaisesRegex(WorkError, '放进项目文件夹以后'):
            self.start()
            self.ledger.tweak('r1', 1, '数字再大一点')
        self.ledger.close()
        self.ledger = WorkLedger(Path(self.dir.name) / 'other.sqlite')
        self.deliver()
        with self.assertRaisesRegex(WorkError, '要改哪里'):
            self.ledger.tweak('r1', 1, '  ')
        state = self.ledger.tweak('r1', 1, '总数的数字再大一点', now=T0 + 7)
        self.assertEqual((state['finished'], state['applied']), (False, False))
        self.assertEqual(state['tweaks'][0]['text'], '总数的数字再大一点')
        self.assertEqual([m['state'] for m in state['modules']], ['done', 'waiting'])
        self.ledger.start('r1', APPROVAL, OUTLINE, scope='request', now=T0 + 8)
        write = self.begin(T0 + 9)
        self.assertEqual((write['action'], write['module'], write['provider'], write['model'], write['round']), ('write', 1, 'claude', 'opus', 1))
        self.assertIn('已经交付给用户用了', write['prompt'])
        self.assertIn('总数的数字再大一点', write['prompt'])
        self.ledger.finish('r1', write['step'], 'ok', output=result(), commit='d' * 40, now=T0 + 10)
        check = self.begin(T0 + 11)
        self.ledger.finish('r1', check['step'], 'ok', output=review(results=('pass', 'pass')), now=T0 + 12)
        module = self.ledger.state('r1')['modules'][1]
        self.assertEqual(module['state'], 'done')   # the user's acceptance before stands: no second acceptance for a tweak
        self.assertIsNone(module['tweak'])
        self.merge(1, T0 + 13)
        self.assertEqual(self.begin(T0 + 14), {'action': 'finished'})
        state = self.ledger.applied('r1', ['modules/monthly-total/sum.js', 'modules/monthly-total/style.css'], now=T0 + 15)
        self.assertEqual(state['applied_files'], ['index.html', 'modules/monthly-total/sum.js', 'modules/monthly-total/style.css'])
        self.assertEqual((state['tweaks'][0]['applied'], len(state['tweaks'][0]['files'])), (T0 + 15, 2))

    def test_what_each_ai_spent_on_the_request(self):
        self.deliver()
        spent = {p['provider']: p for p in self.ledger.state('r1')['spent']}
        self.assertEqual((spent['claude']['writes'], spent['claude']['reviews'], spent['claude']['models']), (2, 0, ['sonnet', 'opus']))
        self.assertEqual((spent['codex']['writes'], spent['codex']['reviews']), (0, 2))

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
        self.assertEqual(self.begin()['action'], 'merge')   # done: next it goes into the main work copy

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


# Three modules: a page and a store side by side; a report that needs the store (outline `after`).

    def test_a_message_waits_in_the_recipients_inbox_and_is_read_in_its_next_write(self):
        self.start()
        first = self.begin()
        self.assertIn('"messages": [{"to": "那个模块的 folder"', first['prompt'])
        sent = [{'to': 'monthly-total', 'text': 'saveEntry 现在多存一个 category 字段'}, {'to': 'nowhere', 'text': '没有这个模块，丢掉'},
                {'to': 'ledger-entry', 'text': '发给自己，丢掉'}]
        self.ledger.finish('r1', first['step'], 'ok', output=result(messages=sent), commit=COMMIT, now=T0 + 2)
        messages = self.ledger.state('r1', now=T0 + 2)['messages']
        self.assertEqual([(m['from_name'], m['to_name'], m['text'], m['read'], m['effect']) for m in messages],
                         [('记一笔账', '按月看总数', 'saveEntry 现在多存一个 category 字段', False, 'inbox')])
        check = self.begin(T0 + 3)
        self.ledger.finish('r1', check['step'], 'ok', output=review(), now=T0 + 3)
        self.merge(0, T0 + 3)
        second = self.begin(T0 + 4)
        self.assertEqual(second['module'], 1)
        self.assertIn('其他模块发来的消息', second['prompt'])
        self.assertIn('- #1 来自「记一笔账」：saveEntry 现在多存一个 category 字段', second['prompt'])
        self.ledger.finish('r1', second['step'], 'failed', message='没跑完', now=T0 + 5)   # not read yet: a failed step read nothing
        self.assertFalse(self.ledger.state('r1', now=T0 + 5)['messages'][0]['read'])
        again = self.begin(T0 + 6)
        self.assertIn('saveEntry 现在多存一个 category 字段', again['prompt'])
        self.ledger.finish('r1', again['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 7)
        self.assertTrue(self.ledger.state('r1', now=T0 + 7)['messages'][0]['read'])
        check = self.begin(T0 + 8)
        self.assertNotIn('其他模块发来的消息', check['prompt'])

    def test_a_message_to_a_finished_module_sends_it_back_a_limited_number_of_times(self):
        self.start()
        self.finish_module(0)
        for n in range(local_work.MAX_REOPENS + 1):
            write = self.begin(T0 + 10 * n + 4)
            self.assertEqual((write['action'], write['module']), ('write', 1))
            self.ledger.finish('r1', write['step'], 'ok', commit=COMMIT, now=T0 + 10 * n + 5,
                               output=result(messages=[{'to': 'ledger-entry', 'text': '第 %d 次：请把金额存成分' % (n + 1)}]))
            step = self.begin(T0 + 10 * n + 6)
            if n == local_work.MAX_REOPENS:   # past the limit: module 1 stays done; the message is only shown to the user
                self.assertEqual((step['action'], step['module']), ('review', 1))
                break
            self.assertEqual((step['action'], step['module']), ('write', 0))   # module 1 is back with its writer
            self.assertIn('第 %d 次：请把金额存成分' % (n + 1), step['prompt'])
            self.assertIn('别的模块后来发来了消息', step['prompt'])
            self.ledger.finish('r1', step['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 10 * n + 7)
            # module 2 is checked only after module 1 is checked and merged again, so it builds on the new version
            check = self.begin(T0 + 10 * n + 7)
            self.assertEqual((check['action'], check['module']), ('review', 0))
            self.ledger.finish('r1', check['step'], 'ok', output=review(), now=T0 + 10 * n + 8)
            self.merge(0, T0 + 10 * n + 8)
            check = self.begin(T0 + 10 * n + 8)
            self.assertEqual((check['action'], check['module']), ('review', 1))
            self.ledger.finish('r1', check['step'], 'ok', output=review('changes', ['再改一下'], ('pass', 'pass')), now=T0 + 10 * n + 9)
        state = self.ledger.state('r1', now=T0 + 100)
        self.assertEqual([m['effect'] for m in state['messages']], ['reopened'] * local_work.MAX_REOPENS + ['over'])
        self.assertEqual(state['modules'][0]['state'], 'done')


PARALLEL = validate({
    'goal': '记账小工具。',
    'modules': [
        {'name': '页面', 'folder': 'page', 'what': '页面。', 'criteria': [{'text': '能打开', 'check': 'auto'}], 'dispatch': DISPATCH[0]},
        {'name': '存储', 'folder': 'store', 'what': '存储。', 'criteria': [{'text': '能存', 'check': 'auto'}], 'dispatch': DISPATCH[1]},
        {'name': '报表', 'folder': 'report', 'what': '报表。', 'criteria': [{'text': '能算', 'check': 'auto'}],
         'dispatch': {'write': {'provider': 'codex', 'model': None}, 'review': {'provider': 'claude', 'model': 'sonnet'}}, 'after': ['store']},
    ],
})


class ParallelTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')
        self.ledger.start('p', {'version': 1, 'digest': fingerprint(PARALLEL)}, PARALLEL, now=T0)

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def next(self, now=T0 + 1, **kw):
        return self.ledger.next('p', '记账', now=now, **kw)

    def done(self, idx, write_step, now=T0 + 2):
        self.ledger.finish('p', write_step, 'ok', output=result(), commit=COMMIT, now=now)
        check = self.next(now)
        self.assertEqual((check['action'], check['module']), ('review', idx))
        self.ledger.finish('p', check['step'], 'ok', output=review(), now=now)

    def test_modules_without_prerequisites_run_side_by_side_and_the_next_one_follows_by_itself(self):
        first, second = self.next(), self.next()
        self.assertEqual([(first['action'], first['module']), (second['action'], second['module'])], [('write', 0), ('write', 1)])
        self.assertEqual(self.next()['action'], 'busy')   # the report waits for the store
        self.assertIn('还没完成（可能正在同时开发）', first['prompt'])
        self.assertIn('要等 store 先完成', first['prompt'])
        state = self.ledger.state('p', now=T0 + 1)
        self.assertEqual([m['working'] for m in state['modules']], [True, True, False])
        self.assertEqual(state['modules'][2]['waiting_for'], ['存储'])
        self.assertEqual(state['modules'][2]['after'], ['存储'])
        self.assertEqual(len(state['runs']), 2)
        self.done(1, second['step'])
        merge = self.next()
        self.assertEqual((merge['action'], merge['module'], merge['commit']), ('merge', 1, COMMIT))
        self.assertEqual(self.next()['action'], 'merge')   # nothing else begins before it is merged
        self.ledger.merged('p', 1, commit='c' * 40, now=T0 + 3)
        report = self.next(T0 + 3)
        self.assertEqual((report['action'], report['module'], report['provider']), ('write', 2, 'codex'))
        self.assertIn('2. 存储（folder: store）：存储。【已完成】', report['prompt'])
        with self.assertRaisesRegex(WorkError, '不需要合并'):
            self.ledger.merged('p', 1, commit='c' * 40)

    def test_held_back_providers_wait_while_others_go_on(self):
        first = self.next(skip=['claude'])   # module 1 (Claude) is held back; module 2 (Claude too) as well
        self.assertEqual(first['action'], 'busy')
        page = self.next()
        self.assertEqual(page['module'], 0)
        self.assertEqual(self.next(skip=['claude'])['action'], 'busy')
        with self.assertRaises(WorkError):
            self.next(skip='claude')

    def test_a_writer_can_wait_for_a_module_that_is_not_done_and_goes_on_after_it(self):
        page, store = self.next(), self.next()
        out = result().replace('"how_to_try"', '"waiting_for": [{"folder": "store", "why": "要用 saveEntry"}], "how_to_try"')
        self.assertEqual(self.ledger.finish('p', page['step'], 'ok', output=out, commit=COMMIT, now=T0 + 2)['outcome'], 'ok')
        state = self.ledger.state('p', now=T0 + 2)
        self.assertEqual((state['modules'][0]['state'], state['modules'][0]['round']), ('waiting', 1))
        self.assertEqual(state['modules'][0]['waiting_for'], ['存储'])
        self.assertEqual(self.next(T0 + 2)['action'], 'busy')   # the page waits; the store still runs
        self.done(1, store['step'], T0 + 3)
        self.ledger.merged('p', 1, commit='c' * 40, now=T0 + 3) if self.next(T0 + 3)['action'] == 'merge' else None
        again = self.next(T0 + 4)
        self.assertEqual((again['action'], again['module'], again['round']), ('write', 0, 1))
        self.assertIn('现在它已经完成，请接着把这个模块做完', again['prompt'])

    def test_waiting_for_something_that_waits_back_or_is_unknown_is_refused(self):
        page, store = self.next(), self.next()
        self.done(1, store['step'], T0 + 2)
        out = result().replace('"how_to_try"', '"waiting_for": [{"folder": "nowhere", "why": "x"}], "how_to_try"')
        self.assertEqual(self.ledger.finish('p', page['step'], 'ok', output=out, commit=COMMIT, now=T0 + 2)['outcome'], 'failed')
        self.assertEqual(self.next(T0 + 3)['action'], 'merge')
        self.ledger.merged('p', 1, commit='c' * 40, now=T0 + 3)
        page, report = self.next(T0 + 4), self.next(T0 + 4)
        self.assertEqual((page['module'], report['module']), (0, 2))
        out = result().replace('"how_to_try"', '"waiting_for": [{"folder": "page", "why": "x"}], "how_to_try"')
        self.assertEqual(self.ledger.finish('p', report['step'], 'ok', output=out, commit=COMMIT, now=T0 + 5)['outcome'], 'ok')
        # now the page may not wait for the report: the report waits for the page
        out = result().replace('"how_to_try"', '"waiting_for": [{"folder": "report", "why": "x"}], "how_to_try"')
        outcome = self.ledger.finish('p', page['step'], 'ok', output=out, commit=COMMIT, now=T0 + 7)
        self.assertEqual(outcome['outcome'], 'failed')
        self.assertIn('也在等这个模块', outcome['summary'])

    def test_a_merge_conflict_goes_back_to_the_writer_without_counting_a_round(self):
        page, store = self.next(), self.next()
        self.done(0, page['step'])
        self.assertEqual(self.next()['action'], 'merge')
        self.ledger.merged('p', 0, conflict='d' * 40, files=['index.html'], now=T0 + 3)
        again = self.next(T0 + 4)
        self.assertEqual((again['action'], again['module'], again['round']), ('write', 0, 1))
        self.assertIn('index.html', again['prompt'])
        self.assertIn('<<<<<<<', again['prompt'])
        with self.assertRaises(WorkError):
            self.ledger.merged('p', 0, commit='c' * 40, conflict='d' * 40)

    def test_a_scope_sets_how_long_the_approval_lasts(self):
        other = tempfile.TemporaryDirectory()
        try:
            ledger = WorkLedger(Path(other.name) / 'work.sqlite')
            approval = {'version': 1, 'digest': fingerprint(PARALLEL)}
            with self.assertRaisesRegex(WorkError, '批准范围'):
                ledger.start('q', approval, PARALLEL, scope='forever', now=T0)
            with self.assertRaisesRegex(WorkError, '批准范围'):
                ledger.start('q', approval, PARALLEL, scope='project', seconds=8 * 24 * 3600, now=T0)
            state = ledger.start('q', approval, PARALLEL, scope='request', now=T0)
            self.assertEqual((state['grant']['scope'], state['grant']['expires_at']), ('request', T0 + local_work.REQUEST_SECONDS))
            ledger.stop('q', now=T0 + 1)
            state = ledger.start('q', approval, PARALLEL, scope='project', seconds=3600, now=T0 + 2)
            self.assertEqual((state['grant']['scope'], state['grant']['expires_at']), ('project', T0 + 3602))
            self.assertEqual(ledger.next('q', 'x', now=T0 + 3603)['action'], 'ask_again')
            ledger.stop('q', now=T0 + 3604)
            state = ledger.start('q', approval, PARALLEL, scope='hours', seconds=600, now=T0 + 3605)   # what was left of the 2 hours
            self.assertEqual(state['grant']['expires_at'], T0 + 4205)
            ledger.close()
        finally:
            other.cleanup()

    def test_prerequisites_are_checked_in_the_outline(self):
        bad = json.loads(json.dumps(PARALLEL))
        bad['modules'][0]['after'] = ['report']
        bad['modules'][1]['after'] = ['page']
        with self.assertRaisesRegex(OutlineError, '圈'):
            validate(bad)
        bad = json.loads(json.dumps(PARALLEL))
        bad['modules'][0]['after'] = ['nowhere']
        with self.assertRaisesRegex(OutlineError, '不在大纲里'):
            validate(bad)
        bad['modules'][0]['after'] = ['page']
        with self.assertRaisesRegex(OutlineError, '不在大纲里'):
            validate(bad)
        plain = json.loads(json.dumps(PARALLEL))
        del plain['modules'][2]['after']
        self.assertNotIn('after', validate(plain)['modules'][2])   # left out when empty: older fingerprints stay the same
        self.assertNotIn('after', validate(PARALLEL)['modules'][0])

    def test_an_older_ledger_counts_its_done_modules_as_merged(self):
        other = tempfile.TemporaryDirectory()
        try:
            path = Path(other.name) / 'work.sqlite'
            ledger = WorkLedger(path)
            ledger.db.executescript('DROP TABLE work_modules; CREATE TABLE work_modules (request_id TEXT NOT NULL, idx INTEGER NOT NULL, '
                                    "name TEXT NOT NULL, level TEXT NOT NULL, write_provider TEXT NOT NULL, write_model TEXT, review_provider TEXT NOT NULL, "
                                    "review_model TEXT, state TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0, "
                                    "problems TEXT NOT NULL DEFAULT '[]', reason TEXT, last_commit TEXT, updated_at REAL NOT NULL, "
                                    'phase INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (request_id, idx));'
                                    "INSERT INTO work_modules VALUES ('x', 0, 'a', 'normal', 'claude', NULL, 'codex', NULL, 'done', 1, 0, '[]', NULL, "
                                    "'%s', 1, 0);" % ('e' * 40))
            ledger.close()
            with sqlite3.connect(path) as db:
                db.execute("CREATE TRIGGER fail_backfill BEFORE UPDATE ON work_modules BEGIN SELECT RAISE(ABORT, 'interrupted'); END")
                with self.assertRaisesRegex(sqlite3.IntegrityError, 'interrupted'):
                    WorkLedger(path)
                self.assertNotIn('merged_commit', {r[1] for r in db.execute('PRAGMA table_info(work_modules)')})
                db.execute('DROP TRIGGER fail_backfill')
            ledger = WorkLedger(path)
            row = ledger.db.execute('SELECT merged_commit, waits FROM work_modules').fetchone()
            self.assertEqual((row['merged_commit'], row['waits']), ('e' * 40, '[]'))
            ledger.close()
        finally:
            other.cleanup()


def final(verdict='ok', problems=(), weak=()):
    value = {'verdict': verdict, 'problems': [{'module': m, 'text': t} for m, t in problems], 'weak': list(weak)}
    return '%s\n%s\n%s' % (local_work.FINAL_START, json.dumps(value, ensure_ascii=False), local_work.FINAL_END)


class FinalLookTests(unittest.TestCase):
    """成品检查: the whole product is looked at once all modules are merged, at most twice, and what is weak is told at delivery."""
    HELPERS = [{'provider': p, 'model': None} for p in ('claude', 'codex', 'deepseek')]

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')
        self.addCleanup(self.ledger.close)
        self.now, self.commits = T0, 0

    def outline(self, count=2, **extra):
        return validate({'goal': '记账小工具', 'questions': [], 'modules': [
            {'name': '模块%d' % n, 'folder': 'm%d' % n, 'what': '做%d' % n,
             'criteria': [{'text': '能用', 'check': 'auto'}, {'text': '好看', 'check': 'screenshot'}], 'dispatch': DISPATCH[0]} for n in range(count)], **extra})

    def start(self, outline):
        self.ledger.start('r', {'version': 1, 'digest': fingerprint(outline)}, outline, now=self.now)

    def next(self, **options):
        self.now += 1
        return self.ledger.next('r', '做一个记账小工具', helpers=self.HELPERS, **{'final': True, **options}, now=self.now)

    def drive(self, weak=(), results=('pass', 'pass')):
        """Do whatever comes until something other than writing, checking or merging is handed out."""
        while (step := self.next())['action'] in ('write', 'review', 'merge', 'wait_person'):
            self.now += 1
            if step['action'] == 'write':
                self.commits += 1
                output = result().replace('"how_to_try"', '"weak": %s, "how_to_try"' % json.dumps(list(weak), ensure_ascii=False))
                self.ledger.finish('r', step['step'], 'ok', output=output, commit='%040x' % self.commits, now=self.now)
            elif step['action'] == 'review':
                self.ledger.finish('r', step['step'], 'ok', output=review(results=results), now=self.now)
            elif step['action'] == 'merge':
                self.ledger.merged('r', step['module'], commit='%040x' % (1000 + self.commits), now=self.now)
            else:
                self.ledger.decide_all('r', step['module'], now=self.now)
        return step

    def report(self, step, **report):
        self.now += 1
        return self.ledger.final('r', step['version'], step['provider'], now=self.now, **report)

    def state(self):
        return self.ledger.state('r', now=self.now)

    def test_a_fresh_ai_looks_at_the_whole_product_at_most_twice(self):
        self.start(self.outline())
        step = self.drive(weak=['没在手机上试过'])
        self.assertEqual((step['action'], step['round'], step['provider']), ('final', 1, 'deepseek'))   # the one that took no part
        self.assertNotIn('没在手机上试过', step['prompt'])
        self.assertFalse(self.state()['finished'])
        self.assertEqual(self.next()['version'], step['version'])   # an interrupted look simply starts again
        self.assertEqual(self.report(step, output=final('changes', [(2, '总数和明细对不上')]))['outcome'], 'changes')
        self.assertEqual([m['state'] for m in self.state()['modules']], ['done', 'waiting'])
        fix = self.next()
        self.assertEqual((fix['action'], fix['module']), ('write', 1))
        self.assertIn('成品检查时发现：总数和明细对不上', fix['prompt'])
        self.commits += 1
        self.ledger.finish('r', fix['step'], 'ok', output=result(), commit='%040x' % self.commits, now=self.now)
        second = self.drive()   # drive() would answer a wait_person; the module goes from its check straight to merge
        self.assertEqual((second['action'], second['round']), ('final', 2))
        self.assertIn('总数和明细对不上', second['prompt'])
        self.report(second, output=final('changes', [(1, '按钮挤在一起')], ['导出很大的表没试过']))
        self.assertEqual(self.drive()['action'], 'finished')   # no third look
        state = self.state()
        self.assertTrue(state['finished'])
        self.assertEqual([f['outcome'] for f in state['finals']], ['changes', 'changes'])
        self.assertEqual(state['weak'], ['导出很大的表没试过'])

    def test_the_user_is_not_asked_again_about_a_module_sent_back(self):
        self.start(self.outline())
        self.report(self.drive(), output=final('changes', [(1, '按钮挤在一起')]))
        seen = []
        while (step := self.next())['action'] != 'final':
            seen.append(step['action'])
            if step['action'] == 'write':
                self.ledger.finish('r', step['step'], 'ok', output=result(), commit='f' * 40, now=self.now)
            elif step['action'] == 'review':
                self.ledger.finish('r', step['step'], 'ok', output=review(results=('pass', 'pass')), now=self.now)
            elif step['action'] == 'merge':
                self.ledger.merged('r', 0, commit='e' * 40, now=self.now)
            else:
                self.fail(step['action'])
        self.assertEqual(seen, ['write', 'review', 'merge'])

    def test_small_work_and_callers_that_do_not_ask_get_no_look(self):
        self.start(self.outline(1))
        self.assertEqual(self.drive()['action'], 'finished')
        self.assertEqual(self.state()['finals'], [])

    def test_a_caller_that_does_not_ask_finishes(self):
        self.start(self.outline())
        self.assertEqual(self.drive()['action'], 'final')
        self.assertEqual(self.next(final=False)['action'], 'finished')

    def test_a_look_that_failed_never_holds_up_the_delivery_but_is_said(self):
        self.start(self.outline())
        step = self.drive(weak=['没连真的银行'])
        with self.assertRaisesRegex(WorkError, '不算'):
            self.ledger.final('r', '0' * 64, 'deepseek', output=final(), now=self.now)
        self.assertEqual(self.report(step, message='额度用完了', gate_problems=['npm test 有 1 个没过'])['outcome'], 'failed')
        self.assertEqual(self.next()['action'], 'finished')
        weak = self.state()['weak']
        self.assertEqual(len(weak), 3)
        self.assertIn('npm test 有 1 个没过', weak[0])
        self.assertIn('额度用完了', weak[1])
        self.assertEqual(weak[2], '没连真的银行')

    def test_after_a_change_on_the_users_word_the_old_notes_are_gone(self):
        self.start(self.outline())
        self.report(self.drive(), output=final(weak=['旧的提醒']))
        self.assertEqual(self.next()['action'], 'finished')
        self.assertEqual(self.state()['weak'], ['旧的提醒'])
        self.ledger.applied('r', ['a.txt'], now=self.now)
        self.ledger.tweak('r', 0, '标题改成绿色', now=self.now)
        self.assertEqual(self.state()['weak'], [])

    def test_final_reports_are_parsed_strictly(self):
        self.assertEqual(local_work.parse_final(final('changes', [(2, '不行')], ['a', 'b']), 2), {'problems': [{'module': 1, 'text': '不行'}], 'weak': ['a', 'b'], 'new_modules': []})
        for bad in ('没有标记', final('changes'), final('changes', [(3, '不行')]), final('maybe')):
            with self.assertRaises(WorkError):
                local_work.parse_final(bad, 2)


class ParsingTests(unittest.TestCase):
    def test_reports_are_parsed_strictly(self):
        self.assertEqual(parse_result(result('a', 'b')), {'summary': 'a', 'how_to_try': 'b', 'question': None, 'parts': [], 'waiting_for': [],
                                                       'messages': [], 'handled': [], 'contract_changes': [], 'weak': [], 'new_modules': []})
        for bad in ([{'to': 'x'}], [{'to': '../up', 'text': 'a'}], [{'to': 'x', 'text': 'a' * 900}],
                    [{'to': 'x', 'text': 'a'}] * (local_work.MAX_MESSAGES + 1), {'to': 'x', 'text': 'a'}):
            kept = parse_result(result(messages=bad))['messages']   # a bad one is left out by itself, never the report around it
            self.assertLessEqual(len(kept), local_work.MAX_MESSAGES)
            self.assertTrue(all(m['to'] == 'x' and len(m['text']) in (1, 900) for m in kept))
        bad = [
            '没有标记',
            '%s\n{"summary": "a", "summary": "b", "how_to_try": "c"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
            '%s\n{"summary": "", "how_to_try": "b"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END),
        ]
        for output in bad:
            with self.assertRaises(WorkError, msg=output):
                parse_result(output)

    def test_small_slips_do_not_throw_a_report_away(self):
        report = parse_result(result('改好了。' * 300, 'b', tests=['x'], parts=[{'name': '没写行号', 'what': 'y', 'file': 'a.js'}],
                                     waiting_for=[{'folder': '../x', 'why': 'y'}], handled=[1, '2'],
                                     contract_changes=[{'name': 'a', 'text': 'x' * 801}, {'name': 'b', 'note': 1}]))
        self.assertEqual(report['summary'], '改好了。' * 300)   # the length is the AI's to decide
        self.assertEqual((report['parts'], report['waiting_for'], report['handled']), ([], [], [1]))
        self.assertEqual([(c['name'], len(c['text'])) for c in report['contract_changes']], [('a', 801)])   # the modules that use it need all of it
        self.assertIn('没有写', parse_result('%s\n{"summary": "a"}\n%s' % (local_work.RESULT_START, local_work.RESULT_END))['how_to_try'])

    def test_small_slips_do_not_throw_a_check_away_but_a_judgement_is_never_guessed(self):
        def raw(**value):
            return '%s\n%s\n%s' % (local_work.REVIEW_START, json.dumps(value, ensure_ascii=False), local_work.REVIEW_END)
        parsed = parse_review(raw(verdict='changes', problems=['长' * 320] * 11, severity='high',
                                  criteria=[{'index': 1, 'result': 'partial', 'evidence': '据' * 520, 'note': 1}]), 1)
        self.assertEqual((len(parsed['problems']), len(parsed['problems'][0]), len(parsed['criteria'][0]['evidence'])), (11, 320, 520))   # the writer gets every finding, whole
        self.assertEqual(parsed['criteria'][0]['result'], 'fail')
        self.assertIn('没有满足：缺保存', parse_review(raw(verdict='changes', problems=[],
                      criteria=[{'index': 1, 'result': 'fail', 'evidence': '缺保存'}]), 1)['problems'][0])
        with self.assertRaises(WorkError):   # passed without saying what was looked at
            parse_review(raw(verdict='ok', problems=[], criteria=[{'index': 1, 'result': 'pass', 'evidence': ''}]), 1)

    def test_a_review_must_judge_every_criterion_exactly_once(self):
        self.assertEqual(parse_review(review(results=('pass', 'fail')), 2)['criteria'][1]['result'], 'fail')
        for output, count in [(review(results=('pass',)), 2),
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
                    [{'name': 'x', 'what': 'y'}] * 41]:
            changed = json.loads(json.dumps(planned))
            changed['modules'][0]['parts'] = bad
            with self.assertRaises(OutlineError):
                validate(changed)
        part = {'name': 'saveEntry() 接口', 'what': '写入 localStorage', 'file': 'src/ledger.js', 'start': 3, 'end': 18}
        self.assertEqual(parse_result(result(parts=[part]))['parts'], [part])
        for bad in [dict(part, file='../x.js'), dict(part, file='/etc/passwd'), dict(part, file='a/./b'), dict(part, file='C:\\x'),
                    dict(part, start=0), dict(part, start=9, end=3), dict(part, start='1')]:
            self.assertEqual(parse_result(result(parts=[bad, part]))['parts'], [part], msg=bad)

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
        draft, _ = self.call('request.submit', text='另一份大纲')
        self.call('outline.edit', request=draft['id'], outline=OUTLINE)
        pending, _ = self.call('request.submit', text='只登记')
        listed, _ = self.call('request.list')
        self.assertEqual([row['id'] for row in listed], [rid, draft['id'], pending['id']])
        self.assertEqual(['at' in row['outline'] for row in listed], [True, True, False])
        for row in listed:
            row['outline'].pop('at', None)
        self.assertEqual([row['outline'] for row in listed], [{'versions': 1, 'approved': True},
                                                               {'versions': 1, 'approved': False},
                                                               {'versions': 0, 'approved': False}])
        self.assertIsInstance(listed[0]['work'].pop('started_at'), float)
        self.assertEqual(listed[0]['work'], {'done': 0, 'total': 2, 'finished': False, 'applied': False,
                                             'finished_at': None, 'applied_at': None})
        self.assertIsNone(listed[1]['work'])
        self.assertIsNone(listed[2]['work'])
        stopped, _ = self.call('work.stop', request=rid)
        self.assertEqual(stopped, {'stopped': True, 'running': False})
        self.assertEqual(self.call('work.next', request=rid)[0], {'action': 'stopped'})
        _, error = self.call('work.decide', request=rid, module=0, criterion=1, passed=True)
        self.assertEqual(error, {'message': '这一条现在不需要你验收'})
        _, error = self.call('work.next', request='someone-else')
        self.assertEqual(error, {'message': '找不到这条需求'})
        self.assertEqual(sorted(p.name for p in self.data.iterdir()), ['command-inbox.sqlite', 'outlines.sqlite', 'work.sqlite'])

    def test_story_tells_who_did_what_when_and_no_texts(self):
        rid = self.call('request.submit', text='做一个记账小工具')[0]['id']
        self.assertEqual(self.call('work.story', request=rid), (None, None))
        version, _ = self.call('outline.edit', request=rid, outline=OUTLINE)
        self.call('outline.approve', request=rid, version=version['version'], digest=version['digest'])
        self.call('work.start', request=rid)
        step, _ = self.call('work.next', request=rid)
        self.call('work.finish', request=rid, step=step['step'], outcome='ok', commit=COMMIT, files=['modules/%s/secret.js' % OUTLINE['modules'][0]['folder']],
                  output=result('绝密的汇报', messages=[{'to': 'monthly-total', 'text': '绝密的留言'}]))
        self.call('work.message', request=rid, module=None, text='用户的话')
        story, error = self.call('work.story', request=rid)
        self.assertIsNone(error)
        self.assertEqual([(m['name'], m['after']) for m in story['modules']], [(OUTLINE['modules'][0]['name'], []), (OUTLINE['modules'][1]['name'], [0])])
        self.assertEqual([(o['ai'], o['author']) for o in story['outlines']], [(None, 'user')])
        self.assertLessEqual(story['outlines'][0]['at'], story['approved'])
        self.assertLessEqual(story['approved'], story['started'])
        only = story['steps'][0]
        self.assertEqual((only['module'], only['kind'], only['round'], only['outcome']), (0, 'write', 1, 'ok'))
        self.assertLessEqual(only['start'], only['end'])
        self.assertEqual([(m['from'], m['to']) for m in story['messages']], [(0, 1)])   # the user's own note is not a module's
        self.assertEqual((story['marks'], story['applied']), ([], None))
        for private in ('绝密', '用户的话', 'secret.js', '做一个记账小工具'):
            self.assertNotIn(private, json.dumps(story, ensure_ascii=False))

    def test_backend_work_message_and_retry_handoff_and_attention(self):
        request, _ = self.call('request.submit', text='做一个记账小工具')
        rid = request['id']
        version, _ = self.call('outline.edit', request=rid, outline=OUTLINE)
        self.call('outline.approve', request=rid, version=version['version'], digest=version['digest'])
        self.call('work.start', request=rid)
        # User broadcasts a steering message to all unfinished modules
        state, error = self.call('work.message', request=rid, module=None, text='数字统一保留两位小数')
        self.assertIsNone(error)
        self.assertEqual(len(state['messages']), 2)
        self.assertEqual([m['from_name'] for m in state['messages']], ['你', '你'])
        # Next write step receives the user steering message in its inbox
        step, _ = self.call('work.next', request=rid)
        self.assertIn('来自「你（用户补充）」：数字统一保留两位小数', step['prompt'])
        # Fail repeatedly until module 0 needs user intervention, then hand off via work.retry
        self.call('work.finish', request=rid, step=step['step'], outcome='failed', message='超时')
        for _ in range(local_work.MAX_FAILURES - 1):
            s, _ = self.call('work.next', request=rid)
            self.call('work.finish', request=rid, step=s['step'], outcome='failed', message='超时')
        listed, _ = self.call('request.list')
        self.assertEqual(listed[0]['attention'], {'accepting': 0, 'failed': 1})
        retried, error = self.call('work.retry', request=rid, module=0, note='换个简单写法',
                                   handoff={'provider': 'codex', 'model': 'gpt-5.3-codex'})
        self.assertIsNone(error)
        self.assertEqual(retried['modules'][0]['state'], 'waiting')
        self.assertEqual(retried['modules'][0]['rescuer'], {'provider': 'codex', 'model': 'gpt-5.3-codex'})
        next_write, _ = self.call('work.next', request=rid)
        self.assertEqual((next_write['provider'], next_write['model']), ('codex', 'gpt-5.3-codex'))
        self.assertIn('这个模块改由你接手', next_write['prompt'])
        self.assertIn('用户补充：换个简单写法', next_write['prompt'])


class CollaborationWorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def test_writer_handoffs_stay_out_of_blind_review_but_scanned_paths_are_visible(self):
        commit2 = 'b' * 40
        clean = validate(OUTLINE)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('r1', approval, clean, now=T0)
        # Complete and merge module 0 with reported parts, files, and a message to module 1
        w0 = self.ledger.next('r1', '记账', now=T0 + 1)
        self.assertIn('started_at', self.ledger.state('r1', now=T0 + 1)['running'])
        part = {'name': 'saveEntry() 接口', 'what': '按分写入账目', 'file': 'modules/ledger-entry/store.js', 'start': 1, 'end': 24}
        self.ledger.finish('r1', w0['step'], 'ok',
                           output=result('完成了记账存储接口', '打开试一试', parts=[part],
                                         messages=[{'to': 'monthly-total', 'text': '请调用 saveEntry 的分值字段'}]),
                           commit=COMMIT, files=['modules/ledger-entry/store.js', 'modules/ledger-entry/index.js'], now=T0 + 2)
        r0 = self.ledger.next('r1', '记账', now=T0 + 3)
        self.assertNotIn('和这个模块有关的协作消息', r0['prompt'])
        self.assertNotIn('请调用 saveEntry 的分值字段', r0['prompt'])
        self.ledger.finish('r1', r0['step'], 'ok', output=review('ok', [], ('pass',)), now=T0 + 4)
        merge = self.ledger.next('r1', '记账', now=T0 + 5)
        self.assertEqual(merge['action'], 'merge')
        self.ledger.merged('r1', 0, commit=commit2, now=T0 + 6)
        # Module 1 starts: its write prompt gets module 0's actual living contract + inbox message
        w1 = self.ledger.next('r1', '记账', now=T0 + 7)
        self.assertEqual((w1['action'], w1['module']), ('write', 1))
        self.assertIn('别的模块的实际产出（项目公告板', w1['prompt'])
        self.assertIn('saveEntry() 接口（modules/ledger-entry/store.js:1-24）', w1['prompt'])
        accepted = w1['live']['accepted']
        self.assertIn('saveEntry() 接口', accepted)
        self.assertIn(commit2, accepted)
        self.assertNotIn('请调用 saveEntry 的分值字段', accepted)
        self.assertEqual(self.ledger.live('r1', w1['step'])['accepted'], accepted)
        self.assertIn(accepted, self.ledger.prompt_for('r1', 1, '记账')['prompt'])
        self.assertIn('- #1 来自「记一笔账」：请调用 saveEntry 的分值字段', w1['prompt'])
        self.assertEqual(w1['prompt'].count('来自「'), 1)   # contracts section must not spoof inbox line format
        # State exposes step file_count and module files list for the multi-file code viewer
        st = self.ledger.state('r1', now=T0 + 7)
        self.assertEqual(st['modules'][0]['steps'][0]['file_count'], 2)
        self.assertEqual(st['modules'][0]['files'], ['modules/ledger-entry/store.js', 'modules/ledger-entry/index.js'])
        # The other module’s version and paths are verifiable. Its writer’s account is not evidence.
        self.ledger.finish('r1', w1['step'], 'ok', output=result('按月汇总做好了'), commit=commit2,
                           files=['modules/monthly-total/index.js'], now=T0 + 8)
        r1 = self.ledger.next('r1', '记账', now=T0 + 9)
        self.assertEqual((r1['action'], r1['module']), ('review', 1))
        self.assertIn('别的模块的实际产出（项目公告板', r1['prompt'])
        self.assertIn(commit2, r1['prompt'])
        self.assertIn('modules/ledger-entry/store.js', r1['prompt'])
        self.assertNotIn('完成了记账存储接口', r1['prompt'])
        self.assertNotIn('按月汇总做好了', r1['prompt'])
        with self.ledger.db:
            self.ledger.db.execute("UPDATE work_modules SET state='waiting', merged_commit=NULL WHERE request_id='r1' AND idx=0")
        self.assertNotIn(accepted, self.ledger.prompt_for('r1', 1, '记账')['prompt'])
        self.assertNotIn('和这个模块有关的协作消息', r1['prompt'])
        self.assertNotIn('请调用 saveEntry 的分值字段', r1['prompt'])

    def test_retry_handoff_to_original_reviewer_swaps_checker_to_preserve_cross_review(self):
        clean = validate(OUTLINE)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('r1', approval, clean, now=T0)
        # Original dispatch for module 0: write=claude, review=codex. Force module 0 to failed.
        for n in range(local_work.MAX_FAILURES):
            s = self.ledger.next('r1', '记账', now=T0 + n + 1)
            self.ledger.finish('r1', s['step'], 'failed', message='失败', now=T0 + n + 1.5)
        # User hands off module 0 to codex (which was the original reviewer!)
        self.ledger.retry('r1', 0, handoff={'provider': 'codex', 'model': 'gpt-5.3-codex'}, now=T0 + 10)
        w = self.ledger.next('r1', '记账', now=T0 + 11)
        self.assertEqual((w['action'], w['provider']), ('write', 'codex'))
        self.ledger.finish('r1', w['step'], 'ok', output=result('Codex 换思路写好了'), commit=COMMIT, now=T0 + 12)
        rev = self.ledger.next('r1', '记账', now=T0 + 13)
        self.assertEqual((rev['action'], rev['provider']), ('review', 'claude'))   # swapped so codex never checks its own code

    def test_post_message_reopens_finished_module_before_apply_and_blocks_after_apply(self):
        commit2 = 'b' * 40
        clean = validate(OUTLINE)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('r1', approval, clean, now=T0)
        # Complete both modules so the plan is finished (not yet applied)
        for idx, commit in [(0, COMMIT), (1, commit2)]:
            w = self.ledger.next('r1', '记账', now=T0 + idx * 10 + 1)
            self.ledger.finish('r1', w['step'], 'ok', output=result(), commit=commit, now=T0 + idx * 10 + 2)
            r = self.ledger.next('r1', '记账', now=T0 + idx * 10 + 3)
            self.ledger.finish('r1', r['step'], 'ok', output=review('ok', [], ('pass',) * len(clean['modules'][idx]['criteria'])), now=T0 + idx * 10 + 4)
            if idx == 1:
                self.ledger.decide('r1', 1, 2, True, now=T0 + idx * 10 + 5)
            m = self.ledger.next('r1', '记账', now=T0 + idx * 10 + 6)
            self.ledger.merged('r1', m['module'], commit=commit, now=T0 + idx * 10 + 7)
        self.assertEqual(self.ledger.next('r1', '记账', now=T0 + 30)['action'], 'finished')
        # Broadcast refused when all done; targeted message reopens that module and clears finished_at
        with self.assertRaisesRegex(WorkError, '具体模块'):
            self.ledger.post_message('r1', None, '再改改', now=T0 + 31)
        st = self.ledger.post_message('r1', 0, '按钮文字改大一点', now=T0 + 32)
        self.assertFalse(st['finished'])
        self.assertEqual(st['modules'][0]['state'], 'waiting')
        self.assertEqual(st['messages'][-1]['effect'], 'reopened')
        self.assertEqual(st['messages'][-1]['from_name'], '你')
        # Finish module 0 again and apply; post_message is then refused
        self.ledger.start('r1', approval, clean, now=T0 + 33)
        w = self.ledger.next('r1', '记账', now=T0 + 34)
        self.assertIn('来自「你（用户补充）」：按钮文字改大一点', w['prompt'])
        self.ledger.finish('r1', w['step'], 'ok', output=result(), commit=commit2, now=T0 + 35)
        r = self.ledger.next('r1', '记账', now=T0 + 36)
        self.ledger.finish('r1', r['step'], 'ok', output=review('ok', [], ('pass',)), now=T0 + 37)
        m = self.ledger.next('r1', '记账', now=T0 + 38)
        self.ledger.merged('r1', m['module'], commit=commit2, now=T0 + 39)
        self.assertEqual(self.ledger.next('r1', '记账', now=T0 + 40)['action'], 'finished')
        self.ledger.applied('r1', ['index.html'], now=T0 + 41)
        with self.assertRaisesRegex(WorkError, '说一句话就能改'):
            self.ledger.post_message('r1', 0, '还要改', now=T0 + 42)

    def test_automatic_cross_ai_failover_on_writer_and_reviewer_failures(self):
        clean = validate(OUTLINE)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('r1', approval, clean, now=T0)
        helpers = [{'provider': 'claude', 'model': 'opus'}, {'provider': 'codex', 'model': None}, {'provider': 'antigravity', 'model': 'g'}]
        # Module 0 writer (claude) fails MAX_FAILURES times -> automatically fails over to antigravity without blocking
        for n in range(local_work.MAX_FAILURES):
            w = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + n + 1)
            self.assertEqual((w['action'], w['provider']), ('write', 'claude'))
            self.ledger.finish('r1', w['step'], 'failed', message='额度用完了', now=T0 + n + 1.5)
        takeover = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 5)
        self.assertEqual((takeover['action'], takeover['provider'], takeover['model']), ('write', 'antigravity', 'g'))
        self.assertIn('前面负责的 AI 连续出错，已自动改由你接手', takeover['prompt'])
        st = self.ledger.state('r1', now=T0 + 5)
        self.assertEqual(st['modules'][0]['failovers'], 1)
        self.assertEqual(st['modules'][0]['rescuer']['provider'], 'antigravity')
        # If the failover AI ALSO fails twice, failovers cap is hit and user is cleanly asked
        self.ledger.finish('r1', takeover['step'], 'failed', message='也挂了', now=T0 + 6)
        retry_takeover = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 7)
        self.ledger.finish('r1', retry_takeover['step'], 'failed', message='还是挂了', now=T0 + 8)
        self.assertEqual(self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 9)['action'], 'blocked')
        # Manual retry resets failovers budget; now test reviewer automatic failover on module 1
        self.ledger.retry('r1', 0, now=T0 + 10)
        w0 = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 11)
        self.ledger.finish('r1', w0['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 12)
        # Reviewer (codex) fails twice -> antigravity cannot review its own write, so claude (not failed_p, not writer) takes over review!
        for n in range(local_work.MAX_FAILURES):
            rv = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 13 + n)
            self.assertEqual((rv['action'], rv['provider']), ('review', 'codex'))
            self.ledger.finish('r1', rv['step'], 'failed', message='codex 限流', now=T0 + 13.5 + n)
        rev_takeover = self.ledger.next('r1', '记账', helpers=helpers, now=T0 + 20)
        self.assertEqual((rev_takeover['action'], rev_takeover['provider']), ('review', 'claude'))
        self.assertEqual(self.ledger.state('r1', now=T0 + 20)['modules'][0]['rescue_reviewer']['provider'], 'claude')

    def test_defer_person_autopilot_verifies_and_finishes_without_mid_flight_stops(self):
        clean = validate(OUTLINE)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('r1', approval, clean, defer_person=True, now=T0)
        self.assertTrue(self.ledger.state('r1', now=T0)['defer_person'])
        # Finish module 0
        w0 = self.ledger.next('r1', '记账', now=T0 + 1)
        self.ledger.finish('r1', w0['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
        r0 = self.ledger.next('r1', '记账', now=T0 + 3)
        self.ledger.finish('r1', r0['step'], 'ok', output=review('ok', [], ('pass',)), now=T0 + 4)
        self.ledger.merged('r1', 0, commit='c' * 40, now=T0 + 5)
        # Module 1 has a screenshot criterion: in defer_person mode, AI failing it sends it back for auto-fix
        w1 = self.ledger.next('r1', '记账', now=T0 + 6)
        self.ledger.finish('r1', w1['step'], 'ok', output=result(), commit='b' * 40, now=T0 + 7)
        r1 = self.ledger.next('r1', '记账', now=T0 + 8)
        self.assertEqual(self.ledger.finish('r1', r1['step'], 'ok', output=review('ok', [], ('pass', 'fail')), now=T0 + 9)['outcome'], 'changes')
        # Round 2 passes all criteria -> directly done without pausing for wait_person!
        w1_b = self.ledger.next('r1', '记账', now=T0 + 10)
        self.assertEqual((w1_b['action'], w1_b['round']), ('write', 2))
        self.ledger.finish('r1', w1_b['step'], 'ok', output=result(), commit='d' * 40, now=T0 + 11)
        r1_b = self.ledger.next('r1', '记账', now=T0 + 12)
        self.ledger.finish('r1', r1_b['step'], 'ok', output=review('ok', [], ('pass', 'pass')), now=T0 + 13)
        st = self.ledger.state('r1', now=T0 + 13)
        self.assertEqual(st['modules'][1]['state'], 'done')
        self.assertEqual([(c['result'], c['decided_by']) for c in st['modules'][1]['criteria']], [('pass', 'ai'), ('pass', 'ai')])
        m1 = self.ledger.next('r1', '记账', now=T0 + 14)
        self.assertEqual((m1['action'], m1['module']), ('merge', 1))
        self.ledger.merged('r1', 1, commit='e' * 40, now=T0 + 15)
        self.assertEqual(self.ledger.next('r1', '记账', now=T0 + 16)['action'], 'finished')

    def test_decide_all_and_mid_flight_set_defer_person_promote_accepting_modules(self):
        # Outline with 2 parallel modules both needing person checks
        multi = validate({
            'goal': '双模块并行验收测试',
            'modules': [
                {'name': 'A', 'folder': 'mod-a', 'what': 'A', 'dispatch': DISPATCH[0],
                 'criteria': [{'text': '视觉1', 'check': 'screenshot'}, {'text': '手试2', 'check': 'person'}]},
                {'name': 'B', 'folder': 'mod-b', 'what': 'B', 'dispatch': DISPATCH[1],
                 'criteria': [{'text': '手试B', 'check': 'person'}]},
            ],
        })
        approval = {'version': 1, 'digest': fingerprint(multi)}
        self.ledger.start('r2', approval, multi, now=T0)
        for idx, count in [(0, 2), (1, 1)]:
            w = self.ledger.next('r2', '测试', now=T0 + idx * 5 + 1)
            self.ledger.finish('r2', w['step'], 'ok', output=result(), commit=COMMIT, now=T0 + idx * 5 + 2)
            r = self.ledger.next('r2', '测试', now=T0 + idx * 5 + 3)
            self.ledger.finish('r2', r['step'], 'ok', output=review('ok', [], ('pass',) * count), now=T0 + idx * 5 + 4)
        self.assertEqual([m['state'] for m in self.ledger.state('r2', now=T0 + 20)['modules']], ['accepting', 'accepting'])
        # decide_all on module 0 passes both criteria in one call
        st = self.ledger.decide_all('r2', 0, now=T0 + 21)
        self.assertEqual([m['state'] for m in st['modules']], ['done', 'accepting'])
        self.assertEqual([c['decided_by'] for c in st['modules'][0]['criteria']], ['user', 'user'])
        # set_defer_person(True, promote=True): module 1 is not simply passed; its checker looks again under the hands-free rules
        st2 = self.ledger.set_defer_person('r2', True, promote=True, now=T0 + 22)
        self.assertTrue(st2['defer_person'])
        self.assertEqual([m['state'] for m in st2['modules']], ['done', 'reviewing'])
        again = self.ledger.next('r2', '测试', now=T0 + 23)
        while again['action'] == 'merge':   # module 0 goes into the main work copy first
            self.ledger.merged('r2', again['module'], commit='e' * 40, now=T0 + 23)
            again = self.ledger.next('r2', '测试', now=T0 + 23)
        self.assertEqual((again['action'], again['module']), ('review', 1))
        # the checker finds the person criterion fails: back to the writer, never passed for the user
        self.ledger.finish('r2', again['step'], 'ok', output=review('ok', [], ('fail',)), now=T0 + 24)
        self.assertEqual(self.ledger.state('r2', now=T0 + 25)['modules'][1]['state'], 'waiting')

    def test_turning_hands_free_on_mid_flight_passes_only_what_the_checker_passes(self):
        one = validate({'goal': '一个模块', 'modules': [{'name': 'B', 'folder': 'mod-b', 'what': 'B', 'dispatch': DISPATCH[1],
                                                       'criteria': [{'text': '手试B', 'check': 'person'}]}]})
        self.ledger.start('r3', {'version': 1, 'digest': fingerprint(one)}, one, now=T0)
        w = self.ledger.next('r3', '测试', now=T0 + 1)
        self.ledger.finish('r3', w['step'], 'ok', output=result(), commit=COMMIT, now=T0 + 2)
        r = self.ledger.next('r3', '测试', now=T0 + 3)
        self.ledger.finish('r3', r['step'], 'ok', output=review('ok', [], ('pass',)), now=T0 + 4)
        self.ledger.set_defer_person('r3', True, promote=True, now=T0 + 5)
        again = self.ledger.next('r3', '测试', now=T0 + 6)
        self.ledger.finish('r3', again['step'], 'ok', output=review('ok', [], ('pass',)), now=T0 + 7)
        module = self.ledger.state('r3', now=T0 + 8)['modules'][0]
        self.assertEqual((module['state'], module['criteria'][0]['decided_by']), ('done', 'ai'))


if __name__ == '__main__':
    unittest.main()


AGREED = validate({**PARALLEL, 'contracts': [
    {'name': '存储接口', 'owner': 'store', 'users': ['page', 'report', 'nowhere'], 'text': 'save(entry) 存一笔；list() 取全部'},
    {'name': '没人用', 'owner': 'store', 'users': ['store'], 'text': '被丢掉'},
    {'name': '没主人', 'owner': 'gone', 'users': ['page'], 'text': '被丢掉'}]})
EXPORTS = [{'kind': 'function', 'name': 'save', 'signature': 'save(entry)', 'file': 'modules/store/store.js', 'line': 3}]


def written(**extra):
    value = {'summary': '做好了', 'how_to_try': '打开就能用', **extra}
    return '%s\n%s\n%s' % (local_work.RESULT_START, json.dumps(value, ensure_ascii=False), local_work.RESULT_END)


class AgreementTests(unittest.TestCase):
    """接口约定, the notice board, the live inbox, replies, and messages from checkers."""
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')
        self.ledger.start('p', {'version': 1, 'digest': fingerprint(AGREED)}, AGREED, now=T0)

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def next(self, now=T0 + 1):
        return self.ledger.next('p', '记账', now=now)

    def test_the_outline_keeps_only_agreements_between_real_modules(self):
        self.assertEqual(AGREED['contracts'], [{'name': '存储接口', 'owner': 'store', 'users': ['page', 'report'],
                                                'text': 'save(entry) 存一笔；list() 取全部'}])
        self.assertEqual(fingerprint(validate({**PARALLEL, 'contracts': []})), fingerprint(PARALLEL))   # old outlines keep their print
        for bad in ([{'name': 'a', 'owner': 'store', 'users': ['page'], 'text': 'x'}] * 2,
                    [{'name': 'a', 'owner': 'store', 'users': 'page', 'text': 'x'}], 'x'):
            with self.assertRaises(OutlineError):
                validate({**PARALLEL, 'contracts': bad})

    def test_agreements_board_live_inbox_and_replies(self):
        page, store = self.next(), self.next()
        self.assertEqual([page['module'], store['module']], [0, 1])
        self.assertIn('「存储接口」（第 1 版，「存储」提供，「页面」、「报表」 使用）【你要用的】', page['prompt'])
        self.assertIn('save(entry) 存一笔', page['prompt'])
        self.assertNotIn('contract_changes', page['prompt'])   # only the owner may change it
        self.assertIn('contract_changes', store['prompt'])
        self.assertIn('.super-agent-board/', page['prompt'])
        self.assertEqual((page['live']['dir'], page['folder']), ('.super-agent-board', 'page'))
        self.assertIn('（别的模块还没有做完任何一步）', page['live']['board'])
        self.assertIn('（暂时没有消息）', page['live']['inbox'])
        # the store's writer changes the agreement it offers, tells the page something, and the app read its real exports
        self.ledger.finish('p', store['step'], 'ok', commit=COMMIT, exports=EXPORTS, now=T0 + 2, output=written(
            contract_changes=[{'name': '存储接口', 'text': 'save(entry, when) 存一笔；list() 取全部', 'why': '要记时间'}],
            messages=[{'to': 'page', 'text': '保存按钮要传时间'}]))
        self.assertEqual(self.ledger.running_writes('p'), [page['step']])
        live = self.ledger.live('p', page['step'])
        self.assertIn('模块 2「存储」（modules/store/）【进行中】', live['board'])
        self.assertIn('function save(entry)（modules/store/store.js:3）', live['board'])
        self.assertEqual(live['accepted'], '')
        self.assertNotIn('function save(entry)', self.ledger.prompt_for('p', 0, '记账')['prompt'])
        self.assertIn('第 2 版', live['board'])
        self.assertIn('#2 来自「存储（接口约定）」：接口约定「存储接口」改成了第 2 版（要记时间）', live['inbox'])
        self.assertIn('#1 来自「存储」：保存按钮要传时间', live['inbox'])
        state = self.ledger.state('p', now=T0 + 2)
        self.assertEqual([(c['name'], c['version'], c['why']) for c in state['contracts']], [('存储接口', 2, '要记时间')])
        self.assertEqual(state['modules'][1]['exports'], EXPORTS)
        self.assertEqual([(h['name'], h['version'], h['by'], h['why']) for h in state['contract_history']], [('存储接口', 2, '存储', '要记时间')])
        self.assertEqual([(m['to_name'], m['role'], m['seen']) for m in state['messages']],
                         [('页面', 'write', True), ('页面', 'contract', True), ('报表', 'contract', False)])
        # the page handled the agreement change it saw while it worked, answers the store, and asks to change an agreement it uses
        self.ledger.finish('p', page['step'], 'ok', commit=COMMIT, now=T0 + 3, output=written(
            handled=[1, 2, 99], messages=[{'reply_to': 1, 'text': '已经传了'}],
            contract_changes=[{'name': '存储接口', 'text': '别的写法', 'why': '想要 Promise'}]))
        messages = self.ledger.state('p', now=T0 + 3)['messages']
        self.assertEqual([m['read'] for m in messages[:3]], [True, True, False])   # #3 is the report's
        self.assertEqual([(m['from_name'], m['to_name'], m['reply_to'], m['text']) for m in messages[3:]],
                         [('页面', '存储', 1, '已经传了'), ('页面', '存储', None, '建议改接口约定「存储接口」：想要 Promise')])
        self.assertEqual(self.ledger.state('p', now=T0 + 3)['contracts'][0]['version'], 2)
        self.assertIsNone(self.ledger.live('p', page['step']))   # over
        # the page's checker tells the store something; the user answers the store's message
        check = self.next(T0 + 4)
        self.assertEqual((check['action'], check['module']), ('review', 0))
        self.assertIn('请核对这个模块是否照约定实现', check['prompt'])
        self.assertIn('save(entry) 存一笔', check['prompt'])
        self.assertNotIn('save(entry, when) 存一笔', check['prompt'])
        self.assertNotIn('要记时间', check['prompt'])
        value = {'verdict': 'ok', 'problems': [], 'criteria': [{'index': 1, 'result': 'pass', 'evidence': '看了'}],
                 'messages': [{'to': 'store', 'text': 'list() 没有按时间排序'}]}
        self.ledger.finish('p', check['step'], 'ok', now=T0 + 5, output='%s\n%s\n%s' % (
            local_work.REVIEW_START, json.dumps(value, ensure_ascii=False), local_work.REVIEW_END))
        self.ledger.post_message('p', None, '时间用 ISO 格式', reply_to=1, now=T0 + 6)
        messages = self.ledger.state('p', now=T0 + 6)['messages']
        self.assertEqual([(m['from_name'], m['to_name'], m['role'], m['reply_to']) for m in messages[5:]],
                         [('页面', '存储', 'review', None), ('你', '存储', 'user', 1)])
        with self.assertRaises(WorkError):
            self.ledger.post_message('p', None, '回复不存在的', reply_to=99, now=T0 + 6)
        # the store's next round reads everything addressed to it, numbered, with what it answers
        merge = self.next(T0 + 7)
        self.assertEqual((merge['action'], merge['module']), ('merge', 0))
        self.ledger.merged('p', 0, commit='c' * 40, now=T0 + 7)
        review_store = self.next(T0 + 7)
        self.assertEqual((review_store['action'], review_store['module']), ('review', 1))
        self.ledger.finish('p', review_store['step'], 'ok', output=review('changes', ['再改改']), now=T0 + 7)
        again = self.next(T0 + 8)
        self.assertEqual((again['action'], again['module']), ('write', 1))
        self.assertIn('#4 来自「页面」（回复 #1）：已经传了', again['prompt'])
        self.assertIn('#6 来自「页面 的检查员」：list() 没有按时间排序', again['prompt'])
        self.assertIn('#7 来自「你（用户补充）」（回复 #1）：时间用 ISO 格式', again['prompt'])

    def test_bad_reports_and_exports_are_refused(self):
        for extra in ({'contract_changes': [{'name': 'a'}]}, {'handled': ['1']}, {'messages': [{'text': '没写给谁'}]},
                      {'messages': [{'reply_to': 0, 'text': 'x'}]}):
            self.assertEqual([parse_result(written(**extra))[k] for k in extra], [[]])
        page = self.next()
        for bad in ([{**EXPORTS[0], 'file': '../x'}], [{**EXPORTS[0], 'kind': 'weird'}], [EXPORTS[0]] * 41, 'x'):
            with self.assertRaises(WorkError):
                self.ledger.finish('p', page['step'], 'ok', output=written(), commit=COMMIT, exports=bad, now=T0 + 2)

    def test_rescue_prompt_includes_diagnostic_handoff_brief(self):
        # Fail MAX_ROUNDS rounds on module 0 so it enters rescue, then verify the rescuer receives the structured brief.
        for r in range(local_work.MAX_ROUNDS):
            w = self.next(T0 + r * 10 + 1)
            self.assertEqual((w['action'], w['module']), ('write', 0))
            self.ledger.finish('p', w['step'], 'ok', commit=COMMIT, files=['modules/page/view.js'],
                               output=written(summary='第 %d 次尝试修按钮对齐' % (r + 1)), now=T0 + r * 10 + 2)
            # finish module 1 write if scheduled before module 0 review
            rev = self.next(T0 + r * 10 + 3)
            while rev['module'] != 0:
                self.ledger.finish('p', rev['step'], 'ok', commit=COMMIT, output=written(), now=T0 + r * 10 + 3)
                rev = self.next(T0 + r * 10 + 3)
            self.assertEqual((rev['action'], rev['module']), ('review', 0))
            self.ledger.finish('p', rev['step'], 'ok', output=review('changes', ['按钮点击没反应']), now=T0 + r * 10 + 4)
        rescuer = self.ledger.next('p', '做个工具', helpers=[{'provider': 'gemini', 'model': 'gemini-pro'}], now=T0 + 100)
        while rescuer['module'] != 0:
            self.ledger.finish('p', rescuer['step'], 'ok', commit=COMMIT, output=written() if rescuer['action'] == 'write' else review('ok', []), now=T0 + 101)
            rescuer = self.ledger.next('p', '做个工具', helpers=[{'provider': 'gemini', 'model': 'gemini-pro'}], now=T0 + 102)
        self.assertEqual((rescuer['action'], rescuer['module'], rescuer['provider']), ('write', 0, 'gemini'))
        self.assertIn('前任踩坑病历单', rescuer['prompt'])
        self.assertIn('modules/page/view.js', rescuer['prompt'])
        self.assertIn('换道要求', rescuer['prompt'])

    def test_start_propagates_module_difficulty_to_level_and_finish_records_model_and_effort(self):
        outline = json.loads(json.dumps(OUTLINE))
        outline['modules'][0]['level'] = 'normal'
        outline['modules'][0]['difficulty'] = 'hard'
        clean = validate(outline)
        approval = {'version': 1, 'digest': fingerprint(clean)}
        self.ledger.start('diff-req', approval, outline, now=T0)
        step = self.ledger.next('diff-req', '做记账工具', now=T0 + 1)
        self.assertEqual(step['level'], 'hard')
        self.assertEqual(self.ledger.state('diff-req', now=T0 + 1)['modules'][0]['level'], 'hard')
        # finish() optionally records actual executed model & effort (e.g. after escalation)
        self.ledger.finish('diff-req', step['step'], 'ok', output=result(), commit=COMMIT,
                           model='opus', effort='xhigh', now=T0 + 2)
        recorded = self.ledger.state('diff-req', now=T0 + 2)['modules'][0]['steps'][-1]
        self.assertEqual((recorded['model'], recorded['effort']), ('opus', 'xhigh'))
        # Invalid effort is refused; omitting model/effort remains backwards compatible
        rev = self.ledger.next('diff-req', '做记账工具', now=T0 + 3)
        with self.assertRaises(WorkError):
            self.ledger.finish('diff-req', rev['step'], 'ok', output=review(), effort='ultra', now=T0 + 4)
        self.ledger.finish('diff-req', rev['step'], 'ok', output=review(), now=T0 + 4)
        rev_step = self.ledger.state('diff-req', now=T0 + 4)['modules'][0]['steps'][-1]
        self.assertIsNone(rev_step['effort'])

    def test_legacy_work_modules_table_migrates_check_constraint_to_allow_light(self):
        legacy_db = Path(self.dir.name) / 'legacy.sqlite'
        conn = sqlite3.connect(str(legacy_db))
        conn.executescript(local_work.SCHEMA.replace(
            "CHECK(level IN ('light', 'normal', 'hard'))",
            "CHECK(level IN ('normal', 'hard'))",
        ).replace(', effort TEXT', ''))
        conn.close()
        migrated = WorkLedger(legacy_db)
        try:
            migrated.db.execute(
                'INSERT INTO work_modules (request_id, idx, name, level, write_provider, write_model, review_provider, '
                'review_model, state, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
                ('r-light', 0, '文档整理', 'light', 'claude', 'haiku', 'codex', 'gpt-6.2-sol', 'waiting', T0),
            )
            row = migrated.db.execute('SELECT level FROM work_modules WHERE request_id=?', ('r-light',)).fetchone()
            self.assertEqual(row['level'], 'light')
        finally:
            migrated.close()

