"""具体步骤 (2026-12-15): the request list can carry one line per module, so a floor's steps list each module and /model 模块2 can
name one, before the work starts too (the outline's modules)."""
from pathlib import Path
import tempfile
import unittest

from super_agent.local_work import WorkLedger
from tests.test_local_work import APPROVAL, OUTLINE, T0


class ModuleLinesTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = WorkLedger(Path(self.dir.name) / 'work.sqlite')

    def tearDown(self):
        self.ledger.close()
        self.dir.cleanup()

    def test_modules_are_listed_only_when_asked_for(self):
        self.ledger.start('r1', APPROVAL, OUTLINE, now=T0)
        plain = self.ledger.list_progress(['r1', 'r2'])
        self.assertNotIn('modules', plain['r1'])
        listed = self.ledger.list_progress(['r1', 'r2'], modules=True)
        names = [m['name'] for m in OUTLINE['modules']]
        self.assertEqual(listed['r1']['modules'], [{'index': n, 'name': name, 'state': 'waiting'} for n, name in enumerate(names)])
        self.assertNotIn('modules', listed['r2'], 'a request whose work never started has no module lines here')
        self.assertEqual(listed['r1']['attention'], plain['r1']['attention'], 'the counts are the same either way')


if __name__ == '__main__':
    unittest.main()
