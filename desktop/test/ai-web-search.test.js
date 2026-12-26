'use strict';
// AI 联网检索 (ai-web-search.js): the search each AI program carries itself, merged with the paper indexes.
const test = require('node:test');
const assert = require('node:assert/strict');

const ws = require('../src/ai-web-search');
const planner = require('../src/planner');
const fp = require('../src/field-papers');
const floorSteps = require('../src/floor-steps');

const answer = list => ({ output: '我搜了一下。\n<<<SOURCES\n' + JSON.stringify(list) + '\nSOURCES>>>' });

test('the prompt asks for the program\'s own web search and a marked JSON list', () => {
  const p = ws.searchPrompt('低光照下的目标检测', ['low light object detection', 'low light object detection', 'night YOLO']);
  assert.match(p, /自带的联网搜索/);
  assert.match(p, /<<<SOURCES/);
  assert.equal((p.match(/low light object detection/g) || []).length, 1, 'queries once each');
  assert.match(p, /不要凭记忆写/);
});

test('parseSources keeps http(s) links once each and sorts out their kind', () => {
  const out = ws.parseSources(answer([
    { title: 'Paper A', url: 'https://arxiv.org/abs/2501.01234v2', year: 2025, kind: 'paper', summary: 'x' },
    { title: 'Paper A again', url: 'https://arxiv.org/abs/2501.01234v2#s', kind: 'paper' },
    { title: 'Repo', url: 'https://github.com/a/b', kind: 'paper' },
    { title: 'HF data', url: 'https://huggingface.co/datasets/a/b' },
    { title: 'bad', url: 'javascript:alert(1)' },
    { title: 'creds', url: 'https://u:p@example.com/' },
    { title: 'Blog', url: 'https://example.com/post', kind: 'whatever', year: 'soon' },
  ]).output);
  assert.deepEqual(out.map(o => [o.title, o.kind]), [['Paper A', 'paper'], ['Repo', 'code'], ['HF data', 'dataset'], ['Blog', 'community']]);
  assert.equal(out[3].year, null);
  assert.deepEqual(ws.parseSources('no list here'), []);
  assert.deepEqual(ws.parseSources('<<<SOURCES\nnot json\nSOURCES>>>'), []);
  // the example block in the prompt is echoed first, the real list last
  assert.equal(ws.parseSources('<<<SOURCES\n[]\nSOURCES>>>\n' + answer([{ title: 'X', url: 'https://x.org/a' }]).output).length, 1);
});

test('search runs every engine at once, notes failures, drops dead links and merges the same link', async () => {
  const seen = [];
  const engines = [
    { id: 'claude', run: async prompt => { seen.push(prompt); return answer([
      { title: 'Low-light detection survey', url: 'https://arxiv.org/abs/2502.00001', year: 2025, kind: 'paper', summary: 's' },
      { title: 'repo', url: 'https://github.com/x/night-yolo', kind: 'code' },
      { title: 'dead', url: 'https://gone.example/x', kind: 'community' },
    ]); } },
    { id: 'codex', run: async () => answer([{ title: 'repo', url: 'https://github.com/x/night-yolo/', kind: 'code' }]) },
    { id: 'kimi', run: async () => { throw new Error('额度用完了'); } },
    { id: 'antigravity', run: async () => ({ output: '没找到' }) },
  ];
  const events = [];
  const r = await ws.search({ goal: 'night detection', engines, check: async urls => ({ dead: urls.filter(u => u.includes('gone')) }),
    gradeEvidence: () => ({ tier: 'L3' }), onEngine: e => events.push(e.by + ':' + e.state) });
  assert.equal(seen.length, 1);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].from, ws.NAMES.claude);
  assert.equal(r.groups[0].items[0].arxiv, '2502.00001');
  assert.equal(r.items.length, 1, 'the same repo from two engines is one finding; the dead link is gone');
  assert.deepEqual(r.items[0].foundBy.sort(), ['claude', 'codex']);
  assert.equal(r.items[0].report, true, 'an AI pointer is a lead, not primary material');
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.tried.map(t => [t.by, t.count, Boolean(t.error)]).sort(), [['antigravity', 0, true], ['claude', 3, false], ['codex', 1, false], ['kimi', 0, true]]);
  assert.deepEqual(ws.enginesFor(id => ['grok', 'deepseek', 'glm'].includes(id)), ['grok'], 'only programs with their own web search');
  assert.deepEqual(ws.enginesFor(id => ['deepseek', 'glm'].includes(id)), ['deepseek'], 'unless there is none');
  assert.match(ws.summaryLine(r.tried), /Claude 联网搜索 3 条/);
  assert.match(ws.summaryLine(r.tried), /没做成：.*额度用完了/);
});

test('a stop is not swallowed', async () => {
  const c = new AbortController();
  const run = async () => { c.abort(); throw Object.assign(new Error('stopped'), { name: 'AbortError' }); };
  await assert.rejects(ws.search({ goal: 'g', engines: [{ id: 'claude', run }], signal: c.signal }), /stopped/);
});

test('planner search mode turns on each program\'s own web search, read only, no local fetching', () => {
  const claude = planner.argsFor('claude', 'search', 'haiku');
  assert.ok(claude.includes('plan'));
  assert.equal(claude.at(-1), 'WebSearch');
  assert.equal(claude.at(-2), '--allowedTools');
  assert.ok(!claude.some(a => /WebFetch|Bash/.test(a)));
  const codex = planner.argsFor('codex', 'search', null);
  assert.ok(codex.includes('read-only'));
  assert.ok(codex.includes('web_search="live"'));
  assert.ok(planner.argsFor('antigravity', 'search', null));
  assert.ok(planner.argsFor('kimi', 'search', null));
  const grok = planner.argsFor('grok', 'search', null);
  assert.ok(grok.includes('plan') && grok.includes('run_terminal_command') && !grok.includes('WebFetch'));
  for (const id of ['deepseek', 'glm']) assert.ok(planner.argsFor(id, 'search', null));
  for (const id of ws.ENGINE_IDS) for (const a of planner.SEARCH[id].args) assert.ok(!/\s/.test(a) || a.length > 30, 'no spaces for cmd.exe: ' + a);
});

test('field-papers merges the AI papers with the indexes and keeps going when the indexes are down', async () => {
  const shared = { title: 'Night Vision Detection With Transformers', year: new Date().getFullYear(), arxiv: '2503.00002', link: 'https://arxiv.org/abs/2503.00002' };
  const indexes = {
    openalex: async () => [{ ...shared, cites: 10, abstract: 'from openalex' }],
    arxiv: async () => { throw new Error('down'); },
  };
  const extra = Promise.resolve([{ from: ws.NAMES.codex, items: [{ ...shared, abstract: '' }, { title: 'Only The AI Found This One', year: new Date().getFullYear(), link: 'https://example.org/p' }] }]);
  const r = await fp.find({ queries: ['night detection'], indexes, extraGroups: extra, allowUnavailable: true });
  const hit = r.papers.find(p => p.arxiv === '2503.00002');
  assert.deepEqual(hit.found.sort(), ['OpenAlex', ws.NAMES.codex].sort());
  assert.ok(r.papers.some(p => p.title === 'Only The AI Found This One'));
  const alone = await fp.find({ queries: ['q'], indexes: { arxiv: async () => { throw new Error('down'); } }, extraGroups: extra });
  assert.equal(alone.papers.length, 2, 'AI results count as an answer when every index is down');
  const failed = await fp.find({ queries: ['q'], indexes: { openalex: async () => [] }, extraGroups: Promise.reject(new Error('x')) });
  assert.equal(failed.papers.length, 0);
});

test('the report says who searched, and the step line who is searching', () => {
  const md = fp.landscapeMarkdown('g', fp.parseVerdict('<<<FIELD_JSON {"verdict":"worth","reason":"r","landscape":"l"} FIELD_JSON>>>'), null, [], { aiSearch: [{ by: 'claude', name: ws.NAMES.claude, count: 4 }] });
  assert.match(md, /AI 自带联网检索：Claude 联网搜索 4 条/);
  const out = floorSteps.floorSteps({ template: 'survey', rooms: [{ id: 'r1', text: 't', running: true,
    document: { status: 'running', deep: { status: 'done', by: 'antigravity' }, field: { status: 'running', stage: 'find', ai: { [ws.NAMES.claude]: 'start', [ws.NAMES.codex]: 'done', [ws.NAMES.antigravity]: 'start' } } } }] });
  const line = out.steps.find(st => st.name.startsWith('读最新论文'));
  assert.equal(line.name, '读最新论文 · 在几个论文库里找，Claude、Antigravity 在联网搜');
});
