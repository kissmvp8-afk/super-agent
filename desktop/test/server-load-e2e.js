'use strict';
// 「负载」页的真窗口检查：顶栏「负载」按钮一步打开，本机（真实本地探测）+ 两台替身 SSH 服务器一起出现。
// GPU 服务器卡片按探测文本画 2 个显卡槽、显存、负载均值；挂起的慢/死服务器不会拖住本机和其他机器采样；
// 数值和画布由同一个 rAF 连续推着走（采样过程里能看到旧值与新值之间的中间值），粒子疏密和快慢随负载变化，关页即停 rAF 与 SSH；
// 切换目标水位后超过新目标会产生真实事件；连不上的服务器显示连接中断而不编造数字。不联网、用不到真账号。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright/test');
const { Settings } = require('../src/settings');
const { MachineStore } = require('../src/machine');

const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'load-e2e-')));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), project = path.join(root, 'proj');
  for (const dir of [bin, home, data, project]) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });

  const sshScript = `#!/bin/sh
host=; line=
for a in "$@"; do
  case "$a" in *@*) host=$a ;; esac
  line=$a
done
key=$(printf '%s' "$host" | tr -cd 'A-Za-z0-9')
count=$(cat "${root}/calls_$key" 2>/dev/null || echo 0)
echo $((count + 1)) > "${root}/calls_$key"
case "$host" in
  me@down-box) sleep 6; echo 'connect to host 10.9.9.9: Connection refused' >&2; exit 255 ;;
  me@gpu-box)
    case "$line" in
      *CPU_A*)
        mode=$(cat "${root}/mode" 2>/dev/null || echo low)
        if [ "$mode" = high ]; then
          cat <<'EOF'
CORES 32
LOAD 5.40 3.10 2.00
MEM 65536000 14745600
CPU_A 1000 0 500 4000 200 20 20 10
CPU_B 1430 0 710 4030 230 20 20 10
GPU 0, NVIDIA GeForce RTX 4090, 91, 21000, 24564
GPU 1, NVIDIA A100 80GB, 78, 31000, 81920
PROC_MARK 1
GPROC 501 16384 /root/tita_train|python train.py --task tita_cruise
GPROC 201 18432 /root/llm-finetune|python train.py --model a800
GPROC 202 16384 /root/llm-finetune|python train.py --model a800
PPROC 201 175.2 /root/llm-finetune|python train.py --model a800
PSTG 501 /root/tita_train/train.log|18:02:10 INFO 当前阶段：训练高速巡航 | epoch 31/60
GPROC 880 31000 /opt/vllm-serving|python -m vllm.entrypoints.openai.api_server --model Qwen2.5-72B --port 8000
PPROC 880 96.4 /opt/vllm-serving|python -m vllm.entrypoints.openai.api_server --model Qwen2.5-72B --port 8000
EOF
        else
          cat <<'EOF'
CORES 32
LOAD 1.10 1.20 1.30
MEM 65536000 34000000
CPU_A 1000 0 500 4000 200 20 20 10
CPU_B 1150 0 575 4235 240 20 20 10
GPU 0, NVIDIA GeForce RTX 4090, 38, 9000, 24564
GPU 1, NVIDIA A100 80GB, 42, 12000, 81920
PROC_MARK 1
GPROC 501 8192 /root/tita_train|python train.py --task tita_brake_speed
GPROC 201 8192 /root/llm-finetune|python train.py --model a800
GPROC 202 10240 /root/llm-finetune|python train.py --model a800
PPROC 201 62.5 /root/llm-finetune|python train.py --model a800
PSTG 501 /root/tita_train/train.log|18:01:02 INFO 当前阶段：训练刹车速度 | epoch 18/60
PPROC 305 42.0 /opt/data-prep|python clean_dataset.py --workers 4
EOF
        fi
        ;;
      *) exit 2 ;;
    esac
    ;;
  *) exit 255 ;;
esac
exit 0
`;
  fs.writeFileSync(path.join(bin, 'ssh'), sshScript, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'mode'), 'low\n');
  new Settings(path.join(data, 'settings.json')).setProject(project);
  const store = new MachineStore(path.join(data, 'machines.json'));
  const gpu = store.put({ name: '双卡训练机', kind: 'ssh', host: 'me@gpu-box', os: 'unix', folder: root });
  store.put({ name: '连不上的机器', kind: 'ssh', host: 'me@down-box', os: 'unix', folder: root });

  const shots = process.env.SUPER_AGENT_LOAD_SHOTS || '';
  const app = await _electron.launch({
    executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh',
      LANG: 'C.UTF-8', SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true',
      DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' },
  });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector('#side-load', { state: 'visible' });
    await page.waitForFunction(() => Boolean(window.ServerLoadPage && document.querySelector('#load-page .sload-inner')));

    // 1. The entry in the list pane opens the page; local + 2 SSH machines render real slots and metrics.
    await page.locator('#side-load').click();
    await page.waitForFunction(() => document.getElementById('side-load').getAttribute('aria-expanded') === 'true');
    assert.equal(await page.locator('#side-load').getAttribute('aria-expanded'), 'true');
    await page.locator(`.sl-card[data-id="${gpu.id}"] .sl-slot-label`).first().waitFor();

    const gpuCard = page.locator(`.sl-card[data-id="${gpu.id}"]`);
    await page.waitForFunction(id => {
      const c = document.querySelector(`.sl-card[data-id="${id}"]`);
      // 每个数都在各自滑向真实读数，等它们都到了再比
      const says = q => c?.querySelector(q)?.textContent;
      return c && [...c.querySelectorAll('.sl-slot-label')].map(x => x.textContent).join() === '38%,42%'
        && says('.sl-metric[data-metric="gpu"] strong') === '40%' && says('.sl-metric[data-metric="cpu"] strong') === '45%';
    }, gpu.id);
    assert.equal(await gpuCard.locator('.sl-slot-label').allTextContents().then(a => JSON.stringify(a)), '["38%","42%"]');
    assert.equal(await gpuCard.locator('.sl-slot-code').allTextContents().then(a => JSON.stringify(a)), '["G0","G1"]');
    assert.equal(await gpuCard.locator('.sl-metric[data-metric="gpu"] strong').innerText(), '40%', 'GPU average load is the highlighted primary metric');
    assert.equal(await gpuCard.locator('.sl-metric[data-metric="cpu"] strong').innerText(), '45%');
    assert.equal(await gpuCard.locator('.sl-metric').nth(3).locator('strong').innerText(), '60%');
    // Running projects are named from real process cwd/cmd + GPU memory, with honest right-hand metric and tooltips.
    await gpuCard.locator('.sl-proj-name', { hasText: 'llm-finetune' }).waitFor();
    const projNames = await gpuCard.locator('.sl-proj-name').allTextContents();
    assert.ok(projNames.some(n => n.includes('llm-finetune')), 'GPU project named from cwd: ' + projNames.join(','));
    assert.ok(projNames.some(n => n.includes('clean_dataset') || n.includes('data-prep')), 'CPU project listed too: ' + projNames.join(','));
    assert.match(await gpuCard.locator('.sl-proj').first().locator('.sl-proj-val').innerText(), /^显存 [\d.]+G$/);
    assert.match(await gpuCard.locator('.sl-proj').first().getAttribute('title'), /train\.py/);
    // 具体项目 + 当前阶段名称（来自进程日志最新阶段行），阶段行直接可见
    const titaRow = gpuCard.locator('.sl-proj', { hasText: 'tita训练' }).first();
    await titaRow.locator('.sl-proj-stageval', { hasText: '训练刹车速度' }).waitFor();
    assert.match(await titaRow.getAttribute('title'), /训练日志最新阶段行[\s\S]*tita_train\/train\.log[\s\S]*训练刹车速度/);
    assert.equal(await gpuCard.locator('.sl-proj', { hasText: 'vllm' }).count(), 0, 'vllm not started yet in low mode');
    assert.equal(await gpuCard.locator('.sl-slot-label').count(), 2);
    assert.equal(await gpuCard.locator('.sl-strip .tk').count(), 36);
    // 整块画面是一张画布：柱子聚成形后按真实读数点亮；500ms 里所有粒子一共飞了多远，低负载少、高负载多
    assert.equal(await gpuCard.locator('canvas').count(), 1);
    const stats = () => page.evaluate(id => window.ServerLoadPage.stats(id), gpu.id);
    await page.waitForFunction(id => { const s = window.ServerLoadPage.stats(id); return s && s.slots.length === 2 && s.slots.every(x => x.formed) && s.arrived > 0; }, gpu.id);
    const first = await stats();
    assert.ok(first.slots.every(x => x.lit >= 20 && x.lit <= 28), '38% and 42% of 60 cells are lit: ' + JSON.stringify(first.slots));
    assert.ok(await gpuCard.locator('canvas').evaluate(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 60) n++; return n > 500 && c.width >= c.clientWidth; }), 'and there is a picture on it');
    const flowTravelPx = async ms => { const a = await stats(); await page.waitForTimeout(ms); const b = await stats(); return (b.travelled - a.travelled) / Math.max(1, b.at - a.at) * 1000; };
    await page.waitForTimeout(700);
    const lowTravel = await flowTravelPx(500);

    // Local machine card is there and measured from this real computer
    const localCard = page.locator('.sl-card[data-id="local-load"]');
    await localCard.locator('.sl-metric').first().locator('strong').filter({ hasText: '%' }).waitFor();
    assert.match(await localCard.locator('.sl-metric').nth(1).locator('span').innerText(), /内存|显存/);

    // Unreachable machine hangs 6s on its first probe, yet the GPU machine still gets its second independent poll while it hangs.
    const counterFile = path.join(root, 'calls_megpubox');
    const downCard = page.locator('.sl-card', { hasText: '连不上的机器' });
    let gpuCallsNow = 0, downStillPending = false;
    for (let i = 0; i < 45; i++) {
      gpuCallsNow = Number(fs.readFileSync(counterFile, 'utf8').trim());
      downStillPending = !(await downCard.locator('.sl-state-chip.bad').count());
      if (gpuCallsNow >= 2) break;
      await page.waitForTimeout(100);
    }
    assert.ok(gpuCallsNow >= 2, 'a hanging server does not block polling of other machines');
    assert.ok(downStillPending, 'GPU machine finished 2 probes before the hanging server even failed once');
    await page.waitForFunction(() => document.querySelectorAll('#load-page .sl-card').length === 3 && !document.getElementById('load-page').hidden);
    await downCard.locator('.sl-state-chip.bad', { hasText: '连接中断' }).waitFor();
    assert.ok(await downCard.locator('.sl-err').innerText().then(t => t.length > 0));
    assert.equal(await downCard.locator('.sl-projs-foot.empty').innerText(), '连接中断，暂时读不到在跑项目');

    // 2. Target switch 60 -> 70: target readout glides through intermediate values (not a hard snap).
    await page.evaluate(id => {
      const tEl = document.querySelector(`.sl-card[data-id="${id}"] .sl-metric:last-child strong`);
      window.__tTrace = [];
      const t0 = performance.now();
      const h = setInterval(() => {
        const n = parseInt(tEl.textContent, 10);
        if (Number.isFinite(n)) window.__tTrace.push(n);
        if (performance.now() - t0 > 1500) clearInterval(h);
      }, 20);
    }, gpu.id);
    await page.locator('.sload-tbtn[data-target="70"]').click();
    await page.waitForFunction(id => document.querySelector(`.sl-card[data-id="${id}"] .sl-metric:last-child strong`)?.textContent === '70%', gpu.id);
    await page.waitForTimeout(300);
    const tTrace = await page.evaluate(() => window.__tTrace);
    assert.ok(tTrace[0] === 60 && tTrace.includes(70), 'target trace starts at 60 and ends at 70: ' + tTrace.join(','));
    assert.ok(tTrace.some(n => n > 60 && n < 70), 'target tween passes through intermediate numbers: ' + tTrace.join(','));

    // 3. Load rises low -> high: GPU load readout (40% -> 85% avg) tweens smoothly; flow runs faster at high load.
    await page.evaluate(id => {
      const cEl = document.querySelector(`.sl-card[data-id="${id}"] .sl-metric[data-metric="gpu"] strong`);
      window.__cpuTrace = [];
      const t0 = performance.now();
      const h = setInterval(() => {
        const n = parseInt(cEl.textContent, 10);
        if (Number.isFinite(n)) window.__cpuTrace.push(n);
        if (performance.now() - t0 > 2000) clearInterval(h);
      }, 20);
    }, gpu.id);
    fs.writeFileSync(path.join(root, 'mode'), 'high\n');
    await page.locator('.sload-refresh').click();
    await gpuCard.locator('.sl-events', { hasText: '负载升过目标 70%' }).waitFor();
    await page.waitForFunction(id => document.querySelector(`.sl-card[data-id="${id}"] .sl-metric[data-metric="gpu"] strong`)?.textContent === '85%', gpu.id);
    await page.waitForFunction(id => document.querySelector(`.sl-card[data-id="${id}"] .sl-metric[data-metric="cpu"] strong`)?.textContent === '91%', gpu.id);
    await gpuCard.locator('.sl-proj-name', { hasText: 'vllm' }).waitFor();
    // 阶段推进：同一 tita训练 行原地更新为新阶段，vllm 行展示模型名子行
    await gpuCard.locator('.sl-proj', { hasText: 'tita训练' }).first().locator('.sl-proj-stageval', { hasText: '训练高速巡航' }).waitFor();
    assert.match(await gpuCard.locator('.sl-proj', { hasText: 'vllm' }).first().locator('.sl-proj-stage').innerText(), /模型[\s\S]*Qwen2\.5-72B/);
    await page.waitForTimeout(300);
    const cpuTrace = await page.evaluate(() => window.__cpuTrace);
    assert.ok(cpuTrace[0] === 40 && cpuTrace.at(-1) === 85, 'GPU avg trace goes 40 -> 85: ' + cpuTrace.slice(0, 8).join(',') + '...' + cpuTrace.at(-1));
    assert.ok(cpuTrace.some(n => n > 40 && n < 85), 'GPU load readout is interpolated rather than jumping: ' + cpuTrace.join(','));
    assert.ok(cpuTrace.every((n, i) => i === 0 || n >= cpuTrace[i - 1] - 1), 'rising tween never jumps backwards');
    // 高负载下粒子确实比低负载更密更快；两次采样之间画面一直在走，历史图一列一列往左推
    await page.waitForTimeout(600);
    const highTravel = await flowTravelPx(500);
    assert.ok(lowTravel > 0 && highTravel > lowTravel * 1.5, `flow is denser and faster at high load (${highTravel.toFixed(0)} px/s > ${lowTravel.toFixed(0)} px/s)`);
    const scrollA = await stats();
    await page.waitForTimeout(1700);
    const scrollB = await stats();
    assert.ok(scrollB.frames > scrollA.frames + 5, 'the canvas keeps moving between samples');
    assert.ok(scrollB.columns > scrollA.columns, 'the history chart keeps taking new columns');

    // 系统要减少动态效果：停成一张静态的图，不再起循环；取消后又动起来
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(id => window.ServerLoadPage.stats(id).still && !window.ServerLoadPage.animating(), gpu.id);
    assert.equal((await stats()).alive, 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(id => !window.ServerLoadPage.stats(id).still && window.ServerLoadPage.animating(), gpu.id);

    // Screenshots for visual check (when asked)
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, 'page-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, 'page-dark.png') });
      await gpuCard.screenshot({ path: path.join(shots, 'gpu-card.png') });
      await localCard.screenshot({ path: path.join(shots, 'local-card.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    // 4. Pause & close: while closed no more SSH probes are sent; closing mid-tween stops rAF immediately.
    await page.locator('.sload-pause').click();
    assert.equal(await page.locator('.sload-pause').innerText(), '继续');
    await page.locator('.sload-pause').click();
    assert.equal(await page.locator('.sload-pause').innerText(), '暂停');

    await page.locator('.sload-tbtn[data-target="50"]').click();
    await page.locator('.sload-close').click();
    await page.waitForFunction(() => document.getElementById('load-page').hidden);
    assert.equal(await page.locator('#side-load').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => window.ServerLoadPage.animating()), false, 'closing page cancels requestAnimationFrame loop at once');
    const frozenText = await page.evaluate(id => document.querySelector(`.sl-card[data-id="${id}"] .sl-metric strong`)?.textContent, gpu.id);
    await page.waitForTimeout(650);
    assert.equal(await page.evaluate(id => document.querySelector(`.sl-card[data-id="${id}"] .sl-metric strong`)?.textContent, gpu.id), frozenText,
      'numbers do not keep changing behind the closed page');

    const beforeClose = Number(fs.readFileSync(counterFile, 'utf8').trim());
    await page.waitForTimeout(4600);
    const afterWait = Number(fs.readFileSync(counterFile, 'utf8').trim());
    assert.equal(afterWait, beforeClose, 'closing the page stops background SSH polling completely');

    // Reopen with keyboard Escape closes cleanly too
    await page.locator('#side-load').click();
    await page.waitForFunction(() => !document.getElementById('load-page').hidden);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('load-page').hidden);
    assert.equal(await page.evaluate(() => window.ServerLoadPage.animating()), false);

    assert.deepEqual(errors, [], 'no renderer page errors');
    console.log('server-load e2e ok');
  } catch (e) {
    if (errors.length) console.error('PAGE ERRORS:', errors.join(' | '));
    throw e;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
