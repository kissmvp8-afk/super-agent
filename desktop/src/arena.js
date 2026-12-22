'use strict';
const { writeStateJson } = require('./state-json');
// 双 AI 赛马比选（Best-of-N Arena, 2026-11-25）: inspired by Cursor 2.0's multi-model parallel attempt.
// For a UI-heavy or critical module, runs 2 distinct connected AIs in parallel inside isolated candidate lanes (`<idx>-a`, `<idx>-b`)
// from the exact same base commit, runs deterministic preflight + offscreen web screenshots on both, and lets the non-programmer user
// visually compare & preview both versions side by side, then adopt their preferred candidate with one click.

const fs = require('node:fs');
const path = require('node:path');

const preflight = require('./preflight');
const { writeTimeNote } = require('./planner');
const { key: workKey } = require('./workspace');

const TAGS = Object.freeze(['a', 'b']);

class ArenaError extends Error {}

function parseResultSummary(output) {
  const m = String(output || '').match(/<<<RESULT_JSON\s*([\s\S]*?)\s*RESULT_JSON>>>/);
  if (!m) return { summary: '', how_to_try: '' };
  try {
    const data = JSON.parse(m[1]);
    return {
      summary: typeof data.summary === 'string' ? data.summary.slice(0, 500) : '',
      how_to_try: typeof data.how_to_try === 'string' ? data.how_to_try.slice(0, 500) : '',
    };
  } catch { return { summary: '', how_to_try: '' }; }
}

class ArenaStore {
  constructor(root) { this.root = root; }

  fileFor(request) { return path.join(this.root, workKey(request) + '.json'); }

  read(request) {
    try { return JSON.parse(fs.readFileSync(this.fileFor(request), 'utf8')) || {}; } catch { return {}; }
  }

  write(request, data) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    writeStateJson(this.fileFor(request), data, 2);
  }

  get(request, moduleIdx) { return this.read(request)[String(moduleIdx)] || null; }

  set(request, moduleIdx, record) {
    const all = this.read(request);
    all[String(moduleIdx)] = record;
    this.write(request, all);
    return record;
  }

  clear(request, moduleIdx) {
    const all = this.read(request);
    delete all[String(moduleIdx)];
    this.write(request, all);
  }
}

// Run 2 providers side by side on isolated candidate lanes for one module.
// contestants: [{ provider, model, name }] (length 2).
async function runRace({ request, moduleIdx, moduleName, prompt, ws, projectFolder, contestants, runAI, secretOf,
  artifacts = null, attachments = null, reusePackages = [], store, onUpdate = () => {}, signal = null }) {
  if (!Array.isArray(contestants) || contestants.length !== 2) {
    throw new ArenaError('双 AI 比选需要至少连上两家不同的 AI');
  }
  const baseCommit = (await ws.laneHead(moduleIdx)) || (await ws.head());
  const record = {
    request, module: moduleIdx, name: moduleName, baseCommit, status: 'running', startedAt: Date.now(), picked: null,
    candidates: contestants.map((c, i) => ({
      tag: TAGS[i], provider: c.provider, model: c.model || null, name: c.name || c.provider,
      status: 'running', startedAt: Date.now(), finishedAt: null, commit: null, files: [],
      summary: '', how_to_try: '', gateOk: null, gateSummary: '', error: null,
    })),
  };
  store.set(request, moduleIdx, record);
  onUpdate(record);

  await Promise.all(contestants.map(async (c, i) => {
    const tag = TAGS[i];
    const cand = record.candidates[i];
    try {
      const dir = await ws.candidateLane(moduleIdx, tag, baseCommit);
      if (projectFolder) await ws.shareDeps(projectFolder, dir, { copy: true });
      if (reusePackages && reusePackages.length) ws.placeReuse(reusePackages, dir);
      const refAdd = attachments ? attachments.stageInto(request, dir) : '';
      const result = await runAI(c.provider, prompt + refAdd + writeTimeNote(), {
        purpose: '比选 · ' + moduleName + ' · ' + tag, mode: 'write', library: true, cwd: dir, model: c.model || null, secret: secretOf(c.provider), signal,
      });
      const commit = await ws.candidateCommit(moduleIdx, tag, '比选方案 ' + tag.toUpperCase() + '（' + c.provider + '）');
      const changed = (await ws.changesBetween(baseCommit, commit)).files.map(f => f.path);
      const parsed = parseResultSummary(result.tail);
      const webCheck = artifacts ? (folder, files) => artifacts.capture(request, moduleIdx, folder, files, { tag, commit }) : null;
      const gate = await preflight.run({ cwd: dir, files: changed, webCheck });
      Object.assign(cand, {
        status: 'ready', finishedAt: Date.now(), commit, files: changed,
        summary: parsed.summary || '已完成一版改动（共改动 ' + changed.length + ' 个文件）',
        how_to_try: parsed.how_to_try || '',
        gateOk: gate.ok, gateSummary: gate.summary || (gate.ok ? '基础检查通过' : ''),
      });
    } catch (error) {
      Object.assign(cand, { status: 'failed', finishedAt: Date.now(), error: String(error && error.message || error).slice(0, 300) });
    }
    store.set(request, moduleIdx, record);
    onUpdate(record);
  }));

  record.status = record.candidates.some(c => c.status === 'ready') ? 'ready' : 'failed';
  record.finishedAt = Date.now();
  store.set(request, moduleIdx, record);
  onUpdate(record);
  return record;
}

module.exports = { ArenaStore, ArenaError, runRace, TAGS };
