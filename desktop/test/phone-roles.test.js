'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { PhoneLink, projectId } = require('../src/phone');
const { attachment, MAX_BYTES } = require('../src/member-quarantine');

test('desktop grants a project, the phone cannot change it or receive owner events', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-member-'));
  const folder = '/private/measurements', project = projectId(folder);
  const calls = [], actions = {
    folderFor: id => id === project && folder,
    listRequests: async () => [{ id: 'r', text: 'private' }],
    memberRound: () => ({ round: 2, keys: ['score'], private: 'hidden' }),
    memberManual: (...args) => calls.push(args),
    memberUpload: params => ({ actor: params.actor }),
  };
  const options = { actions, dataDir, interfaces: { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.23' }] } };
  const link = new PhoneLink(options);
  t.after(async () => { await link.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const { port } = await link.start(0, '127.0.0.1');
  assert.throws(() => link.pairing({ role: 'member' }));
  const pair = link.pairing({ role: 'member', projects: [project] });
  const auth = link._pair({ code: pair.short, role: 'owner', projects: [] });
  const headers = { Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' };
  const call = (name, body) => fetch('http://127.0.0.1:' + port + '/api/' + name, { headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body) });
  assert.equal(auth.role, 'member');
  assert.equal(new PhoneLink(options).devices()[0].role, 'member');
  assert.equal((await call('events')).status, 403);
  for (const name of ['assistant', 'answer', 'ask-answer', 'projects', 'push', 'inbox', 'merge', 'research-choice', 'start'])
    assert.equal((await call(name, {})).status, 403, name);
  const ref = { project, request: 'r', round: 2 };
  assert.deepEqual(await (await call('state', {})).json(), { role: 'member', tasks: [{ ...ref, label: 'measurements', keys: ['score'] }] });
  const input = { ...ref, values: { score: '3 4' } };
  for (const patch of [{ project: projectId('/other') }, { request: 's' }, { round: 1 }, { values: { cmd: 'evil' } }])
    assert.equal((await call('manual', { ...input, ...patch })).status, 403);
  const pdf = { mediaType: 'application/pdf', data: Buffer.from('%PDF-test').toString('base64') };
  assert.deepEqual(await (await call('member-upload', { ...ref, ...pdf, actor: 'other' })).json(), { actor: auth.phone });
  assert.equal((await call('manual', input)).status, 200);
  assert.deepEqual(calls, [[folder, 'r', 2, input.values]]);
  assert.equal(link._resume(link._handoff(link.phones[0])).role, 'member');
  link.forget(auth.phone);
  assert.equal((await call('manual', input)).status, 401);
  assert.equal(link._pair({ code: link.pairing().short, role: 'member' }).role, 'owner');
});
test('canonical base64, signature and five MiB cap precede quarantine', () => {
  const mediaType = 'image/jpeg', data = '/9j/';
  assert.deepEqual(attachment({ mediaType, data, path: '/tmp/evil' }), { mediaType, data });
  for (const other of [data + '!', 'AAAA', Buffer.alloc(MAX_BYTES + 1).toString('base64')])
    assert.throws(() => attachment({ mediaType, data: other }));
  assert.throws(() => attachment({ mediaType: 'image/svg+xml', data }));
});
