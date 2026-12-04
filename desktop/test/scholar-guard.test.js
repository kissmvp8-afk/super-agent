'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ScholarGuard, isGoogleBlock, MIN_GAP_MS, HOUR_PAGES, COOL_MS, COOL_MAX_MS } = require('../src/scholar-guard');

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

test('a block stops automatic searches for hours, doubling, remembered across restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const file = path.join(dir, 'nested', 'guard.json');
  let t = 5_000_000;
  const g = new ScholarGuard({ file, now: () => t });
  assert.equal(g.blocked(), t + COOL_MS);
  assert.equal(g.blocked(), t + COOL_MS, 'the same block seen again adds no strike');
  const again = new ScholarGuard({ file, now: () => t + 1000 });
  const no = again.check();
  assert.equal(no.ok, false);
  assert.equal(no.cooling, true);
  assert.match(no.reason, /6 小时内不再自动查/);
  t += COOL_MS + 1;
  const g2 = new ScholarGuard({ file, now: () => t });
  assert.equal(g2.check().ok, true);
  assert.equal(g2.blocked(), t + 2 * COOL_MS);
  t += 2 * COOL_MS + 1;
  let span = 0;
  for (let i = 0; i < 6; i++) { span = g2.blocked() - t; t += span + 1; }
  assert.equal(span, COOL_MAX_MS);
  g2.answered();
  assert.equal(new ScholarGuard({ file, now: () => t }).state.strikes, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an unreadable state file starts clean', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholar-guard-'));
  const file = path.join(dir, 'guard.json');
  fs.writeFileSync(file, '{not json');
  assert.equal(new ScholarGuard({ file }).check().ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
