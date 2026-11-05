"""Local development demonstration. No model or remote server is called."""
import argparse
import json
import sqlite3
import sys
from pathlib import Path
from .workflow import Workflow, WorkflowError

def main(argv=None):
    parser=argparse.ArgumentParser(description='Super Agent workbench local ledger')
    parser.add_argument('--db',default='super-agent.sqlite3',help='local SQLite path')
    cmds=parser.add_subparsers(dest='cmd',required=True)
    c=cmds.add_parser('create'); c.add_argument('task');c.add_argument('objective')
    s=cmds.add_parser('submit'); s.add_argument('task');s.add_argument('revision')
    r=cmds.add_parser('review');r.add_argument('task');r.add_argument('revision');r.add_argument('outcome',choices=['pass','changes_requested']);r.add_argument('key');r.add_argument('--report',type=Path,required=True)
    q=cmds.add_parser('status');q.add_argument('task')
    args=parser.parse_args(argv)
    w=None
    try:
        w=Workflow(args.db)
        if args.cmd=='create': w.create(args.task,args.objective);result=w.task(args.task)
        elif args.cmd=='submit': w.submit_revision(args.task,args.revision);result=w.task(args.task)
        elif args.cmd=='review': result=w.review(args.task,args.revision,args.outcome,args.report.read_bytes(),args.key)
        else: result=w.task(args.task)
        print(json.dumps(result,ensure_ascii=False,indent=2));return 0
    except (WorkflowError,OSError,ValueError,sqlite3.Error) as exc:
        print(f'error: {exc}',file=sys.stderr);return 2
    finally:
        if w is not None:w.close()
if __name__=='__main__': raise SystemExit(main())
