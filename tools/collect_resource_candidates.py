#!/usr/bin/env python3
"""Bounded public GitHub seed collection. No model, credentials, ranking or sends."""
import argparse,json,re,urllib.request
from urllib.error import HTTPError,URLError
from super_agent.resource_catalog import ResourceCatalog
from super_agent.resource_collector import ResourceCollector,backup_catalog
from super_agent.knowledge import AccessContext,Scope

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise ValueError('redirect requires reviewed repository rename')

def fetch(path):
    request=urllib.request.Request('https://api.github.com/repos/'+path,headers={'Accept':'application/vnd.github+json','User-Agent':'super-agent-resource-catalog'})
    with urllib.request.build_opener(NoRedirect).open(request,timeout=20) as response:
        raw=response.read(1_000_001)
        if len(raw)>1_000_000:raise ValueError('metadata response too large')
        return json.loads(raw)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--db',required=True);p.add_argument('--tenant',required=True);p.add_argument('--project',default='super-agent');p.add_argument('--backup',required=True);p.add_argument('repositories',nargs='+')
    a=p.parse_args()
    if len(a.repositories)>10 or any(not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',x) for x in a.repositories):p.error('one to ten exact owner/repository seeds required')
    scope=Scope('project',a.project);context=AccessContext(a.tenant,'public-github-collector',frozenset([scope]));catalog=ResourceCatalog(a.db);collector=ResourceCollector(catalog);results=[]
    try:
        backup_catalog(catalog,a.backup)
        for name in a.repositories:
            try:
                metadata=fetch(name);branch=metadata.get('default_branch')
                if not isinstance(branch,str) or not re.fullmatch(r'[A-Za-z0-9_./-]+',branch):raise ValueError('invalid branch')
                commit=fetch(name+'/git/ref/heads/'+branch)
                item=collector.ingest(context,scope,metadata=metadata,commit=commit,category='unclassified',summary='Public repository metadata collected. Awaiting analysis and individual owner decision.')
                results.append({'repository':name,'candidate_id':item['id'],'status':item['state']})
            except (HTTPError,URLError,ValueError,KeyError,TypeError):results.append({'repository':name,'status':'collection_failed'})
        print(json.dumps(results,ensure_ascii=False));return int(any(x['status']=='collection_failed' for x in results))
    finally:catalog.close()
if __name__=='__main__':raise SystemExit(main())
