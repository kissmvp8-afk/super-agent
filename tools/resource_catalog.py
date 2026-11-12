#!/usr/bin/env python3
"""Local candidate inbox CLI. Intentionally cannot approve items as the user."""
import argparse,json
from super_agent.knowledge import AccessContext,Scope
from super_agent.resource_catalog import ResourceCatalog

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--db',required=True);p.add_argument('--tenant',required=True);p.add_argument('--project',required=True)
    sub=p.add_subparsers(dest='action',required=True)
    add=sub.add_parser('propose');add.add_argument('--repository',required=True);add.add_argument('--revision',required=True);add.add_argument('--summary',required=True);add.add_argument('--category',required=True);add.add_argument('--license-id',default='UNKNOWN');add.add_argument('--analysis-source',default='manual')
    find=sub.add_parser('search');find.add_argument('--query',default='');find.add_argument('--state',choices=['pending','selected','rejected','deferred'],default='selected')
    sub.add_parser('duplicates',help='read-only: repositories with more than one candidate')
    a=p.parse_args();scope=Scope('project',a.project);context=AccessContext(a.tenant,'local-candidate-collector',frozenset([scope]));store=ResourceCatalog(a.db)
    try:
        if a.action=='propose':result=store.propose(context,scope,repository=a.repository,revision=a.revision,summary=a.summary,category=a.category,license_id=a.license_id,analysis_source=a.analysis_source)
        elif a.action=='duplicates':result=store.duplicate_repositories(context,scope)
        else:result=store.search(context,scope,query=a.query,state=a.state)
        print(json.dumps(result,ensure_ascii=False,indent=2))
    finally:store.close()
if __name__=='__main__':main()
