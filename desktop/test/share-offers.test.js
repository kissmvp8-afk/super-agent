'use strict';
// 分享到愚公，点一次就交 (share-offers.js): once per project and only when it is done; nothing leaves before the card is answered;
// what an AI is unsure about stays out; an unanswered card survives a restart without a second round of AI work.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ShareOffers, heard, check } = require('../src/share-offers');
const { PublicShares } = require('../src/public-shares');
const lib = require('../src/library');

const pkg = (name, text = 'export const id = 1;') => lib.validatePackage({ format: 1, name, summary: '做' + name, tags: [], criteria: ['能用'],
  files: { 'id.js': Buffer.from(text).toString('base64') } }, { withId: false });
const mark = (tag, v) => '<<<' + tag + '\n' + JSON.stringify(v) + '\n' + tag + '>>>';

function setup(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'share-offers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = { cards: [], uploads: [], sent: [], said: [], ai: 0, auto: false };
  const packages = { a: pkg('防重复提交'), b: pkg('报表导出'), c: pkg('内部看板', 'const token = "x";') };
  const publicShares = new PublicShares(path.join(dir, 'shares.json'), {
    runAi: async p => { log.ai++; return p.includes('LESSON_JSON')
      ? mark('LESSON_JSON', { title: '按本地日期分月', trigger: '跨时区记账', pitfalls: '- 用服务器时间', practice: '1. 先取时区', verify: '- 月底核对' })
      : mark('SUBMISSION_JSON', { submission: { type: /type 必须是 (\w+)/.exec(p)[1], problem: '问题', reproduction: '步骤' }, explanation: '一句话' }); },
    transport: { upload: async (type, content) => { if (over.fail?.(content)) throw new Error('网络断了'); log.uploads.push(content.name || content.split('\n')[0]);
      return { url: 'https://github.com/kissmvp8-afk/Yu-Gong/pull/' + log.uploads.length }; } }, confirm: async () => false });
  const services = {
    publicShares,
    ask: async p => { log.ai++; return p.includes('SHARE_PICK_JSON') ? mark('SHARE_PICK_JSON', { pick: [1, 2, 3, 4] })
      : mark('SHARE_CHECK_JSON', p.includes('内部看板') ? { ok: false, why: '像内部系统名' } : { ok: true, why: '' }); },
    review: async () => async () => mark('REDACT_JSON', { replacements: [] }),
    candidates: async () => [...Object.keys(packages).map(key => ({ kind: 'module', key, name: packages[key].name, summary: '' })), { kind: 'lesson', key: '月底会算错', name: '月底会算错' }],
    load: async c => (c.kind === 'module' ? packages[c.key] : c.key),
    busy: async () => false, canSend: async () => true, ready: () => true, projectName: () => '记账小程序',
    card: async o => { log.cards.push(o); return { response: 0, picked: [0, 1] }; },
    auto: () => log.auto, setAuto: on => { log.auto = on; },
    sent: (item, url) => log.sent.push([item.key, url]), say: news => log.said.push(news.text), ...over.services };
  const file = path.join(dir, 'offers.json');
  return { log, services, file, make: () => new ShareOffers(file, services) };
}

test('a finished project gets one card with everything; one click sends the ticked ones; it is never asked by itself again', async t => {
  const { log, make } = setup(t);
  const offers = make();
  const result = await offers.delivered('/p');
  assert.equal(log.cards.length, 1);
  const { message, share } = log.cards[0];
  assert.equal(message, '「记账小程序」做完了，有 3 件别人也用得上');
  assert.deepEqual(share.items.map(i => i.held), [false, false, true, false]);
  assert.match(share.items[2].note, /像内部系统名，先不放进去/);
  assert.equal(share.items[2].text, '');
  assert.match(share.items[0].text, /export const id[\s\S]*一起公开的说明/, 'the whole text is there to read');
  assert.equal(share.items[3].name, '按本地日期分月');
  assert.deepEqual(log.uploads, ['防重复提交', '报表导出'], 'only what was ticked');
  assert.deepEqual(log.sent.map(s => s[0]), ['a', 'b']);
  assert.equal(result.sent.length, 2);
  assert.equal(await offers.delivered('/p'), null);
  assert.equal(await make().delivered('/p'), null, 'also after a restart');
  assert.equal(log.cards.length, 1);
});

test('nothing is asked while other work goes on or nothing could be sent, and no AI is spent', async t => {
  for (const services of [{ busy: async () => true }, { canSend: async () => false }]) {
    const { log, make } = setup(t, { services });
    assert.equal(await make().delivered('/p'), null);
    assert.equal(log.ai, 0); assert.equal(log.cards.length, 0);
  }
});

test('a project with nothing worth sharing yet is not used up: a later delivery is looked at again', async t => {
  const { services, log, make } = setup(t);
  const ask = services.ask;
  services.ask = async () => mark('SHARE_PICK_JSON', { pick: [] });
  assert.equal((await make().delivered('/p')).none, true);
  services.ask = ask;
  await make().delivered('/p');
  assert.equal(log.cards.length, 1);
});

test('这次不了 sends nothing; closing the window is not an answer: the same card comes back without the AI', async t => {
  const { log, services, make } = setup(t);
  services.card = async o => { log.cards.push(o); return { response: 1, closed: true }; };
  assert.deepEqual(await make().delivered('/p'), { later: true });
  const spent = log.ai;
  services.card = async o => { log.cards.push(o); return { response: 1 }; };
  const again = make();
  await again.resume();
  assert.equal(log.cards.length, 2); assert.equal(log.ai, spent);
  assert.deepEqual(log.uploads, []);
  await make().resume();
  assert.equal(log.cards.length, 2, 'answered: gone');
});

test('what could not be sent is kept as prepared and offered again when the person says so', async t => {
  let down = true;
  const { log, make } = setup(t, { fail: c => down && c.name === '报表导出' });
  const offers = make();
  const first = await offers.said('/p', '把这次的经验分享到愚公');
  assert.equal(first.sent.length, 1); assert.equal(first.failed[0].why, '网络断了');
  assert.match(log.said.at(-1), /交了 1 件，有 1 件没交上：网络断了/);
  down = false;
  const spent = log.ai;
  await offers.said('/p', '再分享到愚公');
  assert.equal(log.ai, spent);
  assert.deepEqual(log.uploads, ['防重复提交', '报表导出']);
});

test('one thing from its own 分享 button: held back with the reason, or sent with one card', async t => {
  const { log, services, make } = setup(t);
  assert.deepEqual(await make().now({ kind: 'module', key: 'c', name: '内部看板' }), { held: '像内部系统名' });
  assert.equal(log.cards.length, 0);
  assert.match((await make().now({ kind: 'module', key: 'a', name: '防重复提交' })).url, /pull\/1$/);
  services.review = async () => null;   // no AI could desensitize
  assert.deepEqual(await make().now({ kind: 'module', key: 'b', name: '报表导出' }), { held: 'AI 脱敏没做完' });
  services.canSend = async () => false;
  await assert.rejects(make().now({ kind: 'module', key: 'a', name: '防重复提交' }), /登录 GitHub/);
});

test('the last check holds back whatever it cannot vouch for', async () => {
  const say = v => async () => v;
  assert.equal(await check('x', say(mark('SHARE_CHECK_JSON', { ok: true, why: '' }))), null);
  for (const bad of [null, 'ok', mark('SHARE_CHECK_JSON', { ok: 'yes' })]) assert.match(await check('x', say(bad)), /没能查完/);
  assert.match(await check('x', async () => { throw new Error('quota'); }), /没能查完/);
  let calls = 0;
  await check('字'.repeat(50000), async () => { calls++; return mark('SHARE_CHECK_JSON', { ok: true, why: '' }); });
  assert.equal(calls, 3, 'long content is read to its end');
  assert.match(await check('字'.repeat(200000), say('')), /太长/);
});

test('said in plain words', () => {
  for (const yes of ['把这次的经验分享到愚公', '帮我把登录模块交到愚公吧', '能不能把这个分享到公共库？', '把这个模块分享给大家', '分享一下这次的经验']) assert.equal(heard(yes), true, yes);
  for (const no of ['怎么分享到愚公？', '先不要分享到愚公', '做一个能把文章分享给朋友的功能', '给网页加个分享按钮', '分享到愚公了吗', '分析一下经验回放的作用', '']) assert.equal(heard(no), false, no);
});

test('以后默认分享: turned on together with a 分享, it sends what passed without a card, never what is held back or was once declined', async t => {
  const { services, log, make } = setup(t);
  services.card = async o => { log.cards.push(o); return { response: 1, always: true }; };
  const offers = make();
  await offers.said('/p', '分享到愚公');
  assert.equal(log.auto, false, 'a no turns nothing on');
  assert.equal(log.cards[0].share.always, true);
  await offers.delivered('/p');
  assert.equal(log.cards.length, 1, 'off: a project already asked is not asked again');
  services.card = async o => { log.cards.push(o); return { response: 0, picked: [0], always: true }; };
  await offers.said('/p', '分享到愚公');
  assert.equal(log.auto, true);
  assert.deepEqual(log.uploads, ['防重复提交']);
  await offers.delivered('/p');
  assert.deepEqual(log.uploads, ['防重复提交', '防重复提交'], '报表导出 and the lesson were not ticked: they stay here (a sent module is not a candidate in the app)');
  assert.equal(log.cards.length, 2, 'no card');
  assert.match(log.said.at(-1), /^「记账小程序」做完了，分享了 1 件到愚公$/);
  await offers.delivered('/q');
  assert.equal(log.uploads.length, 3, 'the same module declined once stays declined');
  await offers.now({ kind: 'module', key: 'b', name: '报表导出' });
  assert.equal(log.cards.at(-1).share.always, false, 'already on: not offered again');
  log.auto = false;
  await make().delivered('/r');
  assert.equal(log.cards.length, 4, 'switched off: asked again');
});
