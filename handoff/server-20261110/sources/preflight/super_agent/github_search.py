"""Default-disabled public GitHub repository search, without credentials.

Only explicitly installed query strings can leave this process. One bounded GET
uses normal HTTPS verification, a fixed endpoint, no redirects, no cookies, no
proxy/credential discovery and no automatic retry. It neither retrieves private
repositories nor licenses, source code, or executable content. Search matches
are evidence only, not permission to reuse, install, run or promote a resource.
"""
import json
import math
import re
import time
from urllib.parse import urlencode
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

from .action_preflight import GitHubSearchEvidence, PreflightError
from .knowledge import _safe_text


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON field')
        result[key] = value
    return result


class PublicGitHubSearch:
    """Public metadata only. An injected opener always labels evidence simulated.

    allowed_queries is trusted installation input, not a request/model field.
    The application must approve disclosure of those exact queries. This class
    does not infer that an arbitrary private intent is safe to send to GitHub.
    """
    MAX_BYTES = 2 * 1024 * 1024

    def __init__(self, *, allowed_queries, enabled=False, timeout=10, limit=10,
                 opener=None, clock=time.time):
        if type(enabled) is not bool or type(limit) is not int or not 1 <= limit <= 25:
            raise PreflightError('explicit enablement and bounded search limit required')
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 30:
            raise PreflightError('search timeout must be between zero and 30 seconds')
        if type(allowed_queries) not in (tuple, list) or not 1 <= len(allowed_queries) <= 25:
            raise PreflightError('explicit bounded query allowlist required')
        for query in allowed_queries:
            _safe_text(query, 'public search query')
            if len(query) > 500:
                raise PreflightError('public search query too long')
        if len(set(allowed_queries)) != len(allowed_queries):
            raise PreflightError('query allowlist must be distinct')
        self.allowed_queries = frozenset(allowed_queries)
        self.enabled, self.timeout, self.limit, self.clock = enabled, timeout, limit, clock
        self.simulated = opener is not None
        self._opener = opener if opener is not None else build_opener(ProxyHandler({}), _NoRedirect())

    def search(self, query):
        if self.enabled is not True or query not in self.allowed_queries:
            raise PreflightError('public search disabled or query not approved')
        url = 'https://api.github.com/search/repositories?' + urlencode(
            {'q': query + ' is:public', 'per_page': self.limit, 'page': 1})
        request = Request(url, method='GET', headers={
            'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'super-agent-public-reuse-check'})
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                if response.status != 200 or response.geturl() != url:
                    raise ValueError('unexpected status or redirect')
                data = response.read(self.MAX_BYTES + 1)
            if len(data) > self.MAX_BYTES:
                raise ValueError('response too large')
            result = json.loads(data, object_pairs_hook=_unique_pairs)
            if (type(result) is not dict or type(result.get('total_count')) is not int
                    or result['total_count'] < 0 or result.get('incomplete_results') is not False
                    or type(result.get('items')) is not list or len(result['items']) > self.limit
                    or len(result['items']) > result['total_count']
                    or (result['total_count'] > 0 and not result['items'])):
                raise ValueError('incomplete or invalid search response')
            references = [url]
            identities = set()
            for item in result['items']:
                owner, name = item['owner']['login'], item['name']
                if (type(item['id']) is not int or item['id'] <= 0 or item['id'] in identities
                        or item.get('private') is not False or type(owner) is not str
                        or not re.fullmatch('[A-Za-z0-9][A-Za-z0-9-]{0,38}', owner)
                        or type(name) is not str or not re.fullmatch('[A-Za-z0-9_.-]{1,100}', name)
                        or item.get('full_name') != owner + '/' + name
                        or item.get('html_url') != 'https://github.com/' + owner + '/' + name):
                    raise ValueError('repository identity mismatch')
                identities.add(item['id'])
                references.append(item['html_url'])
            summary = ('Public repository search: %d of %d results on page 1 (limit %d). '
                       'Source contents and licenses were not inspected.') % (
                           len(result['items']), result['total_count'], self.limit)
            return GitHubSearchEvidence(query, len(result['items']), tuple(references),
                                        summary, self.clock(), self.simulated)
        except Exception:
            # Rate limits, failures and malformed responses are NOT empty results.
            # Never expose response bodies or transport exception text.
            raise PreflightError('public GitHub search failed; no successful evidence recorded') from None
