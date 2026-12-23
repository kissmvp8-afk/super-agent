'use strict';
// A Windows computer as the server, for real (Windows CI runner only): its own OpenSSH server, two throw-away accounts (an administrator and an
// ordinary one) that nobody is logged in to, the password typed once (ssh-setup.js), then the tools the AIs use (server-tools.js) and a background
// task (machine.js). It adds accounts and a service to the computer it runs on, so it refuses to run outside CI.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const machine = require('../src/machine');
const { ServerTools } = require('../src/server-tools');
const { SshSetup } = require('../src/ssh-setup');

if (process.platform !== 'win32' || !process.env.CI) { console.log('windows server e2e: only on a Windows CI runner'); process.exit(0); }

// without the module path of the PowerShell 7 that CI starts us from: Windows PowerShell cannot load its modules
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
const ps = script => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; ' + script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const step = words => console.log('· ' + words);
const failed = [];   // one part failing does not hide what the others say
const section = async (words, body) => { step(words); try { await body(); } catch (error) { failed.push(words); console.error(error); } };
const until = async (what, look, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await look(); if (v) return v; await new Promise(r => setTimeout(r, 500)); } throw new Error('没等到：' + what); };

(async () => {
  const password = 'Aa1!' + crypto.randomBytes(12).toString('hex');
  step('OpenSSH server');
  ps("if (!(Get-Service sshd -ErrorAction SilentlyContinue)) { Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null }; Start-Service sshd; (Get-Service sshd).Status");
  // the password goes in by stdin, not on a command line
  for (const [name, group] of [['sa-admin', 'S-1-5-32-544'], ['sa-user', 'S-1-5-32-545']]) {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference="Stop"; $p=ConvertTo-SecureString ([Console]::In.ReadLine()) -AsPlainText -Force; New-LocalUser -Name ' + name + ' -Password $p | Out-Null; Add-LocalGroupMember -SID ' + group + ' -Member ' + name], { env, input: password + '\r\n', stdio: ['pipe', 'inherit', 'inherit'] });
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-server-')), cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const store = new machine.MachineStore(path.join(dir, 'machines.json')), machines = new machine.Machines({ store });
  const confirmed = [], seenOnScreen = [];
  const pty = { spawn: (...a) => { const term = require('node-pty').spawn(...a); seenOnScreen.push('$ ' + a[1].at(-1).slice(0, 30) + '\n'); term.onData(d => { seenOnScreen.push(d); }); return term; } };
  const setup = new SshSetup({ dir: path.join(dir, 'ssh'), exec: (...a) => machines.exec(...a), pty, confirm: async (m, d) => { confirmed.push(d); return true; } });
  machine.useKey(setup.key);
  const tools = new ServerTools({ file: path.join(dir, 'servers.json'), dir: path.join(dir, 'bridge'), machines, store, pollMs: 1000, ask: async () => true });
  const run = (scope = 'one') => ({ access: 'act', by: 'claude', scope, folder: '/p/yolo', request: 'r', cwd, options: {} });
  const act = (name, args, scope) => tools.act(run(scope), name, args).then(r => r.text);
  try {
    step('the password, once');
    const admin = { host: 'sa-admin@127.0.0.1' };
    await assert.rejects(setup.connect({ ...admin, password: 'wrong' }), /密码不对/);
    const seen = await setup.connect({ ...admin, password });
    assert.deepEqual([seen.ok, seen.os, seen.key], [true, 'windows', true], JSON.stringify(seen));
    assert.match(confirmed[0], /SHA256:/);
    assert.equal((await setup.connect(admin)).key, true, 'no password the second time');

    step('a folder with a Chinese name and a space');
    const box = store.put({ name: '显卡机', kind: 'ssh', ...admin, os: 'windows', folder: seen.home + '/训练 区', key: true });
    assert.equal((await machines.exec('ssh', [...machine.sshArgs(box), box.host, 'mkdir "' + box.folder.replace(/\//g, '\\') + '"'])).code, 0);
    assert.equal((await machines.check(box)).ok, true);

    const waiting = () => Number(ps("@(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'python*' -and $_.CommandLine -like '*wait.py*' }).Count"));
    await section('commands, output in UTF-8 and in GBK', async () => {
      fs.writeFileSync(path.join(cwd, '说话.py'), "import sys\nsys.stdout.buffer.write('训练开始\\n'.encode('gbk'))\nsys.stdout.flush()\nprint('第 1 轮 🚀')\n");
      fs.writeFileSync(path.join(cwd, 'wait.py'), 'import time\nprint("waiting", flush=True)\ntime.sleep(600)\n');
      assert.match(await act('server_upload', { paths: ['.'] }), /说话\.py/);
      assert.match(await act('server_run', { command: 'echo first&& cd&& exit /b 3' }), /退出码 3\nfirst\r?\nC:.*super-agent-work/);
      assert.match(await act('server_run', { command: 'python 说话.py > out.txt && type out.txt' }), /训练开始\r?\n第 1 轮 🚀/);
      assert.match(await act('server_look', { what: 'read', path: 'out.txt', lines: 1 }), /^第 1 轮 🚀$/);
      assert.match(await act('server_look', { what: 'files' }), /说话\.py/);
      await act('server_download', { path: 'out.txt', to: 'back/out.txt' });
      assert.match(machine.decodeText(fs.readFileSync(path.join(cwd, 'back', 'out.txt'))), /训练开始/);
    });

    await section('a background task with nobody logged in: all of its output, its exit code', async () => {
      await act('server_job_start', { name: '训练', command: 'echo 100% ready&& python -c "import sys; print(\'a & b > c\')" && python 说话.py && exit /b 4', hours: 1, gpu: false });
      const [job] = tools.data.jobs;
      await until('训练结束', () => !['queued', 'starting', 'running'].includes(job.state));
      assert.deepEqual([job.state, job.exit], ['done', 4], JSON.stringify(job));
      assert.match(job.tail, /100% ready[\s\S]*a & b > c[\s\S]*训练开始[\s\S]*第 1 轮 🚀/);
    });

    await section('stopped: nothing of it stays', async () => {
      await act('server_job_start', { name: '长任务', command: 'echo go&& python wait.py', hours: 1, gpu: false });
      const long = tools.data.jobs.at(-1);
      await until('长任务的输出', async () => { await tools.poll(long); return /waiting/.test(long.tail || ''); });
      assert.equal(long.state, 'running');
      assert.ok(waiting() > 0);
      await act('server_job_stop', { job: long.id });
      await until('进程都没了', () => waiting() === 0, 15000);
    });

    await section('cut off (as by a restart): said, not shown as running for ever', async () => {
      await act('server_job_start', { name: '断掉的', command: 'python wait.py', hours: 1, gpu: false }, 'two');
      const cut = tools.data.jobs.at(-1);
      await until('起来', () => waiting() > 0);
      ps("Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*" + cut.job.token + "\\run.cmd*' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId | Out-Null }");
      await until('发现断了', () => cut.state === 'lost');
      assert.equal(ps("@(Get-ScheduledTask -TaskName 'SuperAgent-*' -ErrorAction SilentlyContinue | Where-Object State -eq 'Running').Count"), '0');
    });

    await section('an ordinary account: its own key file; a task that cannot start says why', async () => {
      const user = { host: 'sa-user@127.0.0.1' };
      const plain = await setup.connect({ ...user, password });
      assert.deepEqual([plain.ok, plain.os, plain.key], [true, 'windows', true], JSON.stringify(plain));
      store.put({ name: '普通', kind: 'ssh', ...user, os: 'windows', folder: plain.home, key: true });
      assert.match(await act('server_run', { machine: '普通', command: 'whoami' }, 'three'), /sa-user/);
      const said = await act('server_job_start', { machine: '普通', name: '试试', command: 'whoami', hours: 1, gpu: false }, 'three').catch(e => e.message);
      console.log('  ' + said.split('\n')[0]);
      assert.match(said, /请在那台电脑上登录这个账号|sa-user/);
    });

    await section('removed: the key is taken off', async () => {
      await setup.uninstall({ ...admin, os: 'windows', key: true });
      assert.equal((await setup.look({ ...admin, key: true })).ok, false);
    });

    if (failed.length) throw new Error('没过：' + failed.join('；'));
    console.log('windows server e2e ok');
  } catch (error) {
    console.error(error, '\n登录时屏幕上的：', JSON.stringify(seenOnScreen.join('')).slice(-4000), '\n最后的任务：', JSON.stringify(tools.data.jobs.slice(-2).map(({ config, ...j }) => j), null, 1));
    process.exitCode = 1;
  } finally {
    tools.close();
    ps("Remove-LocalUser sa-admin -ErrorAction SilentlyContinue; Remove-LocalUser sa-user -ErrorAction SilentlyContinue");
    process.exit(process.exitCode || 0);
  }
})().catch(error => { console.error(error); process.exit(1); });
