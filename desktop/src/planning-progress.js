'use strict';

const { scrubArchiveText } = require('./redaction');
const { projectId } = require('./attention');
const fallback = '模型正在生成结构化内容…';
const phases = {
  prepare: [1, '整理项目背景、专家标准与历史参考'],
  draft: [2, '主规划 AI 正在起草大纲'],
  refine: [2, '主规划 AI 正在细化模块'],
  critique: [2, '正在审阅已写好的大纲'],
  review: [3, '独立 AI 正在会审大纲、挑毛病'],
  store: [4, '保存大纲并生成待确认项'],
};
const topics = [
  [/验证|验收|validat|criteri/i, '正在核对验证方法与验收标准'],
  [/模块|modules?/i, '正在整理模块与职责'],
  [/数据|dataset/i, '正在核对数据与来源'],
  [/评估|评审|审阅|evaluat|review/i, '正在检查方案与评估依据'],
  [/修订|修改|revis/i, '正在整理修订意见'],
];

function cleanLine(line) {
  const { text, redactions } = scrubArchiveText(line);
  // Never show a partial path, credential assignment or a PEM body in a summary or a log line.
  const assignment = /(?:\b|_)(?:api[_-]?key|token|password|secret|authorization)["']?\s*[:=]/i;
  const pathOrToken = /[\\/]|[\w+=-]{40,}|-----[A-Z ]*PRIVATE KEY-----/i;
  if (redactions.length || assignment.test(text) || pathOrToken.test(text.replace(/\b\d+\/\d+\b/g, ''))) return '';
  return text;
}

function readableSummary(output) {
  const lines = String(output || '')
    .slice(-8000)
    .split(/\r?\n/);
  let fenced = false,
    privateKey = false,
    last = '',
    topic = '';
  for (const raw of lines) {
    if (/^\s*(?:\x60{3}|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) privateKey = true;
    if (privateKey) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(raw)) privateKey = false;
      continue;
    }
    if (fenced) continue;
    const line = cleanLine(raw.trim());
    if (!line) continue;
    if (/[{}[\]<>]|^\s*["',:]|^[\s,:"']+$|^(?:const|let|var|function|import|return)\b/.test(line)) {
      topic = topics.find(([re]) => re.test(line))?.[1] || topic;
      continue;
    }
    const sentences = line.match(/[^。！？.!?]+[。！？.!?]?/g) || [];
    const sentence = sentences.at(-1)?.trim();
    if (sentence && /[\p{Script=Han}]{2}|[a-z]{3}/iu.test(sentence)) last = [...sentence].slice(0, 60).join('');
  }
  return last || topic || fallback;
}

// Only a complete output line is eligible for a verbatim log. A provider may split a secret or a fence between chunks.
class PlanningProgress {
  constructor({ emit, providerName, now = Date.now }) {
    this.jobs = new Map();
    this.emit = emit;
    this.providerName = providerName;
    this.now = now;
  }
  begin(folder, request, key, kind) {
    const id = JSON.stringify([folder, key]);
    const job = { folder, request, key, snapshot: null };
    this.jobs.set(id, job);
    const now = this.now,
      startedAt = now();
    let flush = () => {};
    const project = projectId(folder);
    const stage = (phase, provider = null, label = phases[phase][1]) => {
      if (this.jobs.get(id) !== job) return () => {};
      flush();
      const at = now(),
        previous = job.snapshot;
      const snapshot = {
        project,
        request,
        kind,
        phase,
        stepIndex: phases[phase][0],
        stepTotal: 4,
        label,
        provider,
        providerName: provider ? this.providerName(provider) : null,
        startedAt,
        phaseStartedAt: previous?.phase === phase ? previous.phaseStartedAt : at,
        lastActivityAt: at,
        summary: label,
      };
      job.snapshot = snapshot;
      this.emit(snapshot, id, 'stage');
      let pending = '',
        discard = false,
        fence = false,
        privateKey = false;
      flush = () => {
        const tail = !discard && !fence && !privateKey && cleanLine(pending);
        if (tail && !/^\s*(?:\x60{3}|~~~)/.test(tail))
          this.emit({ ...snapshot, text: tail.slice(-4000) + '\n' }, id, 'output');
        pending = '';
      };
      return (chunk) => {
        if (this.jobs.get(id) !== job || job.snapshot !== snapshot || !chunk) return;
        snapshot.lastActivityAt = now();
        const lines = (pending + String(chunk)).split(/\r?\n/);
        pending = lines.pop();
        const log = [];
        for (const line of lines) {
          const drop = discard;
          discard = false;
          if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) privateKey = true;
          if (privateKey) {
            if (/-----END [A-Z ]*PRIVATE KEY-----/.test(line)) privateKey = false;
            continue;
          }
          if (/^\s*(?:\x60{3}|~~~)/.test(line)) {
            fence = !fence;
            continue;
          }
          if (drop || fence || line.length > 8000) continue;
          const clean = cleanLine(line);
          if (clean) log.push(clean);
        }
        if (pending.length > 8000) {
          pending = '';
          discard = true;
        }
        const text = log.join('\n');
        // Show an intact sentence or a fixed topic while waiting for the next line.
        const hint = !fence && !privateKey && !discard && topics.find(([re]) => re.test(pending))?.[1];
        const completeThought =
          !fence && !privateKey && !discard && /[。！？.!?]$/.test(pending.trim()) && cleanLine(pending);
        snapshot.summary = completeThought
          ? readableSummary(completeThought)
          : text
            ? readableSummary(text)
            : hint || fallback;
        this.emit({ ...snapshot, ...(text ? { text: text.slice(-4000) + '\n' } : {}) }, id, 'output');
      };
    };
    stage('prepare');
    return {
      stage,
      finish: () => {
        if (this.jobs.get(id) !== job) return;
        flush();
        this.jobs.delete(id);
        this.emit({ project, request, ended: true, progress: this.snapshot(folder, request) }, id, 'end');
      },
    };
  }
  list(folder) {
    return [...this.jobs.values()]
      .filter((job) => job.folder === folder && job.snapshot)
      .map((job) => ({ ...job.snapshot }))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }
  snapshot(folder, request) {
    return this.list(folder).find((job) => job.request === request) || null;
  }
}

// The same runner is used by the actual hearing and by its offline tests; each substitution or planner reply has its own callback.
function reviewRunner(runAI, progress, planner, options) {
  return async (provider, prompt, role, { flowRepair = false } = {}) => {
    const label =
      role === 'plan'
        ? '主规划 AI 正在逐条回应会审意见'
        : provider === planner
          ? '规划 AI 正在自查大纲'
          : phases.review[1];
    const onProgress = progress.stage('review', provider, label);
    return (await runAI(provider, prompt, { ...options(provider), onProgress, ...(flowRepair ? { flowRepair } : {}) })).tail;
  };
}

module.exports = { PlanningProgress, readableSummary, reviewRunner };
