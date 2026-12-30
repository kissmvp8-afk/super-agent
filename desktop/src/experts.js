'use strict';
const { writeStateJson } = require('./state-json');
const tastes = require('./expert-tastes');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { noteName, START, END } = require('./obsidian');
const vaultFiles = require('./vault-files');
const { lessonText } = require('./redaction');
const { cleanReportText } = require('./professional-report');

const hash = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
const checklist = (level, text, rule) => ({ level, text, rule });
const guides = require('./guide-experts');
const { RESEARCH_EXPERT_SEEDS } = require('./research-experts-seeds');
const { mentions, adviceApplies, mustApplies, ownWords } = require('./expert-triggers');
const SEEDS = [
  ...guides.seeds,
  ...RESEARCH_EXPERT_SEEDS,
  {
    id: 'delivery-review',
    name: '软件验收',
    templates: ['build'],
    triggers: [],
    checks: [
      checklist('must', '交付先经过模块检查', 'review'),
      checklist('advice', '关键改动尽量附带可复跑测试或页面自检说明'),
    ],
  },
  {
    id: 'frontend-ui',
    name: '界面与交互规范',
    templates: ['build'],
    triggers: ['界面', '前端', '网页', '页面', '弹窗', '按钮', '样式', 'CSS', 'UI', '组件', '布局'],
    checks: [
      checklist('advice', '检查桌面与窄屏下是否有遮挡、截断和键盘可关闭路径'),
      checklist('advice', '保持视觉风格统一，高频操作直接可达不用反复滑动'),
    ],
  },
  {
    id: 'backend-security',
    name: '接口与安全审计',
    templates: ['build'],
    triggers: ['接口', '后端', '数据库', 'API', '登录', '鉴权', '权限', 'SQL', '迁移', '安全', '密码', '导出'],
    checks: [
      checklist('advice', '核对异常输入校验、权限边界与失败回滚路径'),
      checklist('advice', '敏感凭据不入日志也不落盘明文'),
    ],
  },
  {
    id: 'ops-watch',
    name: '例行运维与巡检',
    templates: ['ops'],
    triggers: [],
    checks: [
      checklist('advice', '先核对指标口径与最近一次正常基线，再决定是否告警'),
    ],
  },
];
const boundRules = new Map(SEEDS.flatMap(p => p.checks.filter(c => c.rule).map(c => [c.text, c.rule])));
const sections = ['知识', '出场条件', '验收清单', '口味', '履历'];
const short = (v, max = 400) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\r\n\0]/.test(v)) throw new Error('专家卡片的文字为空或过长');
  return v.trim();
};
function profile(v) {
  const list = (a, f, max = 32) => {
    if (!Array.isArray(a) || a.length > max) throw new Error('专家卡片的条目不完整');
    return a.map(f);
  };
  const templates = list(
    v.templates,
    (t) => {
      if (!['research', 'writing', 'survey', 'build', 'ops', 'district', 'project', 'planning'].includes(t)) throw new Error('专家模板不对');
      return t;
    },
    5,
  );
  const checks = list(v.checks, (c) => {
    if (!['must', 'advice'].includes(c?.level)) throw new Error('请标明必须或建议');
    const text = short(c.text);
    // Built-in checks retain a rule only while their criterion still says what that rule measures.
    const rule = boundRules.get(text);
    return { level: c.level, text, ...(rule ? { rule } : {}) };
  });
  if (!checks.length || !templates.length) throw new Error('专家需要出场模板和至少一条验收标准');
  return {
    name: short(v.name, 60),
    templates,
    triggers: list(v.triggers || [], (t) => short(t, 100)),
    checks,
    knowledge: list(v.knowledge || [], (k) => ({ text: short(k.text), source: short(k.source || '私人经验', 80) }), 96),
    tastes: list(v.tastes || [], (t) => short(t)),
    ...(v.origin ? { origin: v.origin } : {}),
  };
}
function lines(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+(.+?)\s*$/)?.[1])
    .filter(Boolean);
}
function selectKnowledge(items = [], goal = '', limit = 6) {
  if (!Array.isArray(items) || !Number.isSafeInteger(limit) || limit <= 0) return [];
  if (items.length <= limit) return items;
  const pinnedCount = Math.min(2, limit);
  const tokens = [...new Set(ownWords(goal).toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}|[\u4e00-\u9fff]{2,}/g))];
  const scored = items.slice(0, -pinnedCount).map((item, index) => {
    const text = String(item?.text || '').toLowerCase();
    return { item, index, hits: tokens.filter(token => text.includes(token)).length };
  });
  scored.sort((a, b) => b.hits - a.hits || b.index - a.index);
  const chosen = scored.slice(0, limit - pinnedCount).sort((a, b) => a.index - b.index);
  return [...chosen.map(row => row.item), ...items.slice(-pinnedCount)];
}
function measured(rule, d) {
  // a survey whose lookups are used up lists what it could not back as 待核实 (documents.js openPoint) and may cite nothing
  if (d.unsourced === true && rule === 'options') return d.options >= 2;
  if (d.unsourced === true && rule === 'sources') return d.independent === true;
  switch (rule) {
    case 'options':
      return d.options >= 2 && d.sources?.length > 0;
    case 'measured':
      return d.measured === true;
    case 'baseline':
      return d.baseline === true;
    case 'seeds':
      return d.seeds >= 2;
    case 'reward':
      return d.reward === true;
    case 'comparison':
      return d.metrics >= 2;
    case 'sources':
      return d.ownWork === true || (d.independent === true && d.sources?.length > 0);
    case 'review':
      return d.reviewed === true;
    default:
      return null;
  }
}
class Experts {
  constructor(file, { defaultVault = () => null, catalog } = {}) {
    Object.assign(this, { file, defaultVault, catalog });
    this.preparing = new Map();
    this.data = { profiles: {}, ledger: {}, dismissed: {}, drafts: {}, known: {}, vault: null };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, this.data);
  }
  vault() {
    return this.data.vault || this.defaultVault() || null;
  }
  folder(id, name) {
    return ['Super Agent', '专家公寓', noteName(name).slice(0, 46) + '-' + id];
  }
  get(id) {
    const base = this.data.profiles[id] || SEEDS.find((s) => s.id === id);
    if (!base) return null;
    const p = { ...profile(base), id, source: base.source },
      vault = this.vault();
    const content = {};
    let handwritten = [];
    if (vault && fs.existsSync(vault))
      for (const k of sections.slice(0, 4)) {
        const file = vaultFiles.locate(vault, [...this.folder(id, base.name), k + '.md']);
        if (!fs.existsSync(file) || this.data.refresh?.[id]) continue;
        if (fs.statSync(file).size >= 256 * 1024) {
          p.problem = '「' + p.name + '」的' + k + '笔记过大，请精简后继续';
          continue;
        }
        const source = fs.readFileSync(file, 'utf8');
        content[k] = lines(source);
        if (k === '口味') {
          const a = source.indexOf(START), b = source.indexOf(END);
          content[k] = a >= 0 && b > a ? lines(source.slice(a + START.length, b)) : [];
          handwritten = lines(a >= 0 && b > a ? source.slice(0, a) + source.slice(b + END.length) : source);
        }
        if (k === '验收清单') {
          const a = source.indexOf(START),
            b = source.indexOf(END);
          const managed = lines(a >= 0 && b > a ? source.slice(a + START.length, b) : source);
          if (
            !content[k].some((line) => /^(必须|建议)[：: ]+\S/.test(line)) ||
            managed.some((line) => !/^(必须|建议)[：: ]+\S/.test(line))
          ) {
            p.problem = '「' + p.name + '」的验收清单需要至少一条「必须」或「建议」标准，请在 Obsidian 核对';
          }
        }
      }
    if (content['出场条件']) {
      const templates = content['出场条件'].filter((t) => t.startsWith('模板 ')).map((t) => t.slice(3));
      p.templates = templates;
      p.triggers = content['出场条件'].filter((t) => !t.startsWith('模板 '));
    }
    if (content['验收清单'])
      p.checks = content['验收清单']
        .filter((t) => /^(必须|建议)[：: ]+\S/.test(t))
        .map((t) => {
          const m = /^(必须|建议)[：: ]+(.+)/.exec(t);
          return checklist(
            m[1] === '必须' ? 'must' : 'advice',
            m[2],
            boundRules.get(m[2]),
          );
        });
    if (content['知识'])
      p.knowledge = content['知识'].map((t) => {
        const m = /^【([^】]+)】(.*)/.exec(t);
        return { text: m ? m[2] : t, source: m ? m[1] : '手写知识' };
      });
    const ledger = this.data.ledger[id] || {};
    for (const k of ledger.learned || []) {
      if (content['知识'] && ledger.exported?.includes(hash(k.text))) continue;
      if (!p.knowledge.some((x) => x.text === k.text)) p.knowledge.push(k);
    }
    let entries = (content['口味'] || ledger.exportedTastes || p.tastes).map(tastes.parse);
    for (const edit of ledger.tasteEdits || []) entries = tastes.apply(entries, edit);
    p.managedTastes = entries.map(tastes.format);
    p.tasteEntries = [...entries, ...handwritten.map(tastes.parse)];
    p.tastes = p.tasteEntries.map(tastes.format);
    // Old habit experts duplicated a personal taste in their advice. Explicit musts and principles keep their scope.
    if (p.source === '用户习惯')
      p.checks = p.checks.map(c => c.level === 'advice' && !tastes.PRINCIPLE.test(c.text) && p.tasteEntries.some(e => e.text === c.text)
        ? { ...c, text: '交付前核对这个项目指定的偏好' } : c);
    if (ledger.ideas) p.ideas = ledger.ideas;
    p.used = Object.keys(ledger.uses || {}).length;
    p.blocked = Object.keys(ledger.blocks || {}).length;
    return p;
  }
  teamProfiles() {
    // Never include handwritten vault notes, private tastes, prompts or project history.
    return this.ids().flatMap(id => {
      const base = this.data.profiles[id] || SEEDS.find(s => s.id === id);
      if (!base?.checks?.length) return [];
      return [{ kind: 'expert', name: base.name, checks: base.checks.map(c => c.text) }];
    });
  }
  ids() {
    return [...new Set([...SEEDS.map((s) => s.id), ...Object.keys(this.data.profiles)])];
  }
  match(folder, request, template, goal) {
    const remembered = this.data.tasteContexts?.[hash(folder + '\0' + request)]?.goal;
    if (remembered) goal = remembered + ' ' + goal;
    const scope = hash(folder + '\\0' + request),
      list = [];
    for (const id of this.ids()) {
      if (this.data.dismissed[hash(folder)]?.includes(id)) continue;
      const p = this.get(id);
      if (
        !p.templates.includes(template) ||
        (p.triggers.length && !p.triggers.some((t) => mentions(goal, t)))
      )
        continue;
      if (p.origin?.role) this.catalog?.()?.projectRole?.({ id: p.origin.role }, folder);
      const ledger = (this.data.ledger[id] ??= { uses: {}, blocks: {}, learned: [], pending: {} });
      if (!ledger.uses[scope]) {
        ledger.uses[scope] = hash(folder);
        this.save();
      }
      list.push(p);
    }
    return list;
  }
  projectLabel(folder) {
    const labels = (this.data.tasteProjects ??= {});
    const id = hash(folder);
    if (!labels[id]) {
      const name = path.basename(folder).replace(/[、·\r\n]/g, ' ').slice(0, 60) || '项目';
      labels[id] = Object.values(labels).includes(name) ? name + ' (' + id.slice(0, 5) + ')' : name;
    }
    return labels[id];
  }
  async prepare(folder, request, template, goal, words, ask, { revision = false, describe, relayed = false } = {}) {
    // Overlapping requests in a building share the answer to its first question.
    const previous = this.preparing.get(folder) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const contexts = (this.data.tasteContexts ??= {});
      const key = hash(folder + '\0' + request);
      const existing = contexts[key];
      if (existing && !revision) return [];
      const changed = [];
      let preference = tastes.preference(words);
      const last = this.data.lastTaste?.[hash(folder)];
      if (!preference && tastes.KEEP_LAST.test(words) && last) preference = { text: last.text, persistent: true };
      if (revision && !preference) return [];
      const list = this.match(folder, request, template, goal);
      const relevant = list.filter(p => p.tasteEntries.length);
      const author = (relevant.find(p => p.triggers.length) || list.find(p => p.triggers.length) || relevant[0] || list[0])?.id;
      if (!author || (!preference && !relevant.length)) {
        // A coordinator paraphrase may mention a style the user never requested.
        if (relayed) { contexts[key] = { values: {}, goal: goal.slice(0, 600) }; this.save(); }
        return [];
      }
      const project = this.projectLabel(folder);
      const entries = list.flatMap(p => p.tasteEntries);
      let scene = existing?.scene || tastes.scenario(goal, entries, project);
      if (!existing && describe && !tastes.familiar(goal, entries, project)) {
        const result = await describe({ folder, request, goal, scenes: [...new Set(entries.map(e => e.scene).filter(s => s !== tastes.LEGACY))] });
        if (typeof result === 'string' && result.trim() && result.length <= 56 && !/[·\r\n/\\<>]/.test(result)) scene = result.trim();
      }
      const record = { ...existing, scene, goal: goal.slice(0, 600), values: existing?.values || {} };
      const sharedAnswers = new Map();
      for (const p of list) {
        if (p.id !== author && !p.tasteEntries.length) continue;
        const choice = tastes.choose(p.tasteEntries, record.scene, project);
        let value = choice.value, remember = choice.bind, legacy;
        if (preference) {
          // An explicit request wins over all the experts' softer preferences for this job.
          value = preference.text;
          remember = preference.persistent && p.id === author;
        } else if (choice.choices) {
          const signature = JSON.stringify(choice.choices);
          if (!sharedAnswers.has(signature)) sharedAnswers.set(signature, await ask(p.name, choice.choices, project));
          value = sharedAnswers.get(signature);
          if (!choice.choices.includes(value)) throw new Error('请先选一下这个项目的口味');
          remember = true;
          legacy = choice.legacy;
        }
        if (!value) continue;
        const local = p.tasteEntries.find(e => e.scene === record.scene && e.projects.includes(project));
        if (remember && local?.text !== value) {
          changed.push(p.id);
          const ledger = this.data.ledger[p.id];
          (ledger.tasteEdits ??= []).push({ project, scene: record.scene, text: value, previous: local?.text, legacy });
          if (local) (ledger.tasteHistory ??= []).push(new Date().toISOString().slice(0, 10) + ' ' + project + ' · ' + record.scene + '：从 ' + local.text + ' 改成 ' + value);
        }
        record.values[p.id] = { text: value, temporary: Boolean(preference && !remember) };
      }
      contexts[key] = record;
      if (preference) (this.data.lastTaste ??= {})[hash(folder)] = { request, text: preference.text };
      this.save();
      return changed;
    });
    this.preparing.set(folder, next);
    try { return await next; } finally { if (this.preparing.get(folder) === next) this.preparing.delete(folder); }
  }
  tasteFor(p, folder, request, goal) {
    const record = this.data.tasteContexts?.[hash(folder + '\0' + request)];
    const project = this.data.tasteProjects?.[hash(folder)];
    const scene = record?.scene || tastes.scenario(goal, p.tasteEntries);
    const chosen = record?.values[p.id];
    const local = p.tasteEntries.find(e => e.scene === scene && project && e.projects.includes(project));
    const text = chosen?.temporary ? chosen.text : local?.text;
    const principles = p.tasteEntries.filter(e => tastes.PRINCIPLE.test(e.text)).map(e => '长期原则：' + e.text);
    return [...principles, ...(text && text !== tastes.DELEGATE ? ['这次的口味（用户当下的要求优先）：' + text] : [])].join('\n');
  }
  prompt(folder, req, template, goal) {
    const list = this.match(folder, req, template, goal);
    if (!list.length) return '';
    const problem = list.find((p) => p.problem)?.problem;
    if (problem) throw new Error(problem);
    // (6th CartPole run) a pure-simulation topic still read IRB, IACUC and the Declaration of Helsinki: a reminder or a piece of
    // knowledge tied to a situation (human subjects, submission…) is left out where that situation is not in play, as in inspect.
    const applies = (text) => adviceApplies(text, { goal, template });
    // a piece of knowledge the goal itself names (「Prompt Injection」) is in play whatever its situation
    // (7th CartPole run) short tokens (「rl」「sb3」) matched inside unrelated words and let the Helsinki and IACUC notes back in:
    // a word of the goal names a piece of knowledge only when it is long enough to mean something and stands as a word there.
    const tokens = [...new Set(ownWords(goal).toLowerCase().match(/[a-z][a-z0-9_-]{3,}|[\u4e00-\u9fff]{4,}/g) || [])];
    const named = (text) => tokens.some((w) => mentions(String(text || '').toLowerCase(), w));
    const shown = list
      .map((p) => ({ p, checks: p.checks.filter((c) => c.level === 'must' ? mustApplies(c.text, { goal, template }) : applies(c.text)),
        knowledge: selectKnowledge((p.knowledge || []).filter((k) => applies(k.text) || named(k.text)), goal) }))
      .filter(({ checks, knowledge }) => checks.length || knowledge.length);
    if (!shown.length) return '';
    return (
      '\n大堂专家的开工要求。复核时自定义清单须逐项返回 expertChecks 数组，每项为 {id,pass,note}。' +
      shown
        .map(
          ({ p, checks, knowledge }) => require('./paper-integrity').untrustedData(
            '\n【' +
            p.name +
            '】\n' +
            checks
              .map((c) => p.id + '.' + hash(c.text) + ' ' + (c.level === 'must' ? '必须' : '建议') + ' ' + c.text)
              .join('\n') +
            '\n' +
            knowledge
              .map((k) => k.text)
              .join('\n') +
            '\n' +
            this.tasteFor(p, folder, req, goal)),
        )
        .join('')
    );
  }
  inspect({ folder, request, template, goal, scope, attempt, evidence, checks = [], professional = false }) {
    const problems = [],
      mustItems = [],
      advice = [];
    let needsRun = false;
    for (const p of this.match(folder, request, template, goal)) {
      if (p.problem) throw new Error(p.problem);
      const ledger = this.data.ledger[p.id],
        exercise = hash(folder + '\\0' + request + '\\0' + scope);
      const pending = ledger.pending[exercise] || [];
      const suggestions = [];
      for (const c of p.checks) {
        const id = p.id + '.' + hash(c.text),
          reply = Array.isArray(checks) && checks.find((a) => a?.id === id);
        // a must about a topic the project does not touch (an IRB number for a simulation) is not shown, so it is not asked either
        if (c.level === 'must' && !mustApplies(c.text, { goal, template })) continue;
        const result = measured(c.rule, evidence);
        if (result === true || (result === null && reply?.pass === true && typeof reply.note === 'string' && reply.note.trim()))
          continue;
        const detail = typeof reply?.note === 'string' ? lessonText(reply.note).slice(0, 160) : '';
        const why = p.name + ' · ' + c.text + (professional && reply?.note ? '：' + cleanReportText(reply.note).slice(0, 240) : '');
        if (c.level === 'advice') {
          // a situational reminder the reviewer did not raise is left out where the situation is not in play
          if (!(reply && reply.pass === false) && !adviceApplies(c.text, { goal, template })) continue;
          advice.push(why);
          suggestions.push(why);
          continue;
        }
        problems.push(why);
        mustItems.push(p.name + ' · ' + c.text);
        if (['measured', 'baseline', 'seeds', 'reward', 'comparison'].includes(c.rule)) needsRun = true;
        const incident = hash(exercise + '\\0' + id);
        ledger.blocks[incident] ??= { attempt };
        const lesson = detail ? c.text + '：' + detail : c.text;
        if (!pending.includes(lesson)) pending.push(lesson);
      }
      (ledger.advice ??= {})[exercise] = { folder: hash(folder), notes: suggestions };
      if (pending.length) ledger.pending[exercise] = pending;
      if (!problems.some((s) => s.startsWith(p.name + ' · ')) && pending.length) {
        for (const text of pending) this.learn(p.id, '交付前复查「' + text + '」。这条问题曾在返工后通过验收。');
        delete ledger.pending[exercise];
      }
    }
    this.save();
    return { problems, advice, needsRun, mustItems };
  }
  learn(id, text) {
    const ledger = this.data.ledger[id];
    if (!ledger) return;
    const clean = lessonText(text).slice(0, 400);
    if (clean && !ledger.learned.some((k) => k.text === clean)) {
      ledger.learned.push({ text: clean, source: '项目验证' });
      this.save();
    }
  }
  residents(folder, requests) {
    const scopes = requests?.map(request => hash(folder + '\\0' + request));
    const key = hash(folder),
      dismissed = this.data.dismissed[key] || [];
    return this.ids()
      .filter(id => {
        if (dismissed.includes(id)) return false;
        const uses = this.data.ledger[id]?.uses || {};
        return scopes ? scopes.some(scope => uses[scope] === key) : Object.values(uses).includes(key);
      })
      .map((id) => (this.data.profiles[id] || SEEDS.find((s) => s.id === id)).name);
  }
  list(folder) {
    const cards = this.ids().map((id) => this.get(id));
    const dismissed = this.data.dismissed[hash(folder)] || [];
    return {
      cards: cards.map((p) => ({
        ...p,
        advice: [
          ...new Set(
            Object.values(this.data.ledger[p.id]?.advice || {})
              .filter((x) => x.folder === hash(folder))
              .flatMap((x) => x.notes),
          ),
        ],
        present: !dismissed.includes(p.id) && Object.values(this.data.ledger[p.id]?.uses || {}).includes(hash(folder)),
        dismissed: dismissed.includes(p.id),
      })),
      drafts: Object.entries(this.data.drafts).map(([id, p]) => ({ id, ...p })),
      vault: this.vault(),
    };
  }
  dismiss(folder, id, restore = false) {
    if (!this.get(id)) throw new Error('找不到这位专家');
    const key = hash(folder),
      set = new Set(this.data.dismissed[key] || []);
    if (restore) set.delete(id);
    else set.add(id);
    this.data.dismissed[key] = [...set];
    this.save();
  }
  propose(v, source, key = randomUUID()) {
    const draft = profile(v),
      id = 'x-' + hash(key);
    if (this.data.profiles[id] || this.data.known[id]) return id;
    this.data.drafts[id] = { ...draft, source };
    this.save();
    return id;
  }
  keep(id, yes) {
    const p = this.data.drafts[id];
    if (!p) throw new Error('这份专家草稿已处理');
    if (yes) this.data.profiles[id] = p;
    this.data.known[id] = true;
    delete this.data.drafts[id];
    this.save();
    return id;
  }
  seat(folder, request, id) {
    if (!this.get(id) || this.data.dismissed[hash(folder)]?.includes(id)) return null;
    const ledger = (this.data.ledger[id] ??= { uses: {}, blocks: {}, learned: [], pending: {} });
    const use = hash(folder + '\\0' + request);
    if (!ledger.uses[use]) { ledger.uses[use] = hash(folder); this.save(); }
    return ledger;
  }
  // The Memory page: the tastes learned for an occasion (「做海报时」), each once, with the projects they came from. Only what a project
  // of the user's chose; an expert's own starting taste is not the user's, and a line written by hand in the notes stays theirs to edit.
  learnedTastes() {
    const out = new Map();
    for (const id of this.ids()) for (const line of this.get(id).managedTastes) {
      const e = tastes.parse(line);
      if (!e.projects.length || e.scene === tastes.LEGACY || e.text === tastes.DELEGATE) continue;
      const key = e.scene + '\0' + e.text;
      const row = out.get(key) || { scene: e.scene, text: e.text, projects: [] };
      row.projects = [...new Set([...row.projects, ...e.projects])];
      out.set(key, row);
    }
    return [...out.values()];
  }
  forgetTaste(scene, text) {
    let found = false;
    for (const id of this.ids()) {
      if (!this.get(id).managedTastes.map(tastes.parse).some(e => e.scene === scene && e.text === text)) continue;
      const ledger = (this.data.ledger[id] ??= { uses: {}, blocks: {}, learned: [], pending: {} });
      (ledger.tasteEdits ??= []).push({ scene, text, forget: true });
      found = true;
    }
    if (found) this.save();
    return found;
  }
  rememberTaste(id, line) {
    const ledger = this.data.ledger[id], entry = tastes.parse(line);
    if (!ledger || !entry.projects.length || this.get(id).tastes.includes(tastes.format(entry))) return;
    for (const project of entry.projects) (ledger.tasteEdits ??= []).push({project, scene:entry.scene, text:entry.text});
    this.save();
  }
  sync(vault, ids = this.ids(), { tasteOnly = false } = {}) {
    // Read direct edits from the previously selected vault before switching its location.
    const profiles = ids.map((id) => this.get(id));
    for (const p of profiles) {
      const dir = this.folder(p.id, p.name);
      const learned = p.knowledge.filter((k) => k.source === '项目验证');
      const statsFile = vaultFiles.locate(vault, [...dir, '履历.md']);
      const statsNote = fs.existsSync(statsFile) ? fs.readFileSync(statsFile, 'utf8') : '';
      const marks = [statsNote.indexOf(START), statsNote.indexOf(END)];
      const earlier = marks[0] >= 0 && marks[1] > marks[0] ? lines(statsNote.slice(marks[0] + START.length, marks[1])) : [];
      const stats = ['请过 ' + p.used + ' 次，挡下 ' + p.blocked + ' 个问题。', ...new Set([...earlier, ...learned.map(k => k.text), ...(this.data.ledger[p.id]?.tasteHistory || [])].map(t => '- ' + t))].join('\n') + guides.historyText(p.ideas);
      const body = [
        p.knowledge.map((k) => '【' + k.source + '】' + k.text),
        [...p.templates.map((t) => '模板 ' + t), ...p.triggers],
        p.checks.map((c) => (c.level === 'must' ? '必须：' : '建议：') + c.text),
        p.managedTastes,
        [],
      ];
      for (const [i, k] of sections.entries()) {
        if (tasteOnly && k !== '口味' && k !== '履历') continue;
        const parts = [...dir, k + '.md'];
        if (k === '口味') {
          vaultFiles.write(vault, parts, body[i].map(t => '- ' + t).join('\n'), { managed: true });
        } else if (this.data.refresh?.[p.id] && k !== '履历') {
          const file = vaultFiles.locate(vault, parts);
          const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
          const a = old.indexOf(START),
            b = old.indexOf(END);
          const personal = lines(a < 0 || b < a ? old : old.slice(0, a) + old.slice(b + END.length));
          const rows = body[i].filter((t) => !personal.includes(t) && !personal.includes(t.replace(/^【[^】]+】/, '')));
          vaultFiles.write(vault, parts, rows.map((t) => '- ' + t).join('\n'), { managed: true });
        } else if (k === '知识') {
          const file = vaultFiles.locate(vault, parts);
          const written = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
          // Only write learned entries to the managed block; handwritten bullets outside stay where they are.
          const start = written.indexOf(START),
            end = written.indexOf(END);
          const existing = lines(start >= 0 && end > start ? written.slice(start + START.length, end) : '');
          const added = body[i].filter(
            (line) => !lines(written).some((v) => v === line || v === line.replace(/^【[^】]+】/, '')),
          );
          vaultFiles.write(vault, parts, [...existing, ...added].map((v) => '- ' + v).join('\n'), { managed: true });
        } else
          vaultFiles.write(vault, parts, k === '履历' ? stats : body[i].map((v) => '- ' + v).join('\n'), {
            managed: true,
            onlyMissing: k !== '履历',
          });
      }
      const ledger = this.data.ledger[p.id];
      if (ledger) {
        if (!tasteOnly) {
          ledger.learned = ledger.learned.filter((k) => p.knowledge.some((row) => row.text === k.text));
          ledger.exported = ledger.learned.map((k) => hash(k.text));
        }
        ledger.tasteEdits = [];
        ledger.exportedTastes = p.managedTastes;
      }
    }
    this.data.vault = vault;
    if (!tasteOnly && this.data.refresh) for (const id of ids) delete this.data.refresh[id];
    this.save();
  }
}
module.exports = { Experts, SEEDS, profile, hash, selectKnowledge };
