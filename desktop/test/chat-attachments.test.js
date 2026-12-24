'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AttachmentStore, validateAttachments, MAX_BYTES } = require('../src/attachments');
const { IdeaInbox } = require('../src/idea-inbox');
const { Experts } = require('../src/experts');
const { planter } = require('../src/idea-actions');
const { topicManager, topicPlan } = require('../src/research-topic');
const { FloorStore } = require('../src/floors');
const file = (name, bytes, mime = 'application/octet-stream') => ({ name, dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}` });
const png = file('设计.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uCEAAAAASUVORK5CYII=', 'base64'), 'image/png');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-files-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new AttachmentStore(path.join(root, 'attachments')) };
}
test('files and images follow a chat to a request and the AI receives actual bytes in its isolated folder', t => {
  const { root, store } = fixture(t);
  const key = store.capture([file('../../需求.md', '数据只存在本机。\n按钮叫保存。', 'text/markdown'), png, file('资料.pdf', '%PDF-1.4\nexample')]);
  assert.equal(store.capture(key), key);
  store.attachFrom(key, 'req-1'); store.attachFrom(key, 'req-1');
  assert.equal(store.list('req-1').length, 3, 'routing retries do not duplicate references');
  const target = path.join(root, 'isolated'); fs.mkdirSync(target);
  const prompt = store.stageInto('req-1', target);
  assert.match(prompt, /数据只存在本机/); assert.match(prompt, /ref-2.png/);
  assert.equal(fs.readFileSync(path.join(target, '.super-agent-refs/ref-1.md'), 'utf8'), '数据只存在本机。\n按钮叫保存。');
  assert.deepEqual(fs.readFileSync(path.join(target, '.super-agent-refs/ref-2.png')), Buffer.from(png.dataUrl.split(',')[1], 'base64'));
  assert.equal(store.list(key)[0].name.includes('/'), false);
  assert.throws(() => store.capture('../somewhere'), /找不到/);
  assert.throws(() => store.capture('chat-00000000-0000-0000-0000-000000000000'), /找不到/);
});
test('invalid batches, oversized files and credentials do not partly publish attachments', t => {
  const { store } = fixture(t);
  for (const batch of [
    [png, file('broken.pdf', 'not PDF')], [png, file('program.exe', 'binary')],
    [file('empty.md', '')], [file('huge.md', Buffer.alloc(MAX_BYTES + 1, 65))],
    Array(5).fill(png), [file('pretend.png', 'not an image')], [file('broken.txt', Buffer.from([0xff]))],
    [file('secret.txt', '-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----')],
  ]) {
    assert.throws(() => store.save('req', batch));
    assert.deepEqual(store.list('req'), []);
    assert.equal(fs.existsSync(store.dirFor('req')), false);
  }
  assert.equal(validateAttachments([file('table.csv', 'step,value\n1,0.4'), file('document.docx', Buffer.from([80,75,3,4,0]))]).length, 2);
});
test('pre-existing screenshot records remain viewable and removable', t => {
  const { store } = fixture(t); store.save('legacy', [png]);
  const meta = store.readMeta('legacy'); delete meta[0].kind; delete meta[0].size; store.writeMeta('legacy', meta);
  assert.equal(store.list('legacy')[0].kind, 'image');
  assert.match(store.list('legacy')[0].dataUrl, /^data:image\/png/);
  assert.deepEqual(store.remove('legacy', meta[0].id), []);
});
test('idea attachments survive short replies and reach planning before work begins', async t => {
  const { root, store } = fixture(t), seen = [];
  const key = store.capture([file('需求.txt', '想做一个喝水记录')]);
  const inbox = new IdeaInbox(path.join(root, 'ideas.json'), { experts:new Experts(path.join(root, 'experts.json')), projects: async () => [], vault: () => null,
    mergeReferences:(previous,latest)=>{store.attachFrom(latest,previous);return previous;},
    model: async (_p, _s, _r, options) => { seen.push(options); return { output: '<<<IDEA_JSON\n' + JSON.stringify({kind:'idea',title:'喝水记录',understanding:'记饮水量',reply:'给自己记录喝水，对吗？'}) + '\nIDEA_JSON>>>', by:'假模型' }; },
  });
  const first = await inbox.turn({ text: '想做个记录喝水的东西', attachmentKey:key });
  await inbox.turn({ text: '给自己', ref:first.card });
  assert.deepEqual(seen.map(s => s.attachmentKey), [key,key]);
  const more = store.capture([png]);
  await inbox.turn({text:'还有这张图',ref:inbox.list()[0],attachmentKey:more});
  assert.equal(seen.at(-1).attachmentKey,more);
  assert.equal(seen.at(-1).priorAttachmentKey,key);
  assert.equal(store.list(key).length,2);
  const card = inbox.cards[first.card.id]; assert.equal(card.attachmentKey, key);
  card.facts.first = {value:'记录喝水'}; card.options = {repo:null}; card.experts = []; card.addFloor = null;
  const project = path.join(root,'project'); fs.mkdirSync(project); card.target = 'existing'; card.scope = 'existing';
  const plant = planter({ home:()=>root, folderFor:()=>project, settings:{}, backend:()=>({request:async()=>[{id:'request'}]}),
    building:{checkFloor(){},floors:{floorOf:()=>null},placed:async()=>assert.equal(store.list('request').length,2), experts:{seat(){}}},
    attachReferences:(source,request)=>store.attachFrom(source,request),log(){},notify(){},publish(){} });
  await plant(card,()=>{});
  assert.equal(store.list('request')[0].name, '需求.txt');
});
test('research topic references reach all three floors before the first survey starts', async t => {
  const { root, store } = fixture(t), folder = path.join(root,'project'); fs.mkdirSync(folder);
  const floors = new FloorStore(path.join(root,'floors.json'));
  const key = store.capture([file('数据.csv','run,score\n1,20')]);
  let started = false;
  const manager = topicManager({ floors, backend:()=>({request:async method => method === 'request.list' ? [] : ['survey','research','writing'].map(id=>({id}))}),
    attachRefs:(source,request)=>store.attachFrom(source,request),notify(){},
    startFloor:async()=>{ for(const id of ['survey','research','writing']) assert.equal(store.list(id).length,1); started=true; } });
  await manager.confirm(folder,{...topicPlan('研究刹车'),attachmentKey:key},{});
  assert.equal(started,true);
});
test('automatic cleanup removes unused copies but never one a request, message or card still names', t => {
  const { root, store } = fixture(t);
  const { idsIn } = require('../src/attachments');
  const DAY = 24 * 3600 * 1000;
  const age = (key, days) => { const dir = store.dirFor(key); const when = new Date(Date.now() - days * DAY);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), when, when); fs.utimesSync(dir, when, when); };
  const used = store.capture([png]);          // still on an idea card
  const old = store.capture([png]);           // sent long ago, nobody mentions it
  const fresh = store.capture([png]);         // sent just now, a reply may still be using it
  store.attachFrom(old, 'req-live'); store.attachFrom(old, 'req-gone');
  for (const k of [used, old, 'req-live', 'req-gone']) age(k, 30);
  const keep = idsIn({ cards: { i1: { attachmentKey: used } } }, new Set(['req-live']));
  // a request list that could not be read: only chat captures may go
  let done = store.sweep({ keep, complete: false });
  assert.equal(done.removed, 1);
  assert.equal(store.list(old).length, 0); assert.equal(store.list('req-gone').length, 1);
  done = store.sweep({ keep });
  assert.equal(done.removed, 1);
  assert.equal(store.list('req-gone').length, 0);
  assert.equal(store.list(used).length, 1); assert.equal(store.list('req-live').length, 1); assert.equal(store.list(fresh).length, 1);
  // sending a kept handle again counts as fresh use
  age(fresh, 30); store.capture(fresh);
  assert.equal(store.sweep({ keep: new Set() }).removed, 2, 'only the copies no one uses go (fresh is protected by its new use)');
  assert.equal(store.list(fresh).length, 1);
  // over the size limit: oldest unused first, recent ones and used ones stay
  const a = store.capture([png]), b = store.capture([png]);
  age(a, 3); age(b, 2); age(fresh, 1);
  const c = store.capture([png]);
  done = store.sweep({ keep: new Set([b]), maxBytes: 1 });
  assert.equal(done.removed, 2, 'a and fresh are unused and quiet for over an hour');
  assert.equal(store.list(a).length, 0); assert.equal(store.list(fresh).length, 0);
  assert.equal(store.list(b).length, 1); assert.equal(store.list(c).length, 1, 'just sent: kept even over the limit');
  // stray bytes no index names (a crash mid-save) are dropped from kept folders; foreign folders are never touched
  fs.writeFileSync(path.join(store.dirFor(b), 'img-stray.png'), 'x'); age(b, 2);
  fs.mkdirSync(path.join(root, 'attachments', 'not-ours'));
  store.sweep({ keep: new Set([b]) });
  assert.equal(fs.existsSync(path.join(store.dirFor(b), 'img-stray.png')), false);
  assert.equal(fs.existsSync(path.join(root, 'attachments', 'not-ours')), true);
  assert.equal(store.list(b).length, 1);
});

test('关系未定时只暂存旧卡与本轮附件给 AI 看，不修改任何卡片的私有附件', t => {
  const { root, store } = fixture(t);
  const old=store.capture([file('已有资料.txt','原卡资料')]);
  const fresh=store.capture([png]);
  const oldMeta=structuredClone(store.readMeta(old)), freshMeta=structuredClone(store.readMeta(fresh));
  const stage=path.join(root,'ai-stage');fs.mkdirSync(stage);
  const prompt=store.stageInto([old,fresh,old],stage);
  assert.match(prompt,/已有资料.txt/);
  assert.equal(fs.readdirSync(path.join(stage,require('../src/attachments').REF_DIR)).length,2);
  assert.deepEqual(store.readMeta(old),oldMeta);
  assert.deepEqual(store.readMeta(fresh),freshMeta);
});

const jpeg = n => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, n)]).toString('base64');
const recording = (name = '点保存.mov', more = {}) => ({ name, video: { seconds: 65.5, frames: [{ at: 0, dataUrl: jpeg(1) }, { at: 2.4, dataUrl: jpeg(2) }, { at: 65.4, dataUrl: jpeg(3) }], ...more } });
test('a recording is kept as its pictures with their times, travels to a request, and the AI gets them in order', t => {
  const { root, store } = fixture(t), key = store.capture([png, recording()]);
  assert.equal(store.hasImages(store.capture([recording()])), true, 'it needs an AI that can see');
  store.attachFrom(key, 'req-1');
  store.save('req-2', store.list(key));   // handed on the way main.js does: what list gives can be saved again
  for (const id of ['req-1', 'req-2']) {
    const target = path.join(root, id); fs.mkdirSync(target);
    const prompt = store.stageInto(id, target);
    assert.match(prompt, /录屏（点保存\.mov），长 1:05\.5/);
    assert.match(prompt, /0:00\.0 \.super-agent-refs\/ref-2-01\.jpg\n  0:02\.4 \S+ref-2-02\.jpg\n  1:05\.4 \S+ref-2-03\.jpg/);
    const refs = path.join(target, '.super-agent-refs');
    assert.deepEqual(fs.readdirSync(refs).sort(), ['ref-1.png', 'ref-2-01.jpg', 'ref-2-02.jpg', 'ref-2-03.jpg']);
    assert.equal(fs.readFileSync(path.join(refs, 'ref-2-02.jpg')).toString('base64'), jpeg(2).split(',')[1]);
  }
  // cleanup knows its pictures are named, and removing it removes them all
  const dir = store.dirFor('req-1'), when = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), when, when);
  store.sweep({ keep: new Set(['req-1']) });
  assert.equal(store.list('req-1')[1].video.frames.length, 3);
  store.remove('req-1', store.list('req-1')[1].id);
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.jpg')).length, 0);
});
test('a recording is refused whole, unreadable, out of order, too long or with too many pictures', t => {
  const { store } = fixture(t);
  for (const bad of [file('整段.mp4', 'raw video'), recording('假的.pdf'), recording('a.mp4', { frames: [] }), recording('a.mp4', { seconds: 9999 }),
    recording('a.mp4', { frames: [{ at: 3, dataUrl: jpeg(1) }, { at: 1, dataUrl: jpeg(2) }] }), recording('a.mp4', { frames: [{ at: 0, dataUrl: png.dataUrl }] }),
    recording('a.mp4', { frames: Array(13).fill({ at: 0, dataUrl: jpeg(1) }) })]) {
    assert.throws(() => store.save('req', [bad]), /[一-鿿]/);
    assert.deepEqual(store.list('req'), []);
  }
});
test('which moments of a recording are kept: the changes, the first and last, never more than allowed', () => {
  const { pick } = require('../src/renderer/video-frames.js');
  const look = (at, v) => ({ at, grey: new Uint8Array(100).fill(v) });
  assert.deepEqual(pick([0, 1, 2, 3, 4, 5].map(i => look(i, i < 3 ? 0 : 200)), 12), [0, 3, 5]);
  const busy = Array.from({ length: 100 }, (_, i) => look(i, i % 2 ? 0 : 200)), kept = pick(busy, 12);
  assert.equal(kept.length, 12); assert.equal(kept[0], 0); assert.equal(kept.at(-1), 99);
  assert.ok(kept.every((k, i) => !i || k > kept[i - 1]));
  assert.ok(Math.max(...kept.slice(1).map((k, i) => k - kept[i])) < 30, 'no long stretch goes missing');
  assert.deepEqual(pick([look(0, 1)], 12), [0]);
});
