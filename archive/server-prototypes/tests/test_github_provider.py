"""Isolated mock contract tests. No live GitHub or credentials used."""
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler

from super_agent.github_provider import GitHubRepositoryProvider, _NoRedirect
from super_agent.repositories import RepositoryError, RepositoryRegistry


TOKEN = 'test-only-not-a-credential'


def repo(**changes):
    result = {'id': 12, 'owner': {'login': 'Alice'}, 'name': 'Demo',
              'private': True, 'html_url': 'https://github.com/Alice/Demo'}
    result.update(changes)
    return result


class Response(io.BytesIO):
    def __init__(self, status, data):
        super().__init__(data if isinstance(data, bytes) else json.dumps(data).encode())
        self.status = status


class Transport:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []

    def open(self, request, *, timeout):
        self.requests.append((request, timeout))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return Response(*response)


class GitHubProviderTests(unittest.TestCase):
    def provider(self, *responses):
        transport = Transport(*responses)
        return GitHubRepositoryProvider(TOKEN, enabled=True, opener=transport), transport

    def test_disabled_by_default(self):
        transport = Transport()
        provider = GitHubRepositoryProvider(TOKEN, opener=transport)
        with self.assertRaises(RepositoryError):
            provider.lookup('alice', 'demo')
        self.assertEqual(transport.requests, [])

    def test_missing_token_cannot_enable(self):
        with self.assertRaises(RepositoryError):
            GitHubRepositoryProvider(enabled=True)

    def test_invalid_configuration(self):
        for token in ['', 'token\nheader', 'token secret', 123]:
            with self.subTest(token=token), self.assertRaises(RepositoryError):
                GitHubRepositoryProvider(token)
        for timeout in [0, -1, 61, float('nan'), float('inf'), True, '10']:
            with self.subTest(timeout=timeout), self.assertRaises(RepositoryError):
                GitHubRepositoryProvider(TOKEN, timeout=timeout)
        with self.assertRaises(RepositoryError):
            GitHubRepositoryProvider(TOKEN, enabled=1)

    def test_default_transport_disables_proxy_and_redirect(self):
        with patch('super_agent.github_provider.build_opener') as build:
            GitHubRepositoryProvider(TOKEN)
        proxy, redirect = build.call_args.args
        self.assertIsInstance(proxy, ProxyHandler)
        self.assertEqual(proxy.proxies, {})
        self.assertIsInstance(redirect, _NoRedirect)
        self.assertIsNone(redirect.redirect_request(None, None, 302, '', {},
                                                    'https://attacker.test'))

    def test_creation_only_accepts_201_and_explicit_private_empty(self):
        provider, transport = self.provider((200, {'login': 'Alice'}),
                                             (404, {}), (201, repo()))
        receipt = provider.create_private('ALICE', 'Demo', 'op-1')
        self.assertEqual(receipt.operation_id, 'op-1')
        self.assertEqual(receipt.repository.repository_id, '12')
        self.assertEqual(receipt.repository.url, 'https://github.com/alice/demo')
        self.assertIs(receipt.repository.private, True)
        self.assertEqual([r.full_url for r, _ in transport.requests], [
            'https://api.github.com/user', 'https://api.github.com/repos/alice/demo',
            'https://api.github.com/user/repos'])
        request, timeout = transport.requests[-1]
        self.assertEqual(request.method, 'POST')
        self.assertEqual(json.loads(request.data),
                         {'name': 'demo', 'private': True, 'auto_init': False})
        self.assertEqual(request.get_header('Authorization'), 'Bearer ' + TOKEN)
        self.assertEqual(timeout, 10)
        self.assertNotIn('op-1', str(request.headers) + request.data.decode())

    def test_wrong_user_never_posts(self):
        provider, transport = self.provider((200, {'login': 'bob'}))
        with self.assertRaises(RepositoryError):
            provider.create_private('alice', 'demo', 'op')
        self.assertEqual(len(transport.requests), 1)

    def test_existing_repository_never_adopted_even_public(self):
        for private in [True, False]:
            provider, transport = self.provider((200, {'login': 'alice'}),
                                                 (200, repo(private=private)))
            with self.assertRaises(RepositoryError):
                provider.create_private('alice', 'demo', 'op')
            self.assertEqual(len(transport.requests), 2)

    def test_404_is_unobservable_and_cannot_reconcile(self):
        provider, transport = self.provider((404, {}))
        self.assertIsNone(provider.lookup('alice', 'demo'))
        self.assertIsNone(provider.resolve_creation('op'))
        self.assertEqual(len(transport.requests), 1)

    def test_urllib_404_is_handled_without_response_body(self):
        error = HTTPError('https://api.github.com/repos/alice/demo', 404,
                          'Not Found', {}, io.BytesIO(b'secret response'))
        provider, _ = self.provider(error)
        self.assertIsNone(provider.lookup('alice', 'demo'))
        self.assertTrue(error.fp.closed)

    def test_urllib_error_without_fp_still_handles_404_and_403(self):
        provider, _ = self.provider(HTTPError('https://api.github.com/repos/alice/demo', 404,
                                              'Not Found', {}, None))
        self.assertIsNone(provider.lookup('alice', 'demo'))
        provider, _ = self.provider(HTTPError('https://api.github.com/repos/alice/demo', 403,
                                              'Forbidden', {}, None))
        with self.assertRaises(RepositoryError):
            provider.lookup('alice', 'demo')

    def test_non_201_and_failed_post_never_retried(self):
        for result in [(200, repo()), (202, repo()), (301, {}), (403, {}),
                       (422, {}), (429, {}), (500, {}), TimeoutError(TOKEN)]:
            provider, transport = self.provider((200, {'login': 'alice'}),
                                                 (404, {}), result)
            with self.subTest(result=result):
                with self.assertRaises(RepositoryError) as error:
                    provider.create_private('alice', 'demo', 'op')
                self.assertNotIn(TOKEN, str(error.exception))
                with self.assertRaises(RepositoryError):
                    provider.create_private('alice', 'demo', 'other-op')
                with self.assertRaises(RepositoryError):
                    provider.create_private('alice', 'different', 'op')
                self.assertEqual(len(transport.requests), 3)
                self.assertIsNone(provider.resolve_creation('op'))

    def test_malformed_identity_or_privacy_never_receipted(self):
        variants = [repo(id=True), repo(id=0), repo(id='12'), repo(name='other'),
                    repo(owner={'login': 'bob'}), repo(private=False),
                    repo(private=1), repo(html_url='https://evil.test/alice/demo'),
                    repo(html_url='https://github.com/alice/demo?token=x'),
                    repo(html_url='http://github.com/alice/demo'), {}]
        for response in variants:
            with self.subTest(response=response):
                provider, _ = self.provider((200, {'login': 'alice'}), (404, {}),
                                            (201, response))
                with self.assertRaises(RepositoryError):
                    provider.create_private('alice', 'demo', 'op')

    def test_bad_body_and_oversize_are_rejected(self):
        for body in [b'not-json', b'[]', b'{}' + b' ' * 1024 * 1024]:
            provider, transport = self.provider((200, body))
            with self.assertRaises(RepositoryError):
                provider.lookup('alice', 'demo')
            self.assertEqual(len(transport.requests), 1)

    def test_invalid_identifiers_cannot_reach_transport(self):
        provider, transport = self.provider()
        for owner, name in [('alice/evil', 'demo'), ('alice', '../demo'),
                            ('alice', 'demo?x'), ('alice', 'demo.git')]:
            with self.assertRaises(RepositoryError):
                provider.create_private(owner, name, 'op')
        with self.assertRaises(RepositoryError):
            provider.create_private('alice', 'demo', 'operation\n')
        self.assertEqual(transport.requests, [])

    def test_registry_quarantines_uncertain_creation_across_restart(self):
        provider, transport = self.provider((404, {}), (200, {'login': 'alice'}),
                                             (404, {}), TimeoutError(TOKEN))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'registry.db'
            registry = RepositoryRegistry(path, owner='alice', provider=provider,
                                          enabled=True)
            binding = registry.provision('req', 'demo', authorized=True)
            self.assertEqual(binding.status, 'unknown')
            fresh_provider, fresh_transport = self.provider()
            registry = RepositoryRegistry(path, owner='alice', provider=fresh_provider,
                                          enabled=True)
            self.assertEqual(registry.provision('req', 'demo', authorized=True).status,
                             'unknown')
            self.assertEqual(registry.reconcile('req').status, 'unknown')
            self.assertEqual(fresh_transport.requests, [])
            self.assertNotIn(TOKEN.encode(), path.read_bytes())
        self.assertEqual(len(transport.requests), 4)


if __name__ == '__main__':
    unittest.main()
