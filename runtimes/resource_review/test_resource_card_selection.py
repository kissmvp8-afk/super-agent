"""The queue driver's card selection against the pinned upstream hub shapes.

Real pinned upstream reducer, store and cardView (Node 24+), written to a real
local SQLite file and read back through the protected reader. The planning side
is the repository's own assembly fixture. Nothing is sent and nothing leaves
the machine.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from super_agent.first_module import PlanningError
from resource_card_selection import exact_card_selector
from tests import test_athena_active_task as active_fixture

ROOT = Path(__file__).resolve().parents[2]


def node_ready():
    if not shutil.which('node'):
        return False
    version = subprocess.run(['node', '--version'], capture_output=True, text=True).stdout
    return int(version.strip().removeprefix('v').split('.')[0]) >= 24


@unittest.skipUnless(node_ready(), 'Node 24+ required for the pinned TypeScript and SQLite fixture')
class UpstreamSelectionTests(unittest.TestCase):
    setUpBase = active_fixture.ActiveTaskTests.setUpBase
    tearDown = active_fixture.ActiveTaskTests.tearDown

    def setUp(self):
        active_fixture.ActiveTaskTests.setUp(self)
        self.controller.prepare()
        self.controller.publish_question()
        self.ask = self.worker.receipts[0][1]['ask'][0]
        self.task = self.a.workbench.intake.get(self.original.command_id).task_id
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.hub_db = Path(self.scratch.name) / 'hub.db'
        self.canonical = []

    def hub(self, *, task=None, delivered=False):
        """Create the hub database with one real ask card; return its state view."""
        command = ['node', str(ROOT / 'tests/upstream_exact_card_fixture.mjs'), str(self.hub_db)]
        if not delivered:
            command.append('--fresh')
        done = subprocess.run(command, input=json.dumps({'ask': self.ask, 'task': task or self.task}),
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        os.chmod(self.hub_db, 0o600)
        proof = json.loads(done.stdout)
        self.assertNotIn('about', proof['fresh']['canonical'])  # the shape that broke the old selector
        self.canonical = [proof['fresh']['canonical']]
        return proof

    def selector(self, **overrides):
        arguments = dict(command_id=self.original.command_id, question_key='os', rule_name='planner',
                         hub_db=self.hub_db, read_state=lambda: {'cards': json.loads(json.dumps(self.canonical))})
        arguments.update(overrides)
        return exact_card_selector(self.a, **arguments)

    def test_real_upstream_card_is_selected_and_about_comes_from_the_projection(self):
        proof = self.hub()
        card = self.selector()()
        self.assertEqual(card['id'], proof['fresh']['raw']['id'])
        self.assertEqual(card['about'], self.ask['about'])
        self.assertEqual(card['version'], 1)

    def test_selected_card_goes_through_the_one_send_path(self):
        self.hub()
        self.controller.next_card = self.selector()
        self.controller.allow_send = True
        from tests.run_control import allow_card_send   # sending is authorized per card (RUN v2)
        allow_card_send(self.a, self.control, self.original.command_id, 'os', [self.original.source])
        self.assertEqual(self.controller.send_one()['status'], 'delivered_and_bound')
        self.assertEqual(len(self.sent), 1)
        with self.assertRaises(PlanningError):
            self.controller.send_one()
        self.assertEqual(len(self.sent), 1)

    def test_card_with_any_delivery_record_is_never_selected(self):
        # Real nextCard gives ref=null, tries=1: not proof that nothing was sent.
        self.hub(delivered=True)
        with self.assertRaises(PlanningError):
            self.selector()()

    def test_card_of_another_task_is_never_selected(self):
        self.hub(task='some-other-task')
        with self.assertRaises(PlanningError):
            self.selector()()

    def test_state_that_disagrees_with_the_hub_projection_is_rejected(self):
        self.hub()
        for field, value in (('title', 'another title'), ('options', ['a', 'b']), ('version', 2)):
            with self.subTest(field=field):
                self.canonical[0][field] = value
                with self.assertRaises(PlanningError):
                    self.selector()()
                self.hub_db.unlink()
                self.hub()

    def test_missing_or_unprotected_hub_database_means_no_card(self):
        with self.assertRaises(PlanningError):
            self.selector(hub_db=Path(self.scratch.name) / 'absent.db')()
        self.hub()
        os.chmod(self.hub_db, 0o644)
        with self.assertRaises(PlanningError):
            self.selector()()

    def test_building_the_selector_does_not_open_the_database(self):
        selector = self.selector(hub_db=Path(self.scratch.name) / 'absent.db')
        self.assertTrue(callable(selector))


if __name__ == '__main__':
    unittest.main()
