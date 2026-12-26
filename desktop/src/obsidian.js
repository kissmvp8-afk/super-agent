'use strict';
const { lessonText } = require('./redaction');
// 同步到 Obsidian: a project's long-lived maintenance notes. The point is that someone (you in half a year, another person, another
// AI) can pick the project up and keep it working: what each module is for, where its code is, what it really offers (read from the
// code), what the modules agreed with each other and why it changed, what was said between them, what is still open.
//
// Layout, in the folder the user picked once per project (their vault):
//   Super Agent/<project>/项目首页.md                 every request synced so far, newest first, with its state
//   Super Agent/<project>/需求/<request>/总览.md       goal, modules, 接手指南 (how to try, where things are, what is open)
//                                    /模块/<n name>.md  one per module
//                                    /接口约定.md       current agreements and every change, with the reason
//                                    /消息.md           what modules (and you) told each other
//                                    /项目地图.canvas   modules as cards, "after" and agreements as lines
// The app keeps the notes up to date while the work goes on (main.js syncs after each step). It owns only the part of a note between
// the two marks below: whatever the user writes outside them (the 我的笔记 section, links, tags) is kept on every sync. In the canvas
// it owns only its own cards and lines (ids starting with sa-): cards the user moved keep their place, cards and lines the user added
// stay. Nothing outside Super Agent/<project>/ is ever written, and nothing is deleted.

const fs = require('node:fs');
const path = require('node:path');

const START = '<!-- super-agent:start（这一段由 Super Agent 自动更新，请在下面的「我的笔记」里写自己的内容） -->';
const END = '<!-- super-agent:end -->';
const STATE = { waiting: '还没开始', reviewing: '写好了，等检查', accepting: '等你验收', done: '已完成', failed: '需要你看一下' };

// A name that is safe as a file name everywhere and inside [[...]] links.
function noteName(text, fallback = '未命名') {
  const name = String(text || '').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80);
  return name || fallback;
}

const moduleNote = m => noteName(`模块 ${m.index + 1} ${m.name}`);
const quote = text => String(text || '').split('\n').map(l => '> ' + l).join('\n');
const day = at => (at ? new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ') : '');

// Put `managed` between the marks of the note at `file`, keeping everything the user wrote outside them.
function merged(file, managed, frontmatter = '') {
  const block = START + '\n' + managed.trim() + '\n' + END;
  let old = null;
  try { old = fs.readFileSync(file, 'utf8'); } catch { /* new note */ }
  if (old !== null) {
    const a = old.indexOf('<!-- super-agent:start'), b = old.indexOf(END);
    if (a >= 0 && b > a) return old.slice(0, a) + block + old.slice(b + END.length);
    return old + (old.endsWith('\n\n') ? '' : old.endsWith('\n') ? '\n' : '\n\n') + block + '\n';   // the user removed the marks: add the app's part at the end, change nothing else
  }
  return (frontmatter ? frontmatter + '\n' : '') + block + '\n\n## 我的笔记\n\n';
}

function moduleText(m, state, byFolder) {
  const lines = [`# ${m.name}`, '', m.what || '', '', `状态：**${STATE[m.state] || m.state}**　·　所属：[[总览]]`, ''];
  if (m.folder) lines.push(`代码位置：\`modules/${m.folder}/\``, '');
  const writes = (m.steps || []).filter(s => s.kind === 'write' && s.outcome === 'ok' && !s.role);
  const last = writes[writes.length - 1];
  if (last && last.summary) {
    const [did, how] = String(last.summary).split('\n怎么试：');
    lines.push('## 做了什么', '', quote(did), '');
    if (how) lines.push('## 怎么试', '', quote(how), '');
  }
  if (m.exports && m.exports.length) {
    lines.push('## 真实接口（软件从代码里读出来的）', '');
    for (const e of m.exports) lines.push(`- \`${e.signature || e.name}\` · ${e.kind} · \`${e.file}:${e.line}\``);
    lines.push('');
  }
  if (m.parts && m.parts.length) {
    lines.push('## 组成部分', '');
    for (const p of m.parts) lines.push(`- **${p.name}**：${p.what}（\`${p.file}:${p.start}-${p.end}\`）`);
    lines.push('');
  }
  const mine = (state.contracts || []).filter(c => c.owner === m.folder || (c.users || []).includes(m.folder));
  if (mine.length) {
    lines.push('## 接口约定', '');
    for (const c of mine) {
      const owner = byFolder[c.owner] ? '[[' + moduleNote(byFolder[c.owner]) + ']]' : c.owner;
      lines.push(`- [[接口约定#${noteName(c.name)}|${c.name}]]（第 ${c.version} 版，${c.owner === m.folder ? '我提供' : '我使用，由 ' + owner + ' 提供'}）`);
    }
    lines.push('');
  }
  if (m.criteria && m.criteria.length) {
    lines.push('## 验收标准', '');
    for (const c of m.criteria) lines.push(`- [${c.result === 'pass' ? 'x' : ' '}] ${c.text}`);
    lines.push('');
  }
  const open = [...(m.problems || [])];
  if (m.reason && m.state === 'failed') open.unshift(m.reason);
  if (open.length) lines.push('## 还没解决的', '', ...open.map(p => '- ' + p), '');
  const history = writes.map(s => `- ${day(s.finished_at || s.started_at)} 第 ${s.round} 轮 · ${s.provider}${s.model ? '（' + s.model + '）' : ''}`);
  if (history.length) lines.push('## 开发记录', '', ...history.slice(-15), '');
  const talk = (state.messages || []).filter(x => x.from === m.index || x.to === m.index);
  if (talk.length) {
    lines.push('## 相关消息', '');
    for (const x of talk.slice(-20)) lines.push(`- #${x.number} ${x.from_name} → ${x.to_name}${x.reply_to ? `（回复 #${x.reply_to}）` : ''}：${x.text}`);
    lines.push('');
  }
  return lines.join('\n');
}

function overviewText(title, state) {
  const lines = [`# ${title}`, '', state.goal || '', '', '## 模块', ''];
  for (const m of state.modules) lines.push(`- [[${moduleNote(m)}]] · ${STATE[m.state] || m.state}${m.folder ? ' · `modules/' + m.folder + '/`' : ''}`);
  lines.push('', '## 接手指南', '');
  lines.push(state.applied ? `- 做好的东西已经放进项目文件夹（${(state.applied_files || []).length} 个文件）。` : state.finished
    ? '- 所有模块都已做完，还没放进项目文件夹。' : '- 还在开发中，这些笔记会随着每一步自动更新。');
  lines.push('- 每个模块的代码在 `modules/<文件夹>/` 里，接入只改根目录入口和 `shared/`；模块笔记里有它的真实接口（带文件和行号）和怎么试。');
  lines.push('- 模块之间怎么对接见 [[接口约定]]，改约定要由提供方改，并通知用到它的模块；沟通记录见 [[消息]]。');
  const open = state.modules.filter(m => m.state === 'failed' || (m.problems || []).length || m.state === 'accepting');
  if (open.length) lines.push('- 还没了结的：' + open.map(m => `[[${moduleNote(m)}]]（${STATE[m.state] || m.state}）`).join('、'));
  if ((state.tweaks || []).length) {
    lines.push('', '## 交付以后改过的', '');
    for (const t of state.tweaks.slice(-20)) lines.push('- ' + (typeof t === 'string' ? t : t.text || JSON.stringify(t)));
  }
  lines.push('', '画布：`项目地图.canvas`', '');
  return lines.join('\n');
}

function contractsText(state, byFolder) {
  const lines = ['# 接口约定', '', '开工前定好的、模块之间怎么对接；只有提供它的模块能改，改了会通知用到它的模块。', ''];
  if (!(state.contracts || []).length) lines.push('（这个需求没有接口约定）');
  const name = f => (byFolder[f] ? `[[${moduleNote(byFolder[f])}]]` : f);
  for (const c of state.contracts || []) {
    lines.push(`## ${noteName(c.name)}`, '', `第 ${c.version} 版 · ${name(c.owner)} 提供 · ${(c.users || []).map(name).join('、')} 使用`, '', quote(c.text), '');
    const changes = (state.contract_history || []).filter(h => h.name === c.name);
    if (changes.length) {
      lines.push('改动记录：', '');
      for (const h of changes) lines.push(`- ${day(h.at)} 第 ${h.version} 版，${h.by} 改：${h.why || '（没写原因）'}`);
      lines.push('');
    }
  }
  return lines.join('\n');
}

function messagesText(state) {
  const lines = ['# 消息', '', '模块之间（还有你）通过中台传的话，最新的在最后。', ''];
  if (!(state.messages || []).length) lines.push('（还没有消息）');
  for (const x of state.messages || []) {
    lines.push(`- #${x.number} ${day(x.sent_at)} **${x.from_name}** → **${x.to_name}**${x.reply_to ? `（回复 #${x.reply_to}）` : ''}：${x.text}${x.read ? '' : '（未读）'}`);
  }
  return lines.join('\n');
}

// Obsidian's JSON Canvas: the app's cards and lines (ids sa-*) are redrawn, a card the user moved keeps its place, the user's own
// cards and lines stay.
function canvasText(file, base, state, byFolder) {
  let old = { nodes: [], edges: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) old = parsed;
  } catch { /* new canvas, or not one we can read: start over */ }
  const placed = new Map(old.nodes.filter(n => n && typeof n.id === 'string').map(n => [n.id, n]));
  const nodes = state.modules.map((m, i) => {
    const id = 'sa-m' + m.index, was = placed.get(id) || {};
    const at = k => (Number.isFinite(was[k]) ? was[k] : { x: (i % 3) * 460, y: Math.floor(i / 3) * 340, width: 400, height: 260 }[k]);
    const node = { id, type: 'file', file: `${base}/模块/${moduleNote(m)}.md`, x: at('x'), y: at('y'), width: at('width'), height: at('height') };
    if (m.state === 'done') node.color = '4';
    else if (m.state === 'failed') node.color = '1';
    return node;
  });
  const edges = [];
  for (const m of state.modules) {
    for (const name of m.after || []) {
      const from = state.modules.find(x => x.name === name);
      if (from) edges.push({ id: `sa-a${from.index}-${m.index}`, fromNode: 'sa-m' + from.index, toNode: 'sa-m' + m.index, toEnd: 'arrow', label: '先做' });
    }
  }
  (state.contracts || []).forEach((c, n) => {
    const owner = byFolder[c.owner];
    for (const u of c.users || []) {
      if (owner && byFolder[u]) edges.push({ id: `sa-c${n}-${byFolder[u].index}`, fromNode: 'sa-m' + owner.index, toNode: 'sa-m' + byFolder[u].index,
        toEnd: 'arrow', color: '5', label: c.name });
    }
  });
  const mine = id => typeof id === 'string' && id.startsWith('sa-');
  const keptNodes = old.nodes.filter(n => n && !mine(n.id));
  const ids = new Set([...nodes, ...keptNodes].map(n => n.id));
  const keptEdges = old.edges.filter(e => e && !mine(e.id) && ids.has(e.fromNode) && ids.has(e.toNode));
  return JSON.stringify({ ...old, nodes: [...nodes, ...keptNodes], edges: [...edges, ...keptEdges] }, null, 2) + '\n';
}

// 项目首页: every request synced so far (one line each, newest first), rebuilt from the request folders and their 总览 notes.
function homeText(projectDir, project) {
  const dir = path.join(projectDir, '需求');
  let rows = [];
  try {
    rows = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => {
      const overview = path.join(dir, d.name, '总览.md');
      let when = 0, line = '';
      try {
        when = fs.statSync(overview).mtimeMs;
        line = (/^synced: "?([^"\n]*)"?$/m.exec(fs.readFileSync(overview, 'utf8')) || [])[1] || '';
      } catch { /* not ours */ }
      return { name: d.name, when, line };
    }).filter(r => r.when);
  } catch { /* none yet */ }
  rows.sort((a, b) => b.when - a.when);
  return [`# ${project}`, '', 'Super Agent 为这个项目做过的需求（最新的在前）。每个需求一个文件夹，进去先看「总览」。', '',
    ...rows.map(r => `- [[需求/${r.name}/总览|${r.name}]]${r.line ? ' · ' + r.line : ''}`), ''].join('\n');
}

// Sync one request's notes; returns {dir, files} (files relative to dir).
function writeNotes(root, { project, title, state, now = Date.now() }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !state || !Array.isArray(state.modules)) throw new Error('同步的位置不对');
  const projectName = noteName(project, '项目');
  const name = noteName(title, '需求');
  const projectDir = path.join(root, 'Super Agent', projectName);
  const dir = path.join(projectDir, '需求', name);
  const base = `Super Agent/${projectName}/需求/${name}`;
  const byFolder = Object.fromEntries(state.modules.filter(m => m.folder).map(m => [m.folder, m]));
  const done = state.modules.filter(m => m.state === 'done').length;
  const progress = state.applied ? '已交付' : state.finished ? '已做完，待放入项目' : `进行中 ${done}/${state.modules.length}`;
  const front = ['---', 'super-agent: request', 'synced: ' + JSON.stringify(progress + ' · ' + new Date(now).toISOString().slice(0, 16).replace('T', ' ')),
    'tags: [super-agent]', '---'].join('\n');
  const notes = { '总览.md': [overviewText(title || name, state), front], '接口约定.md': [contractsText(state, byFolder)],
    '消息.md': [messagesText(state)] };
  for (const m of state.modules) {
    notes['模块/' + moduleNote(m) + '.md'] = [moduleText(m, state, byFolder),
      ['---', 'super-agent: module', 'folder: ' + JSON.stringify(m.folder || ''), 'tags: [super-agent]', '---'].join('\n')];
  }
  const write = (target, text) => {
    if (!target.startsWith(projectDir + path.sep)) throw new Error('同步的位置不对');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = target + '.super-agent-tmp';
    fs.writeFileSync(temp, text);
    fs.renameSync(temp, target);
  };
  for (const [rel, [text, frontmatter]] of Object.entries(notes)) {
    const target = path.join(dir, ...rel.split('/'));
    let out = merged(target, text, frontmatter);
    if (rel === '总览.md') out = out.replace(/^synced: .*$/m, front.split('\n')[2]);   // the header line the app owns
    write(target, out);
  }
  const canvas = path.join(dir, '项目地图.canvas');
  write(canvas, canvasText(canvas, base, state, byFolder));
  const home = path.join(projectDir, '项目首页.md');
  write(home, merged(home, homeText(projectDir, projectName), '---\nsuper-agent: project\ntags: [super-agent]\n---'));
  return { dir, files: [...Object.keys(notes), '项目地图.canvas', '../../项目首页.md'] };
}

// ---- research floors (docs/desktop-floors-research.md): one note per round in 实验日志, and the floor's handoff package in 资料室 ---
//   Super Agent/<project>/实验日志/<floor title>/第 n 轮 <title>.md   hypothesis, change, numbers against the thresholds, curves,
//                                                                   conclusion, the holes found, the options for the next round
//   Super Agent/<project>/实验日志/<floor title>/路线图.md            goal, thresholds, commands, every round in one table
//   Super Agent/<project>/资料室/<floor name>.md                       what a finished floor handed up the stairs
const num = n => (typeof n !== 'number' ? '—' : String(Number(n.toPrecision(5))));
const opText = op => (op === '<=' ? '≤' : '≥');

function writeSafe(projectDir, target, text) {
  if (!target.startsWith(projectDir + path.sep)) throw new Error('同步的位置不对');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target + '.super-agent-tmp', text);
  fs.renameSync(target + '.super-agent-tmp', target);
}

function roundText(round, state) {
  const lines = [`# 第 ${round.n} 轮：${round.title}`, '', `所属：[[路线图]]　·　${round.endedAt ? day(round.endedAt / 1000) : ''}`, '',
    '## 这一轮试什么', '', quote(round.plan.what), ''];
  const method = require('./research-method').roundText(round);
  if (method) lines.push(method, '');
  if (round.pivotDecision) lines.push('研究方向：' + round.pivotDecision, '');
  if (round.change) lines.push('## 改了什么', '', quote(round.change.summary), '');
  if (round.record) lines.push('## 实测记录', '', quote(require('./research-records').words(round.record)), '');
  if (round.verdict) {
    lines.push('## 数据（软件按门槛判的）', '', '| 指标 | 这一轮 | 门槛 | 过没过 |', '| --- | --- | --- | --- |');
    for (const t of round.verdict) lines.push(`| ${t.label} | ${num(t.value)}${t.unit ? ' ' + t.unit : ''} | ${opText(t.op)} ${num(t.target)} | ${t.value === null ? '没有数据' : t.pass ? '✓ 过了' : '✗ 没过'} |`);
    lines.push('');
  }
  if (round.coverage) {
    const words = {passed:'已测通过', below:'已测未达标', error:'运行出错', unrun:'尚未运行', missing:'材料不足'};
    lines.push('## 实验清单', '');
    for (const unit of round.coverage.rows) {
      const label = [unit.checkpoint, unit.initial, unit.mode].filter(x=>x!=null).join(' · ');
      lines.push('- '+label+' · '+words[unit.status]+' · '+unit.reason);
      for (const a of unit.history)
        lines.push('  - '+a.attempt+' · '+words[a.status]+(unit.chosen===a.attempt?'（本轮采用）':''));
    }
    lines.push('');
  }
  const curves = round.data && round.data.curves ? Object.entries(round.data.curves) : [];
  if (curves.length) {
    lines.push('## 曲线', '');
    for (const [name, pts] of curves) lines.push(`- ${name}：${num(pts[0][1])} → ${num(pts[pts.length - 1][1])}（${pts.length} 个点，到第 ${num(pts[pts.length - 1][0])} 步）`);
    lines.push('');
  }
  // 留痕（machine.js 的环境快照）：代码版本、命令、种子、训练机环境、数据集校验值、每次运行的日志和失败
  const t = round.trace;
  if (t && (t.commit || t.env || t.artifacts?.length)) {
    lines.push('## 留痕', '');
    if (t.commit) lines.push('- 代码版本：' + String(t.commit).slice(0, 12));
    if (t.commands?.train) lines.push('- 训练命令：`' + t.commands.train + '`' + (t.commands.eval ? '；评估命令：`' + t.commands.eval + '`' : ''));
    if (Number.isInteger(t.seed)) lines.push('- 随机种子：' + t.seed);
    if (t.env) lines.push('- 训练机环境：' + [t.env.python, t.env.cuda && 'CUDA ' + t.env.cuda, ...(t.env.gpu || []).slice(0, 1), t.env.key?.length && t.env.key.join('、'),
      t.env.packages && '共 ' + t.env.packages + ' 个 Python 包'].filter(Boolean).join(' · '));
    for (const d of t.datasets || []) lines.push('- 数据集 ' + d.path + '：' + (d.missing ? '训练机上找不到' : d.large ? '超过 20 GB，没算校验值' : 'SHA-256 ' + d.sha256.slice(0, 16) + '…'));
    for (const a of t.artifacts || []) {
      const errors = (round.executionErrors || []).filter(e => e.attempt === a.attempt).map(e => e.phase + (e.exit != null ? ' 退出码 ' + e.exit : ''));
      lines.push('- 运行 ' + a.attempt + (errors.length ? '（失败：' + errors.join('、') + '）' : '') + '：' + a.files.map(f => f.name + (f.missing ? ' 没取回' : f.truncated ? ' 只留末尾' : '')).join('，'));
    }
    lines.push('');
  }
  if (round.conclusion) {
    lines.push('## 结论', '', quote(round.conclusion.text), '');
    if (round.flaws && round.flaws.length) lines.push('## 被挑出的毛病', '', ...round.flaws.map(f => '- ' + f), '');
    lines.push('## 下一轮可以试', '', ...round.conclusion.options.map((o, i) => `${i + 1}. **${o.title}**${i === round.conclusion.recommended ? '（推荐）' : ''}：${o.what}`), '');
  }
  return lines.join('\n');
}

function roadmapText(state) {
  const rm = state.roadmap || { thresholds: [] };
  const lines = ['# 实验路线图', '', `目标：${rm.goal || state.goal}`, '', '## 指标门槛', '', ...rm.thresholds.map(t => `- ${t.label}（${t.key}）${opText(t.op)} ${num(t.target)}${t.unit ? ' ' + t.unit : ''}`), ''];
  if (state.protocol) {
    lines.push('## 已确认的评测协议', '');
    if (state.protocol.type==='groups') lines.push(state.protocol.groups.join('、'));
    else if (state.protocol.type === 'ml-benchmark-v1') {
      const p = state.protocol;
      lines.push('模型 ' + p.models.join('、') + ' · 数据集 ' + p.datasets.join('、') + ' · 评测种子 ' + p.evaluationSeeds.join('、'));
      if (p.trainingSeeds) lines.push('训练种子 ' + p.trainingSeeds.join('、'));
    } else {
      const p=state.protocol;
      lines.push('检查点 '+p.checkpoints.join('、')+' · 训练种子 '+p.trainingSeed+' · 评测种子 '+p.evaluationSeed,
        '每个检查点 10 对初态、D/S 各 10 条、每条 600 步。');
      for (const w of p.windows) lines.push('- '+(w.kind==='stop'?'停车':'跟踪')+' '+w.from+'～'+w.to+(w.kind==='track'?' · 目标 '+w.target+' m/s':''));
    }
    lines.push('');
  }
  if (state.cycles?.length) {
    lines.push('## 研究循环', '');
    for (const cycle of state.cycles) {
      lines.push('### 第 ' + cycle.n + ' 个大循环' + (cycle.n === 0 ? '（接手前）' : ''), '',
        cycle.rounds.length ? '轮次：' + cycle.rounds.join('、') : '等下一轮开始');
      if (cycle.best) {
        const results = rm.thresholds.filter(t => Number.isFinite(cycle.best.metrics[t.key])).map(t =>
          t.label + ' ' + num(cycle.best.metrics[t.key]) + (t.unit || '') + '（离门槛 ' + num(cycle.best.gap[t.key]) + (t.unit || '') + '）');
        lines.push('最好：第 ' + cycle.best.round + ' 轮，' + results.join('，'));
      }
      if (cycle.reason) lines.push('为什么回头：' + cycle.reason);
      if (cycle.verdict) lines.push('补单：' + cycle.verdict.question);
      if (cycle.review) {
        for (const item of cycle.review.items) lines.push('- ' + item.point + '：' + cycle.review.critic + ' ' + item.reason +
          '。' + cycle.review.planner + (item.reply === 'adopt' ? ' 采纳：' : ' 未采纳：') + item.replyReason +
          (item.choice ? '。用户选择了' + (item.choice === 'critic' ? '点评席' : '规划') + '的方案' : ''));
      }
      lines.push('');
    }
    if (rm.notes) lines.push(quote(rm.notes), '');
  }
  if (rm.train) lines.push('## 命令（你确认过的）', '', '```', rm.train, rm.eval || '', '```', '');
  const done = (state.rounds || []).filter(r => r.verdict);
  if (done.length) {
    lines.push('## 每一轮', '', '| 轮 | 试了什么 | ' + rm.thresholds.map(t => t.label).join(' | ') + ' |', '| --- | --- | ' + rm.thresholds.map(() => '---').join(' | ') + ' |');
    for (const r of done) {
      lines.push(`| [[${noteName(`第 ${r.n} 轮 ${r.title}`)}|${r.n}]] | ${r.title} | ` + r.verdict.map(t => num(t.value) + (t.pass ? ' ✓' : '')).join(' | ') + ' |');
    }
    lines.push('');
  }
  return lines.join('\n');
}

function writeExperiment(root, { project, title, round, state }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !round || !state) throw new Error('同步的位置不对');
  const projectDir = path.join(root, 'Super Agent', noteName(project, '项目'));
  const dir = path.join(projectDir, '实验日志', noteName(title, '研究'));
  const front = '---\nsuper-agent: experiment\ntags: [super-agent, 实验]\n---';
  const file = path.join(dir, noteName(`第 ${round.n} 轮 ${round.title}`) + '.md');
  writeSafe(projectDir, file, merged(file, roundText(round, state), front));
  const map = path.join(dir, '路线图.md');
  writeSafe(projectDir, map, merged(map, roadmapText(state), '---\nsuper-agent: roadmap\ntags: [super-agent, 实验]\n---'));
  return { dir, files: [path.basename(file), '路线图.md'] };
}

function writePackage(root, { project, floor, text, pkg }) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('同步的位置不对');
  const projectDir = path.join(root, 'Super Agent', noteName(project, '项目'));
  const file = path.join(projectDir, '资料室', noteName(floor, '楼层') + '.md');
  const body = [`# ${floor} 的交接包`, '', String(text || ''), '', '```json', JSON.stringify(pkg || {}, null, 1), '```', ''].join('\n');
  writeSafe(projectDir, file, merged(file, body, '---\nsuper-agent: handoff\ntags: [super-agent, 资料室]\n---'));
  return file;
}

// 深度研究: the report the 调研层 read before comparing options (deep-research.js), one note per question, overwritten.
function writeResearch(root, { project, title, text }) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('同步的位置不对');
  const projectDir = path.join(root, 'Super Agent', noteName(project, '项目'));
  const file = path.join(projectDir, '资料室', '深度研究', noteName(String(title || '').split('\n')[0].slice(0, 60), '调研') + '.md');
  writeSafe(projectDir, file, merged(file, String(text || ''), '---\nsuper-agent: deep-research\ntags: [super-agent, 资料室, 深度研究]\n---'));
  return file;
}

// 看板: where the floor stands now (which round, which step, the training's last lines), overwritten as it goes.
function writeBoard(root, { project, title, state, running = false, now = Date.now() }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !state) throw new Error('同步的位置不对');
  const projectDir = path.join(root, 'Super Agent', noteName(project, '项目'));
  const file = path.join(projectDir, '实验日志', noteName(title, '研究'), '看板.md');
  const r = (state.rounds || [])[state.rounds.length - 1];
  const steps = { change: '改配置', review: '审改动', run: '跑训练', analyze: '写结论', critique: '挑毛病', decided: '这一轮做完了', stuck: '卡住了' };
  const lines = ['# 看板', '', `更新于 ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}　·　[[路线图]]`, '',
    `- 状态：${state.status === 'done' ? '这一层做完了' : running ? '在做' : state.ask ? '等你：' + state.ask.words : '停着'}`];
  if (r) {
    lines.push(`- 第 ${r.n} 轮「${r.title}」：${steps[r.step] || r.step}`);
    if (r.run && r.step === 'run') {
      lines.push(`- 训练机：${r.run.machine}，${r.run.phase || ''}已跑 ${Math.max(1, Math.round((now - r.run.startedAt) / 60000))} 分钟${r.run.words ? '（' + r.run.words + '）' : ''}`);
      if (r.run.tail) lines.push('', '```', r.run.tail.split('\n').slice(-15).join('\n'), '```');
    }
  }
  writeSafe(projectDir, file, merged(file, lines.join('\n'), '---\nsuper-agent: board\ntags: [super-agent, 实验]\n---'));
  return file;
}


function lessonDir(root, project) {
  if (!root || !path.isAbsolute(root) || !fs.existsSync(root)) return null;
  let dir = fs.realpathSync(root);
  for (const name of ['Super Agent', noteName(project, '项目'), '经验库']) {
    dir = path.join(dir, name);
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) return null;
  }
  return dir;
}
function writeLesson(root, project, value, { retire = false, onlyMissing = false } = {}) {
  const dir = lessonDir(root, project);
  const text = lessonText(value);
  if (!dir || !text) return;
  const id = require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 20);
  const file = path.join(dir, id + '.md');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if ((stat && (onlyMissing || !stat.isFile())) || (retire && !stat)) return;
  if (fs.lstatSync(file + '.super-agent-tmp', { throwIfNoEntry: false })?.isSymbolicLink()) return;
  writeSafe(dir, file, merged(file, retire ? '这条经验已停用。' : '已验证的经验：' + text, '---\nsuper-agent: lesson\n---'));
}

function readLessons(root, project) {
  const dir = lessonDir(root, project);
  if (!dir || !fs.existsSync(dir)) return [];
  const lessons = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || !/^[a-f0-9]{20}\.md$/.test(f.name)) continue;
    const file = path.join(dir, f.name);
    if (fs.statSync(file).size > 256 * 1024) continue;
    const note = fs.readFileSync(file, 'utf8'), a = note.indexOf(START), b = note.indexOf(END, a + START.length);
    const match = a >= 0 && b > a && note.slice(a + START.length, b).trim().match(/^已验证的经验：(.+)$/u);
    if (match && !match[1].includes('〔已过时：')) lessons.push({ text: lessonText(match[1]), id: f.name.slice(0, -3) });
  }
  return lessons;
}

// The vaults Obsidian itself knows (its own obsidian.json), most recently opened first; only folders that are there. Used only as the
// folder the picker opens at, so a user who has Obsidian finds their vault at once. [] when Obsidian is not installed.
function knownVaults({ home = require('node:os').homedir(), platform = process.platform, env = process.env } = {}) {
  const base = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? (env.APPDATA || path.join(home, 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  try {
    const vaults = JSON.parse(fs.readFileSync(path.join(base, 'obsidian', 'obsidian.json'), 'utf8')).vaults || {};
    return Object.values(vaults).filter(v => v && typeof v.path === 'string' && path.isAbsolute(v.path))
      .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0)).map(v => v.path)
      .filter(p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
  } catch { return []; }
}

module.exports = { knownVaults, merged, lessonDir, writeLesson, readLessons, writeNotes, writeExperiment, writePackage, writeResearch, writeBoard, noteName, START, END };
