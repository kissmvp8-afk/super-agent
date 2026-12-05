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
    model: async (_p, _s, _r, options) => { seen.push(options.attachmentKey); return { output: '<<<IDEA_JSON\n' + JSON.stringify({kind:'idea',title:'喝水记录',understanding:'记饮水量',reply:'给自己记录喝水，对吗？'}) + '\nIDEA_JSON>>>', by:'假模型' }; },
  });
  const first = await inbox.turn({ text: '想做个记录喝水的东西', attachmentKey:key });
  await inbox.turn({ text: '给自己', ref:first.card });
  assert.deepEqual(seen, [key,key]);
  const more = store.capture([png]);
  await inbox.turn({text:'还有这张图',ref:inbox.list()[0],attachmentKey:more});
  assert.equal(seen.at(-1),key);
  assert.equal(store.list(key).length,2);
  const card = inbox.cards[first.card.id]; assert.equal(card.attachmentKey, key);
  card.facts.first = {value:'记录喝水'}; card.options = {repo:null}; card.experts = []; card.addFloor = null;
  const project = path.join(root,'project'); fs.mkdirSync(project); card.target = 'existing';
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
