// Explicit approval covers four internal roles and the local signing key.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
process.umask(0o077);
try {
  assert.equal(os.hostname(), 'iZ0xi2ajzkmzaiftigbvuxZ');
  assert.equal(process.getuid(), 0);
  const home='/root/workspace/athena-runtime/hub';
  const release='/root/workspace/athena-runtime/releases/agent-autoloop-22312e1';
  process.env.AGENT_AUTOLOOP_HOME=home;
  assert(!fs.existsSync(home+'/master.key'));
  assert(!fs.existsSync(home+'/hub.db'));
  const creds=JSON.parse(fs.readFileSync(home+'/role-credentials.json','utf8'));
  assert.deepEqual(Object.keys(creds).sort(),['channel','owner','source','worker']);
  const hub=await import(release+'/host/runtime.ts');
  const {digest,credential}=await import(release+'/kernel/credentials.ts');
  assert.equal(hub.listKeys().length,0);
  for(const [role,{name,key}] of Object.entries(creds))hub.keepKeyHash(role,name,digest(key));
  assert.equal(hub.listKeys().length,4);
  for(const [role,{name,key}] of Object.entries(creds)) {
    assert.equal(hub.whose(role,key),name);
    for(const other of Object.keys(creds)) if(other!==role) assert.equal(hub.whose(other,key),null);
    assert.equal(hub.whose(role,'invalid-test-key'),null);
  }
  const rules=hub.reloadRules(); assert(!rules.problem);
  assert.equal(Object.keys(hub.rules.agents).length,0);
  assert.deepEqual(Object.keys(hub.rules.channels),['athena']);
  assert.equal(hub.rules.rules.length,0);
  assert.notEqual(credential(hub.environment,'card',1,0),credential(hub.environment,'run',1,0));
  assert.notEqual(credential(hub.environment,'card',1,0),credential(hub.environment,'card',2,0));
  for(const name of ['master.key','hub.db','role-credentials.json','config.json','rules.json']) {
    const s=fs.lstatSync(home+'/'+name);assert(s.isFile());assert.equal(s.uid,0);assert.equal(s.mode&0o777,0o600);
  }
  hub.db.close();
  console.log('ATHENA_FOUR_ROLES_REGISTERED_SIGNATURE_TESTS_PASS');
} catch(e) {console.error('ATHENA_REGISTER_STOPPED_'+e.constructor.name);process.exitCode=1;}
