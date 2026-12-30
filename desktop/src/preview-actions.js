'use strict';
// IPC actions for 只读代码查看 (code:*), 沙盒先试玩与截图 (preview:*), and 双 AI 赛马比选 (arena:*).

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { safeRelative } = require('./workspace');
const launch = require('./launch');
const arena = require('./arena');
const providers = require('./providers');

function register({
  handle, dialog, shell, getWindow,
  projectInfo, worker, backendCall, resolveProgram,
  previewLaunches, artifacts, attachments,
  agents, permits, askScope, startRules, reusePackages,
  arenaControllers, arenaStore, runAI, secretOf, send, begin,
}) {
  async function moduleVersions(request, module) {
    const state = await backendCall('work.state', { request });
    const m = state && state.modules[module];
    if (!m || !m.commit) throw new Error('这个模块还没有写好的版本');
    const ws = worker.workspace(request);
    const from = module === 0 ? ws.base().commit : state.modules[module - 1].commit || ws.base().commit;
    return { ws, from, to: m.commit };
  }

  handle('code:view', async (request, module, file) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || typeof file !== 'string') throw new Error('refused');
    const { ws, from, to } = await moduleVersions(request, module);
    let data;
    try { data = await ws.blob(to, file); } catch { throw new Error('这个版本里没有这个文件：' + file.slice(0, 200)); }
    if (data.length > 512 * 1024 || data.includes(0)) throw new Error('这个文件太大或不是文字，没法在这里显示');
    const diff = await ws.diff(from, to, file).catch(() => '');
    return { file, text: data.toString('utf8'), diff: diff.slice(0, 512 * 1024) };
  });

  handle('code:open', async (request, module, file, line) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || typeof file !== 'string' || !Number.isInteger(line)) throw new Error('refused');
    const { ws } = await moduleVersions(request, module);
    const parts = safeRelative(file);
    if (!parts) throw new Error('refused');
    let target = ws.files;
    for (const part of parts) {
      target = path.join(target, part);
      if (!fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) throw new Error('这个文件在工作副本里找不到了');
    }
    const code = await resolveProgram('code');
    if (code && !code.shell) {
      await new Promise(resolve => execFile(code.file, ['-g', target + ':' + Math.max(1, line)], { windowsHide: true, timeout: 15000 }, () => resolve()));
      return { opened: 'vscode' };
    }
    const failed = await shell.openPath(target);
    if (failed) throw new Error('没能打开：' + failed);
    return { opened: 'default' };
  });

  handle('preview:launch', async (request, moduleIdx, tag) => {
    if (typeof request !== 'string') throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const ws = worker.workspace(request);
    if (!ws.exists()) throw new Error('还没有可以试玩的工作副本');
    let dir = ws.files;
    let key = request;
    if (Number.isInteger(moduleIdx)) {
      if (typeof tag === 'string' && /^[a-z0-9]{1,8}$/.test(tag)) {
        dir = ws.candidateDir(moduleIdx, tag);
        key = request + ':' + moduleIdx + '-' + tag;
      } else {
        const lane = ws.laneDir(moduleIdx);
        dir = fs.existsSync(lane) ? lane : ws.files;
        key = request + ':' + moduleIdx;
      }
    }
    if (!fs.existsSync(dir)) throw new Error('这一版的工作副本已经不在了');
    ws.shareDeps(project.folder, dir);
    const plan = launch.detect(dir, []);
    if (plan.kind === 'none') throw new Error('这一版里没有找到可以直接打开的网页或程序');
    return previewLaunches.open(key, dir, plan);
  });

  handle('preview:stop', async (request, moduleIdx, tag) => {
    if (typeof request !== 'string') throw new Error('refused');
    const key = Number.isInteger(moduleIdx)
      ? (typeof tag === 'string' && /^[a-z0-9]{1,8}$/.test(tag) ? request + ':' + moduleIdx + '-' + tag : request + ':' + moduleIdx)
      : request;
    return previewLaunches.stop(key);
  });

  handle('preview:capture', async (request, moduleIdx) => {
    if (typeof request !== 'string' || !Number.isInteger(moduleIdx)) throw new Error('refused');
    const ws = worker.workspace(request);
    if (!ws.exists()) throw new Error('还没有工作副本');
    const lane = ws.laneDir(moduleIdx);
    const dir = fs.existsSync(lane) ? lane : ws.files;
    const commit = dir === lane ? await ws.laneHead(moduleIdx) : await ws.head();
    const res = await artifacts.capture(request, moduleIdx, dir, [], { commit });
    return { captured: Boolean(res && res.captured), artifacts: artifacts.viewFor(request) };
  });

  handle('arena:start', async (request, moduleIdx) => {
    if (typeof request !== 'string' || !Number.isInteger(moduleIdx)) throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await backendCall('work.state', { request });
    if (!state || !state.modules[moduleIdx]) throw new Error('找不到这个模块');
    const mod = state.modules[moduleIdx];
    const list = agents([mod.dispatch.write.provider]);
    if (list.length < 2) throw new Error('双 AI 比选需要至少连上两家不同的 AI，请先在「AI 助手」里多连一家');
    if (worker.busy(request)) throw new Error('这条需求正在运行中，请先点「停下」再发起双 AI 比选');
    const raceKey = request + ':' + moduleIdx;
    if (arenaControllers.has(raceKey)) throw new Error('这个模块正在比选中，请稍等');
    const checkerId = mod.dispatch.review.provider;
    const nonCheckers = list.filter(a => a.id !== checkerId);
    const writers = nonCheckers.length >= 2 ? nonCheckers : list;
    const firstId = writers.some(a => a.id === mod.dispatch.write.provider) ? mod.dispatch.write.provider : writers[0].id;
    const secondId = providers.RANKING.write.find(id => id !== firstId && writers.some(a => a.id === id))
      || writers.find(a => a.id !== firstId).id;
    const contestants = [
      {
        provider: firstId,
        model: mod.dispatch.write.provider === firstId ? mod.dispatch.write.model : providers.modelFor(firstId, 'normal'),
        name: providers.provider(firstId).name,
      },
      { provider: secondId, model: providers.modelFor(secondId, 'normal'), name: providers.provider(secondId).name },
    ];
    const permit = permits.covering(project.folder, request);
    if (!permit) {
      const answer = await dialog.showMessageBox(getWindow(), {
        type: 'question', buttons: ['开始比选', '先不了'], defaultId: 0, cancelId: 1, noLink: true,
        message: '让两家 AI 各做一版「' + mod.name + '」供你挑选？',
        detail: '方案 A：' + contestants[0].name + '\n方案 B：' + contestants[1].name + '\n\n'
          + '两家会在各自隔离的沙盒里同时开发，做完自动体检并截好电脑/手机预览图，你挑中哪一版再用哪一版。',
      });
      if (answer.response !== 0) return { started: false };
    }
    const ws = worker.workspace(request);
    await ws.create(project.folder);
    const info = await backendCall('work.prompt', { request, module: moduleIdx });
    const reuse = info.reuse && info.reuse.length ? await reusePackages(info.reuse, project.folder) : [];
    const controller = new AbortController();
    arenaControllers.set(raceKey, controller);
    arena.runRace({
      request, moduleIdx, moduleName: info.name, prompt: info.prompt, ws, projectFolder: project.folder,
      contestants, runAI, secretOf, artifacts, attachments, reusePackages: reuse, store: arenaStore,
      signal: controller.signal,
      onUpdate: rec => send('arena:changed', { request, module: moduleIdx, arena: rec }),
    }).finally(() => {
      arenaControllers.delete(raceKey);
      send('arena:changed', { request, module: moduleIdx, arena: arenaStore.get(request, moduleIdx) });
    });
    return { started: true, contestants };
  });

  handle('arena:adopt', async (request, moduleIdx, tag) => {
    if (typeof request !== 'string' || !Number.isInteger(moduleIdx) || !['a', 'b'].includes(tag)) throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const rec = arenaStore.get(request, moduleIdx);
    const cand = rec && rec.candidates.find(c => c.tag === tag && c.status === 'ready' && c.commit);
    if (!cand) throw new Error('这个候选方案还没准备好');
    let permit = permits.covering(project.folder, request);
    if (!permit && !worker.busy(request)) {
      permit = await askScope(project.folder, request, '用方案 ' + tag.toUpperCase() + '（' + cand.name + '）接着做？',
        '选中的这一版会交给另一家 AI 检查，通过后照常等你验收。\n\n' + startRules);
      if (!permit) return { adopted: false };
    }
    if (previewLaunches) previewLaunches.stop(request + ':' + moduleIdx + '-' + tag);
    const ws = worker.workspace(request);
    await ws.adoptCandidate(moduleIdx, cand.commit);
    const helpers = (agents() || []).map(a => ({ provider: a.id, model: providers.modelFor(a.id, 'normal') || null }));
    await backendCall('work.adopt', {
      request, module: moduleIdx, commit: cand.commit, provider: cand.provider, model: cand.model,
      summary: cand.summary, files: cand.files, gate_evidence: cand.gateOk ? cand.gateSummary : null,
      helpers,
    });
    rec.picked = tag;
    arenaStore.set(request, moduleIdx, rec);
    const allArt = artifacts.readAll(request);
    const candKey = String(moduleIdx) + '-' + tag;
    if (allArt[candKey]) {
      allArt[String(moduleIdx)] = { ...allArt[candKey], at: Date.now() };
      artifacts.writeAll(request, allArt);
    }
    if (!worker.busy(request) && permit) await begin(project.folder, request, permit);
    return { adopted: true, tag };
  });
}

module.exports = { register };
