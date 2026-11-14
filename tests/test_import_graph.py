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

    def test_the_check_passes_on_the_repository(self):
        self.assertEqual(import_graph.unreviewed(import_graph.report()), [])
        self.assertEqual(import_graph.main(['--check']), 0)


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

    def test_a_dotted_import_runs_every_parent_package_init(self):
        root = self.repository(**{
            'tools/helpers/__init__.py': 'from runtimes.resource_review import rehearsal_support\n',
            'tools/helpers/deep/__init__.py': '',
            'tools/helpers/deep/util.py': 'X = 1\n',
            'tools/run_plain.py': 'import helpers.deep.util\n',
            'tools/run_from.py': 'from helpers.deep.util import X\n',
            'tools/run_package.py': 'from helpers.deep import util\n'})
        reached = self.reached(root)
        for program in ('tools/run_plain.py', 'tools/run_from.py', 'tools/run_package.py'):
            self.assertIn(program, reached)
        graph, _, _, _ = import_graph.build(root)
        self.assertEqual(graph['tools/run_plain.py'], ['tools/helpers/__init__.py', 'tools/helpers/deep/__init__.py',
                                                       'tools/helpers/deep/util.py'])

    def test_a_dotted_import_of_a_test_module_reaches_its_package_init(self):
        root = self.repository(**{'super_agent/thing.py': 'import tests.run_control\n'})
        found = import_graph.report(root)['test_only_reached']
        self.assertEqual(sorted(f['reaches'] for f in found), ['tests/__init__.py', 'tests/run_control.py'])

    def test_a_missing_last_module_still_runs_the_parent_packages(self):
        root = self.repository(**{
            'tools/helpers/__init__.py': 'from runtimes.resource_review import rehearsal_support\n',
            'tools/run_missing.py': 'import helpers.missing\n',
            'tools/run_missing_from.py': 'from helpers.missing import X\n',
            'tools/run_deeper.py': 'import helpers.deeper.missing\n'})
        reached = self.reached(root)
        for program in ('tools/run_missing.py', 'tools/run_missing_from.py', 'tools/run_deeper.py'):
            self.assertIn(program, reached)
        graph, _, _, _ = import_graph.build(root)
        self.assertEqual(graph['tools/run_missing.py'], ['tools/helpers/__init__.py'])

    def test_a_missing_module_under_a_test_package_reaches_its_init(self):
        root = self.repository(**{'super_agent/thing.py': 'import tests.missing\n'})
        found = import_graph.report(root)['test_only_reached']
        self.assertEqual([(f['entry'], f['reaches']) for f in found], [('super_agent/thing.py', 'tests/__init__.py')])

    def test_a_name_that_is_not_in_the_repository_adds_no_edge(self):
        root = self.repository(**{'tools/run_other.py': 'import notthere.sub\nimport json.decoder\n'})
        graph, _, _, _ = import_graph.build(root)
        self.assertEqual(graph['tools/run_other.py'], [])

    def test_a_clean_tree_reaches_nothing(self):
        root = self.repository(**{'runtimes/resource_review/driver.py': 'import json\n'})
        self.assertEqual(import_graph.report(root)['test_only_reached'], [])


class DynamicImportTests(unittest.TestCase):
    """Every way of naming a loader is a site; --check fails unless the exact site (file, function, callee, target) is reviewed."""

    def sites(self, text, name='tools/load.py'):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for path, content in {'super_agent/__init__.py': '', 'runtimes/resource_review/rehearsal_support.py': 'X = 1\n',
                                  name: textwrap.dedent(text)}.items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(content)
            result = import_graph.report(root)
            return result, import_graph.unreviewed(result)

    def test_every_alias_form_is_found_and_fails_the_check(self):
        forms = {
            'plain': "import importlib\nimportlib.import_module('x')\n",
            'function alias': "from importlib import import_module as load\nload('x')\n",
            'module alias': "import importlib as il\nil.import_module('x')\n",
            'assigned': "import importlib\nloader = importlib.import_module\nother = loader\nother('x')\n",
            'getattr constant': "import importlib\ngetattr(importlib, 'import_module')('x')\n",
            'getattr computed': "import importlib\nname = 'import_module'\ngetattr(importlib, name)('x')\n",
            'builtin': "__import__('x')\n",
            'builtins alias': "from builtins import __import__ as imp\nimp('x')\n",
            'runpy': "import runpy\nrunpy.run_path('somewhere.py')\n",
            'runpy alias': "from runpy import run_module as rm\nrm('x')\n",
            'spec': "import importlib.util\nimportlib.util.spec_from_file_location('x', '/tmp/x.py')\n",
            'util alias': "from importlib import util as u\nu.spec_from_file_location('x', '/tmp/x.py')\n",
            'inside a function': "def later():\n    from importlib import import_module\n    return import_module('x')\n",
            'annotated assignment': "import importlib\nload: object = importlib.import_module\nload('x')\n",
            'annotated assignment, chained': "import importlib\nload: object = importlib.import_module\nother: object = load\nother('x')\n",
            'walrus': "import importlib\nif (load := importlib.import_module):\n    load('x')\n",
            'tuple assignment': "import importlib\nload, other = importlib.import_module, 5\nload('x')\n",
            'class attribute': "import importlib\nclass A:\n    load = importlib.import_module\n    def go(self):\n        return self.load('x')\n",
        }
        for name, text in forms.items():
            with self.subTest(form=name):
                result, problems = self.sites(text)
                self.assertEqual(len(result['dynamic_imports'].get('tools/load.py', [])), 1, result['dynamic_imports'])
                # one site, and it is the CALL (an alias that is not understood would leave only a reference to the loader)
                self.assertEqual([site['kind'] for site in result['dynamic_imports']['tools/load.py']], ['call'])
                self.assertEqual([p['problem'] for p in problems], ['dynamic_import_unreviewed'])

    def test_a_loader_used_as_a_value_is_a_site_too(self):
        forms = {
            'passed to map': "import importlib\nlist(map(importlib.import_module, ['x']))\n",
            'stored in a list': "import importlib\nhandlers = [importlib.import_module]\n",
            'stored in a dict': "from importlib import import_module\nhandlers = {'a': import_module}\n",
            'returned': "import importlib\ndef pick():\n    return importlib.import_module\n",
            'default argument': "import importlib\ndef go(load=importlib.import_module):\n    return load('x')\n",
            'builtin as a value': "handlers = (__import__,)\n",
        }
        for name, text in forms.items():
            with self.subTest(form=name):
                result, problems = self.sites(text)
                kinds = [site['kind'] for site in result['dynamic_imports'].get('tools/load.py', [])]
                self.assertIn('reference', kinds, result['dynamic_imports'])
                self.assertTrue(problems)
        # binding a loader to a name is not a site by itself; the calls of that name are
        result, _ = self.sites("import importlib\nload = importlib.import_module\nload('x')\n")
        self.assertEqual([site['kind'] for site in result['dynamic_imports']['tools/load.py']], ['call'])

    def test_the_target_of_spec_from_file_location_is_its_location(self):
        cases = {
            "import importlib.util\nimportlib.util.spec_from_file_location('name', '/tmp/where.py')\n": "'/tmp/where.py'",
            "import importlib.util\nimportlib.util.spec_from_file_location('name', location=place)\n": 'place',
            "import importlib.util\nimportlib.util.spec_from_file_location(name='n', location=place)\n": 'place',
            "import importlib.util as u\nspec = u.spec_from_file_location\nspec('name', where)\n": 'where',
            "import runpy\nrunpy.run_path('/tmp/a.py')\n": "'/tmp/a.py'",
            "import runpy\nrunpy.run_module(mod_name='pkg.mod')\n": "'pkg.mod'",
            "import importlib\nimportlib.import_module(name='pkg')\n": "'pkg'",
        }
        for text, target in cases.items():
            with self.subTest(text=text.splitlines()[-1]):
                result, _ = self.sites(text)
                (site,) = result['dynamic_imports']['tools/load.py']
                self.assertEqual(site['target'], target)

    def test_the_same_reviewed_call_twice_in_one_function_is_not_reviewed_twice(self):
        reviewed = ('tools/load.py', 'Loader.cipher', 'import_module', "'vendor.cipher'")
        original = import_graph.REVIEWED_DYNAMIC
        import_graph.REVIEWED_DYNAMIC = {reviewed: 1}
        try:
            base = ("from importlib import import_module\nclass Loader:\n    def cipher(self):\n"
                    "        first = import_module('vendor.cipher')\n%s        return first\n")
            self.assertEqual(self.sites(base % '')[1], [])
            result, problems = self.sites(base % "        second = import_module('vendor.cipher')\n")
            self.assertEqual([site['reviewed'] for site in result['dynamic_imports']['tools/load.py']], [True, False])
            self.assertEqual(len(problems), 1)
            import_graph.REVIEWED_DYNAMIC = {reviewed: 2}   # two reviewed calls are exactly two
            self.assertEqual(self.sites(base % "        second = import_module('vendor.cipher')\n")[1], [])
            self.assertEqual(len(self.sites(base % ("        second = import_module('vendor.cipher')\n"
                                                    "        third = import_module('vendor.cipher')\n"))[1]), 1)
        finally:
            import_graph.REVIEWED_DYNAMIC = original

    def test_an_unrelated_getattr_is_not_a_loader(self):
        result, problems = self.sites("class A:\n    def go(self, method):\n        return getattr(self, method)()\n")
        self.assertEqual((result['dynamic_imports'], problems), ({}, []))

    def test_the_review_is_exact_to_function_callee_and_target(self):
        reviewed = ('tools/load.py', 'Loader.cipher', 'import_module', "'vendor.cipher'")
        original = import_graph.REVIEWED_DYNAMIC
        import_graph.REVIEWED_DYNAMIC = {reviewed: 1}
        try:
            base = "from importlib import import_module\nclass Loader:\n    def cipher(self):\n        return import_module(%s)\n"
            self.assertEqual(self.sites(base % "'vendor.cipher'")[1], [])
            for name, text in {
                'other target': base % "'vendor.other'",
                'computed target': base % "self.name",
                'other function': base.replace('def cipher', 'def other') % "'vendor.cipher'",
                'other callee': base.replace('import_module(', '__import__(') % "'vendor.cipher'",
                'a second site': base % "'vendor.cipher'" + "import_module('vendor.cipher')\n",
            }.items():
                with self.subTest(case=name):
                    self.assertEqual([p['problem'] for p in self.sites(text)[1]], ['dynamic_import_unreviewed'])
        finally:
            import_graph.REVIEWED_DYNAMIC = original

    def test_a_constant_dynamic_target_in_the_repository_is_an_edge(self):
        result, _ = self.sites("import importlib\nimportlib.import_module('rehearsal_support')\n",
                               name='runtimes/resource_review/driver.py')
        self.assertEqual(result['rehearsal_support_reachable_from'], ['runtimes/resource_review/driver.py'])


if __name__ == '__main__':
    unittest.main()
