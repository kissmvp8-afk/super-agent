// Explicit hub only: never import host/up.ts, worker adapters or channel plugins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.umask(0o077);
const home='/root/workspace/athena-runtime/hub';
process.env.AGENT_AUTOLOOP_HOME=home;
process.env.AGENT_AUTOLOOP_PUBLIC_URL='http://127.0.0.1:3350';
console.error=()=>process.stderr.write('ATHENA_HUB_ERROR\n');
try {
 for(const name of ['master.key','role-credentials.json','config.json','rules.json','hub.db']){
  const s=fs.lstatSync(home+'/'+name);assert(s.isFile()&&s.uid===0&&(s.mode&0o777)===0o600);
 }
 const config=JSON.parse(fs.readFileSync(home+'/config.json','utf8'));
 assert.equal(config.hub.listen,'127.0.0.1:3350');
 assert.equal(config.url,'http://127.0.0.1:3350');
 assert(!config.worker&&!config.channels);
 const rules=JSON.parse(fs.readFileSync(home+'/rules.json','utf8'));
 assert.deepEqual(Object.keys(rules.agents),['resource-catalog-review']);
 assert.equal(rules.rules.length,1);assert.equal(rules.rules[0].name,'resource-catalog-review');
 assert.deepEqual(Object.keys(rules.channels),['athena']);
 const {serve}=await import('./releases/agent-autoloop-22312e1-routing-v2/host/http.ts');
 const server=serve(3350,'127.0.0.1',{commit:'22312e16419fc9f542a58044cfbb76f4aec80623'});
 server.once('listening',()=>console.log('ATHENA_HUB_LOOPBACK_READY'));
 server.on('error',()=>{console.error();process.exit(1)});
 for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{server.closeAllConnections();server.close(()=>process.exit(0))});
} catch {console.error();process.exit(1)}
