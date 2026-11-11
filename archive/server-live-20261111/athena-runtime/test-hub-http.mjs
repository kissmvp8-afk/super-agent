import assert from 'node:assert/strict';
import fs from 'node:fs';
process.umask(0o077);
process.env.AGENT_AUTOLOOP_HOME='/root/workspace/athena-runtime/hub';
const release='/root/workspace/athena-runtime/releases/agent-autoloop-22312e1';
let server;
try {
 const c=JSON.parse(fs.readFileSync(process.env.AGENT_AUTOLOOP_HOME+'/role-credentials.json','utf8'));
 const {serve}=await import(release+'/host/http.ts');
 server=serve(0,'127.0.0.1',{commit:'22312e16419fc9f542a58044cfbb76f4aec80623'});
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)});
 assert.equal(server.address().address,'127.0.0.1');
 const base='http://127.0.0.1:'+server.address().port;
 async function status(path,role){const r=await fetch(base+path,{headers:{authorization:'Bearer '+(c[role]?.key??'invalid-test')},signal:AbortSignal.timeout(5000)});await r.text();return r.status;}
 assert.equal(await status('/v1/state','owner'),200);
 for(const role of ['worker','source','channel','invalid']) assert.equal(await status('/v1/state',role),401);
 assert([200,204].includes(await status('/v1/cards/next?wait=0','channel')));
 assert.equal(await status('/v1/cards/next?wait=0','source'),401);
 assert([200,204].includes(await status('/v1/work?claim=local-auth-check&wait=0&running=&capacity=0','worker')));
 assert.equal(await status('/v1/work?claim=local-auth-check&wait=0&running=&capacity=0','channel'),401);
 console.log('ATHENA_LOOPBACK_HTTP_ROLE_BOUNDARIES_PASS');
} catch(e){console.error('ATHENA_HTTP_TEST_STOPPED_'+e.constructor.name);process.exitCode=1;}
finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));} (await import(release+'/host/runtime.ts')).db.close();}
