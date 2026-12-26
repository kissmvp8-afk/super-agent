'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
test('dispatch and project turns run with injected services outside Electron', async()=>{
  const providers=require('../src/providers');
  const s={providers, settings:{available:['claude']}, usable:()=>true, costWords:()=>'',liveQuota:{low:()=>null}};
  const runner=require('../src/core/ai-runner').create(s);
  assert.equal(runner.connectedAgents()[0].id,'claude');
  s.settings.available=[];
  assert.deepEqual(runner.connectedAgents(),[]);
  const engine=require('../src/core/engine').create({callIn:async()=>[{id:'task'}],building:{floors:{list:(folder,ids)=>ids}}});
  assert.deepEqual(await engine.intentFloors('/project'),['task']);
});
