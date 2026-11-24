'use strict';
// Plain words for people who are not developers (2026-11-24):
//   * diagnose(): what went wrong, in one sentence, and what "帮我解决" will do about it (the page carries it out);
//   * delivery(): after the work is put into the project folder, what changed (per module) and how to try it.
// Pure functions, no page access: the page (app.js) uses them as window.Friendly; the tests require this file.
(root => {
  const QUOTA = /额度用完|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota/i;
  const LOGIN = /重新登录(?!，或)|登录过期|not logged in|log ?in again|please (run )?\/?log ?in|login required|unauthori[sz]ed|\b401\b|invalid api key|authentication|token (has )?expired/i;
  const EXHAUSTED = 98;   // a quota window this full counts as used up

  // The AI a message is about: the first connected provider whose name it mentions.
  function providerIn(message, providers) {
    let best = null;
    for (const p of providers || []) {
      const at = message.indexOf(p.name);
      if (at >= 0 && (!best || at < best.at)) best = { id: p.id, name: p.name, at };
    }
    return best ? { id: best.id, name: best.name } : null;
  }

  // When a used-up quota comes back (ms), from what the app read of it; null when it is not used up or not known.
  function quotaBack(q) {
    if (!q || q.status !== 'ok' || !Array.isArray(q.windows)) return null;
    const full = q.windows.filter(w => w.usedPercent >= EXHAUSTED);
    if (!full.length) return null;
    return Math.max(...full.map(w => w.resetsAt || 0)) || -1;   // -1: used up, but when it comes back is not known
  }

  function backWords(ms, now = Date.now()) {
    if (!ms || ms < 0) return '';
    const d = new Date(ms);
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const today = new Date(now);
    if (d.toDateString() === today.toDateString()) return '今天 ' + hm;
    const tomorrow = new Date(now + 24 * 3600e3);
    if (d.toDateString() === tomorrow.toDateString()) return '明天 ' + hm;
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 ' + hm;
  }

  // message: what the app or the backend said. ctx: {providers: [{id, name}], quota: {id: last reading}, provider: the AI the step
  // was given to (when the message does not name one), alternative: {id, name} of another connected AI that could take over (planning
  // only), now}. Returns {kind, known, provider, say, plan, back}: `say` is the one sentence, `plan` what the button will do; `known`
  // is false for messages that are not about an AI failing (the page then shows them as they are).
  function diagnose(message, ctx = {}) {
    const text = String(message || '');
    const named = providerIn(text, ctx.providers) || (ctx.provider ? (ctx.providers || []).find(p => p.id === ctx.provider) || null : null);
    const who = named ? named.name : 'AI';
    const provider = named ? named.id : null;
    const result = (kind, say, plan, extra = {}) => ({ kind, known: true, provider, say, plan, ...extra });
    const again = '再试一次。';

    if (/没有找到 .+ 的程序/.test(text)) return result('install', '电脑上还没装 ' + who + ' 的程序。', '打开安装窗口，装好就能用。');
    if (/没能启动 .+ 的程序/.test(text)) return result('repair', who + ' 的程序没能打开，可能没装完整。', '打开更新窗口，重新装一遍。');

    const reading = provider && ctx.quota ? ctx.quota[provider] : null;
    const back = quotaBack(reading);
    const quotaSay = b => who + ' 这段时间的额度用完了' + (b > 0 ? '，' + backWords(b, ctx.now) + ' 恢复。' : '，过一阵会恢复。');
    const quotaPlan = b => ctx.alternative ? '换 ' + ctx.alternative.name + ' 来做，马上接着做。'
      : b > 0 ? '等' + backWords(b, ctx.now) + ' 额度恢复后，自动再试一次（软件要开着）。' : '30 分钟后自动再试一次（软件要开着）。';
    if (QUOTA.test(text) && !/可能需要重新登录，或额度用完了/.test(text)) return result('quota', quotaSay(back), quotaPlan(back), { back });
    if (LOGIN.test(text)) return result('login', who + ' 的登录过期了，需要重新登录一下。', '打开 ' + who + ' 的登录窗口，按提示登录就好。');
    if (/没有正常完成/.test(text)) {   // the program ended badly without saying why
      if (back) return result('quota', quotaSay(back), quotaPlan(back), { back });
      return result('unsure', who + ' 这次没有回应，多半是登录过期了，也可能是额度用完了。', '先查一下额度：用完了就等恢复后自动再试，没用完就打开登录窗口。');
    }
    if (/太久没有完成/.test(text)) return result('retry', 'AI 想得太久，超时停下了。', again);
    if (/返回的内容太长/.test(text)) return result('retry', 'AI 一次说得太多，没收住。', again);
    if (/检查了 \d+ 轮还有问题/.test(text)) return result('retry', '检查的 AI 觉得还有地方没改好，来回改了几轮都没通过。', '把检查意见交给写代码的 AI，再改一轮。');
    if (/动了别的模块的文件夹/.test(text)) return result('retry', '写代码的 AI 改到了别的模块，这是不允许的。', '提醒它只改自己的部分，再试一次。');
    if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|网络/i.test(text)) return result('retry', '网络好像断了一下。', again);
    if (/互相等待/.test(text)) return result('none', '有几个模块在互相等对方先做完，卡住了。', '');
    if (/没能完成这一步/.test(text)) return result('retry', who + ' 这一步没做成。', again);
    return { kind: 'retry', known: false, provider, say: '这一步没做成。', plan: again };
  }

  // ---- after the work is in the project folder ----------------------------------------------------------------------------------
  const OPENABLE = /\.(html?|md|txt|pdf|png|jpe?g|gif|svg)$/i;
  const depth = f => f.split('/').length;

  // files: the paths put into the project; modules: the work's modules ({index, name, what, folder, criteria, steps}). Returns
  // {modules: [{name, what, files}], others, open, openWords, tries: [text]}.
  function delivery(files, modules) {
    files = (files || []).filter(f => typeof f === 'string');
    const taken = new Set();
    const parts = (modules || []).map(m => {
      const prefix = m.folder ? 'modules/' + m.folder + '/' : null;
      const mine = prefix ? files.filter(f => f.startsWith(prefix)) : [];
      mine.forEach(f => taken.add(f));
      return { name: m.name, what: m.what, files: mine.length };
    });
    const others = files.filter(f => !taken.has(f)).length;
    // What to open first: a web page if there is one (the shallowest, index.html first), else a README.
    const pages = files.filter(f => /\.html?$/i.test(f)).sort((a, b) => depth(a) - depth(b) || (/index\.html?$/i.test(b) - /index\.html?$/i.test(a)));
    const readme = files.filter(f => /(^|\/)readme(\.md|\.txt)?$/i.test(f) && OPENABLE.test(f)).sort((a, b) => depth(a) - depth(b))[0];
    const open = pages[0] || readme || null;
    const openWords = !open ? '' : pages[0] ? '点「打开看看」，它会在浏览器里打开 ' + open + '。' : '点「打开看看」，先读一下说明 ' + open + '。';
    // How to try: what each writing AI said about trying its module (its last finished write), else what the outline said a person
    // checks (by trying it or by looking at it), else the first few checks of any kind.
    const said = [];
    for (const m of modules || []) {
      const step = [...(m.steps || [])].reverse().find(st => st.kind === 'write' && st.outcome === 'ok' && !st.role && st.summary);
      const how = step && step.summary.split('\n怎么试：')[1];
      if (how && how.trim() && !said.some(x => x.how === how.trim())) said.push({ name: m.name, how: how.trim() });
    }
    const all = (modules || []).flatMap(m => (m.criteria || []).map(c => ({ text: c.text, check: c.check })));
    const byHand = all.filter(c => c.check === 'person' || c.check === 'screenshot');
    const tries = said.length ? said.slice(0, 4).map(x => '「' + x.name + '」' + x.how) : (byHand.length ? byHand : all).slice(0, 4).map(c => c.text);
    return { modules: parts, others, open, openWords, tries };
  }

  const api = { diagnose, delivery, quotaBack, backWords, providerIn, OPENABLE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Friendly = Object.freeze(api);
})(typeof window === 'undefined' ? globalThis : window);
