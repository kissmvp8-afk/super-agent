'use strict';
// Settings UI for Super Agent desktop's own version & update check.
(() => {
  const api = window.superAgent;
  if (!api || typeof api.appUpdateStatus !== 'function') return;

  const verEl = document.getElementById('app-version-label');
  const noteEl = document.getElementById('app-update-note');
  const checkBtn = document.getElementById('app-update-check');
  const downloadBtn = document.getElementById('app-update-download');
  const openBtn = document.getElementById('app-update-open');
  const settingsBtn = document.getElementById('settings-button');

  // the capsule says what happened while the settings are closed (isle.js)
  const say = message => window.Isle?.say(document.getElementById('isle'), message);
  const toSettings = () => {
    if (document.getElementById('settings')?.hidden) settingsBtn?.click();
    document.querySelector('#settings [data-to="more-step"]')?.click();
  };
  let told = '';

  function render(view) {
    if (!view || typeof view !== 'object') return;
    if (verEl) verEl.textContent = '当前版本 v' + String(view.currentVersion || '');
    if (settingsBtn) settingsBtn.dataset.hasUpdate = view.hasUpdate ? '1' : '';
    if (view.hasUpdate && told !== view.latestVersion) {
      told = view.latestVersion;
      say({ text: `有新版本 v${view.latestVersion}`, tone: 'down', keep: true, onOpen: toSettings });
    }
    if (!noteEl) return;

    if (view.hasUpdate) {
      const summary = view.notes ? ' — ' + view.notes.split('\n')[0].slice(0, 90) : '';
      noteEl.textContent = `发现新版本 v${view.latestVersion}${summary}`;
      if (downloadBtn) downloadBtn.hidden = !view.canDownload;
      if (openBtn) openBtn.hidden = false;
    } else if (view.checkedAt) {
      noteEl.textContent = '已经是最新版本。';
      if (downloadBtn) downloadBtn.hidden = true;
      if (openBtn) openBtn.hidden = true;
    } else {
      noteEl.textContent = '';
      if (downloadBtn) downloadBtn.hidden = true;
      if (openBtn) openBtn.hidden = true;
    }
  }

  api.appUpdateStatus().then(render).catch(() => {});
  if (typeof api.onAppUpdate === 'function') api.onAppUpdate(render);

  if (checkBtn) {
    checkBtn.addEventListener('click', async () => {
      checkBtn.disabled = true;
      if (noteEl) noteEl.textContent = '正在检查新版本…';
      try {
        render(await api.checkAppUpdate(true));
      } catch (err) {
        if (noteEl) noteEl.textContent = String(err?.message || err || '检查新版本没有成功');
      } finally {
        checkBtn.disabled = false;
      }
    });
  }

  if (downloadBtn) {
    downloadBtn.addEventListener('click', async () => {
      downloadBtn.disabled = true;
      if (noteEl) noteEl.textContent = '正在下载并校验 SHA-256…';
      try {
        const res = await api.downloadAppUpdate();
        if (res && res.ok) say({ text: '新版本下载好了', tone: 'down', keep: true, onOpen: toSettings });
        if (res && res.ok && noteEl) {
          noteEl.textContent = res.unpacked
            ? `已下载并完成 SHA-256 校验，解压出 ${res.file}（已在访达里定位）。退出 Super Agent，把它拖进「应用程序」替换旧版，再打开即可。`
            : `已下载并完成 SHA-256 校验：${res.file}（已在下载文件夹中定位，双击即可安装升级）。`;
        }
      } catch (err) {
        say({ text: '新版本没下载成', tone: 'warn', onOpen: toSettings });
        if (noteEl) noteEl.textContent = String(err?.message || err || '下载没有成功');
      } finally {
        downloadBtn.disabled = false;
      }
    });
  }

  if (openBtn) {
    openBtn.addEventListener('click', () => {
      Promise.resolve(api.openReleasePage()).catch(() => {});
    });
  }
})();
