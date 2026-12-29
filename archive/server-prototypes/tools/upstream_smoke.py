"""Opt-in integration smoke against an already-obtained agent-autoloop tree.

Runs untrusted third-party code. Obtain action-time permission first. A real
hub is started only on loopback, in an isolated temporary HOME, with synthetic
keys/rules and NO workers, models, credentials, or customer data. No npm install.
The caller is responsible for source authenticity and OS/network isolation.
"""
import argparse
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import urllib.error

from super_agent.autoloop_http import EventsHTTPTransport


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('upstream',type=Path,help='verified fixed-revision upstream source directory')
    args=parser.parse_args()
    upstream=args.upstream.resolve(strict=True)
    node=shutil.which('node')
    if not node: raise SystemExit('Node 24 or newer is required')
    if not (upstream/'host/http.ts').is_file():raise SystemExit('upstream source incomplete')
    token='local-synthetic-test-key-only'
    with tempfile.TemporaryDirectory(prefix='agent-hub-smoke-') as home:
        home=Path(home)
        rules={'sources':{'lab':{'name':'test source'}},'agents':{'fake':{'name':'test only','worker':'test-worker','use':'command','command':['true']}},'channels':{},'rules':[{'name':'test-rule','when':{'source':'lab','types':['test.start']},'to':'fake','cwd':str(home),'prompt':'test fixture only'},
            {'name':'dev','when':{'source':'lab','types':['cycle.dev']},'to':'fake','cwd':str(home),'prompt':'simulation only','emits':{'source':'lab','types':['cycle.review']}},
            {'name':'review','when':{'source':'lab','types':['cycle.review']},'to':'fake','cwd':str(home),'prompt':'simulation only','emits':{'source':'lab','types':['cycle.dev']}}]}
        (home/'rules.json').write_text(json.dumps(rules),encoding='utf8')
        # Temporary script is placed in copied source tree so its relative imports resolve.
        runner=upstream/'local-smoke-runner.mjs'
        if runner.exists():raise SystemExit('refusing to overwrite existing upstream runner')
        runner.write_text("""import * as hub from './host/runtime.ts';
import { digest } from './kernel/credentials.ts';
import { serve } from './host/http.ts';
hub.execute('key',['source','lab',digest('local-synthetic-test-key-only')]);
hub.execute('key',['worker','test-worker',digest('local-synthetic-worker-only')]);
const server=serve(0,'127.0.0.1');
server.on('listening',()=>console.log('READY '+server.address().port));
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));
""",encoding='utf8')
        env={'HOME':str(home),'PATH':os.path.dirname(node)+os.pathsep+os.defpath,
             'AGENT_AUTOLOOP_HOME':str(home),'AGENT_AUTOLOOP_RULES':str(home/'rules.json')}
        proc=None
        try:
            proc=subprocess.Popen([node,'--disable-warning=ExperimentalWarning',str(runner)],cwd=str(upstream),env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
            ready,_,_=select.select([proc.stdout],[],[],15)
            if not ready:raise RuntimeError('hub did not start within 15 seconds')
            line=proc.stdout.readline().strip()
            if not line.startswith('READY '):raise RuntimeError('hub did not report a listening port: '+line)
            port=int(line.split()[1]);base='http://127.0.0.1:'+str(port)
            client=EventsHTTPTransport(base,token=token,enabled=True)
            event={'id':'smoke-1','type':'test.start','subject':'task-1','hops':0,'summary':'synthetic'}
            first=client.submit_event(event);second=client.submit_event(event)
            assert first.disposition=='accepted' and first.routed==('test-rule',) and not first.execution_verified
            assert second.duplicate and second.event==first.event
            no_route=client.submit_event({'id':'smoke-2','type':'test.other','hops':0})
            assert no_route.disposition=='unrouted'
            # Simulated worker speaks the real hub protocol. It never starts an agent.
            opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            req=urllib.request.Request(base+'/v1/work?claim=smoke-claim&wait=0&capacity=1',headers={'Authorization':'Bearer local-synthetic-worker-only'})
            with opener.open(req,timeout=5) as response: claimed=json.load(response)
            job=claimed['job']; assert job and job['rule']['name']=='test-rule'
            with opener.open(req,timeout=5) as response: repeated_claim=json.load(response)
            assert repeated_claim['job']['run']==job['run']
            # Re-claiming invalidates the previous lease token; use the newest.
            job=repeated_claim['job']
            receipt={'outcome':'done','summary':'synthetic only'}
            url=base+'/v1/runs/'+str(job['run'])+'/result'
            def post_receipt(value):
                req=urllib.request.Request(url,data=json.dumps(value).encode(),method='POST',headers={'Authorization':'Bearer '+job['token'],'Content-Type':'application/json'})
                with opener.open(req,timeout=5) as response:return json.load(response)
            ack=post_receipt(receipt);again=post_receipt(receipt)
            assert ack.get('rejected')==[] and again.get('duplicate') is True
            try:
                post_receipt({'outcome':'done','summary':'different'})
            except urllib.error.HTTPError as exc:
                assert exc.code==409
            else: raise AssertionError('conflicting receipt should fail')
            # Nine permitted executions at causal depths 0..8. Each receipt
            # triggers the other role. The depth-9 event is recorded, not routed.
            root=client.submit_event({'id':'cycle-root','type':'cycle.dev','hops':0})
            assert root.routed==('dev',)
            names=[]
            for depth in range(9):
                claim_url=base+'/v1/work?claim=cycle-'+str(depth)+'&wait=0&capacity=1'
                claim=urllib.request.Request(claim_url,headers={'Authorization':'Bearer local-synthetic-worker-only'})
                with opener.open(claim,timeout=5) as response: item=json.load(response)['job']
                assert item and item['rule']['name']==('dev' if depth%2==0 else 'review')
                names.append(item['rule']['name'])
                next_type='cycle.review' if depth%2==0 else 'cycle.dev'
                body={'outcome':'done','summary':'synthetic cycle','events':[{'id':'cycle-'+str(depth+1),'type':next_type}]}
                request=urllib.request.Request(base+'/v1/runs/'+str(item['run'])+'/result',data=json.dumps(body).encode(),method='POST',headers={'Authorization':'Bearer '+item['token'],'Content-Type':'application/json'})
                with opener.open(request,timeout=5) as response: ack=json.load(response)
                assert ack.get('rejected')==[]
            claim=urllib.request.Request(base+'/v1/work?claim=cycle-end&wait=0&capacity=1',headers={'Authorization':'Bearer local-synthetic-worker-only'})
            with opener.open(claim,timeout=5) as response: assert json.load(response)['job'] is None
            assert names.count('review')==4
            event8=client.submit_event({'id':'smoke-8','type':'test.start','hops':8})
            assert event8.disposition=='accepted'
            # Upstream is allowed to record >8 hops; our own transport deliberately
            # rejects them, so test upstream's guard with a separate raw request.
            request=urllib.request.Request(base+'/v1/events',data=json.dumps({'id':'smoke-9','type':'test.start','hops':9}).encode(),method='POST',headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=5) as response:
                deep=json.load(response)
            assert deep['routed']==[] and not deep['duplicate']
            print(json.dumps({'result':'pass','real_upstream_event_http':True,'no_workers_or_external_accounts':True,'checks':['accepted','duplicate','unrouted','claim_replay','receipt_idempotent','receipt_conflict','alternating_cycle_hop_guard','hops_8','hops_9_blocked'],'scope':'event endpoint only'}))
        finally:
            if proc is not None:
                proc.terminate()
                try:proc.wait(timeout=5)
                except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=5)
            runner.unlink(missing_ok=True)

if __name__=='__main__':main()
