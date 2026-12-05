'use strict';

const pair = document.getElementById('pair');
const reconnect = document.getElementById('reconnect');
const code = document.getElementById('code');
const button = pair.querySelector('button');
const statusLine = document.getElementById('status');
const phases = {
  idle: '已连接。调研任务会自动交给这个浏览器。',
  waiting: '已连接，正在等待调研进展。',
  working: '已连接，Gemini 正在处理调研任务。',
  blocked: '调研暂时停下了，请到桌面端查看原因。',
};

async function refresh() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'status' });
    pair.hidden = Boolean(state?.paired);
    reconnect.hidden = !pair.hidden;
    statusLine.textContent = state?.error || (state?.paired ? phases[state.phase] || phases.idle : '首次使用需要连接这台电脑。');
  } catch {
    statusLine.textContent = '暂时无法读取扩展状态，请重新打开此窗口。';
  }
}

reconnect.addEventListener('click', () => {
  reconnect.hidden = true;
  pair.hidden = false;
  code.focus();
});

pair.addEventListener('submit', async event => {
  event.preventDefault();
  const value = code.value.trim();
  if (!value || button.disabled) return;
  button.disabled = true;
  statusLine.textContent = '正在连接…';
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'pair', code: value });
    if (!reply?.ok) {
      statusLine.textContent = reply?.error || '连接失败，请核对配对码并确认桌面端已打开。';
      code.select();
      return;
    }
    code.value = '';
    pair.hidden = true;
    await refresh();
  } catch {
    statusLine.textContent = '连接失败，请确认桌面端已打开，再试一次。';
  } finally {
    button.disabled = false;
  }
});

refresh();
