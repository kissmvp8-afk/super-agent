'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const surveySources = require('../src/survey-sources');
const cycles = require('../src/research-cycles');
const planningReview = require('../src/planning-review');
const paper = require('../src/paper');

test('surveySources.snowballCitations traces arXiv-only seed papers via arXiv DOI', async () => {
  const seenUrls = [];
  const fetcher = async (url) => {
    seenUrls.push(String(url));
    if (String(url).includes('10.48550%2FarXiv.2401.12345')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ id: 'https://openalex.org/W999', referenced_works: [] }] }),
      };
    }
    if (String(url).includes('cites%3AW999')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ id: 'https://openalex.org/W1000', display_name: 'Follow-up Paper', publication_year: 2025, cited_by_count: 15 }] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ results: [] }) };
  };
  const found = await surveySources.snowballCitations([{ title: 'ArXiv Seed', arxiv: 'arXiv:2401.12345v2' }], fetcher);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, 'Follow-up Paper');
  assert.ok(seenUrls.some(u => u.includes('10.48550%2FarXiv.2401.12345')));
});

test('surveySources.searchMultiPlatform prioritizes learned SourcePreferences', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-src-pref-'));
  try {
    const prefs = new surveySources.SourcePreferences(path.join(dir, 'prefs.json'));
    prefs.observe('academic', ['crossref', 'crossref', 'github']);
    const called = [];
    const fetcher = async (url) => {
      called.push(String(url));
      return { ok: true, status: 200, json: async () => ({ items: [], results: [], message: { items: [] } }), text: async () => '' };
    };
    await surveySources.searchMultiPlatform({
      goal: 'survey of transformer attention theory',
      queries: ['transformer attention'],
      platformQueries: { kind: 'academic' },
      preferences: prefs,
      fetcher,
    });
    assert.ok(called.length > 0);
    assert.match(called[0], /api\.crossref\.org/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('research-cycles.signal detects plateau on secondary thresholds too', () => {
  const state = {
    roadmap: {
      thresholds: [
        { key: 'acc', label: '准确率', op: '>=', target: 0.9, unit: '' },
        { key: 'latency', label: '延迟', op: '<=', target: 10, unit: 'ms' },
      ],
    },
    rounds: [
      { round: 1, step: 'decided', run: { ok: true }, passed: false, data: { metrics: { acc: 0.95, latency: 25 } } },
      { round: 2, step: 'decided', run: { ok: true }, passed: false, data: { metrics: { acc: 0.96, latency: 24.9 } } },
      { round: 3, step: 'decided', run: { ok: true }, passed: false, data: { metrics: { acc: 0.96, latency: 24.8 } } },
    ],
  };
  const sig = cycles.signal(state);
  assert.ok(sig);
  assert.equal(sig.key, 'latency');
  assert.equal(sig.rule, 'plateau');
});

test('planning-review.convene accepts negotiated modify reply with validated compromise amendment', async () => {
  const proposal = { goal: '原目标', notes: '原说明', technical: '原方案', modules: [] };
  const result = await planningReview.convene({
    planner: 'claude',
    critic: 'codex',
    proposal,
    context: '上下文',
    outline: true,
    validate: () => true,
    apply: planningReview.amendOutline,
    run: async (_provider, prompt) => {
      if (prompt.includes('PANEL_CRITIC_JSON')) {
        return '<<<PANEL_CRITIC_JSON\n```json\n' + JSON.stringify({
          items: [{ point: '技术方案', stance: 'disagree', reason: '需要考虑并发', topic: 'detail', amendment: { path: ['technical'], value: '激进全量重写' } }],
        }) + '\n```\nPANEL_CRITIC_JSON>>>';
      }
      return '<<<PANEL_REPLY_JSON\n' + JSON.stringify({
        replies: [{ n: 1, reply: 'modify', replyReason: '折中：保留核心结构并补充并发锁', amendment: { path: ['technical'], value: '原方案 + 并发锁保护' } }],
      }) + '\nPANEL_REPLY_JSON>>>';
    },
  });
  assert.equal(result.proposal.technical, '原方案 + 并发锁保护');
  assert.equal(result.review.items[0].modified, true);
});

test('paper.checkBody allows standard architecture/methodology structural tokens while still blocking raw measurements', () => {
  const data = { sources: ['Smith 2025'], facts: { F1: '实测准确率 92.3%' }, factInfo: {} };
  const ok = paper.checkBody('本文采用 3 层 MLP 与 8 头注意力机制，通过 5 折交叉验证评估模型，并在公开基准上取得 {{F1}} [[S1]]。', data);
  assert.match(ok, /3 层 MLP/);
  assert.throws(() => paper.checkBody('本文测得延迟为 12.5 ms [[S1]]。', data), /手写的数字/);
});

test('planning-review.convene keeps the original plan when a modify amendment is malformed or aims elsewhere', async () => {
  for (const amendment of [{ path: ['modules', 0, 'provider'], value: '偷改分配' }, { path: ['goal'], value: '改了另一处' }, null]) {
    const proposal = { goal: '原目标', notes: '原说明', technical: '原方案', modules: [] };
    const result = await planningReview.convene({
      planner: 'claude', critic: 'codex', proposal, context: '上下文', outline: true, validate: () => true,
      apply: planningReview.amendOutline,
      run: async (_provider, prompt) => prompt.includes('PANEL_CRITIC_JSON')
        ? '<<<PANEL_CRITIC_JSON\n' + JSON.stringify({ items: [{ point: '技术方案', stance: 'disagree', reason: '需要考虑并发', topic: 'detail',
          amendment: { path: ['technical'], value: '激进全量重写' } }] }) + '\nPANEL_CRITIC_JSON>>>'
        : '<<<PANEL_REPLY_JSON\n' + JSON.stringify({ replies: [{ n: 1, reply: 'modify', replyReason: '折中', ...(amendment ? { amendment } : {}) }] })
          + '\nPANEL_REPLY_JSON>>>',
    });
    assert.equal(result.proposal.technical, '原方案');
    assert.equal(result.proposal.goal, '原目标');
    assert.equal(result.review.items[0].reply, 'reject');
  }
});
