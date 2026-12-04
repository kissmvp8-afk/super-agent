'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScholarGuard, isGoogleBlock, limitPerRun, MIN_GAP_MS, HOUR_PAGES, RUN_PAGES } = require('../src/scholar-guard');

test('isGoogleBlock tells Google\'s robot page from normal pages', () => {
  assert.equal(isGoogleBlock('https://scholar.google.com/scholar?hl=en&q=x', 'Sorry...'), true);
  assert.equal(isGoogleBlock('https://www.google.com/sorry/index?continue=x', ''), true);
  assert.equal(isGoogleBlock('https://www.google.com.hk/sorry/index', 'Google'), true);
  assert.equal(isGoogleBlock('https://scholar.google.com/scholar?q=x', 'x - Google Scholar'), false);
  assert.equal(isGoogleBlock('https://example.com/sorry/', 'Sorry...'), false);
  assert.equal(isGoogleBlock('https://evilgoogle.com/sorry/', ''), false);
  assert.equal(isGoogleBlock('not a url', 'Sorry...'), false);
});

test('pages are spaced out and capped per hour', () => {
  let t = 1_000_000;
  const g = new ScholarGuard({ now: () => t, random: () => 0 });
  assert.deepEqual(g.check(), { ok: true });
  assert.equal(g.waitMs(), 0);
  g.opened();
  assert.equal(g.waitMs(), MIN_GAP_MS);
  t += MIN_GAP_MS;
  assert.equal(g.waitMs(), 0);
  for (let i = 1; i < HOUR_PAGES; i++) { g.opened(); t += MIN_GAP_MS; }
  const capped = g.check();
  assert.equal(capped.ok, false);
  assert.match(capped.reason, /其他论文库/);
  t += 60 * 60 * 1000;
  assert.equal(g.check().ok, true);
});

test('a failure stops automatic searches for good, across restarts, until the person resumes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const file = path.join(dir, 'nested', 'guard.json');
  let t = 5_000_000;
  const g = new ScholarGuard({ file, now: () => t });
  assert.equal(g.stoppedReason(), null);
  g.blocked();
  g.stop('another failure');
  assert.match(g.stoppedReason(), /自动访问拦了/, 'the first failure is the one remembered');
  t += 365 * 24 * 60 * 60 * 1000;
  const again = new ScholarGuard({ file, now: () => t });
  const no = again.check();
  assert.equal(no.ok, false);
  assert.equal(no.stopped, true);
  assert.match(no.reason, /已停用.*重新勾选/);
  again.resume();
  assert.equal(new ScholarGuard({ file, now: () => t }).check().ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a cooldown left by the older version becomes a stop', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const file = path.join(dir, 'guard.json');
  fs.writeFileSync(file, JSON.stringify({ until: 2_000, strikes: 1, pages: [], last: 0 }));
  assert.equal(new ScholarGuard({ file, now: () => 1_000 }).check().stopped, true);
  assert.equal(new ScholarGuard({ file, now: () => 3_000 }).check().ok, true, 'an expired cooldown is not a stop');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('one research run asks Scholar at most three times', async () => {
  let calls = 0;
  const search = limitPerRun(async q => { calls++; return [q]; });
  const got = [];
  for (let i = 0; i < 6; i++) got.push(await search('q' + i));
  assert.equal(RUN_PAGES, 3);
  assert.equal(calls, 3);
  assert.deepEqual(got, [['q0'], ['q1'], ['q2'], [], [], []]);
  let next = 0;
  const fresh = limitPerRun(async () => { next++; return []; });
  await fresh(); assert.equal(next, 1, 'a new run gets its own three');
});

test('an unreadable state file starts clean', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const file = path.join(dir, 'guard.json');
  fs.writeFileSync(file, '{not json');
  assert.equal(new ScholarGuard({ file }).check().ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('设置 shows a stopped Scholar unticked with its reason, and ticking it again resumes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const handlers = new Map();
  const g = new ScholarGuard({ file: path.join(dir, 'guard.json') });
  const settings = { roles: {}, projects: [], notesVault: () => null, surveyPapers: 20, surveyDepth: 'standard', surveyEngine: 'gemini',
    scholarSearch: true, setScholarSearch(on) { this.scholarSearch = on; } };
  require('../src/floor-actions').register({
    dataDir: dir, projectInfo: () => null, handle: (name, action) => handlers.set(name, action),
    settings, send() {}, notify() {}, agents: () => [], searchScholar: async () => [], scholarGuard: () => g,
  });
  const papers = (...a) => handlers.get('papers:settings')(...a);
  assert.equal((await papers('view')).scholar, true);
  g.blocked();
  const off = await papers('view');
  assert.equal(off.scholar, false);
  assert.match(off.scholarStopped, /自动访问拦了/);
  const on = await papers('scholar', true);
  assert.equal(on.scholar, true);
  assert.equal(on.scholarStopped, null);
  assert.equal(g.check().ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
