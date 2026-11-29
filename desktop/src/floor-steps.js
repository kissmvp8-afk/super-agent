'use strict';
// The step checklist of a floor's conversation: what the floor is doing now, one line per step, each done / doing / waiting for
// the user / stuck / not started. Built from the ledgers the floor already keeps (research.js rounds, documents.js steps and paper
// chapters, the build request's outline and modules, the routine of an ops floor); it never asks an AI anything. The computer
// (renderer/floor-steps.js) and the phone draw the same list. The project 总管's conversation has no checklist.
//
//   floorSteps({ template, routine, rooms: [{ id, text, view?, research?, document?, running? }] })
//     -> null | { request, title, steps: [{ name, state: 'done'|'doing'|'wait'|'stuck'|'todo' }] }

const { STEP_WORDS } = require('./research');

const ROUND = ['change', 'review', 'run', 'analyze', 'critique'];
const DOC_STEPS = { survey: ['比较方案', '独立复核', '交给上一层'], writing: ['起草定稿', '核稿', '交给上一层'] };
const line = (name, state) => ({ name: String(name).slice(0, 80), state });
// Steps before `at` are done, `at` has `now`, the rest are still to come.
const walk = (names, at, now) => names.map((n, i) => line(n, i < at ? 'done' : i === at ? now : 'todo'));

function research(s, running) {
  if (!s) return { title: '研究实验', steps: walk([STEP_WORDS.roadmap, '你确认路线图', ...ROUND.map(k => STEP_WORDS[k])], 0, running ? 'doing' : 'todo') };
  const ask = s.ask?.kind;
  const stuck = null;   // a stopped experiment is paused by the user, not stuck: its step stays to come
  if (!s.roadmap || !s.confirmed) {
    const head = [STEP_WORDS.roadmap, '你确认路线图'];
    const at = s.roadmap ? 1 : 0;
    const now = ask === 'stuck' ? 'stuck' : s.roadmap || ask === 'roadmap' ? 'wait' : stuck || (running ? 'doing' : 'todo');
    return { title: '实验路线图', steps: walk([...head, ...ROUND.map(k => STEP_WORDS[k])], at, now) };
  }
  const r = s.rounds?.at(-1);
  const names = ROUND.map(k => STEP_WORDS[k]).concat('定下一轮');
  if (!r) return { title: '第 1 轮', steps: walk(names, 0, stuck || (running ? 'doing' : 'todo')) };
  const title = (r.n ? '第 ' + r.n + ' 轮' : '基线') + (r.title ? ' · ' + String(r.title).slice(0, 40) : '');
  if (s.status === 'done') return { title, steps: names.map(n => line(n, 'done')) };
  const step = r.step === 'stuck' ? r.stuckAt : r.step;
  const at = step === 'decided' ? names.length - 1 : Math.max(0, ROUND.indexOf(step));
  const now = r.step === 'stuck' || ask === 'stuck' ? 'stuck' : ask === 'paid' && step === 'run' ? 'wait'
    : ask === 'choose' || ask === 'transfer' || (step === 'decided' && ask) ? 'wait' : stuck || (running || s.status === 'running' ? 'doing' : step === 'decided' ? 'wait' : 'todo');
  const steps = walk(names, at, now);
  if (now === 'wait' && step === 'run') steps[at].name = STEP_WORDS.run + '（等你批准花费）';
  return { title: s.status === 'stopped' ? title + '（已暂停）' : title, steps };
}

function document(template, d, running) {
  const names = DOC_STEPS[template] || DOC_STEPS.survey;
  const busy = running || d?.status === 'running';
  if (!d) return { title: template === 'writing' ? '写作' : '调研', steps: walk(names, 0, busy ? 'doing' : 'todo') };
  const p = d.paper;
  if (p?.sections?.length) {   // a paper: one line per chapter, then hand-over
    const all = [...p.sections.map(c => '写「' + c.title + '」'), '汇总成稿，交给上一层'];
    if (d.status === 'done') return { title: '论文', steps: all.map(n => line(n, 'done')) };
    const c = p.sections[p.index];
    const now = d.status === 'waiting' ? (c?.proof?.decision === 'REVIEW' ? 'wait' : 'stuck') : busy ? 'doing' : 'todo';
    const steps = walk(all, Math.min(p.index, all.length - 1), now);
    if (now === 'wait') steps[p.index].name += '（等你核对几句）';
    return { title: '论文 · ' + p.sections.length + ' 章', steps };
  }
  if (d.status === 'done') return { title: template === 'writing' ? '写作' : '调研', steps: names.map(n => line(n, 'done')) };
  const at = d.step === 'publish' ? 2 : d.step === 'review' ? 1 : 0;
  const now = d.status === 'waiting' ? (d.waitingForTicket ? 'wait' : 'stuck') : busy ? 'doing' : 'todo';
  const steps = walk(names, at, now);
  if (at === 0 && d.drafts > 0) steps[0].name += '（第 ' + (d.drafts + 1) + ' 稿）';
  return { title: template === 'writing' ? '写作' : '调研', steps };
}

// A build request: outline, the user's OK, the modules, acceptance, into the project (or GitHub).
function build(v, running) {
  if (!v) return null;
  const github = Boolean(v.pr) || v.stage === 'merge' || /GitHub/.test(v.words || '');
  const names = ['写大纲', '你确认大纲', v.total ? '写代码 · ' + v.done + ' / ' + v.total + ' 个模块' : '写代码', '检查和验收',
    github ? '合并进 GitHub' : '放进项目'];
  const need = v.need?.kind || '';
  switch (v.stage) {
    case 'planning': return { steps: walk(names, 0, running ? 'doing' : 'todo') };
    case 'outline': return { steps: walk(names, 1, 'wait') };
    case 'approved': return { steps: walk(names, 2, running ? 'doing' : 'todo') };
    case 'working': {
      const at = v.done >= v.total && v.total ? 3 : 2;
      return { steps: walk(names, at, /fail/.test(need) ? 'stuck' : /accept/.test(need) ? 'wait' : running ? 'doing' : 'todo') };
    }
    case 'finished': return { steps: walk(names, 4, 'wait') };
    case 'merge': return { steps: walk(names, 4, 'wait') };
    case 'applied': return { steps: names.map(n => line(n, 'done')) };
    default: return null;
  }
}

const ROUTINE = { checking: 0, working: 1, done: 3, skipped: 3 };
function routine(r) {
  const names = ['等到约好的时间', '查有没有新变化', '整理简报', '报告更新'];
  if (r.status === 'paused') return { title: '例行检查（已暂停）', steps: walk(names, 0, 'todo') };
  if (r.status === 'waiting') return { title: '例行检查', steps: walk(names, 1, 'stuck') };
  const at = ROUTINE[r.status];
  if (at === 3) return { title: '例行检查', steps: names.map(n => line(n, 'done')) };
  return { title: '例行检查', steps: at === undefined ? walk(names, 0, 'doing') : walk(names, at + 1, 'doing') };
}

const finished = room => Boolean(room.done);
// The request the floor is on now: one waiting for the user, else one running, else the newest unfinished, else the newest.
function current(rooms) {
  return rooms.find(r => r.need) || rooms.find(r => r.running) || [...rooms].reverse().find(r => !finished(r)) || rooms.at(-1) || null;
}

function floorSteps({ template, routine: r, rooms = [] }) {
  if (template === 'ops' && r) return { request: null, ...routine(r) };
  const room = current(rooms);
  if (!room) return null;
  let out = null;
  if (template === 'research') out = research(room.research, room.running);
  else if (template === 'survey' || template === 'writing') out = document(template, room.document, room.running);
  else out = build(room.view, room.running);
  if (!out) return null;
  const text = String(room.text || '').replace(/\s+/g, ' ').trim();
  return { request: room.id, title: out.title || (text.length > 24 ? text.slice(0, 23) + '…' : text), steps: out.steps };
}

module.exports = { floorSteps };
