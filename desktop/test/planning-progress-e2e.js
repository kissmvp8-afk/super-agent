'use strict';
// Real desktop renderer in headless Chromium with an offline Electron IPC fixture.
// No profile, account, vendor CLI or remote resource is used.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, expect } = require('playwright/test');
const { PlanningProgress } = require('../src/planning-progress');
const { liveProgress } = require('../src/project-live-progress');

async function main() {
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: ['--disable-background-networking', '--no-sandbox'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1350, height: 900 }, reducedMotion: 'reduce' });
    // Serve production assets from disk through Playwright's request fixture, with the network offline.
    const desktop = path.resolve(__dirname, '..');
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const name = decodeURIComponent(url.pathname).slice(1);
      if (
        url.origin !== 'http://127.0.0.1' ||
        name.split('/').includes('..') ||
        !/^(src\/renderer\/|src\/attachment-types\.js$|node_modules\/@xterm\/)/.test(name)
      )
        return route.abort();
      try {
        await route.fulfill({ path: path.join(desktop, name) });
      } catch {
        await route.fulfill({ status: 404, body: '' });
      }
    });
    await page.context().setOffline(true);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const time = new Date('2026-01-01T12:00:00Z');
    await page.clock.install({ time });
    const folder = 'fixture',
      request = 'room-plan',
      project = { folder, name: '合成演示项目' };
    const floor = (template, label, state, idx) => ({
      id: template,
      template,
      name: ['调研层', '研究层', '写作层'][idx],
      level: idx + 1,
      state: 'active',
      ready: true,
      requests: [template],
      rooms: [{ id: template }],
      steps: { request: template, steps: [{ name: label, state, since: +time }] },
    });
    const floors = [
      floor('survey', '比较方案', 'doing', 0),
      floor('research', '你确认路线图', 'wait', 1),
      floor('writing', '核稿', 'doing', 2),
    ];
    const events = [];
    const ledger = new PlanningProgress({
      now: () => +time,
      providerName: (id) => (id === 'codex' ? 'ChatGPT' : 'Claude'),
      emit: (e) => events.push({ ...e }),
    });
    const job = ledger.begin(folder, request, request, 'draft');
    project.id = ledger.snapshot(folder, request).project;
    const prepare = events.at(-1);
    const missing = ['给谁用', '怎么算成功'];
    const card = {
      id: 'card',
      kind: 'project',
      status: 'open',
      prepared: false,
      seed: { core: '整理样本' },
      version: 1,
      title: '合成项目卡',
      missing,
    };
    await page.addInitScript(
      ({ project, request, floors, rows, prepare, card }) => {
        const callbacks = {};
        window.fixtureProgress = (e) => {
          window.fixtureSnapshot = e;
          callbacks.onPlannerProgress?.(e);
        };
        window.fixtureSnapshot = prepare;
        const items = [request, ...floors.map((f) => f.id)].map((id) => ({
          id,
          text: '合成任务 ' + id,
          state: 'pending',
          outline: { versions: 0, approved: false },
        }));
        const chosen = { id: 'codex', name: 'ChatGPT', chosen: true, ready: true, models: [] };
        const state = {
          project,
          providers: [chosen],
          roles: [],
          recommendation: {},
          handsOff: 'watch',
          working: [],
          planningNow: [request],
          customRoles: [],
          starters: [],
          rules: [],
          critics: [],
          usage: {},
          available: ['codex'],
        };
        const brief = { floors: [], total: 0, done: 0, working: 0, waiting: 0 };
        const hub = {
          folder: project.folder,
          name: project.name,
          messages: [{ id: 'm', at: 1, role: 'coordinator', text: '请核对卡片。', projectCard: card }],
          liveProgress: rows,
          brief: {},
          overview: null,
          pacing: {},
          agents: [],
        };
        const api = {
          state: async () => state,
          listRequests: async () => items,
          listFloors: async () => ({ floors, templates: {} }),
          listProjects: async () => ({
            projects: [{ ...project, current: true, cityId: project.id, brief }],
            district: { items: [] },
          }),
          status: async () => ({ plain: '' }),
          projectHub: async () => hub,
          projectLiveProgress: async () => hub,
          outlineState: async () => ({
            request,
            running: true,
            progress: window.fixtureSnapshot,
            latest: null,
            approval: null,
            critiques: [],
            agents: [chosen],
            planner: 'codex',
            reviewer: 'claude',
            attachments: [],
            critics: [],
          }),
          cancelPlanner: async (id) => {
            window.fixtureCancelled = id;
          },
        };
        window.superAgent = new Proxy(api, {
          get(obj, key) {
            if (typeof key === 'string' && key.startsWith('on'))
              return (cb) => {
                callbacks[key] = cb;
              };
            return obj[key];
          },
        });
      },
      { project, request, floors, rows: liveProgress(ledger.list(folder), floors), prepare, card }
    );
    await page.goto('http://127.0.0.1/src/renderer/index.html');
    const root = page.locator('#project-live-progress'),
      plan = page.locator('#outline-progress');
    const push = async (e) => page.evaluate((event) => window.fixtureProgress(event), e);
    try {
      await page.locator('.project-open').first().click({ timeout: 6000 });
      await expect(root).toBeVisible();
      await expect(root.locator('.research-pipeline .active')).toHaveText(['调研层', '研究层', '写作层']);
      await expect(root.locator('.progress-status')).toHaveText('等你拍板');
      await expect(page.locator('.project-intake')).toContainText('尚未交给规划（还差 2 项）');
      await root.getByText('查看大纲').click();
      await expect(plan.locator('[aria-current="step"]')).toContainText('准备');
      await expect(plan.locator('li')).toHaveCount(4);
      await expect(page.locator('#outline-log')).toBeHidden();
      const stream = job.stage('draft', 'codex');
      await push(events.at(-1));
      stream('正在验证合成目录。\n');
      await push(events.at(-1));
      await expect(plan.locator('[aria-current="step"]')).toContainText('ChatGPT');
      await expect(plan.locator('.plan-summary')).toHaveText('正在验证合成目录。');
      await page.clock.fastForward(36000);
      await expect(plan.locator('.progress-clock')).toContainText(/已耗时 00:3\d · 最近输出 3\d 秒前/);
      await expect(plan.locator('.progress-slow')).toBeVisible();
      await page.locator('#outline-log-toggle').click();
      await expect(page.locator('#outline-log')).toContainText('正在验证合成目录。');
      time.setTime(+time + 36000);
      job.stage('review', 'claude');
      await push(events.at(-1));
      await expect(plan.locator('[aria-current="step"]')).toContainText('会审 · Claude');
      await expect(plan.locator('.progress-slow')).toBeHidden();
      await page.locator('#outline-back').click();
      await root.getByText('查看大纲').click();
      await expect(plan.locator('[aria-current="step"]')).toContainText('会审 · Claude');
      await expect(plan.locator('.progress-clock')).toContainText(/已耗时 00:3\d/);
      await expect(page.locator('#outline-log')).toBeHidden();
      job.stage('store');
      await push(events.at(-1));
      await expect(plan.locator('.done')).toHaveCount(3);
      await expect(plan.locator('[aria-current="step"]')).toContainText('保存');
      await page.locator('#outline-cancel').click();
      assert.equal(await page.evaluate(() => window.fixtureCancelled), request);
      await page.locator('#outline-back').click();
      await root.locator('.progress-row').filter({ hasText: '等你拍板' }).getByText('查看楼层').click();
      await expect(root).toBeHidden();
      await expect(page.locator('#mention-chips')).toContainText('研究');
      assert.deepEqual(errors, []);
      console.log(
        'PASS · Chromium ' +
          browser.version() +
          ' · 四阶段、心跳、慢响应、收起日志、切页恢复、科研管线、跳转、项目卡与取消'
      );
    } catch (error) {
      const details = await page.locator('#error,#projects-error,#outline-error').allTextContents();
      throw Error(error.message + '\n' + [...errors, ...details].filter(Boolean).join('\n'));
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
