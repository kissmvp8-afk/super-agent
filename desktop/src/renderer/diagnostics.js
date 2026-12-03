'use strict';
// Renderer-side crash & unhandled rejection capture + Settings diagnostic bundle export UI.
(() => {
  const api = window.superAgent;
  if (!api || typeof api.reportClientError !== 'function') return;

  const MAX_SESSION_REPORTS = 15;
  const seen = new Set();
  let sent = 0;

  function sendClientReport(kind, message, stack) {
    if (sent >= MAX_SESSION_REPORTS) return;
    const key = kind + '|' + String(message || '').slice(0, 120);
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    Promise.resolve(api.reportClientError(kind, String(message || ''), String(stack || ''))).catch(() => {});
  }

  window.addEventListener('error', event => {
    const err = event?.error;
    const msg = err?.message || event?.message || '页面脚本运行异常';
    const stack = err?.stack || (event?.filename ? `${event.filename}:${event.lineno || 0}` : '');
    sendClientReport('renderer_error', msg, stack);
  });

  window.addEventListener('unhandledrejection', event => {
    const reason = event?.reason;
    const msg = reason?.message || String(reason ?? '未处理的异步异常');
    const stack = reason?.stack || '';
    sendClientReport('renderer_rejection', msg, stack);
  });

  const exportBtn = document.getElementById('diagnostics-export');
  const statusEl = document.getElementById('diagnostics-status');
  const settingsBtn = document.getElementById('settings-button');

  function formatStatus(st) {
    if (!st || typeof st !== 'object') return '';
    if (st.crashes > 0) {
      return `最近记录 ${st.entries} 条运行日志（拦截异常 ${st.crashes} 次，敏感信息已自动脱敏）。`;
    }
    if (st.entries > 0) {
      return `运行正常（最近记录 ${st.entries} 条诊断摘要，不含密钥或源码）。`;
    }
    return '运行正常，暂无异常记录。';
  }

  async function refreshStatus() {
    if (!statusEl || typeof api.diagnosticsStatus !== 'function') return;
    try {
      const st = await api.diagnosticsStatus();
      statusEl.textContent = formatStatus(st);
    } catch { /* ignore */ }
  }

  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => { refreshStatus(); });
  }

  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      if (statusEl) statusEl.textContent = '正在生成脱敏诊断包…';
      try {
        const res = await api.exportDiagnostics();
        if (res && res.saved) {
          if (statusEl) statusEl.textContent = `已导出 ${res.file}（密钥、隐私信息与本地路径已自动隐藏）。`;
        } else {
          await refreshStatus();
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = '导出没有成功：' + String(err?.message || err || '请稍后重试');
      } finally {
        exportBtn.disabled = false;
      }
    });
  }

  if (typeof api.onDiagnosticsNotice === 'function') {
    api.onDiagnosticsNotice(notice => {
      if (statusEl && notice?.message) statusEl.textContent = notice.message;
    });
  }
})();
