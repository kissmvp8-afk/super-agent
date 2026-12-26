'use strict';

const { randomUUID } = require('node:crypto');
const room = require('./research-rooms');
const { selectJob, seats } = require('./research-roles');
const { convene, pending, canSubstitute } = require('./planning-review');
const providers = require('./providers');
const { saysStopped, STILL_STOPPED } = require('./provider-relay');
const { GO_ON } = require('./stop-words');
const { usable } = require('./answer-repair');
const { words } = room;
const { modelFor } = providers;

// Said to the person when two leads in a row handed back something that could not be used: who, what, and what to do now.
function unusableWords(ids, purpose, why = '') {
  const names = [...new Set(ids)].map((id) => { try { return providers.provider(id).name; } catch { return id; } });
  return names.join(' 和 ') + (names.length > 1 ? ' 都' : '') + '没有按要求交回「' + purpose + '」' + (why ? '（' + why + '）' : '') +
    '，这一步先停下。如果是要求本身做不到，可以写补充说明后点「带着补充再试」；只是格式没交对的话，点「再试一次」或在「AI 助手」里换一家来拍板。';
}
function parsed(text, tag) {
  const match = String(text).match(new RegExp('<<<' + tag + '\\s*([\\s\\S]*?)\\s*' + tag + '>>>'));
  return JSON.parse(match ? match[1] : text.trim());
}
const conflict = () => Object.assign(new Error('已经选过了'), { status: 409 });
function jointPlan(plan, members) {
  if (!plan || !room.words(plan.title) || !Array.isArray(plan.stages) || !plan.stages.length || plan.stages.length > 12)
    throw Error('联合方案需要标题和一到十二个阶段');
  return {
    title: room.words(plan.title, 100),
    stages: plan.stages.map((s, i) => {
      if (!members.includes(s?.room) || !['fix', 'train', 'gate'].every((k) => room.words(s[k])))
        throw Error('阶段要指定房间、固定项、训练内容和门槛');
      const tests = s.thresholds;
      if (
        !Array.isArray(tests) ||
        !tests.length ||
        tests.length > 6 ||
        tests.some(
          (t) => !t || !/^[\w.-]{1,80}$/.test(t.key) || !['<=', '>='].includes(t.op) || !Number.isFinite(t.target),
        )
      )
        throw Error('阶段门槛需要可核对的指标、比较符和数值');
      return {
        n: i + 1,
        room: s.room,
        fix: room.words(s.fix),
        train: room.words(s.train),
        gate: room.words(s.gate),
        thresholds: tests.map(({ key, op, target }) => ({ key, op, target })),
        ...(room.words(s.implementation) ? { implementation: room.words(s.implementation) } : {}),
      };
    }),
  };
}
function amendJoint(current, base, change, rooms) {
  const next = structuredClone(current),
    other = jointPlan(change, rooms);
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function update(target, initial, after, key) {
    if (equal(initial[key], after[key])) return;
    if (!equal(target[key], initial[key]) && !equal(target[key], after[key]))
      throw Error('两条意见的阶段修改冲突，请先保留已定的选择');
    target[key] = after[key];
  }
  update(next, base, other, 'title');
  if (other.stages.length !== base.stages.length || next.stages.length !== base.stages.length)
    update(next, base, other, 'stages');
  else
    other.stages.forEach((s, i) => {
      for (const k of ['room', 'fix', 'train', 'gate', 'thresholds', 'implementation'])
        update(next.stages[i], base.stages[i], s, k);
    });
  return next;
}
function publicJoint(j) {
  if (!j) return null;
  const { id, rooms, status, why, plan, stage, review } = j;
  return { id, rooms, status, why, plan, stage, review };
}
const live = (j) => j && ['drafting', 'reviewing', 'asked', 'running'].includes(j.status);
// The floor's handoff when offices hand over together: the synthesis first (the floor above reads the opening lines), then each
// office with an equal share of what is left, so the last direction is never the one cut off.
function fairShare(texts, limit) {
  const out = texts.map((t) => String(t || ''));
  let left = limit, rest = out.length;
  const order = out.map((t, i) => i).sort((a, b) => out[a].length - out[b].length);
  for (const i of order) {
    const share = Math.floor(left / rest);
    if (out[i].length > share) out[i] = out[i].slice(0, Math.max(0, share - 1)) + '…';
    left -= out[i].length;
    rest -= 1;
  }
  return out;
}
// What the floor above reads first (its 240/600-character summaries included): whether the critic agreed, and when it did not,
// its objections before the drafted claims, so a disputed recommendation never reaches the writing floor alone.
function synthesisText(s, sections, limit = 4000) {
  const lines = [];
  if (s) {
    const r = s.review;
    const disputed = r?.agree === false;
    const issues = disputed ? (r.issues.length ? r.issues : ['点评不认可这份综合，但没有写出具体理由']) : [];
    lines.push(disputed ? '跨方向综合（点评有异议，下面的推荐待验证）：点评异议：' + issues.join('；').slice(0, 200)
      : '跨方向综合（' + (r?.agree === true ? '点评已核对' : '未经点评核对') + '）：' + s.summary);
    if (disputed) lines.push('起草结论：' + s.summary);
    lines.push((disputed ? '推荐组合（有异议）：' : '推荐组合：') + s.combination);
    for (const x of s.interactions) lines.push('共同影响' + (x.rooms.length ? '（' + x.rooms.join('×') + '）' : '') + '：' + x.effect);
    if (s.conflicts.length) lines.push('冲突和取舍：' + s.conflicts.join('；'));
    if (s.untested.length) lines.push('还没验证：' + s.untested.join('；'));
  }
  const head = lines.join('\n').slice(0, Math.floor(limit * 0.4));
  const sep = '\n';
  const budget = limit - head.length - (head ? sep.length : 0) - sep.length * Math.max(0, sections.length - 1);
  const body = fairShare(sections, Math.max(0, budget)).join(sep);
  return head ? head + sep + body : body;
}
// The floor's package has a fixed size (floors.js). Detail that does not fit stays in each office's own ledger (its research record,
// named by request), so a long project still hands over: dead ends are cut from the oldest, and the count of the rest is kept.
function fitPackage(pkg, limit) {
  const size = (x) => JSON.stringify(x).length;
  if (size(pkg) <= limit) return pkg;
  const out = structuredClone(pkg);
  for (const keep of [20, 10, 5, 2, 0]) {
    for (const d of out.directions || []) {
      if (!Array.isArray(d?.deadEnds) || d.deadEnds.length <= keep) continue;
      d.moreDeadEnds = (d.moreDeadEnds || 0) + d.deadEnds.length - keep;
      d.deadEnds = keep ? d.deadEnds.slice(-keep) : [];
    }
    if (size(out) <= limit) return out;
  }
  for (const d of out.directions || []) if (d?.best?.conclusion) d.best.conclusion = String(d.best.conclusion).slice(0, 300);
  if (size(out) <= limit) return out;
  // Still too large (many directions, many metrics): each direction becomes a reference to its ledger, best round and goal.
  const ref = (d) => ({ request: d.request, ledger: d.request + (d.best?.n != null ? '#' + d.best.n : ''), goal: words(d.goal, 120),
    ...(d.best ? { best: { n: d.best.n, title: words(d.best.title, 60) } } : {}), rounds: d.rounds, moreDeadEnds: (d.moreDeadEnds || 0) + (d.deadEnds?.length || 0) });
  out.directions = (out.directions || []).map(ref);
  if (size(out) <= limit) return out;
  out.directions = out.directions.map((d) => ({ request: d.request, ledger: d.ledger }));
  if (out.synthesis && size(out) > limit) out.synthesis = { summary: out.synthesis.summary, combination: out.synthesis.combination, review: out.synthesis.review, by: out.synthesis.by };
  return out;
}
// What a round's numbers say against the thresholds (numbers: met, missed, unclear), apart from whether the round counts as
// evidence the way the research floor itself counts it (accepted): a complete measurement of the confirmed protocol
// (research-cycles comparable) that no expert sent back. A run taken over from before the app came in is marked passed:false
// only so that training continues from it (takeover.js), so neither field reads that flag.
function numbers(r, thresholds) {
  if (!thresholds?.length) return 'unclear';
  const values = thresholds.map((t) => r.data?.metrics?.[t.key]);
  if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return 'unclear';
  return thresholds.every((t, i) => (t.op === '<=' ? values[i] <= t.target : values[i] >= t.target)) ? 'met' : 'missed';
}
function verdictOf(r, thresholds, protocol) {
  const n = numbers(r, thresholds);
  const complete = !protocol || require('./research-cycles').covered(r, protocol);
  const returned = Boolean(r.expertProblems?.length || r.critique?.verdict === 'changes');
  // the engine's own rule (research.js _analyze): with a protocol, every planned case has to pass, not only the summary number
  const caseMissed = protocol && complete && r.coverage?.planned > 0 && r.coverage.counts?.passed < r.coverage.planned;
  const accepted = returned ? 'returned' : !complete || (r.comparison && r.comparison.result !== 'confirmed') ? 'incomplete' : caseMissed ? 'missed' : n;
  return { numbers: n, accepted, ...(protocol ? { protocol: complete ? 'complete' : 'incomplete', ...(r.coverage?.planned ? { cases: r.coverage.counts?.passed + '/' + r.coverage.planned } : {}) } : {}),
    ...(n === 'unclear' ? { summaryMissing: true } : {}),
    ...(r.critique?.verdict === 'changes' ? { review: r.critique.problems.slice(0, 3).map(x => words(x, 160)) } : {}),
    ...(r.expertProblems?.length ? { expert: r.expertProblems.slice(0, 3).map((x) => words(typeof x === 'string' ? x : x?.text || x?.problem || JSON.stringify(x), 160)) } : {}) };
}
// The evidence one synthesis reads: each office's short handoff, its best and latest rounds with the settings they changed (ledger
// names where the full record is), the joint stages' conditions and results (the latest three in full, older ones as one line), the
// latest letters. Bounded whatever the floor's age, so the lead's context does not grow with history.
function synthesisInput(f, deliveries, get = () => null) {
  const ids = f.requests.filter((id) => deliveries[id]);
  const roundRow = (id, r, thresholds, protocol) => {
    // every declared shared setting is kept (the roadmap bounds them); the office's own ones fill up to 12, the rest are counted
    const shared = (r.change?.keys || []).map((c) => ({ ...c, shared: true })), own = r.change?.own || [];
    const room = Math.max(0, 12 - shared.length), trimmed = Math.max(0, own.length - room);
    const read = [...shared, ...own.slice(0, room)]
      .map(({ key, path, file, fileId, old, value, shared, unverified }) => ({ key: path || key, ...(file ? { file } : {}), ...(fileId ? { fileId } : {}), old, value, ...(shared ? { shared: true } : {}), ...(unverified ? { unverified: true } : {}) }));
    const more = (r.change?.more || 0) + trimmed;
    const unread = r.change?.unreadable?.length || read.some((c) => c.unverified) || (!read.length && !r.imported);
    return {
      ledger: id + '#' + r.n, n: r.n, title: words(r.title, 60),
      ...(r.imported ? { source: 'takeover', files: (r.sources || []).slice(0, 4).map((x) => words(String(x), 80)) } : {}),
      changes: read,
      // the change as reported (redacted); a change the app could not read back from the files is marked for checking
      changeNote: words(r.change?.summary, 200), ...(unread ? { valuesUnverified: true } : {}), ...(more ? { moreChanges: more } : {}),
      metrics: r.data?.metrics || {}, ...verdictOf(r, thresholds, protocol), ...(r.joint ? { joint: r.joint.stage } : {}),
    };
  };
  const offices = ids.map((id) => {
    const s = get(id);
    const done = (s?.rounds || []).filter((r) => r.step === 'decided' && r.data && !r.sharedResult);
    const best = deliveries[id].pkg?.best?.n;
    const pick = [...new Set([...done.filter((r) => r.n === best), ...done.slice(-5)])].sort((a, b) => a.n - b.n);
    const thresholds = s?.roadmap?.thresholds || deliveries[id].pkg?.thresholds || [];
    const protocol = s?.protocol || null;
    const verdicts = done.map((r) => verdictOf(r, thresholds, protocol));
    const count = (k, v) => verdicts.filter((x) => x[k] === v).length;
    return {
      room: id, direction: f.roomMeta?.[id]?.direction || id, goal: words(s?.roadmap?.goal || deliveries[id].pkg?.goal, 200),
      thresholds, ...(protocol ? { protocol: protocol.id } : {}), handoff: words(deliveries[id].text, 1200),
      rounds: pick.map((r) => roundRow(id, r, thresholds, protocol)),
      // accepted: rounds the floor itself counts (complete protocol, not sent back); numbers: what the values alone say
      acceptedMet: count('accepted', 'met'), acceptedMissed: count('accepted', 'missed'),
      notAccepted: verdicts.filter((x) => ['incomplete', 'returned', 'unclear'].includes(x.accepted)).length,
      numbersMet: count('numbers', 'met'), totalRounds: done.length,
    };
  });
  const all = [...(f.jointHistory || []), f.joint].filter((j) => j?.plan || j?.results?.length);
  const full = (j) => ({
    title: words(j.plan?.title, 100), status: j.status,
    stages: (j.plan?.stages || []).map((s) => ({ n: s.n, room: s.room, fix: words(s.fix, 160), train: words(s.train, 160), thresholds: s.thresholds })),
    results: (j.results || []).map((r) => ({ stage: r.stage, room: r.room, ledger: r.room + '#' + r.round, metrics: r.metrics, passed: r.passed })),
  });
  const joints = {
    recent: all.slice(-3).map(full),
    older: all.slice(0, -3).slice(-10).map((j) => ({ title: words(j.plan?.title, 60), status: j.status,
      passed: (j.results || []).filter((r) => r.passed).length, failedStages: (j.results || []).filter((r) => !r.passed).map((r) => r.stage) })),
  };
  const letters = (f.talk || []).filter((m) => m.kind !== 'result').slice(-20).map((m) => ({ ...room.talkView(m), text: words(m.text, 200) }));
  return JSON.stringify({ offices, joints, letters });
}
class ResearchOffices {
  constructor(deps) {
    Object.assign(this, deps);
  }
  // who gives a second opinion on this one's work, by the same sharing out (fair-share.js)
  seat(job, agents = this.agents) {
    return seats(job, { ...this, agents, quotas: this.quotas?.() || {}, work: this.work?.() || null });
  }
  // who would take this seat now, only to be shown (nothing recorded)
  peek(kind, exclude = [], task = null, size = null) {
    return selectJob(kind, { ...this, cells: this.grades?.(), quotas: this.quotas?.() || {}, work: this.work?.() || null, exclude, task, size });
  }
  // size: how hard this one task is (research-roles.js); left out, it is hard
  job(kind, exclude = [], task = null, size = null) {
    const job = this.peek(kind, exclude, task, size);
    // the quota view of this seat next to the real choice (quota-value.js); recorded only
    const level = job.level || 'hard', mode = ['runner', 'execution', 'coder'].includes(kind) ? 'write' : 'plan';
    try {
      this.shadow?.('research:' + kind, job, (this.agents?.() || []).map((a) => a.id).filter((id) => !exclude.includes(id))
        .map((provider) => ({ provider, model: provider === job.provider ? job.model : modelFor(provider, level), mode })), { task: { role: kind, level } });
    } catch { /* never stops the work */ }
    return job;
  }
  roundJob(author, step, size = null) {
    if (step === 'review' || step === 'critique') {
      if (!author) throw Error('缺少本轮负责人的记录，无法安排独立复核');
      const seat = this.seat({ provider: author });
      if (seat.selfReview) throw Error('请再连接一家有额度的 AI，才能独立复核这一轮');
      return { checker: seat.critic, model: modelFor(seat.critic, 'hard'), level: 'hard' };
    }
    const job = this.job(step === 'change' ? 'coder' : 'research', [], step, size);
    return { maker: job.provider, model: job.model, level: job.level, substitution: job.substitution, ...(job.reason ? { reason: job.reason } : {}) };
  }
  grade(folder, id, kind, job, outcome = 'unknown') {
    const cell = this.grades?.();
    if (!cell?.available || !job?.provider) return;
    const role = kind === 'chapter' || kind === 'draft' ? 'write' : kind === 'execution' ? 'do' : kind.endsWith('-review') ? 'review' : 'plan';
    const { provider, model, effort } = job;
    cell.observe(
      folder,
      id,
      [
        {
          folder: role === 'review' ? [kind, provider, model || 'default'].join('/') : kind,
          score_kind: kind,
          difficulty: role === 'write' ? job.level || 'normal' : role === 'do' ? 'normal' : role === 'plan' ? job.level || 'hard' : 'hard',
          performance: [
            {
              provider,
              model,
              ...(effort ? { effort } : {}),
              role,
              version: 1,
              first: role === 'do' || role === 'write' ? outcome : 'unknown',
              accepted: role === 'plan' ? outcome : 'unknown',
            },
          ],
        },
      ],
      () => kind,
    );
  }
  async runJob(job, prompt, folder, request, purpose, signal, step = 'plan') {
    const stage = step === 'plan' ? 'plan' : step === 'read' ? 'read' : step === 'review' ? 'review' : step === 'check' ? 'check' : undefined;
    const result = await this.runAI(job.provider, prompt, {
      model: job.model,
      ...(['light', 'normal', 'hard'].includes(job.level) ? { level: job.level } : {}),
      ...(job.effort ? { effort: job.effort } : {}),
      mode: 'plan',
      ...(step === 'algorithm' ? {} : { web: true }),   // 读资料、判断、补查、复核都可能要上网核对
      ...(stage ? { stage } : {}),
      secret: this.secretOf(job.provider),
      signal,
      activity: { folder, request, step, name: purpose },
      purpose,
    });
    return { text: typeof result === 'string' ? result : result?.output || result?.tail || '',
      model: result && Object.hasOwn(result, 'actualModel') ? result.actualModel : result && Object.hasOwn(result, 'model') ? result.model : job.model };
  }
  async call(...args) {
    return (await this.runJob(...args)).text;
  }
  // skip: leads already out for this question. failed: the leads whose service could not answer (out of quota, broken, no answer), as
  // against one that answered with something unusable (draft below): only the first kind is kept out of the review panel.
  async withLead(kind, invoke, first = this.job(kind), skip = [], size = null) {
    try {
      return { job: first, result: await invoke(first), failed: [] };
    } catch (e) {
      if (!canSubstitute(e)) throw e;
      const next = this.job(kind, [...new Set([...skip, first.provider])], null, size);
      return { job: next, result: await invoke(next), failed: [first.provider] };
    }
  }
  // check(text) throws when the answer cannot be used (no marked JSON, a chat reply instead of the order, missing fields). Then the
  // next lead who can take this seat gets the same question once, with what was wrong (2026-12-01: Claude twice answered the 执行单
  // with a chat line and the whole floor stopped on "Unexpected token … is not valid JSON"). Only when that one cannot either does the
  // person hear about it, in plain words. Every lead already out (an unusable answer or a service that could not answer) stays out, so
  // the question never goes back to one that failed while another is free. exclude: leads not to ask first.
  // A lead that only answered badly is still a good reviewer: the job handed on carries answerRelay, not a substitution, so the panel
  // keeps the first lead as an independent critic.
  // size: a simple task ('light', 'normal') is asked of a cheaper model first; when its answer cannot be used, a strong one does it.
  async draft(kind, prompt, folder, request, purpose, signal, { exclude = [], check = null, size = null } = {}) {
    // Algorithm and code orders are the 算法 seat (Claude by default), apart from the research plan.
    const step = kind === 'algorithm' ? 'algorithm' : 'plan';
    const down = new Set();   // services that could not answer
    const lead = (skip) => {
      try { return this.job(kind, skip, null, size); } catch (e) { if (!skip.length) throw e; return this.job(kind, [...down], null, size); }
    };
    const ask = async (skip, extra = '') => {
      const { job, result, failed } = await this.withLead(kind, j => this.runJob(j, prompt + extra, folder, request, purpose, signal, step), lead(skip), skip, size);
      for (const id of failed) down.add(id);
      return { job: { ...job, model: result.model }, text: result.text };
    };
    const out = await ask([...exclude]);
    if (!check) return out;
    try {
      check(out.text);
      return out;
    } catch (e) {
      signal?.throwIfAborted?.();
      const why = room.words(e.message).slice(0, 120);
      const paused = saysStopped(out.text);   // told once more that the person went on; another AI would read the same words the same way
      size = null;
      const again = await ask([...new Set([...exclude, ...down, ...(paused ? [] : [out.job.provider])])], paused ? '\n\n' + GO_ON : '\n上一位的回答没法用（' + why + '）。请严格按上面要求的格式，只交回结果。');
      try {   // the last answer there is: what is wrong in it is put right by the one who wrote it, before the person hears of it
        again.text = (await usable(again.text, check, async words => (await this.runJob(again.job, words, folder, request, purpose, signal, step)).text,
          { signal, task: prompt })).text;
      } catch (e2) {
        if (e2?.aborted || signal?.aborted) throw e2;
        if (paused && saysStopped(again.text)) throw Object.assign(Error(STILL_STOPPED), { unusableAnswer: true });
        throw Object.assign(Error(unusableWords([out.job.provider, again.job.provider], purpose, room.words(e2.message).slice(0, 80))), { unusableAnswer: true });
      }
      const { substitution, ...job } = again.job;
      const serviceDown = substitution && down.has(substitution.expected);
      return { job: { ...job, ...(serviceDown ? { substitution } : {}), answerRelay: { from: out.job.provider, why } }, text: again.text, relayedFrom: out.job.provider };
    }
  }
  panel(job, folder) {
    const connected = (named) => this.agents(named).filter((a) => a.id !== job.substitution?.expected);
    const pick = this.seat(job, connected);
    if (pick.selfReview) this.single?.(folder);
    return {
      ...pick,
      substitution: job.substitution,
      replacement: (failed) => {
        const agents = (named) => connected(named).filter((a) => a.id !== failed);
        const other = this.seat(job, agents);
        if (other.selfReview) this.single?.(folder);
        return other;
      },
    };
  }
  async preview(goal, folder) {
    const plan = require('./research-topic').topicPlan(goal);
    if (!this.agents().length) return plan;
    const { text, job } = await this.draft(
      'research',
      '只做科研方向设计。同一实验目的无需分房。分方向的依据是能独立验证的假设，不拆楼层。请给出 JSON {"directions":[{"direction":"短名","goal":"本房目标","shared":["配置键"],"affects":[{"room":"另一方向的短名","why":"理由"}]}]}。目标：' +
        goal,
      folder,
      null,
      '提出研究方向',
      undefined,
      { check: (t) => room.directions(parsed(t, 'DIRECTIONS_JSON').directions) },
    );
    const rows = room.directions(parsed(text, 'DIRECTIONS_JSON').directions);
    const offer = { ...plan, directions: rows, planner: job };
    (this.previews ??= new Map()).set(plan.goal, offer);
    if (this.previews.size > 32) this.previews.delete(this.previews.keys().next().value);
    return offer;
  }
  change(folder, f) {
    this.floors.save();
    this.changed(folder, f);
  }
  async designStages(folder, plan, original) {
    for (const s of plan.stages) {
      const prior = original?.stages.find((p) => p.n === s.n && p.room === s.room);
      if (prior?.designer && ['fix', 'train', 'implementation'].every((k) => prior[k] === s[k])) {
        s.designer = prior.designer;
        continue;
      }
      delete s.designer;
      if (
        !s.implementation &&
        !/奖励函数|网络结构|训练算法|架构|reward function|network architecture|algorithm/i.test(s.train)
      )
        continue;
      const design = await this.draft(
        'algorithm',
        '你负责算法和代码设计。只给本阶段可执行的实现要求，不改科研门槛。' + JSON.stringify(s),
        folder,
        s.room,
        '确定算法实现',
        undefined,
        { check: (t) => { if (!room.words(t)) throw Error('没有给出实现要求'); } },
      );
      s.implementation = room.words(design.text);
      if (!s.implementation) throw Error('算法拍板方还没有给出可执行的实现要求');
      s.designer = design.job;
    }
    return plan;
  }
  async propose(folder, f, rooms, why) {
    rooms = [...new Set(rooms)];
    if (f.template !== 'research' || rooms.length < 2 || rooms.some((id) => !f.requests.includes(id)))
      throw Error('请选择同一研究层里的两间以上办公室');
    if (live(f.joint)) return publicJoint(f.joint);
    if (f.joint) (f.jointHistory ??= []).push(f.joint);
    const j = (f.joint = {
      id: randomUUID(),
      rooms,
      status: 'drafting',
      why: room.words(why),
      plan: null,
      stage: null,
      review: null,
    });
    this.change(folder, f);
    try {
      const context = JSON.stringify({
        why: j.why,
        rooms: rooms.map((id) => {
          const s = this.research().get(id);
          return {
            id,
            ...f.roomMeta?.[id],
            roadmap: s?.roadmap,
            results: s?.rounds.slice(-3).map((r) => ({ metrics: r.data?.metrics, conclusion: r.conclusion?.text })),
          };
        }),
        messages: f.talk
          ?.filter((m) => rooms.includes(m.from))
          .slice(-20)
          .map(room.talkView),
      });
      const instruction =
        '安排各研究方向的联合实验。每阶段固定什么、训练什么、在哪个房间跑、量化过关门槛。需要更改算法或代码的部分放在 implementation 中，交给算法规划。只给 JSON {title,stages:[{fix,train,room,gate,thresholds:[{key,op:"<= 或 >=",target:数值}],implementation?}]}。\n';
      const { job, text } = await this.draft('research', instruction + context, folder, rooms[0], '联合研究方案', undefined,
        { check: (t) => jointPlan(parsed(t, 'JOINT_JSON'), rooms) });
      const plan = await this.designStages(folder, jointPlan(parsed(text, 'JOINT_JSON'), rooms));
      j.lead = job;
      j.basePlan = plan;
      const panel = this.panel(job, folder);
      j.status = 'reviewing';
      this.change(folder, f);
      const checked = (p) => {
        try {
          jointPlan(p, rooms);
          return true;
        } catch {
          return false;
        }
      };
      const res = await convene({
        planner: job.provider,
        ...panel,
        substitution: job.substitution,
        proposal: plan,
        context,
        validate: checked,
        run: (provider, prompt, step) =>
          this.call(
            provider === job.provider ? job : { provider, model: modelFor(provider, 'hard') },
            prompt,
            folder,
            rooms[0],
            '联合方案会审',
            undefined, step,
          ),
        apply: (current, p) => amendJoint(current, plan, p, rooms),
        projectAlternative: (_, p) => jointPlan(p, rooms),
        arbitrate: ['easy', 'full'].includes(this.settings?.handsOff),
      });
      j.plan = await this.designStages(folder, structuredClone(res.proposal), plan);
      j.review = res.review;
      j.amendments = {};
      for (const [id, alternative] of Object.entries(res.changes)) {
        j.amendments[id] = await this.designStages(folder, jointPlan(alternative, rooms), plan);
      }
      const noDisputes = !(j.review?.items || []).some(pending);
      const hasPaid = Boolean(this.paidRooms?.(folder, j.rooms));
      if (this.settings?.handsOff === 'full' && noDisputes && !hasPaid) {
        j.status = 'running';
        j.stage = 1;
        j.autoApproved = true;
        this.change(folder, f);
        this.wake(j.rooms);
        return publicJoint(j);
      }
      j.status = 'asked';
    } catch (e) {
      j.status = 'stopped';
      j.error = room.words(e.message);
      this.change(folder, f);
      throw e;
    }
    this.change(folder, f);
    return publicJoint(j);
  }
  reviewChoice(folder, request, item, side) {
    const f = this.floors.floorOf(folder, request),
      j = f?.joint;
    const row = j?.review?.items.find((x) => x.id === item);
    if (!row) return false;
    if (!pending(row) || j.status !== 'asked') throw conflict();
    if (side === 'critic') {
      const alternative = j.amendments[row.id];
      j.plan = amendJoint(j.plan, j.basePlan, alternative, j.rooms);
      for (const s of j.plan.stages) {
        const signed = alternative.stages.find(
          (a) => a.n === s.n && a.room === s.room && a.implementation === s.implementation,
        );
        if (signed?.designer) s.designer = signed.designer;
      }
    }
    row.choice = side;
    this.change(folder, f);
    return true;
  }
  decide(folder, { floor, joint, approve }) {
    const f = this.floors.floor(folder, floor),
      j = f.joint;
    if (j?.id !== joint || j.status !== 'asked') throw conflict();
    if (typeof approve !== 'boolean' || j.review.items.some(pending)) throw Error('请先处理会审的分歧');
    this.grade(folder, j.id, 'research', j.lead, approve ? 'success' : 'failure');
    j.status = approve ? 'running' : 'declined';
    j.stage = approve ? 1 : null;
    this.change(folder, f);
    if (approve) this.wake(j.rooms);
    return { ok: true };
  }
  stop(folder, { floor, joint }) {
    const f = this.floors.floor(folder, floor),
      j = f.joint;
    if (j?.id !== joint || j.status !== 'running') throw conflict();
    j.status = 'stopped';
    j.stage = null;
    this.change(folder, f);
    for (const id of j.rooms) {
      const s = this.research().get(id),
        r = s?.rounds.at(-1);
      if (r?.joint?.id === j.id && r.step !== 'decided') this.research().stop(id);
    }
    this.wake(j.rooms);
    return { ok: true };
  }
  wake(ids) {
    for (const id of ids) {
      const engine = this.research();
      engine.resume(id, () => {
        const state = engine.get(id);
        return state?.confirmed && state.status !== 'done';
      });
    }
  }
  receive(state) {
    const f = this.floors.floorOf(state.folder, state.request);
    if (!f?.joint) return false;
    let changed = false;
    const current = state.rounds.at(-1);
    if (
      current?.joint?.id === f.joint.id &&
      f.joint.status === 'stopped' &&
      !['decided', 'joint-stopped'].includes(current.step)
    ) {
      current.step = 'joint-stopped';
      state.ask = null;
      changed = true;
    }
    if (state.status === 'done' || (current && !['decided', 'joint-stopped'].includes(current.step))) return changed;
    for (const j of [...(f.jointHistory || []), f.joint].filter((j) => j.rooms.includes(state.request))) {
      for (const a of j.results || []) {
        if (a.room === state.request || state.rounds.some((r) => r.joint?.id === j.id && r.joint.stage === a.stage))
          continue;
        const n = (state.rounds.at(-1)?.n ?? -1) + 1,
          thresholds = state.roadmap?.thresholds || [];
        state.rounds.push({
          n,
          step: 'decided',
          title: j.plan.title + ' · 第 ' + a.stage + ' 阶段',
          joint: { id: j.id, stage: a.stage, source: a.room, round: a.round },
          sharedResult: true,
          plan: { title: j.plan.title, what: j.plan.stages[a.stage - 1].train },
          data: { metrics: a.metrics, curves: a.curves || {} },
          verdict: require('./research').judge(thresholds, a.metrics),
          passed: false,
          endedAt: a.at,
          conclusion: { text: '取自联合方案 ' + j.plan.title + ' 的第 ' + a.stage + ' 阶段', options: [] },
          next: { title: '继续本房方向', what: '沿用联合实验验证过的结果，继续本房的研究目标。' },
        });
        changed = true;
      }
      if (['stopped', 'done'].includes(j.status) && !state.resumedJoints?.includes(j.id) && j.results?.length) {
        const opt = state.roadmap?.optimization;
        const target = state.roadmap?.thresholds?.[0]
          || (opt?.key ? { key: opt.key, op: opt.direction === 'down' || opt.direction === 'min' ? '<=' : '>=' } : null);
        const ranked = target ? j.results
          .filter((r) => r.checkpoint && r.machine === state.machine && Number.isFinite(r.metrics[target.key]))
          .sort((a, b) => (String(target.op || '').includes('<') ? 1 : -1) * (a.metrics[target.key] - b.metrics[target.key])) : [];
        if (ranked.length) {
          const a = ranked[0];
          state.jointBase = {
            machine: a.machine,
            sourceFolder: a.folder,
            checkpoint: a.checkpoint,
            config: a.config,
            stage: a.stage,
            id: j.id,
          };
          if (!state.roadmap.train.includes('{checkpoint}')) {
            state.cycleCommandNeeded = true;
            state.confirmed = false;
            state.roadmap.notes = '联合实验的最佳检查点已记录，请确认用 {checkpoint} 接着训练。';
          }
        }
        (state.resumedJoints ??= []).push(j.id);
        changed = true;
      }
    }
    return changed;
  }
  // Let an already running ordinary round finish. The next boundary is owned by its joint stage.
  next(state, normal) {
    const f = this.floors.floorOf(state.folder, state.request),
      j = f?.joint;
    if (
      !j ||
      j.status !== 'running' ||
      !j.rooms.includes(state.request) ||
      !state.confirmed ||
      state.pivot?.status === 'asked'
    )
      return normal;
    const r = state.rounds.at(-1),
      stage = j.plan.stages[j.stage - 1];
    if (r && r.step !== 'decided') return normal;
    if (
      stage.room === state.request &&
      j.rooms.some((id) => {
        if (id === state.request) return false;
        const peer = this.research().get(id)?.rounds.at(-1);
        return peer?.run?.job && !peer.run.job.ended;
      })
    )
      return { kind: 'joint-wait' };
    if (stage.room !== state.request) return { kind: 'joint-wait' };
    return {
      kind: 'begin',
      n: (r?.n ?? -1) + 1,
      auto: false,
      joint: { id: j.id, stage: j.stage },
      plan: {
        title: j.plan.title + ' · 第 ' + j.stage + ' 阶段',
        what: [stage.fix, stage.train, stage.implementation, stage.gate].filter(Boolean).join('\n'),
      },
    };
  }
  async decided(state, r, best) {
    const f = this.floors.floorOf(state.folder, state.request);
    if (!f) return;
    const proposal = room.record(f, state, r, best);
    const j = f.joint;
    if (r.joint && j?.id === r.joint.id && j.status === 'running' && j.stage === r.joint.stage) {
      const stage = j.plan.stages[j.stage - 1],
        metrics = r.data.metrics;
      const passed = stage.thresholds.every(
        (t) =>
          Number.isFinite(metrics[t.key]) && (t.op === '<=' ? metrics[t.key] <= t.target : metrics[t.key] >= t.target),
      );
      (j.results ??= []).push({
        stage: j.stage,
        room: state.request,
        round: r.n,
        metrics,
        curves: r.data.curves,
        at: r.endedAt,
        passed,
        checkpoint: r.checkpoint,
        config: r.config,
        machine: state.machine,
        folder: r.run?.job?.folder,
      });
      for (const id of j.rooms.filter((id) => id !== state.request))
        room.send(
          f,
          state.request,
          id,
          r.n,
          'result',
          '联合方案第 ' + j.stage + ' 阶段：' + JSON.stringify(metrics) + (passed ? '，已过关' : '，未过关'),
        );
      if (!passed || j.stage === j.plan.stages.length) {
        j.status = passed ? 'done' : 'stopped';
        j.stage = null;
      } else j.stage++;
      this.change(state.folder, f);
      this.wake(j.rooms);
    }
    this.change(state.folder, f);
    if (j?.status === 'running' && !r.joint) this.wake([j.plan.stages[j.stage - 1].room]);
    if (proposal && !live(j)) await this.propose(state.folder, f, proposal.rooms, proposal.why);
  }
  // 综合室 (2026-12-01): when every office on a research floor has delivered, the research lead reads synthesisInput (never the
  // offices' whole histories) and writes what the directions do together; the critic checks it once. signal: the person stopped
  // the floor, so no further call starts. The critic's view is kept as advice next to the text, never scored as a user's acceptance.
  async synthesize(folder, f, input, critic = () => null, signal) {
    const first = f.requests[0];
    const prompt = '你是研究层的综合室。下面是各研究方向办公室的交接结论、各轮改过的配置（changes 是从配置文件读出的值；valuesUnverified 表示只有改动说明、数值待核）、指标和判定（numbers 只看数值是否过线；accepted 是研究层认可的结论：met 达标、missed 未达标、incomplete 协议没测全、returned 专家退回（expert 写了原因）、unclear 缺数；summaryMissing 表示汇总指标没交回、需待核；moreChanges 是没列出的其他配置改动条数；file 是配置文件名，fileId 标识具体是哪个文件：fileId 不同只说明来源文件不同，两份配置是否控制同一个因素要看训练代码实际怎么读取它们，资料里看不出来就标待核，不要直接当成独立因素或共同因素；unverified 是运行时才定的值、需待核；只有 accepted 为 met 的轮次能当达标证据；source:takeover 是接手前的实测）、ledger 指向完整记录、联合实验的条件和结果、办公室之间的往来信件。请写跨方向的综合结论：'
      + '各因素放在一起的共同影响、推荐的组合（每个方向取什么设置）、方向之间的冲突或取舍、还没验证的交互。只依据给出的数据；没有联合实验或同期对照支持的组合效果写进 untested，不要写成已实测。'
      + '只给 JSON，放在 <<<SYNTHESIS_JSON 和 SYNTHESIS_JSON>>> 之间：{"summary":"三五句总结","interactions":[{"rooms":["方向名"],"effect":"共同影响及证据(ledger)"}],'
      + '"combination":"推荐组合","conflicts":["冲突或取舍"],"untested":["还没验证的交互"]}\n' + input;
    const check = (t) => { const v = parsed(t, 'SYNTHESIS_JSON'); if (!words(v?.summary) || !words(v?.combination)) throw Error('综合结论缺少总结或推荐组合'); };
    const { job, text } = await this.draft('research', prompt, folder, first, '跨方向综合', signal, { check });
    signal?.throwIfAborted?.();
    const v = parsed(text, 'SYNTHESIS_JSON');
    const list = (a, n) => (Array.isArray(a) ? a : []).slice(0, n);
    const result = {
      summary: words(v.summary, 600),
      combination: words(v.combination, 400),
      interactions: list(v.interactions, 8).map((x) => ({ rooms: list(x?.rooms, 6).map((r) => words(String(r), 12)).filter(Boolean), effect: words(x?.effect, 300) })).filter((x) => x.effect),
      conflicts: list(v.conflicts, 6).map((x) => words(String(x), 200)).filter(Boolean),
      untested: list(v.untested, 6).map((x) => words(String(x), 200)).filter(Boolean),
      by: job.provider,
    };
    const checker = critic(job.provider);
    if (checker) {
      try {
        const reply = await this.call({ provider: checker, model: modelFor(checker, 'hard') },
          '核对这份跨方向综合结论是否都有下面数据支持，尤其是推荐组合有没有联合实验或同期对照；fileId 不同只说明来源文件不同，是否控制同一因素要看训练代码的实际读取，看不出来时应标待核而不是下结论。只给 JSON，放在 <<<CRITIQUE_JSON 和 CRITIQUE_JSON>>> 之间：{"agree":true或false,"issues":["没有证据或说过头的地方"]}\n结论：'
            + JSON.stringify(result) + '\n数据：' + input, folder, first, '跨方向综合点评', signal, 'review');
        const c = parsed(reply, 'CRITIQUE_JSON');
        const issues = list(c?.issues, 6).map((x) => words(String(x), 200)).filter(Boolean);
        // no clear yes or no: the critique is unknown, not a disagreement
        result.review = { by: checker, agree: typeof c?.agree === 'boolean' ? c.agree : null, issues };
      } catch (e) {
        if (signal?.aborted) throw e;
        result.review = { by: checker, agree: null, issues: [] };
      }
    }
    signal?.throwIfAborted?.();
    return result;
  }
  note(f) {
    const lines = ['## 方向之间', ''];
    for (const id of f.requests) {
      const meta = f.roomMeta?.[id];
      if (!meta) continue;
      lines.push('- ' + meta.direction + ' · 共享配置 ' + meta.shared.join('、'));
      for (const a of meta.affects) lines.push('  - ' + (f.roomMeta[a.room]?.direction || a.room) + ' · ' + a.why);
    }
    for (const m of (f.talk || []).slice(-10)) lines.push('- #' + m.n + ' ' + room.words(m.text, 120));
    for (const j of [...(f.jointHistory || []), f.joint].filter(Boolean)) {
      lines.push('- ' + (j.plan?.title || j.why) + ' · ' + j.status);
      for (const a of j.results || []) lines.push('  - 第 ' + a.stage + ' 阶段 · ' + JSON.stringify(a.metrics));
    }
    return lines.join('\n');
  }
  view(f) {
    if (!f || f.template !== 'research' || f.requests.length < 2) return {};
    return { talk: (f.talk || []).slice(-40).map(room.talkView), ...(f.joint ? { joint: publicJoint(f.joint) } : {}) };
  }
}
module.exports = { unusableWords, ResearchOffices, synthesisText, synthesisInput, fitPackage, fairShare, jointPlan, publicJoint, conflict };
