'use strict';
// The 浏览器小窗's bar: an address line, one box to hand a task to the AI, and while it works what it is doing with 「我来」 and 「停止」.
(() => {
  const $ = id => document.getElementById(id);
  const api = window.browserBar;
  let state = {};
  let editingUrl = false;
  const M = window.Motion;
  const PANES = ['ask', 'live', 'asking', 'blocked', 'result'];
  let pane = '';

  // The second row is one place: what stood there fades, what comes next fades in over it. Nothing moves.
  function turn(next) {
    const old = pane && pane !== next ? $(pane) : null;
    if (old) M.leave(old);
    for (const id of PANES) $(id).hidden = id !== next;
    if (old) M.animate($(next), [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out', delay: M.ms('press') / 2, fill: 'backwards' });
    pane = next;
    return Boolean(old);
  }
  // A sentence that changes while it is being read (what the AI does now)
  function say(node, text, quiet) {
    if (node.textContent === text) return;
    if (!quiet) M.leave(node);
    node.textContent = text;
    if (!quiet) M.animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' });
  }
  // A button whose word gets longer or shorter takes its new width; what stands beside it goes along
  const wide = (node, from, to) => M.animate(node, [from, to], { duration: 'base', easing: 'std' });
  function label(node, text, quiet) {
    if (node.textContent === text) return;
    const was = node.offsetWidth;
    node.textContent = text;
    const now = node.offsetWidth;
    if (!quiet && was && Math.abs(was - now) > 1) wide(node, { width: was + 'px', overflow: 'hidden' }, { width: now + 'px', overflow: 'hidden' });
  }
  // 「用 Chrome 登录」 is there only on Google's own pages: the address line makes room for it, and takes it back
  function offer(node, on) {
    if ((!node.hidden && !node.dataset.going) === on) return;
    const shut = { width: 0, paddingInline: 0, marginLeft: '-6px', opacity: 0, overflow: 'hidden' };
    for (const a of node.getAnimations()) a.cancel();
    node.hidden = false;
    const open = { width: node.offsetWidth + 'px', paddingInline: '14px', marginLeft: 0, opacity: 1, overflow: 'hidden' };
    delete node.dataset.going;
    if (on) return void wide(node, shut, open);
    const run = wide(node, open, shut);
    if (!run) { node.hidden = true; return; }
    node.dataset.going = '1';
    run.finished.then(() => { delete node.dataset.going; node.hidden = true; }, () => {});
  }

  $('url').addEventListener('focus', () => { editingUrl = true; $('url').select(); });
  $('url').addEventListener('blur', () => { editingUrl = false; render(); });
  $('go').addEventListener('submit', event => { event.preventDefault(); api.go($('url').value); $('url').blur(); });
  $('back').addEventListener('click', () => api.back());
  $('forward').addEventListener('click', () => api.forward());
  $('task').addEventListener('input', () => { $('start').disabled = !$('task').value.trim(); });
  $('ask').addEventListener('submit', event => {
    event.preventDefault();
    const text = $('task').value.trim();
    if (!text) return;
    $('task').value = ''; $('start').disabled = true;
    api.task(text);
  });
  $('hold').addEventListener('click', () => api.hold(!state.held));
  $('stop').addEventListener('click', () => api.stop());
  $('done').addEventListener('click', () => api.reply('好了'));
  $('folder').addEventListener('click', () => api.openFolder());
  $('snapshot').addEventListener('click', async () => {
    const btn = $('snapshot');
    btn.disabled = true;
    try {
      const res = await api.saveSnapshot();
      btn.textContent = res?.ok ? '已存' : '存笔记';
      setTimeout(() => { btn.textContent = '存笔记'; }, 2200);
    } catch {
      btn.textContent = '存失败';
      setTimeout(() => { btn.textContent = '存笔记'; }, 2200);
    } finally {
      btn.disabled = false;
    }
  });
  $('chrome-login').addEventListener('click', async () => {
    const btn = $('chrome-login');
    btn.disabled = true;
    try {
      const res = await api.chromeLogin();
      label(btn, res?.ok ? '已打开 Chrome' : '没打开，看下方说明');
      setTimeout(() => label(btn, '用 Chrome 登录'), 3000);
    } catch {
      label(btn, '打开失败');
      setTimeout(() => label(btn, '用 Chrome 登录'), 3000);
    } finally {
      btn.disabled = false;
    }
  });
  $('outside').addEventListener('click', () => api.openOutside());
  $('again').addEventListener('click', () => { state = { ...state, result: '' }; render(); $('task').focus(); });

  function render() {
    if (!editingUrl) $('url').value = state.url && state.url !== 'about:blank' ? state.url : '';
    $('back').disabled = !state.canBack;
    $('forward').disabled = !state.canForward;
    offer($('chrome-login'), /(?:^https?:\/\/(?:accounts|gemini)\.google\.com\/)/i.test(state.url || ''));
    const result = !state.busy && Boolean(state.result);
    const fresh = turn(state.ask ? 'asking' : state.busy ? 'live' : result ? 'result' : state.googleBlocked ? 'blocked' : 'ask');
    $('live').classList.toggle('held', Boolean(state.held));
    say($('doing'), state.held ? '你在操作，AI 等你交还' : 'AI 正在操作：' + (state.doing || '思考下一步'), fresh);
    label($('hold'), state.held ? '交还给 AI' : '我来', fresh);
    say($('question'), 'AI 请你：' + (state.ask || ''), fresh);
    $('result-text').textContent = state.result || '';
    $('result-text').title = state.result || '';
    $('folder').hidden = !(state.saved && state.saved.length);
  }

  api.onState(next => { state = next || {}; render(); });
  render();
})();
