'use strict';

// A task is a seat, not a provider. Keep one queue per provider, including retries.
// Only a parsed report counts as returned. The board sees short status records, never prompts or errors.
function reviewSwarm(seats, pool, notify, now = Date.now) {
  const branches = seats.map(({ name, focus }, i) => ({ name, focus, provider: pool[i % pool.length], status: 'queued' }));
  const editor = { name: '责任编辑', status: 'waiting' };
  const view = { branches, editor };
  const update = (row, patch) => { Object.assign(row, patch); notify(); };
  async function attempt(row, provider, work) {
    const start = now();
    delete row.effort;
    update(row, { provider, status: 'working', startedAt: start, elapsed: null, ...(row.status === 'failed' ? { previous: row.provider } : {}) });
    try {
      const result = await work();
      update(row, { status: 'returned', model: result.model, elapsed: now() - start,
        ...(result.effort ? { effort: result.effort } : {}),
        ...(result.comments ? { count: result.comments.length } : {}) });
      return result;
    } catch (error) {
      update(row, { status: 'failed', elapsed: now() - start });
      throw error;
    }
  }
  async function collect(run) {
    const answers = [], errors = [];
    async function pass(jobs) {
      const queues = new Map();
      for (const { index, provider } of jobs) {
        if (!queues.has(provider)) queues.set(provider, []);
        queues.get(provider).push(index);
      }
      await Promise.all([...queues].map(async ([provider, queue]) => {
        for (const i of queue) {
          try { answers[i] = await attempt(branches[i], provider, () => run(seats[i], provider)); }
          catch (error) { errors[i] = error; }
        }
      }));
    }
    await pass(branches.map(({ provider }, index) => ({ provider, index })));
    // A failed seat has at most one retry, on the next eligible provider. Retry queues can proceed independently.
    if (pool.length > 1) await pass(branches.flatMap((row, i) =>
      answers[i] ? [] : [{ index: i, provider: pool[(i + 1) % pool.length] }]));
    return { answers: answers.filter(Boolean), error: errors.find(Boolean) };
  }
  return { view, collect, edit: (provider, run) => attempt(editor, provider, run) };
}

module.exports = { reviewSwarm };
