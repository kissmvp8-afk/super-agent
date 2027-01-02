'use strict';

window.createMcpSettings = function ({ api, el, button }) {
  const root = document.getElementById('mcp-step');
  const get = id => root.querySelector('#mcp-' + id);
  const status = get('status'), json = get('json'), key = get('key'), value = get('value');
  status.style.overflowWrap = 'anywhere'; // a reason from a server can hold one very long word
  const clear = () => { value.value = json.value = ''; };
  let sequence = 0;

  function remove(action, name) {
    const b = button('删除', 'link', () => {
      if (b.textContent === '确认删除') return run(action, { name });
      b.textContent = '确认删除';
    });
    b.title = '从所有项目中删除 ' + name;
    b.addEventListener('blur', () => { b.textContent = '删除'; });
    return b;
  }

  function paint({ servers, secrets, project, projectName }) {
    get('project').textContent = project ? '当前项目 · ' + projectName : '先打开项目再启用';
    get('list').replaceChildren(...servers.map(({ name, type, enabledForCurrentProject, toolCount, hubState }) => {
      const row = el('div', 'mcp-row'), label = el('label'), toggle = el('input');
      toggle.type = 'checkbox';
      toggle.checked = enabledForCurrentProject;
      toggle.disabled = !project;
      toggle.addEventListener('change', () => run('toggle', { name, project, enabled: toggle.checked }));
      label.append(toggle, el('span', '', name));
      row.append(label, el('code', '', type));
      const info = [hubState === 'ready' ? '已连接' : hubState === 'error' ? '连接失败' : '',
        toolCount != null ? toolCount + ' 个工具' : ''].filter(Boolean);
      row.append(el('small', 'muted', info.join(' · ')), button('测试', 'link', () => run('test', { name })), remove('remove', name));
      return row;
    }));
    get('secrets').replaceChildren(...secrets.map(name => {
      const row = el('div', 'mcp-row');
      row.append(el('span', '', name), remove('removeSecret', name));
      return row;
    }));
  }

  async function run(action, payload) {
    const turn = ++sequence;
    status.textContent = action === 'test' ? '正在测试 ' + payload.name + '…' : '';
    root.setAttribute('aria-busy', 'true');
    try {
      const result = action === 'status' ? {} : await api.externalMcp(action, payload);
      const view = await api.externalMcp('status');
      if (turn !== sequence) return;
      if (!view.error) paint(view);
      status.textContent = result.error || view.error || ({
        import: '已导入，勾选后即可在当前项目使用。',
        test: '测试成功，发现 ' + result.toolCount + ' 个工具。',
        setSecret: '密钥已保存。', removeSecret: '密钥已删除。', remove: '服务已删除。',
      })[action] || '';
    } catch {
      if (turn === sequence) status.textContent = '操作失败，请重新打开设置再试。';
    } finally {
      if (turn === sequence) root.removeAttribute('aria-busy');
    }
  }

  get('import').addEventListener('click', () => {
    const text = json.value;
    json.value = '';
    run('import', { json: text });
  });
  get('save').addEventListener('click', () => {
    const secret = value.value;
    value.value = '';
    run('setSecret', { name: key.value.trim(), value: secret });
  });
  return { load: () => run('status'), clear };
};
