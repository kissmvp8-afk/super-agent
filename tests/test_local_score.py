import unittest

from super_agent.local_score import follow_models, level_of, limits, performance, score


class ScoreLedgerTest(unittest.TestCase):
    MODULE = {'name': '记一笔账', 'what': '填金额就记下来', 'folder': 'a', 'criteria': [{'text': '能用', 'check': 'auto'}], 'after': []}

    def ids(self, module, judge=None, **kw):
        scored = score(module, judge, **kw)
        return scored['points'], [i['id'] for i in scored['items']]

    def test_every_line_of_the_formula(self):
        m, no = self.MODULE, {'reason': {'yes': False, 'why': ''}, 'risk': {'yes': False, 'why': ''}}
        yes = lambda key: {**no, key: {'yes': True, 'why': '会丢掉记过的账'}}
        self.assertEqual(self.ids(m, no), (1, []))
        self.assertEqual(self.ids(m, yes('reason')), (4, ['reason']))
        self.assertEqual(self.ids(m, yes('risk')), (4, ['risk']))
        self.assertEqual(score(m, yes('risk'))['items'][0]['why'], '会丢掉记过的账')
        self.assertEqual(self.ids(m, no, shared=True), (3, ['shared']))
        self.assertEqual(self.ids(dict(m, after=['x']), no), (2, ['after']))
        self.assertEqual(self.ids(dict(m, after=['x', 'y', 'z']), no), (3, ['after']))
        self.assertEqual(self.ids(dict(m, criteria=m['criteria'] * 4), no), (2, ['criteria']))
        self.assertEqual(self.ids(dict(m, parts=[{}] * 4), no), (2, ['parts']))
        self.assertEqual(self.ids(dict(m, reuse=[{'id': 'm-1'}]), no), (0, ['reuse']))
        self.assertEqual(self.ids(dict(m, name='写 README 文档', what='整理安装说明'), no), (-1, ['chore']))
        self.assertEqual(self.ids(dict(m, name='数据库迁移脚本', what='迁移表结构'), no), (1, []))
        cut = limits(None)
        self.assertEqual([level_of(p, cut) for p in (0, 1, 3, 4)], ['light', 'normal', 'normal', 'hard'])
        self.assertEqual(level_of(3, limits({'light': 0, 'hard': 3})), 'hard')
        self.assertEqual(limits({'light': 0, 'hard': 99}), cut)

    def test_words_answer_only_when_the_ai_did_not(self):
        proof = dict(self.MODULE, what='证明误差收敛')
        self.assertEqual(self.ids(proof), (4, ['reason']))
        self.assertEqual(self.ids(proof, {'reason': 'yes'}), (4, ['reason']))
        self.assertEqual(self.ids(proof, {'reason': {'yes': False, 'why': ''}, 'risk': {'yes': False, 'why': ''}}), (1, []))
        self.assertIsNone(score(dict(self.MODULE, criteria=[])))

    def test_the_model_follows_the_level_but_not_over_a_choice_made_by_hand(self):
        tiers = {'claude': {'light': 'sonnet', 'normal': 'sonnet', 'hard': 'opus'}}
        def module(level, model):
            return {'folder': 'a', 'difficulty': level, 'dispatch': {'write': {'provider': 'claude', 'model': model}}}
        def after(now, before=None, given=tiers, **kw):
            follow_models({'modules': [now]}, before and {'modules': [before]}, given, **kw)
            return now['dispatch']['write']['model']
        self.assertEqual(after(module('hard', 'sonnet')), 'opus')
        self.assertEqual(after(module('normal', 'opus')), 'sonnet')
        self.assertEqual(after(module('hard', 'sonnet'), given={}), 'sonnet')
        self.assertEqual(after(module('hard', 'sonnet'), fixed=lambda m: True), 'sonnet')
        self.assertEqual(after(module('hard', 'sonnet'), module('normal', 'sonnet')), 'opus')
        self.assertEqual(after(module('normal', 'opus'), module('normal', 'sonnet')), 'opus')   # just picked by hand
        self.assertEqual(after(module('light', 'opus'), module('normal', 'opus')), 'opus')      # picked by hand before

    def test_a_light_module_passes_the_planners_outline_check(self):
        # 2026-12-16 review of PR 315: the outline check knew only normal / hard / unknown, so any plan with a docs module failed
        import json
        from super_agent import local_planner
        outline = {'goal': '给项目写说明', 'modules': [{'folder': 'docs-readme', 'name': '写 README 文档', 'what': '整理使用说明',
                   'tech': '', 'after': [], 'level': 'normal', 'criteria': [{'text': 'README.md 含安装步骤', 'check': 'auto'}]}]}
        value = local_planner.parse_outline(local_planner.OUTLINE_START + json.dumps(outline, ensure_ascii=False) + local_planner.OUTLINE_END,
                                            prospective=True)
        self.assertEqual(value['modules'][0]['difficulty'], 'light')

    def test_first_technical_verdict_separate_from_human(self):
        def step(n, kind, outcome, provider, extra=False):
            return dict(step_no=n, kind=kind, outcome=outcome, provider=provider, model=None,
                        finished_at=n, extra=extra, executed=True)
        steps = [step(1, 'write', 'changes', 'author'), step(2, 'write', 'ok', 'author')]
        steps.extend(step(i, 'review', 'recheck', 'checker') for i in range(3, 40))
        steps += [step(40, 'review', 'ok', 'checker'), step(41, 'review', 'ok', 'extra', True)]
        waiting = dict(state='accepting', updated_at=43)
        accepted = {0: dict(result='pass', decided_by='user', check_kind='person', decided_at=44)}
        self.assertEqual(performance(steps, {}, waiting)[0]['first'], 'failure')
        self.assertEqual(performance(steps, {}, waiting)[0]['accepted'], 'pending')
        self.assertEqual(performance(steps, accepted, dict(state='done', updated_at=44))[0]['accepted'], 'success')
        self.assertEqual(performance([], {}, waiting), [])
        # how long and how often it wrote until a check passed; a change asked for later is not counted
        timed = [{**step(n, kind, outcome, who), 'started_at': 0, 'finished_at': 60 * n} for n, kind, outcome, who in (
            (1, 'write', 'ok', 'author'), (2, 'review', 'changes', 'checker'), (3, 'write', 'ok', 'author'),
            (4, 'review', 'ok', 'checker'), (5, 'write', 'ok', 'author'))]
        done = performance(timed, {}, dict(state='done', updated_at=5))[0]
        self.assertEqual((done['minutes'], done['writes']), (4.0, 2))
        self.assertEqual(performance([{**step(1, 'write', 'stopped', 'author'), 'executed': False}], {}, waiting), [])
        recovered = [step(1, 'write', 'failed', 'author'), step(2, 'write', 'ok', 'author'),
                     step(3, 'review', 'recheck', 'checker'), step(4, 'review', 'ok', 'checker')]
        self.assertEqual(performance(recovered, {}, waiting)[0]['first'], 'success')
        self.assertEqual(performance(recovered[:1], {}, dict(state='failed', updated_at=5))[0]['first'], 'unknown')
        recovered[1]['provider'] = 'rescuer'
        self.assertEqual(performance(recovered, {}, waiting)[0]['first'], 'unknown')
