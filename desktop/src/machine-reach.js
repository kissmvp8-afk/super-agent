'use strict';
const cloud = require('./cloud-drivers');
// 训练机现在连不连得上（2026-12-25 实测：路线图停在等确认，其实服务器也用不了，总管不知道，也就没说）。
// Asked only while an answer about a stopped experiment is being written (stop-reasons.js): one short ssh to each machine it could run
// on, at most SHORT ms, remembered for a while. Nothing is started, changed or paid for there. AutoDL machines are switched on when a
// round starts, so their being off says nothing.
const SHORT = 6000, KEEP = 2 * 60 * 1000, MOST = 3;

// list() -> machines; exec(file, args, { signal }) -> { code, tail } (machine.js); sshArgs(machine); wordsOf(tail) -> why, in plain words
function make({ list, exec, sshArgs, wordsOf, now = Date.now, short = SHORT }) {
  const seen = new Map();   // machine id -> { at, words: '' when it answered }
  async function ask(m) {
    const known = seen.get(m.id);
    if (known && now() - known.at < KEEP) return known.words;
    let words = '';
    try {
      const r = await exec('ssh', [...sshArgs(m), m.host, 'echo ok'], { signal: AbortSignal.timeout(short) });
      if (r.code !== 0) words = wordsOf(r.tail);
    } catch (error) { words = error.aborted ? '没有回应，可能关机了或不在网络里' : String(error.message || error); }
    seen.set(m.id, { at: now(), words });
    return words;
  }
  // state: a research state. Its own machine, or every one it could be given when none is chosen yet.
  return async function reach(state) {
    if (state?.roadmap?.collection === 'manual') return '';   // measured by hand: no machine in it
    const all = list(), own = state?.machine ? all.filter(m => m.id === state.machine) : all;
    if (!all.length) return '还没有添加训练机或服务器，确认了也没有地方跑';
    const told = await Promise.all(own.filter(m => m.kind === 'ssh' && !cloud.managed(m)).slice(0, MOST).map(async m => ({ name: m.name, words: await ask(m) })));
    const down = told.filter(t => t.words);
    if (!down.length) return '';
    return '刚试过，' + down.map(t => '「' + t.name + '」现在连不上：' + t.words).join('；') + (state?.machine ? '。恢复之前跑不了训练' : '。选它跑训练之前要先恢复');
  };
}

module.exports = { make };
