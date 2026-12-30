'use strict';
// 退出就停干净，下次打开自动接着做（2026-12-27 用户「软件退出时就不要在后台工作了」，三张卡选的：有活在做先问一句、这台电脑上的训练
// 一起停而服务器上的继续、下次打开自动接着做）。以前只有开发层会等手上这一步；调研、研究、写作层的 AI 在软件关掉以后还在跑。
//   hold()        窗口要关、软件要退时先问它：true = 先别关，它弄好以后自己调 deps.quit()
//   现在就关       所有 AI 程序连同它们起的东西都结束了才退出，没写完的那一步作废
//   做完这一步再关  手上的 AI 做完就关，不开始新的一步（gate.finish）；等的时候再点一次关闭，可以改成现在就关
// 各层的账本不用收尾：gate 关上以后没有人再得到回答，每层都停在它最后一次存下的地方，和突然断电一样，重开时照那里接着做。
// 要接着做的记在 <userData>/quit-work.json，pickUp() 在下次打开时用一次；用户说过「停下」的不在里面。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const never = () => new Promise(() => {});

// Every AI run passes here (core/ai-runner.js runAI). A step of the build floor passes `ends: true`: its worker closes its own books.
class Gate {
  constructor() { this.mode = 'open'; this.inHand = new Set(); }
  finish() { if (this.mode === 'open') this.mode = 'finishing'; }
  shut() { this.mode = 'shut'; }
  async through(options, work) {
    const own = options.ends === true;
    if (this.mode !== 'open' && !own) return never();
    const run = { work: Boolean(own || options.request || options.activity?.request) };
    this.inHand.add(run);
    try {
      const result = await work();
      return this.mode === 'shut' && !own ? never() : result;
    } catch (error) {
      if (!own && (this.mode === 'shut' || (this.mode === 'finishing' && error?.stopped))) return never();   // put down by the closing, not a failure of the step
      throw error;
    } finally { this.inHand.delete(run); }
  }
  get busy() { return [...this.inHand].some(r => r.work); }
}

const cut = (text, n = 18) => { const s = Array.from(String(text || '这件事').split(/\r?\n/)[0].trim()); return s.length > n ? s.slice(0, n).join('') + '…' : s.join(''); };

// deps: gate; work() -> [{ folder, request, kind: 'floor'|'plan'|'build', plan?, resting?, local?, server? }] what is in hand (resting: nothing would
// be lost, only a training on a server is being watched); title(item); ask(options) -> showMessageBox; closing() when it begins to wait;
// idle(): no program of ours is running; finishBuild() / buildDone() / killBuild(); endTrainings(items); endPrograms(); quit()
function make({ file, gate, work, title, ask, closing = () => {}, finishBuild, buildDone, killBuild, endTrainings, endPrograms, idle, quit,
  settleMs = 1500, pollMs = 100, buildMs = 8000 }) {
  let state = 'open';      // open -> asking -> (finishing ->) leaving -> gone
  let askings = 0;
  let builds = [];         // the requests being built when it began to wait: their approval has ended by the time it closes
  const wait = ms => new Promise(done => setTimeout(done, ms));

  function remember(items) {
    const list = items.map(({ folder, request, kind, plan }) => ({ folder, request, kind, ...(plan ? { plan } : {}) }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeStateJson(file, { items: list });
  }

  async function now() {
    if (state === 'leaving' || state === 'gone') return;
    state = 'leaving';
    const items = work();
    try {
      remember([...items, ...builds.filter(m => !items.some(i => i.request === m.request && i.kind === m.kind))]);
      gate.shut();
      await Promise.allSettled([
        Promise.race([Promise.resolve(killBuild()).then(buildDone), wait(buildMs)]),
        endTrainings(items),
        endPrograms(),
      ]);
    } finally { state = 'gone'; quit(); }   // whatever went wrong, the person asked to quit
  }

  async function finish() {
    state = 'finishing';
    builds = work().filter(i => i.kind === 'build');
    gate.finish();
    closing();
    const built = Promise.resolve(finishBuild()).then(buildDone).catch(() => {});
    let done = false;
    built.then(() => { done = true; });
    // an answer that has come is still being written down: closed only once nothing has been in hand for a moment
    for (let quiet = 0; state === 'finishing' && (quiet < settleMs || !done); quiet = gate.busy ? 0 : quiet + pollMs) await wait(pollMs);
    if (state === 'finishing') await now();
  }

  async function names(items) {
    const list = await Promise.all(items.slice(0, 3).map(async i => '「' + cut(await Promise.race([Promise.resolve(title(i)).catch(() => ''), wait(1000)])) + '」'));
    return list.join('、') + (items.length > 3 ? '等 ' + items.length + ' 件' : '');
  }
  const trainingWords = items => (items.some(i => i.local) ? '\n这台电脑上的训练会一起停，下次重跑这一轮。' : '')
    + (items.some(i => i.server) ? '\n服务器上的训练继续跑，下次打开取结果。' : '');

  async function question(items) {
    const waiting = state === 'finishing', mine = ++askings;
    if (!waiting) state = 'asking';
    const said = await names(items.filter(i => !i.resting));
    const { response } = await ask(waiting
      ? { type: 'question', buttons: ['现在就关', '接着等'], defaultId: 1, cancelId: 1, noLink: true, message: '这一步还没做完，现在就关吗？',
        detail: said + '还差手上这一步。现在关的话，这一步作废，之前做好的都留着，下次打开自动接着做。' }
      : { type: 'question', buttons: ['现在就关', '做完这一步再关', '先不关'], defaultId: 0, cancelId: 2, noLink: true, message: '还有活在做，现在就关吗？',
        // asked a second time while the first still waits: the page may not be able to show it, so the system does
        ...(mine > 1 ? { native: true } : {}),
        detail: said + '正在做，下次打开会自动接着做。\n现在关，手上这一步作废，之前做好的都留着。' + trainingWords(items)
          + '\n做完这一步再关：不开始新的一步，等的时候还在用额度。' });
    if (state === 'leaving' || state === 'gone') return;
    if (response === 0) { await now(); return; }
    if (waiting || state === 'finishing') return;
    if (response === 1) { await finish(); return; }
    if (mine === askings) { state = 'open'; askings = 0; }
  }

  function hold() {
    if (state === 'gone') return false;
    if (state === 'leaving') return true;
    const items = work(), lost = items.some(i => !i.resting);
    if (state === 'open' && !lost && !gate.inHand.size && idle()) { state = 'gone'; gate.shut(); return false; }
    if (state === 'open' && !lost) { now().catch(() => {}); return true; }   // nothing to lose: only a chat answer, or a server's training
    question(items).catch(() => { state = 'open'; askings = 0; });
    return true;
  }

  // What the last closing cut off, once.
  function pickUp(held) {
    let items = [];
    try { items = JSON.parse(fs.readFileSync(file, 'utf8')).items; } catch { return []; }
    fs.rmSync(file, { force: true });
    return Array.isArray(items) ? items.filter(i => i && typeof i.folder === 'string' && typeof i.request === 'string' && !held?.has(i.request)) : [];
  }

  return { hold, pickUp, get state() { return state; } };
}

module.exports = { Gate, make };
