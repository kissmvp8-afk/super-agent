'use strict';
const registry = require('./protocol-registry');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const proof = require('./paper-proof');
const { canonical } = require('./providers');
const integrity = require('./paper-integrity');
const disclosure = require('./ai-disclosure');
const protocol = require('./research-protocol');
const { figures, draw, drawBarComparison, drawDistribution, drawAblationForest, composite, panelCols, venueCanvas, venueSpec, auditFigureSpec, AUDIT_WORDS, roundValue } = require('./paper-figures');
const notes = require('./obsidian');
const vaultFiles = require('./vault-files');
const bib = require('./paper-bib');
const length = require('./paper-length');
const run = promisify(execFile);
const DEFAULTS = ['摘要', '引言', '相关工作', '方法', '实验', '结论'];
const DELIVERABLE_DEFAULTS = Object.freeze({
  prd: ['背景与目标', '用户与场景', '核心功能设计', '非功能与合规要求', '里程碑与验收标准'],
  adr: ['背景与问题', '候选方案对比', '最终决策与理由', '取舍与风险', '实施与回滚计划'],
  'tech-selection': ['选型目标与约束', '候选技术与开源生态对比', '实测基准与许可证/安全审查', '推荐方案与迁移路径'],
  competitor: ['市场格局与定位', '核心竞品功能矩阵', '用户痛点与差评分析', '定价与商业模式', '差异化切入建议'],
  weekly: ['本周目标与结论', '关键进展与实测指标', '卡点与风险', '下周计划'],
});
const CLASSES = {
  article: 'article', nature:'article', science:'article', cell:'article', ieee: 'IEEEtran', acm: 'acmart',
  // robotics venues on the IEEE template: RA-L and T-RO as journal papers, ICRA and IROS as conference papers
  ral: 'IEEEtran', tro: 'IEEEtran', icra: 'IEEEtran', iros: 'IEEEtran',
  neurips: 'article', icml: 'article', iclr: 'article', cvpr: 'article', lncs: 'llncs',
  markdown: null, prd: null, adr: null, 'tech-selection': null, competitor: null, weekly: null,
};
const VENUE_PAGE_LIMITS = Object.freeze({ neurips: 9, icml: 8, iclr: 9, cvpr: 8, ieee: 8, acm: 8, lncs: 14 });
function options(input = {}) {
  input ??= {};
  const format = input.format || 'article',
    chapters = input.chapters || DELIVERABLE_DEFAULTS[format] || DEFAULTS;
  if (
    !Object.hasOwn(CLASSES, format) ||
    !Array.isArray(chapters) ||
    !chapters.length ||
    chapters.length > 16 ||
    chapters.some((t) => typeof t !== 'string' || !t.trim() || t.length > 60 || /[\r\n\0]/.test(t))
  )
    throw new Error('请填写一到十六个章节名并选择论文模板');
  const names = chapters.map((t) => t.trim());
  if (new Set(names).size !== names.length) throw new Error('章节名称不能重复');
  const terms = key => {
    const list = input[key] ?? [];
    if (!Array.isArray(list) || list.length > 64 || list.some(t => typeof t !== 'string' || !t.trim() || t.length > 200))
      throw new Error('请逐个填写需要隐去的姓名或机构');
    return [...new Set(list.map(t => t.trim()))];
  };
  return { format, chapters: names, ...(input.anonymous === true ? {
    anonymous: true, authorNames: terms('authorNames'), institutions: terms('institutions'),
  } : {}), ...(input.includeManifest === true ? { includeManifest: true } : {}) };
}
const manualKinds = require('./research-records').KINDS;
// A floor's goal carries the project hand-off below its first line (who it is for, the local Python path, the floor list…).
// That block is context for the AI that writes, never text of the paper: a real run (2026-12-11, PPO on CartPole) printed it
// 45 times into the exported paper, local path included, because every fact and the title were built from the whole goal.
const goalLine = goal => String(goal || '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
// The question the user asked, as the floor goal quotes it: 「…」 in 根据…回答「…」 or 验证「…」.
function goalTopic(goal) {
  const line = goalLine(goal);
  const quoted = line.match(/「([^」]{2,120})」/);
  return (quoted ? quoted[1] : line).trim().slice(0, 120);
}
// The paper's own title: the one the person typed, else the question the floor was asked.
const paperTitle = s => (typeof s?.paper?.title === 'string' && s.paper.title.trim()) || goalTopic(s?.goal) || '论文';
// What the evidence gate reads as the paper's heading: the typed title, else the goal's first line (never the hand-off block).
const proofHeading = s => (typeof s?.paper?.title === 'string' && s.paper.title.trim()) || goalLine(s?.goal);
// How a fact names its experiment: the room alone when the paper rests on one experiment, the room and its question otherwise.
const experimentName = (room, goal, many) => many ? room + ' · ' + goalTopic(goal).slice(0, 40) : String(room);
function researchRequests(floors, folder, id) {
  return floors.room(folder, id).filter(item => item.template === 'research')
    .flatMap(item => floors.floor(folder, item.floor)?.requests || []);
}
function factKey(info, text) {
  if (!info || typeof info !== 'object') return 'text:' + text;
  if (info.type === 'measurement') {
    if (info.joint) return ['joint', info.joint, info.room ?? '', info.round ?? '', info.key ?? ''].join(':');
    if (info.scope && /(?:消融|^B\d+ 对比)$/.test(String(info.scope))) return ['ablation', info.request ?? '', info.scope, info.key ?? ''].join(':');
    // Several schemes of one round share request, round, metric and scope; only the scheme's name tells them apart (12th CartPole
    // run: without it every rebuild handed the round's 2nd and 3rd schemes new F numbers, and a re-check showed one scheme's number
    // under another's sentence).
    // Use the historical identifier even though the displayed label now covers a confirmed mean.
    const scope = info.scope === '正式验证' ? '正式验证的单次实测' : info.scope;
    if (scope) return ['stat', info.request ?? '', info.round ?? '', info.key ?? '', scope, ...(info.alternative ? [info.alternative] : [])].join(':');
    return ['round', info.request ?? '', info.round ?? '', info.key ?? ''].join(':');
  }
  if (info.type === 'threshold') return ['threshold', info.request ?? '', info.key ?? ''].join(':');
  if (info.type === 'setting') return ['setting', info.request ?? '', info.key ?? ''].join(':');
  return ['other', info.type ?? '', info.request ?? '', text].join(':');
}
function seedFactMap(options = {}) {
  const map = {};
  if (options.factMap && typeof options.factMap === 'object') {
    for (const [k, v] of Object.entries(options.factMap))
      if (typeof v === 'string' && /^F[1-9]\d*$/.test(v)) map[k] = v;
  }
  if (!Object.keys(map).length && options.previousEvidence?.facts && options.previousEvidence?.factInfo) {
    for (const [id, info] of Object.entries(options.previousEvidence.factInfo)) {
      if (!/^F[1-9]\d*$/.test(id)) continue;
      const key = factKey(info, options.previousEvidence.facts[id] || '');
      if (!map[key]) map[key] = id;
    }
  }
  return map;
}
// What the research floor answered about its own set-up (floor-ask.js), its quote checked against the record: cited like any other
// 实验设定. Each fact keeps the F number it gets here, also when the evidence is put together again.
function addAsked(data, asks) {
  data.factMap ??= {};
  for (const a of asks) for (const f of a.preliminary ? [] : a.facts || []) {
    const info = { type: 'setting', request: 'ask', key: f.label + ' ' + f.name + ' ' + f.value, unit: f.unit, scope: '实验设定', origin: 'machine' };
    const key = factKey(info, ''), text = f.label + '的实验设定：' + f.name + '为 ' + f.value + f.unit;
    let fid = data.factMap[key];
    if (!fid) fid = 'F' + (1 + Math.max(0, ...Object.keys(data.facts).concat(Object.values(data.factMap)).map(x => Number(x.slice(1)) || 0)));
    data.factMap[key] = fid;
    data.facts[fid] = text;
    (data.prose ??= {})[fid] = f.name + '为 ' + f.value + (f.unit ? ' ' + f.unit : '');
    if (data.values) data.values[fid] = f.value + (f.unit ? ' ' + f.unit : '');
    (data.factInfo ??= {})[fid] = info;
    f.fact = fid;
  }
  return data;
}
function evidence(floors, folder, id, research, options = {}) {
  const sources = [],
    experiments = [],
    facts = {}, prose = {}, values = {}, factInfo = {}, registers = [], executions = [], attempts = [], jointFacts = [], methods = [], researchNotes = [];
  const ablations = [], plans = [], settingFacts = [], forkFacts = [];
  const factMap = seedFactMap(options);
  let factNumber = Object.values(factMap).reduce((max, fid) => Math.max(max, Number(fid.slice(1)) || 0), 0);
  const many = new Set(researchRequests(floors, folder, id)).size > 1;
  // text is what the writer and the checks read (which experiment, which round, which metric); words, when given, is how the
  // fact reads inside the paper's own sentences, without the room's name or the set-up label (a real run, 2026-12-12, printed
  // 「研究层第 0 轮的default_min_seed_return为 498.2」 in the abstract).
  // value, when given, is how the fact reads inside a chapter written for it (11th CartPole run: every {{F}} spelled out as a whole
  // statement made the prose repeat itself, 「默认组第 2 轮的默认组最低种子回报为 498.2」); the statement goes to the paper's appendix.
  // factKey / factMap keep a fact's F number stable across rounds and added experiments.
  function addFact(text, info, words, value) {
    const key = factKey(info, text);
    const existing = factMap[key];
    const fid = existing && !facts[existing] ? existing : 'F' + (++factNumber);
    factMap[key] = fid;
    facts[fid] = text;
    if (words && words !== text) prose[fid] = words;
    if (value != null && String(value).trim()) values[fid] = String(value).trim();
    factInfo[fid] = info;
    return fid;
  }
  for (const item of floors.room(folder, id)) {
    if (item.template === 'survey') {
      if (item.package?.method) researchNotes.push({ floor: item.floor, method: item.package.method });
      for (const source of item.package?.sources || [])
        if (typeof source === 'string' && !sources.includes(source)) sources.push(source);
    }
    if (item.template !== 'research') continue;
    const researchFloor = floors.floor(folder, item.floor);
    // The synthesis room's summary is an AI judgement, not a measurement, so it never becomes an {{F}} fact.
    // Joint runs are measured: they are numbered after every older fact, so a chapter already written keeps its F numbers.
    for (const j of [...(researchFloor?.jointHistory || []), researchFloor?.joint].filter(Boolean)) {
      for (const jr of j.results || []) {
        if (jr.room && research.get(jr.room)?.rounds.some(r => r.n === jr.round && r.basisChanged)) continue;
        for (const [k, v] of Object.entries(jr.metrics || {})) {
          if (!Number.isFinite(v)) continue;
          jointFacts.push(['', '联合实验 ' + (j.id || '') + '（' + (jr.stage || '联合') + '）的 ' + k + ' 实测为 ' + v,
            { type: 'measurement', joint: j.id, room: jr.room, round: jr.round, key: k, scope: '联合实验' }]);
        }
      }
    }
    for (const req of researchFloor.requests) {
      const stored = research.get(req);
      if (!stored) continue;
      const state = { ...stored, rounds: (stored.rounds || []).filter(r => !r.basisChanged),
        invalidRounds: new Set((stored.rounds || []).filter(r => r.basisChanged).map(r => r.n)) };
      methods.push({ request: req, rounds: require('./research-method').ledger(state) });
      for (const r of state.rounds || []) {
        if(r.sharedResult)continue;
        for(const [i,trial] of (r.expertTrials||[]).entries())
          attempts.push({request:req,round:r.n,attempt:i+1,status:'待复核',metrics:Object.fromEntries(Object.entries(trial.metrics||{}).filter(([,v])=>Number.isFinite(v)))});
        for(const id of new Set(r.trace?.attempts||[]))attempts.push({request:req,round:r.n,attempt:id,status:r.executionErrors?.some(e=>e.attempt===id)?'运行出错':r.trace.attempts.at(-1)===id && r.step==='decided' && r.critique?.verdict!=='changes'?'已复核':'尚无最终判定'});
        for (const err of r.executionErrors || []) executions.push({request:req, round:r.n, ...err});
      }
      if (state.protocol) registers.push({...protocol.manifest(state.protocol,state.rounds.flatMap(r=>(r.observations||[]).map(a=>({...a,round:r.n})))),request:req});
      if (state.status !== 'done') continue;
      if (require('./research-ablation').resultKey(state.ablation)) plans.push({ req, state, plan: state.ablation });
      const thresholds = state.roadmap?.thresholds || [];
      const rounds = state.rounds.filter(r=>!r.sharedResult && !r.ablationId)
        .filter((r) => r.step === 'decided' && r.data?.controls?.ok !== false && r.critique?.verdict !== 'changes' && r.verdict && !r.expertProblems?.length && r.data?.metrics)
        .map((r) => ({
          n: r.n, imported:r.imported===true, sources:r.sources||[],
          ...(r.record ? { record: { id: r.record.id, kind: r.record.kind, units: r.record.units,
            validByKey: Object.fromEntries(Object.entries(r.data.replicates || {}).map(([k, v]) => [k, v.independentN])), sha256: r.record.sha256 } } : {}),
          ...(state.handoff?.best?.n === r.n && state.handoff.best.replication ? { replication: state.handoff.best.replication } : {}),
          ...(r.data.groupWarning ? { groupWarning: r.data.groupWarning } : {}),
          ...(r.data.groups ? { groups: r.data.groups, groupComparison: r.data.groupComparison || null } : {}),
          ...(r.comparison ? { comparisonScope: ({ confirmed: '正式验证', screened: '候选初筛', incomparable: '与正式比较条件不符' })[r.comparison.result] || '待确认候选的单次实测' } : {}),
          checkpoint:r.checkpoint || r.trace?.commit || null,
          attempt:r.trace?.attempts?.at(-1) || null,
          metrics: Object.fromEntries(Object.entries(require('./research-report').reportedMetrics(r, state.roadmap?.optimization?.key)).filter(([, v]) => Number.isFinite(v))),
          ...(r.data.labels ? { labels: r.data.labels } : {}),
          curves: r.data.curves || {},
          // each seed's own curve, when the evaluation script wrote them: the training-curve figure draws their mean and 95% band
          ...(r.data.curveSeeds ? { curveSeeds: r.data.curveSeeds } : {}),
          independentValues: Object.fromEntries(thresholds.flatMap(({key})=>{
            const units=r.data.replicates?.[key]?.values;
            const seeds=r.trace?.commit ? [...require('./research-ablation').measuredSeeds(r,key).values()] : [];
            return units?.length ? [[key,units]] : seeds.length>1 ? [[key,seeds]] : [];
          })),
          seed: r.trace?.seed ?? null,
          // (5th CartPole run) the writing floor never saw the per-seed numbers nor the comparison with round 0
          ...(r.data.seedRuns?.length > 1 ? { seedRuns: r.data.seedRuns.slice(0, 40) } : {}),
          ...(r.data.seedsDeclared?.length > 1 ? { seedsDeclared: r.data.seedsDeclared } : {}),
          ...(r.baselineComparison && Object.keys(r.baselineComparison).length ? { baselineComparison: r.baselineComparison } : {}),
          ...(r.seedOnly ? { seedOnly: true } : {}),
          ...(r.statistics ? { statistics: r.statistics } : {}),
          ...(r.statisticsByMetric ? { statisticsByMetric: r.statisticsByMetric } : {}),
          // (9th CartPole run) the plans tried in the same round and not taken: only the swarm card knew them
          ...(r.fork?.children?.length ? { alternatives: require('./research-fork').alternatives(r, require('./research-report').primaryMetric(state)) } : {}),
        }));
      if (!rounds.length) continue;
      const name = experimentName(item.name, state.goal, many);
      experiments.push({ request: req, name, thresholds, rounds, ...(Number.isInteger(state.handoff?.best?.n) ? { bestRound: state.handoff.best.n } : {}) });
      // The set-up of the last accepted round, as its evaluation script reported it: cited in the method section like any
      // measurement, numbered after every older fact so the chapters already written keep their F numbers.
      const setUp = [...state.rounds].reverse().find(r => rounds.some(x => x.n === r.n) && r.data?.settings);
      // the plans not taken, by their main number: numbered after every other fact (settings included), so chapters already written
      // keep their F numbers
      const metric = require('./research-report').primaryMetric(state);
      for (const r of rounds)
        for (const alt of r.alternatives || []) {
          if (alt.value == null || !metric) continue;
          const unit = require('./metric-names').unitOf(metric.unit || '', metric.label);
          const altValue = Number.isFinite(alt.value) ? shownNumber(alt.value) : alt.value;
          const words = '第 ' + r.n + ' 轮同时试的方案「' + alt.title.slice(0, 60) + '」（未采用）的' + metric.label + '为 ' + altValue + unit;
          forkFacts.push([name + words, { type: 'measurement', request: req, round: r.n, key: metric.key, unit, scope: '同轮未采用方案', origin: 'machine',
            alternative: alt.title.slice(0, 60) }, (many ? name : '') + words, altValue + unit]);
        }
      for (const [key, v] of Object.entries(setUp?.data.settings || {}))
        settingFacts.push([name + '的实验设定：' + (v.label || key) + '为 ' + v.value + (v.unit || ''),
          { type: 'setting', request: req, round: setUp.n, key, unit: v.unit || '', scope: '实验设定', origin: 'machine' },
          // 「环境步预算为 30000 步」: a whole statement (6th CartPole run: without 为, 「评估集数（确定性策略） 100 集」 read as missing a word)
          (many ? name + '的' : '') + (v.label || key) + '为 ' + v.value + (v.unit ? ' ' + v.unit : ''), v.value + (v.unit ? ' ' + v.unit : '')]);
      // (15th CartPole run) the facts listed 439.68600000000004, and 「平均评估」 and 「平均回报」 as two facts of one number: the
      // numbers and the metrics are the results table's (a fact a chapter already cites keeps its place)
      const listed = new Set(distinctKeys({ thresholds, rounds }));
      for (const r of rounds)
        for (const [key, raw] of Object.entries(r.metrics)) {
          const v = roundValue(r, key, thresholds);
          const value = shownNumber(raw);
          if (!listed.has(key) && !factMap[factKey({ type: 'measurement', request: req, round: r.n, key }, '')]) continue;
          const t = thresholds.find((t) => t.key === key), named = r.labels?.[key];
          const metricLabel = (t?.label && t.label !== key ? t.label : null) || named?.label || require('./metric-names').readableName(key) || key, metricUnit = require('./metric-names').unitOf(t?.unit || named?.unit || '', metricLabel);
          // A manual batch names its record id in the fact itself, so a reader of the paper can find the raw table it came from.
          const valid = r.record?.validByKey[key] ?? r.record?.units;
          const missing = valid < r.record?.units ? '，共 ' + r.record.units + ' 个样本，缺测 ' + (r.record.units - valid) + ' 个' : '';
          const recordNote = r.record ? '（实测记录 ' + r.record.id + '，' + manualKinds[r.record.kind] + '，' + valid + ' 个独立样本的均值' + missing + '）' : '';
          const seedNote = !r.record && v?.seeds > 1 && shownNumber(v.center) === value ? '（' + v.seeds + ' 个独立种子的均值）' : '';
          const incomplete = r.replication ? '（复现未完成，已验证 ' + r.replication.verified + '/' + r.replication.target + '）' : '';
          const round = (r.imported ? '（接手前）' : '') + '第 ' + r.n + ' 轮' + (r.comparisonScope ? '（' + r.comparisonScope + '）' : '') + incomplete;
          const text = name + round + '的' + metricLabel + '为 ' + value + metricUnit + recordNote + seedNote;
          addFact(text, { type: 'measurement', request: req, round: r.n, key, unit: metricUnit, scope: r.comparisonScope || '',
            origin: r.imported ? 'takeover' : r.record ? 'manual' : 'machine', sources: r.sources, checkpoint: r.checkpoint, attempt: r.attempt,
            ...(r.record ? { record: r.record.id } : {}) }, (many ? name : '') + round.replace(/^（接手前）/, '接手前') + '的' + metricLabel + '为 ' + value + metricUnit + recordNote + seedNote, value + metricUnit);
          if (v?.seeds > 1 && r.record) jointFacts.push([name, '第 ' + r.n + ' 轮 ' + v.seeds + ' 个独立样本的' + metricLabel + '均值为 ' + Number(v.center.toPrecision(6)) + metricUnit
            + (v.std != null ? '，标准差 ' + Number(v.std.toFixed(4)) + metricUnit : '') + '（实测记录 ' + r.record.id + '）',
            { type: 'measurement', request: req, round: r.n, key, unit: t?.unit || '', scope: v.seeds + ' 个样本均值', origin: 'manual', record: r.record.id }]);
          else if (v?.seeds > 1) jointFacts.push([name, '第 ' + r.n + ' 轮 ' + v.seeds + ' 个独立种子的' + metricLabel + '均值为 ' + Number(v.center.toPrecision(6)) + metricUnit
            + (v.std != null ? '，标准差 ' + Number(v.std.toFixed(4)) + metricUnit : ''),
            { type: 'measurement', request: req, round: r.n, key, unit: t?.unit || '', scope: v.seeds + ' 个种子均值', origin: 'machine', checkpoint: r.checkpoint }]);
        }
      for (const r of rounds) {
        if (!r.record || !r.groups) continue;
        const label = key => thresholds.find(t => t.key === key)?.label || r.labels?.[key]?.label || key, unit = key => thresholds.find(t => t.key === key)?.unit || r.labels?.[key]?.unit || '';
        const info = (key, scope) => ({ type: 'measurement', request: req, round: r.n, key, unit: unit(key), scope, origin: 'manual', record: r.record.id });
        for (const [group, byKey] of Object.entries(r.groups))
          for (const [key, s] of Object.entries(byKey))
            jointFacts.push([name, '第 ' + r.n + ' 轮 ' + group + ' 组（n=' + s.n + '）的' + label(key) + '均值为 ' + Number(s.mean.toPrecision(6)) + unit(key)
              + (s.sd != null ? '，标准差 ' + Number(s.sd.toPrecision(4)) + unit(key) : '') + '（实测记录 ' + r.record.id + '）', info(key, group + ' 组均值')]);
        const cmp = r.groupComparison;
        for (const [key, c] of Object.entries(cmp?.byKey || {})) {
          if (!c.ok) continue;
          jointFacts.push([name, '第 ' + r.n + ' 轮 ' + cmp.other + ' 组相对 ' + cmp.reference + ' 组的' + label(key) + '差值为 ' + c.delta + unit(key)
            + (c.ci95 ? '，95% CI ' + c.ci95.map(x => Number(x.toPrecision(4))).join(' ～ ') : '') + (c.pValue != null ? '，Welch p = ' + Number(c.pValue.toPrecision(4)) : '')
            + '（实测记录 ' + r.record.id + '）', info(key, cmp.other + ' 对 ' + cmp.reference + ' 组间比较')]);
        }
      }
    }
  }
  for (const exp of experiments)
    for (const t of exp.thresholds) {
      if (Number.isFinite(t.target)) {
        const unit = require('./metric-names').unitOf(t.unit, t.label);
        addFact(t.label+'的验收门槛为 '+t.op+' '+t.target+unit,
          { type: 'threshold', request: exp.request, key: t.key, unit: t.unit, scope: '门槛' }, null, (t.op === '>=' ? '≥' : t.op === '<=' ? '≤' : t.op) + ' ' + t.target + unit);
      }
    }
  for (const reg of registers) {
    for (const [text, info] of registry.get(reg.type)?.paperFacts?.(reg) || []) addFact(text, info);
  }
  for (const [prefix, rest, info] of jointFacts) addFact(prefix + rest, info, many ? null : rest.trimStart());
  for (const { req, state, plan } of plans) {
    const { measuredSeeds, summaryTable, planTitle, published, rowName, rowScope, resultKey } = require('./research-ablation');
    const variants = plan.variants.map(v => {
      const r = state.rounds.find(round => round.n === v.round);
      if (state.invalidRounds.has(v.round)) return { id:v.id, role:v.role, status:'pending' };
      const samples = measuredSeeds(r, plan.primaryKey);
      const locked = v.role === 'full' ? r?.change?.commit === plan.baseCommit :
        r?.ablationId === v.id && r.baseCommit === plan.baseCommit && r.evaluatorDigest === plan.evaluatorDigest;
      if (v.status === 'skipped') return v;
      if (v.status !== 'done' || !locked || !plan.seeds.every(s => samples.has(s))) return { ...v, status: 'pending' };
      return { ...v, seedValues: plan.seeds.map(s => samples.get(s)) };
    });
    const table = summaryTable({ ...plan, variants });
    const rows = table.rows.map(row => {
      const cells = {};
      for (const [key, label] of [['nSeeds', '独立种子数'], ['mean', '均值'], ['deltaFromA0', '相对 A0 的差值'], ['ci95', '95% CI'],
        ['pValue', 'Welch p'], ['pHolm', 'Holm p'], ['pFdr', 'FDR q']]) {
        if (row[key] == null) continue;
        const value = Array.isArray(row[key]) ? row[key].map(n => Number(n.toPrecision(6))).join(' ～ ') : String(Number(row[key].toPrecision(6)));
        const id = addFact(rowName(row) + ' 的 ' + plan.primaryKey + ' ' + label + '为 ' + value,
          { type: 'measurement', request: req, round: variants.find(v => v.id === row.id).round, key, value, scope: rowScope(row), origin: 'machine' }, null, value);
        cells[key] = id;
      }
      return { id: row.id, variant: row.variant, ...(row.external ? { external: true, link: row.link } : {}), cells };
    });
    ablations.push({ request: req, primaryKey: plan.primaryKey, rows, missing: table.missing, key: resultKey(plan),
      ...(published(plan).length ? { title: planTitle(plan) } : {}), ...(table.skipped ? { skipped: table.skipped } : {}) });
  }
  for (const [text, info, words, value] of settingFacts) addFact(text, info, words, value);
  for (const [text, info, words, value] of forkFacts) addFact(text, info, words, value);
  return { sources, experiments, facts, ...(Object.keys(prose).length ? { prose } : {}), values, factInfo, factMap, registers, executions, attempts, methods, researchNotes, ablations };
}
const sourceId = (s, id) => /^S[1-9]\d*$/.test(id) && Number(id.slice(1)) <= s.sources.length;
// A split first draft can have several authors after relays. A failed split is discarded.
function chapterAuthors(c) {
  const by = c.attempt === 1 && !c.tree?.fallback && c.tree?.by;
  const writers = by && typeof by === 'object' ? Object.values(by) : [];
  return [...new Set([c.author, ...writers].filter(Boolean).map(canonical))];
}
const refs = (body) => Array.from(body.matchAll(/\[\[(S[1-9]\d*)\]\]/g), (m) => m[1]);
function citedSources(sections, data) {
  const ids = new Set(sections.flatMap((c) => refs([c.body,...(c.captions||[])].join('\n'))));
  return data.sources.map((text, i) => ({ id: 'S' + (i + 1), text })).filter((s) => ids.has(s.id));
}
const MATH_SPAN = /(\$\$[\s\S]{1,1200}?\$\$|\$(?!\s)[^$\n]{1,400}?(?<!\s)\$)/g;
// Formulas pass through to LaTeX, so they are held to a list of plain math commands (anything else, such as \input,
// \makeatletter or ^^5c tricks, could read files or rewrite the paper), and they cannot carry measurements: a measured
// number belongs in {{F…}} so the reader sees where it came from. Small symbolic integers (x_0, i=1, x^2, \frac{1}{2}) are fine.
const MATH_COMMANDS = new Set(('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho '
  + 'sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega '
  + 'frac dfrac tfrac sqrt sum prod int iint oint lim limsup liminf sup inf max min arg argmax argmin log ln exp sin cos tan sinh cosh tanh det '
  + 'Pr mathbb mathcal mathbf mathrm mathit mathsf boldsymbol bm text operatorname left right big Big bigg Bigg bigl bigr Bigl Bigr '
  + 'cdot cdots ldots dots vdots ddots times div pm mp ast star circ bullet leq geq le ge neq ne approx sim simeq equiv propto ll gg '
  + 'in notin ni subset subseteq supset supseteq cup cap setminus emptyset varnothing forall exists neg land lor wedge vee '
  + 'to rightarrow leftarrow Rightarrow Leftarrow leftrightarrow Leftrightarrow mapsto implies iff gets '
  + 'infty partial nabla prime top intercal perp parallel mid nmid langle rangle lVert rVert Vert lvert rvert vert lfloor rfloor lceil rceil '
  + 'hat bar tilde vec dot ddot widehat widetilde overline underline overbrace underbrace quad qquad displaystyle textstyle '
  + 'begin end aligned cases matrix pmatrix bmatrix vmatrix nonumber notag mathop limits nolimits ell hbar Re Im odot oplus otimes').split(' '));
const MATH_ENVS = /^(?:aligned|cases|matrix|pmatrix|bmatrix|vmatrix)$/;

function safeMathSpan(span) {
  if (/\^\^|[@#&]|\{\{|\[\[|\\(?:%|\$)/.test(span.replace(/\\\\|&/g, (m) => (m === '&' && /\\begin\{(?:aligned|cases|[pbv]?matrix)\}/.test(span) ? ' ' : m)))) return false;
  for (const m of span.matchAll(/\\([A-Za-z]+)/g)) if (!MATH_COMMANDS.has(m[1])) return false;
  for (const m of span.matchAll(/\\(?:begin|end)\s*\{([^}]*)\}/g)) if (!MATH_ENVS.test(m[1])) return false;
  const inner = span.replace(/^\$+|\$+$/g, '');
  // Allow dimension superscripts (\mathbb{R}^{128}, \mathbb{R}^{64 \times 64}) and scientific exponents (10^{-4}, 2^{16}) while blocking measurements.
  const withoutSafeExponents = inner
    .replace(/\\mathbb\{[A-Za-z]\}\s*\^\s*\{[0-9\s\\times,\-+a-zA-Z]+\}/g, '\\mathbb{R}')
    .replace(/\b(?:10|2)\s*\^\s*\{?\s*-?\d{1,2}\s*\}?/g, 'c');
  // "3 \times 10^{-2}" is still a written value; only a bare power (a scale, a bound) may stand without a {{F}}.
  if (/\d\s*(?:\\times|\\cdot|×|\*)\s*c(?![A-Za-z])/.test(withoutSafeExponents)) return false;
  if (/\d\s*[.,，]\s*\d|\d{2,}|\d\s*(?:\\?%|％)/.test(withoutSafeExponents)) return false;
  // A formula has to say something symbolic: "$5$" alone is a bare number.
  if (!/[A-Za-z\\]/.test(inner.replace(/\\(?:,|;|!|quad|qquad)/g, ''))) return false;
  return true;
}

// Non-measurement structural tokens that legitimately contain digits in academic prose (years, section/figure/table refs, model/architecture names).
// Never matches measurement units (m, cm, mm, s, ms, %, Hz, etc.) or standalone numeric values.
const STRUCTURAL_NUMBERS = new RegExp([
  '(?:19\\d{2}|20[0-3]\\d)\\s*年',
  '\\(\\s*(?:19\\d{2}|20[0-3]\\d)[a-z]?\\s*\\)',
  // 第 2 轮 / 第 3 次 name a run (11th CartPole run: a {{F}} now reads as its value alone, so the sentence names the round itself).
  '第\\s*[1-9]\\d*\\s*(?:章|节|部分|阶段|类|种|层|组|步|轮|次)',
  '(?:图|表|式|附录|算法)\\s*[1-9]\\d*(?:\\.[1-9]\\d*)?',
  '[1-9]\\d*\\s*(?:层\\s*(?:MLP|CNN|RNN|GRU|LSTM|Transformer|全连接|卷积|隐藏|网络)|维(?:向量|特征|空间|嵌入)|头注意力|折交叉验证)',
  '\\b(?:[1-9]\\d*[-\\s]?(?:fold|shot|head|layer|dim)|K-?fold)\\b',
  '\\b(?:Section|Sec\\.|Fig\\.|Figure|Table|Eq\\.|Equation|Algorithm|Alg\\.|Step|Stage|Phase|Part|Chapter)\\s*[1-9]\\d*(?:\\.[1-9]\\d*)?\\b',
  '\\b(?:[1-4]D|[1-9]-?DoF|Top-[1-9]\\d*|L[12]|FP(?:16|32|64)|BF16|INT[48]|Sim2Real|RGB-?D|[A-Z][0-9]{2,3}|RTX\\s*[0-9]{4}|CUDA\\s*[0-9]{1,2}(?:\\.[0-9])?)\\b',
  '\\b(?:GPT|Llama|Qwen|Claude|Gemini|DeepSeek|GLM|ResNet|ViT|BERT|RoBERTa|PPO|SAC|TD3|DQN|A2C|A3C|MLP|CNN|RNN|GRU|LSTM|LoRA|RoPE|MoE)[-_]?[1-9][0-9]{0,2}(?:\\.[0-9])?(?:[-_](?:[1-9][0-9]{0,3}(?:\\.[0-9])?[BMK]|[A-Za-z][A-Za-z]+))*[a-z]?(?![0-9.%％])',
  // Names that carry digits but no measurement: gym/gymnasium environment ids (CartPole-v1, HalfCheetah-v4) and library names
  // (SB3, Stable-Baselines3, RL Baselines3 Zoo). A real run (2026-12-11) had its abstract refused three times for these.
  '\\b[A-Z][A-Za-z0-9]*(?:-[A-Z][A-Za-z0-9]*)*-v[0-9]{1,2}\\b',
  '\\b(?:SB3|Stable-?Baselines3|Baselines3|Python\\s?3|MuJoCo\\s?[23]|Atari\\s?2600)\\b',
  // Which run and how many runs (第一轮、两轮实验、两轮都) name the study's structure; the runs' results are still {{F}} facts.
  '第\\s*[一二三四五六七八九十]+\\s*(?:章|节|部分|阶段|类|种|层|组|步|轮|次)',
  '[一两二三四五]\\s*(?:轮|次)\\s*(?=实验|测试|复现|对照|评估|训练|运行|都|中|里|的)',
  // Pointing at a run (最后一轮、上一轮、这一轮、同一轮) is not a count either (2026-12-15 第八次实测: 「最后一轮还没有换新种子复现」 was refused).
  '(?:最后|上|这|那|此|本|下|同|每|任何|某)\\s*一\\s*(?:轮|次)',
  // (11th CartPole run) a small count in words (一轮、两次、三个方案、一次探索) is how a sentence is put, not a measured value: 「它是一轮
  // 探索发现」 was refused. A count with a measuring unit (三十轮、二十小时、两倍) or a number in digits (5 个种子) is still checked.
  '(?<![零〇一二两三四五六七八九十百千万亿半点\\d.])[一两二三四五六七八九十]\\s*(?:轮|次)(?!\\s*试验)(?![零〇一二两三四五六七八九十百千万])',
].join('|'), 'g');

// Chapters that build on other people's work must cite the survey floor; a chapter on this study's own experiments, results or
// method reports measurements ({{F}}) and need not (5th CartPole run: 「实验」 was refused for having no survey citation).
// Chapters that report this project's own work (实验、结果…) stand on the measurements ({{F}}), not on survey sources.
const ownWork = title => OWN_WORK.test(String(title || ''));
const OWN_WORK = /实验|结果|评估|方法|设置|设定|结论|摘要|消融|复现|experiment|result|evaluation|method|setup|conclusion|abstract|ablation/i;
function checkBody(body, data, title = '') {
  // How long a chapter may be is not decided here: page limits are kept on the typeset PDF (paper-length.js)
  if (typeof body !== 'string' || !body.trim()) throw new Error('本章没有交回正文');
  const withoutMath = body.replace(MATH_SPAN, (span, _m, at) => {
    if (!safeMathSpan(span)) throw new Error('公式里只能写符号和小整数（不能有实测数值、百分比或少见的 TeX 命令）；实验数值请用 {{F编号}} 引用');
    // "$x$%" or "$n$ 倍" would put a measurement just outside the formula.
    if (/^\s*(?:\\?%|％|倍|个百分点|[毫厘千微]?[米秒克瓦安伏帕赫]\b)/u.test(body.slice(at + span.length))) throw new Error('公式后面不能直接跟百分号或单位；实验数值请用 {{F编号}} 引用');
    return ' ';
  });
  const plain = withoutMath.replace(/\bL\d+\b/g, id=>Object.values(data.factInfo || {}).some(f=>f.scope?.includes(id)) ? '检查点' : id)
    .replace(/\{\{(F[1-9]\d*)\}\}/g, (_, id) => {
      if (!Object.hasOwn(data.facts, id)) throw new Error('实验记录没有 ' + id);
      return '';
    })
    .replace(/\[\[(S[1-9]\d*)\]\]/g, (_, id) => {
      if (!sourceId(data, id)) throw new Error('调研交接中没有出处 ' + id);
      return '';
    });
  if (/https?:\/\/|\[[^\]\n]+\]|\bdoi:/i.test(plain)) throw new Error('请把引用改为调研交接中的 [[S编号]]');
  const proseCheck = plain.replace(STRUCTURAL_NUMBERS, ' ');
  const handwritten = /\p{Number}|[{}]|\[\[|\]\]|[零〇一二两三四五六七八九十百千万亿半点]+\s*(?:[毫厘千微]?[米秒克瓦安伏帕赫]|倍|个百分点|分贝|小时|轮|次试验|摄氏度|[％%])|百分之[零〇一二两三四五六七八九十百千万亿半点]+|(?:为|等于|达到|测得|降至|升至)\s*[负零〇一二两三四五六七八九十百千万亿半点]+(?=[。，、；\s]|$)/u.exec(
      proseCheck,
    );
  if (handwritten) {
    // Name the spot: a writer told only "a number somewhere" rewrites the whole chapter and often keeps the same token.
    const at = handwritten.index;
    const token = (/^\p{Number}$/u.test(handwritten[0]) && proseCheck.slice(at).match(/^\p{Number}[\p{Number}.,]*[%％]?/u)?.[0]) || handwritten[0];
    const spot = proseCheck.slice(Math.max(0, at - 8), at + token.length + 8).replace(/\s+/g, ' ').trim();
    throw new Error('发现手写的数字或无效引用：「' + spot + '」里的「' + token.trim() + '」。请把实验数值改为对应的 {{F编号}} 实测记录；样本数、折数、超参数等设定用「实验设定」类的 {{F编号}}');
  }
  if (data.sources.length && !refs(body).length && !OWN_WORK.test(String(title || ''))) throw new Error('本章需要引用调研层的出处');
  return body.trim();
}
function checkReview(review, body, data) {
  if (typeof review?.pass !== 'boolean' || typeof review.note !== 'string' || !review.note.trim())
    throw new Error('本章缺少独立复核意见');
  const checks = review.sourceChecks,
    ids = refs(body);
  if (
    !Array.isArray(checks) ||
    checks.length !== ids.length ||
    checks.some((c, i) => c?.id !== ids[i] || c.supported !== true || typeof c.evidence !== 'string' || !c.evidence.trim())
  )
    return '请逐条核对引用，每个出处都需要支持正文的具体依据';
  const { fold } = require('./paper-sources');
  for (const c of checks) {
    const quote = c.evidence.replace(/\s+/g, ' ').trim();
    const rawText = data.texts?.[c.id] || '';
    const ok = quote.length >= 8 && !/\[已隐藏/.test(quote) && (rawText.includes(quote) || fold(rawText).text.includes(fold(quote).text));
    if (!ok) return '出处 ' + c.id + ' 的原文未能证实这段引用，请核对调研资料并重写';
  }
  return review.pass ? '' : review.note;
}
// How a fact reads inside the paper: its prose words when the evidence has them, else the fact itself (papers made before).
const factWords = (data, id) => data.prose?.[id] ?? data.facts[id];
// (11th CartPole run) in a chapter written for value-only markers (c.factStyle === 'value') a {{F}} reads as its number and unit, the
// sentence around it says which round and metric; the whole statement is listed in the appendix (factAppendix). A fact with no value
// of its own (joint runs, protocol facts) reads as the part after its last 「为」, else whole. Older chapters keep the whole statement.
function factValue(data, id) {
  if (data.values?.[id] != null) return data.values[id];
  const words = String(factWords(data, id) ?? '').replace(/（实测记录[^）]*）\s*$/, '');
  const m = /为\s*([^为]+)$/.exec(words);
  return m ? m[1].trim() : factWords(data, id);
}
const factShown = (data, id, style) => (style === 'value' ? factValue(data, id) : factWords(data, id));
// The facts a set of value-style chapters cite, in the order they first appear, each with its whole statement and its value.
function factAppendix(sections, data) {
  const seen = new Set(), rows = [];
  for (const c of sections) {
    if (c.factStyle !== 'value') continue;
    for (const m of [c.body || '', ...(c.captions || [])].join('\n').matchAll(/\{\{(F[1-9]\d*)\}\}/g)) {
      if (seen.has(m[1]) || !Object.hasOwn(data.facts, m[1])) continue;
      seen.add(m[1]);
      rows.push({ id: m[1], value: factValue(data, m[1]), words: factWords(data, m[1]) });
    }
  }
  return rows;
}
// (5th CartPole run) 「在 {{F3}} 的限制下」 read 「在 环境步预算为 30000步 的限制下」: a fact sits in a Chinese sentence without the
// spaces the writer typed around its marker.
const snug = body => String(body).replace(/([\u4e00-\u9fff，。、；：（])[ \t]+(\{\{F\d+\}\})/g, '$1$2')
  .replace(/(\{\{F\d+\}\})[ \t]+(?=[\u4e00-\u9fff，。、；：）])/g, '$1');
function readable(body, data, style) {
  return snug(body).replace(/\{\{(F\d+)\}\}/g, (_, id) => factShown(data, id, style)).replace(/\[\[(S\d+)\]\]/g, (_, id) => '[' + id + ']');
}
const token = /(\$\$[\s\S]{1,1200}?\$\$|\$(?!\s)[^$\n]{1,400}?(?<!\s)\$|\{\{F\d+\}\}|\[\[S\d+\]\])/g;
const texChars = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
};
const tex = (value) =>
  String(value)
    .replace(/[\\{}$&#%_~^<>]/g, (c) => texChars[c])
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
// A chapter written in small sections (swarm-tree.js mergeBody) has ### / #### headings: they become \subsection / \subsubsection.
function texBody(body, data, escape = tex, style) {
  const parts = String(body ?? '').split(/^(#{3,6}[ \t]+[^\n]{1,40})$/m);
  if (parts.length < 2) return texText(body, data, escape, style);
  return parts.map((p, i) => (i % 2 ? (p.startsWith('####') ? '\\subsubsection{' : '\\subsection{') + escape(p.replace(/^#+\s+/, '')) + '}'
    : p.trim() ? texText(p.trim(), data, escape, style) : '')).filter(Boolean).join('\n\n');
}
function texText(body, data, escape = tex, style) {
  return snug(body)
    .split(token)
    .map((part) => {
      if (part.startsWith('[[')) return '\\cite{' + part.slice(2, -2) + '}';
      if (part.startsWith('{{')) return escape(factShown(data, part.slice(2, -2), style));
      if (part.startsWith('$') && part.endsWith('$') && safeMathSpan(part)) {
        return part.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
      }
      return escape(part);
    })
    .join('');
}
// (7th CartPole run) the results table listed 「平均回报」 and 「平均评估」, 「每组完成的种子数」 and 「默认组完成的种子数」: the
// script wrote one number under two names. A metric is left out when another one of the same group (the first part of the key, a
// group word or none) has the same value in every round, keeping a gated one, then one with a readable name, then the first.
// A metric naming no group is also left out when every group has a metric with its values (「每组完成的种子数」 = 5 = 5).
function distinctKeys(exp) {
  const { readableName, groupsOfKeys } = require('./metric-names');
  const keys = [...new Set(exp.rounds.flatMap((r) => Object.keys(r.metrics || {})))];
  const groups = groupsOfKeys(keys);
  const groupOf = (k) => groups.find((g) => k.toLowerCase().startsWith(g + '_')) || '';
  // (12th CartPole run) 「平均回报 437.67」 and 「平均评估 437.672」 are one number written to two and three places: the same once
  // the more precise one is rounded to the other's decimals (at least one decimal, so 5 and 5.4 stay apart).
  const decimals = (v) => { const m = /\.(\d+)$/.exec(String(v)); return m ? m[1].length : 0; };
  const close = (x, y) => {
    if (Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x))) return true;
    const d = Math.min(decimals(x), decimals(y));
    return d >= 1 && d <= 8 && Math.abs(x - y) <= 0.5 * 10 ** -d + 1e-12 * Math.max(1, Math.abs(x));
  };
  const same = (a, b) => exp.rounds.every((r) => {
    const x = r.metrics?.[a], y = r.metrics?.[b];
    if (!Number.isFinite(x) && !Number.isFinite(y)) return true;
    return Number.isFinite(x) && Number.isFinite(y) && close(x, y);
  }) && exp.rounds.some((r) => Number.isFinite(r.metrics?.[a]));
  const rank = (k) => (exp.thresholds.some((t) => t.key === k) ? 0 : readableName(k) || exp.rounds.some((r) => r.labels?.[k]) ? 1 : 2);
  const kept = [];
  for (const k of [...keys].sort((a, b) => rank(a) - rank(b) || keys.indexOf(a) - keys.indexOf(b))) {
    if (rank(k) > 0 && kept.some((o) => groupOf(o) === groupOf(k) && same(o, k))) continue;
    if (rank(k) > 0 && !groupOf(k) && groups.length >= 2 && groups.every((g) => kept.some((o) => groupOf(o) === g && same(o, k)))) continue;
    kept.push(k);
  }
  return keys.filter((k) => kept.includes(k));
}
// A measured number as the paper prints it: at most six significant digits (12th CartPole run: 「439.68600000000004」).
const shownNumber = (v) => (Number.isInteger(v) ? v : Number(v.toPrecision(6)));
function tables(exp, escape, many = true) {
  // (6th CartPole run) 「### 研究层」 in the paper: one experiment's table is just the results; the room name only tells several apart
  const title = many ? exp.name : '实验结果',
    keys = distinctKeys(exp);
  const md = [],
    latex = [];
  // Find best value per metric according to threshold direction (<= lower is better, >= higher is better)
  const bestByKey = {};
  for (const key of keys) {
    const t = exp.thresholds.find((x) => x.key === key);
    const vals = exp.rounds.map((r) => roundValue(r, key, exp.thresholds)?.center).filter(Number.isFinite);
    // (15th CartPole run) 「环境步数上限」 was bold in every row: only a metric gated in a direction has a best, and only when the
    // rounds differ
    if (t?.op !== '<=' && t?.op !== '>=') continue;
    if (vals.length >= 2 && Math.min(...vals) !== Math.max(...vals)) bestByKey[key] = t.op === '<=' ? Math.min(...vals) : Math.max(...vals);
  }
  // Booktabs three-line table (fits both single-column and two-column conference templates).
  md.push('### ' + title, '', '| 轮次 | 指标 | 实测值 |', '| --- | --- | --- |');
  latex.push('\\begin{table}[ht]\\centering\\caption{' + escape(title) + '}', '\\begin{tabular}{llr}', '\\toprule', '轮次 & 指标 & 实测值 \\\\', '\\midrule');
  for (const r of exp.rounds)
    for (const key of keys) {
      const t = exp.thresholds.find((t) => t.key === key),
        label = (t?.label && t.label !== key ? t.label : null) || r.labels?.[key]?.label || exp.rounds.find((x) => x.labels?.[key])?.labels[key].label || require('./metric-names').readableName(key) || key,
        unit = require('./metric-names').unitOf(t?.unit || exp.rounds.find((x) => x.labels?.[key])?.labels[key].unit || '', label);
      // Mean ± spread over independent seeds (the same number the curve and the bold best use), or the one measurement.
      const v = roundValue(r, key, exp.thresholds);
      const rawVal = v
        // (12th CartPole run) 「439.68600000000004」: at most six significant digits, one measurement or a mean
        ? String(shownNumber(v.center)) + (v.std != null ? ' ± ' + Number(v.std.toFixed(4)) : '') + (unit ? ' ' + unit : '') + (v.seeds > 1 ? '（' + v.seeds + ' 个种子均值）' : '')
        : '—';
      const isBest = Boolean(v) && bestByKey[key] === v.center;
      md.push('| ' + r.n + ' | ' + label.replace(/\|/g, '\\|') + ' | ' + (isBest ? '**' + rawVal + '**' : rawVal) + ' |');
      const texVal = isBest ? '\\textbf{' + escape(rawVal) + '}' : escape(rawVal);
      latex.push([escape(r.n), escape(label), texVal].join(' & ') + ' \\\\');
    }
  latex.push('\\bottomrule', '\\end{tabular}', '\\end{table}');
  return { md: md.join('\n'), tex: latex.join('\n') };
}
function checkManuscript(s) {
  const p = s.paper, data = p.evidence || {}, heading = proofHeading(s);
  const scans = [integrity.scanManuscript(p, data, heading, [p.references, p.bibtex])];
  for (const c of p.sections || []) scans.push(integrity.scanManuscript(c));
  const finding = scans.flatMap(scan => scan.findings)[0];
  if (finding) throw Error('PROMPT_INJECTION · 稿件含隐藏或诱导指令，请清除后重试（' + finding.detail + '）');
  if(p.highlights){const h=require('./paper-compliance').validateHighlights(p.highlights);if(!h.ok)throw Error(h.warnings.join('。'));}
  const route = disclosure.forPaper(s);
  if (route.blockingViolations.length) {
    const item = route.blockingViolations[0];
    if (item.category === 'raw_experimental_image') throw Error('原始科学观测图像严禁使用生成式 AI 生成、补全或修饰');
    throw Error('目标刊会禁止该 AI 用途：' + item.note);
  }
  return route;
}
function filesFor(s) {
  const route = checkManuscript(s);
  const data = s.paper.evidence,
    title = paperTitle(s);
  const files = new Map(),
    sections = s.paper.sections,
    markdown = ['# ' + title],
    insert = [];
  const redact = value => s.paper.anonymous ? bib.anonymizeDoubleBlind(String(value), s.paper) : String(value);
  const redactJson = value => {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(redactJson);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactJson(v)]));
    return value;
  };
  if (data.methods?.length || data.researchNotes?.length) {
    const methods = s.paper.anonymous
      ? (data.methods || []).map((entry, idx) => ({
        ...entry,
        request: 'room-' + (idx + 1),
        rounds: (entry.rounds || []).map(r => {
          if (!r?.trace) return r;
          const { commit, ...restTrace } = r.trace;
          return { ...r, trace: restTrace };
        }),
      }))
      : data.methods;
    const payload = redactJson({
      schema: 1,
      methods,
      researchNotes: data.researchNotes,
      note: '实验设计与过程记录。AI 的解释不是实测事实；缺失信息不补造，探索不自动等于确认。',
    });
    const process = JSON.stringify(payload, null, 2);
    if (CLASSES[s.paper.format]) files.set('research-process.json', process);
    else files.set('research-process.md', '# 研究过程\n\n```json\n' + process + '\n```\n');
  }
  if (sections.some(c => c.argument)) files.set('argument-map.md', redact(require('./research-method').argumentText(sections)));
  const lay = s.paper.layout || {}, layout = require('./paper-layout');   // the PDF check's switches (paper-layout.js tidy)
  const escape = value => layout.escaped(tex(redact(value)), lay);
  const citations = citedSources(sections, data).map(({ id, text }) => {
    const saved = s.paper.references?.[id];
    const meta = (saved?.source === text && saved.meta) || bib.legacyMetadata(s.paper.bibtex?.[id]) || { title: text };
    const display = [...new Set([meta.author, meta.title, meta.journal || meta.booktitle, meta.year, text].filter(Boolean))].join('. ');
    const fields = Object.fromEntries(Object.entries(meta).map(([key, value]) => [key, key === 'entryType' ? value : redact(value)]));
    return { id, text: display, entry: bib.formatBibEntry(id, fields) };
  });
  const bbl = [
    '\\begin{thebibliography}{' + Math.max(1, citations.length) + '}',
    ...citations.map(({ id, text }) => '\\bibitem{' + id + '} ' + escape(text)),
    '\\end{thebibliography}',
  ].join('\n');
  const figOpts={venue:s.paper.format, cols:s.paper.figureColumns || 'single'};
  const canvas=venueCanvas(figOpts.venue,figOpts.cols);
  const figureWidth=canvas.venueId?canvas.widthMm+'mm':'\\linewidth';
  // Each experiment's per-round charts become one figure with panels (a), (b) when there are two or more; curve figures stand alone.
  const technical = figurePlan(data.experiments, figOpts).map((entry, i) => {
    const stem = 'figures/figure-' + (i + 1);
    const charts = entry.panels || [entry.chart];
    const caption = redact(entry.panels ? panelCaption(charts) : entry.chart.caption || entry.chart.title);
    const one = charts[0], options = { ...figOpts, xLabel: one.xLabel, yLabel: one.yLabel, xInteger: one.xInteger, lang: one.lang, title: redact(charts.map(c => c.title).join(' / ')) };
    const image = entry.panels ? composite(charts, options)
      : one.kind === 'distribution' ? drawDistribution(one.groups, { ...options, target: one.target }) : draw(one.series, one.target, options);
    files.set(stem + '.svg', image.svg);
    files.set(stem + '.pdf', image.pdf);
    const env = image.meta.cols === 'double' ? 'figure*' : 'figure';
    return {
      md: '![' + caption.replace(/[[\]]/g, '') + '](' + stem + '.svg)',
      tex: '\\begin{' + env + '}[ht]\\centering\\includegraphics[width=' + (canvas.venueId ? image.meta.widthMm + 'mm' : '\\linewidth') + ']{' + stem + '.pdf}\\caption{' + escape(caption) + '}\\end{' + env + '}',
    };
  });
  let figIdx = technical.length;
  for (const barChart of data.barComparisons || []) {
    if (!Array.isArray(barChart?.bars) || !barChart.bars.length) continue;
    const stem = 'figures/figure-' + (++figIdx);
    const barOptions={...figOpts,yLabel:redact(barChart.yLabel || ''),target:barChart.target};
    const bars=barChart.bars.map(b=>({...b,label:redact(b.label || '')}));
    const measured=barChart.bars.every(b=>Array.isArray(b.values) && b.values.length);
    const image = measured && barChart.bars.some(b=>b.values.length<=20) ? drawDistribution(bars,barOptions) : drawBarComparison(bars,barOptions);
    files.set(stem + '.svg', image.svg);
    files.set(stem + '.pdf', image.pdf);
    const cap = barChart.title || '方案对比';
    technical.push({
      md: '![' + cap.replace(/[[\]]/g, '') + '](' + stem + '.svg)',
      tex: '\\begin{figure}[ht]\\centering\\includegraphics[width='+figureWidth+']{' + stem + '.pdf}\\caption{' + escape(cap) + '}\\end{figure}',
    });
  }
  const audited = integrity.auditFigures(data.customFigures || s.paper.customFigures || [], disclosure.venues.get(route.venueId), figIdx);
  for (const { ext, file, bytes, caption } of audited.figures) {
    files.set(file, bytes);
    const cap = redact(caption);
    technical.push({
      md: '![' + cap.replace(/[[\]]/g, '') + '](' + file + ')',
      tex: ext === 'svg' ? (cap.includes('AI-assisted') ? '\\paragraph{Figure} ' + escape(cap) : '') : '\\begin{figure}[ht]\\centering\\includegraphics[width=\\linewidth]{' + file + '}\\caption{' + escape(cap) + '}\\end{figure}',
    });
  }
  const results = [...data.experiments.map(exp => tables(exp, escape, data.experiments.length > 1)), ...technical];
  for (const table of data.ablations || []) {
    const labels = ['变体', '独立种子数', '均值', 'Δ vs A0', '95% CI', 'Welch p', 'Holm p', 'FDR q'];
    const keys = ['nSeeds', 'mean', 'deltaFromA0', 'ci95', 'pValue', 'pHolm', 'pFdr'];
    const { rowName, rowScope } = require('./research-ablation');
    const rows = table.rows.map(row => [row.id + ' ' + rowName(row), ...keys.map(key => {
      const id = row.cells[key];
      if (!id) return '—';
      const fact = data.factInfo[id], label = key === 'deltaFromA0' ? '相对 A0 的差值' : labels[keys.indexOf(key) + 1];
      if (fact?.key !== key || fact.request !== table.request || fact.scope !== rowScope(row) ||
          data.facts[id] !== rowName(row) + ' 的 ' + table.primaryKey + ' ' + label + '为 ' + fact.value)
        throw Error('消融表的数字与实测事实不符');
      return fact.value;
    })]);
    const forestRows=table.rows.map((r,i)=>({id:r.id,deltaFromA0:r.cells.deltaFromA0 ? Number(rows[i][3]):null,
      ci95:r.cells.ci95 ? String(rows[i][4]).split(' ～ ').map(Number):null,pHolm:r.cells.pHolm ? Number(rows[i][6]):null}));
    if(forestRows.some(r=>r.id!=='A0' && Number.isFinite(r.deltaFromA0))) {
      const stem='figures/ablation-'+(data.ablations.indexOf(table)+1), caption=(table.title ? '受控对比效应量 · ' : '消融效应量 · ')+table.primaryKey+' · 相对 A0 的差值、Welch 95% CI 与 Holm 校正 p 值';
      const chart=drawAblationForest({rows:forestRows},figOpts);
      files.set(stem+'.pdf',chart.pdf);files.set(stem+'.svg',chart.svg);
      results.push({md:'!['+caption+']('+stem+'.svg)',tex:'\\begin{figure}[ht]\\centering\\includegraphics[width='+figureWidth+']{'+stem+'.pdf}\\caption{'+escape(caption)+'}\\end{figure}'});
    }
    const title = (table.title || '结构化消融') + ' · ' + table.primaryKey;
    const missing = [table.missing.length ? '尚缺变体 ' + table.missing.join('、') : '',
      table.skipped?.length ? '未能得到可用结果：' + table.skipped.map(v => v.id + ' ' + rowName(table.rows.find(r => r.id === v.id) || { ...v, external: v.id.startsWith('B') }) + '（' + redact(v.reason || '') + '）').join('；') : ''].filter(Boolean).join('。');
    const mdRow = cells => '| ' + cells.map(c => String(c).replaceAll('|', '\\|')).join(' | ') + ' |';
    results.push({ md: [title, '', mdRow(labels), mdRow(labels.map(() => '---')), ...rows.map(mdRow), '', missing].join('\n'),
      tex: [escape(title), '\\begin{tabular}{lrrrrrrr}', ...[labels, ...rows].map(cells => cells.map(escape).join(' & ') + ' \\\\'), '\\end{tabular}', escape(missing)].join('\n') });
  }
  const statusNames = {
    passed: '已测通过',
    below: '已测未达标',
    error: '运行出错',
    unrun: '计划内尚未跑',
    missing: '缺值或记录有冲突',
  };
  for (const reg of data.registers || []) {
    const rows = reg.rows.map((r) =>
      [r.checkpoint, r.initial, r.mode, statusNames[r.status], r.chosen ?? '—', r.reason, r.history.length]
        .filter((x) => x != null)
        .join(' · ')
    );
    const heading =
      '实验清单 · 计划 ' +
      reg.planned +
      ' 条，已测通过 ' +
      reg.counts.passed +
      '，未达标 ' +
      reg.counts.below +
      '，尚未跑 ' +
      reg.counts.unrun +
      '，缺值 ' +
      reg.counts.missing +
      '，运行出错 ' +
      reg.counts.error;
    rows.unshift(...(registry.get(reg.type)?.paperSummary?.(reg) || []));
    results.push({
      md: [heading, ...rows.map((x) => '- ' + x)].join('\n'),
      tex: [escape(heading), ...rows.map(escape)].join('\n\n'),
    });
  }
  if (data.attempts?.length) {
    // (6th CartPole run) 「尝试 a054a51f…-0-3b6173」: the reader gets the attempt's place in its round, not the internal id
    const seen = new Map();
    const rows = data.attempts.map((a) => {
      const k = a.request + '\0' + a.round, i = (seen.get(k) || 0) + 1;
      seen.set(k, i);
      return '第 ' + a.round + ' 轮 · 第 ' + i + ' 次运行 · ' + a.status;
    });
    results.push({ md: ['尝试记录', ...rows].join('\n'), tex: rows.map(escape).join('\n\n') });
  }
  if (data.executions?.length) {
    const note = '另有 ' + data.executions.length + ' 次运行中断，未计为实验未达标。';
    results.push({ md: note, tex: escape(note) });
  }
  // 方法流程图 (paper-method-figure.js) goes at the end of the method chapter
  const methodFigure = require('./paper-method-figure'), agreed = methodFigure.shown(s.paper), methodAt = agreed ? methodFigure.chapterOf(s.paper) : -1;
  let flow = null;
  if (methodAt >= 0) {
    const image = methodFigure.drawing({ ...agreed.spec, nodes: agreed.spec.nodes.map(v => ({ ...v, label: redact(v.label) })) }, figOpts);
    const cap = redact(agreed.spec.caption) + '（概念示意图使用 AI 辅助绘制 / AI-assisted conceptual diagram）', stem = 'figures/method';
    files.set(stem + '.svg', image.svg);
    files.set(stem + '.pdf', image.pdf);
    const env = image.full ? 'figure*' : 'figure';
    flow = { md: '![' + cap.replace(/[[\]]/g, '') + '](' + stem + '.svg)',
      tex: '\\begin{' + env + '}[ht]\\centering\\includegraphics[width=' + (canvas.venueId ? image.meta.widthMm + 'mm' : '\\linewidth') + ']{' + stem + '.pdf}\\caption{' + escape(cap) + '}\\end{' + env + '}' };
  }
  const experiment = sections.findIndex((c) => /实验|结果|评估|experiment|results|evaluation/i.test(c.title));
  let appendixStarted = false, bodyEnded = false;
  for (const [i, c] of sections.entries()) {
    checkBody(c.body, data, c.title);
    if (!c.author || !c.reviewer || chapterAuthors(c).includes(canonical(c.reviewer))) throw new Error('「' + c.title + '」还没有完成独立复核');
    const problem = checkReview({ pass: c.reviewPass ?? c.pass ?? true, note: c.review, sourceChecks: c.sourceChecks }, [c.body,...(c.captions||[])].join('\n'), data);
    if (problem) throw new Error('「' + c.title + '」的引文需要重新核查：' + problem);
    // The gate reads the same heading the chapter was signed off against (the goal's first line), not the printed title.
    const gate=proof.assess({...c,reviewPass:c.reviewPass ?? c.pass,captions:[...(c.captions||[]),...(s.paper.captions||[])]},data,{heading:proofHeading(s)});
    if (!proof.accepted(c,gate,proofHeading(s))) throw new Error(proof.feedback(gate));
    if (c.proofIdentity && c.proofIdentity!==gate.identity) throw new Error('材料有变动，请按当前证据重新核查这一章');
    const isAbstract = /^(?:摘要|abstract)$/i.test(c.title.trim()) && i === 0;
    const isAppendix = /^(?:附录|appendix)/i.test(c.title.trim());
    const rel = 'chapters/' + String(i + 1).padStart(2, '0') + '.tex';
    const lines = isAbstract
      ? ['\\begin{abstract}', texBody(c.body, data, escape, c.factStyle), '\\end{abstract}']
      : [...(isAppendix && !appendixStarted ? ['\\appendix'] : []), '\\section{' + escape(c.title) + '}', texBody(c.body, data, escape, c.factStyle)];
    if (isAppendix) appendixStarted = true;
    markdown.push('## ' + c.title, readable(c.body, data, c.factStyle));
    for (const caption of c.captions || []) { markdown.push(readable(caption, data, c.factStyle)); lines.push(texBody(caption, data, escape, c.factStyle)); }
    if (i === methodAt) { lines.push(flow.tex); markdown.push(flow.md); }
    if (i === (experiment < 0 ? sections.length - 1 : experiment)) {
      if (experiment < 0 && results.length) {
        lines.push('\\subsection{实验记录}');
        markdown.push('### 实验记录');
      }
      for (const r of results) {
        if (r.tex) lines.push(r.tex);
        markdown.push(r.md);
      }
    }
    if (isAppendix && !bodyEnded) { if (lay.pages) insert.push(length.MARK); bodyEnded = true; }
    files.set(rel, layout.chapter(lines.join('\n\n'), { ...lay, appendix: bodyEnded }, i));
    insert.push('\\input{' + rel + '}');
  }
  if (lay.pages && !bodyEnded) insert.push(length.MARK);
  const statementLang = /[\u4e00-\u9fff]/.test(sections.map(c => c.body).join('')) ? 'zh' : 'en';
  for (const [file, content] of disclosure.archiveFiles(route, s.paper)) files.set(file, content);
  const manuscriptPlaces = { ai_statement: ['AI 使用声明', 'AI disclosure'], methods: ['方法中的 AI 使用', 'AI use in Methods'],
    acknowledgments: ['致谢中的 AI 使用', 'Acknowledgments'] };
  for (const place of route.placements.filter(p => Object.hasOwn(manuscriptPlaces, p))) {
    const heading = manuscriptPlaces[place][statementLang === 'en' ? 1 : 0];
    const statement = route.statements[statementLang];
    markdown.push('## ' + heading, statement);
    insert.push('\\section*{' + escape(heading) + '}\n' + escape(statement));
  }
  // (11th CartPole run) the measured numbers a value-style chapter prints, each with the statement it stands for: the reader can trace
  // every number without the body repeating 「第 N 轮的某指标为」 around each one.
  const cited = factAppendix(sections, data);
  if (cited.length) {
    const heading = statementLang === 'en' ? 'Measured values cited' : '正文实测数字出处';
    const rows = cited.map(f => f.value + ' · ' + f.words);
    markdown.push('## ' + heading, rows.map(r => '- ' + r).join('\n'));
    insert.push((appendixStarted ? '' : '\\appendix\n') + '\\section{' + escape(heading) + '}\n\\begin{itemize}\n'
      + rows.map(r => '\\item ' + escape(r)).join('\n') + '\n\\end{itemize}');
  }
  const hasCJK = /[\u4e00-\u9fff]/.test([title, ...sections.map((c) => c.title + ' ' + readable(c.body, data, c.factStyle) + ' ' + (c.captions || []).join(' ')), ...citations.map((c) => c.text + ' ' + (c.entry || '')), ...results.map((r) => r.tex || ''), ...insert].join('\n'));
  if (citations.length) markdown.push(hasCJK ? '## 参考文献' : '## References', citations.map(({ id, text }) => '[' + id + '] ' + text).join('\n\n'));
  const style = s.paper.format,
    cls = CLASSES[style] || 'article';
  const mdFull = redact(markdown.join('\n\n') + '\n');
  files.set('paper.md', mdFull);
  files.set('references.bib', citations.map(c => c.entry).join('\n\n') + '\n');
  if (citations.length) files.set('main.bbl', bbl);
  // the official text areas (ICML 6.75 × 9 in, CVPR 6.875 × 8.875 in): a wider one would count too few pages
  const venuePreamble = lay.pages && style === 'icml' ? ['% ICML-ready two-column layout', '\\usepackage[letterpaper,textwidth=6.75in,textheight=9in,columnsep=0.25in,centering]{geometry}']
    : lay.pages && style === 'cvpr' ? ['% CVPR-ready two-column layout', '\\usepackage[letterpaper,textwidth=6.875in,textheight=8.875in,columnsep=0.3125in,centering]{geometry}']
    : style === 'neurips' ? ['% NeurIPS-ready single-column layout (5.5in text width)', '\\usepackage[margin=1in,textwidth=5.5in]{geometry}']
    : style === 'iclr' ? ['% ICLR-ready single-column layout (5.5in text width)', '\\usepackage[margin=1in,textwidth=5.5in]{geometry}']
    : style === 'icml' ? ['% ICML-ready two-column layout', '\\usepackage[margin=0.75in,columnsep=0.25in]{geometry}']
    : style === 'cvpr' ? ['% CVPR-ready two-column layout', '\\usepackage[margin=0.75in,columnsep=0.3125in]{geometry}']
    : [];
  const docOpt = ['ieee', 'icra', 'iros'].includes(style) ? '[conference]' : ['ral', 'tro'].includes(style) ? '[journal]' : style === 'acm' ? '[sigconf]' : (style === 'cvpr' || style === 'icml') ? '[twocolumn]' : '';
  const fontBlock = hasCJK
    ? [
      '\\usepackage{fontspec}',
      lay.font ? layout.fonts() : '\\IfFontExistsTF{Noto Serif CJK SC}{\\setmainfont{Noto Serif CJK SC}}{\\IfFontExistsTF{Songti SC}{\\setmainfont{Songti SC}}{\\IfFontExistsTF{SimSun}{\\setmainfont{SimSun}}{}}}',
      '\\XeTeXlinebreaklocale "zh"',
      '\\XeTeXlinebreakskip=0pt plus 1pt',
    ]
    : ['\\usepackage[T1]{fontenc}'];
  const main = [
    layout.documentclass(cls, docOpt, lay),
    '\\usepackage{graphicx}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{booktabs}',
    // acmart brings its own hyperref: asked for again with options it stops
    ...(lay.classes && cls === 'acmart' ? ['\\makeatletter\\@ifpackageloaded{hyperref}{\\hypersetup{hidelinks}}{\\usepackage[hidelinks]{hyperref}}\\makeatother'] : ['\\usepackage[hidelinks]{hyperref}']),
    ...venuePreamble,
    ...fontBlock,
    ...layout.preamble(lay),
    '\\title{' + escape(title) + '}',
    '\\author{' + (s.paper.anonymous ? 'Anonymous Authors' : '') + '}',
    '\\date{}',
    '\\begin{document}',
    // acmart wants the abstract before \maketitle
    ...(lay.classes && cls === 'acmart' && files.get('chapters/01.tex')?.startsWith('\\begin{abstract}') ? [insert[0], '\\maketitle', ...insert.slice(1)] : ['\\maketitle', ...insert]),
    ...(citations.length ? ['\\bibliographystyle{plain}', '\\bibliography{references}'] : []),
    '\\end{document}',
  ];
  files.set('main.tex', main.join('\n'));
  if (CLASSES[style] === null)
    for (const name of [...files.keys()]) {
      if (!/\.(md|svg|png)$/.test(name) && name !== 'ai-disclosure-ledger.json' && !audited.figures.some(f => f.file === name)) files.delete(name);
    }
  const compliance=require('./paper-compliance'), checklistEngine=require('./checklist-engine');
  const scrubOptions={anonymous:!!s.paper.anonymous,extraSensitive:[s.folder,...(s.paper.anonymous?[...(s.paper.authorNames||[]),...(s.paper.institutions||[]),...(s.paper.authorship||[]).map(a=>a.name)]:[])].filter(Boolean)};
  const clean=value=>require('./research-design-export').cleanText(value,scrubOptions);
  if(s.paper.highlights)files.set('highlights.md',clean(s.paper.highlights.items.map(t=>'- '+t).join('\n'))+'\n');
  if(s.paper.authorship?.length)files.set('credit-statement.md',clean(compliance.formatCreditStatement(s.paper.authorship,{anonymous:s.paper.anonymous}))+'\n');
  if (s.paper.finalEval?.seal && !s.paper.anonymous) {
    for (const [name, body] of checklistEngine.exportChecklist(s, 'claims'))
      if (CLASSES[style] !== null || name.endsWith('.md')) files.set(name,body);
  }
  const summaries=[];
  for(const id of Object.keys(s.paper.reporting||{})){
    const exported=checklistEngine.exportChecklist(s,id);
    for(const [file,body] of exported)files.set(file,body);
    summaries.push('- ['+checklistEngine.definition(id).name+'](reporting-checklist-'+id+'.md)');
  }
  if(summaries.length && !s.paper.anonymous)files.set('reporting-checklist.md','# 报告规范清单\n\n'+summaries.join('\n')+'\n');
  for (const [name, content] of files) {
    if ((/\.(md|tex|bbl|bib|svg)$/.test(name) || name === 'ai-disclosure-ledger.json') && !integrity.scanPromptInjection(content.toString()).clean)
      throw Error('PROMPT_INJECTION · 导出内容含隐藏或诱导指令，请核对稿件和图注');
  }
  if (s.paper.includeManifest || audited.rawObservationDigests.length) {
    const meta = { format: style, anonymous: Boolean(s.paper.anonymous) };
    if (audited.rawObservationDigests.length) meta.rawObservationDigests = audited.rawObservationDigests;
    files.set('evidence-manifest.json', JSON.stringify(bib.evidenceBundleManifest(files, meta), null, 2) + '\n');
  }
  return files;
}
function revisionFor(files, anonymous) {
  const hash = createHash('sha256');
  if (anonymous) hash.update('anonymous-export-v2');
  for (const [name, content] of files) {
    hash.update(name);
    hash.update(content);
  }
  return hash.digest('hex').slice(0, 16);
}
async function build(root, s, compile = run, retryPdf = false) {
  if (!/^[\w-]{1,80}$/.test(s.request)) throw new Error('论文编号不对');
  assertFinal(s);
  const files = filesFor(s), revision = revisionFor(files, s.paper.anonymous);
  const dir = path.join(root, s.request), target = path.join(dir, revision);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(target, 'bundle.json');
  let repair = false;
  if (fs.existsSync(manifest)) {
    try {
      const old = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (old.integrityVersion === 1) {
        checkedMembers(target, old, files);
        if (!retryPdf || old.pdf || !files.has('main.tex')) return old;
      } else repair = true;
    } catch {
      // Regenerate the managed copy from checked input when its on-disk bytes have changed.
      repair = true;
    }
  }
  const staging = fs.mkdtempSync(path.join(dir, '.build-'));
  try {
    for (const [name, content] of files) {
      fs.mkdirSync(path.dirname(path.join(staging, name)), { recursive: true });
      fs.writeFileSync(path.join(staging, name), content);
    }
    let pdf = false,
      reason = '',
      problems = [], bodyPages = null;
    if (files.has('main.tex')) {
      try {
        const args = ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', 'main.tex'];
        const opts = {
          cwd: staging,
          timeout: 45000,
          maxBuffer: 4e6,
          windowsHide: true,
          env: { ...process.env, openin_any: 'p', openout_any: 'p', MKTEXPK: '0', MKTEXTFM: '0' },
        };
        await compile('xelatex', args, opts);
        await compile('xelatex', args, opts);
        pdf = fs.readFileSync(path.join(staging, 'main.pdf')).subarray(0, 5).toString() === '%PDF-';
        if (!pdf) throw new Error('PDF 不完整');
      } catch (err) {
        reason =
          err.code === 'ENOENT'
            ? '本机未找到 XeLaTeX。Mac 可安装 MacTeX，Windows 可安装 TeX Live；Markdown 已可阅读。'
            : 'PDF 排版未完成。请检查 XeLaTeX、中文字体及所选会议文档类，也可直接阅读 Markdown。';
      }
      try { const log = fs.readFileSync(path.join(staging, 'main.log'), 'utf8'); problems = require('./paper-layout').inspect(log); bodyPages = length.read(log); } catch { /* the compiler never started */ }
    }
    if (pdf && files.has('evidence-manifest.json')) {
      const assets = new Map(files);
      assets.delete('evidence-manifest.json');
      assets.set('main.pdf', fs.readFileSync(path.join(staging, 'main.pdf')));
      const { files: sourceFiles, ...meta } = JSON.parse(files.get('evidence-manifest.json'));
      const contents = bib.evidenceBundleManifest(assets, meta);
      fs.writeFileSync(path.join(staging, 'evidence-manifest.json'), JSON.stringify(contents, null, 2) + '\n');
    }
    const names = [...files.keys(), ...(pdf ? ['main.pdf'] : [])];
    const result = { revision, files: names, pdf, reason, integrityVersion: 1, ...(problems.length ? { problems } : {}), ...(pdf && bodyPages ? { bodyPages } : {}),
      ...(pdf ? { pdfSha256: createHash('sha256').update(fs.readFileSync(path.join(staging, 'main.pdf'))).digest('hex') } : {}), ...(s.paper.anonymous ? { anonymousVersion: 2 } : {}) };
    const ready = fs.mkdtempSync(path.join(dir, '.ready-'));
    try {
      for (const name of names) {
        fs.mkdirSync(path.dirname(path.join(ready, name)), { recursive: true });
        fs.copyFileSync(path.join(staging, name), path.join(ready, name));
      }
      fs.writeFileSync(path.join(ready, 'bundle.json'), JSON.stringify(result));
      if (fs.existsSync(manifest)) {
        const published = repair ? null : JSON.parse(fs.readFileSync(manifest, 'utf8'));
        if (published?.pdf) return published;
        if (repair) {
          for (const name of names) {
            fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
            fs.renameSync(path.join(ready, name), path.join(target, name));
          }
          if (!pdf) fs.rmSync(path.join(target, 'main.pdf'), { force: true });
        } else if (pdf) {
          fs.renameSync(path.join(ready, 'main.pdf'), path.join(target, 'main.pdf'));
          if (files.has('evidence-manifest.json'))
            fs.renameSync(path.join(ready, 'evidence-manifest.json'), path.join(target, 'evidence-manifest.json'));
        }
        fs.renameSync(path.join(ready, 'bundle.json'), manifest);
        return JSON.parse(fs.readFileSync(manifest, 'utf8'));
      }
      fs.renameSync(ready, target);
    } finally {
      fs.rmSync(ready, { recursive: true, force: true });
    }
    return result;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
function sync(root, vault, s) {
  const bundle = s.paper.bundle,
    local = path.join(root, s.request, bundle.revision);
  const base = ['Super Agent', notes.noteName(path.basename(s.folder)), '论文', s.request, bundle.revision];
  const members = checkedMembers(local, bundle, validateBundle(s));
  for (const { name, data: content } of members) {
    const parts = [...base, ...name.split('/')];
    if (name === 'evidence-manifest.json' && bundle.pdf) {
      const file = vaultFiles.locate(vault, parts);
      if (fs.existsSync(file)) {
        const prior = JSON.parse(content);
        prior.files = prior.files.filter(row => row.file !== 'main.pdf');
        const expected = Buffer.from(JSON.stringify(prior, null, 2) + '\n');
        if (fs.readFileSync(file).equals(expected)) vaultFiles.write(vault, parts, content, { expected });
        continue;
      }
    }
    vaultFiles.write(vault, parts, content, { onlyMissing: true });
  }
  vaultFiles.write(
    vault,
    base.slice(0, -1).concat('论文.md'),
    '# ' +
      (s.paper.anonymous ? bib.anonymizeDoubleBlind(paperTitle(s), s.paper) : paperTitle(s)) +
      '\n\n[阅读论文](' +
      bundle.revision +
      '/paper.md)' +
      (bundle.pdf ? ' · [PDF 预览](' + bundle.revision + '/main.pdf)' : ''),
    { managed: true },
  );
}
function validateBundle(s, { requireCurrentRevision = true } = {}) {
  const p = s.paper;
  if (!Array.isArray(p.sections) || !p.sections.length || !p.evidence) {
    const route = checkManuscript(s);
    integrity.auditFigures(p.evidence?.customFigures || p.customFigures || [], disclosure.venues.get(route.venueId));
    throw Error('缺少已核验的论文正文与封存终评，请重新生成');
  }
  const expected = filesFor(s);
  assertFinal(s);
  if (requireCurrentRevision && p.bundle && revisionFor(expected, p.anonymous) !== p.bundle.revision)
    throw Error('稿件、图像或 AI 披露已变更，请重新生成论文后再导出');
  return expected;
}
function checkedMembers(dir, bundle, expected, { fresh = false, internal = new Set() } = {}) {
  const included = (fresh ? [...expected.keys()] : bundle.files).filter(name => name !== 'bundle.json' && !name.endsWith('.zip') && !internal.has(name));
  if (included.some(name => !/^(?:[\w-]+\/)*[\w.-]+$/.test(name) || name.includes('..') || (!fresh && !fs.existsSync(path.join(dir, name)))))
    throw Error('论文文件不完整，请重新生成后再打包');
  if (!included.length) throw new Error('论文文件不完整，请重新生成后再打包');
  const entries = included.map(name => ({ name, data: fresh ? Buffer.from(expected.get(name)) : fs.readFileSync(path.join(dir, name)) }));
  for (const entry of entries) {
    if (/\.(tex|md|bbl|bib|svg|json)$/.test(entry.name) && !integrity.scanPromptInjection(entry.data.toString()).clean)
      throw Error('PROMPT_INJECTION · 导出文件含隐藏或诱导指令');
    if (entry.name.startsWith('ai-disclosure-')) require('./redaction').assertArchiveClean(new Map([[entry.name, entry.data]]));
    if (expected && entry.name !== 'evidence-manifest.json' && (entry.name !== 'main.pdf' || bundle.pdfSha256)) {
      const matches = entry.name === 'main.pdf'
        ? bundle.pdfSha256 === createHash('sha256').update(entry.data).digest('hex')
        : expected.has(entry.name) && entry.data.equals(Buffer.from(expected.get(entry.name)));
      if (!matches) throw Error('导出文件与核验版本不一致，请重新生成论文');
    }
  }
  if (expected && bundle.integrityVersion && [...expected.keys()].some(name => !internal.has(name) && !included.includes(name)))
    throw Error('导出文件缺失，请重新生成论文');
  const manifest = entries.find(e => e.name === 'evidence-manifest.json');
  if (manifest && expected?.has(manifest.name)) {
    const { files: originalFiles, ...meta } = JSON.parse(expected.get(manifest.name));
    const assets = new Map(entries.filter(e => e !== manifest).map(e => [e.name, e.data]));
    const checked = Buffer.from(JSON.stringify(bib.evidenceBundleManifest(assets, meta), null, 2) + '\n');
    if (!internal.size && !manifest.data.equals(checked)) throw Error('图像或文件摘要清单与核验结果不一致，请重新生成论文');
    manifest.data = checked;
  }
  return entries;
}
function checkStoredBundle(root, s) {
  const b = s.paper.bundle;
  return checkedMembers(path.join(root, s.request, b.revision), b, validateBundle(s));
}
function exportZip(root, s) {
  if (!/^[\w-]{1,80}$/.test(String(s?.request || ''))) throw new Error('论文编号不对');
  const bundle = s?.paper?.bundle;
  if (!bundle?.revision || !Array.isArray(bundle.files) || !bundle.files.length) throw Error('请等论文成品生成后再打包');
  if (!/^[\w-]{1,80}$/.test(bundle.revision)) throw Error('论文版本编号不对');
  const expected = validateBundle(s, { requireCurrentRevision: false });
  const revision = revisionFor(expected, s.paper.anonymous);
  const dir = path.join(root, s.request, bundle.revision);
  const internal = s.paper.anonymous ? new Set(['research-process.json', 'research-process.md', 'argument-map.md', 'ai-disclosure-ledger.json']) : new Set();
  const fresh = revision !== bundle.revision || Boolean(expected && bundle.pdf && !bundle.pdfSha256);
  const entries = checkedMembers(dir, bundle, expected, { fresh, internal });
  const { createZip } = require('./zip');
  const zipName = 'overleaf-' + revision + '.zip';
  const target = path.join(dir, zipName);
  const buf = createZip(entries);
  const tmp = target + '.' + require('node:crypto').randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, buf); fs.renameSync(tmp, target); }
  finally { fs.rmSync(tmp, { force: true }); }
  return { file: target, name: zipName, files: entries.map(e => e.name) };
}
// The data figures and how each is drawn: an experiment's per-round charts together as one figure with panels when there are two
// or more, every other chart alone. filesFor draws this plan; preflightManuscript audits it.
function figurePlan(experiments, figOpts = {}) {
  const charts = figures(experiments || [], figOpts), plan = [];
  for (const chart of charts) {
    if (chart.role === 'rounds') {
      const same = charts.filter((c) => c.role === 'rounds' && c.experiment === chart.experiment);
      if (same.length >= 2) { if (same[0] === chart) plan.push({ panels: same }); continue; }
    }
    plan.push({ chart });
  }
  return plan;
}
// 「(a) … (b) …」: one caption for a figure of panels, each panel's own caption after its letter.
function panelCaption(charts) {
  return charts.map((c, i) => '(' + String.fromCharCode(97 + i) + ') ' + (c.caption || c.title)).join(' ');
}
// What the figures would look like against the chosen venue's rules (width, height, font size, embedded fonts), from the same
// plan filesFor draws. A paper with no venue chosen gets one reminder: its figures are drawn at the plain article size.
function figureAudit(s) {
  const format = s?.paper?.format || 'article';
  if (!CLASSES[format]) return null;
  const experiments = s?.paper?.evidence?.experiments || [];
  const plan = figurePlan(experiments, { venue: format, cols: s.paper.figureColumns || 'single' });
  if (!plan.length) return null;
  const spec = venueSpec(format);
  if (!spec) return { warnings: ['还没选目标刊会：' + plan.length + ' 张数据图按通用论文尺寸画，投稿前在版式里选刊会，图会按它的栏宽和字号重画'] };
  const warnings = [];
  plan.forEach((entry, i) => {
    const cols = entry.panels ? panelCols(format) : s.paper.figureColumns || 'single';
    const c = venueCanvas(format, cols);
    const audit = auditFigureSpec({ ...c, cols, fontsEmbedded: true }, format);
    if (!audit.ok) warnings.push('图 ' + (i + 1) + '：' + audit.issues.map((k) => AUDIT_WORDS[k] || k).join('、'));
  });
  return { warnings };
}
// Submission-readiness preflight check: page budget, math delimiter balance, missing citations, and venue checklist.
function preflightManuscript(s, files = null) {
  const format = s?.paper?.format || 'article';
  const sections = s?.paper?.sections || [];
  const mainBody = sections
    .filter((c) => !/^(?:附录|appendix)/i.test(String(c?.title || '').trim()))
    .map((c) => String(c?.body || ''))
    .join('\n');
  const cjkCount = (mainBody.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (mainBody.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  const wordCount = cjkCount + latinWords;
  const wordsPerPage = ['cvpr', 'icml', 'ieee', 'acm', 'ral', 'tro', 'icra', 'iros'].includes(format) ? 850 : 620;
  const figCount = files ? [...files.keys()].filter((k) => k.startsWith('figures/') && (k.endsWith('.pdf') || k.endsWith('.png'))).length : 0;
  const estimatedPages = Math.max(1, Number((wordCount / wordsPerPage + figCount * 0.35 + 0.5).toFixed(1)));
  const pageLimit = VENUE_PAGE_LIMITS[format] || null;
  const warnings = [];
  // what the typeset PDF really has (paper-length.js); the estimate only stands in where there is no PDF to count
  const bodyPages = s?.paper?.pages?.format === format ? s.paper.pages.body : null;
  if (bodyPages) {
    if (pageLimit && bodyPages > pageLimit) warnings.push('PDF 正文有 ' + bodyPages + ' 页，超过 ' + format.toUpperCase() + ' 常见的 ' + pageLimit + ' 页上限，建议把补充细节移至附录');
  } else if (pageLimit && estimatedPages > pageLimit) {
    warnings.push('估算正文约 ' + estimatedPages + ' 页，可能超出 ' + format.toUpperCase() + ' 常见的 ' + pageLimit + ' 页上限，建议把补充细节移至附录');
  }
  for (const c of sections) {
    const stripped = String(c?.body || '').replace(/\$\$[\s\S]*?\$\$/g, '');
    const singles = (stripped.match(/(?<!\\)\$/g) || []).length;
    if (singles % 2 !== 0) warnings.push('章节「' + c.title + '」存在未配对的 $ 数学公式分隔符');
  }
  const hasLimitations = sections.some((c) => /局限|limitation|讨论|discussion|结论|conclusion/i.test(c?.title || ''));
  if (['neurips', 'iclr', 'icml', 'cvpr'].includes(format) && !hasLimitations) {
    warnings.push(format.toUpperCase() + ' 投稿要求包含明确的局限性（Limitations）讨论');
  }
  const checklist = [
    { item: '双盲匿名设置', ok: !['neurips', 'iclr', 'icml', 'cvpr'].includes(format) || Boolean(s?.paper?.anonymous) },
    { item: '正文页数预算检查', ok: !pageLimit || (bodyPages || estimatedPages) <= pageLimit },
    { item: '数学公式分隔符配对', ok: !warnings.some((w) => w.includes('分隔符')) },
    { item: '局限性/伦理与可复现说明', ok: hasLimitations },
  ];
  if (s?.paper?.cites) {
    const lost = s.paper.cites.missing || [];
    checklist.push({ item: '数据集、对比方法和指标都有出处', ok: !lost.length });
    if (lost.length) warnings.push('这些还没有引用原始论文，也没找到能核对的原文：' + lost.map((x) => x.name).join('、'));
  }
  // the data figures against the venue's figure rules (2026-12-23: the check existed but no export ran it)
  const figureCheck = figureAudit(s);
  if (figureCheck) {
    warnings.push(...figureCheck.warnings);
    checklist.push({ item: '数据图符合刊会作图规范', ok: !figureCheck.warnings.length });
  }
  const suite=require('./paper-compliance'), intro=sections.find(c=>/引言|绪论|introduction/i.test(c.title));
  const cars=intro ? suite.checkIntroCARS(intro.body || '') : null;
  const highlights=s?.paper?.highlights ? suite.validateHighlights(s.paper.highlights):null;
  const authorship=suite.validateAuthorship(s?.paper?.authorship || []);
  const reporting=Object.keys(s?.paper?.reporting || {}).map(id=>{const r=require('./checklist-engine').evaluateChecklist(s,id);return {id,name:r.name,done:r.done,total:r.total,complete:r.complete};});
  warnings.push(...(cars?.warnings||[]),...(highlights?.warnings||[]),...authorship.warnings,...reporting.filter(r=>!r.complete).map(r=>r.name+' 已核对 '+r.done+' / '+r.total));
  return { ok: warnings.length === 0, format, wordCount, estimatedPages, ...(bodyPages ? { bodyPages } : {}), pageLimit, warnings, checklist,cars,highlights,authorship,reporting };
}

module.exports = { reviewIdentity, finalInput, assertFinal, addAsked, tex, figurePlan, figureAudit, panelCaption, factValue, factShown, factAppendix, ownWork, goalLine, goalTopic, paperTitle, proofHeading, experimentName, researchRequests, checkManuscript, validateBundle, checkStoredBundle, DEFAULTS, DELIVERABLE_DEFAULTS, CLASSES, VENUE_PAGE_LIMITS, options, evidence, refs, chapterAuthors, citedSources, checkBody, checkReview, readable, tables, filesFor, build, sync, exportZip, preflightManuscript, bib };

function reviewIdentity(s) {
  const p = s?.paper || {};
  return protocol.digest([p.bundle?.revision || null, (p.sections || []).map(c => [c.title, c.body || null, c.captions || []])]).slice(0,16);
}
// Regenerate the entire claim set from current text and raw evidence, even on a cached export.
function finalInput(s) {
  checkManuscript(s);
  const p = s.paper, data = p.evidence, heading = proofHeading(s), rows = [];
  if (!p.sections?.length || !data) throw Error('缺少全文与封存终评，请重新生成');
  const identities = p.sections.map((c, index) => {
    const gate = proof.assess({ ...c, captions: [...(c.captions || []), ...(p.captions || [])] }, data, { heading });
    if (!proof.accepted(c, gate, heading)) throw Error(proof.feedback(gate));
    let offset = 0;
    for (const r of gate.results) {
      const excerpts = [], where = [];
      let unlocated = false;
      const text = r.text.replace(/\[\[(S\d+)\]\]|\{\{(F\d+)\}\}/g, (_, source, fact) => {
        if (fact) {
          excerpts.push(data.facts[fact]);
          where.push(data.factInfo?.[fact]?.record || fact);
          return factShown(data, fact, c.factStyle);
        }
        const quote = c.sourceChecks[offset++].evidence.trim();
        excerpts.push(quote);
        const locations = proof.spots(data.sources[Number(source.slice(1))-1] + ' ' + proof.around(data.texts[source],quote));
        if (!locations.length) unlocated = true;
        where.push(...locations);
        return '';
      });
      const key = c.keyConclusion === true || /摘要|结论|总结|abstract|conclusion|summary/i.test(c.title) ||
        /关键|主要发现|证明|表明|显著|conclude|significant/i.test(text) || r.text === heading;
      rows.push({ id: (index+1) + '-' + (rows.length+1), index, text, excerpts, where, key,
        yellow: r.decision !== 'ALLOW' || unlocated || !where.length });
    }
    return [gate.identity, chapterAuthors(c), c.reviewer, c.factStyle];
  });
  const identity = protocol.digest([reviewIdentity({ paper: { sections: p.sections } }), identities, rows, data]);
  return { identity, rows };
}
function assertFinal(s) {
  const { identity, rows } = finalInput(s);
  const audit = s.paper.finalEval;
  if (!audit || audit.pending || audit.identity !== identity || !audit.at || audit.seal !== protocol.digest([identity, audit.rows, audit.at]) ||
      protocol.digest(rows) !== protocol.digest(audit.rows.map(({ votes, verdict, human, ...row }) => row)) ||
      !require('./checklist-engine').evaluateChecklist(s, 'claims').complete)
    throw Error('请完成当前全文核验、人工抽检与封存终评，重新生成后再导出');
}
