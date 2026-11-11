"""The example unit stays an example, with the paths and the HOME note it needs."""
import configparser
from pathlib import Path
import unittest

DEPLOY = Path(__file__).resolve().parents[1] / 'deploy'


class ResourceReviewUnitTests(unittest.TestCase):
    def setUp(self):
        self.text = (DEPLOY / 'athena-resource-review.service').read_text(encoding='utf-8')
        self.unit = configparser.ConfigParser(strict=False, interpolation=None)
        self.unit.optionxform = str
        self.unit.read_string(self.text)

    def environment(self):
        values = {}
        for line in self.text.splitlines():
            if line.startswith('Environment='):
                name, _, value = line[len('Environment='):].partition('=')
                values[name] = value
        return values

    def test_python_path_has_the_release_root_and_the_queue_modules(self):
        release = self.unit['Service']['WorkingDirectory']
        self.assertEqual(self.environment()['PYTHONPATH'].split(':'), [release, release + '/runtimes/resource_review'])
        self.assertTrue((DEPLOY.parent / 'runtimes/resource_review/resource_review_supervisor.py').is_file())
        self.assertIn('runtimes/resource_review/resource_review_supervisor.py', self.unit['Service']['ExecStart'])

    def test_home_matches_the_user_and_the_requirement_is_explained(self):
        self.assertEqual((self.unit['Service']['User'], self.environment()['HOME']), ('root', '/root'))
        for phrase in ('agy keeps its login and settings', 'home_missing', "for another user, use that user's home"):
            self.assertIn(phrase, ' '.join(self.text.split()).replace('# ', ''))
        note = (DEPLOY / 'README.md').read_text(encoding='utf-8')
        self.assertIn('It is not always `/root`', note)
        self.assertIn('--agy-timeout SECONDS', note)

    def test_it_is_still_only_an_example_with_the_same_confinement(self):
        self.assertTrue(self.text.startswith('# EXAMPLE ONLY.'))
        service = self.unit['Service']
        self.assertEqual((service['ProtectSystem'], self.unit['Unit']['After']), ('strict', 'athena-hub.service'))
        self.assertEqual(len(service['ReadWritePaths'].split()), 3)


if __name__ == '__main__':
    unittest.main()
