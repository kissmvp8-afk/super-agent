'use strict';
// 真的停下、真的接着做（2026-12-23）。以前聊天里说「停下」，AI 只能写一句「已暂停」，没有人去停：现在说的、打 /stop 的都走这里。
//   stop(folder, { floor, request, kind, training })  先记住（held-work.js），再立刻停：正在跑的 AI 当场结束，没写完的那一步作废。
//       等到真停住了才说「已停下」；SETTLE_MS 内没停住就照实说，停住以后再补一句。
//       有训练在跑：别的先停，训练出一张卡问一次，点了才停；不点就让它跑完，跑完也停在那里（research.js resting）。
//   resume(folder, { floor, request, kind })           放开并从停的那一步接着做；没说过「停下」、自己停着的也接上。
//       angle：说了「同意按新角度继续」，等着的那张「换个角度」卡就当点了；note：这句话还带着别的要求，记给接着做的那件，正在跑的也记。
//   状态：live(folder, id) 还有没有活在跑；standing(folder, floor) 给对话里的 AI 看的一句实话；going(folder, floor) 这里现在有没有活在跑。
// 两个都返回 { did, text }：did 为 false 时什么都没动。resume 还带 asks：有几件要在它自己的卡片上点了才接着做。

const SETTLE_MS = 8000;
const DOC = new Set(['writing', 'survey']);
const cut = (text, n = 18) => { const s = Array.from(String(text || '这件事').split(/\r?\n/)[0].trim()); return s.length > n ? s.slice(0, n).join('') + '…' : s.join(''); };
const names = list => list.slice(0, 4).map(r => '「' + cut(r.text) + '」').join('、') + (list.length > 4 ? '等 ' + list.length + ' 件' : '');

// deps: held (HeldWork); requests(folder) -> open requests [{id,text}]; floorFor(folder,id); template(folder,id); building(); worker;
// planning: { of(folder,id) -> [AbortController with .args], run(folder,id,args) }; office: { of(folder,id) -> steps, halt(folder,id) };
// troubles() -> trouble-actions api; goOnBuild(folder,id) -> starts an approved request again; ask(options) -> showMessageBox;
// keep(folder, id, text): a sentence kept as the request's supplement; tell(folder, floor, text): a line said later; changed(folder)
function make({ held, requests, floorFor, template, building, worker, planning, office, troubles = () => null, goOnBuild, ask, tell, keep = () => {}, changed = () => {},
  stopUnknown = () => false, settleMs = SETTLE_MS, pollMs = 100, againMs = 10000, wait = ms => new Promise(done => setTimeout(done, ms)) }) {
  const trained = (folder, id) => template(folder, id) === 'research' && Boolean(building().research.training?.(id));

  // something is being done for it right now
  function live(folder, id) {
    const b = building();
    return Boolean(b.research.running(id) || b.documents.running(id) || worker.current(id) || planning.of(folder, id).length || office.of(folder, id).length);
  }
  // nothing runs, but it would go on by itself: a retry arranged for later, a 递单 or a report it waits for
  function pending(folder, id) {
    if ((troubles()?.desk.list(id) || []).some(t => t.at || t.running)) return true;
    const kind = template(folder, id);
    if (DOC.has(kind)) { const d = building().documents.get(id); return Boolean(d && (d.waitingForTicket || (d.deep?.status === 'waiting' && d.deep.memberState === 'running'))); }
    if (kind !== 'research') return false;
    const s = building().research.get(id);
    return Boolean(s && (s.waitingSlot || (s.status === 'waiting' && !s.ask)));
  }
  async function scope(folder, { floor = null, request = null, kind = null }) {
    const open = await requests(folder);
    if (request && !open.some(r => r.id === request) && (live(folder, request) || held.has(request))) return [{ id: request, text: '' }];   // delivered already, a change to it being made
    return open.filter(r => (!request || r.id === request) && (!floor || floorFor(folder, r.id) === floor) && (!kind || template(folder, r.id) === kind));
  }

  function halt(folder, id, { training }) {
    const b = building(), kind = template(folder, id), runs = planning.of(folder, id);
    const keep = !training && trained(folder, id);
    held.hold(id, { folder, cancelTraining: training === true, plan: runs.map(c => c.args).find(a => a && ['draft', 'revise', 'refine'].includes(a.kind)) || null });
    troubles()?.cancel(id);
    for (const c of runs) c.abort();
    if (keep) { b.research.stopAround?.(id); return true; }
    if (kind === 'research') b.stopResearch(folder, id);
    else if (DOC.has(kind)) b.documents.stop(id);
    if (worker.current(id)) worker.kill(id, 'stopped').catch(() => {});
    office.halt(folder, id);
    return false;
  }
  const going = (folder, id) => live(folder, id) || trained(folder, id) || stopUnknown(folder, id);   // told to stop, training and all
  async function settle(folder, list, ms) {
    for (let left = ms; left > 0 && list.some(r => going(folder, r.id)); left -= pollMs) await wait(pollMs);
    const late = list.filter(r => going(folder, r.id));
    for (const r of list) held.stopped(r.id, !late.includes(r));
    return late;
  }
  // what did not stop in time: said again once it has
  async function follow(folder, floor, late) {
    let still = late;
    for (let i = 0; i < 60 && still.length; i++) {
      for (const r of still) if (held.has(r.id) && trained(folder, r.id)) await building().research.dropTraining(r.id).catch(() => {});   // the machine could not be reached
      still = await settle(folder, still.filter(r => held.has(r.id)), againMs);
    }
    const mine = late.filter(r => held.has(r.id) && !still.includes(r));
    if (mine.length) tell(folder, floor, names(mine) + '停住了。');
    const far = still.filter(r => trained(folder, r.id) || stopUnknown(folder, r.id)), near = still.filter(r => !far.includes(r));
    if (far.length) tell(folder, floor, names(far) + '的训练机一直连不上，训练可能还在跑、还在计费。请到训练机的网页上停，或者连上以后跟我说「停止训练」。');
    if (near.length) tell(folder, floor, names(near) + '叫停了 10 分钟，仍无法确认是否停止。请检查运行状态，软件不会自动重开。');
    changed(folder);
  }
  async function askTraining(folder, floor, list) {
    const { response } = await ask({ type: 'question', buttons: ['现在就停训练', '让它跑完再停'], defaultId: 1, cancelId: 1, noLink: true,
      message: '训练也停下吗？', detail: names(list) + '还在训练机上跑。\n\n现在停：这一轮已经跑的时间作废，继续时整轮重跑。\n跑完再停：照常计费，跑完就停在那里，不往下做。' });
    if (response !== 0) return;
    const now = list.filter(r => held.has(r.id) && trained(folder, r.id));   // it may have ended, or the person said to go on
    for (const r of now) halt(folder, r.id, { training: true });
    if (!now.length) return;
    const late = await settle(folder, now, settleMs), done = now.filter(r => !late.includes(r));
    if (done.length) tell(folder, floor, '训练停了：' + names(done) + '。说「继续」就从这一轮重跑。');
    if (late.length) { tell(folder, floor, names(late) + '的训练还没停住，我还在叫停，停住了告诉你。'); void follow(folder, floor, late); }
    changed(folder);
  }

  // 研究层负责人核对新结论后，认为这次训练不必跑了（early-handoff.js）。只问训练这一件：
  // 点停就按新依据接着做，不点就照常跑完再接着做，都不用用户再说「继续」。
  async function offerStop(folder, id) {
    const [r] = await scope(folder, { request: id });
    const { response } = await ask({ type: 'question', buttons: ['停掉，按新结论接着做', '让它跑完'], defaultId: 1, cancelId: 1, noLink: true,
      message: '上一层的结论变了，这次训练还要跑完吗？', detail: names([r]) + '的负责人认为不必再跑。\n\n停掉：这一轮已经跑的时间作废，按新结论接着做。\n让它跑完：照常计费，跑完再按新结论调整。' });
    if (response !== 0 || held.has(id) || !trained(folder, id)) return;   // 等回答时跑完了，或者用户自己说了停下
    halt(folder, id, { training: true });
    const late = await settle(folder, [r], settleMs);
    if (late.length) { void follow(folder, null, late); return; }
    held.release(id);
    building().research.goOn(id);
    changed(folder);
  }

  async function stop(folder, where = {}) {
    const all = await scope(folder, where), here = where.floor ? '这一层' : '这个项目';
    const mine = all.filter(r => (going(folder, r.id) || (pending(folder, r.id) && !held.has(r.id))) && !(held.has(r.id) && !where.training && trained(folder, r.id)));
    if (!mine.length) {
      const rest = all.filter(r => held.has(r.id)), running = rest.filter(r => going(folder, r.id));
      if (running.length) return { did: false, text: names(running) + '的训练还在跑，跑完就停。想现在就停，说「停止训练」。' };
      return { did: false, text: rest.length ? names(rest) + '已经停着了。说「继续」就接着做。' : here + '现在没有在跑的活，不用停。' };
    }
    const training = mine.filter(r => halt(folder, r.id, { training: where.training === true }));
    const others = mine.filter(r => !training.includes(r));
    const late = await settle(folder, others, settleMs), done = others.filter(r => !late.includes(r));
    changed(folder);
    if (training.length) void askTraining(folder, where.floor || null, training).catch(() => {});
    if (late.length) void follow(folder, where.floor || null, late).catch(() => {});
    const lines = [];
    if (done.length) lines.push('已停下：' + names(done) + '。做好的都留着，没写完的那一步作废；说「继续」就从那一步接着做。');
    if (late.length) lines.push((done.length ? '' : '还没停住：') + names(late) + (done.length ? '还没停住' : '') + '，我还在叫停，停住了告诉你。');
    if (training.length) lines.push(names(training) + '有训练在跑，要不要停，在输入框上方那张卡上选；不选就让它跑完，跑完停在那里。');
    return { did: true, status: late.length ? 'stop_unknown' : training.length ? 'finishing' : 'cancelled', text: lines.join('\n') };
  }

  // stopped without 「停下」 having been said (its own 暂停 button, a step that was waiting): /resume and 「继续」 take it up too
  function idle(folder, id) {
    if (live(folder, id)) return false;
    const kind = template(folder, id);
    if (kind === 'research') { const s = building().research.get(id); return Boolean(s && s.status === 'stopped' && !s.ask); }
    if (!DOC.has(kind)) return false;
    const d = building().documents.get(id);
    return Boolean(d && !d.early?.waiting && !['done', 'setup'].includes(d.status) && !['asked', 'stopped'].includes(d.field?.status) && !d.waitingForTicket && d.deep?.status !== 'waiting');
  }
  function goOnResearch(id) {
    const { research } = building();
    if (!research.running(id) && research.get(id)?.ask) return false;
    research.goOn(id);
    return true;
  }
  // Cut off by the app being closed (quit-work.js): goes on by itself, unless the person has said to stop it or it waits for an answer.
  function again(folder, id, plan = null) {
    if (held.has(id)) return;
    if (plan) { if (!live(folder, id)) planning.run(folder, id, plan); return; }
    if (template(folder, id) === 'research') { if (idle(folder, id)) goOnResearch(id); }
    else if (idle(folder, id)) building().documents.start(id);
  }
  async function resume(folder, where = {}) {
    const all = await scope(folder, where);
    const asksAngle = all.filter(r => { const f = where.angle && template(folder, r.id) === 'survey' ? building().documents.get(r.id)?.field : null; return f?.status === 'asked' && f.verdict === 'pivot' && f.suggestion; });
    const angled = asksAngle.length === 1 ? asksAngle[0] : null;   // with several asking, each on its own card
    const mine = all.filter(r => held.has(r.id) || r === angled || idle(folder, r.id));
    const running = mine.length ? [] : all.filter(r => going(folder, r.id));
    if (running.length === 1 && where.note) {
      keep(folder, running[0].id, where.note);
      return { did: true, text: names(running) + '正在做，没有停着。你这句记下了，它从下一步起照着做。' };
    }
    if (running.length) return { did: false, text: names(running) + '正在做，没有停着，不用恢复。' + (where.note ? '这句是补给哪一条的，说一下名字我就记进去。' : '') };
    if (!mine.length) return { did: false, text: (where.floor ? '这一层' : '这个项目') + '现在没有停着的活；等你拿主意的，在它的卡片上选。' };
    const on = [], asks = [], failed = [];
    for (const r of mine) {
      const was = held.release(r.id), b = building(), kind = template(folder, r.id);
      try {
        if (where.note) keep(folder, r.id, where.note);
        if (was?.plan) { planning.run(folder, r.id, was.plan); on.push(r); continue; }
        if (kind === 'research') {
          if (goOnResearch(r.id)) on.push(r); else asks.push(r);
        } else if (DOC.has(kind)) {
          const d = b.documents.get(r.id);
          if (r === angled) { b.documents.answerField(folder, r.id, true); on.push(r); }
          else if (d && ['asked'].includes(d.field?.status)) asks.push(r);
          else { b.documents.start(r.id); on.push(r); }
        } else if (await goOnBuild(folder, r.id)) on.push(r);
        else asks.push(r);
      } catch (error) { failed.push([r, error]); }
    }
    changed(folder);
    const lines = [];
    if (on.length) lines.push('接着做：' + names(on) + '。');
    if (asks.length) lines.push(names(asks) + '等你在卡片上点一下才能接着做。');
    for (const [r, error] of failed) lines.push('「' + cut(r.text) + '」没能接上：' + (error?.message || error) + '。');
    return { did: Boolean(on.length || asks.length), asks: asks.length, text: lines.join('\n') };
  }

  async function standing(folder, floor = null) {
    const all = await scope(folder, { floor });
    const running = all.filter(r => going(folder, r.id)), rest = all.filter(r => held.has(r.id) && !running.includes(r));
    return (running.length ? '正在跑的有' + names(running) : '现在没有活在跑') + (rest.length ? '；叫停后停着的有' + names(rest) : '') + '。';
  }

  // anything being done here now (the whole project without a floor)
  const anyGoing = async (folder, floor = null) => (await scope(folder, { floor })).some(r => going(folder, r.id));

  return { stop, offerStop, resume, again, live, standing, going: anyGoing };
}

module.exports = { make, SETTLE_MS };
