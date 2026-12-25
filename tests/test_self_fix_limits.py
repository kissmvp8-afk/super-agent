"""What an AI wrote too long or partly wrong is made to fit instead of voiding the whole outline or check (2026-12-25)."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from super_agent import local_planner, professional
from super_agent.local_work import WorkLedger
from super_agent.outline_plans import CONTRACT_TEXT, OutlineError, fingerprint
from tests.test_local_work import APPROVAL, COMMIT, OUTLINE, result, review


def parse(outline, **more):
    return local_planner.parse_outline(local_planner.OUTLINE_START + json.dumps(outline) + local_planner.OUTLINE_END, prospective=True, **more)


class SelfFixTests(unittest.TestCase):
    def setUp(self):
        self.outline = copy.deepcopy(OUTLINE)

    def contracts(self, *items):
        self.outline['contracts'] = [{'name': n, 'owner': 'ledger-entry', 'users': ['monthly-total'], 'text': t} for n, t in items]
        return [c['name'] for c in parse(self.outline).get('contracts', [])]

    def test_one_agreement_that_cannot_be_used_does_not_void_the_outline(self):
        self.assertEqual(self.contracts(('短', 'saveEntry(date)'), ('长', '字' * 2000), ('太长', '字' * (CONTRACT_TEXT + 1))), ['短', '长'])
        self.outline['contracts'] = [{'name': '缺内容'}, 7]
        self.assertFalse(parse(self.outline).get('contracts'))

    def test_professional_decisions_of_an_ai_are_made_to_fit_without_losing_one(self):
        lines = ['决定%d。' % n for n in range(30)]
        long = '；'.join('约束%d' % n for n in range(400))
        plan = professional.sections({'architecture': '\n'.join(lines), 'interfaces': long, 'data': 'id', 'stack': 'SQLite'}, OutlineError, planner=True)
        rows = plan['architecture']['text'].splitlines()
        self.assertEqual(len(rows), 12)
        self.assertTrue(all(line in plan['architecture']['text'] for line in lines))
        self.assertTrue(all('约束%d' % n in plan['interfaces']['text'] for n in range(400)))
        again = professional.sections(plan, OutlineError)   # stored and read back under the ordinary rules
        self.assertEqual(again, plan)
        with self.assertRaisesRegex(OutlineError, '现在 6001 字，最多 6000 字'):
            professional.entry('字' * 6001, 'user', '架构', OutlineError)

    def test_a_long_professional_report_is_cut_not_counted_as_missing(self):
        outline = {**self.outline, 'professional': {}}
        report = {k: '改' * 5000 for k in ('added', 'changed', 'removed', 'covered', 'uncovered')}
        problems, kept = professional.review({'constraints': [], 'report': report}, outline, 0)
        self.assertEqual((problems, len(kept['added'])), ([], 1200))
        problems, kept = professional.review({'constraints': [], 'report': {**report, 'covered': ' '}}, outline, 0)
        self.assertTrue(problems and kept is None)

    def test_the_checkers_report_is_looked_at_without_recording_anything(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger = WorkLedger(Path(tmp) / 'work.sqlite')
            self.addCleanup(ledger.close)
            ledger.start('r', APPROVAL, OUTLINE)
            write = ledger.next('r', '记账')
            self.assertIsNone(ledger.report_problem('r', write['step'], 'x'))
            ledger.finish('r', write['step'], 'ok', output=result(), commit=COMMIT)
            check = ledger.next('r', '记账')
            self.assertIn('逐条判断', ledger.report_problem('r', check['step'], review(results=())))
            self.assertIsNone(ledger.report_problem('r', check['step'], review()))
            self.assertEqual(ledger.finish('r', check['step'], 'ok', output=review())['outcome'], 'ok')
            self.assertIsNone(ledger.report_problem('r', check['step'], 'x'))


if __name__ == '__main__':
    unittest.main()
