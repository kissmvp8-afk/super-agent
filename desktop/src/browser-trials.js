'use strict';
const { describe } = require('./renderer/trial-steps');

// 1C: payment, mail and other external writes are simulated here; the real click never leaves this process.
const EXTERNAL_SIDE_EFFECT = /支付|付款|付钱|结账|发信|发送邮件|邮件|\bpay\b|\bcheckout\b|\bstripe\b|\bpaypal\b|\balipay\b|wechat.?pay|\bemail\b|\bsmtp\b|\bmailto\b/i;
function isExternalSideEffect(step) {
  if (!step || step.op !== 'click') return false;
  return EXTERNAL_SIDE_EFFECT.test([step.target, step.text].filter(Boolean).join(' '));
}

// Runs in Electron's isolated JS world. Actions from the approved outline are data.
function interact(step) {
  const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  if (step.op === 'see') return document.body?.innerText.includes(step.text) ? 'ok' : '找不到预期文字';
  if (step.op === 'gone') return document.body?.innerText.includes(step.text) ? '页面上还写着它' : 'ok';
  const fill = step.op === 'fill';
  const candidates = [
    ...document.querySelectorAll(
      fill
        ? 'input:not([type=password]):not([type=file]):not([type=hidden]),textarea'
        : 'button,a[href],[role=button],input[type=button],input[type=submit]',
    ),
  ];
  const found = candidates.filter(
    (el) =>
      visible(el) &&
      !el.disabled &&
      [
        el.getAttribute('aria-label'),
        el.placeholder,
        el.innerText,
        ...(fill ? [] : [el.value]),
        ...Array.from(el.labels || [], (l) => l.innerText),
      ].some((label) => typeof label === 'string' && label.trim() === step.target),
  );
  if (found.length !== 1) return found.length ? '有多个同名控件' : '找不到可用的控件';
  const el = found[0];
  if (fill) {
    if (el.readOnly) return '输入框只读';
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, step.value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else el.click();
  return 'ok';
}

async function runTrials(trials, { reset, reload, perform, simulateExternal = false }) {
  const reports = [];
  for (const { criterion, text, steps } of trials) {
    const report = { criterion, text, passed: false, steps: [] };
    try {
      await reset();
      for (const step of steps) {
        const words = describe(step);
        const result = step.op === 'reload' ? await reload()
          : (simulateExternal && isExternalSideEffect(step) ? 'ok' : await perform(step));
        report.steps.push(words);
        if (result !== 'ok') throw new Error(words + '时，' + result);
      }
      report.passed = true;
    } catch (error) {
      report.error = String(error.message).slice(0, 260);
    }
    reports.push(report);
  }
  return reports;
}

async function inWindow(trials, win, session, entry, { simulateExternal = false } = {}) {
  const load = async (url) => {
    const timer = setTimeout(() => win.webContents.stop(), 5000);
    try {
      await win.loadURL(url);
      return 'ok';
    } finally {
      clearTimeout(timer);
    }
  };
  return runTrials(trials, {
    reset: async () => {
      await session.clearStorageData();
      await load(entry);
    },
    reload: () => load(win.webContents.getURL()),
    simulateExternal,
    perform: async (step) => {
      const code = '(' + interact.toString() + ')(' + JSON.stringify(step) + ')';
      const until = Date.now() + 1600;
      let message;
      do {
        try {
          message = await win.webContents.executeJavaScriptInIsolatedWorld(999, [{ code }]);
        } catch (error) {
          if (win.isDestroyed() || !win.webContents.isLoading()) throw error;
          message = '页面正在切换';
        }
        if (message === 'ok' || message === '有多个同名控件') return message;
        await new Promise((r) => setTimeout(r, 80));
      } while (Date.now() < until);
      return message;
    },
  });
}

// 实例澄清 (1B): what the person settled with examples (decision-cards.js acceptance), as trials on the module's own page.
// page: { fill: { input: label of its box }, click: label, see: { result: the words the page then shows } }. Both results are looked for,
// so a page that always shows both passes nothing.
function pageMap(accept, raw) {
  if (accept.inputs.some(i => i.choices)) throw new Error('输入里有选项（choices）时还不能在页面上自动试，请去掉 page');
  const label = (v, what) => { const s = String(v ?? '').trim(); if (!s || s.length > 100) throw new Error('page 里' + what); return s; };
  const fill = Object.fromEntries(accept.inputs.map(i => [i.name, label(raw?.fill?.[i.name], '要写「' + i.name + '」填在哪个输入框')]));
  const see = Object.fromEntries(accept.results.map(r => [r, label(raw?.see?.[r], '要写出现「' + r + '」时页面上显示的字')]));
  const [a, b] = Object.values(see);
  if (a.includes(b) || b.includes(a)) throw new Error('page.see 的两种字不能互相包含，否则分不出是哪种结果');
  return { fill, click: label(raw?.click, '要写点哪个按钮'), see };
}
function exampleTrials(accept, page) {
  return accept.cases.map((c, n) => ({ criterion: '例' + (n + 1) + ' ' + accept.topic, text: c.text + ' → ' + c.expect, steps: [
    ...accept.inputs.map(i => ({ op: 'fill', target: page.fill[i.name], value: String(c.given[i.name]) })), { op: 'click', target: page.click },
    { op: 'see', text: page.see[c.expect] }, { op: 'gone', text: page.see[accept.results.find(r => r !== c.expect)] }] }));
}

module.exports = { inWindow, runTrials, interact, pageMap, exampleTrials, isExternalSideEffect };
