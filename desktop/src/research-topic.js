'use strict';
const crypto = require('node:crypto');
const { TEMPLATES } = require('./floors');

const TYPES = ['survey', 'research', 'writing'];
function topicPlan(goal) {
  if (typeof goal !== 'string' || !goal.trim() || goal.trim().length > 300)
    throw new Error('请用一两句话写下课题目标（最多 300 字）');
  goal = goal.trim();
  const experiment =
    goal
      .replace(/[,，；;]?\s*(?:并|然后|最后)(?:将.*?结果)?(?:撰写|写成|整理成|写一篇).{0,20}(?:论文|报告)[。！]?$/u, '')
      .trim() || goal;
  const tasks = [
    '比较实现「' + experiment + '」的可行方向，给出推荐、取舍和出处。',
    '根据调研推荐设计对照实验，验证「' + experiment + '」，记录门槛、曲线和每轮结果。',
    '根据调研出处和实测结果分章撰写论文，回答「' + experiment + '」。',
  ];
  return { goal, tasks: TYPES.map((template, i) => ({ template, name: TEMPLATES[template].floor, text: tasks[i] })) };
}

// The intent is durable before the atomic inbox batch. A retry reuses the three request IDs.
function topicManager({ floors, backend, startFloor, notify }) {
  const creating = new Map();
  async function install(folder, topic) {
    const p = floors.data.projects[folder];
    if (topic.phase === 'creating') {
      const items = await backend().request('request.submit_suggestions', {
        folder,
        message_id: 'topic:' + topic.id,
        suggestions: topic.tasks.map((t, index) => ({ index, text: t.text })),
      });
      if (items.length !== TYPES.length) throw new Error('课题台账暂未写完整，可以重新打开项目恢复');
      p.floors = topic.tasks.map((t, i) => ({
        id: 'f-' + topic.id + '-' + i,
        name: t.name,
        template: t.template,
        goal: t.text.slice(0, 300),
        state: i ? 'shell' : 'active',
        requests: [items[i].id],
        seed: items[i].id,
        createdAt: Date.now(),
        handoff: '',
        ...(t.template === 'writing' ? { paper: topic.paper } : {}),
      }));
      topic.phase = 'ready';
      floors.save();
    }
    await advance(folder);
    return { id: topic.id, floors: p.floors.map((f) => f.id) };
  }
  function resume(folder) {
    if (creating.has(folder)) return creating.get(folder);
    const task = Promise.resolve()
      .then(() => install(folder, floors.data.projects[folder].topic))
      .finally(() => creating.delete(folder));
    creating.set(folder, task);
    return task;
  }
  async function confirm(folder, plan, paper) {
    const ids = await backend().request('request.list', { folder, all: true });
    const p = floors._project(folder, true);
    if (p.topic && p.topic.goal === plan.goal) return resume(folder);
    if (p.topic || p.floors.length || ids.length) throw new Error('研究课题只能在空项目中创建，请打开一个空项目');
    p.topic = { ...plan, paper, id: crypto.randomBytes(8).toString('hex'), phase: 'creating' };
    floors.save();
    return resume(folder);
  }
  async function advance(folder) {
    const p = floors.data.projects[folder];
    const floor = p?.floors.find((f) => f.state === 'active' && f.seed && !f.dispatched);
    if (!floor) return;
    // Creating the engine state is synchronous. A crash before dispatch is safely replayed.
    startFloor(folder, floor, {
      id: floor.seed,
      text: p.topic.tasks.find((t) => t.template === floor.template)?.text || floor.goal,
    });
    floor.dispatched = true;
    floors.save();
    notify(folder);
  }
  return { confirm, advance, resume };
}
module.exports = { topicPlan, topicManager };
