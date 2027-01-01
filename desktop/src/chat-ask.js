'use strict';
// 对话框里的权限请求（2026-12-16 用户：「权限的话和 Gemini 这个一样做到对话框里面」）。
//
// 以前每件要你点头的事（开工、批准范围、放进项目文件夹、退回版本、公开经验、删旧版本……）都弹一个系统原生对话框。现在它们落在聊天框
// 正上方的一张卡片里，像 Antigravity / Gemini 那样：一句话说清要做什么，展开看细节，几个按钮就地回答。
//
// 安全底线照旧，只是换了地方：
//   · 问题只在主进程生成和保管：一次性的随机 id，答一次就作废；页面只能对「主进程正在等的那一问」回答，选项序号必须在按钮范围内。
//   · 页面上的回答必须紧跟真人的鼠标、触控或键盘输入（webContents 的 input-event，页面脚本伪造的 click() 不会产生它），而且卡片
//     出现后要先停留一小会儿（MIN_SHOWN_MS），一个正在半路的点击落不到刚冒出来的卡片上。
//   · 红线（type: 'warning' 或 redline: true：删除、退回、高风险改动）在你自己配对、有开工权限的手机上也能点（2026-12-26 用户「红线手机上也要能点」）。
//     成员的手机和飞书仍然不能。
//   · 人在别的程序里时，同一问也长在桌面顶上的灵动岛里（desk-isle.js），就地点一下就算，红线也一样（2026-12-25 用户选的）。
//     那颗的回答只认落在它自己窗口里的真人点击，和主窗口的各算各的。
//   · 页面还没准备好（没装上卡片、窗口没了），或者调用方要 native: true，就回到原来的原生对话框，绝不默认同意。
//   · 测试里替换了 dialog.showMessageBox 的（e2e 全是这样），照用替换后的那个，行为和以前一模一样。
//
//   · 实例澄清的卡片带着例子（opts.example，decision-cards.js）；opts.free 是「都不对」那颗按钮，点它时可以带一句自己的话（said）。
//     opts.folder 是哪个项目问的，只留在主进程，记账时用。
//
//   · 分享到愚公的卡片带着逐件清单（opts.share，share-offers.js）：回答时带上勾着的几件，主进程只认清单里没被扣下的。
//
// 用法：main.js 建一个 ask = ChatAsk.create({ dialog, getWindow, send })，把 ask.dialog 当成 dialog 传给各处；它的 showMessageBox
// 返回值和原生的一样（{ response, checkboxChecked }），调用方不用改。

const crypto = require('node:crypto');
const { redline, remoteAllowed } = require('./permits');
const { exampleView } = require('./decision-cards');

const MIN_SHOWN_MS = 350;      // 卡片出现后多久才接受回答
const INPUT_FRESH_MS = 3000;   // 回答前多久之内要有真人输入
const MAX_PENDING = 30;        // 同时挂着的问题上限（再多就走原生对话框）
const TEXT_MAX = 4000, SAID_MAX = 500;

const clip = (v, n = TEXT_MAX) => String(v ?? '').slice(0, n);
// what a share card lists: each thing, what was hidden in it, and its whole text; held = kept out, cannot be ticked
const shareView = v => ({ foot: clip(v.foot, 200), always: v.always === true, items: v.items.slice(0, 10).map(i => ({ kind: clip(i.kind, 10), name: clip(i.name, 120), note: clip(i.note, 160),
  held: Boolean(i.held), text: i.held ? '' : String(i.text ?? '') })) });

function create({ dialog, getWindow, send, onChange = () => {}, onAnswer = () => {}, onDesk = () => false, now = () => Date.now() } = {}) {
  if (!dialog || typeof dialog.showMessageBox !== 'function') throw new Error('chat-ask needs dialog');
  const original = dialog.showMessageBox;
  const pending = new Map();   // id -> { view, resolve, cancelId, red, createdAt }
  let readyFor = null;         // the webContents id of the page whose dock is mounted
  const lastInput = { page: 0, desk: 0 };   // the last real input in the app's page, and in the capsule on the desktop

  const win = () => { const w = getWindow?.(); return w && !w.isDestroyed?.() ? w : null; };
  const pageReady = () => { const w = win(); return Boolean(w && readyFor !== null && w.webContents && w.webContents.id === readyFor && !w.webContents.isDestroyed?.()); };
  const list = () => [...pending.values()].map(p => p.view).sort((a, b) => a.at - b.at);
  const changed = () => { const items = list(); try { send?.('ask:changed', items); } catch {} try { onChange(items); } catch {} };

  function settle(id, response, extra = {}) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    clearTimeout(p.timer);
    p.signal?.removeEventListener('abort', p.cancel);
    p.resolve({ response, checkboxChecked: false, ...extra });
    changed();
    return true;
  }

  async function showMessageBox(a, b) {
    const opts = (b === undefined && a && !a.webContents && typeof a === 'object') ? a : (b || {});
    // a test replaced dialog.showMessageBox: keep answering through it, exactly as before
    if (dialog.showMessageBox !== original) return dialog.showMessageBox(...(b === undefined ? [a] : [a, b]));
    const buttons = Array.isArray(opts.buttons) && opts.buttons.length ? opts.buttons.map(x => clip(x, 60)) : ['好'];
    if (opts.native || !pageReady() || pending.size >= MAX_PENDING) return original.call(dialog, ...(b === undefined ? [a] : [a, b]));
    const proposal = opts.proposal;
    const id = proposal?.proposalId || crypto.randomBytes(12).toString('hex');
    if (pending.has(id)) throw new Error('这次确认已经在等待回答');
    const cancelId = Number.isInteger(opts.cancelId) && opts.cancelId >= 0 && opts.cancelId < buttons.length ? opts.cancelId : buttons.length - 1;
    const defaultId = Number.isInteger(opts.defaultId) && opts.defaultId >= 0 && opts.defaultId < buttons.length ? opts.defaultId : cancelId;
    const red = opts.redline === true || opts.type === 'warning' || redline(opts.category) || redline(opts.permitCategory);
    const at = now();
    const category = opts.permitCategory || opts.category;
    const view = { id, at, ...(Number.isSafeInteger(opts.fileCount) ? { summary: '涉及 ' + opts.fileCount + ' 个文件。' } : {}), ...(category ? { category } : {}), message: clip(opts.message, 400), detail: clip(opts.detail), buttons, defaultId, cancelId,
      level: red ? 'red' : opts.type === 'info' ? 'info' : 'ask', ...(opts.share ? { share: shareView(opts.share) } : {}),
      ...(exampleView(opts.example) ? { example: exampleView(opts.example) } : {}), ...(Number.isInteger(opts.free) && opts.free >= 0 && opts.free < buttons.length ? { free: opts.free } : {}) };
    if (proposal) {
      const { proposalId, targetDigest, reviewDigest, expiresAt } = proposal;
      view.proposal = { proposalId, targetDigest, reviewDigest, expiresAt };
    }
    return new Promise(resolve => {
      const timer = proposal && setTimeout(() => settle(id, cancelId, { expired: true }), proposal.expiresAt - at);
      timer?.unref();
      const signal = opts.signal, cancel = () => settle(id, cancelId);
      pending.set(id, { view, resolve, cancelId, red, createdAt: at, timer, signal, cancel, folder: typeof opts.folder === 'string' ? opts.folder : null });
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      changed();
      const w = win(), from = b === undefined ? null : a;
      if (onDesk()) return;   // the capsule on the desktop is out: the question is there, nothing has to come forward
      // asked from another window (the browser pane): bring the chat forward, as a native dialog on the main window would
      try { if (w && from && from !== w) w.focus?.(); else if (w && !w.isFocused?.()) w.flashFrame?.(true); } catch {}
    });
  }

  // The page says its dock is mounted (and again after a reload): it gets what is waiting.
  function ready(webContentsId) {
    readyFor = Number.isInteger(webContentsId) ? webContentsId : null;
    return list();
  }

  // A real mouse, touch or key event reached the page, or the capsule on the desktop (webContents 'input-event').
  function input(where = 'page') { lastInput[where] = now(); }
  // the person just clicked or typed: for a switch that gives a standing yes
  const touched = () => now() - Math.max(lastInput.page, lastInput.desk) <= INPUT_FRESH_MS;

  // via 'page': the computer's card; via 'desk': the capsule on the desktop; via 'phone': a paired phone (phone.js checks its start permission).
  function answer(id, index, via = 'page', picked = null, always = false, said = null) {
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) throw new Error('refused');
    const p = pending.get(id);
    if (!p) throw new Error('这个问题已经答过或者不在了');
    if (p.view.proposal && now() >= p.view.proposal.expiresAt) {
      settle(id, p.cancelId, { expired: true });
      throw new Error('提案已失效，请重新确认');
    }
    if (!Number.isInteger(index) || index < 0 || index >= p.view.buttons.length) throw new Error('refused');
    let extra = {};
    if (p.view.share && index !== p.cancelId) {   // which of the listed things: only ones on the card, never one held back
      const items = p.view.share.items;
      if (!Array.isArray(picked) || picked.some(i => !Number.isInteger(i) || !items[i] || items[i].held)) throw new Error('refused');
      if (!picked.length) throw new Error('先勾上要分享的');
      extra = { picked: [...new Set(picked)], ...(always === true && p.view.share.always ? { always: true } : {}) };   // 以后默认分享: only with a yes, only when the card offered it
    }
    if (typeof said === 'string' && said.trim() && index === p.view.free) extra.said = said.trim().slice(0, SAID_MAX);
    if (via === 'feishu') {
      if (p.red || !remoteAllowed(p.view.category) || p.view.share) throw new Error('这件事请在电脑或手机上确认');
    } else if (via !== 'phone') {
      const t = now(), at = lastInput[via === 'desk' ? 'desk' : 'page'];
      if (t - p.createdAt < MIN_SHOWN_MS || at < p.createdAt + MIN_SHOWN_MS || t - at > INPUT_FRESH_MS) throw new Error('请直接点卡片上的按钮');
    }
    const w = win();
    try { w?.flashFrame?.(false); } catch {}
    if ((via === 'phone' || via === 'feishu') && p.view.category) extra.via = via;
    const ok = settle(id, index, extra);
    if (ok) try { onAnswer(p.view, index, via, { folder: p.folder, said: extra.said || '' }); } catch {}   // 决定账本（decision-log.js）: only a real answer, never a cancel
    return ok;
  }

  // 「自己说」 was pressed on the desktop's capsule, where nothing can be written: the app's own card opens its line for it (ask-card.js).
  function write(id) {
    const p = pending.get(id);
    if (!p || !Number.isInteger(p.view.free)) return false;
    p.view.write = true;
    changed();
    return true;
  }

  // The window is going away: every open question gets its cancel answer (the same as closing a native dialog).
  function cancelAll() { for (const [id, p] of [...pending]) settle(id, p.cancelId, p.view.share ? { closed: true } : {}); readyFor = null; }

  const proxy = {
    showMessageBox,
    showMessageBoxSync: (...args) => dialog.showMessageBoxSync(...args),
    showOpenDialog: (...args) => dialog.showOpenDialog(...args),
    showOpenDialogSync: (...args) => dialog.showOpenDialogSync(...args),
    showSaveDialog: (...args) => dialog.showSaveDialog(...args),
    showSaveDialogSync: (...args) => dialog.showSaveDialogSync(...args),
    showErrorBox: (...args) => dialog.showErrorBox(...args),
  };
  return { dialog: proxy, isReady: pageReady, ready, input, touched, answer, write, list, cancelAll, get pending() { return pending.size; } };
}

// A question an AI puts with its choices (lead-tools.js) as a card: the index of the button, { said } for the one that takes the person's own
// words, or null: 你来定, also what closing the card means. A question with a way out of its own (cancelId) gets no 你来定.
const picker = show => async q => {
  const out = Number.isInteger(q.cancelId) ? q.cancelId : q.buttons.length;
  const { response, said } = await show({ type: 'question', message: q.message, detail: q.detail, buttons: out < q.buttons.length ? q.buttons : [...q.buttons, '你来定'],
    defaultId: q.recommended, cancelId: out, noLink: true, folder: q.folder, example: q.example, free: q.free });
  if (response === q.free) return { said: said || '' };
  return response < q.buttons.length ? response : null;
};

// webContents 'input-event' types that only a person makes
const REAL_INPUT = /^(mouse(Down|Up)|rawKeyDown|keyDown|keyUp|char|touch(Start|End)|gestureTap)$/;

module.exports = { create, picker, REAL_INPUT, MIN_SHOWN_MS, INPUT_FRESH_MS };
