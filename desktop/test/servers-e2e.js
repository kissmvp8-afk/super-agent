'use strict';
// 设置 → 服务器 in the real window (renderer/servers.js, server-actions.js, ssh-setup.js) with a stand-in ssh: a server is added with its
// password typed once (fingerprint first), its key is put in place and the password is nowhere on disk; a project's permission is taken
// back; a background task is stopped; a server is removed only after the person's yes. SUPER_AGENT_SERVER_SHOTS=<dir> saves screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright/test');
const { Settings } = require('../src/settings');
const { MachineStore } = require('../src/machine');
const DESKTOP = path.resolve(__dirname, '..');
const PASSWORD = 'hunter 2"$x';

// The server is a folder here. An old one lets us in at once; a new one wants its fingerprint confirmed, then the password, once.
const SSH = root => `#!/bin/sh
S='${root}/server'
host=; batch=; none=; for a in "$@"; do case "$a" in BatchMode=yes) batch=1;; PreferredAuthentications=none) none=1;; *@*|office) host=$a;; esac; line=$a; done
run() { cd "$S" && HOME="$S" exec sh -c "$line"; }
case "$host" in me@old|office) run;; esac
if [ -n "$batch" ]; then
  [ -f "$S/trusted" ] || { echo 'Host key verification failed.'; exit 255; }
  grep -q super-agent "$S/.ssh/authorized_keys" 2>/dev/null && run
  echo 'Permission denied (publickey,password).'; exit 255
fi
if [ ! -f "$S/trusted" ]; then
  echo 'ED25519 key fingerprint is SHA256:abcDEF123.'; printf 'Are you sure you want to continue connecting (yes/no/[fingerprint])? '
  read a; [ "$a" = yes ] || exit 255; touch "$S/trusted"
fi
[ -n "$none" ] && { echo 'Permission denied (publickey,password).'; exit 255; }
printf "me@new's password: "; stty -echo; read -r p; stty echo; echo
[ "$p" = '${PASSWORD}' ] || { echo 'Permission denied, please try again.'; exit 255; }
run
`;

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'servers-e2e-')));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), project = path.join(root, '猫狗识别'), server = path.join(root, 'server');
  for (const dir of [bin, home, data, project, server, path.join(home, '.ssh')]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(bin, 'ssh'), SSH(root), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nwhile [ $# -gt 2 ]; do shift; done\nexec cp "${1#*@old:}" "${2#*@old:}"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.ssh', 'config'), 'Host office\n  HostName 10.0.0.8\n  User me\n\nHost github.com\n  User git\n\nHost *\n  ServerAliveInterval 20\n');
  new Settings(path.join(data, 'settings.json')).setProject(project);
  const store = new MachineStore(path.join(data, 'machines.json'));
  const old = store.put({ name: '实验室', kind: 'ssh', host: 'me@old', os: 'unix', folder: server });
  const gpu = index => ({ index, name: 'NVIDIA GeForce RTX 4090', memory: 24564 });
  store.devices[old.id] = { gpus: [gpu(0), gpu(1)], slots: [{ id: '0', gpu: 0, mem: null, mig: null }, { id: '1', gpu: 1, mem: null, mig: null }] }; store.save();
  const work = path.join(server, 'super-agent-work'); fs.mkdirSync(work);
  fs.writeFileSync(path.join(data, 'servers.json'), JSON.stringify({ log: [], holds: {}, grants: [{ folder: project, machine: old.id, target: 'me@old||' + server, at: Date.now() }],
    jobs: [{ id: 'j1', scope: 'x', folder: project, request: null, machine: old.id, machineName: '实验室', name: '训练第一版模型', command: 'sleep 90', hours: 2, gpu: true, service: false, home: work, state: 'queued', at: Date.now() }] }));
  const shots = process.env.SUPER_AGENT_SERVER_SHOTS;
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  const shoot = async (page, name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (const scheme of ['light', 'dark']) { await page.emulateMedia({ colorScheme: scheme }); await page.waitForTimeout(350); await page.screenshot({ path: path.join(shots, name + '-' + scheme + '.png') }); }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  try {
    const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForFunction(() => document.getElementById('ask-dock'));
    await page.locator('#settings-button').click();
    // picked at once, while the parts above it are still being read and grow: it stays where it was called to, and is read
    await page.evaluate(() => document.querySelector('.cr-nav [data-to="servers-step"]').click());
    const card = page.locator('.sv-card');
    await page.locator('.sv-job', { hasText: '训练第一版模型' }).waitFor();
    await page.waitForFunction(() => { const top = document.getElementById('servers-step').getBoundingClientRect().top - document.querySelector('.cr-body').getBoundingClientRect().top; return top >= 0 && top < 60; });
    assert.equal(await card.count(), 1);
    assert.match(await card.innerText(), /RTX 4090 ×2/);
    assert.deepEqual(await page.locator('.sv-chip.add').allInnerTexts(), ['office'], 'the hosts of ~/.ssh/config, without the code sites and patterns');
    await page.waitForFunction(() => /分钟/.test(document.querySelector('.sv-job')?.textContent || ''));   // started by itself once the card was free
    await page.waitForTimeout(700);
    await shoot(page, 'servers');

    // a new server: its fingerprint, a wrong password, the right one
    await page.locator('.sv-add').click();
    await page.locator('.sv-form [name="host"]').fill('ssh -p 2200 me@new');
    await page.locator('.sv-form [name="password"]').fill('wrong');
    await page.locator('.sv-form [name="paid"]').click();
    await page.locator('.sv-form [name="price"]').fill('2.5');
    await page.locator('.sv-form [name="maxHours"]').fill('8');
    await page.waitForTimeout(400);
    await shoot(page, 'add');
    await page.locator('.sv-form button[type="submit"]').click();
    const ask = page.locator('#ask-dock .ask-card');
    await ask.waitFor();
    assert.match(await ask.innerText(), /SHA256:abcDEF123/);
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: path.join(shots, 'fingerprint-light.png') });
    await page.locator('#ask-dock .ask-btn.is-main').click();
    await page.locator('.sv-say.bad', { hasText: '密码不对' }).waitFor();
    assert.equal(await page.locator('.sv-form [name="password"]').inputValue(), '', 'the page does not keep it');
    await page.locator('.sv-form [name="password"]').fill(PASSWORD);
    await page.locator('.sv-form button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.sv-card').length === 2);
    assert.match(fs.readFileSync(path.join(server, '.ssh', 'authorized_keys'), 'utf8'), /^ssh-ed25519 \S+ super-agent\n$/);
    const saved = JSON.parse(await page.evaluate(() => window.superAgent.listServers().then(v => JSON.stringify(v.machines)))).find(m => m.host === 'me@new');
    assert.deepEqual([saved.port, saved.paid, saved.price, saved.maxHours, saved.key], [2200, true, 2.5, 8, true]);
    assert.equal(fs.statSync(path.join(data, 'ssh', 'super_agent_ed25519')).mode & 0o777, 0o600);
    const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));
    assert.deepEqual(files(data).filter(f => fs.readFileSync(f).includes(PASSWORD)), [], 'the password is nowhere');

    // one click for a host the terminal already knows
    await page.locator('.sv-chip.add').click();
    await page.waitForFunction(() => document.querySelectorAll('.sv-card').length === 3);
    await page.waitForTimeout(600);
    await shoot(page, 'three');

    // 就是这台电脑 is on the same list (the research floor trains there): the form then asks for nothing about SSH or money
    await page.locator('.sv-add').click();
    await page.locator('.sv-form [name="kind"]').selectOption('local');
    assert.equal(await page.locator('.sv-form [name="host"]').isVisible(), false);
    assert.equal(await page.locator('.sv-form [name="paid"]').isVisible(), false);
    await shoot(page, 'add-local');
    await page.locator('.sv-form button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.sv-card').length === 4);
    const here = page.locator('.sv-card', { hasText: '这台电脑' });
    await shoot(page, 'four');
    await here.locator('.sv-off').click();
    await ask.waitFor(); await page.waitForTimeout(400);
    await page.locator('#ask-dock .ask-btn.is-main').click();
    await page.waitForFunction(() => document.querySelectorAll('.sv-card').length === 3);

    // a rented machine its platform switches on and off: the token is asked for first, and a token not kept does not add the machine twice
    await page.locator('.sv-add').click();
    const cloud = page.locator('.sv-form');
    await cloud.locator('[name="host"]').fill('me@old');
    await cloud.locator('.mf-more > summary').click();
    await cloud.locator('[name="folder"]').fill(path.join(server, 'cloud'));
    await cloud.locator('[name="paid"]').click();
    assert.equal(await cloud.locator('[name="cloudKey"]').isVisible(), false);
    await cloud.locator('[name="platform"]').selectOption('runpod');
    await cloud.locator('[name="instance"]').fill('abc123def456');
    await shoot(page, 'add-cloud');
    await cloud.locator('button[type="submit"]').click();
    await page.locator('.sv-say.bad', { hasText: '请填平台令牌' }).waitFor();
    for (let i = 0; i < 2; i++) {
      await cloud.locator('[name="cloudKey"]').fill('token-e2e');
      await cloud.locator('button[type="submit"]').click();
      await ask.waitFor(); await page.waitForTimeout(400);
      await page.locator('#ask-dock .ask-btn:not(.is-main)').first().click();
      await page.locator('.sv-say.bad', { hasText: '未保存令牌' }).waitFor();
      assert.equal(await cloud.locator('[name="cloudKey"]').inputValue(), '');
    }
    const rented = (await page.evaluate(() => window.superAgent.listServers())).machines.filter(m => m.platform === 'runpod');
    assert.deepEqual(rented.map(m => [m.host, m.paid]), [['me@old', true]]);
    await cloud.getByRole('button', { name: '取消' }).click();
    await cloud.waitFor({ state: 'detached' });

    // stop the task, take the permission back
    await page.locator('.sv-job button').click();
    await page.locator('.sv-job').waitFor({ state: 'detached' });
    await page.locator('.sv-grants .sv-chip').click();
    await page.locator('.sv-grants').waitFor({ state: 'detached' });
    const kept = JSON.parse(fs.readFileSync(path.join(data, 'servers.json'), 'utf8'));
    assert.deepEqual([kept.jobs[0].state, kept.grants.length], ['cancelled', 0]);

    // removing asks first, and takes our key off that server again
    const third = page.locator('.sv-card', { hasText: 'me@new' });
    await third.locator('.sv-off').click();
    await ask.waitFor(); await page.waitForTimeout(400);
    await page.locator('#ask-dock .ask-btn.is-main').click();
    await page.waitForFunction(() => document.querySelectorAll('.sv-card').length === 3);
    assert.doesNotMatch(fs.readFileSync(path.join(server, '.ssh', 'authorized_keys'), 'utf8'), /super-agent/);
    assert.deepEqual(errors, []);
    console.log('servers e2e ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
