'use strict';
// 「AI 在干什么」的圈 in the real window (src/ai-doing.js, renderer/doing-ring.js): stand-in AI programs say one step at a time, and the row in
// the left panel follows: an empty ring while it is not known, the icon of each step, two AIs at once, held, and gone when it is over.
// SUPER_AGENT_RING_SHOTS=<dir> saves screenshots.
//
//   xvfb-run -a node test/doing-ring-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ring-e2e-')));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data');
  for (const dir of [bin, home, data]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  // it prints what is added to <name>.jsonl, as the real program streams its steps, until the line END
  for (const name of ['claude', 'codex']) {
    fs.writeFileSync(path.join(root, name + '.jsonl'), '');
    fs.writeFileSync(path.join(bin, name), `#!${process.execPath}
const fs = require('node:fs'), file = ${JSON.stringify(path.join(root, name + '.jsonl'))};
if (process.argv.includes('--version')) { console.log('9.9.9 (fake)'); process.exit(0); }
if (!process.argv.includes(${JSON.stringify(name === 'claude' ? '-p' : 'exec')})) { console.log('登录成功'); process.exit(0); }
fs.writeFileSync(file + '.on', '1');
let said = 0;
setInterval(() => {
  const lines = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean);
  for (; said < lines.length; said++) { if (lines[said] === 'END') process.exit(1); console.log(lines[said]); }
}, 50);
`, { mode: 0o755 });
  }
  const say = (name, line) => fs.appendFileSync(path.join(root, name + '.jsonl'), (typeof line === 'string' ? line : JSON.stringify(line)) + '\n');
  const claude = (name, input = {}) => say('claude', { type: 'assistant', message: { content: [name ? { type: 'tool_use', name, input } : { type: 'thinking' }] } });
  const folders = ['记账小程序', '宣传短片', '论文复现'].map(n => path.join(root, n)), [folder, quiet] = folders;
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setAvailable(['claude', 'codex']); settings.setConnected('claude', true); settings.setConnected('codex', true); settings.setRole('plan', 'claude');
  for (const f of [...folders].reverse()) { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'README.md'), '# x\n'); settings.setProject(f); }
  const shots = process.env.SUPER_AGENT_RING_SHOTS;
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    const row = f => page.locator(`.project-row[data-folder="${f}"]`), ring = row(folder).locator('.doing-ring');
    const shoot = async name => {
      if (!shots) return;
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(500);
        const at = await row(folder).boundingBox();
        await page.screenshot({ path: path.join(shots, name + (scheme === 'dark' ? '-深色' : '-浅色') + '.png'), clip: { x: 0, y: Math.max(0, at.y - 60), width: 300, height: 190 } });
      }
    };
    await page.waitForFunction(async () => ['claude', 'codex'].every(id => window.superAgent && true) && (await window.superAgent.state()).providers.filter(p => ['claude', 'codex'].includes(p.id) && p.ready).length === 2);
    await expect(page.locator('.project-row')).toHaveCount(3);
    await expect(page.locator('.doing-ring:visible')).toHaveCount(0);

    // work begins: who it is, and an empty ring that turns
    const begin = text => page.evaluate(async text => {
      await window.superAgent.submitRequest(text);
      const item = (await window.superAgent.listRequests()).find(i => i.text === text);
      window.superAgent.runPlanner(item.id, 'draft').catch(() => {});
      return item.id;
    }, text);
    await begin('做一个记录喝水的小工具');
    await expect.poll(() => fs.existsSync(path.join(root, 'claude.jsonl.on'))).toBe(true);
    await expect(ring).toBeVisible();
    await expect(ring).toHaveClass(/is-work/);
    await expect(ring.locator('.dr-ring')).toHaveClass(/empty/);
    await expect(ring.locator('.dr-face')).toHaveCount(1);
    await expect(ring.locator('.dr-face')).toHaveAttribute('data-ai', 'Claude');
    await expect(ring.locator('.dr-arc')).toHaveCSS('animation-name', 'dr-round');
    await shoot('1-还不知道在做什么');

    // each step in its turn
    const open = row(folder).locator('.project-open'), icon = ring.locator('.dr-icon:not(.gone)');
    for (const [name, input, kind, words] of [['Read', { file_path: '/x/秘密.txt' }, 'read', '在看文件'], ['Bash', { command: 'ls' }, 'run', '在跑命令'],
      ['Bash', { command: 'python3 train.py' }, 'python', '在跑 Python'], ['Bash', { command: 'npm test' }, 'test', '在跑测试'], ['WebSearch', { query: 'x' }, 'web', '在查网上的资料'],
      ['Edit', { file_path: 'a.js' }, 'edit', '在改文件'], ['mcp__figma__get', {}, 'tool', '在用外接的工具']]) {
      claude(name, input);
      await expect(icon).toHaveAttribute('data-kind', kind);
      await expect(open).toHaveAttribute('aria-label', '记账小程序，Claude ' + words);
      await expect(open).toHaveAttribute('title', new RegExp('Claude ' + words));
      assert.equal(await page.content().then(html => html.includes('秘密')), false, 'only the kind of step reaches the page');
      await shoot('2-' + kind);
    }
    claude(null);
    await expect(icon).toHaveCount(0);
    await expect(ring.locator('.dr-ring')).toHaveClass(/empty/);
    await expect(open).toHaveAttribute('aria-label', '记账小程序，Claude 在想');
    // a step alone leaves the row as it is (the list may still be drawn again for its own reasons, so this may take another try)
    let n = 0;
    await expect(async () => {
      await row(folder).evaluate(e => { e.dataset.same = 'yes'; });
      const [name, kind] = n++ % 2 ? ['Read', 'read'] : ['Grep', 'find'];
      claude(name);
      await expect(icon).toHaveAttribute('data-kind', kind);
      assert.equal(await row(folder).evaluate(e => e.dataset.same), 'yes');
    }).toPass({ timeout: 20000 });
    await expect(row(quiet).locator('.doing-ring')).toHaveCount(0);

    // redrawn in the middle of it, the ring keeps its place and its icon
    claude('Bash', { command: 'ls' });
    await expect(icon).toHaveAttribute('data-kind', 'run');

    // a second AI on another request of the same project
    await page.evaluate(() => window.superAgent.setRole('plan', 'codex'));
    await begin('再做一个番茄钟');
    await expect.poll(() => fs.existsSync(path.join(root, 'codex.jsonl.on'))).toBe(true);
    say('codex', { type: 'item.started', item: { type: 'file_change', changes: [] } });
    say('codex', { type: 'item.started', item: { type: 'command_execution', command: 'python3 a.py' } });
    await expect(ring.locator('.dr-face')).toHaveCount(2);
    await expect(open).toHaveAttribute('aria-label', /Codex 在跑 Python/);
    await expect(open).toHaveAttribute('aria-label', /Claude 在跑命令/);
    await shoot('3-两家一起');

    // no motion asked for: nothing turns, the icon still says what is done
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(ring.locator('.dr-arc')).toHaveCSS('animation-name', 'none');
    claude('Read');
    await expect(icon).toHaveAttribute('data-kind', 'read');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // a page that opens in the middle of it knows at once
    await page.reload();
    await expect(open).toHaveAttribute('aria-label', /Claude 在看文件/);

    // over: nothing turns any more
    say('claude', 'END'); say('codex', 'END');
    // END exits with code 1. A planner can retry with the other AI after the ring briefly empties.
    await expect.poll(() => page.evaluate(async () => (await window.superAgent.listRequests()).some(item => item.planning)),
      { timeout: 60000 }).toBe(false);
    await expect(page.locator('.doing-ring.is-work:visible')).toHaveCount(0, { timeout: 60000 });
    assert.deepEqual(await page.evaluate(() => window.superAgent.aiDoing()), []);
    console.log('row after both programs stopped:', await open.getAttribute('aria-label'));
    await shoot('4-停了以后');
    assert.deepEqual(errors, []);
    console.log('doing-ring e2e: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
