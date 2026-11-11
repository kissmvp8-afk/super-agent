"""Public GitHub metadata for resource analysis: fetched narrowly, passed on as an allowlist.

Two halves, kept apart on purpose:

PublicGitHubMetadata  talks to api.github.com only: one repository record and one
                      README, each with a short timeout and a size cap. Redirects
                      are refused, so a credential can never follow one to another
                      host. An optional token is read from one environment variable
                      and appears in nothing this module returns, raises or logs.

public_facts          builds what the model may see, field by field, from a fixed
                      allowlist. Nothing is copied wholesale from an API response
                      or a catalog row, and nothing is invented: a missing or
                      malformed field is simply absent.

External text (description, README, homepage) is data. It is cleaned of control and
invisible formatting characters and cut to a fixed length here; the analysis prompt
marks it as untrusted. Repository source code is never fetched, and the homepage is
never visited: it is carried as text only.
"""
import base64
import json
import os
import re
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

API = 'https://api.github.com'
TOKEN_ENVIRONMENT_VARIABLE = 'RESOURCE_GITHUB_TOKEN'
README_CHARACTERS = 2000
_REPOSITORY = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9_.-]{1,100}\Z')
_REVISION = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})\Z')
_TOPIC = re.compile(r'[a-z0-9][a-z0-9-]{0,49}\Z')
_TIMESTAMP = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\Z')
# What the model is allowed to see, and nothing else.
IDENTITY_FIELDS = ('repository', 'revision', 'license_id')
EXTERNAL_FIELDS = ('description', 'topics', 'language', 'stargazers_count', 'pushed_at', 'homepage',
                   'readme_excerpt')


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def clean_text(value, limit):
    """Text with control and invisible formatting characters removed, cut to limit code points.

    Newlines and tabs are kept (a README is unreadable without them); every other
    control character, and format characters such as zero-width and bidirectional
    overrides, are dropped. Returns None for anything that is not non-empty text.
    """
    if not isinstance(value, str):
        return None
    kept = ''.join(character for character in value
                   if character in '\n\t' or unicodedata.category(character) not in ('Cc', 'Cf', 'Cs', 'Co', 'Cn'))
    kept = kept.strip()[:limit].rstrip()
    return kept or None


def confirmed_public(record, repository):
    """True only when a repository API record says, unambiguously, that this exact repository is public."""
    return (type(record) is dict and record.get('private') is False and record.get('visibility') == 'public'
            and isinstance(record.get('full_name'), str) and record['full_name'].lower() == repository.lower())


def public_facts(item, record=None, readme=None):
    """(identity, external): the allowlisted facts for one catalog item.

    identity comes from the catalog (repository, revision, license_id). external
    holds only the allowlisted public fields that are present and well formed in
    the repository API record and README text. Call it only for a repository whose
    public visibility has been confirmed.
    """
    identity = {key: item[key] for key in IDENTITY_FIELDS}
    external = {}
    if type(record) is dict:
        description = clean_text(record.get('description'), 500)
        if description:
            external['description'] = description
        topics = record.get('topics')
        if type(topics) is list:
            topics = [topic for topic in topics if isinstance(topic, str) and _TOPIC.match(topic)][:20]
            if topics:
                external['topics'] = topics
        language = clean_text(record.get('language'), 50)
        if language:
            external['language'] = language
        stars = record.get('stargazers_count')
        if type(stars) is int and stars >= 0:
            external['stargazers_count'] = stars
        pushed = record.get('pushed_at')
        if isinstance(pushed, str) and _TIMESTAMP.match(pushed):
            external['pushed_at'] = pushed
        homepage = clean_text(record.get('homepage'), 200)
        if homepage:
            external['homepage'] = homepage   # text only; never requested
    excerpt = clean_text(readme, README_CHARACTERS)
    if excerpt:
        external['readme_excerpt'] = excerpt
    return identity, external


class PublicGitHubMetadata:
    """fetch(repository, revision) -> {'repository': record|None, 'readme': text|None, 'errors': [codes]}.

    Never raises for a network, HTTP or format problem: the missing part is None and
    a short fixed code is appended to 'errors' (never a URL, header, body or token).
    """
    MAX_RECORD_BYTES = 1024 * 1024
    MAX_README_BYTES = 2 * 1024 * 1024

    def __init__(self, *, timeout=15, opener=None, environ=None):
        if type(timeout) not in (int, float) or not 0 < timeout <= 60:
            raise ValueError('timeout must be between zero and 60 seconds')
        self.timeout = timeout
        self._opener = opener if opener is not None else build_opener(ProxyHandler({}), _NoRedirect())
        token = (os.environ if environ is None else environ).get(TOKEN_ENVIRONMENT_VARIABLE)
        self._token = token if isinstance(token, str) and token.strip() else None

    def __repr__(self):
        return 'PublicGitHubMetadata(token=%s)' % ('set' if self._token else 'unset')

    def _get(self, path, limit):
        url = API + path
        headers = {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
                   'User-Agent': 'super-agent-resource-catalog'}
        if self._token:
            # Only ever attached to this fixed api.github.com URL; redirects are refused above.
            headers['Authorization'] = 'Bearer ' + self._token
        with self._opener.open(Request(url, method='GET', headers=headers), timeout=self.timeout) as response:
            if response.status != 200 or response.geturl() != url:
                raise ValueError('unexpected status or redirect')
            data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError('response too large')
        value = json.loads(data)
        if type(value) is not dict:
            raise ValueError('object expected')
        return value

    def fetch(self, repository, revision=None):
        if not isinstance(repository, str) or not _REPOSITORY.match(repository):
            raise ValueError('owner/repository required')
        if revision is not None and (not isinstance(revision, str) or not _REVISION.match(revision)):
            raise ValueError('full commit revision required')
        result = {'repository': None, 'readme': None, 'errors': []}
        try:
            result['repository'] = self._get('/repos/' + repository, self.MAX_RECORD_BYTES)
        except HTTPError as error:
            result['errors'].append('repository_http_%d' % error.code if type(error.code) is int else 'repository_http')
        except (URLError, OSError, ValueError):
            result['errors'].append('repository_unavailable')
        try:
            document = self._get('/repos/' + repository + '/readme' + ('?ref=' + revision if revision else ''),
                                 self.MAX_README_BYTES)
            if document.get('encoding') != 'base64' or not isinstance(document.get('content'), str):
                raise ValueError('unsupported readme encoding')
            # Decoding more than the excerpt needs is pointless: bound the work as well as the read.
            encoded = ''.join(document['content'].split())[:64 * 1024]
            raw = base64.b64decode(encoded[:len(encoded) - len(encoded) % 4], validate=True)
            result['readme'] = raw.decode('utf-8', errors='replace')
        except HTTPError as error:
            result['errors'].append('readme_missing' if error.code == 404 else 'readme_http')
        except (URLError, OSError, ValueError):
            result['errors'].append('readme_unavailable')
        return result
