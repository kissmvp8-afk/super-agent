"""Production and rehearsal never mix: what the runtime layout accepts and refuses."""
import argparse
import json
import os
from pathlib import Path
import tempfile
import unittest

import resource_review_runtime as rt


def parse(*arguments):
    parser = argparse.ArgumentParser()
    rt.add_arguments(parser)
    return rt.from_arguments(parser.parse_args(list(arguments)))


class RuntimeLayoutTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.args = ['--rehearsal', '--runtime-root', str(self.base / 'runtime'),
                     '--catalog', str(self.base / 'catalog.sqlite'), '--hub-url', 'http://127.0.0.1:4555']

    def refused(self, *arguments):
        with self.assertRaises(rt.RuntimeConfigError):
            parse(*arguments)

    def test_production_is_the_default_and_takes_only_the_hub_database(self):
        runtime = parse('--hub-db', '/root/workspace/athena-runtime/hub/hub.db')
        self.assertFalse(runtime.rehearsal)
        self.assertEqual((runtime.root, runtime.catalog, runtime.hub_url),
                         (rt.PRODUCTION_ROOT, rt.PRODUCTION_CATALOG, rt.PRODUCTION_HUB_URL))
        self.assertEqual(runtime.state, rt.PRODUCTION_ROOT / 'state')
        self.assertEqual(runtime.reviews, rt.PRODUCTION_ROOT / 'resource-reviews')

    def test_custom_locations_and_rehearsal_switches_are_refused_in_production(self):
        for extra in (['--runtime-root', str(self.base)], ['--catalog', str(self.base / 'c')],
                      ['--hub-url', 'http://127.0.0.1:4555'], ['--listen-seconds', '5'],
                      ['--rehearsal-fault', 'before-marker']):
            with self.subTest(extra=extra):
                self.refused(*extra)

    def test_a_rehearsal_needs_all_three_locations(self):
        for dropped in range(1, 7, 2):
            with self.subTest(dropped=self.args[dropped]):
                self.refused(*(self.args[:dropped] + self.args[dropped + 2:]))

    def test_a_complete_rehearsal_is_accepted_and_forwards_unchanged(self):
        runtime = parse(*self.args, '--listen-seconds', '7', '--rehearsal-fault', 'before-marker', '--hub-db',
                        str(self.base / 'hub.db'))
        self.assertTrue(runtime.rehearsal)
        self.assertEqual((runtime.listen_seconds, runtime.fault, runtime.hub_url), (7, 'before-marker', 'http://127.0.0.1:4555'))
        forwarded = rt.forwarded(runtime)
        self.assertEqual(parse(*forwarded), runtime)

    def test_production_paths_are_refused_even_through_a_symbolic_link(self):
        link = self.base / 'innocent'
        link.symlink_to(rt.PRODUCTION_ROOT)
        for root in (rt.PRODUCTION_ROOT, rt.PRODUCTION_ROOT / 'inside', link, link / 'deeper', Path('/root/workspace'), Path('/')):
            with self.subTest(root=root):
                arguments = list(self.args)
                arguments[2] = str(root)
                self.refused(*arguments)
        arguments = list(self.args)
        arguments[4] = str(rt.PRODUCTION_CATALOG)
        self.refused(*arguments)
        catalog_link = self.base / 'catalog-link.sqlite'
        catalog_link.symlink_to(rt.PRODUCTION_CATALOG)
        arguments[4] = str(catalog_link)
        self.refused(*arguments)
        self.refused(*self.args, '--hub-db', str(rt.PRODUCTION_ROOT / 'hub' / 'hub.db'))

    def test_the_hub_must_be_a_loopback_port_of_its_own(self):
        for url in ('http://127.0.0.1:3350', 'http://127.0.0.1:3350/', 'http://localhost:4555', 'http://10.0.0.1:4555',
                    'https://127.0.0.1:4555', 'http://127.0.0.1', 'http://u:p@127.0.0.1:4555', 'http://127.0.0.1:4555/x',
                    'http://127.0.0.1:4555?q=1', 'ftp://127.0.0.1:4555'):
            with self.subTest(url=url):
                arguments = list(self.args)
                arguments[6] = url
                self.refused(*arguments)

    def test_relative_paths_and_bad_windows_are_refused(self):
        arguments = list(self.args)
        arguments[2] = 'relative/runtime'
        self.refused(*arguments)
        for seconds in ('0', '-1', '841'):
            with self.subTest(seconds=seconds):
                self.refused(*self.args, '--listen-seconds', seconds)


class RehearsalConfigTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / 'runtime'
        (self.root / 'state').mkdir(parents=True, mode=0o700)
        os.chmod(self.root, 0o700)
        self.runtime = rt.Runtime(self.root, self.base / 'c.sqlite', 'http://127.0.0.1:4555', None, True)
        self.config = {'app_id': 'rehearsal-app', 'tenant_key': 'tenant', 'owner_open_id': 'ou_owner', 'chat_id': 'oc_chat',
                       'excluded_cards': [1], 'secret_path': str(self.root / 'state' / 'secret'), 'evidence_namespace': 'ns'}
        self.write('secret', 'rehearsal-secret')
        self.write('config.json', json.dumps(self.config))

    def write(self, name, text, mode=0o600):
        path = self.root / 'state' / name
        if path.exists():
            path.unlink()
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        os.fchmod(descriptor, mode)   # test the requested permissions regardless of the test runner's umask
        with os.fdopen(descriptor, 'w') as stream:
            stream.write(text)

    def refused_with(self, **changes):
        self.write('config.json', json.dumps({**self.config, **changes}))
        with self.assertRaises(rt.RuntimeConfigError):
            rt.load_config(self.runtime)

    def test_valid_configuration_loads(self):
        self.assertEqual(rt.load_config(self.runtime), self.config)

    def test_the_production_application_can_never_be_impersonated(self):
        self.refused_with(app_id=rt.PRODUCTION_APP)

    def test_the_secret_must_live_inside_the_rehearsal_root(self):
        outside = self.base / 'elsewhere'
        outside.write_text('x')
        os.chmod(outside, 0o600)
        self.refused_with(secret_path=str(outside))
        link = self.root / 'state' / 'link'
        link.symlink_to(outside)
        self.refused_with(secret_path=str(link))

    def test_malformed_values_are_refused(self):
        for changes in ({'owner_open_id': 'owner'}, {'excluded_cards': []}, {'excluded_cards': [True]},
                        {'tenant_key': ''}, {'extra': 1}):
            with self.subTest(changes=changes):
                self.refused_with(**changes)

    def test_protected_files_are_required(self):
        self.write('config.json', json.dumps(self.config), mode=0o644)
        with self.assertRaises(rt.RuntimeConfigError):
            rt.load_config(self.runtime)


class ConfinedAccessTests(unittest.TestCase):
    """Runtime.directory / path / open_file / read_protected / open_lock / validate_layout."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / 'root'
        self.root.mkdir(mode=0o700)
        for name in ('state', 'hub', 'resource-reviews'):
            (self.root / name).mkdir(mode=0o700)
        self.outside = self.base / 'outside'
        self.outside.mkdir(mode=0o700)
        self.runtime = rt.Runtime(self.root, self.base / 'c.sqlite', 'http://127.0.0.1:4555', None, True)

    def refused(self, *names, **options):
        with self.assertRaises(rt.RuntimeConfigError):
            self.runtime.directory_fd(*names, **options)

    def test_real_private_directories_are_opened_at_every_depth(self):
        (self.root / 'resource-reviews' / 'a').mkdir(mode=0o700)
        for names in ((), ('state',), ('resource-reviews', 'a')):
            with self.runtime.directory(*names) as descriptor:
                self.assertTrue(os.fstat(descriptor).st_mode)
        self.assertEqual(self.runtime.path('resource-reviews', 'a'), (self.root / 'resource-reviews' / 'a').resolve())

    def test_a_link_at_any_level_is_refused(self):
        (self.root / 'resource-reviews' / 'real').mkdir(mode=0o700)
        (self.root / 'state' / 'via').symlink_to(self.outside)
        (self.root / 'resource-reviews' / 'attempt').symlink_to(self.outside)
        (self.root / 'hub').rmdir()
        (self.root / 'hub').symlink_to(self.outside)
        for names in (('hub',), ('state', 'via'), ('resource-reviews', 'attempt'), ('hub', 'deeper')):
            with self.subTest(names=names):
                self.refused(*names)
                with self.assertRaises(rt.RuntimeConfigError):
                    self.runtime.path(*names)

    def test_the_root_itself_may_not_be_a_link(self):
        alias = self.base / 'alias'
        alias.symlink_to(self.root)
        linked = rt.Runtime(alias, self.runtime.catalog, self.runtime.hub_url, None, True)
        with self.assertRaises(rt.RuntimeConfigError):
            linked.directory_fd('state')
        with self.assertRaises(rt.RuntimeConfigError):
            linked.validate_layout()

    def test_directories_open_to_group_or_others_or_missing_are_refused(self):
        os.chmod(self.root / 'hub', 0o750)
        self.refused('hub')
        os.chmod(self.root / 'hub', 0o700)
        os.chmod(self.root, 0o755)
        self.refused('state')
        os.chmod(self.root, 0o700)
        self.refused('absent')
        self.refused('state', '..')
        self.refused('a/b')
        self.refused('')

    def test_create_makes_private_levels_and_exclusive_refuses_an_existing_one(self):
        created = self.runtime.path('resource-reviews', 'new', create=True, exclusive=True)
        self.assertEqual(os.stat(created).st_mode & 0o777, 0o700)
        self.refused('resource-reviews', 'new', create=True, exclusive=True)
        self.runtime.path('resource-reviews', 'new', create=True)   # not exclusive: fine
        (self.root / 'resource-reviews' / 'planted').symlink_to(self.outside)
        self.refused('resource-reviews', 'planted', create=True, exclusive=True)
        self.assertEqual(list(self.outside.iterdir()), [])

    def test_files_are_never_followed_and_protected_reads_check_mode_and_owner(self):
        good = self.root / 'state' / 'good'
        good.write_text('value')
        os.chmod(good, 0o600)
        self.assertEqual(self.runtime.read_protected(('state',), 'good'), 'value')
        os.chmod(good, 0o644)
        with self.assertRaises(rt.RuntimeConfigError):
            self.runtime.read_protected(('state',), 'good')
        (self.outside / 'secret').write_text('outside')
        os.chmod(self.outside / 'secret', 0o600)
        (self.root / 'state' / 'link').symlink_to(self.outside / 'secret')
        with self.assertRaises(rt.RuntimeConfigError):
            self.runtime.read_protected(('state',), 'link')
        with self.assertRaises(rt.RuntimeConfigError):
            self.runtime.read_protected(('state',), '../hub/x')

    def test_open_lock_creates_inside_and_refuses_outside(self):
        descriptor = self.runtime.open_lock(('state',), 'listener.lock')
        os.close(descriptor)
        self.assertTrue((self.root / 'state' / 'listener.lock').exists())
        (self.root / 'hub').rmdir()
        (self.root / 'hub').symlink_to(self.outside)
        with self.assertRaises(rt.RuntimeConfigError):
            self.runtime.open_lock(('hub',), 'x.lock')
        self.assertEqual(list(self.outside.iterdir()), [])

    def test_validate_layout_checks_every_standing_directory(self):
        self.runtime.validate_layout()
        for name in ('state', 'hub', 'resource-reviews', 'fake-sdk'):
            with self.subTest(name=name):
                link = self.root / name
                saved = None
                if link.exists():
                    saved = self.base / (name + '.saved')
                    link.rename(saved)
                link.symlink_to(self.outside)
                with self.assertRaises(rt.RuntimeConfigError):
                    self.runtime.validate_layout()
                link.unlink()
                if saved:
                    saved.rename(link)
        self.runtime.validate_layout()

    def test_a_held_descriptor_keeps_pointing_at_the_validated_directory(self):
        # Once validated and opened, replacing the name by a link cannot redirect the writes.
        import resource_review_commit as commit
        (self.root / 'resource-reviews' / 'a').mkdir(mode=0o700)
        with self.runtime.directory('resource-reviews', 'a') as handle:
            (self.root / 'resource-reviews' / 'a').rename(self.root / 'resource-reviews' / 'moved')
            (self.root / 'resource-reviews' / 'a').symlink_to(self.outside)
            commit.publish_marker(self.root / 'resource-reviews' / 'a', 'marker.json', {'x': 1}, directory_fd=handle)
        self.assertEqual(list(self.outside.iterdir()), [])
        self.assertEqual((self.root / 'resource-reviews' / 'moved' / 'marker.json').exists(), True)

    def test_production_keeps_plain_paths_and_runs_no_confinement(self):
        production = rt.Runtime(rt.PRODUCTION_ROOT, rt.PRODUCTION_CATALOG, rt.PRODUCTION_HUB_URL, None, False)
        production.validate_layout()   # nothing to validate, and nothing touched
        self.assertEqual(production.path('resource-reviews', 'a'), rt.PRODUCTION_ROOT / 'resource-reviews' / 'a')


if __name__ == '__main__':
    unittest.main()
