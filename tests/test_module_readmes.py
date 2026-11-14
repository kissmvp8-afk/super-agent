"""Each module directory has a README that names every shipped module in it and covers responsibility, entry points, switches and tests."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
DIRECTORIES = ('super_agent', 'runtimes/heracles', 'runtimes/resource_review', 'tools')
SECTIONS = ('## Responsibility', '## Entry points', '## Switches', '## Tests')


class ModuleReadmeTests(unittest.TestCase):
    def test_every_directory_has_the_four_sections(self):
        for directory in DIRECTORIES:
            text = (ROOT / directory / 'README.md').read_text(encoding='utf-8')
            for section in SECTIONS:
                with self.subTest(directory=directory, section=section):
                    self.assertTrue(any(line.startswith(section) for line in text.splitlines()))

    def test_every_shipped_module_is_named_in_its_readme(self):
        for directory in DIRECTORIES:
            text = (ROOT / directory / 'README.md').read_text(encoding='utf-8')
            for path in sorted((ROOT / directory).glob('*.py')):
                if path.name.startswith('test_'):
                    continue
                with self.subTest(module=directory + '/' + path.name):
                    self.assertIn('`' + path.name + '`', text)


if __name__ == '__main__':
    unittest.main()
