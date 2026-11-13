#!/usr/bin/env python3
"""Run the whole test suite the way CI does, and make skips visible and checked.

Every skipped test is listed with its reason. The run fails when a test fails or errors,
when a test is skipped that ci/expected_skips.json does not list, or when a listed skip
no longer happens (so the list cannot go stale and hide a new gap). Dependencies that are
only optional for a developer, such as Node, cryptography or jsonschema, are installed in
CI, so a missing one shows up here as an unexpected skip rather than as a silent pass.

    python tools/run_ci_tests.py [--expected ci/expected_skips.json] [--start-directory tests]
"""
import argparse
import json
import os
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parent.parent


class Result(unittest.TextTestResult):
    def __init__(self, *arguments, **options):
        super().__init__(*arguments, **options)
        self.skip_records = []

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.skip_records.append({'test': test.id(), 'reason': reason})


def load_expected(path):
    entries = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(entries, list) or any(set(entry) != {'test', 'reason'} for entry in entries):
        raise SystemExit('expected skips must be a list of {"test", "reason"} objects')
    return entries


def compare_skips(skipped, expected):
    """(unexpected, vanished): skips nobody listed, and listed skips that did not happen."""
    seen = {record['test'] for record in skipped}
    listed = {entry['test'] for entry in expected}
    return sorted(seen - listed), sorted(listed - seen)


def summary(result, skipped, unexpected, vanished, expected):
    lines = ['## Test run', '',
             '| ran | passed | failed | errors | skipped |', '| --- | --- | --- | --- | --- |',
             '| %d | %d | %d | %d | %d |' % (result.testsRun,
                                              result.testsRun - len(result.failures) - len(result.errors) - len(skipped),
                                              len(result.failures), len(result.errors), len(skipped)), '']
    reasons = {entry['test']: entry['reason'] for entry in expected}
    if skipped:
        lines += ['### Skipped tests', '']
        for record in sorted(skipped, key=lambda item: item['test']):
            status = 'expected: ' + reasons[record['test']] if record['test'] in reasons else 'UNEXPECTED'
            lines.append('- `%s` - %s (%s)' % (record['test'], record['reason'], status))
        lines.append('')
    for title, names in (('Unexpected skips', unexpected), ('Listed skips that no longer skip (update ci/expected_skips.json)', vanished)):
        if names:
            lines += ['### ' + title, ''] + ['- `%s`' % name for name in names] + ['']
    return '\n'.join(lines)


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--expected', default=str(ROOT / 'ci/expected_skips.json'))
    parser.add_argument('--start-directory', default=str(ROOT / 'tests'))
    options = parser.parse_args(arguments)
    expected = load_expected(options.expected)
    sys.path[:0] = [str(ROOT), str(Path(options.start_directory).resolve())]   # some tests import each other by bare module name
    start = Path(options.start_directory).resolve()
    top = ROOT if ROOT in start.parents or start == ROOT else start
    suite = unittest.defaultTestLoader.discover(str(start), top_level_dir=str(top))
    result = unittest.TextTestRunner(stream=sys.stdout, verbosity=2, resultclass=Result).run(suite)
    skipped = result.skip_records
    unexpected, vanished = compare_skips(skipped, expected)
    text = summary(result, skipped, unexpected, vanished, expected)
    print('\n' + text)
    target = os.environ.get('GITHUB_STEP_SUMMARY')
    if target:
        with open(target, 'a', encoding='utf-8') as stream:
            stream.write(text + '\n')
    if result.testsRun == 0:
        print('no tests were run', file=sys.stderr)
        return 1
    return 0 if result.wasSuccessful() and not unexpected and not vanished else 1


if __name__ == '__main__':
    raise SystemExit(main())
