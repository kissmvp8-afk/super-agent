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
        os.fchmod(descriptor, mode)  # The driver sets umask 077 when imported.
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


class NestedLayoutTests(unittest.TestCase):
    setUp = RuntimeLayoutTests.setUp
    refused = RuntimeLayoutTests.refused
    def test_nested_links_are_rejected_before_any_runtime_write(self):
        root = self.base / 'runtime'
        root.mkdir(mode=0o700)
        outside = self.base / 'outside'
        outside.mkdir()
        for relative in ('state', 'hub', 'fake-sdk', 'resource-reviews',
                         'fake-sdk/sent.jsonl', 'fake-sdk/clicks',
                         'resource-reviews/' + 'a' * 64 + '/planning.db'):
            with self.subTest(path=relative):
                link = root / relative
                link.parent.mkdir(parents=True, exist_ok=True)
                link.symlink_to(outside / 'sentinel')
                try:
                    self.refused(*self.args)
                    self.assertEqual(list(outside.iterdir()), [])
                finally:
                    link.unlink()

    def test_hardlinked_database_and_sidecars_are_rejected(self):
        outside = self.base / 'outside.sqlite'
        outside.write_bytes(b'unchanged')
        for relative in ('catalog.sqlite', 'catalog.sqlite-wal', 'catalog.sqlite-shm',
                         'catalog.sqlite-journal', 'runtime/resource-reviews/x/planning.db'):
            with self.subTest(path=relative):
                link = self.base / relative
                link.parent.mkdir(parents=True, exist_ok=True)
                os.link(outside, link)
                try:
                    self.refused(*self.args)
                    self.assertEqual(outside.read_bytes(), b'unchanged')
                finally:
                    link.unlink()


if __name__ == '__main__':
    unittest.main()
