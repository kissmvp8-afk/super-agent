'use strict';
// permits.js: start approvals and their scopes, habits learned from the user's approvals, the red lines, and the quota throttle lifts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PermitStore, LEARN_AFTER, RULE_IDLE_DAYS, HOURS_MS, PROJECT_MS } = require('../src/permits');

const DAY = 24 * 3600 * 1000;
function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permits-'));
  const clock = { t: 1_800_000_000_000 };
  const file = path.join(dir, 'permits.json');
  const s = new PermitStore(file, { now: () => clock.t });
  return { s, clock, file, again: () => new PermitStore(file, { now: () => clock.t }) };
}

test('scopes: two hours never covers a later start, a request permit ends with its request, a project permit lasts 7 days', () => {
  const { s, clock } = store();
  const hours = s.grant('hours', '/p', 'r1');
  assert.strictEqual(hours.until, clock.t + HOURS_MS);
  assert.strictEqual(s.covering('/p', 'r1'), null);

  const req = s.grant('request', '/p', 'r1');
  assert.strictEqual(req.until, null);
  assert.strictEqual(s.covering('/p', 'r1').id, req.id);
  assert.strictEqual(s.covering('/p', 'r2'), null);
  s.finished('r1');
  assert.strictEqual(s.covering('/p', 'r1'), null);

  const proj = s.grant('project', '/p', 'r2');
  assert.strictEqual(proj.until, clock.t + PROJECT_MS);
  assert.strictEqual(s.covering('/p', 'anything').id, proj.id);
  assert.strictEqual(s.covering('/other', 'anything'), null);
  assert.strictEqual(PermitStore.seconds(proj, clock.t), PROJECT_MS / 1000);
  clock.t += PROJECT_MS + 1;
  assert.strictEqual(s.covering('/p', 'anything'), null);
});

test('revoking ends a permit at once and is logged', () => {
  const { s } = store();
  const p = s.grant('project', '/p', 'r1');
  assert.strictEqual(s.revoke(p.id).endReason, 'revoked');
  assert.strictEqual(s.covering('/p', 'r1'), null);
  assert.strictEqual(s.revoke(p.id), null);
  assert.ok(s.list().log.some(e => e.decision === 'revoked'));
});

test(LEARN_AFTER + ' approvals in a row in one project become a rule; a no clears the streak and the rule', () => {
  const { s } = store();
  for (let i = 1; i < LEARN_AFTER; i++) {
    assert.strictEqual(s.record('apply', '/p', 'r', true, 'x').learned, null);
    assert.strictEqual(s.decide('apply', '/p').ask, true);
  }
  const { learned } = s.record('apply', '/p', 'r', true, 'x');
  assert.ok(learned);
  const d = s.decide('apply', '/p');
  assert.strictEqual(d.ask, false);
  assert.strictEqual(s.decide('apply', '/other').ask, true);   // learned per project
  s.used(d.rule, '/p', 'r', 'auto');
  assert.strictEqual(s.list().rules[0].uses, 1);

  s.record('apply', '/p', 'r', false, 'no');
  assert.strictEqual(s.decide('apply', '/p').ask, true);
  assert.strictEqual(s.list().rules.length, 0);
  assert.strictEqual(s.record('apply', '/p', 'r', true, 'x').learned, null);   // the streak starts over
});

test('red lines are always asked and never learned', () => {
  const { s } = store();
  for (const cat of ['delete', 'outside', 'paid', 'secrets', 'irreversible']) {
    for (let i = 0; i < LEARN_AFTER + 2; i++) assert.strictEqual(s.record(cat, '/p', 'r', true, 'x').learned, null);
    assert.deepStrictEqual(s.decide(cat, '/p'), { ask: true, red: true });
  }
  assert.strictEqual(s.list().rules.length, 0);
  assert.throws(() => s.decide('nonsense', '/p'));
});

test('rules can be widened to every project, revoked, and lapse after ' + RULE_IDLE_DAYS + ' idle days', () => {
  const { s, clock } = store();
  for (let i = 0; i < LEARN_AFTER; i++) s.record('deps', '/p', 'r', true, 'x');
  const rule = s.list().rules[0];
  s.widen(rule.id);
  assert.strictEqual(s.decide('deps', '/elsewhere').ask, false);
  s.revokeRule(rule.id);
  assert.strictEqual(s.decide('deps', '/p').ask, true);

  for (let i = 0; i < LEARN_AFTER; i++) s.record('commands', '/p', 'r', true, 'x');
  assert.strictEqual(s.decide('commands', '/p').ask, false);
  clock.t += RULE_IDLE_DAYS * DAY + 1;
  assert.strictEqual(s.decide('commands', '/p').ask, true);
});

test('throttle lifts last until the given time (at most 7 days) and can be restored', () => {
  const { s, clock } = store();
  assert.strictEqual(s.lifted('claude'), false);
  s.lift('claude', clock.t + 3600 * 1000);
  assert.strictEqual(s.lifted('claude'), true);
  s.unlift('claude');
  assert.strictEqual(s.lifted('claude'), false);
  s.lift('claude', clock.t + 30 * DAY);
  clock.t += 7 * DAY + 1;
  assert.strictEqual(s.lifted('claude'), false);
  assert.throws(() => s.lift('claude', 'soon'));
});

test('everything survives a restart; a broken file starts empty', () => {
  const { s, again, file } = store();
  const p = s.grant('project', '/p', 'r1');
  const t = again();
  assert.strictEqual(t.covering('/p', 'r9').id, p.id);
  fs.writeFileSync(file, '{not json');
  assert.deepStrictEqual(again().list().permits, []);
});

test('work the closing cut off goes on under any approval still alive, the 2 hours only as long as they last', () => {
  const { s, clock } = store();
  const p = s.grant('hours', '/p', 'r1');
  assert.strictEqual(s.covering('/p', 'r1'), null);
  assert.strictEqual(s.continuing('/p', 'r1').id, p.id);
  assert.strictEqual(s.continuing('/p', 'r2'), null);
  clock.t += 90 * 60 * 1000;
  assert.strictEqual(PermitStore.seconds(p, clock.t), 30 * 60);
  clock.t += 31 * 60 * 1000;
  assert.strictEqual(s.continuing('/p', 'r1'), null);
});

test('bad input is refused', () => {
  const { s } = store();
  assert.throws(() => s.grant('forever', '/p', 'r'));
  assert.throws(() => s.grant('hours', '', 'r'));
  assert.throws(() => s.record('apply', '', 'r', true, 'x'));
});

test('repeated one-off delivery confirmations never become a standing permission', () => {
  const { s } = store();
  for (let n = 0; n <= LEARN_AFTER; n++) {
    assert.equal(s.record('apply', '/p', 'r', true, '交付', 'page', { once: true }).learned, null);
  }
  assert.equal(s.decide('apply', '/p').ask, true);
});
