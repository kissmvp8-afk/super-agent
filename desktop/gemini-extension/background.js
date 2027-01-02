'use strict';
// Assign one fresh Gemini tab to a job. The desktop ledger owns the job, the extension only remembers which tab/thread it may use.
const HOME = 'https://gemini.google.com/app';
const LOCAL = 'http://127.0.0.1:19483/v1/';
const notes = {
  signin: '请在 Gemini 登录你的账号后再试', quota: 'Gemini 的研究额度已用完',
  challenge: 'Gemini 需要你在浏览器中完成验证', membership: '请在 Gemini 查看会员权限',
  mode: '当前 Gemini 页面无法确认已选深度研究', input: 'Gemini 输入界面有变化，课题没有送出',
  changed: '研究页已切换，无法确认仍是这条课题', ambiguous: '无法确认上一操作是否已送达，请核对原 Gemini 研究页',
  report: '网页报告未能核对，可能含有私人链接或缺少完整正文，请查看原研究页',
  page: 'Gemini 页面暂时无法识别，请检查原研究页', long: '研究报告超过了可接收的篇幅',
};
const QUIET_MS = 120000;
const geminiPage = /^(https:\/\/gemini\.google\.com\/(?:u\/(?:0|[1-9][0-9]{0,7})\/)?app)(?:\/([a-zA-Z0-9_-]{1,160}))?$/;
const homeFor = url => typeof url === 'string' && geminiPage.exec(url)?.[1];
const threadUrl = url => typeof url === 'string' && geminiPage.exec(url)?.[2] ? url : null;
async function pairingHome() {
  // Only at the user's pairing click, ask for the active tab if it belongs to Gemini. Retain just its account path.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true, url: 'https://gemini.google.com/*' });
  return homeFor((tab?.url || '').split(/[?#]/)[0].replace(/\/$/, '')) || HOME;
}
const storage = chrome.storage.local;
const privacy = storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const save = cursor => storage.set({ cursor });
let inFlight;
let tokenUpdates = Promise.resolve();
function updatePairing(update) {
  const change = tokenUpdates.then(update);
  tokenUpdates = change.catch(() => {});
  return change;
}
let phase = 'idle', problem = null;
async function post(route, value, token) {
  const res = await fetch(LOCAL + route, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8500),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(value),
  });
  if (!res.ok) {
    if (token && res.status === 401) {
      await updatePairing(async () => {
        if ((await storage.get('token')).token === token) {
          await storage.remove('token');
          await chrome.alarms.clear('research');
        }
      });
    }
    throw Object.assign(new Error('local'), { status: res.status });
  }
  return res.json();
}
async function drive() {
  await privacy;
  const stored = await storage.get(['token', 'cursor', 'accountHome']);
  if (!stored.token) { phase = 'idle'; return; }
  const { job } = await post('next', {}, stored.token);
  if (!job) { phase = 'idle'; problem = null; return; }
  if (typeof job.id !== 'string' || typeof job.question !== 'string' || !job.question.trim() ||
      !['queued', 'prepared', 'started'].includes(job.phase) || !['normal', 'deep'].includes(job.mode || 'deep')) return;
  const event = async (type, extra = {}) => {
    const ack = await post('event', { id: job.id, type, ...extra }, stored.token);
    if (ack?.ok !== true) throw new Error('missing acknowledgement');
  };
  let cursor = stored.cursor?.id === job.id ? stored.cursor : null;
  async function block(kind) {
    const reason = notes[kind] || notes.page;
    await event('blocked', { reason, ...(cursor?.url && { url: cursor.url }) });
    phase = 'blocked'; problem = reason;
  }
  // A tab that never finishes loading, or whose page no longer answers us: after a while that is a page that does not work,
  // and the desktop has to hear it. It used to be asked again every 30 seconds for good.
  async function quiet(yes) {
    if (!yes) { if (cursor.quiet) { delete cursor.quiet; await save(cursor); } return false; }
    if (!cursor.quiet) { cursor.quiet = Date.now(); await save(cursor); }
    return Date.now() - cursor.quiet > QUIET_MS;
  }
  phase = job.phase === 'started' ? 'working' : 'waiting'; problem = null;
  const target = threadUrl(job.url);
  if (job.url && !target) return block('changed');
  // On restoration only the server-pinned thread may be reopened after a submission. Never find/read other user tabs.
  if (!cursor) {
    if (job.phase !== 'queued' && !target) return block('ambiguous');
    const home = homeFor(stored.accountHome) || HOME;
    if (target && homeFor(target) !== home) return block('changed');
    cursor = { id: job.id, home, url: target, tab: null, opened: Date.now(), attempted: job.phase !== 'queued' };
    await save(cursor);
  }
  // Cursors created before multi-account pairing were opened at /app. Re-pairing changes only future tasks.
  const home = cursor.home || HOME;
  if (homeFor(home) !== home || (target && homeFor(target) !== home) ||
      (cursor.url && (!threadUrl(cursor.url) || homeFor(cursor.url) !== home)) ||
      (target && cursor.url && target !== cursor.url)) return block('changed');
  let tab = cursor.tab == null ? null : await chrome.tabs.get(cursor.tab).catch(() => null);
  if (!tab) {
    if (cursor.attempted && !(target || cursor.url)) return block('ambiguous');
    tab = await chrome.tabs.create({ url: target || cursor.url || home, active: false });
    cursor.tab = tab.id;
    await save(cursor);
    setTimeout(wake, 700);
    return;
  }
  if (tab.status !== 'complete') {
    if (await quiet(true)) return block('page');
    // Only poll the tab we just opened; ordinary browser navigation never wakes the extension.
    if (Date.now() - cursor.opened < 10000) setTimeout(wake, 750);
    return;
  }
  const address = (tab.url || '').split(/[?#]/)[0].replace(/\/$/, '');
  if (homeFor(address) !== home) return block(address.startsWith('https://accounts.google.com/') || !address ? 'signin' : 'changed');
  const send = async action => {
    let answer;
    try {
      answer = await chrome.tabs.sendMessage(tab.id, {
        scope: 'super-agent-research', action, home, question: job.question, url: target || cursor.url, mode: job.mode || 'deep',
      }, { frameId: 0 });
    } catch (error) {
      if (await quiet(true)) return { blocked: 'page' };
      throw error;
    }
    await quiet(false);
    return answer;
  };
  if (job.phase === 'queued' && !cursor.attempted) {
    if (address !== home) return block('changed');
    const ready = await send('prepare');
    if (!ready?.ready) return block(ready?.blocked || 'page');
    await event('prepared');
    cursor.attempted = true; cursor.sentAt = Date.now();
    await save(cursor);  // A lost acknowledgement or a stopped worker cannot send another copy.
    const result = await send('submit');
    if (result?.blocked) return block(result.blocked);
    setTimeout(wake, 700);
    return;
  }
  // 'prepared' may mean that the process stopped before, during, or just after the click. Observe only until the exact user turn exists.
  const observed = await send('inspect');
  if (!observed) return;
  if (observed.blocked) return block(observed.blocked);
  if (observed.url) {
    if (!threadUrl(observed.url) || homeFor(observed.url) !== home || (cursor.url && cursor.url !== observed.url)) return block('changed');
    if (!cursor.url) { cursor.url = observed.url; await save(cursor); }
  }
  if (observed.stage === 'pending') {
    // A generated plan may take time. An unchanged blank home cannot confirm delivery.
    if (!cursor.url && Date.now() - (cursor.sentAt || cursor.opened) >= 120000) await block('ambiguous');
    else if (cursor.url && Date.now() - cursor.opened >= 2 * 60 * 60 * 1000) await block('page');
    return;
  }
  if (!cursor.url) return block('ambiguous');
  if (observed.stage === 'plan') {
    if (job.phase === 'started' || cursor.startIssued) {
      if (Date.now() - (cursor.startIssued || cursor.opened) > 120000) await block('ambiguous');
      return;
    }
    cursor.startIssued = Date.now();
    await save(cursor);  // Store intent before clicking; a plan left on screen after a crash is never clicked a second time.
    const result = await send('start');
    if (result?.blocked) return block(result.blocked);
    setTimeout(wake, 700);
    return;
  }
  if (observed.stage === 'ready') {
    if (job.phase !== 'started' && !cursor.startIssued) return block('changed');
    if (!cursor.openedReport) {
      cursor.openedReport = true;
      await save(cursor);
      await send('open-report');
      setTimeout(wake, 700);
    } else if (Date.now() - (cursor.startIssued || cursor.opened) > 2 * 60 * 60 * 1000) await block('page');
    return;
  }
  if (!['working', 'report'].includes(observed.stage)) return;
  if (observed.stage === 'report' && job.phase !== 'started' && !cursor.startIssued) return block('changed');
  if (job.phase !== 'started') await event('started', { url: cursor.url });
  phase = 'working';
  if (observed.stage === 'report') {
    try { await event('report', { url: cursor.url, text: observed.text, links: observed.links }); }
    catch (error) {
      if (error.status === 400 || error.status === 413) return block('report');
      throw error;
    }
    await storage.remove('cursor');
    phase = 'idle';
  }
}
function wake() {
  if (!inFlight) inFlight = drive().catch(error => {
    problem = error.status === 401 || error.status === 403 ? '请在设置里重新配对 Gemini 研究助手' : '暂时无法连接，请检查 Super Agent 和研究页';
    phase = 'waiting';
  }).finally(() => { inFlight = null; });
  return inFlight;
}
async function restorePolling() {
  const paired = await updatePairing(async () => {
    await privacy;
    if (!(await storage.get('token')).token) {
      await chrome.alarms.clear('research');
      return false;
    }
    await chrome.alarms.create('research', { periodInMinutes: 0.5 });
    return true;
  });
  if (paired) wake();
}
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'research') wake(); });
chrome.runtime.onStartup.addListener(restorePolling);
chrome.runtime.onInstalled.addListener(restorePolling);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return;
  const run = async () => {
    await privacy;
    if (message?.type === 'pair') {
      const code = String(message.code || '').trim();
      if (!code || code.length > 200) return { ok: false, error: '请填写电脑设置里显示的配对码' };
      try {
        const accountHome = await pairingHome();
        const { token } = await post('pair', { code });
        if (typeof token !== 'string' || !token || token.length > 2048) throw new Error('pair');
        await updatePairing(async () => {
          await storage.set({ token, accountHome });
          await chrome.alarms.create('research', { periodInMinutes: 0.5 });
        });
        problem = null; wake();
        return { ok: true };
      } catch { return { ok: false, error: '配对未完成，请确认 Super Agent 已打开并核对配对码' }; }
    }
    if (message?.type === 'status') {
      const { token } = await storage.get('token');
      return { paired: Boolean(token), phase, error: problem };
    }
  };
  run().then(reply, () => reply({ ok: false, error: '浏览器暂时无法保存配对状态' }));
  return true;
});
