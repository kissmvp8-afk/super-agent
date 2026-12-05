"""Check feature-map navigation and the existing per-directory module inventories."""
from pathlib import Path
import re
import unittest
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
DIRECTORIES = ('super_agent', 'runtimes/heracles', 'runtimes/resource_review', 'tools')
SECTIONS = ('## Responsibility', '## Entry points', '## Switches', '## Tests')


def local_links(page):
    """The code map uses inline Markdown links with repo-relative destinations."""
    targets = set()
    for href in re.findall(r'\]\(([^\s()]+)\)', page.read_text(encoding='utf-8')):
        url = urlsplit(href)
        if url.path and not (url.scheme or url.netloc):
            targets.add((page.parent / unquote(url.path)).resolve())
    return targets


class ModuleReadmeTests(unittest.TestCase):
    def test_feature_guides_are_reachable_from_the_root_map(self):
        modules = ROOT / 'docs' / 'modules'
        guides = {folder / 'agent.md' for folder in modules.iterdir() if folder.is_dir()}
        indexed = {path for path in local_links(ROOT / 'README.md')
                   if path.name == 'agent.md' and path.is_relative_to(modules)}
        self.assertTrue(guides)
        self.assertEqual(guides, indexed)
        for guide in guides:
            with self.subTest(guide=guide):
                self.assertTrue(guide.is_file())

    def test_feature_links_resolve_and_cover_electron_main_process_modules(self):
        linked = set()
        for guide in (ROOT / 'docs' / 'modules').glob('*/agent.md'):
            for target in local_links(guide):
                with self.subTest(guide=guide.parent.name, target=target):
                    self.assertTrue(target.is_relative_to(ROOT) and target.exists())
                linked.add(target)
        main_process = set((ROOT / 'desktop' / 'src').glob('*.js'))
        missing = sorted(path.name for path in main_process - linked)
        self.assertEqual(missing, [], 'Add missing main-process files to their feature guides')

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
