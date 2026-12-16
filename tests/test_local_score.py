import unittest

from super_agent.local_score import difficulty, performance


class ScoreLedgerTest(unittest.TestCase):
    def test_only_pre_dispatch_inputs_supply_difficulty(self):
        module = {'criteria': [{'text': '能用', 'check': 'auto'}], 'after': [], 'level': 'hard'}
        self.assertEqual(difficulty(module), 'normal')
        self.assertEqual(difficulty(dict(module, round=99, rescues=4)), 'normal')
        self.assertEqual(difficulty(dict(module, after=None)), 'unknown')
        self.assertEqual(difficulty(dict(module, after=['one', 'two'])), 'hard')
        self.assertEqual(difficulty(dict(module, after=['one'], tech='调用API后保存')), 'hard')
        self.assertEqual(difficulty(dict(module, after=['one'], tech='记录contractor姓名')), 'normal')
        self.assertEqual(difficulty(dict(module, criteria=[{'text': '看输出', 'check': []}])), 'unknown')

    def test_difficulty_follows_the_judgment_not_the_number_of_checks(self):
        word = {'name': '把按钮上的“保存”改为“提交”', 'after': []}
        self.assertEqual(difficulty(dict(word, criteria=[{'text': '按钮显示提交', 'check': 'auto'}])), 'normal')
        four = [{'text': '按钮在' + state + '时显示提交', 'check': 'auto'} for state in ('普通', '悬停', '聚焦', '禁用')]
        self.assertEqual(difficulty(dict(word, criteria=four)), 'normal')
        cause = {'name': '速度估计偏差还是策略零点偏移', 'what': '从配对轨迹区分速度估计偏差与策略零点偏移，排除混杂', 'after': [],
                 'criteria': [{'text': '给出归因和证据', 'check': 'auto'}]}
        self.assertEqual(difficulty(cause), 'hard')
        proof = dict(word, what='调整观测器默认值并证明误差收敛', criteria=[{'text': '推导成立', 'check': 'auto'}])
        self.assertEqual(difficulty(proof), 'hard')

    def test_light_difficulty_only_for_isolated_auto_checked_chores_and_docs(self):
        doc_mod = {
            'name': '补充 README 使用文档',
            'what': '整理安装说明和命令行示例',
            'after': [],
            'criteria': [{'text': '文档包含完整安装步骤', 'check': 'auto'}],
        }
        self.assertEqual(difficulty(doc_mod), 'light')
        chore_mod = {
            'name': '配置格式化脚本',
            'what': '整理 lint 和 format 配置',
            'after': [],
            'criteria': [{'text': 'npm run lint 通过', 'check': 'auto'}],
        }
        self.assertEqual(difficulty(chore_mod), 'light')
        # Prerequisites, shared interface, human check, or core tech/UI disqualify 'light'
        self.assertEqual(difficulty(dict(doc_mod, after=['core'])), 'normal')
        self.assertEqual(difficulty(doc_mod, shared_interface=True), 'hard')
        self.assertEqual(difficulty(dict(doc_mod, criteria=[{'text': '排版美观', 'check': 'person'}])), 'normal')
        self.assertEqual(difficulty(dict(chore_mod, name='数据库迁移脚本', what='执行 SQL 表结构迁移')), 'normal')
        self.assertEqual(difficulty(dict(chore_mod, what='整理配置并确保崩溃恢复不会丢失数据')), 'hard')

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
        self.assertEqual(performance([{**step(1, 'write', 'stopped', 'author'), 'executed': False}], {}, waiting), [])
        recovered = [step(1, 'write', 'failed', 'author'), step(2, 'write', 'ok', 'author'),
                     step(3, 'review', 'recheck', 'checker'), step(4, 'review', 'ok', 'checker')]
        self.assertEqual(performance(recovered, {}, waiting)[0]['first'], 'success')
        self.assertEqual(performance(recovered[:1], {}, dict(state='failed', updated_at=5))[0]['first'], 'unknown')
        recovered[1]['provider'] = 'rescuer'
        self.assertEqual(performance(recovered, {}, waiting)[0]['first'], 'unknown')
