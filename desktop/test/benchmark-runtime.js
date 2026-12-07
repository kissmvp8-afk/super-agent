// Offline A/B. Pass an unchanged checkout of the comparison revision; both sides use the same fixtures and Chromium.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function experiments(src) {
  const { confirm, expected, measure, manifest } = require(path.join(src, 'research-protocol'));
  const protocol = confirm({
    checkpoints: ['L128', 'L256', 'L512', 'L896'], trainingSeed: 3, evaluationSeed: 11,
    platform: 'simulation', environment: 'controlled',
    windows: [{ kind: 'stop', from: 0, to: 199 }, { kind: 'track', from: 200, to: 399, target: 1 }, { kind: 'stop', from: 400, to: 599 }],
  });
  const cases = expected(protocol).map((unit, i) => ({
    ...unit, trainingSeed: 3, evaluationSeed: 11, survived: i % 17 !== 0, taskPass: i % 13 !== 0,
    decimals: i % 2 ? 3 : undefined,
    samples: Array.from({ length: 600 }, (_, step) => ({
      step, vx: (step >= 200 && step < 400 ? 1 : 0) + 0.04 * Math.sin(step + i),
      vy: 0.02 * Math.cos(step), wz: -0.07 * Math.sin(i + step),
    })).reverse(),
  }));
  return () => manifest(protocol, cases.map(row => ({ ...measure(protocol, row), attempt: 'first' })));
}

// Paint every public side/front/worker pose on its native pixel grid; keep frame IDs, palette and timing in the comparison.
function spriteSnapshot() {
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 18;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const frames = [];
  let markupBytes = 0;
  for (const provider of ['claude', 'codex', 'antigravity', 'deepseek', 'kimi', 'grok', 'glm']) {
    for (const svg of [Mascots.picture(provider), Mascots.picture(provider, 'front'), Mascots.worker(provider)]) {
      document.body.append(svg);
      markupBytes += svg.outerHTML.length; // ASCII markup
      for (const frame of svg.querySelectorAll('.idle,.frame')) {
        ctx.clearRect(0, 0, 24, 18);
        for (const shape of frame.querySelectorAll('path')) {
          let color = 0;
          for (const c of shape.getAttribute('class')) color = (color * 31 + c.charCodeAt(0)) >>> 0;
          ctx.fillStyle = '#' + (color & 0xffffff).toString(16).padStart(6, '0');
          ctx.fill(new Path2D(shape.getAttribute('d')));
        }
        const timing = frame.getAnimations().flatMap(a => a.effect.getKeyframes().map(f => [f.offset, f.opacity]));
        frames.push([svg.getAttribute('class'), frame.dataset.frame, timing, canvas.toDataURL()]);
      }
      svg.remove();
    }
  }
  return { frames, markupBytes };
}

async function phone(src, browser) {
  const { PhoneLink } = require(path.join(src, 'phone'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sa-bench-phone-'));
  const link = new PhoneLink({ dataDir: dir, actions: {} });
  try {
    const { port } = await link.start(0, '127.0.0.1');
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('response', res => {
        if (['script', 'stylesheet', 'document'].includes(res.request().resourceType()) && !res.ok())
          errors.push(res.status() + ' ' + res.url());
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 125000, uploadThroughput: 125000 });
      const loads = [];
      for (let i = 0; i < 5; i++) {
        await page.goto('http://127.0.0.1:' + port, { waitUntil: 'load' });
        loads.push(await page.evaluate(() => {
          const [nav] = performance.getEntriesByType('navigation');
          const assets = performance.getEntriesByType('resource').filter(r => ['link', 'script'].includes(r.initiatorType));
          return { ms: nav.domContentLoadedEventEnd, bytes: [nav, ...assets].reduce((n, r) => n + r.encodedBodySize, 0), assets: assets.length + 1 };
        }));
      }
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => Settle.kind(document.createElement('p'))), 'p.');
      const { frames, markupBytes } = await page.evaluate(spriteSnapshot);
      assert.ok(frames.filter(([, id]) => id).every(([, , timing]) => timing.length > 0));
      return { medianMs: median(loads.map(r => r.ms)), bytes: loads[0].bytes, assets: loads[0].assets, frames: frames.length, spriteHash: sha(frames), markupBytes };
    } finally {
      await page.close();
    }
  } finally {
    await link.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  assert.ok(process.argv[2], 'pass the baseline repository root');
  const srcs = [path.resolve(process.argv[2], 'desktop/src'), path.resolve(__dirname, '../src')];
  const run = srcs.map(experiments);
  const baseline = run[0]();
  assert.deepEqual(run[1](), baseline);
  const times = [[], []];
  for (let i = 0; i < 13; i++) {
    for (const side of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      run[side]();
      if (i >= 4) times[side].push(performance.now() - start);
    }
  }
  console.log('research', { trajectories: baseline.planned, outputHash: sha(baseline), medianMs: times.map(median) });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  try {
    const before = await phone(srcs[0], browser), after = await phone(srcs[1], browser);
    assert.ok(before.bytes > 0 && after.bytes > 0);
    assert.equal(before.spriteHash, after.spriteHash);
    console.log('phone', { before, after });
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
