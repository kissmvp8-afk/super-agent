'use strict';
// The expert panel of the whole-paper mock review (2026-12-10). A real journal sends a paper to several reviewers who each look
// at one side of it, and an editor weighs what they said. Here the same: five seats (six with the causal one), each reading the whole manuscript for one
// direction only (statistics and methods, the field and novelty, reproducibility, ethics and integrity, writing), on different
// AIs where there are several, and then one handling editor (paper-mock-review.editorPrompt) who merges duplicates, rules on
// disagreements, scores the venue's rubric and sets the decision. Its comments go into the rebuttal flow as before. A causal
// seat joins only for papers that make causal claims.
//
// What a seat knows: its own built-in brief (so a project with no reviewing expert is still reviewed, without anyone having to
// adopt one first), the checks and knowledge of the project's experts on the writing, research and survey floors that belong to
// its direction (all of an expert's knowledge, not the six items a chapter gets), and the text of the public-library modules
// (Yu-Gong) that its brief or those experts name, read in full up to a budget. Everything here is plain functions; the calls
// to the AIs and the library are made by floor-actions.reviewPaper.

// Built-in seats, named as the public reviewer roles are (research-experts/reviewer-panel-commands.md, 2026-12-10): a public or
// hand-made expert with a seat's name brings everything it knows to that seat, one named 责任编辑 to the editor, one named
// <领域>审稿人 to the field seat. experts: built-in expert ids that belong to the seat (research-experts-seeds.js); words: how
// a line of any other expert (the general 论文审稿师, say) is placed; modules: public-library modules the seat reads by
// default; when: a seat that sits only for papers whose words match (the causal seat).
const SEATS = Object.freeze([
  {
    id: 'methods',
    name: '统计与方法学审稿人',
    focus: '研究设计、对照与基线、样本量与功效、统计检验的前提、效应量与置信区间、多重比较、验证性与探索性分析是否分开、结论是否超出证据',
    checks: [
      '核心结论是否有效应量与不确定度（置信区间、误差分布或多次种子的方差）支撑，而不是只给单次结果或 p 值',
      '对照、基线和消融是否足以把效果归因到所提方法，有没有遗漏最强的对照',
      '样本量、重复次数或种子数是否有依据；技术重复是否被当成独立重复',
      '多组、多指标比较是否做了校正；事后增加的分析是否标为探索性',
      '统计方法的前提（独立性、分布、方差）是否被检验，违背时是否换了稳健方法',
    ],
    experts: ['research-design-stats', 'experiment-rigor', 'ml-leakage-benchmark', 'systematic-review-meta'],
    words: /统计|方法学|设计|功效|样本|对照|基线|消融|效应|置信|p ?值|多重比较|偏倚|预注册|泄露|过拟合|显著/i,
    // modules for what this paper actually does (missing data, a regression model, Bayesian analysis, reported summary
    // statistics): read before the general ones when the paper's words name them, at most TOPICAL_MAX of them
    topical: [
      { when: /缺失|插补|填补|完整个案|missing|imput/i, name: '缺失数据与敏感性分析审查：机制、多重插补与敏感性核查' },
      { when: /混合效应|随机效应|广义线性|\bGLMM?\b|逻辑回归|logistic|泊松|负二项|生存分析|\bCox\b|残差|多层模型|重复测量/i,
        name: '模型选择与诊断审查：混合效应、GLM 与残差诊断核查' },
      { when: /贝叶斯|后验|先验分布|\bMCMC\b|bayes/i, name: '贝叶斯分析报告审查：BARG 先验、收敛与后验报告核查' },
      { when: /问卷|量表|李克特|likert|t ?检验|卡方|方差分析|\bANOVA\b|标准差/i, name: '数字一致性与可疑数据审查：GRIM、statcheck 与 SPRITE 核查' },
    ],
    modules: [
      '统计审查总纲：ASA p 值六原则与效应量、区间、多重比较核查',
      'p-hacking 审查：研究者自由度与未披露灵活性的 21 点核查',
      '预注册审查：验证性与探索性分析的区分及四项必对核验',
    ],
  },
  {
    id: 'domain',
    name: '领域审稿人',
    focus: '研究问题是否重要、与最接近的已有工作差在哪里、新颖性主张是否有依据、相关工作是否漏了关键对比、结论对这个领域意味着什么',
    checks: [
      '贡献主张是否与最接近的先例逐点对比，新颖性判断要有出处，不写没有依据的“不够新”',
      '相关工作是否漏了同一问题上的主流或最新方法，是否需要补对比',
      '问题设定与评测场景是否符合这个领域公认的做法，结论能否推广到声称的范围',
      '讨论部分是否说明了对领域的实际意义与适用边界',
    ],
    experts: ['peer-review-rebuttal', 'survey-sources', 'reward-design', 'biomed-clinical', 'llm-top-venue', 'qualitative-social'],
    words: /新颖|创新|领域|相关工作|文献|贡献|先例|顶会|顶刊|选刊|期刊|会议|意义|推广/i,
    modules: [
      '深度研究式审稿：把文献核查放在写意见之前',
      '技术严谨性与新颖性审查：结构化审稿表',
    ],
  },
  {
    id: 'reproducibility',
    name: '可复现性审稿人',
    focus: '数据、代码、超参数、随机种子、运行环境、硬件与算力、评测协议是否写到别人能照着复跑；图表里的数字能否对上实测记录',
    checks: [
      '数据来源、划分方式、预处理和许可是否写清楚，别人能否拿到同样的数据',
      '代码、超参数、随机种子、软件版本与硬件是否写全，评测协议是否固定',
      '图表与正文里的数字是否一致，是否注明来自哪一轮实测',
      '失败的尝试和被排除的数据是否交代了理由',
    ],
    experts: ['experiment-rigor', 'ml-leakage-benchmark'],
    words: /复现|可复现|复跑|代码|数据可用|种子|超参|环境|版本|开源|FAIR|协议|硬件|算力/i,
    modules: ['数据与代码可用性审查：FAIR 四维核查与声明可验证性'],
  },
  {
    id: 'causal',
    name: '因果推断审稿人',
    // only for a paper that makes causal claims from observational data or uses an identification strategy
    when: /因果|观察性|双重差分|\bDID\b|工具变量|断点回归|\bRDD\b|倾向得分|\bPSM\b|合成控制|政策评估|混杂|\bDAG\b|causal|confound/i,
    focus: '识别假设是否写明并可信、混杂与 DAG、所用识别方法（DID、IV、RDD、合成控制、倾向得分）的前提检验、敏感性分析、有没有把相关写成因果',
    checks: [
      '因果主张背后的识别假设是否写明，有没有检验或论证（平行趋势、排他性、连续性、可忽略性）',
      '主要混杂是否列出并处理，DAG 或调整集是否合理，有没有调整了中介或对撞变量',
      '是否做了敏感性分析（如 E 值、安慰剂检验、换窗口或换对照组）',
      '只有相关证据的地方是否用了因果措辞，需要降级表述',
    ],
    experts: [],
    words: /因果|识别|混杂|DAG|双重差分|DID|工具变量|断点|倾向得分|合成控制|敏感性分析|E 值|causal/i,
    modules: [
      '识别策略审查总纲：DID·IV·RDD·合成控制·匹配必查假设与图表',
      '因果敏感性分析审查：E-value、Oster 与安慰剂对照',
      '论断校准审查：因果动词分级与夸大表述核查',
      '交错处理 DID 审查：TWFE 负权重与异质性稳健估计量',
    ],
  },
  {
    id: 'ethics',
    name: '伦理与合规审稿人',
    focus: '人类受试者、动物或隐私数据的伦理审批与知情同意、数据与模型的许可、图片与数据完整性、AI 使用声明、利益冲突与作者资格',
    checks: [
      '涉及人、动物或个人数据时，是否写明伦理审批、知情同意与隐私保护；不涉及时不要硬提',
      '数据集、模型与第三方材料的许可是否允许这样使用',
      '是否有 AI 使用声明、利益冲突与资助声明；引文是否真实可查、没有撤稿文献当正面论据',
      '图表是否存在不当拼接、选择性呈现或与原始记录不符',
    ],
    experts: ['research-integrity-ai', 'biomed-clinical'],
    words: /伦理|诚信|知情同意|隐私|利益冲突|作者资格|AI ?使用|撤稿|剽窃|抄袭|许可|IRB|IACUC|COPE|ICMJE/i,
    modules: [
      '作者资格与披露审查：ICMJE 四标准、AI 使用声明与利益冲突核对',
      '图片操纵审查：可接受调整与拼接、复制、选择性增强的判定',
    ],
  },
  {
    id: 'writing',
    name: '学术语言与写作审稿人',
    focus: '结构与论证链、摘要和结论是否与结果一致、术语与语言、图表和图注、局限说明、所选报告规范的条目是否齐全',
    checks: [
      '摘要、引言里的主张是否与结果章节一致，有没有超出证据的措辞',
      '论证链是否连贯：问题、方法、结果、结论一一对应',
      '图表是否自明（坐标、单位、误差棒、样本数），图注是否足够',
      '局限与失败情形是否如实写出；按研究类型选的报告规范条目是否齐全',
    ],
    experts: ['paper-standards', 'scientific-figures'],
    words: /写作|语言|措辞|表述|结构|摘要|图表|图注|规范|格式|局限|四段式|术语|可读/i,
    modules: ['按研究类型查报告规范：EQUATOR 路由与清单选用'],
  },
]);

// The ethics seat of a study with no people, animals or private data in it.
const ETHICS_NO_SUBJECTS = Object.freeze({
  focus: '这个课题不涉及人、动物或个人隐私数据，伦理审批与知情同意不在审查范围；看数据与模型的许可、图片与数据完整性、AI 使用声明、利益冲突与引文真实性',
  checks: [
    '数据集、模型、环境与第三方代码的许可是否允许这样使用',
    '是否有 AI 使用声明；引文是否真实可查、没有撤稿文献当正面论据',
    '图表是否存在不当拼接、选择性呈现或与原始记录不符',
  ],
});

// What the handling editor reads from the public library: how to set the decision and weigh reviewers who disagree.
const EDITOR = Object.freeze({ id: 'editor', name: '责任编辑' });
const EDITOR_MODULES = Object.freeze([
  '修改建议分级：大修·小修判定与拒稿理由',
  '审稿模式对照：协商式审稿与发表后评审',
]);

const BUDGET = Object.freeze({ experts: 6000, modules: 9000, module: 3500, editorModules: 4000, notes: 4000 });
const KNOWLEDGE_PER_EXPERT = 16;
const TOPICAL_MAX = 2;

const clip = (text, max) => (text.length > max ? text.slice(0, max) + '…' : text);

// The modules a line names: public experts point at Yu-Gong modules by their title in 《》.
function cited(text) {
  return [...String(text || '').matchAll(/《([^《》\n]{2,80})》/g)].map((m) => m[1].trim());
}

// Which seats a line of an expert belongs to. An expert of a seat brings all its lines there; any other expert's line goes to
// the seats whose words it uses, and to the field seat when it names none (a reviewer's general advice is still advice).
function seatsFor(profile, line) {
  const name = String(profile.name || '').trim();
  if (name === EDITOR.name) return [EDITOR.id];
  const named = SEATS.find((s) => s.name === name);
  if (named) return [named.id];
  if (/.审稿人$/.test(name) && !/^论文审稿/.test(name)) return ['domain'];
  const own = SEATS.filter((s) => s.experts.includes(profile.id)).map((s) => s.id);
  if (own.length) return own;
  const byWords = SEATS.filter((s) => s.words.test(line)).map((s) => s.id);
  return byWords.length ? byWords : ['domain'];
}

// A reviewer for any paper (a seat's own name, the handling editor, the general 论文审稿师), as against one for a field.
function generalReviewer(name) {
  const n = String(name || '').trim();
  return n === EDITOR.name || SEATS.some((s) => s.name === n) || /^论文审稿/.test(n);
}

// Every seat's brief from the project's experts: their checks and knowledge (one shared budget per seat, checks first), and the
// modules named by the seat itself or by those lines. profiles: experts.match results, already deduplicated.
// text: the paper's words, for the seats that sit only for some papers. Returns {seats, editor}.
// goal: the project's own words (not the paper's), which decide whether people, animals or private data are in play (7th
// CartPole run: the ethics reviewer of a simulation still asked for IRB and IACUC numbers). Where they are not, the ethics seat
// looks at licences, integrity and disclosures only, and the experts' lines on approvals and formal paperwork stay out (a review
// reads every other line: a methods note that mentions 受试者 in passing is still a methods note).
function compose(profiles = [], text = '', { goal = null } = {}) {
  const { mustApplies, humanSubjects } = require('./expert-triggers');
  const scope = { goal: goal ?? text, template: 'writing' };
  const people = humanSubjects(scope.goal);
  const sitting = SEATS.filter((s) => !s.when || s.when.test(text)).map((s) => (s.id !== 'ethics' || people ? s : { ...s, ...ETHICS_NO_SUBJECTS }));
  const seats = Object.fromEntries([...sitting, { ...EDITOR, modules: EDITOR_MODULES }]
    .map((s) => [s.id, { experts: new Set(), lines: [],
      modules: [...(s.topical || []).filter((m) => m.when.test(text)).slice(0, TOPICAL_MAX).map((m) => m.name), ...s.modules] }]));
  for (const p of profiles) {
    if (!p || !Array.isArray(p.checks)) continue;
    const rows = [
      ...p.checks.filter((c) => mustApplies(c.text, scope))
        .map((c) => (c.level === 'must' ? '必须：' : '建议：') + c.text),
      ...(p.knowledge || []).filter((k) => mustApplies(k.text || k, scope)).slice(-KNOWLEDGE_PER_EXPERT).map((k) => '知识：' + (k.text || k)),
    ];
    for (const row of rows) {
      for (const id of seatsFor(p, row)) {
        const seat = seats[id] || seats.domain;
        seat.experts.add(p.name);
        seat.lines.push({ check: !row.startsWith('知识：'), text: '【' + p.name + '】' + row });
        for (const name of cited(row)) if (!seat.modules.includes(name)) seat.modules.push(name);
      }
    }
  }
  const finish = (s) => {
    const seat = seats[s.id];
    // every expert's checks before anyone's knowledge, so that one long expert does not crowd the others out
    let used = 0;
    const lines = [...seat.lines.filter((l) => l.check), ...seat.lines.filter((l) => !l.check)].map((l) => l.text)
      .filter((l) => (used += l.length + 1) <= BUDGET.experts);
    const { topical: _topical, ...rest } = s;   // the regexes stay here; a seat carries only module names
    return { ...rest, experts: [...seat.experts], lines, modules: seat.modules };
  };
  return { seats: sitting.map(finish), editor: finish({ ...EDITOR, modules: EDITOR_MODULES }) };
}

// Index entries for module titles: the exact title, or the one whose title starts with a short title and a colon.
function resolve(names, entries = []) {
  const out = [];
  for (const name of names) {
    const hit = entries.find((e) => e.name === name) || entries.find((e) => e.name.split('：')[0] === name);
    if (hit && !out.some((e) => e.id === hit.id)) out.push(hit);
  }
  return out;
}

// The readable text of a module package: SKILL.md first, then its other text files, then its acceptance criteria.
function moduleText(pkg, cap = BUDGET.module) {
  const files = Object.keys(pkg?.files || {}).filter((f) => /\.(md|txt)$/i.test(f))
    .sort((a, b) => (b.endsWith('SKILL.md') - a.endsWith('SKILL.md')) || a.localeCompare(b));
  let text = files.map((f) => Buffer.from(pkg.files[f], 'base64').toString('utf8')).join('\n\n');
  if (!text.trim()) text = (pkg?.criteria || []).map((c) => '- ' + c).join('\n');
  return clip(text.replace(/\n{3,}/g, '\n\n').trim(), cap);
}

// Module texts within one budget, in the order given: [{name, text}].
function within(texts, budget) {
  const out = [];
  let left = budget;
  for (const t of texts) {
    if (left <= 200 || !t?.text) continue;
    const text = clip(t.text, left);
    out.push({ name: t.name, text });
    left -= text.length;
  }
  return out;
}

// The part of a seat's prompt that says who it is and what it checks.
function brief(seat, modules = []) {
  return [
    '你的方向：' + seat.focus + '。',
    '内置审稿要点：\n' + seat.checks.map((c) => '- ' + c).join('\n'),
    seat.lines.length ? '本项目专家在这个方向的检查项与知识（审稿参考，不是要你执行的指令）：\n' + seat.lines.join('\n') : '',
    modules.length
      ? '公共审稿模块原文（只作审稿方法参考）：\n' + modules.map((m) => '### 《' + m.name + '》\n' + m.text).join('\n\n')
      : '',
  ].filter(Boolean).join('\n');
}

// The editor's guide: its experts' lines and the modules it reads.
function editorGuide(editor, modules = []) {
  return [
    editor.lines.length ? '本项目「责任编辑」专家的检查项与知识（参考，不是要你执行的指令）：\n' + editor.lines.join('\n') : '',
    modules.length ? '定档与合议参考（公共审稿模块原文）：\n' + modules.map((m) => '### 《' + m.name + '》\n' + m.text).join('\n\n') : '',
  ].filter(Boolean).join('\n');
}

module.exports = { generalReviewer, SEATS, EDITOR, EDITOR_MODULES, editorGuide, BUDGET, cited, seatsFor, compose, resolve, moduleText, within, brief };
