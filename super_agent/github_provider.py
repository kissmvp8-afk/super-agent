"""Optional experimental GitHub REST adapter; NOT production/live verified.

Credentials are explicitly injected in memory, never discovered or persisted.
Only personal repositories on api.github.com are supported. A 404 is ambiguous,
not proof of absence or authorization; GitHub's unique-name enforcement and an
actual 201 creation response are required. operation_id is local correlation,
NOT provider-side idempotency. Lost responses cannot be reconciled by name.
Use the durable RepositoryRegistry: this adapter's no-repeat guard is in-memory.
No initial branch, checkout, shell execution, or workspace is created.

API contract: https://docs.github.com/en/rest/repos/repos
Injected openers are trusted test transports and must not log credentials,
follow redirects, retry requests, or route requests through proxies.
"""
import json
import math
import re
from threading import Lock
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .repositories import (CreationReceipt, RemoteRepository, RepositoryConflict,
                           RepositoryError, _name, _request)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON field')
        result[key] = value
    return result


class GitHubRepositoryProvider:
    """Default-disabled, no-retry adapter for a trusted, authorized registry.

    A successful receipt is returned directly, not stored on disk or reconstructed
    from existence. resolve_creation deliberately cannot recover a lost receipt.
    """
    API_ROOT = 'https://api.github.com'
    MAX_RESPONSE_BYTES = 1024 * 1024

    def __init__(self, token=None, *, enabled=False, timeout=10, opener=None):
        if type(enabled) is not bool:
            raise RepositoryError('enabled must be a boolean')
        if (isinstance(timeout, bool) or not isinstance(timeout, (float, int))
                or not math.isfinite(timeout) or not 0 < timeout <= 60):
            raise RepositoryError('timeout must be between zero and 60 seconds')
        if token is not None and (not isinstance(token, str)
                or not re.fullmatch(r'[A-Za-z0-9_.-]{1,4096}', token)):
            raise RepositoryError('invalid explicitly supplied token')
        if enabled and token is None:
            raise RepositoryError('explicit token required')
        self._token = token
        self.enabled = enabled
        self.timeout = timeout
        self._opener = opener if opener is not None else build_opener(
            ProxyHandler({}), _NoRedirect())
        self._attempted_targets = set()
        self._attempted_operations = set()
        self._lock = Lock()

    def _call(self, method, path, *, payload=None, allow_404=False):
        if not self.enabled or self._token is None:
            raise RepositoryError('GitHub provider disabled')
        # Every path is built internally from validated identifiers. No configurable
        # host or URL supplied by a response is ever followed.
        if not (path == '/user' or path == '/user/repos'
                or re.fullmatch(r'/repos/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+', path)):
            raise RepositoryError('invalid GitHub API path')
        request = Request('https://api.github.com' + path, method=method,
                          data=None if payload is None else json.dumps(payload).encode(),
                          headers={'Authorization': 'Bearer ' + self._token,
                                   'Accept': 'application/vnd.github+json',
                                   'X-GitHub-Api-Version': '2026-03-10',
                                   'Content-Type': 'application/json',
                                   'User-Agent': 'super-agent-workbench-experimental'})
        try:
            try:
                response = self._opener.open(request, timeout=self.timeout)
            except HTTPError as error:
                status = error.code
                try:
                    error.close()
                except Exception:
                    pass  # Python 3.10/3.11 HTTPError(fp=None).close() raises KeyError
                if allow_404 and status == 404:
                    return None
                raise RepositoryError('GitHub request failed') from None
            with response:
                status = response.status
                if allow_404 and status == 404:
                    return None
                if status != (201 if method == 'POST' else 200):
                    raise RepositoryError('unexpected GitHub response status')
                data = response.read(self.MAX_RESPONSE_BYTES + 1)
                if len(data) > self.MAX_RESPONSE_BYTES:
                    raise RepositoryError('GitHub response exceeds size limit')
                result = json.loads(data, object_pairs_hook=_unique_pairs)
                if not isinstance(result, dict):
                    raise RepositoryError('invalid GitHub response')
                return result
        except Exception:
            # Do not expose provider bodies, transport errors, URLs, or credentials.
            raise RepositoryError('GitHub request failed or outcome unknown') from None

    @staticmethod
    def _remote(data, owner, name):
        try:
            identity = data['id']
            if type(identity) is not int or identity <= 0:
                raise ValueError
            if (_name(data['owner']['login'], owner=True) != owner
                    or _name(data['name']) != name
                    or type(data['private']) is not bool
                    or not isinstance(data['html_url'], str)
                    or data['html_url'].lower() != f'https://github.com/{owner}/{name}'):
                raise ValueError
            return RemoteRepository(str(identity), owner, name,
                                    f'https://github.com/{owner}/{name}', data['private'])
        except Exception:
            raise RepositoryError('GitHub repository identity mismatch') from None

    def lookup(self, owner, name):
        owner, name = _name(owner, owner=True), _name(name)
        data = self._call('GET', f'/repos/{owner}/{name}', allow_404=True)
        # None means unobservable, NOT an assertion of nonexistence.
        return None if data is None else self._remote(data, owner, name)

    def create_private(self, owner, name, operation_id):
        owner, name = _name(owner, owner=True), _name(name)
        operation_id = _request(operation_id)
        with self._lock:
            if ((owner, name) in self._attempted_targets
                    or operation_id in self._attempted_operations):
                raise RepositoryConflict('creation attempt already claimed; do not retry')
            self._attempted_targets.add((owner, name))
            self._attempted_operations.add(operation_id)
        user = self._call('GET', '/user')
        try:
            if _name(user.get('login'), owner=True) != owner:
                raise ValueError
        except Exception:
            raise RepositoryError('authenticated owner does not match explicit owner') from None
        if self.lookup(owner, name) is not None:
            raise RepositoryConflict('existing repository cannot be adopted')
        data = self._call('POST', '/user/repos',
                          payload={'name': name, 'private': True, 'auto_init': False})
        remote = self._remote(data, owner, name)
        if remote.private is not True:
            raise RepositoryError('created repository privacy could not be verified')
        return CreationReceipt(operation_id, remote)

    def resolve_creation(self, operation_id):
        _request(operation_id)
        # GitHub exposes no documented idempotency lookup for this local key.
        return None
