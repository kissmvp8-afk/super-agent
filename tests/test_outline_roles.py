"""The user's own roles (desktop/src/roles.js): their requirements for planning, writing or checking, given to modules in the outline,
frozen with it, and added to the prompts. Synthetic only; no AI is run."""
import copy
import json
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


TESTER = {'id': 'r-00000000000000e5', 'name': '测试工程师', 'summary': '给模块补自动测试', 'steps': ['act'],
          'prompt': '每条验收标准都要有自动测试，测试放在模块文件夹的 tests/ 里。', 'ai': None}
SECURITY = {'id': 'r-00000000000000f6', 'name': '安全审查员', 'summary': '只读检查安全问题', 'steps': ['check'],
            'prompt': '检查有没有把用户数据写进日志。', 'ai': {'provider': 'codex', 'model': None}}
CODEX = {'provider': 'codex', 'model': None}


def with_extras(extra_jobs=None):
    value = dispatched(GOOD)
    value['roles'] = [copy.deepcopy(TESTER), copy.deepcopy(SECURITY)]
    value['modules'][0]['roles'] = {'write': None, 'review': None, 'extra': [SECURITY['id'], TESTER['id']]}
    value['modules'][0]['dispatch']['extra'] = extra_jobs if extra_jobs is not None else {
        TESTER['id']: CODEX, SECURITY['id']: CODEX}   # not the AI that wrote it
    return value


class ExtraJobTests(unittest.TestCase):
    def test_extra_jobs_have_one_shape_and_must_be_handed_out(self):
        clean = validate(with_extras())
        self.assertEqual(clean['modules'][0]['roles']['extra'], [SECURITY['id'], TESTER['id']])
        self.assertEqual(sorted(clean['modules'][0]['dispatch']['extra']), sorted([TESTER['id'], SECURITY['id']]))
        self.assertNotIn('extra', clean['modules'][1]['dispatch'])   # none: left out, so older outlines keep their fingerprint
        self.assertEqual(fingerprint(validate(dispatched(GOOD))), fingerprint(validate(json.loads(json.dumps(validate(dispatched(GOOD)))))))
        cases = {
            'not handed out': with_extras({TESTER['id']: CODEX}),
            'fixed ai not followed': with_extras({TESTER['id']: CODEX, SECURITY['id']: {'provider': 'claude', 'model': 'opus'}}),
            'handed out but not used': with_extras({TESTER['id']: CODEX, SECURITY['id']: CODEX, 'r-0000000000000999': CODEX}),
        }
        not_extra = with_extras()
        not_extra['roles'].append(copy.deepcopy(FRONT))
        not_extra['modules'][0]['roles']['extra'].append(FRONT['id'])
        cases['a fixed job as extra'] = not_extra
        mixed = with_extras()
        mixed['roles'][0]['steps'] = ['act', 'check']
        cases['two extra jobs at once'] = mixed
        twice = with_extras()
        twice['modules'][0]['roles']['extra'].append(TESTER['id'])
        cases['twice'] = twice
        for name, value in cases.items():
            with self.subTest(case=name), self.assertRaises(OutlineError):
                validate(value)

    def test_the_planner_is_told_about_extra_jobs(self):
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        offered = local_planner.offered_roles([TESTER, SECURITY])
        prompt = local_planner.draft_prompt('x', tempfile.gettempdir(), agents, candidates, offered)
        self.assertIn('r-00000000000000e5「测试工程师」（可以用来：额外岗位·动手，放进 roles.extra）', prompt)
        self.assertIn('只给真正需要的模块加', prompt)
        answer = with_extras()
        answer.pop('roles')
        parsed = local_planner.check_against(local_planner.parse_outline(wrapped(answer), offered), agents, candidates)
        self.assertEqual([r['name'] for r in parsed['roles']], ['测试工程师', '安全审查员'])

    def test_the_work_goes_writer_then_acting_jobs_then_checker_then_checking_jobs(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ledger = WorkLedger(Path(tmp.name) / 'work.sqlite')
        self.addCleanup(ledger.close)
        outline = validate(with_extras())
        ledger.start('r', {'version': 1, 'digest': fingerprint(outline)}, outline, now=1)
        result = lambda: local_work.RESULT_START + '{"summary": "好了", "how_to_try": "打开"}' + local_work.RESULT_END
        review = lambda: '%s{"verdict": "ok", "problems": [], "criteria": [%s]}%s' % (local_work.REVIEW_START, ', '.join(
            '{"index": %d, "result": "pass", "evidence": "看过"}' % n for n in (1, 2)), local_work.REVIEW_END)
        check = lambda verdict, problems: '%s%s%s' % (local_work.CHECK_START, json.dumps({'verdict': verdict, 'problems': problems},
                                                                                          ensure_ascii=False), local_work.CHECK_END)
        seen = []

        def step(output, commit=None, files=None):
            begun = ledger.next('r', '需求', now=2)
            seen.append((begun['action'], begun['role'], begun['provider']))
            ledger.finish('r', begun['step'], 'ok', output=output(begun), commit=commit, files=files, now=3)
            return begun

        w = step(lambda b: result(), 'a' * 40, ['modules/module-1/app.js'])
        self.assertNotIn('测试工程师', w['prompt'])
        t = step(lambda b: result(), 'b' * 40, ['modules/module-1/tests/app.test.js'])
        self.assertIn('你是这个开发团队里的「测试工程师」', t['prompt'])
        self.assertIn('每条验收标准都要有自动测试', t['prompt'])
        self.assertEqual(t['reuse'], [])
        r = step(lambda b: review())
        self.assertEqual(r['commit'], 'b' * 40, 'the checker sees the version after the acting extra job')
        self.assertNotIn('「测试工程师」：好了', r['prompt'])
        self.assertEqual([w['provider'], t['provider']], [job['provider'] for job in r['writers']])
        ambiguous = step(lambda b: check('ok', ['确认手机号是否写进日志']))
        s1 = step(lambda b: check('changes', ['把手机号写进了日志']))
        for field in ('role', 'provider', 'model', 'round', 'commit'):
            self.assertEqual(s1[field], ambiguous[field], field)
        self.assertIn('确认手机号是否写进日志', s1['prompt'])
        self.assertIn('你是这个开发团队里的「安全审查员」', s1['prompt'])
        self.assertIn(local_work.CHECK_START, s1['prompt'])
        module = ledger.state('r', now=4)['modules'][0]
        self.assertEqual((module['state'], module['round'], module['problems']), ('waiting', 2, ['「安全审查员」：把手机号写进了日志']))
        step(lambda b: result(), 'c' * 40, ['modules/module-1/app.js'])
        self.assertEqual(ledger.state('r', now=4)['modules'][0]['stage'], '轮到「测试工程师」补充')
        step(lambda b: result(), 'd' * 40, [])
        step(lambda b: review())
        final_check = step(lambda b: check('ok', []))
        self.assertNotIn('确认手机号是否写进日志', final_check['prompt'])
        module = ledger.state('r', now=4)['modules'][0]
        self.assertEqual(module['state'], 'accepting')   # criterion 2 of module 1 waits for the user
        self.assertEqual([x[:2] for x in seen], [('write', None), ('write', '测试工程师'), ('review', None), ('review', '安全审查员'), ('review', '安全审查员'),
                                                 ('write', None), ('write', '测试工程师'), ('review', None), ('review', '安全审查员')])
        self.assertEqual(seen[3][2], 'codex')
        self.assertEqual([e['name'] for e in module['extras']], ['测试工程师', '安全审查员'])
        self.assertEqual(module['steps'][1]['role'], '测试工程师')
        self.assertEqual(module['steps'][1]['extra'], 'act')
        self.assertEqual(module['parts'], [], 'the parts are the writer\'s, not an extra job\'s')

    def test_an_acting_job_that_touches_another_modules_folder_is_sent_back(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ledger = WorkLedger(Path(tmp.name) / 'work.sqlite')
        self.addCleanup(ledger.close)
        outline = validate(with_extras())
        ledger.start('r', {'version': 1, 'digest': fingerprint(outline)}, outline, now=1)
        ok = local_work.RESULT_START + '{"summary": "好了", "how_to_try": "打开"}' + local_work.RESULT_END
        first = ledger.next('r', 'x', now=2)
        ledger.finish('r', first['step'], 'ok', output=ok, commit='a' * 40, files=[], now=3)
        second = ledger.next('r', 'x', now=4)
        ledger.finish('r', second['step'], 'ok', output=ok, commit='b' * 40, files=['modules/module-2/x.js'], now=5)
        module = ledger.state('r', now=6)['modules'][0]
        self.assertEqual((module['state'], module['round']), ('waiting', 2))
        self.assertIsNone(module['stage'])

    def test_an_old_work_database_gets_the_new_columns(self):
        import sqlite3
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / 'work.sqlite'
        old = (local_work.SCHEMA[:local_work.SCHEMA.index('CREATE TABLE IF NOT EXISTS work_finals')]
               .replace(', phase INTEGER NOT NULL DEFAULT 0', '')
               .replace('\n    role_id TEXT, effort TEXT, PRIMARY KEY', '\n    PRIMARY KEY')
               .replace('\n    role_id TEXT, PRIMARY KEY', '\n    PRIMARY KEY'))
        self.assertNotIn('role_id', old)
        self.assertNotIn('effort', old)
        db = sqlite3.connect(path)
        db.executescript(old)
        db.close()
        ledger = WorkLedger(path)
        self.addCleanup(ledger.close)
        outline = validate(dispatched(GOOD))
        ledger.start('r', {'version': 1, 'digest': fingerprint(outline)}, outline, now=1)
        self.assertEqual(ledger.next('r', 'x', now=2)['action'], 'write')


class TeamImportTests(unittest.TestCase):
    def test_the_ai_splits_an_imported_team_and_the_result_is_checked(self):
        prompt = local_planner.team_prompt('# 架构师\n负责拆分任务\n# 程序员\n写代码\n# 测试员\n补测试')
        self.assertIn('# 测试员', prompt)
        self.assertIn('act（动手）', prompt)
        self.assertIn(local_planner.TEAM_START, prompt)
        team = {'roles': [
            {'name': '架构师', 'summary': '拆分任务', 'step': 'plan', 'prompt': '负责拆分任务', 'why': '它做规划'},
            {'name': '测试员', 'summary': '补测试', 'step': 'act', 'prompt': '补测试', 'why': '写完代码后补测试'},
        ]}
        drafts = local_planner.parse_team(wrapped(team, local_planner.TEAM_START, local_planner.TEAM_END))
        self.assertEqual([(d['name'], d['steps']) for d in drafts], [('架构师', ['plan']), ('测试员', ['act'])])
        bad = [{'roles': []}, {'roles': [dict(team['roles'][0], step='deploy')]}, {'roles': [dict(team['roles'][0], prompt='x' * 4001)]},
               {'roles': [team['roles'][0], team['roles'][0]]}, {'roles': [dict(team['roles'][0], extra=1)]}, {'team': []}]
        for value in bad:
            with self.assertRaises(OutlineError):
                local_planner.parse_team(wrapped(value, local_planner.TEAM_START, local_planner.TEAM_END))
        for text in ['', '  ', 'x' * 60001, None]:
            with self.assertRaises(OutlineError):
                local_planner.team_prompt(text)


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

    def test_importing_a_team_through_the_backend(self):
        reply = handle(self.channel, {'id': 1, 'method': 'team.prompt', 'params': {'text': '程序员：写代码'}})
        self.assertIn('程序员：写代码', reply['result']['prompt'])
        output = wrapped({'roles': [{'name': '程序员', 'summary': '写代码', 'step': 'write', 'prompt': '写代码', 'why': '写代码的'}]},
                         local_planner.TEAM_START, local_planner.TEAM_END)
        reply = handle(self.channel, {'id': 2, 'method': 'team.parse', 'params': {'output': output}})
        self.assertEqual(reply['result']['roles'][0]['steps'], ['write'])
        self.assertIn('error', handle(self.channel, {'id': 3, 'method': 'team.parse', 'params': {'output': '没有'}}))

    def test_only_a_role_that_fixes_its_ai_locks_the_model_recommendation(self):
        draft = dispatched(GOOD)
        draft['modules'][0]['roles'] = {'write': FRONT['id'], 'review': AUDIT['id']}
        draft['new_roles'] = [{'key': 'writer', 'name': '记录员', 'summary': '整理记录',
                               'step': 'write', 'prompt': '字段要一致'}]
        draft['modules'][1]['roles'] = {'write': 'new:writer', 'review': None}
        params = {'output': wrapped(draft), 'roles': [FRONT, AUDIT]}
        preview = self.call('outline.review_input', score_for='draft', **params)
        self.assertEqual([m['fixed_dispatch'] for m in preview['modules']], [['review'], []])
        opus = {'provider': 'claude', 'model': 'opus'}
        stored = self.call('outline.store', kind='draft', provider='claude', agents=AGENTS, candidates=[],
                           scores=[{'kind': 'ui', 'write': opus, 'review': opus}, {'kind': 'docs', 'write': opus}], **params)
        for module in stored['outline']['modules']:
            self.assertEqual(module['dispatch'], {'write': opus, 'review': AUDIT['ai']})
            self.assertNotIn('fixed_dispatch', module)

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


class GrownRoleTests(unittest.TestCase):
    """Roles the planning AI makes for one request, and the team's rules (docs/desktop-roles.md, "角色自己长出来")."""
    def setUp(self):
        self.agents, self.candidates = local_planner.context(AGENTS, CANDIDATES)

    def test_the_planning_ai_may_make_roles_for_a_request(self):
        answer = dispatched(GOOD)
        answer['new_roles'] = [{'key': 'n1', 'name': '界面设计师', 'summary': '页面清爽、手机也好用', 'step': 'write', 'prompt': '按钮至少 44px 高。'},
                               {'key': 'n2', 'name': '安全员', 'summary': '只读查安全问题', 'step': 'check', 'prompt': '看输入有没有校验。'}]
        answer['modules'][0]['roles'] = {'write': 'new:n1', 'review': AUDIT['id'], 'extra': ['new:n2']}
        answer['modules'][0]['dispatch']['extra'] = {'new:n2': CODEX}
        parsed = local_planner.check_against(local_planner.parse_outline(wrapped(answer), local_planner.offered_roles([FRONT, AUDIT])),
                                             self.agents, self.candidates)
        made = {r['name']: r for r in parsed['roles']}
        self.assertEqual(set(made), {'界面设计师', '安全员', '安全审查员'})   # FRONT is unused, so it is dropped
        designer = made['界面设计师']
        self.assertEqual(designer['ai'], None)
        self.assertEqual(designer['id'], local_planner.role_id(designer))   # the same id the app gives the same content
        self.assertEqual(parsed['modules'][0]['roles'], {'write': designer['id'], 'review': AUDIT['id'], 'extra': [made['安全员']['id']]})
        self.assertEqual(parsed['modules'][0]['dispatch']['extra'], {made['安全员']['id']: CODEX})

    def test_a_badly_made_role_is_left_out_by_itself_and_the_outline_stays(self):
        good = {'key': 'n1', 'name': 'A', 'summary': 's', 'step': 'write', 'prompt': 'p'}

        def first(items, write='new:n1'):
            value = dispatched(GOOD)
            value['new_roles'] = items
            value['modules'][0]['roles'] = {'write': write, 'review': None}
            value['modules'][0]['dispatch']['write'] = FRONT['ai'] or value['modules'][0]['dispatch']['write']
            return local_planner.parse_outline(wrapped(value), local_planner.offered_roles([FRONT]))
        same = first([{**good, 'name': FRONT['name']}])   # the name of a user's role: that role is meant, never a copy of it
        self.assertEqual(same['modules'][0]['roles']['write'], FRONT['id'])
        for bad in ({**good, 'step': 'plan'}, {**good, 'prompt': ''}, {'key': 'n1'}, 7):
            self.assertNotIn('roles', first([bad])['modules'][0])
        self.assertNotIn('roles', first([], 'new:n9')['modules'][0])
        long = first([{**good, 'name': '名' * 90, 'summary': '说' * 900, 'prompt': '要' * 5000}])
        self.assertTrue(long['modules'][0]['roles']['write'])
        many = first([{**good, 'key': 'n%d' % i, 'name': 'A%d' % i} for i in range(1, 9)])
        self.assertTrue(many['modules'][0]['roles']['write'])
        with self.assertRaisesRegex(OutlineError, 'AI 分配的角色不对'):
            first([], 'r-' + 'f' * 16)   # an id that is no role at all is still refused

    def test_the_planner_is_told_it_may_make_roles(self):
        prompt = local_planner.draft_prompt('做一个记账小工具', tempfile.mkdtemp(), self.agents, self.candidates)
        self.assertIn('new_roles', prompt)
        self.assertIn('能用用户的角色就不要新建', prompt)

    def test_the_teams_rules_are_the_apps_frozen_with_the_outline_and_given_to_every_step(self):
        answer = dispatched(GOOD)
        answer['rules'] = ['AI 自己写的规矩']   # replaced by the app's
        parsed = local_planner.parse_outline(wrapped(answer), (), ['金额保留两位小数', '金额保留两位小数', '日期写成 2026-11-24 这样'])
        self.assertEqual(parsed['rules'], ['金额保留两位小数', '日期写成 2026-11-24 这样'])
        self.assertNotIn('rules', local_planner.parse_outline(wrapped(dispatched(GOOD))))   # none: left out (older fingerprints hold)
        with self.assertRaises(OutlineError):
            validate(dict(dispatched(GOOD), rules=['x' * 201]))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ledger = WorkLedger(Path(tmp.name) / 'work.sqlite')
        self.addCleanup(ledger.close)
        ledger.start('r1', {'version': 1, 'digest': fingerprint(parsed)}, parsed, now=1000)
        write = ledger.next('r1', '做一个记账小工具', now=1001)
        self.assertIn('用户定的团队规矩', write['prompt'])
        self.assertIn('- 金额保留两位小数', write['prompt'])


class SplitRoleTests(unittest.TestCase):
    """A role split among several AIs (custom-roles.js parts): each job its own AI and what it is about."""
    CREW = {'id': 'r-0000000000000000', 'name': '前端小组', 'summary': '页面和接口', 'steps': ['write', 'review', 'check'],
            'prompt': '动效细腻。', 'ai': None,
            'parts': {'write': {'task': '设计前端', 'ai': {'provider': 'claude', 'model': 'sonnet'}},
                      'review': {'task': '审核前端', 'ai': {'provider': 'codex', 'model': None}},
                      'check': {'task': '检查接口', 'ai': {'provider': 'codex', 'model': None}}}}

    def crew(self):
        crew = copy.deepcopy(self.CREW)
        crew['id'] = local_planner.role_id(crew)
        return crew

    def outline(self, crew, review=None):
        value = dispatched(GOOD, None)
        value['roles'] = [crew]
        value['modules'][0]['roles'] = {'write': crew['id'], 'review': crew['id'], 'extra': [crew['id']]}
        value['modules'][0]['dispatch'] = {'write': SONNET_CODEX['write'], 'review': review or SONNET_CODEX['review'],
                                           'extra': {crew['id']: CODEX}}
        return value

    def test_a_split_role_is_frozen_and_each_job_follows_its_own_ai(self):
        crew = self.crew()
        clean = validate(self.outline(crew))
        self.assertEqual(clean['roles'][0]['parts']['review']['task'], '审核前端')
        self.assertEqual(validate(clean), clean)
        with self.assertRaises(OutlineError):   # the review is fixed to codex
            validate(self.outline(crew, review={'provider': 'claude', 'model': 'opus'}))
        plain = copy.deepcopy(FRONT)
        self.assertEqual(local_planner.role_id({**plain, 'parts': {}}), local_planner.role_id(plain))
        extras = local_work.module_extras(clean, 0)
        self.assertEqual([(r['name'], j) for r, j in extras], [('前端小组', CODEX)])

    def test_each_ai_is_told_its_own_part(self):
        clean = validate(self.outline(self.crew()))
        self.assertIn('你这一步负责：设计前端', local_work.write_prompt('x', clean, 0, []))
        self.assertIn('你这一步负责：审核前端', local_work.review_prompt('x', clean, 0, '做好了'))
        role = clean['roles'][0]
        self.assertIn('你这一步负责：检查接口', local_work.check_prompt('x', clean, 0, role, '做好了'))
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        prompt = local_planner.draft_prompt('x', tempfile.gettempdir(), agents, candidates, local_planner.offered_roles([role]))
        self.assertIn('分工：写代码，负责设计前端，固定由 claude（模型 sonnet）来做', prompt)

    def test_the_planning_ai_may_make_a_split_role(self):
        agents, candidates = local_planner.context(AGENTS, CANDIDATES)
        answer = dispatched(GOOD)
        answer['new_roles'] = [{'key': 'n1', 'name': '前端小组', 'summary': '页面', 'prompt': '动效细腻。', 'parts': [
            {'step': 'write', 'task': '设计前端', 'ai': SONNET_CODEX['write']},
            {'step': 'review', 'task': '审核前端', 'ai': None}]}]
        answer['modules'][0]['roles'] = {'write': 'new:n1', 'review': 'new:n1'}
        parsed = local_planner.check_against(local_planner.parse_outline(wrapped(answer)), agents, candidates)
        made = parsed['roles'][0]
        self.assertEqual(made['steps'], ['write', 'review'])
        self.assertEqual(made['parts']['write'], {'task': '设计前端', 'ai': SONNET_CODEX['write']})
        self.assertEqual(made['id'], local_planner.role_id(made))
        bad = copy.deepcopy(answer)
        bad['new_roles'][0]['parts'].append({'step': 'write', 'task': '又一次', 'ai': None})
        self.assertNotIn('roles', local_planner.parse_outline(wrapped(bad))['modules'][0])


class ScaleTests(unittest.TestCase):
    """A big project: the planning AI says which signals it has and its areas; the app suggests designing each area in more detail,
    and only when the user agrees, the AI that writes an area refines its modules' tech and parts."""
    def big(self):
        value = dispatched(GOOD)
        folders = [m['folder'] for m in value['modules']]
        value['scale'] = {'signals': ['db', 'ui'], 'areas': [{'name': '前端', 'folders': folders[:1]}, {'name': '后端', 'folders': folders[1:]}]}
        return value, folders

    def test_scale_is_kept_and_counted(self):
        from super_agent.outline_plans import scale_advice
        value, folders = self.big()
        clean = validate(value)
        self.assertEqual(clean['scale']['signals'], ['ui', 'db'])
        self.assertEqual(scale_advice(clean), ['有界面', '有数据库'])
        small = copy.deepcopy(value)
        small['scale']['signals'] = ['ui']
        self.assertEqual(scale_advice(validate(small)), [])
        self.assertEqual(fingerprint(validate(dispatched(GOOD))), fingerprint(validate({**dispatched(GOOD), 'scale': {}})))
        for bad in ({'signals': ['huge'], 'areas': []}, {'signals': [], 'areas': [{'name': 'x', 'folders': ['nope']}]},
                    {'signals': [], 'areas': [{'name': 'x', 'folders': folders[:1]}, {'name': 'y', 'folders': folders[:1]}]}):
            with self.assertRaises(OutlineError):
                validate({**value, 'scale': bad})
        wrong = copy.deepcopy(value)
        wrong['scale'] = {'signals': ['ui'], 'areas': [{'name': 'x', 'folders': ['nope']}]}
        self.assertNotIn('scale', local_planner.parse_outline(wrapped(wrong)))   # a wrong answer only loses the suggestion

    def test_an_area_is_refined_by_its_writer_only_in_its_own_modules(self):
        value, folders = self.big()
        clean = validate(value)
        prompt = local_planner.refine_prompt('x', clean, '后端')
        self.assertIn('「后端」这部分的负责人', prompt)
        self.assertIn('、'.join(folders[1:]), prompt)
        answer = {'modules': [{'folder': f, 'tech': 'api(%s)' % f, 'parts': [{'name': 'P', 'what': 'w'}]} for f in folders[1:]]}
        done = local_planner.apply_refine(clean, '后端', '<<<OUTLINE_JSON\n%s\nOUTLINE_JSON>>>' % json.dumps(answer))
        self.assertEqual(done['scale']['refined'], ['后端'])
        self.assertEqual([m['tech'] for m in done['modules'][1:]], ['api(%s)' % f for f in folders[1:]])
        self.assertEqual(done['modules'][0]['tech'], clean['modules'][0]['tech'])
        with self.assertRaises(OutlineError):   # already refined
            local_planner.refine_prompt('x', done, '后端')
        outside = {'modules': [{'folder': folders[0], 'tech': 't', 'parts': []}]}
        with self.assertRaises(OutlineError):
            local_planner.apply_refine(clean, '后端', '<<<OUTLINE_JSON\n%s\nOUTLINE_JSON>>>' % json.dumps(outside))
