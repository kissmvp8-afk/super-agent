"""Read-only, disabled-by-default owner evidence for pinned local hub protocol.

Only GET healthz and GET runs/{id}/why. No state-page absence inference, SSE
truncation inference, credentials discovery, write API, retry or receipt replay.
Loopback is not authentication of the process: installation must independently
trust the fixed local hub and protect its owner token and local database.
"""
from copy import deepcopy
import hashlib
import json
import re
import math
import threading
import time
from urllib.error import HTTPError
from urllib.request import Request, ProxyHandler, build_opener

from .autoloop_http import _endpoint, _RejectRedirects, _unique_object
from .first_module import PlanningError, _text
from .hub_worker_http import _token, _run, _json_tree, _no_constant, _finite_float
from .planning_decisions import _validate_hub_ask
from .planning_hub_reconciliation import VerifiedHubTerminal

PINNED_COMMIT = '22312e16419fc9f542a58044cfbb76f4aec80623'


class HubOwnerHTTP:
    """Caller-supplied owner key stays in memory; transport errors are redacted.

    A total caller deadline covers the two read-only requests. A late network
    read may remain alive, but cannot touch SQLite or return accepted evidence.
    One outstanding read per reader, including after timeout; no automatic retry.
    """
    def __init__(self, base_url, *, owner_token=None, enabled=False, opener=None, deadline=10):
        if type(enabled) is not bool:
            raise PlanningError('enabled must be boolean')
        self._base = _endpoint(base_url).removesuffix('/v1/events')
        self._token = None if owner_token is None else _token(owner_token)
        if type(deadline) not in (int,float) or not math.isfinite(deadline) or not 0 < deadline <= 60:
            raise PlanningError('owner read deadline must be finite and within 60 seconds')
        self._enabled, self._opener, self._deadline = enabled, opener, deadline
        self._flight_lock = threading.Lock()
        self._flight = None

    def _get(self, path):
        if not self._enabled:
            raise PlanningError('owner evidence reader disabled')
        try:
            url = self._base + path
            request = Request(url,method='GET',headers={'Authorization':'Bearer ' + _token(self._token),'Accept':'application/json'})
            opener = self._opener or build_opener(ProxyHandler({}),_RejectRedirects())
            with opener.open(request,timeout=10) as response:
                if response.status != 200 or response.geturl() != url:
                    raise ValueError()
                raw = response.read(1048577)
                if len(raw) > 1048576:
                    raise ValueError()
                value = json.loads(raw.decode('utf-8'),object_pairs_hook=_unique_object,
                                   parse_constant=_no_constant,parse_float=_finite_float)
                _json_tree(value)
                return value
        except HTTPError as exc:
            try: exc.close()
            except Exception: pass   # Python 3.10/3.11 HTTPError(fp=None).close() raises KeyError
            raise PlanningError('owner evidence unavailable; keep isolated') from None
        except Exception:
            raise PlanningError('owner evidence unavailable; keep isolated') from None

    def read_why(self, run):
        """Bound caller wait, not network lifetime; discard every late response.

        The daemon does HTTP reads only, never verification or database work.
        No abandoned thread can later finish a reconciliation. Reusing this
        reader while a timed-out read remains alive fails without another call.
        """
        if not self._enabled:
            raise PlanningError('owner evidence reader disabled')
        _run(run)
        started = time.monotonic()
        expires_at = started + self._deadline
        ready, abandoned, outcome = threading.Event(), threading.Event(), {}
        with self._flight_lock:
            if self._flight is not None and not self._flight.is_set():
                raise PlanningError('previous owner read still pending; keep isolated')
            self._flight = ready
            def read_only():
                try:
                    outcome['facts'] = self._read_why(run,abandoned,expires_at)
                except BaseException:
                    outcome['failed'] = True
                finally:
                    ready.set()
            try:
                threading.Thread(target=read_only,daemon=True,name='owner-evidence-read').start()
            except Exception:
                ready.set()
                raise PlanningError('owner read could not start; keep isolated') from None
        remaining = max(0,expires_at - time.monotonic())
        if not ready.wait(remaining) or time.monotonic() >= expires_at:
            abandoned.set()
            raise PlanningError('owner evidence deadline exceeded; read may still be pending, keep isolated')
        if 'facts' not in outcome:
            raise PlanningError('owner evidence unavailable; keep isolated')
        return outcome['facts']

    def _read_why(self, run, abandoned, expires_at):
        if abandoned.is_set() or time.monotonic() >= expires_at:
            raise PlanningError('owner read abandoned')
        health = self._get('/healthz')
        if type(health) is not dict or health.get('ok') is not True or health.get('commit') != PINNED_COMMIT:
            raise PlanningError('unverified hub protocol revision; keep isolated')
        if abandoned.is_set() or time.monotonic() >= expires_at:
            raise PlanningError('owner read abandoned')
        facts = self._get(f'/v1/runs/{run}/why')
        if type(facts) is not list:
            raise PlanningError('complete why facts required')
        return facts


def _result_digest(body):
    """Exact JSON.stringify equivalent ONLY for our fixed string/list subset.

    HubWorkerHTTP sends sort_keys=True. The hub parses that insertion order and
    hashes JSON.stringify(given). Compact sorted JSON matches for this subset;
    this is deliberately not a general JavaScript-number/key-order serializer.
    """
    if (type(body) is not dict or set(body)-{'outcome','summary','ask'} or
            body.get('outcome') != 'done' or type(body.get('summary')) is not str):
        raise ValueError()
    if 'ask' in body:
        if type(body['ask']) is not list or not 1 <= len(body['ask']) <= 5:
            raise ValueError()
        for ask in body['ask']:
            _validate_hub_ask(ask)
    encoded = json.dumps(body,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


class OwnerTerminalVerifier:
    """Trusted installation binds the same hub/worker/source as PlanningHubWorker.

    reference is ONLY a local claim ID, never remote facts or a verified flag.
    reader must return a complete authenticated pinned-hub why response. In
    production use the fixed local HTTP reader only after independent installation
    verification. This module is tested with synthetic readers, not a real hub.
    """
    def __init__(self, workbench, reader, *, rule_name, source_name, worker_name, enabled=False):
        for label,value in [('rule',rule_name),('source',source_name),('worker',worker_name)]:
            _text(value,200,label)
        if type(enabled) is not bool:
            raise PlanningError('enabled must be boolean')
        self.w,self.reader = workbench,reader
        self.rule,self.source,self.worker = rule_name,source_name,worker_name
        self.enabled = enabled

    def verify_terminal(self, reference):
        if not self.enabled:
            raise PlanningError('owner terminal verifier disabled')
        try:
            _text(reference,200,'local claim reference')
            local = self.w.gate.db.execute('SELECT * FROM planning_hub_runs WHERE claim=?',(reference,)).fetchone()
            if (local is None or local['run'] is None or local['rule_name'] != self.rule or
                    local['source_name'] != self.source or local['command_id'].startswith('unrouted:')):
                raise ValueError()
            request = self.w.intake.get(local['command_id'])
            if request.intent.source.actor_id != self.w.context.actor_id:
                raise ValueError()
            facts = self.reader.read_why(local['run'])
            proof = self._prove(facts,local,request.task_id)
            return proof
        except Exception:
            raise PlanningError('owner terminal evidence incomplete or mismatched; keep isolated') from None

    def _prove(self, facts, local, task):
        if type(facts) is not list or not 1 <= len(facts) <= 10000:
            raise ValueError()
        _json_tree(facts)
        latest, configs, events, links = None, {}, {}, {}
        last_run_type = None
        last_seq = 0
        claimed = {}
        finish_seq = None
        for fact in facts:
            if (type(fact) is not dict or type(fact.get('version')) is not int or fact.get('version') != 1 or type(fact.get('seq')) is not int or
                    not last_seq < fact['seq'] <= 9007199254740991 or type(fact.get('type')) is not str or
                    type(fact.get('changes')) is not list):
                raise ValueError()
            last_seq = fact['seq']
            for change in fact['changes']:
                if (type(change) is not dict or type(change.get('table')) is not str or
                        type(change.get('key')) is not str or 'row' not in change or
                        (change['row'] is not None and type(change['row']) is not dict)):
                    raise ValueError()
                table,key,row = change['table'],change['key'],change['row']
                if table == 'config' and key == 'rules' and row is not None:
                    if type(row.get('version')) is not int or row['version'] != fact['seq']:
                        raise ValueError()
                    configs[row['version']] = row['value']
                if table == 'events':
                    events[key] = row
                if table == 'run_events':
                    links[key] = row
                if table == 'runs' and key == str(local['run']):
                    if row is None or type(row.get('id')) is not int or row['id'] != local['run']:
                        raise ValueError()
                    latest = row
                    last_run_type = fact['type']
                    if fact['type'] == 'claimNext' and row.get('state') == 'claimed':
                        if row.get('issued') != fact['seq']:
                            raise ValueError()
                        claimed[row['issued']] = deepcopy(row)
                    if fact['type'] == 'finish':
                        finish_seq = fact['seq']
        if (latest is None or latest.get('state') not in ('done','cancelled') or
                latest.get('claim') != local['claim'] or latest.get('rule') != self.rule or latest.get('lane') != task or
                not isinstance(latest.get('finished_at'),str) or not latest['finished_at']):
            raise ValueError()
        version = latest.get('rules_version')
        if type(version) is not int:
            raise ValueError()
        config = configs.get(version)
        if type(config) is not dict:
            raise ValueError()
        rules = [r for r in config['rules'] if r.get('name') == self.rule]
        if len(rules) != 1:
            raise ValueError()
        rule = rules[0]
        if (rule.get('when',{}).get('source') != self.source or type(rule.get('parallel')) is not int or
                rule['parallel'] < 1 or rule.get('to') != latest.get('agent') or
                config['agents'][latest['agent']].get('worker') != self.worker):
            raise ValueError()
        scoped = [v for v in links.values() if v is not None and v.get('run_id') == local['run']]
        if not scoped:
            raise ValueError()
        for link in scoped:
            if type(link.get('run_id')) is not int or type(link.get('event_id')) is not int or link['event_id'] < 1:
                raise ValueError()
            event = events.get(str(link['event_id']))
            if event is None or type(event.get('id')) is not int or event['id'] != link['event_id'] or event.get('source') != self.source or event.get('subject') != task:
                raise ValueError()
        result = None
        if latest['state'] == 'done':
            if local['result_json'] is None or finish_seq is None or last_run_type != 'finish':
                raise ValueError()
            result = json.loads(local['result_json'],object_pairs_hook=_unique_object)
            if latest.get('last_result') != _result_digest(result) or latest.get('last_answer') != '[]' or latest.get('issued') is not None:
                raise ValueError()
            issued = latest.get('last_issued')
        else:
            # Only a completed cancellation receipt preserves this claim binding.
            # stopRun/retry paths may clear it and are deliberately unsupported.
            if (last_run_type != 'finish' or latest.get('issued') is not None or latest.get('last_answer') != '[]' or
                    type(latest.get('last_result')) is not str or not re.fullmatch('[0-9a-f]{64}',latest['last_result'])):
                raise ValueError()
            issued = latest.get('last_issued')
        claim = claimed.get(issued)
        if (type(issued) is not int or claim is None or claim.get('claim') != local['claim'] or
                claim.get('rules_version') != version or claim.get('rule') != self.rule or claim.get('lane') != task or
                claim.get('agent') != latest.get('agent')):
            raise ValueError()
        return VerifiedHubTerminal(local['claim'],local['run'],self.rule,self.source,local['command_id'],
            latest['state'],result,(),self.w.context.actor_id,f'hub-why:run:{local["run"]}:seq:{last_seq}')
