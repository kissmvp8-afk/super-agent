'use strict';
// 灵动岛跟到桌面顶上（2026-12-22 用户选的）：主窗口不在最前面或最小化了，屏幕顶部正中浮一颗和顶栏里一样的胶囊。
// 软件里看得到胶囊，这里就有（2026-12-23 用户选的）：有活画图，有事写「待你处理 N」，有停着的就有一颗「继续」，都没有就写软件里那颗上的字（rest，例如托管档位）。
// 它自己什么都不算：画什么由主窗口的页面告诉它（isle:desk），点了什么交回主窗口的页面去办（isle:act → isle:acted），
// 所以「就地选」走的是和软件里同一条路。
// 只有「请你定夺」（chat-ask.js：开工范围、放进项目、付款、红线）不经过页面：问题由主进程直接画在这里，只认落在这颗胶囊自己窗口里的真人
// 点击，点一下就算（2026-12-25 用户选的：红线也在灵动岛上点一下就算）。它排在别的卡片前面，点「稍后」收回去还留着。
//   register({ handle, send, getWindow, settings, asks (chat-ask.js), electron: { BrowserWindow, ipcMain, screen } }) -> { watch(window), refresh(), say(message), showing() }
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PAGE = path.join(__dirname, 'renderer', 'desk-isle.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const AWAY_MS = 700;        // switching past the window for a moment does not bring it out
const ANSWER_MS = 20000;
const WIDTH = 560, HEIGHT = 540, SMALL = 64;   // the page leaves 6px above the capsule (desk-isle.css), for its glow and for the card to unfold in
const words = (v, n) => String(v ?? '').slice(0, n);
const { REAL_INPUT } = require('./chat-ask');

// One 「请你定夺」 as a card. The way out stays last; order says which button each option is. A share card (share-offers.js) offers
// everything that was not held back, by name.
function askCard(ask) {
  const order = [...ask.buttons.keys()].filter(i => i !== ask.cancelId).concat(ask.cancelId), red = ask.level === 'red';
  const share = ask.share ? ask.share.items.filter(i => !i.held) : null;
  const main = red || ask.defaultId === ask.cancelId ? -1 : order.indexOf(ask.defaultId);
  return { id: 'ask:' + ask.id, order, picked: share ? ask.share.items.flatMap((x, i) => (x.held ? [] : [i])) : null,
    card: { id: 'ask:' + ask.id, ask: true, red, question: ask.message, where: red ? '红线，每次都问' : share ? '分享到愚公' : '请你定夺', projectName: '', why: '', later: false, opens: false,
      recommended: main >= 0 ? main : null, live: null, unfolded: true,
      detail: share ? [...share.map(i => '· ' + [i.kind, i.name].filter(Boolean).join('：')), ask.share.foot].filter(Boolean).join('\n') : ask.detail,
      options: order.map(i => ({ label: i !== ask.cancelId && share ? ask.buttons[i] + ' ' + share.length + ' 件' : ask.buttons[i], consequence: '', reasons: [] })) } };
}

// Only what the capsule draws goes over to its page.
function clean(view) {
  const live = l => (l && typeof l === 'object' && ['curve', 'cells', 'bars'].includes(l.kind) ? l : null);
  const items = (Array.isArray(view?.items) ? view.items : []).slice(0, 4).filter(i => live(i?.live))
    .map(i => ({ id: words(i.id, 200), project: words(i.project, 80), floorName: words(i.floorName, 80), level: Number.isInteger(i.level) ? i.level : null, live: i.live, need: i.need === true }));
  const card = cleanCard(view?.card, live);
  const held = (Array.isArray(view?.held?.items) ? view.held.items : []).map(i => ({ id: words(i?.id, 200), name: words(i?.name, 40), project: words(i?.project, 80) }));
  return { items, card, held: { items: held },   // every one of them: the list on the capsule leaves none out
    waits: Number.isInteger(view?.waits) ? view.waits : 0, seen: view?.seen === true, rest: words(view?.rest, 40) };
}
function cleanCard(c, live) {
  return c && Array.isArray(c.options) && c.options.length ? { id: words(c.id, 300), question: words(c.question, 300), where: words(c.where, 120), projectName: words(c.projectName, 80),
    why: words(c.why, 300), later: c.later === true, opens: c.opens === true, recommended: Number.isInteger(c.recommended) ? c.recommended : null, live: live(c.live), detail: words(c.detail, 4000),
    options: c.options.slice(0, 4).map(o => ({ label: words(o?.label, 60), consequence: words(o?.consequence, 240), reasons: (Array.isArray(o?.reasons) ? o.reasons : []).slice(0, 6).map(r => words(r, 40)) })) } : null;
}

function register({ handle, send, getWindow, settings, asks = null, electron: { BrowserWindow, ipcMain, screen } }) {
  let desk = null, ready = false, view = clean(null), away = false, timer = null, size = 'small', token = 0;
  const waiting = new Map();   // token -> resolve
  const asked = () => (asks ? asks.list() : []).map(askCard);
  const whole = () => ({ ...view, asks: asked().map(a => a.card) });   // what the page said, and what the app itself asks
  const wanted = () => away && settings.deskIsle && Boolean((asks && asks.list().length) || view.items.length || view.card || view.waits || view.held.items.length || view.rest);
  const alive = () => desk && !desk.isDestroyed();

  function place() {
    if (!alive()) return;
    const main = getWindow(), at = main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
    const { x, y, width } = at.workArea;
    desk.setBounds({ x: Math.round(x + (width - WIDTH) / 2), y, width: WIDTH, height: size === 'small' ? SMALL : HEIGHT });
  }
  function create() {
    ready = false;
    desk = new BrowserWindow({ width: WIDTH, height: SMALL, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true, title: 'Super Agent',
      webPreferences: { preload: path.join(__dirname, 'desk-isle-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
    desk.setAlwaysOnTop(true, 'floating');
    desk.setVisibleOnAllWorkspaces?.(true, { skipTransformProcessType: true });
    // the clear part around the capsule lets clicks through to what is under it (Linux cannot tell the page where the pointer is then)
    if (process.platform !== 'linux') desk.setIgnoreMouseEvents(true, { forward: true });
    desk.webContents.on('input-event', (_event, input) => { if (REAL_INPUT.test(input?.type || '')) asks?.input('desk'); });   // only this lets an ask be answered here
    desk.on('closed', () => { desk = null; ready = false; });
    desk.loadFile(PAGE);
  }
  function update() {
    if (!wanted()) {
      if (alive() && desk.isVisible()) { desk.webContents.send('desk-isle:view', null); desk.hide(); }
      return;
    }
    if (!alive()) { create(); return; }   // it asks for the view once its page is up
    if (!ready) return;
    desk.webContents.send('desk-isle:view', whole());
    if (!desk.isVisible()) { place(); desk.showInactive(); }
  }
  function setAway(yes) {
    clearTimeout(timer);
    if (!yes) { away = false; update(); return; }
    timer = setTimeout(() => { away = true; update(); }, AWAY_MS);
    timer.unref?.();
  }
  function bringMain() {
    const main = getWindow();
    if (!main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  }
  function ask(message, wait = ANSWER_MS) {
    const id = ++token;
    return new Promise(resolve => {
      const late = setTimeout(() => { waiting.delete(id); resolve({ how: 'error', words: '软件没有回应，打开它看一眼' }); }, wait);
      waiting.set(id, answer => { clearTimeout(late); waiting.delete(id); resolve(answer); });
      send('isle:act', { token: id, ...message });
    });
  }

  // from the main window's page
  handle('isle:desk', next => { view = clean(next); update(); });
  handle('isle:acted', (id, answer) => {
    waiting.get(id)?.({ how: ['done', 'asked', 'reason', 'open', 'error'].includes(answer?.how) ? answer.how : 'error', words: words(answer?.words, 300) });
  });
  handle('isle:desk-on', on => {
    if (typeof on === 'boolean') { settings.setDeskIsle(on); update(); }
    return settings.deskIsle;
  });

  // from the capsule's own page, and nobody else's
  const ours = event => alive() && event.sender === desk.webContents && event.senderFrame?.url === PAGE_URL;
  const on = (channel, fn) => ipcMain.handle(channel, (event, ...args) => { if (!ours(event)) throw new Error('refused'); return fn(...args); });
  on('desk-isle:ready', () => { ready = true; update(); });
  on('desk-isle:over', yes => { if (process.platform !== 'linux') desk.setIgnoreMouseEvents(yes !== true, { forward: true }); });
  on('desk-isle:size', next => { size = next === 'big' ? 'big' : 'small'; place(); });
  // 「请你定夺」 is answered here, not by the app's page
  function answerAsk(id, option) {
    const one = asked().find(a => a.id === id);
    if (!one) return { how: 'error', words: '这个问题已经答过或者不在了' };
    if (!Number.isInteger(option) || !(option in one.order)) throw new Error('refused');
    if (asks.list().find(a => 'ask:' + a.id === id)?.free === one.order[option] && asks.write(id.slice(4))) { bringMain(); return { how: 'open', words: '' }; }   // their own words: written in the app
    try { asks.answer(id.slice(4), one.order[option], 'desk', one.picked); return { how: 'done', words: '' }; }
    catch (error) { return { how: 'error', words: words(error.message, 300) }; }
  }
  on('desk-isle:act', async (act, id, option, reason) => {
    if (!['pick', 'later', 'open', 'back', 'go-on', 'go-on-all'].includes(act)) throw new Error('refused');
    if (act === 'back') { bringMain(); return { how: 'done', words: '' }; }   // the app as it was left
    if (typeof id === 'string' && id.startsWith('ask:')) {
      if (act === 'pick') return answerAsk(id, option);
      if (act === 'open') bringMain();
      return { how: 'done', words: '' };
    }
    if (act === 'open') bringMain();
    const answer = await ask({ act, id: id === null ? null : words(id, 300), option: Number.isInteger(option) ? option : null, reason: Number.isInteger(reason) ? reason : null },
      act === 'go-on-all' ? ANSWER_MS * Math.max(1, view.held.items.length) : ANSWER_MS);   // the page takes them one after another
    if (['pick', 'go-on', 'go-on-all'].includes(act) && (answer.how === 'reason' || answer.how === 'open')) bringMain();   // it goes on in the app
    return answer;
  });

  return {
    watch(main) {
      main.on('blur', () => setAway(true));
      // minimized or hidden is away whether or not the system also says the window lost the keyboard
      main.on('minimize', () => setAway(true));
      main.on('hide', () => setAway(true));
      main.on('focus', () => { if (!main.isMinimized()) setAway(false); });
      for (const back of ['restore', 'show']) main.on(back, () => { if (main.isFocused()) setAway(false); });
      main.on('closed', () => { clearTimeout(timer); if (alive()) desk.destroy(); });   // it never keeps the app open by itself
    },
    refresh: update,
    showing: () => away && settings.deskIsle,
    say(message) {
      if (!alive() || !ready || !desk.isVisible() || !message?.text) return;
      desk.webContents.send('desk-isle:say', { text: words(message.text, 300), tone: ['ok', 'warn', 'coin', 'swap'].includes(message.tone) ? message.tone : 'swap', keep: true });
    },
    state: () => ({ visible: Boolean(alive() && desk.isVisible()), size, view }),
  };
}
module.exports = { register, clean, askCard };
