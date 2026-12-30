'use strict';
// 控制室里的「手机」（docs/mobile.md）：一次性配对二维码和同一次配对的短配对码（给手机主屏幕打开、扫不了码时输入）、Tailscale 公网开关与已连接手机管理。

window.createPhoneDrawer = function ({ ui, api, plainError, onPhoneSync }) {
  const field = id => document.getElementById('team-' + id);
  function showTeam(view, message = '') {
    field('owner').value = view.owner;
    field('name').value = view.team;
    field('name').disabled = !view.project;
    field('project').textContent = view.name ? '当前项目 · ' + view.name : '请先打开项目，再加入团队。';
    field('status').textContent = message;
    const list = field('list');
    list.replaceChildren();
    field('save').onclick = () => updateTeam(api.saveCollaboration({
      project: view.project, team: field('name').value.trim(), owner: field('owner').value.trim(),
    }), '已保存');
    if (!view.team) return;
    for (const [title, items, offer] of [['团队已收录', view.entries, false], ['可追加的经验和专家标准', view.candidates, true]]) {
      const head = document.createElement('h4');
      head.textContent = title + ' · ' + items.length;
      list.append(head);
      for (const item of items) {
        const detail = document.createElement('details');
        detail.dataset.id = item.id;
        const label = document.createElement('summary');
        label.textContent = item.kind === 'expert' ? item.name : item.text.slice(0, 40);
        const body = document.createElement('p');
        body.textContent = item.kind === 'expert' ? item.checks.join('。') : item.text;
        detail.append(label, body);
        if (offer) {
          const add = document.createElement('button');
          add.className = 'secondary small';
          add.textContent = '追加到「' + view.team + '」，不可撤回';
          add.onclick = () => updateTeam(api.appendTeam({ project: view.project, team: view.team, id: item.id }), '已追加');
          detail.append(add);
        }
        list.append(detail);
      }
    }
  }
  async function updateTeam(result, message) {
    try { showTeam(await result, message); }
    catch (error) { field('status').textContent = plainError(error); }
  }
  field('settings').addEventListener('toggle', () => {
    if (field('settings').open) updateTeam(api.collaborationView());
  });
  const role = document.getElementById('phone-role');
  role.addEventListener('change', newPhoneCode);
  let generation = 0;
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

  async function newPhoneCode() {
    ui.phoneError.textContent = '';
    clearTimeout(phoneTimer);
    const current = ++generation;
    ui.phoneQr.hidden = ui.phoneCodeRow.hidden = true;
    try {
      const pair = await api.phonePair(role.value);
      if (generation !== current) return;
      ui.phoneQr.src = 'data:image/svg+xml;base64,' + btoa(pair.svg);
      ui.phoneQr.hidden = false;
      ui.phoneCode.textContent = pair.short || '';
      ui.phoneCodeRow.hidden = !pair.short;
      ui.phoneQrAgain.hidden = true;
      ui.phoneQrNote.textContent = (pair.label ? '仅录入「' + pair.label + '」实测。' : '本人设备，请勿分享。') + '5 分钟内有效，只能用一次（扫码和配对码用掉一个，另一个也失效）。';
      renderPhones(pair.devices);
      renderRemote(pair.remote);
      shownVia = pair.via;
      phoneTimer = setTimeout(() => {
        ui.phoneQr.hidden = true;
        ui.phoneCodeRow.hidden = true;
        ui.phoneQrNote.textContent = '二维码和配对码过期了。';
        ui.phoneQrAgain.hidden = false;
      }, Math.max(0, pair.expiresAt - Date.now()));
    } catch (error) {
      if (generation !== current) return;
      ui.phoneQr.hidden = true;
      ui.phoneCodeRow.hidden = true;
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
    window.Motion.list(ui.phoneList, ':scope > li', () => ui.phoneList.replaceChildren(...devices.map(d => {
      const li = document.createElement('li');
      li.dataset.id = d.id;
      const name = document.createElement('span');
      name.textContent = d.name + (d.role === "member" ? " · 成员" : " · 本人") + (d.lastSeen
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
    })));
  }

  ui.phoneRemote.addEventListener('change', async () => {
    ui.phoneError.textContent = '';
    try { renderRemote((await api.phoneRemote(ui.phoneRemote.checked)).remote); } catch (error) { ui.phoneError.textContent = plainError(error); }
  });
  ui.phoneRemoteGo.addEventListener('click', () => api.phoneRemoteOpen().catch(error => { ui.phoneError.textContent = plainError(error); }));
  api.onPhoneRemote(async st => {
    if (ui.settings.hidden) return;
    const view = await api.phoneDevices().catch(() => null);
    if (view) renderRemote(view.remote);
    if (view?.remote?.wanted && (st.state === 'login' || st.state === 'no-funnel') && !remoteOpened.has(st.state)) {
      remoteOpened.add(st.state);
      api.phoneRemoteOpen().catch(() => {});
    }
    if ((st.state === 'public') !== (shownVia === 'public')) await newPhoneCode();
  });

  ui.phoneQrAgain.addEventListener('click', newPhoneCode);
  api.onPhoneChanged(async message => {
    if (!ui.settings.hidden) api.phoneDevices().then(v => renderPhones(v.devices)).catch(() => {});
    await onPhoneSync(message);
  });

  return { loadPhone: newPhoneCode, stopPhone: () => { clearTimeout(phoneTimer); field('settings').open = false; } };
};
