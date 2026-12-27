'use strict';
// Offline round trip through the desktop window. Linux: xvfb-run -a node test/project-memory-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { ProjectStore } = require('../src/project-store');
const { Memory } = require('../src/memory');
const { writeLesson, readLessons, lessonDir } = require('../src/obsidian');
const { PermitStore } = require('../src/permits');

async function run() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'project-memory-'));
  const dir = path.join(work, 'data'), folder = path.join(work, '制动距离与路况分析');
  const vault = path.join(work, 'vault');
  for (const d of [dir, folder, vault]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ project: folder, projects: [folder], notesVaults: { [folder]: vault } }));
  const file = path.join(dir, 'projects-coord.json');
  const index = ['- 排除未校准的传感器记录', '- 雨天制动距离按路面材质分组', '- 基线只使用干燥路面数据'].join('\n');
  const topics = [{ id: 't-1', title: '早期约定', content: '- 室温实验先校准轮速传感器\n- 使用旧版采样方案', updatedAt: Date.now() }];
  fs.writeFileSync(file, JSON.stringify({ [folder]: { memory: { index, topics } } }));
  const store = new ProjectStore(file);
  store.saveMemory(folder, { addDecision: '每张结果图都附上实验编号和原始数据链接', source: 'confirmed' });
  const learned = new Memory(path.join(dir, 'memory.json'));
  for (const text of ['导出图片前先等字体加载完，否则中文会变成方块', '轮速单位换算要先除以 3.6，否则制动距离会大一个数量级', '读取表格时按列名取值，列的顺序每批都不一样',
    '夜里跑批要先检查磁盘剩余空间', '合并路况数据前去掉重复的时间戳']) learned.noteGotcha(folder, text);
  const permits = new PermitStore(path.join(dir, 'permits.json'));
  for (const id of ['r1', 'r2', 'r3']) permits.record('network', folder, id, true, '联网查资料');
  const desktop = path.resolve(__dirname, '..');
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', desktop], cwd: desktop,
    env: { HOME: work, PATH: process.env.PATH, SHELL: '/bin/sh', LANG: 'C.UTF-8', DISPLAY: process.env.DISPLAY || '',
      XAUTHORITY: process.env.XAUTHORITY || '', SUPER_AGENT_USER_DATA: dir, SUPER_AGENT_OFFLINE: '1',
      SUPER_AGENT_PYTHON: process.env.SUPER_AGENT_PYTHON || 'python3' } });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1260, height: 890 });
    await page.locator('#projects-list').getByText(path.basename(folder), { exact: true }).waitFor({ state: 'attached' });
    if ((await page.locator('#left-toggle').getAttribute('aria-expanded')) !== 'true') await page.locator('#left-toggle').click();
    await page.locator('#nav-memory').click();
    const panel = page.locator('.mem-project');
    const button = (name, area = panel) => area.getByRole('button', { name, exact: true });
    const row = text => panel.locator('.mem-entry').filter({ hasText: text });
    const input = panel.getByRole('textbox');
    const search = panel.getByRole('searchbox');
    await button('置顶', row('每张结果图')).click();
    await button('取消置顶', row('每张结果图')).waitFor();
    await button('＋ 记一条').click();
    await input.fill('复现实验固定随机种子为 17');
    await button('保存').click();
    await button('修改', row('固定随机种子')).click();
    await input.fill('复现实验固定随机种子为 42');
    await button('保存').click();
    await row('种子为 42').waitFor();
    if (process.env.MEMORY_SCREENSHOTS) await page.locator('#memory-page').screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'memory.png') });
    // 本项目避坑 is on this page (2026-12-26; it was a strip over the message box): searched with the rest, read by the project, forgotten here
    const pits = panel.locator('.mem-pits');
    assert.equal(await pits.locator('.mem-pit').count(), 4, 'the rest behind a tap');
    await search.fill('磁盘剩余空间');
    await panel.getByText('找到 0 条约定，1 条避坑').waitFor();
    assert.equal(await panel.locator('.mem-list .mem-empty').count(), 0);
    await search.clear();
    await button('再看 1 条', pits).click();
    assert.equal(await pits.locator('.mem-pit').count(), 5);
    if (process.env.MEMORY_SCREENSHOTS) { await pits.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'pits.png') }); }
    await button('忘掉「轮速单位换算要先除以 3.6，否则制动距离会大一个数量级」', pits).click();
    await button('确认忘掉', pits).click();
    await panel.getByText('已忘掉这条避坑。').waitFor();
    assert.equal(await pits.locator('.mem-pit').count(), 4);
    await panel.locator('.mem-filters .is-pit').click();
    assert.equal(await panel.locator('.mem-entry').count(), 4);
    await panel.locator('.mem-filters .is-all').click();
    await search.fill('校准轮速');
    assert.equal(await pits.isVisible(), false, 'none of them matches');
    assert.equal(await panel.locator('.mem-entry').count(), 1);
    await search.fill('检查制动实验是否校准轮速传感器');
    await button('预览匹配').click();
    await button('返回搜索').waitFor();
    assert.match(await row('校准轮速').innerText(), /命中.*来自归档/s);
    assert.match(await row('每张结果图').innerText(), /置顶/);
    if (process.env.MEMORY_SCREENSHOTS) await page.locator('#memory-page').screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'preview.png') });
    for (const stage of ['总管', '规划', '调研', '实验', '写作', '开发']) {
      await button(stage).click();
      await panel.locator('.mem-feedback').filter({ hasText: stage + '预览' }).waitFor();
      assert.match(await row('校准轮速').innerText(), /来自归档/);
      const totals = await panel.evaluate(el => {
        const count = selector => el.querySelectorAll(selector).length;
        return ['pin', 'current', 'archive', 'pit'].map(key => [
          Number(el.querySelector('.mem-filters .is-' + key + ' span').textContent),
          count(key === 'pit' ? '.mem-pit' : '.mem-entry.is-' + key),
        ]);
      });
      assert.equal(totals[0][0], 1, stage + '包含一条置顶');
      for (const [shown, actual] of totals) assert.equal(shown, actual, stage + '图例与列表一致');
      if (['调研', '实验', '写作'].includes(stage)) assert.doesNotMatch(await panel.innerText(), /最近记录/);
    }
    await button('实验').click();
    await panel.locator('.mem-feedback').filter({ hasText: '实验预览' }).waitFor();
    await search.fill('轮速');
    await search.fill('合并路况数据时检查重复的时间戳');
    await pits.getByText('合并路况数据前去掉重复的时间戳').waitFor();
    assert.equal(await row('校准轮速').count(), 0);
    assert.equal(await pits.getByRole('button').count(), 0);
    if (process.env.MEMORY_SCREENSHOTS) await page.locator('#memory-page').screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'research.png') });
    await button('返回搜索').click();
    await search.clear();
    await panel.locator('.is-archive[aria-pressed]').click();
    await button('恢复', row('校准轮速')).click();
    await panel.getByText('已移回当前记忆').waitFor();
    await panel.locator('.is-archive[aria-pressed]').click();
    await button('忘掉', row('旧版采样')).click();
    await button('确认忘掉').click();
    await panel.getByText(/已从项目记忆中删除/).waitFor();
    await page.getByRole('button', { name: '偏好与习惯' }).click();
    await page.locator('.mem-said').waitFor();
    // 不用再问你 here and 点头 in 设置 are one list: the page says so and leads there
    if (process.env.MEMORY_SCREENSHOTS) { await page.locator('.mem-same').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'same.png') }); }
    await page.locator('.mem-same').getByRole('button').click();
    await page.locator('#permits-drawer:not([hidden]) .permit-same, #settings:not([hidden]) .permit-same').first().waitFor();
    if (process.env.MEMORY_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOTS, 'permits.png') });
    await page.locator('.permit-same').getByRole('button').click();
    await page.locator('.mem-said').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#memory-page').waitFor({ state: 'hidden' });
    // The main-process failure/retry is covered in memory-page.test.js. Exercise
    // the capsule separately so the same action remains reachable after an error.
    await page.evaluate(() => {
      let attempts = 0;
      window.Isle.learned(document.getElementById('isle'), '记下了：蓝色系', async () => {
        if (++attempts === 1) throw new Error('写入失败');
        return true;
      });
    });
    const isle = page.locator('#isle');
    await button('撤掉', isle).click();
    await button('重试撤掉', isle).click();
    await isle.getByText('撤掉了', { exact: true }).waitFor();
    await page.locator('#nav-memory').click();
    await button('取消置顶', row('每张结果图')).waitFor();
    assert.equal(new Memory(path.join(dir, 'memory.json')).listGotchas(folder).length, 4);
    const reloaded = new ProjectStore(file).memoryView(folder).entries;
    assert.equal(reloaded.length, 6);
    assert.equal(reloaded.some(r => r.archived || r.text.includes('旧版采样') || r.text.includes('17')), false);
    assert.equal(reloaded.filter(r => r.pinned).length, 1);
    // A separate note may be unwritable even after the local deletion succeeded.
    const name = path.basename(folder), text = '夜里跑批要先检查磁盘剩余空间';
    writeLesson(vault, name, text);
    const note = readLessons(vault, name).find(item => item.text === text);
    fs.mkdirSync(path.join(lessonDir(vault, name), note.id + '.md.super-agent-tmp'));
    await search.fill('磁盘剩余空间');
    await button('忘掉「' + text + '」', pits).click();
    await button('确认忘掉', pits).click();
    await panel.getByText(/Obsidian 笔记未能停用/).waitFor();
    assert.equal(await pits.isVisible(), false);
    assert.equal(new Memory(path.join(dir, 'memory.json')).listGotchas(folder).length, 3);
    assert.ok(readLessons(vault, name).some(item => item.text === text));
    assert.deepEqual(errors, []);
    console.log('项目记忆通过桌面窗口与磁盘回读验证');
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
