'use strict';
// 软件自己打开配对过的浏览器，打不开就换 AI 联网检索 (paired-browser.js, gemini-member-surveys.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: flush } = require('node:timers/promises');
const { PairedBrowser } = require('../src/paired-browser');
const { Documents } = require('../src/documents');
const { GeminiMemberSurveys } = require('../src/gemini-member-surveys');

const CHROME = '/Applications/Google Chrome.app';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

test('Mac: the browser at the other end of the connection is found, and opened behind the other windows', async () => {
  const ran = [];
  const b = new PairedBrowser({ platform: 'darwin', self: 7, home: '/Users/me', exists: p => p === CHROME, run: async (file, args) => {
    ran.push([file, ...args]);
    if (file.endsWith('lsof')) return 'p7\nf20\np99\nf31\n';
    if (file.endsWith('ps')) { assert.equal(args.at(-1), '99', 'never the app itself'); return CHROME + '/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper\n'; }
    return '';
  } });
  assert.equal(await b.identify(50123), CHROME);
  assert.equal(await b.open(CHROME), true);
  assert.deepEqual(ran.at(-1), ['/usr/bin/open', '-g', '-a', CHROME]);
  assert.equal(await b.open('/Applications/Gone.app'), true, 'moved away or never learned: the usual one');
  assert.equal(ran.at(-1).at(-1), CHROME);
  assert.equal(await b.identify('1; rm'), null);
});

test('Windows: the path goes to PowerShell beside the script, never inside it; nothing installed is a plain false', async () => {
  const ran = [];
  const make = exists => new PairedBrowser({ platform: 'win32', env: {}, self: 7, exists, run: async (_file, args, env) => { ran.push({ script: args.at(-1), env }); return EDGE + '\r\n'; } });
  assert.equal(await make(() => true).identify(50123), EDGE);
  assert.equal(await make(() => true).open(EDGE), true);
  assert.equal(ran.at(-1).env.SUPER_AGENT_BROWSER, EDGE);
  assert.ok(!ran.at(-1).script.includes('msedge'));
  assert.equal(await make(() => false).open(EDGE), false);
  assert.equal(await new PairedBrowser({ platform: 'linux' }).open(EDGE), false);
});

const question = '比较公开试验中的轨迹误差';
async function survey(t, { held = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-browser-')), project = path.join(dir, 'project');
  const w = { time: Date.now(), opened: [], switched: [], away: [], held, project };
  const docs = w.docs = new Documents({ dir: path.join(dir, 'documents'), manager: {}, changed: s => service.track(s),
    deepResearch: async s => {
      if (!s.memberAway) return service.begin(s, question, 'normal');
      w.away.push(s.memberAway);
      return { by: null, tried: [{ by: 'gemini-member', error: s.memberAway }] };
    },
    fieldReview: async () => ({ verdict: 'pivot', reason: '需要确认角度', papers: 1 }) });
  docs.heldWork = { has: () => w.held };
  const service = w.service = new GeminiMemberSurveys({ dir, port: 0, now: () => w.time, documents: docs, floors: { floorOf: () => ({ template: 'survey' }) },
    browser: { identify: async () => CHROME, open: async place => { w.opened.push(place); return true; } }, switched: (...a) => w.switched.push(a) });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  w.http = async (route, body, token) => (await fetch('http://127.0.0.1:' + service.status().port + '/v1/' + route, { method: 'POST',
    headers: { Origin: 'chrome-extension://' + 'c'.repeat(32), 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
  const { code } = await service.pair();
  w.token = (await w.http('pair', { code })).token;
  await flush();
  docs.create(project, 'survey1', 'survey', question);
  w.held = false;
  await docs.start('survey1');
  await flush();
  w.held = held;
  // the look round the timer takes, every 15 seconds
  w.pass = async seconds => { for (let i = 0; i < seconds; i += 15) { w.time += 15000; service.refresh(); await flush(); } };
  w.doc = () => docs.get('survey1');
  return w;
}

test('a closed browser is opened by the app; when it answers, the survey stays with it', async t => {
  const w = await survey(t);
  assert.equal(w.service.bridge.browser, CHROME, 'learned from the connection itself');
  await w.pass(60);
  assert.deepEqual(w.opened, []);
  await w.pass(30);
  assert.deepEqual(w.opened, [CHROME]);
  assert.match(w.doc().deep.reason, /正在打开配对的浏览器/);
  await w.pass(60);
  assert.equal((await w.http('next', {}, w.token)).job.question, question);
  await flush();
  assert.equal(w.doc().deep.reason, undefined);
  await w.pass(60);
  assert.equal(w.opened.length, 1);
  assert.equal(w.doc().deep.status, 'waiting');
  assert.deepEqual(w.switched, []);
});

test('a browser that does not come back: the survey goes on by web search, said once, and a late browser gets nothing', async t => {
  const w = await survey(t);
  await w.pass(240);
  await w.docs.start('survey1');
  assert.equal(w.opened.length, 1);
  assert.deepEqual(w.switched, [[w.project, 'survey1']]);
  assert.equal(w.away.length, 1);
  assert.equal(w.doc().memberAway, undefined, 'only for this research');
  assert.equal(w.doc().deep.status, 'none');
  assert.equal(w.doc().field.status, 'asked', 'the step after it was reached');
  assert.equal(w.service.bridge.job(w.project, 'survey1').phase, 'skipped');
  assert.equal((await w.http('next', {}, w.token)).job, null);
});

test('sleep is not silence, and work the person stopped neither opens a browser nor goes on', async t => {
  const w = await survey(t, { held: true });
  await w.pass(300);
  assert.deepEqual([w.opened, w.switched], [[], []]);
  assert.equal(w.doc().deep.status, 'waiting');
  w.held = false;
  await w.pass(60);
  assert.deepEqual(w.opened, []);
  w.time += 8 * 3600e3;   // the computer slept with the browser about to be opened
  w.service.refresh(); await flush();
  assert.deepEqual([w.opened, w.switched], [[], []]);
  await w.pass(90);
  assert.equal(w.opened.length, 1);
  w.time += 8 * 3600e3;   // and again while it was opening
  w.service.refresh(); await flush();
  assert.deepEqual(w.switched, []);
});
