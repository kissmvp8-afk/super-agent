'use strict';

// Runs in Electron's isolated JS world. Actions from the approved outline are data.
function interact(step) {
  const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  if (step.op === 'see') return document.body?.innerText.includes(step.text) ? 'ok' : '找不到预期文字';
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

function describe(step) {
  if (step.op === 'fill') return '在「' + step.target + '」填入「' + step.value + '」';
  if (step.op === 'click') return '点「' + step.target + '」';
  if (step.op === 'reload') return '刷新页面';
  return '看到「' + step.text + '」';
}

async function runTrials(trials, { reset, reload, perform }) {
  const reports = [];
  for (const { criterion, text, steps } of trials) {
    const report = { criterion, text, passed: false, steps: [] };
    try {
      await reset();
      for (const step of steps) {
        const words = describe(step);
        const result = step.op === 'reload' ? await reload() : await perform(step);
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

async function inWindow(trials, win, session, entry) {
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

module.exports = { inWindow };
