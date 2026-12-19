'use strict';

const { canonical, PROVIDERS } = require('./providers');
const providers = new Set(PROVIDERS.map(p => p.id));
function known(id) {
  const provider = canonical(id);
  return providers.has(provider) ? provider : null;
}

// Research and survey are critiqued (Gemini by default), not checked like code.
const checkJob = template => (template === 'research' || template === 'survey' ? '点评' : '检查');
function jobFor(template, step) {
  if (/review|critique|check/.test(step)) return checkJob(template);
  // The research floor's algorithm and code decisions (reward, network, training algorithm) are their own seat.
  if (step === 'algorithm') return template === 'research' ? '算法' : '规划';
  if (step === 'plan' || (template === 'research' && ['roadmap', 'analyze'].includes(step))) return '规划';
  if (template === 'research' && step === 'change') return '实验';
  if (template === 'build' && ['draft', 'revise', 'refine'].includes(step)) return '规划';
  if (template === 'writing' && /draft$/.test(step)) return '写论文';
  if (template === 'survey' && step === 'draft') return '调研';
  return step === 'write' ? '写' : null;
}

// Only actual calls and the ledger's named assignments occupy seats. Active calls get the first four seats.
function occupants(template, view, record, orderPlanner) {
  const team = [];
  let gate = null;
  function seat(id, job, working = false, run = null) {
    const provider = known(id);
    if (!provider || !job || team.length >= 4 || team.some(p => p.provider === provider && p.job === job)) return;
    const str = k => (run && typeof run[k] === 'string' ? { [k]: run[k] } : {});
    team.push({ provider, job, working, ...(str('model').model ? { ...str('model'), ...str('effort'), ...str('level') } : {}) });
  }
  for (const active of view.activity || []) {
    const job = jobFor(template, active.kind || active.step);
    seat(active.provider, job, true, active);
    if (job === '规划' || job === '调研' || job === '写论文') gate = known(active.provider);
  }
  if (template === 'research') {
    gate = known(record?.roadmap?.by) || gate;
    seat(gate, '规划');
    seat(orderPlanner, '算法');
    for (const r of [...(record?.rounds || [])].reverse()) {
      seat(r.change?.by, '实验');
      seat(r.critique?.by || r.review?.by, checkJob(template));
      seat(r.conclusion?.by, '规划');
      seat(r.review?.by, checkJob(template));
      if (team.length >= 4) break;
    }
  } else if (template === 'writing' || template === 'survey') {
    const job = template === 'writing' ? '写论文' : '调研';
    if (known(orderPlanner)) {
      gate = known(orderPlanner);
      seat(gate, '规划');
    }
    const sections = record?.paper?.sections || [];
    // Last dispatched chapter first, including the section currently in review.
    for (const section of [record, ...sections.slice(0, (record?.paper?.index ?? 0) + 1).reverse()]) {
      seat(section?.author, job);
      seat(section?.reviewer, checkJob(template));
      gate ||= known(section?.author);
    }
  } else {
    gate ||= known(view.office?.gate);
    for (const [step, provider] of view.office?.assignments || []) seat(provider, jobFor(template, step));
  }
  return { gate, team };
}

function roomState(room, view) {
  if (room.need?.kind === 'failed' || room.need?.kind === 'stuck' || view.hasFailedModule) return 'failed';
  if (room.need || view.stage === 'finished') return 'accepting';
  if (room.done) return 'done';
  if (room.running) return 'working';
  return 'waiting';
}

module.exports = { occupants, roomState, jobFor };
