"""A confirmed contract travels through the same outline versions and work ledger as a simple plan."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from super_agent import local_planner, professional
from super_agent.local_work import WorkLedger
from super_agent.outline_plans import OutlineError, OutlineLedger, fingerprint
from tests.test_local_work import OUTLINE, COMMIT, result


class ProfessionalTests(unittest.TestCase):
    def setUp(self):
        self.base = copy.deepcopy(OUTLINE)
        self.base['modules'] = self.base['modules'][:1]
        self.choices = {'architecture': '分层服务', 'interfaces': 'POST /items 返回 id', 'data': 'id 是整数', 'stack': 'SQLite'}

    def draft(self, prior=None, enabled=True):
        outline = {**self.base, 'professional': self.choices}
        output = local_planner.OUTLINE_START + json.dumps(outline) + local_planner.OUTLINE_END
        return local_planner.parse_outline(output, professional_mode=enabled, previous=prior)

    def test_user_edit_survives_ai_revision_and_freezes_with_approval(self):
        self.assertNotIn('professional', self.draft(enabled=False))
        with tempfile.TemporaryDirectory() as tmp:
            book = OutlineLedger(Path(tmp) / 'outlines.sqlite')
            self.addCleanup(book.close)
            plan = self.draft()
            first = book.add_version('r', plan, author='ai')
            self.assertEqual(plan['professional']['stack']['source'], 'ai')
            plan['professional']['interfaces'] = {'text': 'POST /items 必须返回整数 id', 'source': 'user'}
            second = book.add_version('r', plan, author='user', expected=1)
            self.assertNotEqual(second['digest'], first['digest'])
            revised = self.draft(plan['professional'])
            self.assertEqual(revised['professional']['interfaces'], plan['professional']['interfaces'])
            with self.assertRaises(OutlineError):
                book.add_version('r', revised, author='ai', expected=1)
            with self.assertRaises(OutlineError):
                book.approve('r', first['version'], first['digest'])
            book.approve('r', second['version'], second['digest'])

    def test_wrong_return_value_and_missing_proof_reopen_the_module(self):
        plan = self.draft()
        plan['professional']['interfaces']['source'] = 'user'
        with tempfile.TemporaryDirectory() as tmp:
            ledger = WorkLedger(Path(tmp) / 'work.sqlite')
            self.addCleanup(ledger.close)
            ledger.start('r', {'version': 1, 'digest': fingerprint(plan)}, plan)
            for variant in ('wrong', 'missing', 'fixed'):
                write = ledger.next('r', '做记账工具')
                self.assertEqual(write['action'], 'write')
                self.assertIn('POST /items 返回 id', write['prompt'])
                ledger.finish('r', write['step'], 'ok', output=result('保存后可以找回这笔账'), commit=COMMIT,
                              files=['modules/ledger-entry/items.py'])
                check = ledger.next('r', '做记账工具')
                self.assertEqual(check['action'], 'review')
                checks = [{'id': key, 'result': 'pass', 'verified': True, 'evidence': '在 items.py 的固定版本核对'} for
                          key, label, text in professional.constraints(plan)]
                interface = next(r for r in checks if r['id'] == 'interfaces.1')
                if variant == 'wrong':
                    interface.update(result='fail', evidence='POST /items 返回值缺少 id')
                if variant == 'missing':
                    checks.remove(interface)
                review = {'verdict': 'ok', 'criteria': [{'index': 1, 'result': 'pass', 'evidence': '验收已执行'}],
                          'problems': [], 'constraints': checks,
                          'report': {'added': 'POST /items', 'changed': '无', 'removed': '无',
                                     'covered': '新建记录返回 id', 'uncovered': '并发未测'}}
                outcome = ledger.finish('r', check['step'], 'ok', output='<<<REVIEW_JSON\n' + json.dumps(review) + '\nREVIEW_JSON>>>')
                module = ledger.state('r')['modules'][0]
                if variant == 'fixed':
                    self.assertEqual(outcome['outcome'], 'ok')
                    self.assertEqual(module['professional']['uncovered'], '并发未测')
                    self.assertEqual(module['professional']['summary'], '保存后可以找回这笔账')
                else:
                    self.assertEqual(outcome['outcome'], 'changes')
                    self.assertIn('接口约束第 1 条', module['problems'][0])
                    self.assertIn('缺少', module['problems'][0])
                    self.assertNotIn('professional', module)
