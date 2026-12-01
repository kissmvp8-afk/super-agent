'use strict';

const { randomUUID } = require('node:crypto');
const room = require('./research-rooms');
const { selectJob, seats } = require('./research-roles');
const { convene, pending, canSubstitute } = require('./planning-review');
const providers = require('./providers');
const { modelFor } = providers;

// Said to the person when two leads in a row handed back something that could not be used: who, what, and what to do now.
function unusableWords(ids, purpose) {
  const names = [...new Set(ids)].map((id) => { try { return providers.provider(id).name; } catch { return id; } });
  return names.join(' 和 ') + (names.length > 1 ? ' 都' : '') + '没有按要求交回「' + purpose + '」，这一步先停下。可以点「再试一次」，或在「AI 助手」里换一家来拍板。';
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
class ResearchOffices {
  constructor(deps) {
    Object.assign(this, deps);
  }
  job(kind, exclude = []) {
    const job = selectJob(kind, { ...this, cells: this.grades?.(), quotas: this.quotas?.() || {}, exclude });
    // the quota view of this seat next to the real choice (quota-value.js); recorded only
    const level = job.level || 'hard', mode = kind === 'runner' || kind === 'execution' ? 'write' : 'plan';
    try {
      this.shadow?.('research:' + kind, job, (this.agents?.() || []).map((a) => a.id).filter((id) => !exclude.includes(id))
        .map((provider) => ({ provider, model: provider === job.provider ? job.model : modelFor(provider, level), mode })), { task: { role: kind, level } });
    } catch { /* never stops the work */ }
    return job;
  }
  roundJob(author, step) {
    if (step === 'review' || step === 'critique') {
      if (!author) throw Error('缺少本轮负责人的记录，无法安排独立复核');
      const seat = seats({ provider: author }, this);
      if (seat.selfReview) throw Error('请再连接一家有额度的 AI，才能独立复核这一轮');
      return { checker: seat.critic, model: modelFor(seat.critic, 'hard'), level: 'hard' };
    }
    const job = this.job(step === 'change' ? 'runner' : 'research');
    return { maker: job.provider, model: job.model, level: job.level, substitution: job.substitution };
  }
  grade(folder, id, kind, job, outcome = 'unknown') {
    const cell = this.grades?.();
    if (!cell?.available || !job?.provider) return;
    const role = kind === 'execution' ? 'do' : kind.endsWith('-review') ? 'review' : 'plan';
    const { provider, model, effort } = job;
    cell.observe(
      folder,
      id,
      [
        {
          folder: role === 'review' ? [kind, provider, model || 'default'].join('/') : kind,
          score_kind: kind,
          difficulty: role === 'do' ? 'normal' : 'hard',
          performance: [
            {
              provider,
              model,
              ...(effort ? { effort } : {}),
              role,
              version: 1,
              first: role === 'do' ? outcome : 'unknown',
              accepted: role === 'plan' ? outcome : 'unknown',
            },
          ],
        },
      ],
      () => kind,
    );
  }
  async runJob(job, prompt, folder, request, purpose, signal, step = 'plan') {
    const result = await this.runAI(job.provider, prompt, {
      model: job.model,
      mode: 'plan',
      secret: this.secretOf(job.provider),
      signal,
      activity: { folder, request, step, name: purpose },
      purpose,
    });
    return { text: typeof result === 'string' ? result : result?.output || result?.tail || '',
      model: result && Object.hasOwn(result, 'model') ? result.model : job.model };
  }
  async call(...args) {
    return (await this.runJob(...args)).text;
  }
  // skip: leads already out for this question. failed: the leads whose service could not answer (out of quota, broken, no answer), as
  // against one that answered with something unusable (draft below): only the first kind is kept out of the review panel.
  async withLead(kind, invoke, first = this.job(kind), skip = []) {
    try {
      return { job: first, result: await invoke(first), failed: [] };
    } catch (e) {
      if (!canSubstitute(e)) throw e;
      const next = this.job(kind, [...new Set([...skip, first.provider])]);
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
  async draft(kind, prompt, folder, request, purpose, signal, { exclude = [], check = null } = {}) {
    // Algorithm and code orders are the 算法 seat (Claude by default), apart from the research plan.
    const step = kind === 'algorithm' ? 'algorithm' : 'plan';
    const down = new Set();   // services that could not answer
    const lead = (skip) => {
      try { return this.job(kind, skip); } catch (e) { if (!skip.length) throw e; return this.job(kind, [...down]); }
    };
    const ask = async (skip, extra = '') => {
      const { job, result, failed } = await this.withLead(kind, j => this.runJob(j, prompt + extra, folder, request, purpose, signal, step), lead(skip), skip);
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
      const again = await ask([...new Set([...exclude, ...down, out.job.provider])], '\n上一位的回答没法用（' + why + '）。请严格按上面要求的格式，只交回结果。');
      try {
        check(again.text);
      } catch {
        throw Object.assign(Error(unusableWords([out.job.provider, again.job.provider], purpose)), { unusableAnswer: true });
      }
      const { substitution, ...job } = again.job;
      const serviceDown = substitution && down.has(substitution.expected);
      return { job: { ...job, ...(serviceDown ? { substitution } : {}), answerRelay: { from: out.job.provider, why } }, text: again.text, relayedFrom: out.job.provider };
    }
  }
  panel(job, folder) {
    const connected = () => this.agents().filter((a) => a.id !== job.substitution?.expected);
    const pick = seats(job, { ...this, agents: connected });
    if (pick.selfReview) this.single?.(folder);
    return {
      ...pick,
      substitution: job.substitution,
      replacement: (failed) => {
        const agents = () => connected().filter((a) => a.id !== failed);
        const other = seats(job, { ...this, agents });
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
      });
      j.plan = await this.designStages(folder, structuredClone(res.proposal), plan);
      j.review = res.review;
      j.amendments = {};
      for (const [id, alternative] of Object.entries(res.changes)) {
        j.amendments[id] = await this.designStages(folder, jointPlan(alternative, rooms), plan);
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
        const target = state.roadmap?.thresholds?.[0];
        const ranked = j.results
          .filter((r) => r.checkpoint && r.machine === state.machine && Number.isFinite(r.metrics[target?.key]))
          .sort((a, b) => (target.op.includes('<') ? 1 : -1) * (a.metrics[target.key] - b.metrics[target.key]));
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
module.exports = { unusableWords, ResearchOffices, jointPlan, publicJoint, conflict };
