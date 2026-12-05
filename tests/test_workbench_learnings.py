"""Tests for backend market-learning additions: fast-lane outline, zero-token preflight gate, stagnation reflection, arena adopt, and unapplied."""
import json
from pathlib import Path
import tempfile
import unittest

from super_agent.local_backend import handle
from super_agent.local_channel import LocalChannel
from super_agent.local_work import RESULT_END, RESULT_START, REVIEW_END, REVIEW_START, STAGNANT_HINT, WorkLedger


AGENTS = [
    {'id': 'claude', 'name': 'Claude', 'strengths': '写代码', 'models': [{'model': 'sonnet', 'label': 'Sonnet'}]},
    {'id': 'codex', 'name': 'Codex', 'strengths': '检查', 'models': [{'model': None, 'label': '默认'}]},
]
COMMIT_A = 'a' * 40
COMMIT_B = 'b' * 40
COMMIT_C = 'c' * 40


def _result(summary='做完了'):
    return f'{RESULT_START}\n{json.dumps({"summary": summary, "how_to_try": "打开看", "parts": []}, ensure_ascii=False)}\n{RESULT_END}'


def _review(verdict='ok', problems=None):
    return f'{REVIEW_START}\n{json.dumps({"verdict": verdict, "problems": problems or [], "criteria": [{"index": 1, "result": "pass" if verdict == "ok" else "fail", "evidence": "检查结果"}, {"index": 2, "result": "pass", "evidence": "界面试跑"}]}, ensure_ascii=False)}\n{REVIEW_END}'


class WorkbenchLearningsBackendTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.project = self.root / 'proj'
        self.project.mkdir()
        self.channel = LocalChannel(self.root / 'data')

    def tearDown(self):
        self._tmp.cleanup()

    def _call(self, method, **params):
        reply = handle(self.channel, {'id': 1, 'method': method, 'params': {'folder': str(self.project), **params}})
        self.assertNotIn('error', reply, reply)
        return reply['result']

    def test_fast_outline_gate_stagnation_adopt_and_unapplied(self):
        req = self._call('request.submit', text='把首页按钮改成圆角蓝色')
        fast = self._call('outline.fast', request=req['id'], agents=AGENTS,
                          write={'provider': 'claude', 'model': 'sonnet'},
                          review={'provider': 'codex', 'model': None})
        self.assertEqual(fast['version'], 1)
        self.assertEqual(len(fast['outline']['modules']), 1)
        self.assertEqual(fast['outline']['modules'][0]['dispatch']['write']['provider'], 'claude')
        self.assertEqual(fast['outline']['modules'][0]['dispatch']['review']['provider'], 'codex')

        self._call('outline.approve', request=req['id'], version=fast['version'], digest=fast['digest'])
        self._call('work.start', request=req['id'], scope='request')

        # Step 1: write rejected by zero-token preflight gate -> goes back to write without entering review
        step1 = self._call('work.next', request=req['id'])
        self.assertEqual(step1['action'], 'write')
        res1 = self._call('work.finish', request=req['id'], step=step1['step'], outcome='ok',
                          output=_result(), commit=COMMIT_A, files=['index.html'],
                          gate_problems=['脚本 app.js 有语法错误'])
        self.assertEqual(res1['outcome'], 'changes')
        self.assertIn('自动体检未通过', res1['summary'])

        # Step 2: same gate error repeats -> next write prompt injects STAGNANT_HINT
        step2 = self._call('work.next', request=req['id'])
        self.assertEqual(step2['action'], 'write')
        self.assertNotIn(STAGNANT_HINT, step2['prompt'])
        self._call('work.finish', request=req['id'], step=step2['step'], outcome='ok',
                   output=_result(), commit=COMMIT_B, files=['index.html'],
                   gate_problems=['脚本 app.js 有语法错误'])

        step3 = self._call('work.next', request=req['id'])
        self.assertEqual(step3['action'], 'write')
        self.assertIn(STAGNANT_HINT, step3['prompt'])

        # Step 3 passes gate with verifiable evidence -> review prompt receives evidence
        self._call('work.finish', request=req['id'], step=step3['step'], outcome='ok',
                   output=_result(), commit=COMMIT_C, files=['index.html'],
                   gate_evidence='基础语法检查通过；网页已自动离屏打开试跑，无控制台报错')

        rev = self._call('work.next', request=req['id'])
        self.assertEqual(rev['action'], 'review')
        self.assertIn('自动体检与试跑证据', rev['prompt'])
        self.assertIn('无控制台报错', rev['prompt'])
        self._call('work.finish', request=req['id'], step=rev['step'], outcome='ok', output=_review('ok'))

        # Best-of-N arena: while the user has not accepted yet, another version can be adopted; it goes back to the checker
        prompt_info = self._call('work.prompt', request=req['id'], module=0)
        self.assertIn('把首页按钮改成圆角蓝色', prompt_info['prompt'])
        own = handle(self.channel, {'id': 1, 'method': 'work.adopt', 'params': {'folder': str(self.project), 'request': req['id'], 'module': 0,
                                                                                 'commit': COMMIT_B, 'provider': 'codex'}})
        self.assertIn('不能检查自己', own['error']['message'], 'the checker never checks a version it wrote')
        adopted = self._call('work.adopt', request=req['id'], module=0, commit=COMMIT_B, provider='gemini',
                             summary='方案 B 样式更清晰', files=['index.html'], gate_evidence='自动体检通过')
        self.assertEqual(adopted['modules'][0]['state'], 'reviewing')
        self.assertEqual(adopted['modules'][0]['commit'], COMMIT_B)
        rev = self._call('work.next', request=req['id'])
        self.assertEqual((rev['action'], rev['provider'], rev['commit']), ('review', 'codex', COMMIT_B))
        self._call('work.finish', request=req['id'], step=rev['step'], outcome='ok', output=_review('ok'))

        # User accepts screenshot criterion -> merges -> applied -> unapplied (rollback)
        self._call('work.decide', request=req['id'], module=0, criterion=2, passed=True)
        merge = self._call('work.next', request=req['id'])
        self.assertEqual(merge['action'], 'merge')
        self._call('work.merged', request=req['id'], module=0, commit=COMMIT_C)
        done = self._call('work.next', request=req['id'])
        self.assertEqual(done['action'], 'finished')

        applied = self._call('work.applied', request=req['id'], files=['index.html'])
        self.assertTrue(applied['applied'])
        unapplied = self._call('work.unapplied', request=req['id'])
        self.assertFalse(unapplied['applied'])

        # a delivered module is not swapped for another version
        late = handle(self.channel, {'id': 1, 'method': 'work.adopt', 'params': {'folder': str(self.project), 'request': req['id'], 'module': 0,
                                                                                  'commit': COMMIT_A, 'provider': 'gemini'}})
        self.assertIn('不能换方案', late['error']['message'])

    def test_review_suggestions_dynamic_adopt_and_gate_budget(self):
        req = self._call('request.submit', text='把设置页文案对齐')
        fast = self._call('outline.fast', request=req['id'], agents=AGENTS,
                          write={'provider': 'claude', 'model': 'sonnet'},
                          review={'provider': 'codex', 'model': None})
        self._call('outline.approve', request=req['id'], version=fast['version'], digest=fast['digest'])
        self._call('work.start', request=req['id'], scope='request')

        # Two deterministic gate bounces should not prematurely trigger rescue on round 3
        for commit in (COMMIT_A, COMMIT_B):
            step = self._call('work.next', request=req['id'])
            self._call('work.finish', request=req['id'], step=step['step'], outcome='ok',
                       output=_result(), commit=commit, files=['index.html'], gate_problems=['语法检查未通过'])
        step3 = self._call('work.next', request=req['id'])
        self.assertEqual(step3['provider'], 'claude', 'gate bounces should not burn rescue budget prematurely')
        self._call('work.finish', request=req['id'], step=step3['step'], outcome='ok',
                   output=_result(), commit=COMMIT_C, files=['index.html'])

        # Review with verdict=ok + non-blocking suggestions passes without triggering RECHECK
        rev = self._call('work.next', request=req['id'])
        review_with_suggestions = (
            f'{REVIEW_START}\n'
            + json.dumps({
                'verdict': 'ok',
                'problems': [],
                'suggestions': ['可以把颜色常量抽到顶部'],
                'criteria': [
                    {'index': 1, 'result': 'pass', 'evidence': '检查通过'},
                    {'index': 2, 'result': 'pass', 'evidence': '界面正常'},
                ],
            }, ensure_ascii=False)
            + f'\n{REVIEW_END}'
        )
        done = self._call('work.finish', request=req['id'], step=rev['step'], outcome='ok', output=review_with_suggestions)
        self.assertEqual(done['outcome'], 'ok')
        self.assertIn('可以把颜色常量抽到顶部', done['summary'])

        # Arena adopt of the original reviewer's candidate succeeds when helpers provides another reviewer
        adopted = self._call('work.adopt', request=req['id'], module=0, commit=COMMIT_B, provider='codex',
                             summary='Codex 版本更简洁', files=['index.html'],
                             helpers=[{'provider': 'claude', 'model': 'sonnet'}, {'provider': 'codex', 'model': None}])
        self.assertEqual(adopted['modules'][0]['state'], 'reviewing')
        rev2 = self._call('work.next', request=req['id'])
        self.assertEqual((rev2['action'], rev2['provider'], rev2['commit']), ('review', 'claude', COMMIT_B))


if __name__ == '__main__':
    unittest.main()
