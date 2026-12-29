'use strict';
// 1C 对抗式验收：在干净隔离副本上找边界/状态反例，缩成最短可重放步骤，稳定的才进回归库。
// 回放只走 browser-trials.runTrials；语法/测试仍走 preflight.run。不另写浏览器驱动或预检引擎。

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runTrials, isExternalSideEffect } = require('./browser-trials');
const { describe } = require('./renderer/trial-steps');
const preflight = require('./preflight');
const { writeStateJson } = require('./state-json');

const SAVE = /保存|提交|确定|save|submit|计算/i;
const REPLAYS = 3;
const MAX_PROBES = 12;

function isExternal(step) {
  return isExternalSideEffect(step);
}

function isolate(cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-counterexample-'));
  fs.cpSync(cwd, dir, { recursive: true, dereference: false });
  return dir;
}

function discard(dir) {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

function cloneSteps(steps) {
  return (steps || []).map(step => ({ ...step }));
}

function idOf(steps) {
  return crypto.createHash('sha256').update(JSON.stringify(steps || [])).digest('hex').slice(0, 16);
}

function wordsOf(steps) {
  return (steps || []).map(describe).join(' → ');
}

// Conservative probes: a correct page that passed the original trial still passes these.
function generate(trials) {
  const out = [];
  for (const trial of trials || []) {
    const steps = Array.isArray(trial.steps) ? trial.steps : [];
    if (!steps.length) continue;
    const fills = steps.filter(step => step.op === 'fill' && String(step.value || '').trim());
    const save = steps.find(step => step.op === 'click' && SAVE.test(step.target || ''));
    const asserts = steps.filter(step => step.op === 'see' || step.op === 'gone');
    const sees = asserts.filter(step => step.op === 'see');

    if (save && !steps.some(step => step.op === 'reload') && asserts.length) {
      out.push({
        criterion: trial.criterion,
        text: '反例·刷新后仍成立：' + trial.text,
        kind: 'state',
        steps: [...cloneSteps(steps), { op: 'reload' }, ...asserts.map(step => ({ ...step }))],
      });
    }

    if (save) {
      const doubled = [];
      let inserted = false;
      for (const step of steps) {
        doubled.push({ ...step });
        if (!inserted && step.op === 'click' && step.target === save.target) {
          doubled.push({ ...step });
          inserted = true;
        }
      }
      out.push({
        criterion: trial.criterion,
        text: '反例·连点两次「' + save.target + '」：' + trial.text,
        kind: 'state',
        steps: doubled,
      });
    }

    for (const fill of fills) {
      if (!sees.length) continue;
      const empty = [];
      for (const step of steps) {
        if (step.op === 'fill' && step.target === fill.target) empty.push({ ...step, value: '' });
        else if (step.op === 'see') empty.push({ op: 'gone', text: step.text });
        else empty.push({ ...step });
      }
      out.push({
        criterion: trial.criterion,
        text: '反例·空的「' + fill.target + '」不应仍显示成功：' + trial.text,
        kind: 'boundary',
        steps: empty,
      });
    }
  }
  return out.slice(0, MAX_PROBES);
}

function guardPerform(perform, intercepted) {
  return async (step) => {
    if (isExternal(step)) {
      intercepted.push({ op: step.op, target: String(step.target || step.text || ''), simulated: true });
      return 'ok';
    }
    return perform(step);
  };
}

async function defaultPlay(copy, trials, intercepted) {
  const pageFile = path.join(copy, 'page.js');
  if (!fs.existsSync(pageFile)) return [];
  const resolved = require.resolve(pageFile);
  delete require.cache[resolved];
  const factory = require(resolved);
  const open = () => (typeof factory.create === 'function' ? factory.create(copy) : factory(copy));
  let page = open();
  return runTrials(trials, {
    reset: () => { page = open(); },
    reload: async () => { if (typeof page.reload === 'function') page.reload(); return 'ok'; },
    perform: guardPerform(async (step) => page.perform(step), intercepted),
  });
}

async function replay(copy, trials, playTrials, intercepted) {
  if (typeof playTrials === 'function') {
    const reports = await playTrials(copy, trials, {
      runTrials,
      guardPerform: (perform) => guardPerform(perform, intercepted),
    });
    if (Array.isArray(reports) && reports.length) return reports;
  }
  return defaultPlay(copy, trials, intercepted);
}

async function failsOnFreshCopy(cwd, trial, playTrials, intercepted) {
  const copy = isolate(cwd);
  try {
    const reports = await replay(copy, [trial], playTrials, intercepted);
    return reports.some(row => row && row.passed === false);
  } finally {
    discard(copy);
  }
}

function canDrop(step, steps) {
  if (!step || step.op === 'see' || step.op === 'gone' || step.op === 'reload') return false;
  if (step.op === 'click' && SAVE.test(step.target || '')) return false;
  if (step.op === 'fill') {
    const same = steps.filter(item => item.op === 'fill' && item.target === step.target);
    return same.length > 1;
  }
  return step.op === 'click' || step.op === 'fill';
}

async function shrinkSteps(cwd, steps, playTrials, intercepted, criterion, text) {
  let current = cloneSteps(steps);
  let changed = true;
  while (changed && current.length > 1) {
    changed = false;
    for (let i = 0; i < current.length; i++) {
      if (!canDrop(current[i], current)) continue;
      const next = current.filter((_, j) => j !== i);
      if (!next.some(step => step.op === 'see' || step.op === 'gone')) continue;
      if (!next.some(step => step.op === 'fill' || step.op === 'click' || step.op === 'reload')) continue;
      const trial = { criterion, text, steps: next };
      if (await failsOnFreshCopy(cwd, trial, playTrials, intercepted)) {
        current = next;
        changed = true;
        break;
      }
    }
  }
  return current;
}

async function isStable(cwd, trial, playTrials, intercepted) {
  for (let i = 0; i < REPLAYS; i++) {
    if (!(await failsOnFreshCopy(cwd, trial, playTrials, intercepted))) return false;
  }
  return true;
}

class Archive {
  constructor(root) {
    this.root = root;
  }

  fileFor(request) {
    return path.join(this.root, String(request).replace(/[^a-zA-Z0-9._-]/g, '_') + '.json');
  }

  read(request) {
    try { return JSON.parse(fs.readFileSync(this.fileFor(request), 'utf8')) || {}; } catch { return {}; }
  }

  write(request, data) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    writeStateJson(this.fileFor(request), data, 2);
  }

  moduleOf(request, module) {
    const all = this.read(request);
    const key = String(module);
    if (!all[key]) all[key] = { found: [], flaky: [], intercepted: [] };
    return { all, key, bag: all[key] };
  }

  view(request, module) {
    const bag = this.read(request)[String(module)] || { found: [], flaky: [], intercepted: [] };
    return {
      found: (bag.found || []).filter(item => !item.revoked).map(item => ({
        id: item.id, text: item.text, kind: item.kind, before: item.before, after: item.after,
        steps: item.steps, words: wordsOf(item.steps), beforeWords: wordsOf(item.before),
      })),
      flaky: bag.flaky || [],
      intercepted: bag.intercepted || [],
    };
  }

  regressions(request, module) {
    return this.view(request, module).found.map(item => ({
      criterion: '回归',
      text: item.text,
      steps: item.steps,
    }));
  }

  remember(request, module, { found = [], flaky = [], intercepted = [] } = {}) {
    const { all, key, bag } = this.moduleOf(request, module);
    const kept = (bag.found || []).filter(item => item.revoked);
    const revoked = new Set(kept.map(item => item.id));
    bag.found = [...kept, ...found.filter(item => !revoked.has(item.id))];
    bag.flaky = flaky;
    bag.intercepted = intercepted;
    all[key] = bag;
    this.write(request, all);
    return this.view(request, module);
  }

  revoke(request, module, id) {
    const { all, key, bag } = this.moduleOf(request, module);
    const item = (bag.found || []).find(row => row.id === id);
    if (!item) throw new Error('找不到这条反例');
    item.revoked = true;
    all[key] = bag;
    this.write(request, all);
    return this.view(request, module);
  }
}

async function hunt({
  cwd, files = [], trials = [], seeds = [], enabled = true, playTrials = null,
  archive = null, request = 'local', module = 0, python = null,
} = {}) {
  if (!enabled) {
    return { ok: true, skipped: true, found: [], flaky: [], intercepted: [], problems: [], evidence: ['反例生成已关闭，独立盲审仍照常进行'] };
  }
  if (!cwd || !fs.existsSync(cwd)) {
    return { ok: true, skipped: true, found: [], flaky: [], intercepted: [], problems: [], evidence: [] };
  }

  const intercepted = [];
  const found = [];
  const flaky = [];
  const regressions = archive ? archive.regressions(request, module) : [];
  if (!(trials || []).length && !(seeds || []).length && !regressions.length) {
    return { ok: true, skipped: true, found: [], flaky: [], intercepted: [], problems: [], evidence: [] };
  }
  const copy = isolate(cwd);
  try {
    // Isolated copy: syntax/tests via the existing preflight, never the writer's own folder.
    const listed = (files && files.length) ? files : fs.readdirSync(copy).filter(name => !name.startsWith('.'));
    await preflight.run({ cwd: copy, files: listed, python, runTests: true, trials: [], regressions });

    if ((trials || []).length) await replay(copy, trials, playTrials, intercepted);
    const probes = [...generate(trials), ...(seeds || []), ...regressions];
    const seen = new Set();
    for (const probe of probes) {
      const key = JSON.stringify(probe.steps || []);
      if (!probe.steps?.length || seen.has(key)) continue;
      seen.add(key);
      const reports = await replay(copy, [probe], playTrials, intercepted);
      const failed = reports.find(row => row && row.passed === false);
      if (!failed) continue;

      const before = cloneSteps(probe.steps);
      const short = await shrinkSteps(cwd, before, playTrials, intercepted, probe.criterion, probe.text);
      const shrunk = { criterion: probe.criterion, text: probe.text, steps: short };
      const stable = await isStable(cwd, shrunk, playTrials, intercepted);
      const item = {
        id: idOf(short),
        text: probe.text,
        kind: probe.kind || 'probe',
        before,
        after: short.length,
        steps: short,
        error: failed.error || '',
      };
      if (!stable) {
        flaky.push({ id: item.id, text: item.text, steps: short, words: wordsOf(short) });
        continue;
      }
      found.push(item);
    }
  } finally {
    discard(copy);
  }

  const view = archive ? archive.remember(request, module, { found, flaky, intercepted }) : {
    found: found.map(item => ({ ...item, words: wordsOf(item.steps), beforeWords: wordsOf(item.before) })),
    flaky, intercepted,
  };
  const problems = view.found.map(item =>
    '验收反例「' + item.text + '」：' + (item.words || wordsOf(item.steps))
    + (item.before && item.steps && item.before.length > item.steps.length
      ? '（由 ' + item.before.length + ' 步缩到 ' + item.steps.length + ' 步）' : ''));
  const evidence = [];
  if (view.found.length) evidence.push('找到 ' + view.found.length + ' 条可稳定重放的反例');
  if (flaky.length) evidence.push(flaky.length + ' 条偶发失败未进入回归库');
  if (intercepted.length) evidence.push('已模拟拦截 ' + intercepted.length + ' 次外部支付或发信');
  return {
    ok: problems.length === 0,
    skipped: false,
    found: view.found,
    flaky,
    intercepted,
    problems,
    evidence,
  };
}

module.exports = {
  hunt, generate, isolate, discard, shrinkSteps, isStable, Archive, isExternal, guardPerform, wordsOf, idOf, REPLAYS,
};
