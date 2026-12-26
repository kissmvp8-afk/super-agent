'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../src/cloud-drivers');
const { MachinePlatform } = require('../src/machine-platform');
const { scrubText } = require('../src/redaction');
for (const platform of ['runpod','vastai']) test(platform + ' uses fixed endpoints, normalized statuses and public SSH mappings',async () => {
  const m = { platform, id:'m-a', instance:'12345', host:'root@old' };
  const calls = [], pod = platform === 'runpod';
  const api = new MachinePlatform({ keys:{ get: slot => { assert.equal(slot,platform+'-m-a'); return 'private'; } },
    fetcher:async (url, opts) => {
      assert.equal(opts.redirect,'error');
      assert.equal(opts.headers.Authorization,'Bearer private');
      calls.push([url,opts.method,opts.body]);
      return Response.json(pod ? { desiredStatus:'RUNNING', publicIp:'8.8.8.8',portMappings:{22:3411} }
        : { instances:{actual_status:'running',ssh_host:'ssh3.vast.ai',ssh_port:3411} });
    } });
  assert.equal(await api.api(m,'status'),'running');
  assert.deepEqual(cloud.endpoint(m,await api.api(m,'snapshot')), { host:pod?'root@8.8.8.8':'root@ssh3.vast.ai',port:3411 });
  await api.api(m,'power_on'); await api.api(m,'power_off');
  assert.deepEqual(calls.slice(2),pod ? ['start','stop'].map(a=>['https://rest.runpod.io/v1/pods/12345/'+a,'POST',undefined])
    : ['running','stopped'].map(state=>['https://console.vast.ai/api/v0/instances/12345/','PUT',JSON.stringify({state})]));
  for (const proxy_host of ['127.0.0.1','169.254.169.254','172.16.1.1','::1','ssh1.vast.ai.fake','localhost','10.1.1.1','100.64.2.1'])
    assert.throws(()=>cloud.endpoint(m,{proxy_host,ssh_port:22}),/不安全/);
  await assert.rejects(api.api({...m,instance:'../other'},'power_on'));
  await assert.rejects(api.api(m,'destroy'));
  assert.equal(calls.length,4);
  api.fetcher=async()=>{throw Error('private');};
  await assert.rejects(api.api(m,'status'),e=>!e.message.includes('private'));
});
test('credentials are dropped',()=>assert.ok(!scrubText('VAST_API_KEY=private_abcdef rpa_private_abcdef').text.includes('private')));
