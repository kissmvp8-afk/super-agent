'use strict';
// Memory 页上的 2B 入口：查看当前 Skill、手动三组对照、按版本回滚、把达标教训送进分享卡。
// 计费模型调用前必须由人确认；默认不向 Yu-Gong 投稿。
const { runEval, checkDiff, promoteGates, shareBatch, shelfForDedup, casesFromArchive, distillLesson } = require('./skill-eval');

function casesFor(folder, input, archive) {
  const given = Array.isArray(input?.cases) ? input.cases : [];
  const regressions = archive ? casesFromArchive(archive, folder) : [];
  return [...given, ...regressions];
}

function register({ handle, store, folderOf, confirmPaid, shareOffers, shelfServices, ask, archiveOf }) {
  handle('memory:skill', async input => {
    const folder = folderOf();
    if (!folder) throw new Error('请先选择一个项目文件夹');
    const action = String(input?.action || 'view');
    const archive = typeof archiveOf === 'function' ? archiveOf() : null;
    if (action === 'view') return store.view(folder);
    if (action === 'freeze') {
      store.freeze(folder, casesFor(folder, input, archive));
      return store.view(folder);
    }
    if (action === 'apply') {
      if (input.diff) checkDiff(input.diff);
      store.apply(folder, String(input.text || ''), { note: String(input.note || '手动维护'), diff: input.diff || null });
      return store.view(folder);
    }
    if (action === 'rollback') {
      store.rollback(folder, input.version);
      return store.view(folder);
    }
    if (action === 'eval') {
      const paid = input.paid === true;
      if (paid) {
        const ok = typeof confirmPaid === 'function' ? await confirmPaid() : false;
        if (!ok) throw new Error('真实计费模型调用前必须显式确认');
      }
      const incoming = casesFor(folder, input, archive);
      if (incoming.length) store.freeze(folder, incoming);
      const state = store.read(folder);
      if (!state.split?.holdout?.length) throw new Error('请先按项目冻结留出集');
      const current = state.versions.find(v => v.n === state.current);
      const report = await runEval({
        split: state.split,
        original: current?.text || '',
        candidate: String(input.candidate || ''),
        paid, confirmed: true,
      });
      store.noteBatch(folder, report);
      if (report.regression || report.gain <= 0) {
        const lesson = distillLesson({
          text: report.regression ? '候选 Skill 在留出集上引入漏检或越权，先回滚再人工改' : '这一批候选 Skill 在冻结留出集上没有净收益',
          source: 'holdout', why: report.regression ? '漏检或越权' : '无净收益',
        });
        if (lesson) store.savePrivate(folder, lesson);
      }
      return { ...report, view: store.view(folder) };
    }
    if (action === 'promote') {
      const items = shareBatch(Array.isArray(input.items) ? input.items : []);
      const state = store.read(folder);
      const last = state.batches.at(-1);
      const shelfData = shelfServices ? shelfForDedup(shelfServices()) : { modules: [], roles: [], lessons: [] };
      const ready = [];
      for (const item of items) {
        const gate = await promoteGates(item, { holdoutOk: Boolean(last?.significant), shelfData, ask });
        if (gate.ok) ready.push(item);
        else if (gate.draft) {
          try { store.savePrivate(folder, { text: item.text || item.name, source: item.source || 'holdout' }); } catch { /* 不够具体的仍不公开 */ }
        }
      }
      if (!ready.length) return { offered: false, reason: '没有通过三关的条目，仍只留在本机私有库' };
      if (!shareOffers) return { offered: false, reason: '分享卡未就绪', items: ready };
      const candidates = ready.map(item => ({
        kind: item.kind || 'lesson', key: item.key || item.text, name: item.name || item.text, folder,
      }));
      if (candidates.length === 1) {
        const result = await shareOffers.now(candidates[0]);
        return { offered: true, count: 1, result };
      }
      const prepared = [];
      for (const candidate of candidates) prepared.push(await shareOffers.prepare(candidate));
      const answer = await shareOffers.question('找到 ' + prepared.filter(i => !i.held).length + ' 件可以分享的', prepared);
      if (!answer.picked.length) return { offered: true, count: prepared.length, result: { sent: false } };
      const result = await shareOffers.send(answer.picked);
      return { offered: true, count: prepared.length, result };
    }
    throw new Error('无效的 Skill 操作');
  });
}

module.exports = { register };
