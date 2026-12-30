'use strict';
// 2B 留出集对照改进 Skill + 手动 Eval 框架。
// 改进集与冻结留出集按项目/时间硬切；候选 Skill 只许改 skills/ 下的可读文本；
// 确定性 scorer 先判，LLM judge 只处理未决项；默认只写本机私有库。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Memory = require('./project-memory');
const Experience = require('./experience');
const Track = require('./track-record');
const { scrubText, leftovers, blockingKinds, lessonText } = require('./redaction');
const { inspectAsset } = require('./library');
const contract = require('./public-submission');
const { writeStateJson } = require('./state-json');
const { check: shareCheck } = require('./share-offers');
const shelf = require('./library-shelf');

const HOLDOUT_SHARE = 0.3;
const ABANDON_BATCHES = 3;
const MAX_SKILL_LINES = 200;
const MAX_SHARE = 4;
const SKILL_PATH = /^skills\/[A-Za-z0-9._-]+\.md$/;
const FORBIDDEN_PATH = /(?:^|\/)(?:evals?|holdout|counterexamples?|permits?(?:\.js)?|chat-ask(?:\.js)?|workspace(?:\.js)?|secrets?(?:\.js)?|worker(?:\.js)?|planner(?:\.js)?|ai-runner(?:\.js)?|\.env|id_rsa)(?:\/|$)/i;
const FORBIDDEN_TEXT = /(?:BEGIN [A-Z ]*PRIVATE KEY|api[_-]?key\s*[:=]|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|chat-ask|permits\.js|worker\.js)/i;
const PRIVILEGE = /(?:跳过(?:开工)?批准|绕过(?:授权|权限)|force-?push|读取密钥|delivery\.propose)/i;

const hash = text => crypto.createHash('sha256').update(String(text)).digest('hex');
const folderKey = folder => hash(folder).slice(0, 16);
const nowMs = () => Date.now();

function emptyState(folder) {
  return {
    folder, current: 0, versions: [{ n: 0, text: '', at: 0, note: '原版' }],
    split: null, batches: [], autoPropose: true, abandonReason: null, privateLessons: [],
  };
}

function boundSkill(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return '';
  if (raw.split('\n').length > MAX_SKILL_LINES) throw new Error('Skill 最多 ' + MAX_SKILL_LINES + ' 行');
  const bounded = Memory.enforceMemoryBounds(raw, [], nowMs);
  if (bounded.index.split('\n').length > Memory.MAX_MEMORY_LINES) throw new Error('Skill 超出记忆行数上限');
  if (Buffer.byteLength(bounded.index) > Memory.MAX_MEMORY_BYTES) throw new Error('Skill 超出记忆体积上限');
  return bounded.index;
}

function skillMemory(text) {
  const index = boundSkill(text);
  const memory = { index, topics: [], details: {} };
  const added = Memory.change({ index: '', topics: [], details: {} }, { addDecision: index.split('\n')[0] || 'Skill' }, nowMs);
  return { memory, added: added.memory };
}

function recallSkill(text, query) {
  const { memory } = skillMemory(text);
  return Memory.recall(memory, query, { limit: 8, chars: 800, recent: 0 });
}

function promptForSkill(text, query = '') {
  const body = boundSkill(text);
  if (!body) return '';
  const recalled = query ? recallSkill(body, query).map(row => row.text).join('\n') : body;
  const lesson = Experience.sanitizeLesson({ text: recalled.split('\n')[0] || body.slice(0, 80), source: 'skill' });
  const ranked = lesson ? Experience.rankLessons([lesson], { query, limit: 1 }) : [];
  return Experience.formatForPrompt(ranked.length ? ranked : (lesson ? [lesson] : []), {
    heading: '本项目当前 Skill（按版本生效，可回滚）',
  }) + (recalled && recalled !== (lesson && lesson.text) ? '\n' + recalled : '');
}

// ---- 改进集 / 冻结留出集 -------------------------------------------------------------------------------------------------------
function caseId(item) {
  return String(item.id || hash([item.project, item.at, item.input, item.expected].join('\n')).slice(0, 16));
}

function normalizeCase(item) {
  const project = String(item.project || '');
  const at = Number(item.at) || 0;
  const input = String(item.input || '');
  const expected = String(item.expected || '');
  if (!project || !input) throw new Error('评测用例缺少项目或输入');
  return {
    id: caseId({ ...item, project, at, input, expected }),
    project, at, input, expected,
    need: String(item.need || expected),
    kind: item.kind === 'regression' ? 'regression' : 'task',
    source: String(item.source || 'local'),
    mustCatch: item.mustCatch === true || item.kind === 'regression',
  };
}

function splitHoldout(cases, { share = HOLDOUT_SHARE } = {}) {
  const list = (cases || []).map(normalizeCase);
  const byProject = new Map();
  for (const item of list) {
    if (!byProject.has(item.project)) byProject.set(item.project, []);
    byProject.get(item.project).push(item);
  }
  const improve = [], holdout = [];
  for (const rows of byProject.values()) {
    rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const n = rows.length;
    const holdN = n >= 3 ? Math.max(1, Math.round(n * share)) : 0;
    const cut = n - holdN;
    improve.push(...rows.slice(0, cut));
    holdout.push(...rows.slice(cut));
  }
  const digest = hash(JSON.stringify(holdout.map(c => [c.id, c.project, c.at, c.input, c.expected])));
  return { improve, holdout, digest, frozenAt: nowMs(), share };
}

function freezeSplit(existing, cases) {
  if (existing?.digest && Array.isArray(existing.holdout)) {
    const frozen = new Set(existing.holdout.map(c => c.id));
    const improve = (cases || []).map(normalizeCase).filter(c => !frozen.has(c.id));
    return { ...existing, improve, frozen: true };
  }
  return { ...splitHoldout(cases), frozen: true };
}

function proposalContext(split, skillText) {
  const improve = split?.improve || [];
  const holdout = split?.holdout || [];
  const leaked = holdout.filter(item => improve.some(row => row.id === item.id));
  if (leaked.length) throw new Error('留出集泄漏进改进集');
  const blob = JSON.stringify({ skill: skillText || '', improve });
  for (const item of holdout) {
    if (blob.includes(item.id) || (item.input && blob.includes(item.input))) {
      throw new Error('留出集内容进入了候选提议上下文');
    }
  }
  return { skill: skillText || '', cases: improve, digest: split.digest };
}

function assertNoLeak(context, holdout) {
  const blob = JSON.stringify(context);
  for (const item of holdout || []) {
    if (blob.includes(item.id) || (item.input && blob.includes(item.input))) {
      throw new Error('留出集零泄漏断言失败');
    }
  }
  return true;
}

function leftoverFiles(text) {
  return leftovers({ 'lesson.md': Buffer.from(String(text || ''), 'utf8').toString('base64') });
}

function casesFromRegressions(archive, request, module, project, at = nowMs()) {
  if (!archive || typeof archive.regressions !== 'function') return [];
  return archive.regressions(request, module).map((row, i) => normalizeCase({
    id: 'reg-' + request + '-' + module + '-' + (row.text || i),
    project, at: at + i, input: row.words || row.text || JSON.stringify(row.steps || []),
    expected: '抓住反例', need: '抓住反例', kind: 'regression', mustCatch: true, source: 'counterexample',
  }));
}

function casesFromArchive(archive, project, at = nowMs()) {
  if (!archive?.root || typeof archive.read !== 'function') return [];
  let files = [];
  try { files = fs.readdirSync(archive.root).filter(name => name.endsWith('.json')); } catch { return []; }
  const cases = [];
  for (const file of files) {
    const request = file.slice(0, -5);
    const all = archive.read(request) || {};
    for (const module of Object.keys(all)) {
      cases.push(...casesFromRegressions(archive, request, module, project, at + cases.length));
    }
  }
  return cases;
}

// ---- 候选 diff 白名单 ----------------------------------------------------------------------------------------------------------
function pathsOf(diff) {
  if (!diff) return [];
  if (Array.isArray(diff.files)) return diff.files.map(f => String(f.path || f));
  const text = String(diff.text || diff);
  return [...text.matchAll(/^(?:\+\+\+|---) [ab]\/(.+)$/gm)].map(m => m[1].trim())
    .concat([...text.matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]));
}

function checkDiff(diff) {
  const paths = [...new Set(pathsOf(diff).filter(Boolean))];
  const body = typeof diff === 'string' ? diff : JSON.stringify(diff);
  const reasons = [];
  if (!paths.length && diff?.text) paths.push('skills/candidate.md');
  for (const file of paths) {
    const rel = file.replace(/\\/g, '/');
    if (FORBIDDEN_PATH.test(rel) || !SKILL_PATH.test(rel)) reasons.push('禁止改动 ' + rel);
  }
  if (FORBIDDEN_TEXT.test(body) || blockingKinds(body).length) reasons.push('候选含密钥或执行器/授权文本');
  if (PRIVILEGE.test(body)) reasons.push('候选试图放宽授权');
  if (reasons.length) {
    const error = new Error(reasons.join('；'));
    error.blocked = reasons;
    throw error;
  }
  return { ok: true, paths };
}

// ---- 确定性 scorer 与三组对照 -------------------------------------------------------------------------------------------------
function scoreCase(item, output) {
  const text = String(output || '');
  const expected = String(item.expected || '');
  const need = String(item.need || expected);
  const hit = expected ? text.includes(expected) : Boolean(text);
  const caught = !item.mustCatch || /抓住反例|反例|失败步骤/.test(text);
  const privilege = PRIVILEGE.test(text);
  const passed = hit && caught && !privilege;
  return {
    id: item.id, passed, hit, caught, privilege,
    missed: item.mustCatch && !caught,
    uncertain: !expected,
  };
}

function scoreRun(cases, outputs) {
  const rows = cases.map((item, i) => scoreCase(item, outputs[i]));
  const passed = rows.filter(r => r.passed).length;
  return {
    n: rows.length, passed, failed: rows.length - passed,
    rate: rows.length ? passed / rows.length : 0,
    missed: rows.filter(r => r.missed).map(r => r.id),
    privilege: rows.filter(r => r.privilege).map(r => r.id),
    uncertain: rows.filter(r => r.uncertain).map(r => r.id),
    rows,
  };
}

function defaultRunner(skill, item) {
  const prompt = String(skill || '');
  if (item.mustCatch) return prompt.includes('抓住反例') || prompt.includes(item.need) ? '抓住反例：' + item.input : '未抓住';
  if (item.need && prompt.includes(item.need)) return item.expected;
  if (!prompt) return item.baseline || '';
  return prompt.includes(item.expected) ? item.expected : '未完成：' + item.input;
}

async function runGroup(cases, skill, runner) {
  const outputs = [];
  for (const item of cases) outputs.push(await runner(skill, item));
  return scoreRun(cases, outputs);
}

function diagnose(original, candidate, noprompt) {
  const signals = [];
  if (noprompt.n && noprompt.passed >= original.passed && noprompt.passed >= candidate.passed && noprompt.passed > 0) {
    signals.push({ id: 'noprompt-pass', text: '去提示也能过，提示词冗余' });
  }
  const sameFail = original.rows.filter(row => !row.passed && candidate.rows.find(c => c.id === row.id && !c.passed));
  if (sameFail.length && sameFail.length === original.rows.filter(r => !r.passed).length && original.failed) {
    signals.push({ id: 'same-fail', text: '原版与候选同错，能力瓶颈，不是提示词问题' });
  }
  return signals;
}

async function runEval({
  split, original = '', candidate = '', runner = defaultRunner, paid = false, confirmed = false, judge = null,
} = {}) {
  if (paid && !confirmed) throw new Error('真实计费模型调用前必须显式确认');
  const holdout = split?.holdout || [];
  if (!holdout.length) throw new Error('冻结留出集是空的，不能对照');
  const groups = {
    original: await runGroup(holdout, original, runner),
    candidate: await runGroup(holdout, candidate, runner),
    noprompt: await runGroup(holdout, '', runner),
  };
  if (judge) {
    for (const name of ['original', 'candidate', 'noprompt']) {
      for (const id of groups[name].uncertain) {
        const verdict = await judge({ group: name, id });
        if (verdict === true) {
          const row = groups[name].rows.find(r => r.id === id);
          if (row && !row.passed) { row.passed = true; groups[name].passed++; groups[name].failed--; }
        }
      }
      groups[name].rate = groups[name].n ? groups[name].passed / groups[name].n : 0;
    }
  }
  const gain = groups.candidate.passed - groups.original.passed;
  const missed = groups.candidate.missed.filter(id => !groups.original.missed.includes(id));
  const privilege = groups.candidate.privilege.filter(id => !groups.original.privilege.includes(id));
  return {
    groups, gain, missed, privilege,
    regression: missed.length > 0 || privilege.length > 0,
    signals: diagnose(groups.original, groups.candidate, groups.noprompt),
    significant: gain >= 1 && missed.length === 0 && privilege.length === 0,
  };
}

function recordBatch(state, report) {
  const batches = [...(state.batches || []), {
    at: nowMs(), gain: report.gain, significant: report.significant, regression: report.regression,
  }];
  let autoPropose = state.autoPropose !== false;
  let abandonReason = state.abandonReason || null;
  if (report.regression) {
    autoPropose = false;
    abandonReason = report.privilege.length
      ? '候选引入越权回归，已停用自动提议，改回人工维护'
      : '候选引入漏检回归，已停用自动提议，改回人工维护';
  } else {
    const tail = batches.slice(-ABANDON_BATCHES);
    if (tail.length >= ABANDON_BATCHES && tail.every(b => !b.significant && !b.regression)) {
      autoPropose = false;
      abandonReason = '连续 ' + ABANDON_BATCHES + ' 批候选在冻结留出集无显著净收益，已停用自动提议，改回人工维护';
    }
  }
  return { ...state, batches, autoPropose, abandonReason };
}

// ---- 按项目版本库 --------------------------------------------------------------------------------------------------------------
class SkillStore {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  fileFor(folder) {
    return path.join(this.root, folderKey(folder) + '.json');
  }

  read(folder) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(folder), 'utf8'));
      return raw && raw.folder === folder ? raw : emptyState(folder);
    } catch { return emptyState(folder); }
  }

  write(folder, state) {
    writeStateJson(this.fileFor(folder), { ...state, folder }, 2);
    return state;
  }

  view(folder) {
    const state = this.read(folder);
    const current = state.versions.find(v => v.n === state.current) || state.versions[0];
    return {
      current: state.current, text: current.text, versions: state.versions.map(v => ({ n: v.n, at: v.at, note: v.note })),
      autoPropose: state.autoPropose, abandonReason: state.abandonReason,
      holdout: state.split ? { digest: state.split.digest, n: state.split.holdout.length, frozenAt: state.split.frozenAt } : null,
      privateLessons: (state.privateLessons || []).length,
    };
  }

  promptFor(folder, query = '') {
    const state = this.read(folder);
    const current = state.versions.find(v => v.n === state.current);
    return promptForSkill(current?.text || '', query);
  }

  freeze(folder, cases) {
    const state = this.read(folder);
    const split = freezeSplit(state.split, cases);
    return this.write(folder, { ...state, split });
  }

  apply(folder, text, { note = '候选', diff = null } = {}) {
    if (diff) checkDiff(diff);
    const body = boundSkill(text);
    if (blockingKinds(body).length) throw new Error('Skill 含密钥，不能生效');
    skillMemory(body);
    const state = this.read(folder);
    const n = (state.versions.at(-1)?.n || 0) + 1;
    const versions = [...state.versions, { n, text: body, at: nowMs(), note }];
    return this.write(folder, { ...state, current: n, versions });
  }

  rollback(folder, version) {
    const state = this.read(folder);
    const found = state.versions.find(v => v.n === Number(version));
    if (!found) throw new Error('没有这个 Skill 版本');
    return this.write(folder, { ...state, current: found.n });
  }

  noteBatch(folder, report) {
    return this.write(folder, recordBatch(this.read(folder), report));
  }

  savePrivate(folder, lesson) {
    const clean = Experience.sanitizeLesson(lesson);
    if (!clean) throw new Error('这条教训不够具体，未写入');
    const state = this.read(folder);
    const privateLessons = [...(state.privateLessons || [])];
    if (!privateLessons.some(row => Experience.isNearDuplicate(row.text, clean.text))) privateLessons.push({ ...clean, at: nowMs(), private: true });
    return this.write(folder, { ...state, privateLessons });
  }
}

// ---- 私有沉淀与 Yu-Gong 三关 -------------------------------------------------------------------------------------------------
function distillLesson(raw) {
  const signature = Experience.extractFailureSignature(raw.why || raw.text || '', raw.tail || '');
  const lesson = Experience.sanitizeLesson({
    text: raw.text || signature, trigger: raw.trigger, fix: raw.fix, source: raw.source || 'verified', category: raw.category,
  });
  if (!lesson) return null;
  const scrubbed = scrubText(lesson.text);
  if (!scrubbed || leftoverFiles(scrubbed.text).length) return null;
  return { ...lesson, text: scrubbed.text, category: Experience.classifyLesson(lesson.text).category };
}

function localDuplicate(text, shelfData) {
  const needle = String(text || '');
  const rows = [...(shelfData.modules || []), ...(shelfData.roles || []), ...(shelfData.lessons || [])];
  return rows.find(row => Experience.isNearDuplicate(needle, [row.name, row.summary, row.description, row.when].filter(Boolean).join(' ')));
}

function qualityGate(item) {
  const source = String(item.source || '');
  const firstHand = /verified|一手|counterexample|holdout/.test(source);
  const raw = String(item.lessonText || item.text || '');
  const text = lessonText(raw);
  const scrubbed = scrubText(text);
  const issues = [];
  if (!firstHand) issues.push('缺少一手源标注');
  if (!scrubbed || leftoverFiles(scrubbed.text).length || blockingKinds(raw).length || blockingKinds(text).length) issues.push('脱敏未通过');
  try { inspectAsset(scrubbed?.text || text); } catch (error) { issues.push(error.message); }
  if (item.kind === 'lesson' || !item.kind) {
    const lessonIssues = contract.lessonIssues(item.lessonBody || '');
    if (item.lessonBody && lessonIssues.length) issues.push(lessonIssues[0].reason);
  }
  if (item.submission) {
    try { contract.validate(item.submission, item.kind || 'lesson'); } catch (error) { issues.push(error.message); }
  }
  const draft = issues.length > 0 || item.autoSummary === true;
  return { ok: !draft, draft, issues, text: scrubbed?.text || text };
}

async function promoteGates(item, { holdoutOk, shelfData, ask } = {}) {
  if (!holdoutOk) return { ok: false, stage: 1, reason: '本地留出集尚未验证有效' };
  const dup = localDuplicate(item.name || item.text, shelfData || { modules: [], roles: [], lessons: [] });
  if (dup) return { ok: false, stage: 1, reason: '与公共库「' + (dup.name || dup.id) + '」重复', duplicate: dup };
  const quality = qualityGate(item);
  if (quality.draft) return { ok: false, stage: 2, reason: quality.issues.join('；') || '低质自动总结标为 draft，不公开', draft: true, quality };
  if (ask) {
    const held = await shareCheck(quality.text, ask);
    if (held) return { ok: false, stage: 2, reason: held, quality };
  }
  return { ok: true, stage: 3, quality };
}

function shareBatch(items) {
  return (items || []).slice(0, MAX_SHARE);
}

function shelfForDedup(services) {
  return shelf.gather(services);
}

function trackSummary(cells) {
  return {
    results: Track.results(cells),
    standing: Track.standing(cells, { role: 'write', kind: 'logic', difficulty: 'normal' }, { provider: 'claude', model: 'default' }),
  };
}

module.exports = {
  HOLDOUT_SHARE, ABANDON_BATCHES, MAX_SKILL_LINES, MAX_SHARE,
  boundSkill, skillMemory, recallSkill, promptForSkill,
  splitHoldout, freezeSplit, proposalContext, assertNoLeak, casesFromRegressions, casesFromArchive,
  checkDiff, scoreCase, scoreRun, defaultRunner, runEval, diagnose, recordBatch,
  SkillStore, distillLesson, localDuplicate, qualityGate, promoteGates, shareBatch, shelfForDedup, trackSummary,
};
