'use strict';
// 停住了马上在聊天里说一声（2026-12-24 第二轮实测：调研层的 AI 连着几次只答「已暂停」就结束，软件悄悄换人、失败、自动重试，聊天里一个字没有）。
// 两处会停住：
//   · 一步没做成：各层报到 trouble-desk.js，那边每有变化就到这里（trouble）；要人点的那张断线图卡片仍由 card-push.js 发，这里只把那一行改成「要你点一下」；
//   · AI 自己停下，只说了句「已暂停，等你说恢复」没交东西：main.js 每跑完一次 AI 到这里认一下（ran），接手的那家开跑时补上是谁（began）。
// 一件事只占一行：同一条需求（或它的一个模块）从停住到接上都改同一条消息，HOLD_MS 内又停住也还是它，记第几次。
// 说到哪一行存在文件里：软件重开后还悬着的那几行收成「软件重开过」，不会一直写着「正在再做」。
const fs = require('node:fs');
const { writeStateJson } = require('./state-json');
const HaltLine = require('./renderer/halt-line');

const HOLD_MS = 30 * 60e3, KEEP = 100;
const LIVE = new Set(['handed', 'retry', 'again', 'needs']);
// The AI speaking of its own work having stopped, not of something in the material: a short answer without any report in it, which opens a
// clause with it or says it waits for the person.
const PAUSED = /(?:^|[\n。！!；;，,：:「（(]\s*)(?:(?:好的?|收到|明白|了解)[，,。！!]?\s*)?(?:我|本层|这一层)?(?:当前|目前|本次|这次|这项|该)?(?:的)?(?:调研|任务|工作|研究|写作|实验|开发|流程)?(?:都|也)?(?:仍|仍然|依然|已|已经|现已)(?:处于)?(?:立即)?(?:暂停|停下|停止)/;
const WAITING = /等(?:待|候)?(?:你|您|用户)[^。\n]{0,24}(?:恢复|继续|通知|指示)/;
const ENGLISH = /\b(?:I(?:'ve| have)? paused|(?:is|remains|currently|work) paused|waiting for (?:you|the user) to (?:resume|continue|confirm))\b/i;
function saidHalt(tail) {
  const text = String(tail || '').trim();
  if (!text || text.length > 1200 || text.includes('<<<')) return '';
  const lines = text.split(/(?<=[。！!\n])/).map(x => x.replace(/[*_`#>]/g, '').trim()).filter(Boolean);
  const line = lines.find(x => PAUSED.test(x) || WAITING.test(x) || ENGLISH.test(x));
  return line ? line.replace(/[。！!]+$/, '').slice(0, 80) : '';
}
const mainLine = request => /^(.+)-r\d+c\d+$/.exec(String(request || ''))?.[1] || request;   // a branch of a research round speaks for its request
const moduleOf = run => { const m = /^module:(\d+)/.exec(run.part || run.activity?.step || ''); return m ? Number(m[1]) : null; };
const keyOf = (request, module = null) => request + (Number.isInteger(module) ? '|' + module : '');
// 「项目 · 记账首页 · 编写」 -> 记账首页, 「项目 · 拟定大纲 · <request>」 -> 拟大纲 (the same name trouble-actions.js gives it)
const stepIn = (purpose, request) => { const last = String(purpose || '').split(' · ').filter(x => x && x !== request && !/^(?:编写|检查|看自己的截图)$/.test(x)).at(-1) || ''; return last === '拟定大纲' ? '拟大纲' : last; };
const REMARK = new Set(['critique', 'judge']);   // a second opinion, nobody waits for it

class HaltNotes {
  // put(folder, request, text, halt) -> message id or null; change(folder, id, { text, halt }) ; name(provider id); clean(text); toast(text, folder, request)
  constructor({ file, put, change, name = id => id, clean = x => x, toast = () => {}, now = Date.now }) {
    Object.assign(this, { file, put, change, name, clean, toast, now });
    this.lines = {};
    try { const kept = JSON.parse(fs.readFileSync(file, 'utf8')); if (kept && typeof kept === 'object' && !Array.isArray(kept)) this.lines = Object.fromEntries(Object.entries(kept).filter(([, x]) => x && typeof x.id === 'string' && x.halt)); } catch { /* none kept yet */ }
    this.old = new Set(Object.keys(this.lines).filter(k => LIVE.has(this.lines[k].halt.state)));   // left hanging by the last run of the app
  }
  save() {
    const all = Object.entries(this.lines);
    if (all.length > KEEP) this.lines = Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, KEEP));
    writeStateJson(this.file, this.lines);
  }
  live(key) { const x = this.lines[key]; return x && LIVE.has(x.halt.state) ? x : null; }

  // the line of this trouble, as it stands now: the one already in the chat is changed, a new one is said only for a new trouble
  set(key, folder, request, halt) {
    const was = this.lines[key], same = was && (LIVE.has(was.halt.state) || this.now() - was.at < HOLD_MS);
    if (same && JSON.stringify(was.halt) === JSON.stringify(halt)) return;
    this.old.delete(key);
    try {
      if (same) { was.halt = halt; was.at = this.now(); this.change(was.folder, was.id, { text: HaltLine.text(halt), halt }); }
      else {
        const id = this.put(folder, request, HaltLine.text(halt), halt);
        if (!id) return;
        this.lines[key] = { id, folder, request, halt, at: this.now() };
      }
      this.save();
    } catch { /* a line in the chat never holds up the work */ }
  }
  settle(key, state) { const x = this.live(key); if (x) { const { at, mending, ...rest } = x.halt; this.set(key, x.folder, x.request, { ...rest, state }); } }

  // rec: trouble-desk's record; how: { quiet, step, head, gone, held }
  trouble(rec, { quiet, step, head, gone = false, held = false }) {
    const key = keyOf(mainLine(rec.request), rec.module), was = this.live(key);
    if (gone) return this.settle(key, held ? 'stopped' : 'on');
    if (!quiet) { if (was) this.set(key, rec.folder, rec.request, { ...this.about(was.halt), state: 'needs' }); return; }
    const n = (rec.tries || 0) + (rec.tried?.length || 0);
    const state = rec.running && !rec.diagnosing ? 'again' : 'retry';
    this.set(key, rec.folder, mainLine(rec.request), { state, step, ...(was?.halt.quote && !was.halt.to ? { why: was.halt.why, who: was.halt.who, quote: was.halt.quote } : { why: this.clean(head) }),
      ...(n > 1 ? { n } : {}), ...(state === 'retry' && rec.mend ? { mending: true } : state === 'retry' && rec.at ? { at: rec.at } : {}) });
  }
  about({ step, why, who, quote }) { return { step, why, ...(quote ? { who, quote } : {}) }; }
  // the step that had been stuck is behind it
  passed(request, module = null) { this.settle(keyOf(mainLine(request), module), 'on'); }

  whose(run) {
    const request = mainLine(run.request || run.activity?.request), folder = run.activity?.folder || run.folder;
    return request && folder && !REMARK.has(run.stage) ? { key: keyOf(request, moduleOf(run)), request, folder, step: run.activity?.name || stepIn(run.purpose, request) } : null;
  }
  began(provider, run) {
    const w = this.whose(run), was = w && this.live(w.key);
    if (was?.halt.state === 'handed' && !was.halt.to && was.by !== provider) { was.to = provider; this.set(w.key, w.folder, w.request, { ...was.halt, to: this.name(provider) }); }
  }
  ran(provider, run, tail) {
    const w = this.whose(run);
    if (!w) return;
    const quote = this.clean(saidHalt(tail)), was = this.lines[w.key];
    if (quote) {
      const again = was && was.halt.quote && was.halt.step === w.step && this.now() - was.at < HOLD_MS;
      const n = again ? (was.halt.n || 1) + 1 : 1, name = this.name(provider);
      this.set(w.key, w.folder, w.request, { state: 'handed', step: w.step, why: '', who: name, quote, ...(n > 1 ? { n } : {}) });
      const x = this.lines[w.key];
      if (x) { x.by = provider; delete x.to; }
      if (!again) this.toast('「' + w.step + '」停住了：' + name + ' 说「' + quote.slice(0, 24) + '」，我在换人接着做', w.folder, w.request);
    } else if (was?.halt.state === 'handed' && was.to === provider && String(tail || '').includes('<<<')) this.settle(w.key, 'on');
  }

  // Said once after the app has started and trouble-desk.js has looked round: what nobody took up again is not going on any more.
  start(stillStuck) {
    for (const key of this.old) if (!stillStuck(key)) this.settle(key, 'past');
    this.old.clear();
  }
}

module.exports = { HaltNotes, saidHalt, keyOf };
