'use strict';
// 2026-12-14 model-routing changes (the user's list): December official prices, Grok and Kimi no longer look cheap, and dispatch
// counts how fast a subscription model eats its plan (quota-value.js perMinute), estimated from the API price until 3 timed runs.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const costs = require('../src/costs');
const providers = require('../src/providers');
const { QuotaUsage } = require('../src/quota-value');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quota-burn-'));

test('December prices: Grok dearer than Opus, Kimi above its old 0.3, GPT-6.3 Astra and GLM-5.4 priced', () => {
  assert.ok(costs.rateOf('grok', null) > costs.rateOf('claude', 'opus'));
  assert.equal(costs.TOP_RATE, costs.rateOf('claude', 'opus'));
  assert.ok(costs.rateOf('kimi', null) > 0.3);
  assert.equal(costs.tierOf('codex', 'gpt-6.3-astra'), 3);
  assert.equal(costs.rateOf('codex', 'gpt-6.2-astra'), costs.rateOf('codex', null));   // an old record: priced as the default (same price)
  assert.equal(costs.tierOf('glm', 'zhipuai/glm-5.4'), 2);
  assert.ok(costs.rateOf('glm', 'zhipuai/glm-5.3-flash') < costs.rateOf('glm', 'zhipuai/glm-5.4') / 5);
  assert.equal(providers.modelFor('glm', 'hard'), 'zhipuai/glm-5.4');
  assert.equal(providers.modelFor('glm', 'normal'), 'zhipuai/glm-5.3-flash');   // there is no GLM-5.4 Flash
  // every model a preset names has its own price, so none falls to a guess
  for (const id of ['claude', 'codex', 'antigravity', 'deepseek', 'glm'])
    for (const level of ['light', 'normal', 'hard']) {
      const model = providers.modelFor(id, level);
      if (model) assert.ok(costs.PRICES[id][model], id + ' ' + model);
    }
});

test('Kimi burns its plan fast: with nothing measured it still no longer looks cheaper than Claude Sonnet', () => {
  costs.useQuotaUsage(null);
  try {
    const kimi = costs.quotaBurn('kimi', null);
    assert.equal(kimi.source, 'prior');
    assert.ok(Math.abs(kimi.perMinute - 100 / 15) < 1e-9);   // its window empties in about 15 minutes
    assert.equal(costs.quotaBurn('claude', 'sonnet'), null);  // nothing known: no burn counted
    assert.equal(costs.quotaBurn('deepseek', 'deepseek/deepseek-flash'), null);   // pay-as-you-go: money, not quota
    assert.ok(costs.effectiveRate('kimi', null) > costs.effectiveRate('claude', 'sonnet'));
    // a Kimi window about to reset with plenty left is still free to use
    assert.equal(costs.effectiveRate('kimi', null, { left: 90, hours: 2 }), 0.01);
  } finally { costs.useQuotaUsage(null); }
});

test('after 3 timed runs the measured burn replaces the estimate; other models are estimated from the API price', () => {
  const dir = tmp();
  try {
    let now = Date.UTC(2026, 11, 14);
    const usage = new QuotaUsage(path.join(dir, 'u.json'), { now: () => now });
    const R = (at, used) => ({ status: 'ok', at, windows: [{ label: '5 小时', usedPercent: used, resetsAt: Date.UTC(2026, 11, 20) }] });
    let used = 0;
    // Claude Opus: 10 minutes take 20 points of the 5-hour window, i.e. 2 points a minute
    const opusRun = () => {
      const t = usage.begin('claude', R(now - 1000, used));
      now += 10 * 60000; used += 20;
      return usage.end(t, R(now + 1000, used), { model: 'opus', mode: 'write', finishedAt: now });
    };
    costs.useQuotaUsage(usage);
    const before = costs.effectiveRate('claude', 'opus');
    opusRun(); opusRun();
    assert.equal(usage.perMinute('claude', 'opus'), null);   // 2 runs: not yet
    assert.equal(costs.quotaBurn('claude', 'opus'), null);
    assert.equal(opusRun()[0].minutes, 10);
    assert.deepEqual(usage.perMinute('claude', 'opus'), { value: 2, n: 3 });
    assert.deepEqual(costs.quotaBurn('claude', 'opus'), { perMinute: 2, source: 'measured', n: 3 });
    assert.ok(costs.effectiveRate('claude', 'opus') > before);   // eats quota: dearer
    assert.equal(costs.effectiveRate('claude', 'opus'), costs.rateOf('claude', 'opus') * 0.3 * (1 + 2 / costs.BURN_REF));
    // Sonnet has no record: estimated from Opus by the API price (yuan per point of the same plan)
    const sonnet = costs.quotaBurn('claude', 'sonnet');
    assert.equal(sonnet.source, 'same-plan');
    assert.ok(Math.abs(sonnet.perMinute - 2 * costs.rateOf('claude', 'sonnet') / costs.rateOf('claude', 'opus')) < 1e-9);
    // Codex, another plan with nothing measured: from the other plans' yuan per point
    const codex = costs.quotaBurn('codex', 'gpt-6.3-astra');
    assert.equal(codex.source, 'other-plans');
    // Kimi keeps its own known figure until it is measured
    assert.equal(costs.quotaBurn('kimi', null).source, 'prior');
    // the file keeps the minutes across a restart
    assert.deepEqual(new QuotaUsage(path.join(dir, 'u.json')).perMinute('claude', 'opus'), { value: 2, n: 3 });
  } finally {
    costs.useQuotaUsage(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runs recorded before timing carry no minutes and never make a per-minute figure', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'u.json');
    const old = { at: 1, provider: 'kimi', model: null, effort: null, mode: 'plan', label: '5 小时', used: 30 };
    fs.writeFileSync(file, JSON.stringify([old, { ...old, at: 2 }, { ...old, at: 3 }, { ...old, at: 4, minutes: -5 }]));
    const usage = new QuotaUsage(file, { now: () => 10 });
    assert.equal(usage.list.length, 4);
    assert.equal(usage.list[3].minutes, undefined);   // a bad length is dropped, the observation kept
    assert.equal(usage.perMinute('kimi', null), null);
    assert.deepEqual(usage.measured(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('thinking effort in the main work flow: Claude writes at medium and hard at high, Codex writes high, checks and hard modules xhigh, Gemini hard is Neon High', () => {
  assert.equal(providers.workEffort('claude', 'sonnet', 'write'), 'medium');
  assert.equal(providers.workEffort('claude', 'opus', 'write', 'normal'), 'medium');   // the level decides, not the model
  assert.equal(providers.workEffort('claude', 'sonnet', 'write', 'hard'), 'high');
  assert.equal(providers.workEffort('claude', 'opus', 'review'), 'high');
  assert.equal(providers.workEffort('claude', 'haiku', 'write'), null);
  assert.equal(providers.workEffort('codex', null, 'write'), 'high');
  assert.equal(providers.workEffort('codex', null, 'write', 'hard'), 'xhigh');
  assert.equal(providers.workEffort('codex', null, 'review'), 'xhigh');
  assert.equal(providers.workEffort('antigravity', 'gemini-4-neon-high', 'write'), null);   // the level is in the id
  for (const id of ['claude', 'codex']) for (const action of ['write', 'review']) for (const level of ['normal', 'hard'])
    assert.notEqual(providers.workEffort(id, 'sonnet', action, level), 'low');
  assert.equal(providers.modelFor('antigravity', 'hard'), 'gemini-4-neon-high');
  assert.equal(providers.hasHardModel('antigravity'), true);
  assert.equal(providers.hasHardModel('deepseek'), false);
  assert.equal(providers.raiseEffort('antigravity', 'gemini-4-neon-high'), 'xhigh');
  assert.equal(providers.raiseEffort('codex', null, 'xhigh'), null);
  assert.equal(providers.raiseEffort('claude', 'haiku', 'low'), null);
  assert.equal(providers.raiseEffort('glm', 'zhipuai/glm-5.4', 'high'), null);
});
