'use strict';
// The 3rd CartPole run (2026-12-12): a GitHub link the survey floor could not read, ethics/double-blind advice on a training
// round, five seeds per group read as one, the best round named by a non-gate metric.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lit = require('../src/literature-order');
const { sourceKey } = require('../src/source-link');
const { adviceApplies } = require('../src/expert-triggers');
const { Experts } = require('../src/experts');
const { readMetrics } = require('../src/machine');
const protocol = require('../src/research-protocol');
const { handoffText } = require('../src/research');

test('GitHub links open as their plain-text copy: a repository reads its README, a file reads itself', () => {
  const repo = lit.openSource('https://github.com/DLR-RM/stable-baselines3');
  assert.equal(repo.url, 'https://github.com/DLR-RM/stable-baselines3');
  assert.equal(repo.download, 'https://raw.githubusercontent.com/DLR-RM/stable-baselines3/HEAD/README.md');
  assert.ok(repo.fallbacks.some(u => u.endsWith('/README.rst')));
  assert.equal(lit.openSource('https://github.com/openai/gym.git').url, 'https://github.com/openai/gym');
  const file = lit.openSource('https://github.com/openai/gym/blob/master/gym/envs/classic_control/cartpole.py');
  assert.equal(file.download, 'https://raw.githubusercontent.com/openai/gym/master/gym/envs/classic_control/cartpole.py');
  const tree = lit.openSource('https://github.com/openai/gym/tree/master/docs');
  assert.equal(tree.download, 'https://raw.githubusercontent.com/openai/gym/master/docs/README.md');
  assert.equal(lit.openSource('https://github.com/openai/gym?tab=readme-ov-file').url, 'https://github.com/openai/gym');
  assert.throws(() => lit.openSource('https://github.com/openai'), /GitHub/);
  assert.throws(() => lit.openSource('https://example.com/paper'), /arXiv、DOI/);
  assert.equal(sourceKey('https://github.com/OpenAI/gym/'), sourceKey('https://github.com/openai/gym'));
});

test('a named GitHub repository is read from its README, trying the other README names', async () => {
  const asked = [];
  const read = async (link) => {
    asked.push(link);
    if (!link.endsWith('/README.rst')) throw Object.assign(Error('官方文档暂时读不到'), { retryable: false });
    return { text: 'Gym is a toolkit. CartPole-v1 is solved at an average return of 475 over 100 episodes.' };
  };
  const t = { id: 't1', why: 'CartPole 达标线', source: 'r', order: { sources: ['https://github.com/openai/gym'], steps: [{ text: '读' }] }, runner: { provider: 'a' } };
  const offices = { call: async () => JSON.stringify({ title: 'Gym', result: '475 分算解决', quote: 'CartPole-v1 is solved at an average return of 475' }), job: () => null };
  const out = await lit.perform({ folder: fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gh-')), t, offices, read, fetcher: async () => { throw Error('offline'); }, wide: {} });
  assert.match(out, /已读 1 篇/);
  assert.deepEqual(asked.slice(0, 3).map(u => u.split('/').pop()), ['README.md', 'readme.md', 'README.rst']);
  assert.equal(t.papers[0].link, 'https://github.com/openai/gym');
  assert.equal(t.papers[0].requested, 'https://github.com/openai/gym');
});

test('a GitHub repository without a readable README says so plainly', async () => {
  const t = { id: 't2', why: 'x', source: 'r', order: { sources: ['https://github.com/someone/private-repo'], steps: [{ text: '读' }] } };
  await assert.rejects(lit.perform({ folder: os.tmpdir(), t, offices: { call: async () => '' }, read: async () => { throw Error('官方文档暂时读不到'); },
    fetcher: async () => { throw Error('offline'); }, wide: {} }),
  e => e.needsMaterial && /^指定的资料没读到原文：https:\/\/github\.com\/someone\/private-repo，GitHub 上的「someone\/private-repo」没读到说明文件/.test(e.message) && !/请.*请/.test(e.message));
});

test('situational advice (double-blind, ethics approval) stays off a training round that has no such situation', (t) => {
  assert.equal(adviceApplies('投稿双盲评审材料须彻底匿名化', { goal: '用 PPO 训练 CartPole 达到 475 分', template: 'research' }), false);
  assert.equal(adviceApplies('遇伦理批件、原始数据真伪…', { goal: 'CartPole，不涉及伦理审批', template: 'research' }), false);
  assert.equal(adviceApplies('涉及人类受试者…伦理审批批件', { goal: '招募 30 名受试者做问卷', template: 'research' }), true);
  assert.equal(adviceApplies('投稿双盲评审材料须彻底匿名化', { goal: 'CartPole', template: 'writing' }), true);
  assert.equal(adviceApplies('用多个随机种子复核结论', { goal: 'CartPole', template: 'research' }), true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-advice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const experts = new Experts(path.join(dir, 'experts.json'));
  const gate = experts.inspect({ folder: 'A', request: 'r', template: 'research', goal: '用 PPO 训练 CartPole 强化学习，回报到 475', scope: 'round-1', attempt: 1,
    evidence: { measured: true, baseline: true, seeds: 5, reward: true, metrics: 2 } });
  assert.ok(gate.advice.length, 'other advice still shows');
  assert.ok(!gate.advice.some(a => /双盲|伦理批件|伦理审批/.test(a)), gate.advice.join('\n'));
});

test('seeds a script summed up still count, and rows per group and seed keep both groups', () => {
  const summed = readMetrics(JSON.stringify({ seeds: [0, 1, 2, 3, 4], metrics: { default_min_seed_return: 498.2, tuned_min_seed_return: 500 } }));
  assert.deepEqual(summed.seedsDeclared, [0, 1, 2, 3, 4]);
  const stats = protocol.checkStatisticalSoundness([{ seed: 0, score: 500 }], { metric: 'score', declaredSeeds: 5 });
  assert.ok(!stats.warnings.some(w => /种子数偏少/.test(w)), stats.warnings.join());
  assert.ok(stats.warnings.some(w => /5 个种子汇总/.test(w)));
  assert.equal(stats.declaredSeeds, 5);
  const rows = [];
  for (const group of ['default', 'tuned']) for (const seed of [0, 1, 2, 3, 4]) rows.push({ group, seed, metrics: { return: group === 'tuned' ? 500 : 480 + seed } });
  const grouped = readMetrics(JSON.stringify({ metrics: { default_return: 482 }, runs: rows }));
  assert.equal(grouped.seedRuns.length, 5);
  assert.deepEqual(Object.keys(grouped.seedRuns[0].metrics).sort(), ['default_return', 'tuned_return']);
  assert.equal(grouped.metrics.tuned_return, 500);
});

test('the handoff names the acceptance metric first, by its name', () => {
  const text = handoffText({ goal: 'CartPole', thresholds: [{ key: 'tuned_min_seed_return', label: '调参组最低种子回报', op: '>=', target: 475 }],
    best: { n: 2, title: '调学习率', plan: '把学习率降一半', metrics: { default_min_seed_return: 498.2, tuned_min_seed_return: 500 } }, deadEnds: [] });
  assert.match(text, /指标：调参组最低种子回报（tuned_min_seed_return） = 500，default_min_seed_return = 498\.2/);
});

const gh = require('../src/github-source');
const jsonRes = (status, body) => ({ ok: status === 200, status, json: async () => body });

test('an issue or pull request link reads its text and comments from the public API, not the page', async () => {
  const s = lit.openSource('https://github.com/openai/gym/issues/3201');
  assert.equal(s.issue, 3201);
  assert.equal(s.download, undefined);
  assert.equal(lit.openSource('https://github.com/openai/gym/pull/12').url, 'https://github.com/openai/gym/pull/12');
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url.endsWith('/issues/3201')) return jsonRes(200, { number: 3201, title: 'CartPole reward is off by one', state: 'closed', user: { login: 'a' }, body: 'Steps to reproduce <!-- template -->', comments: 1 });
    return jsonRes(200, [{ user: { login: 'b' }, body: 'Fixed in 0.26' }]);
  };
  const { text } = await gh.readGithub(s, { fetcher });
  assert.match(text, /^Issue #3201: CartPole reward is off by one/);
  assert.match(text, /comment by b ---\nFixed in 0\.26/);
  assert.ok(!/template/.test(text));
  assert.deepEqual(asked, ['https://api.github.com/repos/openai/gym/issues/3201', 'https://api.github.com/repos/openai/gym/issues/3201/comments?per_page=30']);
});

test('a private repository opens through the signed-in account once the public copies say not found', async (t) => {
  t.after(() => gh.useAccount(null));
  const s = lit.openSource('https://github.com/me/secret-lab');
  const notFound = async () => { throw Object.assign(Error('官方文档暂时读不到'), { retryable: false }); };
  gh.useAccount(null);
  const first = { id: 'p', why: 'x', source: 'r', order: { sources: [s.url], steps: [{ text: '读' }] } };
  await assert.rejects(lit.perform({ folder: os.tmpdir(), t: first, offices: { call: async () => '' }, read: notFound, fetcher: async () => jsonRes(404, {}), wide: {} }),
    e => /登录 GitHub 后就能读/.test(e.message));
  const calls = [];
  gh.useAccount(async (args) => { calls.push(args[0]); return { encoding: 'base64', content: Buffer.from('# Secret lab\nCartPole tuned to 500.').toString('base64') }; });
  const tk = { id: 'p2', why: 'x', source: 'r', order: { sources: [s.url], steps: [{ text: '读' }] } };
  const offices = { call: async () => JSON.stringify({ title: 'Secret lab', result: '500', quote: 'CartPole tuned to 500.' }), job: () => null };
  assert.match(await lit.perform({ folder: fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ghp-')), t: tk, offices, read: notFound, fetcher: async () => jsonRes(404, {}), wide: {} }), /已读 1 篇/);
  assert.deepEqual(calls, ['repos/me/secret-lab/readme']);
});

test('a comparison with round 0 where a side only gave a number summed over its seeds says what to write, not "more seeds"', () => {
  const cmp = { ...protocol.compareAgainstBaseline([480], [500]), summed: { baseline: 5, treatment: 5 } };
  const words = protocol.plainComparison(cmp, '最低种子回报');
  assert.equal(words.moreSeeds, 0);
  assert.match(words.words, /第 0 轮只给了 5 个种子汇总后的一个数，这一轮只给了 5 个种子汇总后的一个数/);
  assert.match(words.words, /runs 里逐个种子写出/);
  assert.match(protocol.plainComparison(protocol.compareAgainstBaseline([480], [500]), 'x').words, /至少 2 个不同的种子/);
});

test('the 3rd run\'s own layout: seeds in settings as {value: [...]}, per-seed numbers in per_seed_eval_mean by group then seed', () => {
  const seeds = [42, 43, 44, 45, 46];
  const table = g => Object.fromEntries(seeds.map((s, i) => [String(s), g === 'default' ? 490 + i : 500]));
  const data = readMetrics(JSON.stringify({
    metrics: { default_min_seed_return: 490, tuned_min_seed_return: 500, per_seed_eval_mean: { default: table('default'), tuned: table('tuned') } },
    settings: { seeds: { value: seeds, label: '训练种子' }, env_steps: { value: 30000, label: '环境步预算', unit: '步' } },
  }));
  assert.deepEqual(data.seedRuns.map(r => r.seed), seeds);
  assert.deepEqual(data.seedRuns[2].metrics, { default_eval_mean: 492, tuned_eval_mean: 500 });
  assert.equal(data.metrics.default_eval_mean, 492);
  assert.equal(data.seedsDeclared, undefined, 'the seeds have their own numbers now');
  assert.equal(data.settings.env_steps.value, 30000);
  // the same seeds only listed in settings, with no per-seed table: still five seeds behind the summed numbers
  const listed = readMetrics(JSON.stringify({ metrics: { tuned_min_seed_return: 500 }, settings: { seeds: { value: seeds } } }));
  assert.deepEqual(listed.seedsDeclared, seeds);
  // a group's list in the order of the listed seeds, at the top level
  const lists = readMetrics(JSON.stringify({ seeds, metrics: { r: 1 }, per_seed_eval_mean: { default: [1, 2, 3, 4, 5] } }));
  assert.deepEqual(lists.seedRuns.map(r => [r.seed, r.metrics.default_eval_mean]), seeds.map((s, i) => [s, i + 1]));
});
