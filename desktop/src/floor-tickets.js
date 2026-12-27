'use strict';
const { safeInventoryPath } = require('./project-assets');
const { randomUUID } = require('node:crypto');
const { words } = require('./research-rooms');
const { conflict } = require('./research-offices');
const { SingleFlight } = require('./single-flight');
const { linksIn } = require('./source-link');
// The papers a 文献单 names travel with it as links of their own. The question is cut to a length and handed to an AI, and a link that
// was only in it got lost on the way (2026-12-25, 第二轮实测). Taken from the words as they came, before they are shortened.
function linksOf(raw) {
  const { openSource, sourceHint } = require('./literature-order');
  const given = (Array.isArray(raw.links) ? raw.links : []).filter(x => typeof x === 'string');
  return [...new Set(linksIn([...given, raw.text, raw.why].filter(x => typeof x === 'string').join('\n')).map(link => {
    try { return openSource(link).url; } catch { return sourceHint(link); }
  }).filter(link => /^https:/.test(link)))].slice(0, 8);
}
const KINDS = ['experiment', 'literature', 'data', 'check'];
const active = (t) => ['asked', 'accepted', 'running'].includes(t.status);
function publicTicket(t) {
  const { id, from, to, kind, text, why, status, decision, result, at } = t;
  return {
    id, from, to, kind, text, why, status, decision, result, at, ...(from === to ? { self: true } : {}),
    ...(t.unread?.length ? { unread: t.unread } : {}),
    ...(t.needsUser ? { needsUser: true, ...(t.needsMaterial ? { needsMaterial: true } : !t.order ? { needsDetail: true } : {}) } : {}),
  };
}
function measurement(s, r, request) {
  if (
    r.basisChanged || r.sharedResult ||
    r.step !== 'decided' ||
    !r.run?.ok ||
    (request.room && s.request !== request.room) ||
    (request.checkpoint && r.checkpoint !== request.checkpoint) ||
    (request.protocol && r.protocol?.id !== request.protocol) ||
    (request.mode && r.data?.mode !== request.mode) ||
    (request.round != null && request.round !== r.n)
  )
    return null;
  const value = r.data?.metrics?.[request.metric];
  if (
    !Number.isFinite(value) ||
    (request.precision != null && r.data?.precision?.[request.metric] !== request.precision)
  )
    return null;
  return '办公室 ' + s.request + ' 第 ' + r.n + ' 轮，' + request.metric + ' = ' + value;
}
function sharedData(f, request, research) {
  // Match a declared metric and round, with the requested precision when supplied.
  if (typeof request.metric !== 'string' || !request.metric || request.kind === 'literature') return null;
  const hits = [];
  for (const id of f.requests) {
    if (request.room && id !== request.room) continue;
    const s = research.get(id);
    for (const r of [...(s?.rounds || [])].reverse()) {
      const result = measurement({ ...s, request: id }, r, request);
      if (result) {
        hits.push(result);
        break;
      }
    }
  }
  return hits.length === 1 ? hits[0] : null;
}
// What the approving lead needs to pick a room and its approved commands: not just the office ids (2026-12-03: a baseline order
// stopped with "两间办公室仅提供了 ID"), but each office's goal, confirmed roadmap commands, protocol with its seeds, and the
// rounds it has measured, so an order the records already answer is answered from them without running again.
const clip = (v, n) => (typeof v === 'string' ? words(v, n) || undefined : undefined);
function numbers(metrics) {
  return Object.fromEntries(Object.entries(metrics || {}).filter(([k, v]) => /^[\w.\-/]{1,60}$/.test(k) && Number.isFinite(v)).slice(0, 12));
}
function officeBrief(f, id, s) {
  const meta = f.roomMeta?.[id] || {}, rm = s?.roadmap, p = s?.protocol;
  const rounds = (s?.rounds || []).filter((r) => r.run?.ok && r.data?.metrics && !r.sharedResult).slice(-3).map((r) => ({
    round: r.n,
    title: clip(r.title, 40),
    metrics: numbers(r.data.metrics),
    mode: r.data.mode == null ? undefined : clip(String(r.data.mode), 40),
    precision: r.data.precision || undefined,
    seed: Number.isFinite(r.trace?.seed) ? r.trace.seed : undefined,
    checkpoint: r.checkpoint ? clip(String(r.checkpoint), 200) : undefined,
    config: r.config ? words(JSON.stringify(r.config), 300) : undefined,
    protocol: r.protocol?.id,
    decided: r.step === 'decided',
    conclusion: r.conclusion?.text ? clip(r.conclusion.text.split(/[。！？\n]/)[0], 120) : undefined,
  }));
  const brief = {
    id,
    direction: clip(meta.direction, 40) || clip(s?.goal, 60),
    goal: clip(s?.goal, 300),
    status: s?.status,
    confirmed: s ? !!s.confirmed : undefined,
    machine: s ? !!s.machine : undefined,
    roadmap: rm ? { goal: clip(rm.goal, 200), thresholds: rm.thresholds, train: clip(rm.train, 500), eval: clip(rm.eval, 500),
      notes: clip(rm.notes, 300), checkpoint: rm.checkpoint ? clip(String(rm.checkpoint), 200) : undefined } : undefined,
    protocol: p ? { id: p.id, type: p.type, scope: p.scope, checkpoints: p.checkpoints, groups: p.groups?.slice(0, 20),
      trainingSeed: p.trainingSeed, evaluationSeed: p.evaluationSeed, steps: p.steps } : undefined,
    rounds: rounds.length ? rounds : undefined,
    delivered: clip(f.deliveries?.[id]?.text, 600),
  };
  return JSON.parse(JSON.stringify(brief));
}
// A direct answer counts only when every number in it is one the office records hold: the lead may quote them, not invent.
const NUM = /\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
function grounded(answer, records) {
  const text = words(answer, 1200);
  const said = text.match(NUM) || [];
  if (!said.length) return null;
  const known = new Set((JSON.stringify(records).match(NUM) || []).map(Number));
  return said.every((n) => known.has(Number(n))) ? text : null;
}
// The approval must be a decision the floor can act on: a status it knows and a reason. {} or null is no answer at all and goes on to
// the next lead (offices.draft check) instead of leaving the person an empty to-do (2026-12-01 review).
function ticketJson(text) {
  const raw = String(text || '').trim();
  let v;
  try { v = JSON.parse(raw); } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    try { v = m ? JSON.parse(m[0]) : undefined; } catch { v = undefined; }
  }
  if (v === undefined) throw Error('没有交回审批结果，只回了一段话');
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('审批结果是空的');
  if (!['accept', 'decline', 'unsure'].includes(v.status)) throw Error('审批结果没写接不接这张单');
  if (!words(v.reason)) throw Error('审批结果没写理由');
  return v;
}
// An experiment order says how much to run with a number: "跑 600 步", "3 次", "1e5 steps", "六百步", "1M 步", or a time budget
// ("跑 2 小时", "30 min"). A unit word alone
// ("不知道多少步，之后再说") is not an amount, and the order goes back to the lead instead of to the 执行员 (2026-12-01 review).
const AMOUNT = /(?:^|[^\d.第负\-−])((?:\d[\d,_]*(?:\.\d+)?(?:e\+?\d+)?|[零〇一二两三四五六七八九十百千万]+))\s*(?:k|m(?!in)|千|万|百万|亿)?\s*(?:个|组)?\s*(?:步|轮|个?样本|次|回合|steps?|trials?|episodes?|iterations?|epochs?|samples?|rounds?|个?小时|分钟|h\b|hrs?\b|hours?\b|min(?:utes?)?\b)/gi;
function countedRun(text) {
  const clauses = String(text || '').split(/[，。；;\n]|,(?!\d{3}\b)/);
  return clauses.some(clause => {
    if (/第\s*\d+\s*轮|上[一次轮]|之前|曾经|历史|待定|未定|未决定|不确定|不跑|不训练|不要|不执行|取消|do not|do not run|读取|查看|复用|read\b|previous|unknown|undecided/i.test(clause)) return false;
    return [...clause.matchAll(AMOUNT)].some(([, n]) =>
      /^[\d]/.test(n) ? Number(n.replace(/[,_]/g, '')) > 0 : /[一二两三四五六七八九十百千万]/.test(n));
  });
}
class FloorTickets {
  constructor(deps) {
    Object.assign(this, deps);
    this.pending = new SingleFlight();
  }
  all(folder) {
    return this.floors.data.projects[folder]?.tickets || [];
  }
  // A floor's own lookup (from === to: the survey floor checking a point itself) is its own work, not a hand-off between floors:
  // the page does not show it as a 递单 (2026-12-12 实测: 「规划方把单子递给了自己」), unless it waits for the person (money).
  view(folder, f) {
    return this.all(folder)
      .filter((t) => (t.to === f.id || t.from === f.id) && (t.from !== t.to || t.needsUser))
      .map(publicTicket);
  }
  runner(folder, f) {
    const t = this.all(folder).find((t) => t.to === f.id && t.status === 'running');
    let job;
    try {
      job = t?.runner || this.offices.job('runner');
    } catch {
      return;
    }
    const waiting = this.all(folder).find((t) => t.to === f.id && t.needsUser);
    return {
      provider: job.provider,
      model: job.model,
      status: t ? 'working' : waiting ? 'waiting' : 'idle',
      task: t?.text || waiting?.text || null,
    };
  }
  async request(folder, source, raw) {
    const from = this.floors.floorOf(folder, source);
    const kind = raw.ticketKind || raw.kind;
    let to;
    if (from && kind === 'literature' && (!raw.floor || raw.floor === from.id)) {
      const layers = this.floors.data.projects[folder].floors;
      // Prefer the nearest survey downstairs. A lone research room can ask its own runner.
      to = from.template === 'survey' ? from : layers.slice(0, layers.indexOf(from)).reverse().find(f => f.template === 'survey')
        || layers.find(f => f.template === 'survey') || from;
    } else to = this.floors.floor(folder, raw.floor);
    const text = words(raw.text),
      why = words(raw.why);
    if (
      !from ||
      (from.id === to.id && !(kind === 'literature' && ['research','survey'].includes(from.template))) ||
      !KINDS.includes(kind) ||
      !text ||
      !why ||
      !['survey', 'research', 'writing'].includes(to.template)
    )
      throw Error('递单要写清目标层、要什么、用在哪里');
    const found = sharedData(to, { ...raw, kind }, this.research());
    if (found) {
      this.receipt(folder, from, { id: 'shared-' + to.id + '-' + (raw.metric || ''), text, result: found });
      return { result: found };
    }
    const project = this.floors.data.projects[folder],
      tickets = (project.tickets ??= []);
    const scope = {};
    for (const k of ['room', 'metric', 'protocol', 'checkpoint', 'mode', 'precision', 'round']) {
      if (raw[k] == null) continue;
      const v = raw[k];
      const safeText =
        typeof v === 'string' &&
        v.length <= 240 &&
        (words(v) === v || (k === 'checkpoint' && safeInventoryPath(v)));
      if (!(safeText || Number.isFinite(v))) throw Error('请核对递单里的实验范围');
      scope[k] = v;
    }
    const existing = tickets.find(
      (t) =>
        t.source === source &&
        t.to === to.id &&
        t.kind === kind &&
        t.text === text &&
        t.why === why &&
        ['room', 'metric', 'protocol', 'checkpoint', 'mode', 'precision', 'round'].every(
          (k) => (t.scope?.[k] ?? t[k]) === scope[k],
        ),
    );
    if (existing) return publicTicket(existing);
    if ([from.id, to.id].some((id) => tickets.filter((t) => active(t) && (t.to === id || t.from === id)).length >= 3))
      throw Error('同一层已有三张单子在办，等其中一张办完再递');
    const links = kind === 'literature' ? linksOf(raw) : [];
    const t = {
      id: randomUUID(),
      from: from.id,
      to: to.id,
      source,
      scope,
      kind,
      text,
      why,
      ...(to.requests.includes(raw.room) ? { room: raw.room } : {}),
      ...(typeof raw.metric === 'string' && /^[\w.-]{1,80}$/.test(raw.metric) ? { metric: raw.metric } : {}),
      ...(links.length ? { links, ...(raw.linksOnly === true ? { linksOnly: true } : {}) } : {}),
      at: Date.now(),
      status: 'asked',
      decision: null,
      result: null,
    };
    tickets.push(t);
    this.change(folder);
    await this.prepare(folder, t, to);
    return publicTicket(t);
  }
  brief(folder, t, to) {
    const from = this.floors.floor(folder, t.from), research = to.template === 'research' ? this.research() : null;
    return {
      text: t.text,
      why: t.why,
      links: t.links,
      kind: t.kind,
      requester: from ? { floor: from.name, template: from.template, goal: clip(from.goal, 300), handoff: clip(from.handoff, 600) } : undefined,
      receiver: { floor: to.name, template: to.template, goal: clip(to.goal, 300) },
      available: to.handoff,
      below: clip(this.floors.stairs?.(folder, to.id), 1500),
      offices: to.requests.map((id) => officeBrief(to, id, research?.get(id))),
      scope: t.scope,
      room: t.room,
      metric: t.metric,
      clarification: t.clarification,
    };
  }
  change(folder) {
    this.floors.save();
    this.changed(folder);
  }
  receipt(folder, f, t) {
    const line = require('./plain-words').plainWords((t.from && t.from === t.to ? '本层补查「' : '递单「') + t.text + '」：' + (t.result || t.decision));
    if (!f.mail?.some((m) => m.key === t.id && m.text === line))
      (f.mail ??= []).push({ key: t.id, text: line, at: Date.now() });
    this.change(folder);
    this.resume?.(folder, t.source);
  }
  async prepare(folder, t, to, attempts = 2) {
    const brief = this.brief(folder, t, to), offices = brief.offices;
    // The floor looking a point up for itself: its own lead only writes the search, there is nothing to accept or decline.
    const self = t.from === to.id && t.kind === 'literature';
    // The 调研层 asking itself: what its question names is read if it opens, and never keeps the rest of the question from being looked up.
    const soft = self && to.template === 'survey';
    const links = t.links || [];
    const prompt =
      (self ? '这不是别层递来的单子，而是本层自己要补查的文献：你是本层拍板方，status 一律写 accept，只需写好检索词和查证步骤。问题里列了几处缺口时，在 JSON 里多给一个 searches，每处缺口一组英文检索词（最多 4 组，按问题里的顺序），软件会逐处查。' : '') +
      (t.kind === 'literature' ? 'sources 是必须看的那几份：读不到会照实标出来，已经读到的照样交回，不会整张作废；同时给 search，读不到时软件照它找能代替的依据。' : '') +
      (links.length ? 'links 里的论文链接软件会自己先去读，不用抄进 sources；search 写还缺的证据，或这些链接打不开时能找到同类原文的词。' : '') +
      '你是收单层的拍板方。需要的实验写清配置、步数、评测和精度；文献优先复用已有原文，否则给出两组不同的英文学术检索词（文献库基本只认英文；第二组换同义词或上位主题，放宽范围），由执行员先自己去各文献库检索，不要让用户提供文献。limit 是最多读几篇，minimum 是为回答问题至少需要的独立来源数。用户指定篇数时照办，没有指定时按证据需要决定，单篇直接对照也可以。已有合法资料也可用 [[项目或笔记库内的相对文献路径]]。执行员只做列出的步骤。用 JSON {"status":"accept|decline|unsure","reason":"理由","steps":["具体动作"],"room":"使用哪间研究办公室的已批准命令和协议，无法复用时留空","sources":["公开链接"],"search":"首选检索词","alternative":"换个角度的检索词","limit":6,"minimum":1,"paid":false,"answer":"已有记录能回答时直接写结果，否则留空"}。' +
      '文献单已给出研究对象或使用场景、但未指定数据集名称、论文标题或 DOI 时，先搜索符合条件的公开候选并核对来源，不能仅因没有名称就停下。若明确只核对指定的一份资料，保留它的名称或链接，不能拿其他资料替代。' +
      '下面 offices 是收单层每间办公室的目标、已确认的训练/评估命令、协议（含种子）和已跑出的实测记录，按这些资料选办公室和命令，不要因为只看到 ID 就停下。如果已有记录已经能回答这张单，在 answer 里直接写出结果（注明办公室、轮次、指标和数值，数值只能照抄记录），steps 写「引用已有实测记录」。真缺资料时才 unsure，并在 reason 里写清缺哪一项。现有交接和申请：' +
      JSON.stringify(brief);
    try {
      for (let i = 0; i < attempts; i++) {
        // An answer that is not JSON at all goes on to the next lead at once (offices.draft check) instead of putting the ticket in
        // front of the person; a JSON answer missing steps gets one more try below, as before.
        const result = await this.offices.draft(
          to.template === 'writing' ? 'algorithm' : 'research',
          prompt + (i ? (t.kind === 'literature' ? ' 请给出可直接搜索的英文关键词和查证步骤。找候选不需要先指定论文名。'
            : ' 请补全缺少的执行步骤、范围和交付位置。') : ''),
          folder,
          t.source,
          self ? '本层补查文献' : '审批跨层递单',
          undefined,
          { check: (text) => ticketJson(text) },
        );
        const v = ticketJson(result.text);
        t.director = result.job;
        t.decision = words(v.reason);
        if (!t.decision) continue;
        // its own lookup is never turned down by the same floor: without usable search words it falls back to the topic's words
        if (self && v.status !== 'accept') Object.assign(v, { status: 'accept', search: words(v.search) || '' });
        if (self && !(Array.isArray(v.steps) && v.steps.some((x) => words(x)))) v.steps = ['用检索词在公开论文库里查找相关原文，核对后摘出与问题有关的证据'];
        if (v.status === 'decline') {
          t.status = 'declined';
          this.receipt(folder, this.floors.floor(folder, t.from), t);
          return;
        }
        if (t.kind === 'literature' && !(Array.isArray(v.sources) && v.sources.some(s => words(s))) && v.paid !== true) {
          const steps = Array.isArray(v.steps) ? v.steps : [];
          const needsName = /数据集名称|论文标题|DOI|发布页链接|dataset name|paper title/i.test([v.reason, ...steps].join(' '));
          const exactSource = !(soft && links.length) && /https?:\/\/|\b10\.\d{4,9}\/|《[^》]+》|这(?:一)?篇|这(?:一)?份|该数据集|这个数据集|指定文献|只(?:读|用|查)(?:本地|已有)|私有数据/i.test(t.text);
          if (!exactSource && (v.status === 'accept' ? !words(v.search) : needsName)) {
            const fp = require('./field-papers');
            const queries = fp.queriesFrom(JSON.stringify([v.search, v.alternative]));
            if (!queries.length) queries.push(...require('./topic-keywords').topicQueries(
              [t.text.replace(/https?:\S+/g, ' '), brief.requester?.goal, brief.receiver.goal].join(' '), require('node:path').basename(folder)));
            if (queries.length) {
              const limit = Number.isInteger(v.limit) && v.limit >= 1 && v.limit <= 10 ? v.limit : 6;
              Object.assign(v, { status: 'accept', search: queries[0], alternative: queries[1], limit,
                steps: ['在公开论文库里查找相关候选，核对原论文或官方公开资料，并明确哪些要求还缺证据'] });
              t.decision = '按课题先检索公开论文和数据集线索';
            }
          }
        }
        if (v.status === 'unsure' && !v.steps?.length) {
          if (!i) continue;
          break;
        }
        if (
          !['accept', 'unsure'].includes(v.status) ||
          !Array.isArray(v.steps) ||
          !v.steps.length ||
          v.steps.length > 12 ||
          v.steps.some((s) => !words(s))
        )
          continue;
        const answer = t.kind !== 'literature' && v.status === 'accept' && grounded(v.answer, offices.map((x) => [x.rounds, x.protocol]));
        if (answer) {
          if (to.requests.includes(v.room)) t.room = v.room;
          t.order = { steps: [{ text: '引用已有实测记录', done: false }], sources: [] };
          this.delivered(folder, t.id, answer);
          return;
        }
        if (t.kind === 'experiment' && !countedRun(v.steps.join(' '))) continue;
        const sources = [], unresolved = [];
        for (const label of Array.isArray(v.sources) ? v.sources.slice(0, 10) : []) {
          try { sources.push(require('./literature-order').openSource(label).url); }
          catch {
            const entry = require('./literature-order').sourceHint(label);
            if (entry) unresolved.push(entry);
          }
        }
        if (
          t.kind === 'literature' &&
          !(sources.length || links.length || (words(v.search) && Number.isInteger(v.limit) && v.limit >= 1 && v.limit <= 10))
        )
          continue;
        if (to.requests.includes(v.room)) t.room = v.room;
        t.order = {
          steps: v.steps.map((s) => ({ text: words(s), done: false })),
          sources, ...(unresolved.length ? { unresolved } : {}),
          ...(soft ? { soft: true } : {}), ...(links.length ? { links, ...(t.linksOnly ? { linksOnly: true } : {}) } : {}),
          search: words(v.search), alternative: words(v.alternative),
          ...(self && Array.isArray(v.searches) && v.searches.filter(q => words(q)).length > 1 ? { searches: v.searches.map(q => words(q, 200)).filter(Boolean).slice(0, 4) } : {}),
          limit: Number.isInteger(v.limit) && v.limit >= 1 && v.limit <= 10 ? v.limit : undefined,
          ...(Number.isInteger(v.minimum) && v.minimum >= 1 && v.minimum <= v.limit ? { minimum: v.minimum } : {}),
        };
        // Between floors the floors settle it themselves, whatever the 托管 level (the person's words: 层之间自己解决): a ticket with
        // steps goes ahead as its approver recommends. Only money (a paid call, renting a training machine) waits for the person.
        if (v.paid === true || this.rental?.(folder, t, to) || /租机|租用训练机/.test(t.text)) {
          t.paid = true;
          t.needsUser = true;
          this.change(folder);
          return;
        }
        t.status = 'accepted';
        this.change(folder);
        await this.execute(folder, t);
        return;
      }
    } catch (e) {
      // The approving AI could not answer now (no AI free, out of quota…): try again a little later instead of asking the person.
      t.decision = words(e.message);
      if ((t.prepareTries = (t.prepareTries || 0) + 1) < 4) {
        t.retryAt = Date.now() + 10 * 60000;
        t.needsUser = false;
        this.change(folder);
        return;
      }
    }
    this.sendBack(folder, t);
  }
  // A ticket the receiving floor cannot do as written (it lacks a name, a version, a path the asking floor has): it goes back to
  // the floor that asked, with what is missing, and that floor fills it in and asks again. Never a question for the person.
  sendBack(folder, t, why = t.decision, next = '请补上缺的信息再递一次') {
    t.status = 'declined';
    t.needsUser = false;
    t.returned = true;
    delete t.retryAt;
    delete t.needsMaterial;
    const reason = (words(why) || '没能定出可执行的步骤').replace(/[。.；;，,\s]+$/, '');
    t.decision = (t.from === t.to ? '没查成，' : '先退回来，') + reason + '。' + next + '。';
    this.receipt(folder, this.floors.floor(folder, t.from), t);
  }
  // Tickets an earlier version put in front of the person (确认递单 / 补充说明 / 导入文献): settled between the floors now. One
  // with steps goes ahead as recommended; one without goes back to the floor that asked. A paid one still waits for the person.
  async settleWaiting(folder) {
    for (const t of this.all(folder)) {
      if (t.status !== 'asked' || !t.needsUser || t.chosen) continue;
      if (t.paid || /预算|超支|付费|租机|租用训练机/.test((t.decision || '') + t.text)) continue;
      if (t.order?.steps?.length && !t.needsMaterial) {
        t.chosen = true;
        t.needsUser = false;
        t.status = 'accepted';
        this.change(folder);
        await this.execute(folder, t);
      } else this.sendBack(folder, t);
    }
  }
  async decide(folder, { floor, ticket, approve, detail, files }) {
    const t = this.all(folder).find((t) => t.id === ticket && t.to === floor);
    if (!t) throw Object.assign(Error('找不到这张单子'), { status: 404 });
    if (!t.needsUser || t.chosen) throw conflict();
    if (typeof approve !== 'boolean') throw Object.assign(Error('请求格式不对'), { status: 400 });
    const attached = approve ? require('./floor-materials').normalizeFiles(files) : [];
    const detailWords = words(detail);
    let openLink = null;
    if (approve && detailWords) {
      try {
        openLink = require('./literature-order').openSource(detailWords).url;
      } catch { /* treat as clarification text */ }
    }
    if (approve && (t.needsMaterial || (!t.order && attached.length))) {
      const refs = [...attached.map((p) => '[[' + p + ']]'), ...(openLink ? [openLink] : [])].slice(0, 10);
      if (refs.length) {
        delete t.retryAt;
        t.order = {
          steps: t.order?.steps?.length ? t.order.steps : [{ text: '读取并摘录用户提供的本地文献', done: false }],
          sources: refs,
          minimum: require('./literature-order').requiredSources(t.order,t),
        };
        delete t.needsMaterial;
        t.chosen = true;
        t.needsUser = false;
        t.status = 'accepted';
        this.change(folder);
        await this.execute(folder, t);
        return { ok: true };
      }
      if (!detailWords) throw Error('请先导入本地文献，或写一句补充检索说明');
      delete t.retryAt;
      delete t.needsMaterial;
      t.order = null;
      t.clarification = detailWords;
      t.needsUser = false;
      this.change(folder);
      await this.prepare(folder, t, this.floors.floor(folder, floor), 1);
      if (t.status === 'declined') return { ok: true };
      return { ok: true, needsConfirmation: true, decision: t.decision };
    }
    if (approve && !t.order) {
      if (!detailWords || t.clarification) throw Error('单子还缺执行步骤，请补充所需范围和结果位置，或选择不执行');
      t.clarification = detailWords;
      t.needsUser = false;
      this.change(folder);
      await this.prepare(folder, t, this.floors.floor(folder, floor), 1);
      if (t.status === 'declined') return { ok: true };
      return { ok: true, needsConfirmation: true, decision: t.decision };
    }
    delete t.needsMaterial;
    delete t.retryAt;
    t.chosen = true;
    t.needsUser = false;
    t.status = approve ? 'accepted' : 'declined';
    this.change(folder);
    if (approve) await this.execute(folder, t);
    else {
      t.decision = '用户选择不执行';
      this.receipt(folder, this.floors.floor(folder, t.from), t);
    }
    return { ok: true };
  }
  execute(folder, t) {
    return this.pending.run(t.id, async () => {
      try {
        if (!t.order?.steps.length) throw Error('没有经拍板方确认的步骤');
        t.runner = this.offices.job('runner');
        t.status = 'running';
        this.change(folder);
        const result = await this.dispatch(folder, t);
        if (result) this.delivered(folder, t.id, result);
      } catch (e) {
        t.decision = words(e.message);
        if (t.kind === 'literature' && !e.aborted && (e.needsMaterial ||
            /开放许可|开放全文|离线时无法下载|未能从开放原文|没有找到符合单子范围的开放全文|文献单需要/.test(t.decision))) {
          // No open full text: try once more a minute later (a network blip), else the asking floor hears it and goes on with
          // what it has. The person is not asked to find papers (层之间自己解决).
          if (e.retryable && !t.autoRetried) {
            t.status = 'asked';
            t.needsUser = false;
            t.chosen = false;
            t.retryAt = Date.now() + 60000;
          } else this.sendBack(folder, t, t.decision, '可以换个检索方向，或先用手头的资料往下做');
        } else if (!t.chosen && !e.aborted && !/取消|拒绝/.test(t.decision) && /预算|超支|批准|付费|租机/.test(t.decision)) {
          t.status = 'asked';
          t.needsUser = true;
        } else if (t.kind === 'literature' && !e.aborted && t.papers?.length) {
          // the AI that reads gave out half way: what it had read by then is handed over
          this.delivered(folder, t.id, '已读 ' + t.papers.length + ' 篇，其余没读完（' + words(t.decision, 120) + '）。\n' + t.papers.map(p => p.title + ' ' + p.link + ' ' + p.result).join('\n'));
        } else {
          t.status = 'declined';
          t.needsUser = false;
          this.receipt(folder, this.floors.floor(folder, t.from), t);
        }
        this.change(folder);
      }
    });
  }
  async retryDue(folder, offline, now = Date.now()) {
    if (offline) return;
    for (const t of this.all(folder)) {
      if (t.status !== 'asked' || !t.retryAt || t.retryAt > now) continue;
      delete t.retryAt;
      if (!t.order) {   // its approver could not answer earlier: ask it again
        const to = this.floors.floor(folder, t.to);
        if (to) await this.prepare(folder, t, to);
        else this.sendBack(folder, t);
        continue;
      }
      t.autoRetried = true;
      t.status = 'accepted';
      this.change(folder);
      await this.execute(folder, t);
    }
  }
  // floorId: the floor that delivered; a 递单's work moved to another floor and delivered there is not this 递单's answer
  delivered(folder, id, result, floorId = null) {
    const t = this.all(folder).find((t) => t.id === id || (!t.inRoom && t.work === id && (!floorId || t.to === floorId)));
    if (!t || t.status === 'done' || !words(result)) return;
    t.status = 'done';
    t.needsUser = false;
    t.result = words(result);
    for (const step of t.order.steps) Object.assign(step, { done: true, result: t.result });
    this.receipt(folder, this.floors.floor(folder, t.from), t);
  }
}
module.exports = { countedRun, FloorTickets, publicTicket, sharedData, measurement, officeBrief, grounded };
