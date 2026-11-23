"""The user's own roles (desktop/src/roles.js): their requirements for planning, writing or checking, given to modules in the outline,
frozen with it, and added to the prompts. Synthetic only; no AI is run."""
import copy
import os
from pathlib import Path
import sys
import tempfile
import unittest

from super_agent import local_planner, local_work
from super_agent.local_backend import handle
from super_agent.local_channel import LocalChannel
from super_agent.local_work import WorkLedger
from super_agent.outline_plans import OutlineError, fingerprint, validate
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_outline_plans import AGENTS, CANDIDATES, GOOD, SONNET_CODEX, dispatched, wrapped   # noqa: E402

FRONT = {'id': 'r-00000000000000a1', 'name': '前端设计师', 'summary': '做页面：无障碍、配色统一', 'steps': ['write'],
         'prompt': '页面要符合 WCAG AA；按钮文字至少 16px；配色只用 #0b5 和灰色。', 'ai': None}
AUDIT = {'id': 'r-00000000000000b2', 'name': '安全审查员', 'summary': '检查时重点看输入校验和泄露', 'steps': ['review'],
         'prompt': '逐个检查用户输入有没有校验；有没有把数据写进日志。', 'ai': {'provider': 'codex', 'model': None}}
PLANNER = {'id': 'r-00000000000000c3', 'name': '架构师', 'summary': '规划时固定技术栈', 'steps': ['plan'],
           'prompt': '只用原生 JavaScript，数据存 IndexedDB。', 'ai': None}
OPUS_FRONT = {'id': 'r-00000000000000d4', 'name': '资深前端', 'summary': '难的页面', 'steps': ['write', 'review'],
              'prompt': '组件拆小，写单元测试。', 'ai': {'provider': 'claude', 'model': 'opus'}}


def with_roles(table=None, assigned=(), roles=(FRONT, AUDIT)):
    value = dispatched(GOOD, table)
    value['roles'] = copy.deepcopy(list(roles))
    for module, pair in zip(value['modules'], assigned):
        module['roles'] = dict(zip(('write', 'review'), pair))
    return value


class RoleShapeTests(unittest.TestCase):
    def test_roles_are_frozen_with_the_outline_only_when_used(self):
        clean = validate(with_roles(assigned=[(FRONT['id'], AUDIT['id'])]))
        self.assertEqual(clean['modules'][0]['roles'], {'write': FRONT['id'], 'review': AUDIT['id']})
        self.assertNotIn('roles', clean['modules'][1])   # unused: left out
        self.assertEqual([r['id'] for r in clean['roles']], [FRONT['id'], AUDIT['id']])
        self.assertEqual(validate(clean), clean)
        unused = validate(with_roles())
        self.assertNotIn('roles', unused)   # a role nobody uses is dropped
        self.assertEqual(fingerprint(unused), fingerprint(validate(dispatched(GOOD))))   # older outlines keep their fingerprint
        changed = with_roles(assigned=[(FRONT['id'], None)])
        changed['roles'][0]['prompt'] += '另外按钮要圆角。'
        self.assertNotEqual(fingerprint(validate(changed)), fingerprint(validate(with_roles(assigned=[(FRONT['id'], None)]))))

    def test_malformed_or_inconsistent_roles_are_refused(self):
        cases = {
            'unknown role': lambda v: v['modules'][0].update(roles={'write': 'r-00000000000000ff', 'review': None}),
            'wrong step': lambda v: v['modules'][0].update(roles={'write': AUDIT['id'], 'review': None}),
            'fixed ai not followed': lambda v: v['modules'][0].update(
                roles={'write': None, 'review': AUDIT['id']},
                dispatch={'write': SONNET_CODEX['write'], 'review': {'provider': 'claude', 'model': 'opus'}}),
            'bad id': lambda v: v['roles'][0].update(id='r-xyz'),
            'no steps': lambda v: v['roles'][0].update(steps=[]),
            'unknown step': lambda v: v['roles'][0].update(steps=['deploy']),
            'empty prompt': lambda v: v['roles'][0].update(prompt='  '),
            'long prompt': lambda v: v['roles'][0].update(prompt='x' * 4001),
            'extra key': lambda v: v['roles'][0].update(secret='k'),
            'bad ai': lambda v: v['roles'][0].update(ai={'provider': 'claude', 'model': 'opus 5'}),
            'duplicate': lambda v: v['roles'].append(copy.deepcopy(v['roles'][0])),
            'too many': lambda v: v.update(roles=[dict(FRONT, id='r-%016x' % n) for n in range(11)]),
            'module roles shape': lambda v: v['modules'][0].update(roles={'write': FRONT['id']}),
        }
        for name, change in cases.items():
            value = with_roles(assigned=[(FRONT['id'], AUDIT['id'])])
            change(value)
            with self.subTest(case=name), self.assertRaises(OutlineError):
                validate(value)


class PlannerRoleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.agents, self.candidates = local_planner.context(AGENTS, CANDIDATES)

    def test_the_planner_is_offered_the_roles_and_the_planning_role(self):
        offered = local_planner.offered_roles([FRONT, AUDIT, PLANNER])
        self.assertEqual([r['id'] for r in offered], [FRONT['id'], AUDIT['id']])   # planning-only roles are not handed to modules
        prompt = local_planner.draft_prompt('做一个记账小工具', self.tmp.name, self.agents, self.candidates, offered,
                                            local_planner.planning_role(PLANNER))
        self.assertIn('r-00000000000000a1「前端设计师」（可以用来：写代码）', prompt)
        self.assertIn('固定由 codex（模型 null）来做', prompt)
        self.assertIn('按用户定的角色「架构师」来做', prompt)
        self.assertIn('只用原生 JavaScript，数据存 IndexedDB。', prompt)
        self.assertLess(prompt.index('角色要求>>>'), prompt.index('规则：'))   # the fixed rules come after the user's text
        self.assertIn('用户没有定义角色', local_planner.draft_prompt('x', self.tmp.name, self.agents, []))
        with self.assertRaisesRegex(OutlineError, '不能用来做规划'):
            local_planner.planning_role(FRONT)

    def test_the_ai_names_roles_by_id_and_the_copies_are_the_apps(self):
        offered = local_planner.offered_roles([FRONT, AUDIT])
        answer = dispatched(GOOD)
        answer['modules'][0]['roles'] = {'write': FRONT['id'], 'review': AUDIT['id']}
        answer['roles'] = [dict(FRONT, prompt='AI 改写的要求')]   # whatever the AI writes here is replaced
        parsed = local_planner.check_against(local_planner.parse_outline(wrapped(answer), offered), self.agents, self.candidates)
        self.assertEqual(parsed['roles'][0]['prompt'], FRONT['prompt'])
        made_up = dispatched(GOOD)
        made_up['modules'][0]['roles'] = {'write': 'r-00000000000000ff', 'review': None}
        with self.assertRaisesRegex(OutlineError, 'AI 分配的角色不对'):
            local_planner.parse_outline(wrapped(made_up), offered)
        with self.assertRaisesRegex(OutlineError, 'AI 分配的角色不对'):   # no roles offered: none may be used
            local_planner.parse_outline(wrapped(answer))
        fixed = dispatched(GOOD)   # a role with a fixed AI the AI did not follow
        fixed['modules'][0]['roles'] = {'write': OPUS_FRONT['id'], 'review': None}
        with self.assertRaisesRegex(OutlineError, 'AI 分配的角色不对'):
            local_planner.parse_outline(wrapped(fixed), local_planner.offered_roles([OPUS_FRONT]))


class WorkRoleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger = WorkLedger(Path(self.tmp.name) / 'work.sqlite')
        self.addCleanup(self.ledger.close)

    def test_each_step_carries_its_roles_requirements_from_the_frozen_outline(self):
        outline = validate(with_roles(assigned=[(FRONT['id'], AUDIT['id'])]))
        self.ledger.start('r1', {'version': 1, 'digest': fingerprint(outline)}, outline, now=1000)
        write = self.ledger.next('r1', '做一个记账小工具', now=1001)
        self.assertIn('按用户定的角色「前端设计师」来做', write['prompt'])
        self.assertIn(FRONT['prompt'], write['prompt'])
        self.assertNotIn(AUDIT['prompt'], write['prompt'])
        self.assertLess(write['prompt'].index('角色要求>>>'), write['prompt'].index('要求：\n1.'))
        self.ledger.finish('r1', write['step'], 'ok', output=local_work.RESULT_START + '{"summary": "好了", "how_to_try": "打开"}'
                           + local_work.RESULT_END, commit='a' * 40, now=1002)
        review = self.ledger.next('r1', '做一个记账小工具', now=1003)
        self.assertEqual(review['action'], 'review')
        self.assertIn(AUDIT['prompt'], review['prompt'])
        state = self.ledger.state('r1', now=1004)
        self.assertEqual([m['roles'] for m in state['modules']],
                         [{'write': '前端设计师', 'review': '安全审查员'}, {'write': None, 'review': None}])


class BackendRoleTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.folder = root / 'project'
        self.folder.mkdir()
        self.channel = LocalChannel(str(root / 'data'))
        self.request = self.channel.submit(str(self.folder), '做一个记账小工具')['id']
        self.n = 0

    def call(self, method, **params):
        self.n += 1
        reply = handle(self.channel, {'id': self.n, 'method': method, 'params': {'folder': str(self.folder), 'request': self.request, **params}})
        if 'error' in reply:
            raise OutlineError(reply['error']['message'])
        return reply['result']

    def test_roles_go_through_planning_and_a_changed_role_stays_usable_when_revising(self):
        lists = {'agents': AGENTS, 'candidates': CANDIDATES}
        prompt = self.call('outline.prompt', kind='draft', roles=[FRONT, AUDIT], plan_role=PLANNER, **lists)['prompt']
        self.assertIn('「架构师」', prompt)
        answer = dispatched(GOOD)
        answer['modules'][0]['roles'] = {'write': FRONT['id'], 'review': AUDIT['id']}
        first = self.call('outline.store', kind='draft', provider='claude', output=wrapped(answer), roles=[FRONT, AUDIT], **lists)
        self.assertEqual([r['name'] for r in first['outline']['roles']], ['前端设计师', '安全审查员'])
        # the user has since deleted both roles: the outline's copies are still offered, so revising keeps them
        revise = self.call('outline.prompt', kind='revise', roles=[], **lists)['prompt']
        self.assertIn('「前端设计师」', revise)
        again = self.call('outline.store', kind='revise', provider='claude', output=wrapped(answer), roles=[], **lists)
        self.assertEqual(again['outline']['roles'], first['outline']['roles'])
        with self.assertRaisesRegex(OutlineError, '不能用来做规划'):
            self.call('outline.prompt', kind='draft', roles=[], plan_role=FRONT, **lists)
        with self.assertRaises(OutlineError):
            self.call('outline.prompt', kind='draft', roles=[dict(FRONT, prompt='')], **lists)


if __name__ == '__main__':
    unittest.main()
