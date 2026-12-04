'use strict';
// The 浏览器小窗's bar: an address line, one box to hand a task to the AI, and while it works what it is doing with 「我来」 and 「停止」.
(() => {
  const $ = id => document.getElementById(id);
  const api = window.browserBar;
  let state = {};
  let editingUrl = false;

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
      btn.textContent = res?.ok ? '已打开 Chrome' : '没打开，看下方说明';
      setTimeout(() => { btn.textContent = '用 Chrome 登录'; }, 3000);
    } catch {
      btn.textContent = '打开失败';
      setTimeout(() => { btn.textContent = '用 Chrome 登录'; }, 3000);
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
    $('chrome-login').hidden = !/(?:^https?:\/\/(?:accounts|gemini)\.google\.com\/)/i.test(state.url || '');
    const asking = Boolean(state.ask);
    const live = Boolean(state.busy) && !asking;
    const result = !state.busy && Boolean(state.result);
    const blocked = !state.busy && !result && Boolean(state.googleBlocked);
    $('ask').hidden = state.busy || result || blocked;
    $('blocked').hidden = !blocked;
    $('live').hidden = !live;
    $('asking').hidden = !asking;
    $('result').hidden = !result;
    $('live').classList.toggle('held', Boolean(state.held));
    $('doing').textContent = state.held ? '你在操作，AI 等你交还' : 'AI 正在操作：' + (state.doing || '思考下一步');
    $('hold').textContent = state.held ? '交还给 AI' : '我来';
    $('question').textContent = 'AI 请你：' + (state.ask || '');
    $('result-text').textContent = state.result || '';
    $('result-text').title = state.result || '';
    $('folder').hidden = !(state.saved && state.saved.length);
  }

  api.onState(next => { state = next || {}; render(); });
  render();
})();
