#!/usr/bin/env python3
"""Export only approved public metadata locally; does not push or create credentials."""
import argparse,json
from pathlib import Path
from super_agent.knowledge import AccessContext,Scope
from super_agent.resource_catalog import ResourceCatalog
from super_agent.resource_export import approved_index

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db',required=True);parser.add_argument('--tenant',required=True)
    parser.add_argument('--project',default='super-agent');parser.add_argument('--output',required=True)
    args=parser.parse_args();scope=Scope('project',args.project)
    context=AccessContext(args.tenant,'approved-resource-exporter',frozenset([scope]))
    catalog=ResourceCatalog(args.db)
    try:
        export=approved_index(catalog,context,scope)
        if not export['count']:
            print(json.dumps({'status':'no_approved_resources','count':0}));return
        path=Path(args.output)
        with path.open('x',encoding='utf-8') as output:output.write(export['content'])
        print(json.dumps({'status':'prepared_locally','count':export['count'],'sha256':export['sha256'],'path':str(path)}))
    finally:catalog.close()
if __name__=='__main__':main()
