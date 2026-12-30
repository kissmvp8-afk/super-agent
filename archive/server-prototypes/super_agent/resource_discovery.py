"""Bounded public candidate-pool ranking, never a claim about all GitHub."""
from datetime import datetime, timedelta, timezone
import json
import re
import urllib.parse
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('repository redirect requires reconciliation')


def public_get(path):
    if not (path.startswith('/search/repositories?') or re.fullmatch(r'/repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/stargazers/history\?per_page=3&page=1', path)):
        raise ValueError('unsupported public discovery endpoint')
    request=urllib.request.Request('https://api.github.com'+path, headers={
        'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10',
        'User-Agent':'super-agent-resource-catalog'})
    with urllib.request.build_opener(NoRedirect).open(request,timeout=15) as response:
        raw=response.read(1_000_001)
        if len(raw)>1_000_000:raise ValueError('discovery response too large')
        return json.loads(raw)


def closed_weeks(rows, now):
    if not isinstance(rows,list):raise ValueError('history list required')
    result={}
    for row in rows:
        if not isinstance(row,dict):raise ValueError('history object required')
        week,total,days=row.get('week'),row.get('total'),row.get('days')
        if type(week) is not int or type(total) is not int or total<0 or not isinstance(days,list) or len(days)!=7 or any(type(v) is not int or v<0 for v in days) or sum(days)!=total:
            raise ValueError('invalid weekly history')
        if week in result:raise ValueError('duplicate source week')
        if week+7*86400 <= now:
            result[week]=total
    return result


def discover(*,fetch=public_get,now=None):
    now=now or datetime.now(timezone.utc)
    cutoff=(now-timedelta(days=30)).date().isoformat()
    queries=[f'is:public archived:false stars:>100 pushed:>={cutoff}',
             f'is:public archived:false created:>={cutoff}']
    pool={};sources=[];errors=[]
    for query in queries:
        path='/search/repositories?'+urllib.parse.urlencode({'q':query,'sort':'stars','order':'desc','per_page':10,'page':1})
        try:
            response=fetch(path)
            if not isinstance(response,dict) or not isinstance(response.get('items'),list):raise ValueError('invalid search response')
            sources.append({'query':query,'total_count':response.get('total_count'),
                            'incomplete_results':response.get('incomplete_results'), 'page':1,'per_page':10})
            for row in response['items'][:10]:
                if not isinstance(row,dict):continue
                name=row.get('full_name');rid=row.get('id')
                if row.get('private') is not False or type(rid) is not int or not isinstance(name,str) or not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',name):continue
                pool.setdefault(rid,name)
        except (ValueError,TypeError,KeyError,OSError):errors.append({'stage':'discovery','query':query,'status':'unavailable'})
    histories={}
    for rid,name in list(pool.items())[:20]:
        try:
            weeks=closed_weeks(fetch('/repos/'+name+'/stargazers/history?per_page=3&page=1'),now.timestamp())
            if not weeks:raise ValueError('no complete source week')
            histories[rid]=weeks
        except (ValueError,TypeError,KeyError,OSError):errors.append({'stage':'history','repository':name,'status':'unavailable'})
    # Compare the same provider-reported calendar week. Never replace unavailable
    # history with zero or compare each repository's different latest week.
    common=set.intersection(*(set(h) for h in histories.values())) if histories else set()
    week=max(common) if common else None
    ranked=sorted(({'repository_id':rid,'repository':pool[rid],'stars_created':h[week]}
                   for rid,h in histories.items()),key=lambda x:(-x['stars_created'],x['repository']))[:10] if week is not None else []
    return {'status':'ranked' if ranked else 'unavailable','observed_at':now.isoformat(),
            'scope':'top ten within covered candidate pool; not global GitHub ranking',
            'metric':'stars created in one complete GitHub calendar week, not net growth',
            'boundary_note':'GitHub day/week boundaries are not guaranteed UTC',
            'source_week_epoch':week,'pool_size':len(pool),'history_coverage':len(histories),
            'sources':sources,'errors':errors,'top':ranked}
