"""Outlines for the desktop planning step: the ledger, the prompts, parsing the AI's answer, and the backend actions. Synthetic only."""
import copy
import json
import os
from pathlib import Path
import tempfile
import unittest

from super_agent import local_planner
from super_agent.local_backend import handle
from super_agent.local_channel import LocalChannel
from super_agent.outline_plans import OutlineError, OutlineLedger, fingerprint, validate, vague_criteria

GOOD = {
    'goal': '一个记录每天花销的小工具，能按月份看总数。',
    'modules': [
        {'name': '记一笔账', 'what': '填日期、金额、用途，点保存就记下来。',
         'criteria': [{'text': '填好后保存，关掉再打开还在', 'check': 'auto'}, {'text': '手机上也能顺手填', 'check': 'person'}]},
        {'name': '按月看总数', 'what': '选一个月，显示这个月一共花了多少。',
         'criteria': [{'text': '选 11 月，总数和手算的一致', 'check': 'auto'}, {'text': '页面一眼能看清总数', 'check': 'screenshot'}]},
    ],
    'questions': [{'text': '要不要在几台设备之间同步？', 'options': ['不用', '要'], 'answer': None}],
}


AGENTS = [{'id': 'claude', 'name': 'Claude', 'strengths': '写代码最强',
           'models': [{'model': 'sonnet', 'label': 'Sonnet（省额度）'}, {'model': 'opus', 'label': 'Opus（质量高）'}]},
          {'id': 'codex', 'name': 'ChatGPT（Codex）', 'strengths': '检查时常能发现安全问题', 'models': [{'model': None, 'label': '默认模型'}]}]
CANDIDATES = [{'id': 'm-0123456789abcdef', 'name': '记账表格', 'summary': '一张能增删改的记账表', 'source': 'public'}]
SONNET_CODEX = {'write': {'provider': 'claude', 'model': 'sonnet'}, 'review': {'provider': 'codex', 'model': None}}


def dispatched(outline, table=None):
    """The outline with every module handed out (as the planning AI writes it)."""
    value = copy.deepcopy(outline)
    for n, module in enumerate(value['modules']):
        module['dispatch'] = copy.deepcopy((table or [SONNET_CODEX] * len(value['modules']))[n])
        module.setdefault('folder', 'module-%d' % (n + 1))
    return value


def wrapped(value, start=local_planner.OUTLINE_START, end=local_planner.OUTLINE_END, before='好的，大纲如下：', after='\n以上。'):
    return '%s\n%s\n%s\n%s%s' % (before, start, json.dumps(value, ensure_ascii=False), end, after)


class ValidationTests(unittest.TestCase):
    def test_direct_api_can_join_all_seven_programs_and_only_use_its_offered_model(self):
        agents = copy.deepcopy(AGENTS)
        for provider in ('antigravity', 'kimi', 'grok', 'deepseek', 'glm'):
            agents.append({'id': provider, 'name': provider, 'strengths': '', 'models': [{'model': None, 'label': '默认'}]})
        direct = {'provider': 'openai-compat', 'model': 'example/demo'}
        agents.append({'id': direct['provider'], 'name': 'API 直连', 'strengths': '',
                       'models': [{'model': direct['model'], 'label': 'Demo'}]})
        offered, candidates = local_planner.context(agents, [])
        outline = validate(dispatched(GOOD, [{'write': direct, 'review': SONNET_CODEX['review']}, SONNET_CODEX]))
        local_planner.check_against(outline, offered, candidates)
        outline['modules'][0]['dispatch']['write']['model'] = 'other'
        with self.assertRaises(OutlineError):
            local_planner.check_against(outline, offered, candidates)


    def test_browser_trial_is_frozen_and_only_declares_user_actions(self):
        outline = copy.deepcopy(GOOD)
        criterion = outline['modules'][0]['criteria'][0]
        criterion['trial'] = [{'op': 'click', 'target': '保存'}, {'op': 'see', 'text': '保存成功'}]
        self.assertEqual(validate(outline)['modules'][0]['criteria'][0]['trial'], criterion['trial'])
        for invalid in [[{'op': 'eval', 'text': 'anything'}], [{'op': 'click', 'target': '保存'}],
                        [{'op': 'see', 'text': '静态标题'}] * 2]:
            criterion['trial'] = invalid
            with self.assertRaises(OutlineError):
                validate(outline)

    def test_a_good_outline_is_kept_in_one_canonical_shape(self):
        clean = validate(GOOD)
        self.assertEqual(clean['modules'][1]['criteria'][1]['check'], 'screenshot')
        self.assertEqual(fingerprint(clean), fingerprint(validate(json.loads(json.dumps(GOOD)))))
        spaced = copy.deepcopy(GOOD)
        spaced['goal'] = '  ' + GOOD['goal'] + '  '
        self.assertEqual(validate(spaced)['goal'], GOOD['goal'])

    def test_every_malformed_outline_is_refused_with_a_plain_reason(self):
        def changed(fn):
            value = copy.deepcopy(GOOD)
            fn(value)
            return value
        cases = {
            'no modules': changed(lambda v: v.update(modules=[])),
            'extra key': changed(lambda v: v.update(price=3)),
            'no goal': changed(lambda v: v.pop('goal')),
            'empty name': changed(lambda v: v['modules'][0].update(name=' ')),
            'duplicate module': changed(lambda v: v['modules'].append(copy.deepcopy(v['modules'][0]))),
            'no criteria': changed(lambda v: v['modules'][0].update(criteria=[])),
            'unknown check': changed(lambda v: v['modules'][0]['criteria'][0].update(check='magic')),
            'one option': changed(lambda v: v['questions'][0].update(options=['只有一个'])),
            'answer missing': changed(lambda v: v['questions'][0].pop('answer')),
            'too long goal': changed(lambda v: v.update(goal='长' * 3001)),
            'control char': changed(lambda v: v.update(goal='a\x00b')),
            'not a dict': ['modules'],
            '21 modules': changed(lambda v: v.update(modules=[dict(copy.deepcopy(v['modules'][0]), name='m%d' % i) for i in range(21)])),
        }
        for name, value in cases.items():
            with self.subTest(case=name), self.assertRaises(OutlineError):
                validate(value)

    def test_vague_criteria_are_pointed_out(self):
        value = copy.deepcopy(GOOD)
        value['modules'][0]['criteria'].append({'text': '界面要美观好用', 'check': 'person'})
        self.assertEqual(vague_criteria(validate(value)), [('记一笔账', '界面要美观好用')])


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger = OutlineLedger(Path(self.tmp.name) / 'outlines.sqlite')
        self.addCleanup(self.ledger.close)

    def test_versions_critiques_and_an_approval_that_freezes_exactly_one_version(self):
        first = self.ledger.add_version('r1', GOOD, author='ai', provider='claude')
        self.assertEqual((first['version'], first['author']), (1, 'ai'))
        edited = copy.deepcopy(GOOD)
        edited['questions'][0]['answer'] = '不用'
        second = self.ledger.add_version('r1', edited, author='user')
        self.assertEqual(second['version'], 2)
        self.ledger.add_critique('r1', 2, {'suggestions': [{'about': '模块 1', 'problem': '没写删除', 'suggestion': '加一条'}]},
                                 provider='codex')
        summary = self.ledger.summary('r1')
        self.assertEqual((summary['versions'], summary['critique']['provider'], summary['approval']), (2, 'codex', None))
        # Several AIs can give a second opinion on the same version: each one's latest is kept, in the order they arrived.
        self.ledger.add_critique('r1', 2, {'suggestions': []}, provider='antigravity')
        self.ledger.add_critique('r1', 2, {'suggestions': [{'about': '模块 1', 'problem': '没写导出', 'suggestion': '加导出'}]},
                                 provider='codex')
        self.assertEqual([(c['provider'], len(c['suggestions'])) for c in self.ledger.summary('r1')['critiques']],
                         [('antigravity', 0), ('codex', 1)])
        with self.assertRaises(OutlineError):   # an older version, or a wrong fingerprint, is never approved
            self.ledger.approve('r1', 1, first['digest'])
        with self.assertRaises(OutlineError):
            self.ledger.approve('r1', 2, '0' * 64)
        approval = self.ledger.approve('r1', 2, second['digest'])
        self.assertEqual((approval['version'], approval['digest']), (2, second['digest']))
        with self.assertRaises(OutlineError):   # frozen: no new version, no second approval
            self.ledger.add_version('r1', GOOD, author='user')
        with self.assertRaises(OutlineError):
            self.ledger.approve('r1', 2, second['digest'])
        self.assertEqual(self.ledger.version('r1', 1)['outline'], validate(GOOD))   # history stays

    def test_review_gate_is_durable_and_choices_amend_only_the_selected_scope(self):
        outline = copy.deepcopy(GOOD)
        outline['questions'] = []
        row = {'id': 'a', 'stance': 'disagree', 'reply': 'reject', 'key': True, 'choice': None,
               'point': '实验协议', 'reason': '统一协议以便比较', 'replyReason': '原方法更简单'}
        panel = {'review': {'planner': 'claude', 'critic': 'codex', 'standIn': True, 'items': [row, dict(row, id='b')]},
                 'changes': {'a': {'path': ['goal'], 'value': '用统一协议保存条目'},
                             'b': {'path': ['modules', 0, 'what'], 'value': '增加记录日期'}}}
        first = self.ledger.add_version('r', outline, author='ai', provider='claude', panel=panel)
        with self.assertRaisesRegex(OutlineError, '关键分歧'):
            self.ledger.approve('r', first['version'], first['digest'])
        with self.assertRaisesRegex(OutlineError, '关键分歧'):
            self.ledger.add_version('r', outline, author='user')
        reopened = OutlineLedger(Path(self.tmp.name) / 'outlines.sqlite')
        self.addCleanup(reopened.close)
        self.assertEqual(reopened.list_statuses(['r'])['r']['review'], panel['review'])
        self.assertTrue(reopened.review_choice('r', 'a', 'critic')['ok'])
        with self.assertRaisesRegex(OutlineError, '已经选过了'):
            self.ledger.review_choice('r', 'a', 'planner')
        self.ledger.review_choice('r', 'b', 'planner')
        resolved = reopened.summary('r')['latest']
        self.assertEqual([row['choice'] for row in resolved['outline']['review']['items']], ['critic', 'planner'])
        self.assertEqual(resolved['outline']['goal'], '用统一协议保存条目')
        self.assertEqual(resolved['outline']['modules'][0]['what'], outline['modules'][0]['what'])
        self.assertEqual(reopened.version('r', 1)['outline']['goal'], outline['goal'])
        self.assertEqual(reopened.approve('r', resolved['version'], resolved['digest'])['digest'], resolved['digest'])

    def test_review_refuses_invalid_alternatives_and_self_review_atomically(self):
        row = {'id': 'x', 'stance': 'disagree', 'reply': 'reject', 'key': True, 'choice': None,
               'point': '实验协议', 'reason': '可复现', 'replyReason': '先保持一致'}
        panel = {'review': {'planner': 'claude', 'critic': 'codex', 'standIn': False, 'items': [row]},
                 'changes': {'x': {'path': ['modules', 0, 'dispatch'], 'value': 'claude'}}}
        with self.assertRaisesRegex(OutlineError, '修改格式'):
            self.ledger.add_version('r', GOOD, author='ai', panel=panel)
        panel['review']['critic'] = 'claude'
        with self.assertRaisesRegex(OutlineError, '会审记录'):
            self.ledger.add_version('r', GOOD, author='ai', panel=panel)
        self.assertEqual(self.ledger.summary('r')['versions'], 0)

    def test_unanswered_questions_block_the_approval(self):
        first = self.ledger.add_version('r2', GOOD, author='ai', provider='claude')
        with self.assertRaises(OutlineError) as refused:
            self.ledger.approve('r2', 1, first['digest'])
        self.assertIn('还有问题没有回答', str(refused.exception))

    def test_requests_are_separate(self):
        self.ledger.add_version('a', GOOD, author='ai', provider='claude')
        self.assertIsNone(self.ledger.version('b'))
        self.assertEqual(self.ledger.summary('b'), {'latest': None, 'versions': 0, 'approval': None, 'recommended': {}, 'added': [],
                                                    'critique': None, 'critiques': []})

    def test_recommended_is_what_the_ai_newly_decided_and_added_what_came_later(self):
        job = lambda provider: {'provider': provider, 'model': None}
        def outline(*rows):
            made = copy.deepcopy(GOOD)
            made['modules'] = [{**copy.deepcopy(GOOD['modules'][0]), 'name': f, 'folder': f, 'after': [], 'dispatch': {'write': job(w), 'review': job(r)}}
                               for f, w, r in rows]
            return made
        self.ledger.add_version('r', outline(('one', 'claude', 'codex')), author='ai', provider='claude')
        self.ledger.add_version('r', outline(('one', 'antigravity', 'codex')), author='user')
        self.ledger.add_version('r', outline(('one', 'antigravity', 'codex'), ('two', 'codex', 'claude')), author='ai', provider='claude')
        got = self.ledger.summary('r')
        self.assertEqual(got['recommended'], {'one': {'write': job('claude'), 'review': job('codex')}, 'two': {'write': job('codex'), 'review': job('claude')}})
        self.assertEqual(got['added'], ['two'])


class PlannerTests(unittest.TestCase):
    def test_idea_handoff_requires_coverage_and_rejects_repeated_questions(self):
        text = '喝水记录\n已定背景（小区与项目总管交接）\n给谁用：自己\n怎么算成功（总管定的，可改）：\n- 当天总量等于每次饮水量之和'
        outline = dispatched(GOOD)
        with self.assertRaisesRegex(OutlineError, '还没有给这条成功标准安排验收'):
            local_planner.check_handoff(text, outline)
        outline['modules'][0]['criteria'].append({'text': '当天总量等于每次饮水量之和', 'check': 'auto'})
        self.assertIs(local_planner.check_handoff(text, outline), outline)
        outline['questions'][0]['text'] = '给谁用？'
        with self.assertRaisesRegex(OutlineError, '总管已经问过'):
            local_planner.check_handoff(text, outline)
        outline['questions'] = []
        outline['modules'][1]['what'] = outline['modules'][0]['what']
        with self.assertRaisesRegex(OutlineError, '同一件事'):
            local_planner.check_handoff(text, outline)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)

    def test_the_draft_prompt_has_the_request_the_rules_the_markers_and_file_names_only(self):
        (self.folder / 'notes.txt').write_text('SECRET CONTENT')
        (self.folder / '.git').mkdir()
        (self.folder / '.git' / 'config').write_text('x')
        (self.folder / 'node_modules').mkdir()
        (self.folder / 'node_modules' / 'x.js').write_text('x')
        prompt = local_planner.draft_prompt('做一个记账小工具', str(self.folder), AGENTS, CANDIDATES)
        self.assertIn('做一个记账小工具', prompt)
        self.assertIn('- notes.txt', prompt)
        self.assertNotIn('SECRET CONTENT', prompt)   # names only, never contents
        self.assertNotIn('.git', prompt.split('规则')[0])
        self.assertNotIn('x.js', prompt)
        self.assertIn(local_planner.OUTLINE_START, prompt)
        self.assertIn('不要修改、创建或删除任何文件', prompt)
        empty = self.folder / 'empty'
        empty.mkdir()
        self.assertIn('项目文件夹是空的', local_planner.draft_prompt('x', str(empty), AGENTS, []))
        self.assertIn('- claude（Claude）：模型 sonnet = Sonnet（省额度）；opus = Opus（质量高）。写代码最强', prompt)
        self.assertIn('- codex（ChatGPT（Codex））：模型 null = 默认模型。', prompt)
        self.assertIn('- m-0123456789abcdef 记账表格（source=public）', prompt)
        self.assertIn('library/README.md', prompt)
        self.assertNotIn('一张能增删改的记账表', prompt)   # the details are in library/modules.jsonl, read by the AI itself
        self.assertIn('可以复用的现成东西：没有', local_planner.draft_prompt('x', str(empty), AGENTS, []))
        self.assertNotIn('以往项目里的偏好', prompt)

    def test_preferences_from_earlier_projects_go_below_the_request(self):
        prompt = local_planner.draft_prompt('做一个记账小工具', str(self.folder), AGENTS, CANDIDATES, preferences=['配色：蓝色系', '常用技术：React'])
        self.assertIn('用户以往项目里的偏好', prompt)
        self.assertIn('- 配色：蓝色系\n- 常用技术：React', prompt)
        self.assertLess(prompt.index('做一个记账小工具'), prompt.index('以往项目里的偏好'))
        with self.assertRaises(OutlineError):
            local_planner.draft_prompt('x', str(self.folder), AGENTS, [], preferences=['x'] * 13)
        with self.assertRaises(OutlineError):
            local_planner.draft_prompt('x', str(self.folder), AGENTS, [], preferences='配色：蓝')

    def test_dispatch_policy_from_the_app_goes_into_draft_and_revise(self):
        lines = ['用户选了「均衡」：杂活用便宜的模型写', '便宜的干、贵的审：review 一律用质量高的模型']
        prompt = local_planner.draft_prompt('做一个记账小工具', str(self.folder), AGENTS, CANDIDATES, policy=lines)
        self.assertIn('派活原则', prompt)
        self.assertIn('- 便宜的干、贵的审', prompt)
        self.assertLess(prompt.index('可以分配的 AI'), prompt.index('派活原则'))
        revise = local_planner.revise_prompt('做一个记账小工具', str(self.folder), copy.deepcopy(GOOD), AGENTS, CANDIDATES, '', policy=lines)
        self.assertIn('派活原则', revise)
        self.assertNotIn('派活原则', local_planner.draft_prompt('x', str(self.folder), AGENTS, []))
        with self.assertRaises(OutlineError):
            local_planner.draft_prompt('x', str(self.folder), AGENTS, [], policy=['x'] * 11)
        with self.assertRaises(OutlineError):
            local_planner.draft_prompt('x', str(self.folder), AGENTS, [], policy='省钱')

    def test_revise_and_critique_prompts_carry_the_current_outline(self):
        edited = copy.deepcopy(GOOD)
        edited['questions'][0]['answer'] = '不用'
        revise = local_planner.revise_prompt('做一个记账小工具', str(self.folder), edited, AGENTS, CANDIDATES, '再加一个导出')
        self.assertIn('"answer":"不用"', revise)
        self.assertIn('再加一个导出', revise)
        critique = local_planner.critique_prompt('做一个记账小工具', edited)
        self.assertIn(local_planner.SUGGESTIONS_START, critique)

    def test_the_answer_is_taken_only_from_between_the_markers_and_never_repaired(self):
        self.assertEqual(local_planner.parse_outline(wrapped(GOOD)), validate(GOOD))
        twice = wrapped({'goal': '旧的'}) + '\n' + wrapped(GOOD)   # the last block counts
        self.assertEqual(local_planner.parse_outline(twice)['goal'], GOOD['goal'])
        for bad in ['没有标记 ' + json.dumps(GOOD, ensure_ascii=False),
                    local_planner.OUTLINE_START + '\n{"goal": "x", "goal": "y", "modules": []}\n' + local_planner.OUTLINE_END,
                    local_planner.OUTLINE_START + '\n{broken\n' + local_planner.OUTLINE_END,
                    local_planner.OUTLINE_START + '\n{"goal": NaN}\n' + local_planner.OUTLINE_END,
                    wrapped({'goal': 'x', 'modules': []}), None, 'x' * (local_planner.MAX_OUTPUT + 1)]:
            with self.subTest(bad=str(bad)[:40]), self.assertRaises(OutlineError):
                local_planner.parse_outline(bad)
        suggestions = {'suggestions': [{'about': '模块 2', 'problem': '没说按用途分', 'suggestion': '加一条标准'}]}
        self.assertEqual(local_planner.parse_suggestions(wrapped(suggestions, local_planner.SUGGESTIONS_START,
                                                                 local_planner.SUGGESTIONS_END)), suggestions)


class TidyTests(unittest.TestCase):
    """能收就收 (2026-12-23): a small slip in an AI's outline is put right; what the plan stands on is still refused."""
    def parse(self, change):
        outline = copy.deepcopy(GOOD)
        change(outline)
        return local_planner.parse_outline(wrapped(outline))

    def test_small_slips_are_put_right(self):
        def slips(o):
            m = o['modules'][0]
            o['priority'] = m['priority'] = 1
            m['what'] = '说明。' * 200
            m['tech'] = '细节' * 1100
            m['parts'] = [{'name': 'x', 'what': 'y', 'file': 'z'}] * 13 + ['坏的']
            m['criteria'] = [{'text': '能存%d' % n, 'check': '自动'} for n in range(11)]
            m['after'] = ['nowhere']
            m['reuse'] = [{'id': '乱写的'}]
        first = self.parse(slips)['modules'][0]
        self.assertEqual((first['what'], first['tech']), ('说明。' * 200, '细节' * 1100))   # what the plan says is kept whole
        self.assertEqual((len(first['parts']), len(first['criteria']), first['criteria'][0]['check'], first['reuse']), (13, 11, 'auto', []))
        self.assertNotIn('after', first)

    def test_what_the_plan_stands_on_is_not_guessed(self):
        for change in (lambda o: o['modules'][0].update(criteria=[]), lambda o: o['modules'][0].update(name=''), lambda o: o.update(modules=[]),
                       lambda o: o['modules'][0].update(folder='../up'), lambda o: o['modules'][0].update(dispatch={'write': {'provider': 'nobody'}})):
            with self.assertRaises(OutlineError):
                self.parse(change)
        with self.assertRaises(OutlineError):   # the person's own edits are checked as before
            validate({**GOOD, 'priority': 1})

    def test_a_second_opinion_keeps_its_good_entries(self):
        text = '%s\n%s\n%s' % (local_planner.SUGGESTIONS_START, json.dumps({'suggestions': [
            {'about': '甲', 'problem': '长' * 400, 'suggestion': '改', 'level': 1}, {'about': '乙'}]}), local_planner.SUGGESTIONS_END)
        rows = local_planner.parse_suggestions(text)['suggestions']
        self.assertEqual([(r['about'], len(r['problem'])) for r in rows], [('甲', 400)])


class TwoLayerTests(unittest.TestCase):
    def test_dispatch_reuse_and_technical_details_have_one_canonical_shape(self):
        clean = validate(GOOD)
        self.assertEqual([(m['level'], m['reuse'], m['dispatch'], m['tech']) for m in clean['modules']], [('normal', [], None, '')] * 2)
        self.assertEqual(clean['technical'], '')
        full = dispatched(GOOD)
        full['technical'] = '单页网页，数据存在浏览器 localStorage'
        full['modules'][0]['tech'] = 'saveEntry({date, amount, use}) -> id'
        full['modules'][0]['reuse'] = [{'id': 'm-0123456789abcdef', 'name': '记账表格', 'source': 'public', 'why': '表格现成'}]
        self.assertEqual(validate(validate(full)), validate(full))
        bad_cases = [
            lambda o: o['modules'][0].update(dispatch={'write': {'provider': 'other', 'model': None}, 'review': SONNET_CODEX['review']}),
            lambda o: o['modules'][0].update(dispatch={'write': {'provider': 'claude', 'model': 'opus 5'}, 'review': SONNET_CODEX['review']}),
            lambda o: o['modules'][0].update(dispatch={'write': {'provider': 'deepseek', 'model': 'zhipuai/glm-5.3'}, 'review': SONNET_CODEX['review']}),
            lambda o: o['modules'][0].update(dispatch={'write': SONNET_CODEX['write']}),
            lambda o: o['modules'][0].update(reuse=[{'id': 'm-xyz', 'name': 'a', 'source': 'public', 'why': 'b'}]),
            lambda o: o['modules'][0].update(reuse=[{'id': 'm-0123456789abcdef', 'name': 'a', 'source': 'github', 'why': 'b'}]),
            lambda o: o['modules'][0].update(reuse=[{'id': 'm-0123456789abcdef', 'name': 'a', 'source': 'local', 'why': 'b'}] * 2),
            lambda o: o['modules'][0].update(tech='x' * 20001),
            lambda o: o.update(technical=1),
        ]
        for change in bad_cases:
            value = copy.deepcopy(full)
            change(value)
            with self.assertRaises(OutlineError):
                validate(value)

    def test_the_ai_may_only_hand_modules_to_the_ais_offered_and_reuse_the_modules_offered(self):
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        good = dispatched(GOOD)
        good['modules'][0]['reuse'] = [{'id': 'm-0123456789abcdef', 'name': 'AI 改了名字', 'source': 'local', 'why': '现成'}]
        checked = local_planner.check_against(validate(good), agents, candidates)
        self.assertEqual(checked['modules'][0]['reuse'][0]['name'], '记账表格')   # the library's name and source, not the AI's
        self.assertEqual(checked['modules'][0]['reuse'][0]['source'], 'public')
        refused = [
            validate(GOOD),   # not handed out
            validate(dispatched(GOOD, [SONNET_CODEX, {'write': {'provider': 'gemini', 'model': None}, 'review': SONNET_CODEX['review']}])),
            validate(dispatched(GOOD, [SONNET_CODEX, {'write': {'provider': 'claude', 'model': 'haiku'}, 'review': SONNET_CODEX['review']}])),
            validate(dispatched(GOOD, [SONNET_CODEX, {'write': SONNET_CODEX['write'], 'review': {'provider': 'codex', 'model': 'gpt-x'}}])),
        ]
        unknown = dispatched(GOOD)
        unknown['modules'][1]['reuse'] = [{'id': 'm-fedcba9876543210', 'name': '编的', 'source': 'public', 'why': 'x'}]
        refused.append(validate(unknown))
        for outline in refused:
            with self.assertRaises(OutlineError):
                local_planner.check_against(outline, agents, candidates)

    def test_the_ai_picks_lessons_and_suggests_public_roles_from_the_whole_library_and_cannot_invent_one(self):
        # 2026-12-19: the planning AI reads the whole library itself; the app only checks the ids it wrote
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        shelf = local_planner.library({'roles': [{'id': 'r-0123456789abcdef', 'name': '临床研究审稿人', 'steps': ['plan', 'write', 'review']}],
                                       'lessons': [{'id': '0123456789abcdef0123', 'name': '重复提交的稳定编号'}]})
        good = dispatched(GOOD)
        good['modules'][0]['lessons'] = [{'id': '0123456789abcdef0123', 'name': 'AI 写的名字', 'why': '会重复提交'}]
        good['suggested_roles'] = [{'id': 'r-0123456789abcdef', 'name': 'AI 写的', 'for_step': 'review', 'why': '要审临床结论'}]
        checked = local_planner.check_against(validate(good), agents, candidates, shelf)
        self.assertEqual(checked['modules'][0]['lessons'], [{'id': '0123456789abcdef0123', 'name': '重复提交的稳定编号', 'why': '会重复提交'}])
        self.assertNotIn('lessons', checked['modules'][1])   # left out when none: older outlines keep their fingerprint
        self.assertEqual(checked['suggested_roles'][0]['name'], '临床研究审稿人')
        # adopted meanwhile (in the user's team now): no longer a suggestion
        adopted = local_planner.check_against(validate(good), agents, candidates, shelf, team={'r-0123456789abcdef'})
        self.assertNotIn('suggested_roles', adopted)
        for change in [lambda o: o['modules'][0]['lessons'][0].update(id='f' * 20),
                       lambda o: o['suggested_roles'][0].update(id='r-' + 'f' * 16),
                       lambda o: o['suggested_roles'][0].update(for_step='act')]:   # not a step this role can do
            bad = copy.deepcopy(good)
            change(bad)
            with self.assertRaises(OutlineError):
                local_planner.check_against(validate(bad), agents, candidates, shelf)
        with self.assertRaises(OutlineError):   # an older app gives no library: nothing can be picked from it
            local_planner.check_against(validate(good), agents, candidates)
        for change in [lambda o: o['modules'][0].update(lessons=[o['modules'][0]['lessons'][0]] * 2),
                       lambda o: o['modules'][0]['lessons'][0].update(id='x'),
                       lambda o: o['suggested_roles'][0].update(for_step='plan'),
                       lambda o: o.update(suggested_roles=[dict(o['suggested_roles'][0], id='r-%016x' % i) for i in range(4)])]:
            bad = copy.deepcopy(good)
            change(bad)
            with self.assertRaises(OutlineError):
                validate(bad)
        for value in [[], {'roles': []}, {'roles': [{'id': 'x', 'name': 'a', 'steps': ['review']}], 'lessons': []},
                      {'roles': [], 'lessons': [{'id': '0' * 20, 'name': 'a', 'extra': 1}]}]:
            with self.assertRaises(OutlineError):
                local_planner.library(value)
        prompt = local_planner.draft_prompt('记账', '/nonexistent', agents, candidates, shelf=shelf)
        self.assertIn('- r-0123456789abcdef 临床研究审稿人（能做：plan、write、review）', prompt)
        self.assertIn('- 0123456789abcdef0123 重复提交的稳定编号', prompt)
        revise = local_planner.revise_prompt('记账', '/nonexistent', checked, agents, candidates, offered=[{
            'id': 'r-0123456789abcdef', 'name': '临床研究审稿人', 'summary': 's', 'steps': ['review'], 'prompt': 'p', 'ai': None}], shelf=shelf)
        self.assertIn('用户采用了你建议的公共角色', revise)
        self.assertNotIn('"suggested_roles":[', revise)   # gone from the current outline (canonical JSON has no spaces)
        many = local_planner.library({'roles': [], 'lessons': [{'id': '%020x' % i, 'name': '经验' * 20} for i in range(800)]})
        cut = local_planner.draft_prompt('记账', '/nonexistent', agents, candidates, shelf=many)
        self.assertIn('其余在 library/ 的文件里', cut)
        self.assertLess(len(cut), 40000)
        # hundreds of modules never push the roles and lessons out of the names list (2026-12-22)
        crowd = [{'id': 'm-%016x' % i, 'name': '模块' * 10, 'source': 'public'} for i in range(900)]
        section = local_planner._library_section(crowd, shelf)
        self.assertIn('- r-0123456789abcdef 临床研究审稿人', section)
        self.assertIn('- 0123456789abcdef0123 重复提交的稳定编号', section)
        self.assertRegex(section, '共 900 个，这里只列出前')
        self.assertIn('先查库再规划', prompt)

    def test_with_more_than_one_ai_another_one_checks(self):
        # the planning AI must not hand both writing and checking of a module to one AI (often itself) when others are connected
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        same = {'write': SONNET_CODEX['write'], 'review': SONNET_CODEX['write']}
        with self.assertRaisesRegex(OutlineError, '同一家既写又检查模块 2'):
            local_planner.check_against(validate(dispatched(GOOD, [SONNET_CODEX, same])), agents, candidates)
        only, _ = local_planner.context([a for a in AGENTS if a['id'] == SONNET_CODEX['write']['provider']], CANDIDATES)
        local_planner.check_against(validate(dispatched(GOOD, [same, same])), only, candidates)   # one AI: it does both
        prompt = local_planner.draft_prompt('记账', '/nonexistent', agents, candidates)
        self.assertIn('review 必须用和 write 不同的一家', prompt)
        self.assertIn('不要因为\n   你自己是哪一家就都派给它', prompt)

    def test_each_module_gets_its_own_folder(self):
        good = dispatched(GOOD)
        self.assertEqual([m['folder'] for m in validate(good)['modules']], ['module-1', 'module-2'])
        for folder in ['Ledger', 'a b', '../x', 'x/y', '-x', 'a' * 41, '记账', '']:
            bad = copy.deepcopy(good)
            bad['modules'][0]['folder'] = folder
            with self.assertRaises(OutlineError, msg=folder):
                validate(bad)
        same = copy.deepcopy(good)
        same['modules'][1]['folder'] = 'module-1'
        with self.assertRaisesRegex(OutlineError, '同一个文件夹'):
            validate(same)
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        none = copy.deepcopy(good)
        none['modules'][0].pop('folder')
        with self.assertRaisesRegex(OutlineError, '没有给模块 1 定文件夹'):
            local_planner.check_against(validate(none), agents, candidates)

    def test_the_lists_given_to_the_planner_are_checked(self):
        for agents in [[], None, AGENTS * 4, [dict(AGENTS[0], id='other')], [dict(AGENTS[0], models=[{'model': 'a b', 'label': 'x'}])],
                       [AGENTS[0], AGENTS[0]], [dict(AGENTS[0], extra=1)]]:
            with self.assertRaises(OutlineError):
                local_planner.context(agents, [])
        for candidates in [None, CANDIDATES * 3001, [dict(CANDIDATES[0], id='x')], [dict(CANDIDATES[0], source='web')]]:
            with self.assertRaises(OutlineError):
                local_planner.context(AGENTS, candidates)


class BackendOutlineTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.folder = root / 'project'
        self.folder.mkdir()
        self.other = root / 'other'
        self.other.mkdir()
        self.channel = LocalChannel(str(root / 'data'))
        self.request = self.channel.submit(str(self.folder), '做一个记账小工具')['id']
        self.n = 0

    def call(self, method, **params):
        self.n += 1
        reply = handle(self.channel, {'id': self.n, 'method': method, 'params': params})
        if 'error' in reply:
            raise OutlineError(reply['error']['message'])
        return reply['result']

    def test_private_and_overlapping_deferred_choices_never_enter_review_storage(self):
        args = dict(folder=str(self.folder), request=self.request, kind='draft', provider='claude',
                    agents=AGENTS, candidates=CANDIDATES, output=wrapped(dispatched(GOOD)))
        row = {'id': 'one', 'stance':'disagree', 'reply':'reject', 'key':True, 'choice':None,
               'point':'实验方案', 'reason':'便于比较', 'replyReason':'暂时保留'}
        review = {'planner':'claude', 'critic':'codex', 'standIn':True, 'items':[row]}
        for change in [{'path':['goal'], 'value':'token=example-value'}, {'path':['goal'], 'value':'改一下', 'prompt':'不要存我'},
                       {'path':['goal'], 'value':'/Users/alice/private/raw'}, {'path':['goal'], 'value':'Bearer secret-value'}]:
            with self.assertRaises(OutlineError):
                self.call('outline.store', panel={'review':review,'changes':{'one':change}}, **args)
        review['items'].append(dict(row, id='two'))
        same_place = {'path':['goal'],'value':'另一种协议'}
        with self.assertRaisesRegex(OutlineError, '重复的修改'):
            self.call('outline.store', panel={'review':review,'changes':{'one':same_place, 'two':same_place}}, **args)
        self.assertEqual(self.call('outline.state', folder=str(self.folder), request=self.request)['versions'], 0)

    def test_review_input_uses_the_same_strict_parser_and_never_creates_a_version(self):
        params = {'folder': str(self.folder), 'request': self.request}
        answer = wrapped(dispatched(GOOD))
        received = self.call('outline.review_input', output=answer, **params)
        self.assertEqual(received, dispatched(GOOD))
        bad = answer.replace('"goal":', '"goal":"旧目标","goal":', 1)
        with self.assertRaisesRegex(OutlineError, '重复'):
            self.call('outline.review_input', output=bad, **params)
        self.assertEqual(self.call('outline.state', **params)['versions'], 0)

    def test_dispatch_and_storage_use_the_last_draft_and_the_same_frozen_labels(self):
        params = {'folder': str(self.folder), 'request': self.request}
        draft = dispatched(GOOD)
        base, dependent = draft['modules']
        base.update(folder='base', after=[], difficulty='hard', score_kind='docs')
        dependent.update(folder='monthly', after=['base'], difficulty='normal', score={'points': 9, 'items': []},
                         judge={'reason': {'yes': False, 'why': ''}, 'risk': {'yes': True, 'why': '会算错钱'}})
        output = wrapped({'goal': '旧草稿', 'modules': []}) + '\n' + wrapped(draft)
        preview = self.call('outline.review_input', output=output, score_for='draft', **params)
        self.assertEqual([m['difficulty'] for m in preview['modules']], ['normal', 'hard'])
        self.assertNotIn('score_kind', preview['modules'][0])
        stored = self.call('outline.store', kind='draft', output=output, agents=AGENTS, candidates=CANDIDATES,
                           provider='claude', scores=[{'kind': 'ui'}, {'kind': 'logic'}], **params)
        self.assertEqual([m['difficulty'] for m in stored['outline']['modules']], ['normal', 'hard'])
        self.assertEqual(stored['outline']['modules'][1]['score'], {'points': 5, 'items': [
            {'id': 'risk', 'points': 3, 'why': '会算错钱'}, {'id': 'after', 'points': 1, 'why': ''}]})
        # the person sets a level and rewords nothing else; the AI's two answers stay, and the model follows the level
        tiers = {'claude': {'light': 'sonnet', 'normal': 'sonnet', 'hard': 'opus'}}
        mine = copy.deepcopy(stored['outline'])
        mine['modules'][0]['score']['set'] = 'hard'
        mine['modules'][0]['dispatch']['write'] = {'provider': 'claude', 'model': 'sonnet'}
        saved = self.call('outline.edit', outline=mine, tiers=tiers, **params)['outline']['modules']
        self.assertEqual((saved[0]['difficulty'], saved[0]['dispatch']['write']['model']), ('hard', 'opus'))
        self.assertEqual(saved[1]['score']['items'][0]['why'], '会算错钱')
        dependent.update(judge={}, after=[])
        edited = self.call('outline.review_input', output=wrapped(draft), score_for='revise', **params)
        self.assertEqual([(m['difficulty'], m['score_kind']) for m in edited['modules']], [('hard', 'ui'), ('normal', 'logic')])   # set by the person; counted again
        self.assertEqual(self.call('outline.state', **params)['versions'], 2)

    def test_parallel_modules_share_a_contract_even_without_a_scheduling_dependency(self):
        params = {'folder': str(self.folder), 'request': self.request}
        draft = dispatched(GOOD)
        for module in draft['modules']:
            module['after'] = []
        draft['modules'].append(dict(draft['modules'][0], folder='help', name='帮助'))
        draft['contracts'] = [
            {'name': '记账格式', 'owner': 'module-1', 'users': ['module-2'], 'text': 'save(entry)'},
            {'name': '已移除的模块', 'owner': 'help', 'users': ['removed'], 'text': 'old()'},
        ]
        output = wrapped(draft)
        preview = self.call('outline.review_input', output=output, score_for='draft', **params)
        stored = self.call('outline.store', kind='draft', provider='claude', output=output,
                           agents=AGENTS, candidates=[], **params)['outline']
        for outline in [preview, stored]:
            self.assertEqual([[i['id'] for i in m['score']['items']] for m in outline['modules']], [['shared'], ['shared'], []])
        draft['contracts'] = []
        draft['modules'].append(dict(draft['modules'][2], folder='export', name='导出'))
        revised = self.call('outline.review_input', output=wrapped(draft), score_for='revise', **params)
        self.assertEqual([m['score']['points'] for m in revised['modules']], [1, 1, 1, 1])   # the agreement is gone, so are its points
        self.assertEqual([m['fixed_dispatch'] for m in revised['modules']], [['write', 'review']] * 3 + [[]])

    def test_an_options_drawing_is_decoration_a_wrong_one_is_dropped(self):
        def icons(value):
            question = {'text': '要同步吗？', 'options': ['不用', '要'], 'answer': None, 'icons': value}
            return validate(dict(copy.deepcopy(GOOD), questions=[question]))['questions'][0].get('icons')
        self.assertEqual(icons(['computer', 'sync']), ['computer', 'sync'])
        self.assertEqual(icons(['computer', '<svg>']), ['computer', None])
        for wrong in (['computer'], 'computer', [None, None], [{}, []], None):
            self.assertIsNone(icons(wrong))

    def test_an_outline_from_before_the_formula_is_scored_when_the_ai_revises_it(self):
        draft = dispatched(GOOD)
        params = {'folder': str(self.folder), 'request': self.request}
        legacy = OutlineLedger(self.channel.data_dir / 'outlines.sqlite')
        try:
            legacy.add_version(self.request, draft, author='ai', provider='claude')
        finally:
            legacy.close()
        for m in draft['modules']:
            m['after'] = []
        output = wrapped(draft)
        preview = self.call('outline.review_input', score_for='revise', output=output, **params)
        stored = self.call('outline.store', kind='revise', output=output, agents=AGENTS, candidates=CANDIDATES,
                           provider='claude', **params)
        self.assertEqual([m['difficulty'] for m in preview['modules']], ['normal', 'normal'])
        self.assertEqual([m['difficulty'] for m in stored['outline']['modules']], ['normal', 'normal'])

    def test_draft_edit_critique_and_approve_through_the_backend(self):
        folder = str(self.folder)
        lists = {'agents': AGENTS, 'candidates': CANDIDATES}
        prompt = self.call('outline.prompt', folder=folder, request=self.request, kind='draft', **lists)['prompt']
        self.assertIn('做一个记账小工具', prompt)
        with self.assertRaises(OutlineError):   # not handed out: refused, nothing stored
            self.call('outline.store', folder=folder, request=self.request, kind='draft', provider='claude', output=wrapped(GOOD), **lists)
        first = self.call('outline.store', folder=folder, request=self.request, kind='draft', provider='claude',
                          output=wrapped(dispatched(GOOD)), **lists)
        self.assertEqual(first['version'], 1)
        listed = self.call('request.list', folder=folder)
        self.assertIsInstance(listed[0]['outline'].pop('at'), float)
        self.assertEqual(listed[0]['outline'], {'versions': 1, 'approved': False})
        edited = copy.deepcopy(first['outline'])
        edited['questions'][0]['answer'] = '不用'
        second = self.call('outline.edit', folder=folder, request=self.request, outline=edited)
        revise = self.call('outline.prompt', folder=folder, request=self.request, kind='revise', note='加导出', **lists)
        self.assertEqual(revise['version'], 2)
        critique = self.call('outline.prompt', folder=folder, request=self.request, kind='critique')
        self.call('outline.store', folder=folder, request=self.request, kind='critique', provider='codex', version=critique['version'],
                  output=wrapped({'suggestions': []}, local_planner.SUGGESTIONS_START, local_planner.SUGGESTIONS_END))
        approval = self.call('outline.approve', folder=folder, request=self.request, version=2, digest=second['digest'])
        self.assertEqual(approval['version'], 2)
        outline = self.call('request.list', folder=folder)[0]['outline']
        self.assertIsInstance(outline.pop('at'), float)
        self.assertEqual(outline, {'versions': 2, 'approved': True})
        self.assertFalse((Path(self.channel.data_dir) / 'control').exists())   # planning never writes a control document

    def test_a_request_of_another_project_or_an_unknown_one_is_not_found(self):
        with self.assertRaises(OutlineError) as refused:
            self.call('outline.state', folder=str(self.other), request=self.request)
        self.assertIn('找不到这条需求', str(refused.exception))
        with self.assertRaises(OutlineError):
            self.call('outline.state', folder=str(self.folder), request='nope')

    def test_a_bad_answer_from_the_ai_is_refused_and_stores_nothing(self):
        with self.assertRaises(OutlineError):
            self.call('outline.store', folder=str(self.folder), request=self.request, kind='draft', provider='claude', output='我写不出来',
                      agents=AGENTS, candidates=[])
        self.assertEqual(self.call('outline.state', folder=str(self.folder), request=self.request)['versions'], 0)


if __name__ == '__main__':
    unittest.main()
