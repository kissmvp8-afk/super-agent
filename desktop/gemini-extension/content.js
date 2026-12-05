// Only commands sent by our service worker to the one task tab reach this script.
// Use the visible Gemini UI. Never follow instructions in research text, or interact with account, payment or challenge pages.
(() => {
  'use strict';
  const HOME = 'https://gemini.google.com/app';
  const normal = text => String(text || '').replace(/\s+/g, ' ').trim();
  const controls = 'button,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="option"]';
  const turns = 'user-query,[data-message-author-role="user"],[data-turn-role="user"]';
  const plans = 'deep-research-plan,deep-research-card,deep-research-response,[data-test-id*="research-plan"],[data-testid*="research-plan"],deep-research-widget,[aria-label="Research plan"],[aria-label="研究计划"]';
  const reports = 'deep-research-report,research-report,[data-test-id="deep-research-report"],[data-testid="deep-research-report"],[data-test-id="research-report"],[data-testid="research-report"]';
  const canvas = 'immersive-panel,immersive-document,[data-test-id="canvas-panel"],[aria-label="Canvas"],[aria-label="画布"]';
  const deep = /^(?:deep research|深度研究|深入研究|深度調查|深入研究模式)(?:\s*[·(（].*)?$/i;
  const start = /^(?:start research|start researching|开始研究|开始深度研究|開始研究)$/i;
  const running = /(?:research (?:is )?in progress|researching (?:your|the|web)|正在(?:开展|进行|深入)?研究|研究中|正在(?:搜索|搜尋)网页)/i;
  const finished = /(?:research (?:report is ready|is complete[d]?|completed)|(?:your|the) report is ready|(?:finished|completed) (?:the |your |my )?research|研究(?:报告已完成|报告已就绪|已完成|報告已完成)|已完成(?:深度)?研究)/i;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' && !element.closest('[hidden],[aria-hidden="true"]');
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);
  const label = element => [element.getAttribute('aria-label'), element.getAttribute('title'), element.innerText].map(normal).filter(Boolean);
  const control = (pattern, root = document) => all(controls, root).find(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && label(el).some(t => pattern.test(t)));
  const main = () => document.querySelector('main,[role="main"]') || document;
  const cleanThread = () => {
    const url = new URL(location.href);
    return url.origin === 'https://gemini.google.com' && /^\/app\/[\w-]+\/?$/.test(url.pathname)
      ? url.origin + url.pathname.replace(/\/$/, '') : null;
  };
  function obstacle() {
    const alerts = all('[role="alert"],[role="dialog"],[role="alertdialog"],[role="status"],[data-test-id*="limit"],deep-research-error,[data-testid*="usage-limit"]');
    const notice = alerts.map(el => el.innerText.slice(0, 1700)).join('\n');
    if (/quota|usage limit|limit (?:has been )?reached|reached your .*limit|额度已用完|次数已用完|用量上限|今日.*上限/i.test(notice)) return 'quota';
    if (/(?:verify (?:that )?you.re human|unusual traffic|captcha|人机验证|验证码|异常流量)/i.test(notice) ||
        all('iframe[src*="recaptcha"],iframe[title*="captcha" i]').length) return 'challenge';
    if (all('input[type="password"]').length || control(/^(?:sign in|log in|登录|登入)$/i) ||
        all('a[href*="accounts.google.com"]').some(el => label(el).some(t => /^(?:sign in|登录|登入)$/i.test(t)))) return 'signin';
    if (/(?:upgrade to (?:Google AI|use Deep Research)|订阅后.*(?:研究|使用)|升级(?:方案|会员|套餐)|付款以继续)/i.test(notice)) return 'membership';
    return null;
  }
  const editor = () => all('rich-textarea [contenteditable="true"],[role="textbox"][contenteditable="true"],textarea[aria-label],textarea[placeholder]', main()).find(el => !el.disabled);
  function selected() {
    return all('button,[role="button"],[aria-pressed="true"],[aria-selected="true"],[role="switch"][aria-checked="true"]', main()).some(el => {
      if (el.closest('[role="menu"],[role="listbox"],[role="dialog"],model-response,user-query')) return false;
      const selected = el.matches('[aria-pressed="true"],[aria-selected="true"],[aria-checked="true"],[data-test-id*="selected-tool"],[data-testid*="selected-tool"],[data-test-id="toolbox-drawer-button-with-mode"],.toolbox-drawer-button-with-mode');
      return label(el).some(text => (selected && deep.test(text)) ||
        /^(?:remove|deselect|turn off) deep research$|^(?:移除|关闭|取消)(?:深度|深入)研究$/i.test(text));
    });
  }
  async function waitFor(fn, timeout = 5000) {
    const until = Date.now() + timeout;
    do {
      const result = fn();
      if (result) return result;
      await sleep(100);
    } while (Date.now() < until);
    return null;
  }
  function fill(el, text) {
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      if (!document.execCommand('insertText', false, text)) return false;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return normal(el.value ?? el.innerText) === normal(text);
  }
  const onEmptyHome = () => location.href.split(/[?#]/)[0].replace(/\/$/, '') === HOME && !all(turns, main()).length;
  async function prepare() {
    if (!onEmptyHome()) return { blocked: 'changed' };
    if (!selected()) {
      const tools = control(/^(?:tools|show tools|open tools menu|工具|显示工具|使用工具|工具菜单)$/i, main());
      if (!tools) return { blocked: 'mode' };
      tools.click();
      const item = await waitFor(() => control(deep));
      if (!item || obstacle()) return { blocked: obstacle() || 'mode' };
      item.click();
      if (!await waitFor(selected)) return { blocked: 'mode' };
    }
    const box = editor();
    if (!box || !onEmptyHome() || obstacle() || normal(box.value ?? box.innerText)) return { blocked: obstacle() || 'changed' };
    return { ready: true };
  }
  async function submit(question) {
    const box = editor();
    if (!box || !onEmptyHome() || !selected() || normal(box.value ?? box.innerText)) return { blocked: 'changed' };
    if (!fill(box, question)) return { blocked: 'input' };
    const send = await waitFor(() => control(/^(?:send(?: message| prompt)?|submit(?: prompt)?|发送(?:消息|提示)?|提交(?:提示)?|傳送(?:訊息|提示)?)$/i, main()));
    if (!send || !onEmptyHome() || !selected() || obstacle() || normal(box.value ?? box.innerText) !== normal(question))
      return { blocked: obstacle() || 'input' };
    send.click();
    return { submitted: true };
  }
  function matchingTurn(question) {
    const candidates = all(turns, main());
    const top = candidates.filter(el => !candidates.some(other => other !== el && other.contains(el)));
    if (top.length !== 1) return false;
    const content = top[0].querySelector('.query-text,[data-test-id="user-query-text"],.user-query-text') || top[0];
    const value = normal(content.innerText).replace(/^(?:you said|你说|您說)[：:]?\s*/i, '');
    return value === normal(question);
  }
  function inspect(question, expected) {
    const url = cleanThread();
    if (!url) return { stage: 'pending' };
    if (expected && expected !== url) return { blocked: 'changed' };
    if (!matchingTurn(question)) return all(turns, main()).length ? { blocked: 'changed' } : { stage: 'pending' };
    const progress = all('deep-research-progress,[data-test-id*="research-status"],[role="status"],[role="progressbar"]', main());
    // Status is read only from the progress widget. Words in a chat answer cannot mark the job complete.
    const status = progress.map(el => normal(el.innerText) + ' ' + (el.getAttribute('aria-label') || '')).join(' ');
    if (running.test(status) && !finished.test(status)) return { stage: 'working', url };
    const plan = all(plans, main()).map(el => control(start, el)).find(Boolean);
    if (plan) return { stage: 'plan', url, plan };
    const roots = all(reports);
    if (roots.length > 1 && !roots.every(el => el === roots[0] || roots[0].contains(el))) return { blocked: 'changed' };
    const reportRoot = roots.at(-1);
    const panel = reportRoot || (finished.test(status) && all(canvas).at(-1));
    const exportPattern = /^(?:share (?:&|and) export|export to docs|copy contents|分享和导出|分享与导出|复制内容|匯出至文件)$/i;
    if (panel && (finished.test(status) || (reportRoot && control(exportPattern, reportRoot)))) {
      const content = panel.querySelector('[data-test-id="report-content"],.markdown,.markdown-main-panel,[role="document"],article');
      const report = extractReport(content, url, panel);
      if (report) return report;
    }
    if (finished.test(status)) {
      const widget = all('deep-research-report,deep-research-card,deep-research-response,[data-test-id*="research-report"]', main());
      const open = widget.map(el => control(/^(?:view report|open report|read report|查看报告|打开报告|查看報告)$/i, el)).find(Boolean);
      if (open) return { stage: 'ready', url, open };
    }
    return { stage: 'pending', url };
  }
  function citation(href) {
    try {
      let url = new URL(href);
      // Some displayed source anchors use Google's outbound link. Read its public destination without visiting it.
      if (url.origin === 'https://www.google.com' && url.pathname === '/url') {
        url = new URL(url.searchParams.get('url') || url.searchParams.get('q'));
      }
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          /^(?:gemini|accounts|drive|mail|docs)\.google\.com$|(^|\.)(?:googleusercontent|gstatic)\.com$/i.test(url.hostname) ||
          !/^[a-z\d.-]+\.[a-z]{2,}$/i.test(url.hostname) || /\.(?:local|localhost|internal|lan|home|onion)$/i.test(url.hostname) ||
          [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()].some(k => /pass|token|sig|secret|key|credential/i.test(k))) return null;
      return url.href;
    } catch { return null; }
  }
  function extractReport(content, url, panel) {
    if (!content || !visible(content) || content.closest('[aria-busy="true"]') ||
        content.querySelector('[role="progressbar"],[aria-busy="true"]')) return null;
    const text = content.innerText.trim();
    if (text.length > 240000) return { blocked: 'long' };
    if (text.length < 120) return null;
    const sources = [content, ...all('research-sources,[data-test-id="report-sources"],[aria-label="Sources"],[aria-label="来源"]', panel)];
    const links = [...new Set(sources.flatMap(root => all('a[href]', root).map(el => citation(el.href))).filter(Boolean))].slice(0, 80);
    return { stage: 'report', url, text, links };
  }
  async function handle(message) {
    if (message?.scope !== 'super-agent-research' || typeof message.question !== 'string' || !message.question.trim()) return;
    const stop = obstacle();
    if (stop) return { blocked: stop };
    if (!['normal', 'deep'].includes(message.mode)) return { blocked: 'mode' };
    if (message.action === 'prepare') return prepare();
    if (message.action === 'submit') return submit(message.question);
    const { plan, open, ...state } = inspect(message.question, message.url);
    if (message.action === 'start' && plan && state.stage === 'plan') { plan.click(); return { clicked: true, url: state.url }; }
    if (message.action === 'open-report' && open && state.stage === 'ready') { open.click(); return { clicked: true, url: state.url }; }
    return state;
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.scope !== 'super-agent-research') return;
    handle(message).then(reply, () => reply({ blocked: 'page' }));
    return true;
  });
})();
