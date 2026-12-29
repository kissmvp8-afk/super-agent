'use strict';
// Plain words for people who are not developers (2026-11-24):
//   * diagnose(): what went wrong, in one sentence, and what "帮我解决" will do about it (the page carries it out);
//   * delivery(): after the work is put into the project folder, what changed (per module) and how to try it;
//   * locate(): which module a sentence after delivery is about ("按钮再大一点"), for 说一句话就能改;
//   * cost(): what each AI did for a request and how much of its quota went (花了多少).
// Pure functions, no page access: the page (app.js) uses them as window.Friendly; the tests require this file.
(root => {
  const QUOTA = /额度用完|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota/i;
  const LOGIN = /重新登录(?!，或)|登录过期|not logged in|log ?in again|please (run )?\/?log ?in|login required|unauthori[sz]ed|\b401\b|invalid api key|authentication|token (has )?expired/i;
  // What broke, as the picture shows it (trouble-figure.js). Tried in this order, before the quota and sign-in words: a full disk on a
  // training machine also says "quota", GitHub also says "authentication". `heal`: worth trying again without asking (trouble-desk.js).
  const CAUSES = [
    ['check', /结论仍待复核|仍未通过(独立)?复核|检查了 \d+ 轮还有问题|改动审了 \d+ 次还没通过|三稿未通过|连续三次未放行/],
    ['disk', /ENOSPC|no space left|disk quota|(磁盘|硬盘)(空间)?(已?满|不足|不够)/i],
    ['mem', /out of memory|OutOfMemory|\bOOM\b|(显存|内存)(不够|不足|装不下)/i],
    ['deps', /ModuleNotFoundError|No module named|ImportError:/],
    ['github', /github|\bgh: /i],
    ['machine', /(连不上|没能在|传到|取回|联系不上).{0,12}训练机|训练机.{0,12}(没有?连上|连不上|没有启动|失联|断开)|没能从训练机|租机没有启动|\bssh: |port 22\b|Permission denied \((publickey|password)/i],
    ['backend', /后台程序(停止了|没有回应)/],
    ['budget', /本月.{0,8}(上限|预算)|(超出|超过|达到|用完).{0,8}(预算|花费上限)|预算.{0,6}(已到|用完|不够)/],
  ];
  const BUSY = /overloaded|service unavailable|bad gateway|gateway time-?out|internal server error|(?:HTTP|status|code|error)[ :=]*5(?:00|02|03|04|29)\b|(服务器|服务)(繁忙|太忙)|的服务暂时连不上/i;
  const NET = /\b(ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b|fetch failed|socket hang up|network (error|is unreachable|timeout|connection)|(^|[^经])网络(错误|断|不通|连接|异常|超时|不可用|好像|问题)/i;
  const HEAL = new Set(['net', 'busy', 'machine', 'timeout', 'backend', 'quota']);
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
  // For the picture: `cause` (which one is drawn), `head` (a few words), `go` (the one button), `who` (the AI's id), `heal`.
  function diagnose(message, ctx = {}) {
    const d = explain(message, ctx);
    const name = d.provider ? shortName((ctx.providers || []).find(p => p.id === d.provider)?.name) : 'AI';
    const machine = ctx.machine || '训练机', gap = /[A-Za-z0-9]$/.test(machine) ? ' ' : '';
    const cause = d.cause || { quota: 'quota', login: 'login', unsure: 'login', install: 'install', reinstall: 'install', model: 'model', ask: 'ask' }[d.kind] || 'other';
    const other = ctx.alternative ? shortName(ctx.alternative.name) : '';
    const HEAD = {
      quota: name + ' 额度用完了', login: d.kind === 'unsure' ? name + ' 没有回应' : name + ' 要重新登录', install: d.kind === 'reinstall' ? name + ' 打不开了' : '还没装 ' + name,
      model: name + ' 用不了这个模型', ask: d.question ? '它想问你：' + d.question : '换了思路还是没过，你想怎么做？', check: '改了几轮还没过', net: '网断了', busy: name + ' 那边太忙', timeout: name + ' 想得太久，停下了',
      machine: machine + gap + '连不上', mem: '显存装不下', disk: d.kind === 'disk' ? '硬盘满了' : machine + gap + '硬盘满了', deps: '缺一个 Python 包', github: 'GitHub 没连上', backend: '后台程序停了',
      budget: '本月花费到上限了', wait: '几个模块在互相等', other: '这一步没做成',
    };
    const GO = {
      quota: other ? '换 ' + other + ' 接着做' : '恢复后自动接着做', login: d.kind === 'unsure' ? '查一下' : '去登录', install: d.kind === 'reinstall' ? '重新装好' : '装上',
      model: '换一个模型', ask: '照我说的再改', check: other ? '换 ' + other + ' 来改' : '再改一轮', machine: '再连一次', mem: '调小再跑', deps: '补上再跑',
      disk: d.kind === 'disk' ? '去清理' : '清好了，再跑', github: '去连 GitHub', budget: '去看预算',
    };
    // nothing to draw a reason from: the message's own first sentence says more than 「没做成」, when it is written for a person
    const first = String(message || '').trim().split(/[。；;\n]/)[0].trim();
    if (cause === 'other' && /^[\u4e00-\u9fff「]/.test(first) && !/[\\/{}]|Error/.test(first)) HEAD.other = first.length > 36 ? first.slice(0, 35) + '…' : first;
    const locked = cause === 'machine' && /Permission denied/i.test(String(message));   // its key was turned down: asking again changes nothing
    if (locked) HEAD.machine = machine + gap + '不让登录';
    const back = d.back > 0 ? backWords(d.back, ctx.now) + ' 恢复' : '';
    return { ...d, cause, head: HEAD[cause], go: GO[cause] || '再试一次', name, note: cause === 'quota' ? back : '', heal: HEAL.has(cause) && !locked };
  }
  const shortName = n => String(n || 'AI').replace(/（.*）$/, '');

  function explain(message, ctx) {
    const text = String(message || '');
    const named = providerIn(text, ctx.providers) || (ctx.provider ? (ctx.providers || []).find(p => p.id === ctx.provider) || null : null);
    const who = named ? named.name : 'AI';
    const provider = named ? named.id : null;
    const result = (kind, say, plan, extra = {}) => ({ kind, known: true, provider, say, plan, ...extra });
    const again = '再试一次。';

    if (/不认识这个 AI|unknown provider/i.test(text)) return result('retry', '软件这一步把 AI 的名字弄错了，没能交给它做。', '再试一次。');
    // the person's own answer and what the checks found come first: they quote the work, which may speak of networks or memory
    const said = text.match(/换思路修了 \d+ 次还是没通过/) ? null : CAUSES.find(([, re]) => re.test(text));
    if (/没有找到 .+ 的程序/.test(text)) return result('install', '电脑上还没装 ' + who + ' 的程序。', '打开安装窗口，装好就能用。');
    // There but cannot start (an install or update cut off half way): signing in cannot help, putting the program back does.
    if (/程序没装完整|没能启动 .+ 的程序|Missing optional dependency/i.test(text)) {
      return result('reinstall', who + ' 的程序没装完整，打不开了（多半是上次安装或更新被打断）。', '一键重装它，账号和设置都不会丢；装好后点「已经弄好了，接着做」。');
    }

    if (/这个模型不可用|model_not_found/i.test(text)) return result('model', who + ' 用不了指定的模型（模型名不对，或账号用不了它）。', '打开「AI 助手」，换一个模型或换一家 AI。');
    if (said) {
      const lib = text.match(/No module named ['"]?([\w.-]+)/)?.[1];
      const machine = ctx.machine || '训练机';
      const [say, plan, kind = 'retry'] = {
        check: ['检查的 AI 觉得还有地方没改好，来回改了几轮都没通过。', ctx.alternative ? '换 ' + ctx.alternative.name + ' 按检查意见再改一轮。' : '把检查意见交给写代码的 AI，再改一轮。', ctx.alternative ? 'check' : 'retry'],
        disk: ctx.machine && !/ENOSPC:/.test(text) ? [machine + ' 的硬盘满了，写不进新文件。', '在训练机上清出空间后，再跑一次。', 'retry']
          : ['硬盘满了，写不进新文件。', '打开存储设置，清出空间后再点「接着做」。', 'disk'],
        mem: ['显存装不下这次的设置。', '让 AI 把每批的量调小，再跑一次。', 'repair'],
        deps: ['跑的环境里缺少 ' + (lib || '一个') + ' 这个 Python 包。', '让 AI 把它补进运行环境，再跑一次。', 'repair'],
        github: ['GitHub 没连上，多半是登录过期了。', '打开 GitHub 登录窗口，登录好就接着做。', 'github'],
        machine: [machine + ' 连不上：可能没开机、断网了，或登录钥匙不对。', '再连一次，连上就接着跑。'],
        backend: ['软件自己的后台程序停了。', '重新启动它，再试一次。'],
        budget: ['这个月的花费到你定的上限了。', '打开花销页，看看要不要调高上限。', 'budget'],
      }[said[0]];
      return result(kind, say, plan, { cause: said[0] });
    }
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
    if (/太久没有完成/.test(text)) return result('retry', 'AI 想得太久，超时停下了。', again, { cause: 'timeout' });
    if (/返回的内容太长/.test(text)) return result('retry', 'AI 一次说得太多，没收住。', again);
    const asked = text.match(/换思路修了 \d+ 次还是没通过，想问你：([\s\S]+)$/);
    if (asked) return result('ask', '换了一家 AI 换思路又修了两次，还是没过。它想问你一句：' + asked[1].trim(), '照你的回答再改一轮。', { question: asked[1].trim() });
    const tried = text.match(/换思路修了 \d+ 次还是没通过：([^；]+)/);
    if (tried) return result('ask', '换了一家 AI 换思路又修了两次，还是有一处没过：' + tried[1].trim().replace(/[。.]$/, '') + '。你想要它怎么做？',
      '照你说的再改一轮（不说也行，会再试一次）。');
    if (/动了别的模块的文件夹/.test(text)) return result('retry', '写代码的 AI 改到了别的模块，这是不允许的。', '提醒它只改自己的部分，再试一次。');
    if (NET.test(text)) return result('retry', '网络好像断了一下。', again, { cause: 'net' });
    if (BUSY.test(text)) return result('retry', who + ' 那边现在太忙，没接住这次请求。', again, { cause: 'busy' });
    if (/互相等待/.test(text)) return result('none', '有几个模块在互相等对方先做完，卡住了。', '', { cause: 'wait' });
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

  // ---- 说一句话就能改: which module a sentence after delivery is about ----------------------------------------------------------
  // Character pairs of the meaningful words (the same idea as habits.js), and a few everyday words that point at the look of a page.
  const pairsOf = t => {
    const s = String(t || '').toLowerCase().replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()【】\[\]{}<>《》—\-_/\\|]+/g, '');
    const out = new Set();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const LOOK = /按钮|颜色|字|大一点|小一点|好看|页面|界面|布局|图标|样式|显示|对齐|间距|背景|动画/;
  const LOOK_MODULE = /界面|页面|首页|显示|展示|样式|前端|外观|布局|图表/;

  // text: what the user said; modules: [{index, name, what, folder, parts: [{name, what, file}], done}]. Returns {index, sure, others}:
  // the module it most likely is about (sure: clearly more than the others), and the rest in order, for the user to pick another.
  function locate(text, modules) {
    const said = pairsOf(text);
    const scored = (modules || []).map(m => {
      const words = [m.name, m.what, m.folder, ...(m.parts || []).flatMap(p => [p.name, p.what, p.file])].filter(Boolean).join(' ');
      const theirs = pairsOf(words);
      let both = 0;
      for (const p of said) if (theirs.has(p)) both += 1;
      let score = said.size ? both / said.size : 0;
      if (LOOK.test(text) && LOOK_MODULE.test(m.name + m.what)) score += 0.25;
      for (const p of m.parts || []) if (p.name && String(text).toLowerCase().includes(String(p.name).toLowerCase())) score += 0.5;
      if (m.name && String(text).includes(m.name)) score += 1;
      return { index: m.index, score };
    }).sort((a, b) => b.score - a.score || a.index - b.index);
    if (!scored.length) return null;
    const [first, second] = scored;
    return { index: first.index, sure: first.score > 0 && (!second || first.score >= second.score + 0.15), others: scored.slice(1).map(s => s.index) };
  }

  // ---- 花了多少: what each AI did for one request, and how much of its quota went ----------------------------------------------------
  // spent: [{provider, writes, reviews, seconds, models}] (the work ledger); names: id -> name; before / after: id -> a quota reading
  // ({status, windows: [{label, usedPercent}]}) from when the work started and now. Returns [{provider, name, words, quota}].
  function cost(spent, names = {}, before = {}, after = {}) {
    return (spent || []).map(p => {
      const jobs = [p.writes ? '写了 ' + p.writes + ' 次' : '', p.reviews ? '检查了 ' + p.reviews + ' 次' : ''].filter(Boolean).join('、');
      const minutes = Math.round((p.seconds || 0) / 60);
      const words = jobs + (minutes ? '，用了约 ' + minutes + ' 分钟' : p.seconds ? '，不到 1 分钟' : '');
      let quota = '';
      const a = before[p.provider], b = after[p.provider];
      if (a && b && a.status === 'ok' && b.status === 'ok') {
        const deltas = (b.windows || []).map(w => {
          const old = (a.windows || []).find(x => x.label === w.label);
          return old ? { label: w.label, used: w.usedPercent - old.usedPercent, left: 100 - w.usedPercent } : null;
        }).filter(d => d && d.used >= 0).sort((x, y) => y.used - x.used);
        const d = deltas[0];
        if (d) quota = d.used > 0 ? d.label + '额度用了 ' + d.used + '%，还剩 ' + d.left + '%' : d.label + '额度几乎没动，还剩 ' + d.left + '%';
      } else if (b && b.status === 'ok' && (b.windows || []).length) {
        const w = [...b.windows].sort((x, y) => y.usedPercent - x.usedPercent)[0];
        quota = w.label + '额度还剩 ' + (100 - w.usedPercent) + '%';
      }
      return { provider: p.provider, name: names[p.provider] || p.provider, words, quota, writes: p.writes, reviews: p.reviews, seconds: p.seconds };
    });
  }

  function reviewNotice(work) {
    return work.degraded_review ? '同厂商降级盲审 · 使用不同型号的独立会话' : '';
  }

  const api = { diagnose, delivery, reviewNotice, quotaBack, backWords, providerIn, OPENABLE, locate, cost };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Friendly = Object.freeze(api);
})(typeof window === 'undefined' ? globalThis : window);
