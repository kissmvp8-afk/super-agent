"""tools/import_graph.py: can the rehearsal harness (or any test module) be reached from shipped code? (docs/import-graph.md)"""
from pathlib import Path
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import import_graph   # noqa: E402


class RepositoryTests(unittest.TestCase):
    def test_the_rehearsal_harness_is_reachable_from_no_shipped_file(self):
        result = import_graph.report()
        self.assertEqual(result['rehearsal_support_reachable_from'], [])
        self.assertGreater(result['shipped_files'], 90)   # the scan saw the code base, not an empty tree

    def test_the_only_test_modules_reached_are_the_reviewed_ones(self):
        result = import_graph.report()
        reached = {(f['chain'][0], f['reaches']) for f in result['test_only_reached']}
        self.assertEqual(reached, import_graph.REVIEWED)

    def test_the_supervisor_reaches_the_driver_it_starts_by_path(self):
        graph, _, _, _ = import_graph.build()
        self.assertIn('runtimes/resource_review/resource_queue_card_review.py',
                      import_graph.reachable(graph, 'runtimes/resource_review/resource_review_supervisor.py'))

    def test_dynamic_imports_are_listed_for_review(self):
        self.assertEqual(sorted(import_graph.report()['dynamic_imports']), ['super_agent/lark_sdk_decryptor.py'])


class DetectsEveryKindOfPathTests(unittest.TestCase):
    """A synthetic repository: each way of reaching the harness is reported (the check is not vacuous)."""

    def repository(self, **files):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        base = {'super_agent/__init__.py': '', 'runtimes/resource_review/rehearsal_support.py': 'X = 1\n',
                'tests/__init__.py': '', 'tests/run_control.py': 'Y = 1\n'}
        for name, text in {**base, **files}.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(textwrap.dedent(text))
        return root

    def reached(self, root):
        return import_graph.report(root)['rehearsal_support_reachable_from']

    def test_a_sibling_import_in_the_runtime_directory(self):
        root = self.repository(**{'runtimes/resource_review/driver.py': 'import rehearsal_support\n'})
        self.assertEqual(self.reached(root), ['runtimes/resource_review/driver.py'])

    def test_a_lazy_import_inside_a_function_through_another_module(self):
        root = self.repository(**{
            'runtimes/resource_review/driver.py': 'import helper\n',
            'runtimes/resource_review/helper.py': 'def later():\n    from rehearsal_support import X\n    return X\n'})
        self.assertEqual(self.reached(root), ['runtimes/resource_review/driver.py', 'runtimes/resource_review/helper.py'])

    def test_a_program_started_by_path(self):
        root = self.repository(**{'tools/start.py': "import subprocess\nsubprocess.run(['python', 'runtimes/resource_review/rehearsal_support.py'])\n"})
        self.assertEqual(self.reached(root), ['tools/start.py'])

    def test_a_package_relative_import_of_a_test_module(self):
        root = self.repository(**{'super_agent/thing.py': 'from tests import run_control\n'})
        found = import_graph.report(root)['test_only_reached']
        self.assertEqual([(f['entry'], f['reaches'], f['reviewed']) for f in found],
                         [('super_agent/thing.py', 'tests/__init__.py', False), ('super_agent/thing.py', 'tests/run_control.py', False)])

    def test_a_clean_tree_reaches_nothing(self):
        root = self.repository(**{'runtimes/resource_review/driver.py': 'import json\n'})
        self.assertEqual(import_graph.report(root)['test_only_reached'], [])


if __name__ == '__main__':
    unittest.main()
