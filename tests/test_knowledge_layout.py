"""knowledge/: six categories, each with a schema that matches the code, and customer material as structure only."""
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
KNOWLEDGE = ROOT / 'knowledge'
CATEGORIES = ('rules-decisions', 'mature-modules', 'project-tasks', 'customer-data', 'knowledge-experience', 'open-source-resources')


def schema(name):
    return json.loads((KNOWLEDGE / name / 'schema.json').read_text(encoding='utf-8'))


def errors(value, rule, path='$'):
    """The subset of JSON Schema these files use: type, enum, required, properties, additionalProperties, items, pattern,
    maxLength, minimum, maximum. Returns a list of problems (empty = valid)."""
    found = []
    types = rule.get('type')
    if types is not None:
        names = types if isinstance(types, list) else [types]
        python = {'object': dict, 'array': list, 'string': str, 'integer': int, 'null': type(None), 'boolean': bool}
        if not any(isinstance(value, python[n]) and not (n == 'integer' and isinstance(value, bool)) for n in names):
            return ['%s: type %s expected' % (path, types)]
    if 'enum' in rule and value not in rule['enum']:
        found.append('%s: %r not in %s' % (path, value, rule['enum']))
    if isinstance(value, dict):
        for key in rule.get('required', ()):
            if key not in value:
                found.append('%s: %s missing' % (path, key))
        for key, item in value.items():
            if key in rule.get('properties', {}):
                found += errors(item, rule['properties'][key], path + '.' + key)
            elif rule.get('additionalProperties') is False:
                found.append('%s: %s not allowed' % (path, key))
    if isinstance(value, list) and 'items' in rule:
        for index, item in enumerate(value):
            found += errors(item, rule['items'], '%s[%d]' % (path, index))
    if isinstance(value, str):
        if 'pattern' in rule and not re.search(rule['pattern'], value):
            found.append('%s: does not match %s' % (path, rule['pattern']))
        if len(value) > rule.get('maxLength', len(value)):
            found.append('%s: too long' % path)
    if isinstance(value, int) and not isinstance(value, bool):
        if value < rule.get('minimum', value) or value > rule.get('maximum', value):
            found.append('%s: out of range' % path)
    return found


class LayoutTests(unittest.TestCase):
    def test_six_categories_each_with_a_readme_and_a_schema(self):
        self.assertEqual(sorted(p.name for p in KNOWLEDGE.iterdir() if p.is_dir()), sorted(CATEGORIES))
        for name in CATEGORIES:
            with self.subTest(category=name):
                self.assertTrue((KNOWLEDGE / name / 'README.md').is_file())
                rule = schema(name)
                self.assertEqual(rule['$schema'], 'https://json-schema.org/draft/2020-12/schema')
                self.assertTrue(rule['title'] and rule['description'] and rule['required'])
                self.assertIs(rule['additionalProperties'], False)

    def test_examples_validate_and_wrong_records_do_not(self):
        for name in CATEGORIES:
            if name == 'customer-data':
                continue
            with self.subTest(category=name):
                example = json.loads((KNOWLEDGE / name / 'example.json').read_text(encoding='utf-8'))
                self.assertEqual(errors(example, schema(name)), [])
                self.assertNotEqual(errors(dict(example, unexpected=1), schema(name)), [])
                first = schema(name)['required'][0]
                self.assertNotEqual(errors({k: v for k, v in example.items() if k != first}, schema(name)), [])


class CustomerDataTests(unittest.TestCase):
    def test_structure_only(self):
        directory = KNOWLEDGE / 'customer-data'
        self.assertEqual(sorted(p.name for p in directory.iterdir()), ['.gitignore', 'README.md', 'schema.json'])
        self.assertFalse((directory / 'example.json').exists())
        tracked = subprocess.run(['git', 'ls-files', str(directory)], capture_output=True, text=True, cwd=ROOT).stdout.split()
        self.assertTrue(set(Path(p).name for p in tracked) <= {'.gitignore', 'README.md', 'schema.json'}, tracked)

    def test_the_gitignore_refuses_any_other_file(self):
        lines = [line for line in (KNOWLEDGE / 'customer-data' / '.gitignore').read_text().splitlines() if line and not line.startswith('#')]
        self.assertEqual(lines, ['*', '!.gitignore', '!README.md', '!schema.json'])


class MatchesTheCodeTests(unittest.TestCase):
    """The enums here are the values the code enforces (behavior or SQL CHECK), not a second opinion."""

    def source(self, relative):
        return (ROOT / relative).read_text(encoding='utf-8')

    def check_values(self, relative, column):
        match = re.search(column + r" IN \(([^)]*)\)", self.source(relative))
        return [value.strip().strip("'") for value in match.group(1).split(',')]

    def test_knowledge_store_kinds_and_statuses(self):
        from super_agent.knowledge import AccessContext, KnowledgeStore, Scope
        with tempfile.TemporaryDirectory() as directory:
            store = KnowledgeStore(Path(directory) / 'k.sqlite')
            scope = Scope('project', 'p')
            context = AccessContext('t', 'a', frozenset([scope]))
            try:
                kinds = schema('rules-decisions')['properties']['kind']['enum'] + schema('knowledge-experience')['properties']['kind']['enum']
                statuses = schema('rules-decisions')['properties']['status']['enum']
                for kind in kinds:
                    for status in statuses:
                        store.add(context, scope, kind=kind, title='t', content='c', source='s', status=status)
                for kind, status in (('other', 'draft'), ('rule', 'approved')):
                    with self.assertRaises(ValueError):
                        store.add(context, scope, kind=kind, title='t', content='c', source='s', status=status)
            finally:
                store.close()
        self.assertEqual(statuses, schema('knowledge-experience')['properties']['status']['enum'])

    def test_sql_checked_states(self):
        self.assertEqual(schema('mature-modules')['properties']['maturity']['enum'], self.check_values('super_agent/modules.py', 'maturity'))
        tasks = schema('project-tasks')['properties']
        self.assertEqual(tasks['inbox_state']['enum'], self.check_values('super_agent/command_inbox.py', 'state'))
        self.assertEqual(tasks['intake_state']['enum'], self.check_values('super_agent/first_module.py', 'state'))

    def test_resource_review_statuses(self):
        text = self.source('super_agent/resource_catalog.py')
        decided = re.search(r"decision not in \(([^)]*)\)", text).group(1)
        code = ['pending'] + [value.strip().strip("'") for value in decided.split(',')]
        self.assertEqual(schema('open-source-resources')['properties']['state']['enum'], code)

    def test_customer_attachments_match_the_quarantine(self):
        text = self.source('super_agent/asset_quarantine.py')
        types = re.search(r"media_type not in \{([^}]*)\}", text).group(1)
        self.assertEqual(schema('customer-data')['properties']['attachments']['items']['properties']['media_type']['enum'],
                         [value.strip().strip("'") for value in types.split(',')])
        self.assertIn("CHECK(state='quarantined')", text)


if __name__ == '__main__':
    unittest.main()
