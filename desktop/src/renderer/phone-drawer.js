'use strict';
// 用手机连接抽屉（docs/mobile.md）：一次性配对二维码、Tailscale 公网开关与已连接手机管理。

window.createPhoneDrawer = function ({ ui, api, glide, plainError, closeOver, onPhoneSync }) {
  let phoneTimer = null;
  let shownVia = null;
  const remoteOpened = new Set();
  const REMOTE_WORDS = {
    off: '现在只能在同一个 Wi‑Fi 下用。打开后，手机在哪都能连这台电脑，手机不用装任何东西。',
    starting: '正在准备……',
    login: '第一次打开需要登录 Tailscale（免费），用来给这台电脑一个固定的网址。登录一次就行。',
    'no-funnel': '还差一步：在 Tailscale 里允许这台电脑使用「公开地址」。点下面的按钮，在打开的页面里点同意。',
    public: '已打开。二维码已经换成固定网址，在家在外都能用；之前连过的手机会自己换过去，不用重扫。',
    missing: '这个版本还没有带上需要的小程序，请更新软件。',
    error: '没能打开，稍后再试一次（关掉再打开这个开关）。',
  };

  async function openPhone() {
    glide(ui.phone, true);
    await newPhoneCode();
  }

  async function newPhoneCode() {
    ui.phoneError.textContent = '';
    clearTimeout(phoneTimer);
    try {
      const pair = await api.phonePair();
      ui.phoneQr.src = 'data:image/svg+xml;base64,' + btoa(pair.svg);
      ui.phoneQr.hidden = false;
      ui.phoneQrAgain.hidden = true;
      ui.phoneQrNote.textContent = '5 分钟内有效，只能用一次。';
      renderPhones(pair.devices);
      renderRemote(pair.remote);
      shownVia = pair.via;
      phoneTimer = setTimeout(() => {
        ui.phoneQr.hidden = true;
        ui.phoneQrNote.textContent = '二维码过期了。';
        ui.phoneQrAgain.hidden = false;
      }, Math.max(0, pair.expiresAt - Date.now()));
    } catch (error) {
      ui.phoneQr.hidden = true;
      ui.phoneError.textContent = plainError(error);
    }
  }

  function renderRemote(remote) {
    if (!remote) return;
    const st = remote.wanted ? remote.state : 'off';
    ui.phoneRemote.checked = remote.wanted;
    ui.phoneRemote.disabled = remote.state === 'missing';
    ui.phoneRemoteNote.textContent = REMOTE_WORDS[st] || REMOTE_WORDS.error;
    const go = { login: '去登录 Tailscale', 'no-funnel': '去允许公开地址' }[st];
    ui.phoneRemoteGo.hidden = !go;
    ui.phoneRemoteGo.textContent = go || '';
  }

  function renderPhones(devices) {
    ui.phoneNone.hidden = devices.length > 0;
    ui.phoneList.replaceChildren(...devices.map(d => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = d.name + (d.lastSeen
        ? ' · 最近 ' + new Date(d.lastSeen).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '');
      const forget = document.createElement('button');
      forget.className = 'link';
      forget.textContent = '断开';
      forget.addEventListener('click', async () => {
        try { renderPhones((await api.phoneForget(d.id)).devices); } catch (error) { ui.phoneError.textContent = plainError(error); }
      });
      li.append(name, forget);
      return li;
    }));
  }

  ui.phoneRemote.addEventListener('change', async () => {
    ui.phoneError.textContent = '';
    try { renderRemote((await api.phoneRemote(ui.phoneRemote.checked)).remote); } catch (error) { ui.phoneError.textContent = plainError(error); }
  });
  ui.phoneRemoteGo.addEventListener('click', () => api.phoneRemoteOpen().catch(error => { ui.phoneError.textContent = plainError(error); }));
  api.onPhoneRemote(async st => {
    if (ui.phone.hidden) return;
    const view = await api.phoneDevices().catch(() => null);
    if (view) renderRemote(view.remote);
    if (view?.remote?.wanted && (st.state === 'login' || st.state === 'no-funnel') && !remoteOpened.has(st.state)) {
      remoteOpened.add(st.state);
      api.phoneRemoteOpen().catch(() => {});
    }
    if ((st.state === 'public') !== (shownVia === 'public')) await newPhoneCode();
  });

  ui.phoneButton.addEventListener('click', () => { closeOver(); openPhone(); });
  ui.phoneQrAgain.addEventListener('click', newPhoneCode);
  ui.phoneClose.addEventListener('click', () => { clearTimeout(phoneTimer); glide(ui.phone, false); });
  api.onPhoneChanged(async message => {
    if (!ui.phone.hidden) api.phoneDevices().then(v => renderPhones(v.devices)).catch(() => {});
    await onPhoneSync(message);
  });

  return { openPhone };
};
