'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {createRegistry} = require('../src/ipc/registry');
test('sender check precedes readiness and handler; collisions fail at registration',async()=>{
  const routes = new Map(), order = [];
  const handle = createRegistry({ install:(ch,fn)=>routes.set(ch,fn),trusted:e=>e===1,
    before:async ch=>order.push(ch),failure:()=>Error('failed') });
  handle('test', n=>{order.push(n); if(n===0) throw Error('private');return n;});
  assert.throws(()=>handle('test',()=>{}));
  await assert.rejects(routes.get('test')(2,3),/refused/);
  assert.equal(await routes.get('test')(1,4),4);
  assert.deepEqual(order,['test',4]);
  await assert.rejects(routes.get('test')(1,0),/failed/);
});
