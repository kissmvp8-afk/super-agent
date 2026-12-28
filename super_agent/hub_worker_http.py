"""Disabled-by-default, loopback-only work/result client for the pinned hub.

Protocol reviewed at agent-autoloop 22312e16419fc9f542a58044cfbb76f4aec80623.
No credentials are discovered, persisted or logged. Caller supplies a worker key
and per-run tokens. HTTP on loopback is NOT remote-server identity verification:
only use a trusted local hub/process boundary. No retries or redirects/proxies.
"""
import json
import math
import re
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, ProxyHandler, build_opener

from .autoloop import AdapterError, TransportOutcomeUnknown
from .autoloop_http import _endpoint, _RejectRedirects, _unique_object, HTTPRejected
from .planning_decisions import _validate_hub_ask


def _token(value):
    if not isinstance(value,str) or not value or len(value)>4096 or not re.fullmatch(r'[A-Za-z0-9\-._~+/]+=*',value):
        raise AdapterError('invalid caller-provided bearer token')
    return value


def _run(value):
    if type(value) is not int or not 1 <= value <= 9007199254740991:
        raise AdapterError('invalid run id')
    return value


def _no_constant(_):
    raise ValueError('nonfinite JSON')


def _finite_float(value):
    parsed = float(value)
    if not math.isfinite(parsed):
        raise ValueError('nonfinite JSON number')
    return parsed


def _json_tree(value, depth=0):
    if depth > 64:
        raise ValueError('JSON nesting exceeds local limit')
    if type(value) is float and not math.isfinite(value):
        raise ValueError('nonfinite JSON number')
    if isinstance(value,str):
        value.encode('utf-8')  # reject unpaired surrogate escapes
    elif type(value) is dict:
        for key, child in value.items():
            _json_tree(key,depth+1)
            _json_tree(child,depth+1)
    elif type(value) is list:
        for child in value:
            _json_tree(child,depth+1)


class HubWorkerHTTP:
    def __init__(self, base_url, *, worker_token=None, enabled=False, timeout=60, opener=None):
        if type(enabled) is not bool:
            raise AdapterError('enabled must be boolean')
        self._base = _endpoint(base_url).removesuffix('/v1/events')
        self._worker_token = None if worker_token is None else _token(worker_token)
        if type(timeout) not in (int,float) or not math.isfinite(timeout) or timeout<=0:
            raise AdapterError('timeout must be finite and positive')
        self._enabled,self._timeout,self._opener=enabled,timeout,opener

    def _call(self, method, path, token, body=None):
        if not self._enabled:
            raise AdapterError('hub worker HTTP is disabled')
        token=_token(token)
        url=self._base+path
        try:
            data=None if body is None else json.dumps(body,ensure_ascii=False,sort_keys=True,allow_nan=False).encode('utf-8')
        except (ValueError,TypeError,UnicodeError):
            raise AdapterError('invalid result encoding') from None
        if data is not None and len(data)>65536:
            raise AdapterError('result request exceeds local 64 KiB limit')
        request=Request(url,data=data,method=method,headers={
            'Authorization':'Bearer '+token,'Accept':'application/json',
            **({'Content-Type':'application/json'} if data is not None else {})})
        opener=self._opener or build_opener(ProxyHandler({}),_RejectRedirects())
        try:
            with opener.open(request,timeout=self._timeout) as response:
                if response.geturl()!=url:
                    raise ValueError('redirected response')
                if response.status!=200:
                    if 400 <= response.status < 500:
                        raise HTTPRejected(response.status)
                    raise ValueError('unexpected HTTP status; outcome unknown')
                raw=response.read(1048577)
                if len(raw)>1048576:
                    raise ValueError('oversize response')
                value=json.loads(raw.decode('utf-8'),object_pairs_hook=_unique_object,parse_constant=_no_constant,parse_float=_finite_float)
                _json_tree(value)
                if type(value) is not dict:
                    raise ValueError('object response required')
                return value
        except HTTPError as exc:
            status=exc.code
            try: exc.close()
            except Exception: pass   # Python 3.10/3.11 HTTPError(fp=None).close() raises KeyError
            if not 400<=status<500:
                raise TransportOutcomeUnknown(f'HTTP {status}; outcome unknown, no retry') from None
            raise HTTPRejected(status) from None
        except HTTPRejected as exc:
            if not 400<=exc.status<500:
                raise TransportOutcomeUnknown(f'HTTP {exc.status}; outcome unknown, no retry') from None
            raise
        except Exception:
            raise TransportOutcomeUnknown('hub response unavailable or malformed; outcome unknown, no retry') from None

    def work(self, *, claim, wait=0, running=(), capacity=True):
        if not isinstance(claim,str) or not claim.strip() or len(claim)>200:
            raise AdapterError('invalid claim id')
        try: claim.encode('utf-8')
        except UnicodeError: raise AdapterError('invalid claim encoding') from None
        if type(wait) is not int or not 0<=wait<=50 or wait>=self._timeout:
            raise AdapterError('wait must be 0..50 and below HTTP timeout')
        if type(capacity) is not bool or not isinstance(running,(list,tuple)) or len(running)>100:
            raise AdapterError('invalid worker capacity or running list')
        for run in running: _run(run)
        query=urlencode({'claim':claim,'wait':str(wait),'running':','.join(map(str,running)),'capacity':'1' if capacity else '0'})
        response=self._call('GET','/v1/work?'+query,self._worker_token)
        try:
            if set(response)!={'job','cancel'} or type(response['cancel']) is not list:
                raise ValueError()
            for run in response['cancel']: _run(run)
            job=response['job']
            if job is not None:
                if type(job) is not dict: raise ValueError()
                _run(job.get('run')); _token(job.get('token'))
                if type(job.get('rule')) is not dict or not isinstance(job['rule'].get('name'),str): raise ValueError()
                context=job.get('context')
                if type(context) is not dict or type(context.get('events')) is not list or type(context.get('answers')) is not list:
                    raise ValueError()
                for event in context['events']:
                    fields = ('id','source','sourceName','type','subject','summary','detail','link','receivedAt')
                    if type(event) is not dict or any(not isinstance(event.get(k),str) for k in fields):
                        raise ValueError()
                    if 'hops' in event and (type(event['hops']) is not int or not 0<=event['hops']<=9007199254740991):
                        raise ValueError()
                for answer in context['answers']:
                    if type(answer) is not dict or not {'card','title','options','choice','text','about','by','at'}<=answer.keys():
                        raise ValueError()
                    _run(answer['card'])
                    if any(not isinstance(answer[k],str) for k in ('title','about','at')):
                        raise ValueError()
                    if type(answer['options']) is not list or any(not isinstance(x,str) for x in answer['options']):
                        raise ValueError()
                    if answer['choice'] is not None and (type(answer['choice']) is not int or answer['choice']<0):
                        raise ValueError()
                    if any(answer[k] is not None and not isinstance(answer[k],str) for k in ('text','by')):
                        raise ValueError()
            return response
        except Exception:
            raise TransportOutcomeUnknown('invalid work response; claim may already be leased, no retry') from None

    def result(self, run, token, body):
        """Bounded local subset: outcome, summary, and generated planning asks.

        Intentionally no events/resolve/later or arbitrary model result payloads.
        Caller persists exact body before calling; ACK is not execution proof.
        """
        _run(run); _token(token)
        if (type(body) is not dict or set(body)-{'outcome','summary','ask'} or
                body.get('outcome') not in ('done','nothing','failed','cancelled')):
            raise AdapterError('unsupported planning result')
        if 'summary' in body and (not isinstance(body['summary'],str) or len(body['summary'])>500):
            raise AdapterError('invalid result summary')
        if 'ask' in body:
            if type(body['ask']) is not list or len(body['ask'])>5 or body['outcome']!='done':
                raise AdapterError('invalid ask result')
            for ask in body['ask']: _validate_hub_ask(ask)
        response=self._call('POST',f'/v1/runs/{run}/result',token,body)
        if (set(response)-{'rejected','duplicate'} or type(response.get('rejected')) is not list or
                ('duplicate' in response and type(response['duplicate']) is not bool)):
            raise TransportOutcomeUnknown('invalid result acknowledgment; outcome unknown, no retry')
        for rejected in response['rejected']:
            if (type(rejected) is not dict or set(rejected)-{'card','what','reason'} or
                    not isinstance(rejected.get('reason'),str) or len(rejected['reason'])>1000 or
                    ('what' in rejected and (not isinstance(rejected['what'],str) or len(rejected['what'])>500)) or
                    ('card' in rejected and (type(rejected['card']) is not int or not 1<=rejected['card']<=9007199254740991))):
                raise TransportOutcomeUnknown('invalid rejection entry; outcome unknown, no retry')
        return response
