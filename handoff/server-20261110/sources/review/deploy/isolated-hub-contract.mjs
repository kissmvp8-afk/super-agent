// Ephemeral synthetic credentials/state only. No access to production home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
const [release,python,driver]=process.argv.slice(2);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'athena-contract-'));
process.umask(0o077);process.env.AGENT_AUTOLOOP_HOME=home;
fs.writeFileSync(path.join(home,'master.key'),'A'.repeat(43),{mode:0o600});
fs.writeFileSync(path.join(home,'rules.json'),JSON.stringify({sources:{lab:{name:'Synthetic source'}},agents:{planner:{name:'Synthetic planner',worker:'planning',use:'command',command:['/bin/false'],access:'read'}},channels:{athena:{name:'Synthetic channel',answerers:['ou_decision_owner']}},rules:[{name:'planner',when:{source:'lab',types:['planning.start']},to:'planner',cwd:'/tmp',group:'synthetic-planning',parallel:1,tell:'never'}],elsewhere:[]}),{mode:0o600});
let server,hub;
try {
 hub=await import(release+'/host/runtime.ts');
 const {digest}=await import(release+'/kernel/credentials.ts');
 for(const [kind,name] of [['source','lab'],['worker','planning'],['channel','athena'],['owner','owner']])hub.keepKeyHash(kind,name,digest('synthetic-'+kind));
 const result=hub.reloadRules();if(result.problem)throw Error('rules invalid');
 const {serve}=await import(release+'/host/http.ts');server=serve(0,'127.0.0.1');
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)});
 const code=await new Promise((resolve,reject)=>{const p=spawn(python,[driver,'http://127.0.0.1:'+server.address().port],{stdio:'inherit',env:{...process.env,NO_PROXY:'127.0.0.1'}});p.once('exit',resolve);p.once('error',reject)});
 if(code!==0)throw Error('driver failed');
 console.log('ATHENA_REAL_HUB_SYNTHETIC_CONTRACT_PASS');
} catch(e){console.error('ATHENA_ISOLATED_CONTRACT_FAILED_'+e.constructor.name);process.exitCode=1;}
finally {if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}if(hub)hub.db.close();fs.rmSync(home,{recursive:true,force:true});}
