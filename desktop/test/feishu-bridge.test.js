'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { create } = require('../src/chat-ask');
const { createBridge, TTL } = require('../src/feishu-bridge');
const { RED, PermitStore, LEARN_AFTER } = require('../src/permits');
const owner = 'ou_owner', ref = 'om_original';
function setup(t) {
  let time = 1000, bridge;
  const now = () => time;
  const ask = create({ now, dialog: { showMessageBox() { throw Error('unexpected native fallback'); } },
    getWindow: () => ({ webContents: { id: 1 } }), onChange: items => bridge?.sync(items) });
  ask.ready(1);
  bridge = createBridge({ owner, ask, now });
  t.after(() => { bridge.stop(); ask.cancelAll(); });
  const prompt = permitCategory => ask.dialog.showMessageBox({ permitCategory, buttons: ['继续', '取消'],
    message: 'private', detail: 'sensitive' });
  return { ask, hub: bridge.hub, prompt, expire: () => { time += TTL; } };
}
test('channel callback needs owner, delivered message, pending one-time id and an option', async t => {
  const { submitClick, render } = await import('../../integrations/feishu/channel.ts');
  const { hub, prompt } = setup(t);
  const result = prompt('apply'), { card } = await hub.nextCard();
  const wire = JSON.stringify(render(card));
  assert.doesNotMatch(wire, /private|sensitive/);
  assert.match(wire, /callback/);
  const click = (operator_id = owner, message_id = ref, choice = 0) => submitClick(JSON.stringify({
    operator_id, message_id, action_value: JSON.stringify({ card: card.id, choice }),
  }), hub);
  assert.equal((await click()).changed, false);
  await hub.delivered(card.id, 1, ref);
  assert.equal((await click('ou_other')).changed, false);
  assert.equal((await click(owner, 'wrong')).changed, false);
  assert.equal((await click(owner, ref, 2)).changed, false);
  assert.equal((await click()).changed, true);
  assert.equal((await result).via, 'feishu');
  assert.equal((await click()).changed, false);
  const closed = (await hub.nextCard()).card;
  assert.deepEqual([closed.state, closed.ref, closed.version], ['closed', ref, 2]);
});
test('expired or locally settled prompts never execute a stale answer', async t => {
  const { ask, hub, prompt, expire } = setup(t);
  const result = prompt('deps'), { card } = await hub.nextCard();
  await hub.delivered(card.id, 1, ref);
  expire();
  assert.equal((await hub.answer(card.id, { by: owner, ref, choice: 0 })).changed, false);
  assert.equal(ask.pending, 1);
  ask.cancelAll();
  assert.equal((await result).response, 1);
});
for (const category of Object.keys(RED)) test(category + ' stays read-only in feishu; the paired phone may answer it, without a standing permission', async t => {
  const { render } = await import('../../integrations/feishu/channel.ts');
  const { ask, hub, prompt } = setup(t);
  prompt(category);
  const { card } = await hub.nextCard();
  assert.doesNotMatch(JSON.stringify(render(card)), /callback|private|sensitive|form_action_type/);
  await hub.delivered(card.id, 1, ref);
  assert.equal((await hub.answer(card.id, { by: owner, ref, choice: 0 })).changed, false);
  const store = new PermitStore('unused');
  store.save = () => {};
  assert.throws(() => ask.answer(ask.list()[0].id, 0, 'feishu'), /电脑/);
  assert.throws(() => store.record(category, '/p', 'r', true, '', 'feishu'), /电脑/);
  assert.equal(ask.pending, 1);
  assert.deepEqual(store.record(category, '/p', 'r', true, '', 'phone'), { learned: null });
  assert.equal(ask.answer(ask.list()[0].id, 0, 'phone'), true);
  assert.equal(ask.pending, 0);
});
test('remote approval is audited and never trains a standing rule', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-permit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PermitStore(path.join(dir, 'permits.json'));
  for (let i = 0; i <= LEARN_AFTER; i++) store.record('apply', '/p', 'r', true, 'ok', 'feishu');
  assert.equal(store.decide('apply', '/p').ask, true);
  assert.equal(store.data.log.at(-1).via, 'feishu');
});
