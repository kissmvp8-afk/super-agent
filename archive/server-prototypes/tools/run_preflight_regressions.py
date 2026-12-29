"""Run repository regressions with stable names and a spawn-safe entry point."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# Historical fixtures import sibling test modules without a package prefix.
sys.path.insert(1, str(ROOT / 'tests'))
FOCUSED = """tests.test_action_preflight tests.test_preflight_entrypoints
 tests.test_github_search tests.test_athena_preflight_entry tests.test_planning_exact_card
 tests.test_hub_card_evidence tests.test_protected_runtime_http
 tests.test_knowledge tests.test_modules""".split()


def flatten(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from flatten(item)
        else:
            yield item


def main():
    if sys.argv[1:] == ['--all']:
        discovered = unittest.defaultTestLoader.discover(str(ROOT / 'tests'), top_level_dir=str(ROOT))
    elif not sys.argv[1:]:
        discovered = unittest.defaultTestLoader.loadTestsFromNames(FOCUSED)
    else:
        raise SystemExit('usage: run_preflight_regressions.py [--all]')
    # The old suites also import a few fixtures as top-level test_* modules.
    unique = {case.id().removeprefix('tests.'): case for case in flatten(discovered)}
    print('UNIQUE_TESTS', len(unique), flush=True)
    result = unittest.TextTestRunner(verbosity=1).run(unittest.TestSuite(unique.values()))
    print('RESULT', {'run': result.testsRun, 'failures': len(result.failures),
                     'errors': len(result.errors), 'skipped': len(result.skipped)}, flush=True)
    return not result.wasSuccessful()


if __name__ == '__main__':
    raise SystemExit(main())
