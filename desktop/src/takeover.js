'use strict';
const fs = require('node:fs');
const path = require('node:path');
const inventory = require('./project-inventory');
const vaultFiles = require('./vault-files');
const { judge } = require('./research');
const names = { build: '开发', research: '研究', survey: '调研', writing: '写作' };
function describe(snapshot) {
  const { build: b, research: r, survey: s, writing: w } = snapshot.info;
  const list = (arr) => (arr.length ? arr.slice(0, 50).join('、') : '没有发现');
  return {
    build: [
      b.readme,
      '代码：' + list(b.files),
      '测试：' + list(b.tests),
      b.testStatus,
      '未合并分支：' + list(b.branches),
      '还没完成：' + list(b.todos),
      ...['issues', 'prs'].map(
        (k) =>
          (k === 'prs' ? '开放 PR' : '开放 issue') +
          '：' +
          (b[k] ? list(b[k].map((x) => '#' + x.number + ' ' + x.title)) : '未读取')
      ),
    ]
      .filter(Boolean)
      .join('\n'),
    research: [
      '训练与评估：' + list(r.scripts),
      '配置：' + list(r.configs),
      ...r.runs.map(
        (x, i) =>
          '第 ' +
          i +
          ' 轮（接手前） ' +
          x.id +
          ' · ' +
          JSON.stringify(x.metrics) +
          ' · 配置 ' +
          (x.config || '待核对') +
          ' · 权重 ' +
          (x.checkpoint || '待核对') +
          ' · ' +
          (x.changes?.join('、') || '配置差异待核对')
      ),
      ...r.assets.map(
        (a) =>
          a.path +
          ' · ' +
          a.size +
          ' 字节 · ' +
          (a.mtime == null ? '修改时间未知' : (a.gitTime ? 'Git 记录时间 ' : '') + new Date(a.mtime).toISOString())
      ),
      ...r.gaps,
    ].join('\n'),
    survey: ['已有出处：' + list(s.sources), ...s.notes.map((n) => n.path + '\n' + n.text)].join('\n'),
    writing: [
      '已有章节：' + list(w.chapters.map((c) => c.title + '（' + c.path + '）')),
      '已有图表：' + list(w.figures),
      '待补章节：' +
        list(
          ['摘要', '引言', '相关工作', '方法', '实验', '结论'].filter((t) => !w.chapters.some((c) => c.title.includes(t)))
        ),
    ].join('\n'),
  };
}
class Takeover {
  constructor(dir, options = {}) {
    this.dir = dir;
    this.options = options;
    this.pending = new Map();
  }
  file(folder) {
    return path.join(this.dir, inventory.hash(folder) + '.json');
  }
  get(folder) {
    try {
      return JSON.parse(fs.readFileSync(this.file(folder), 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return null;
    }
  }
  preview(folder, refresh = false) {
    if (refresh) this.pending.delete(folder);
    if (!this.pending.has(folder)) {
      if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value);
      const ready = inventory
        .scan(folder, this.options)
        .then((s) => ({
          ...s,
          notes: describe(s),
          best: inventory.bestRun(s.info.research.runs, s.info.research.thresholds),
        }));
      this.pending.set(folder, ready);
      ready.catch(() => {
        if (this.pending.get(folder) === ready) this.pending.delete(folder);
      });
    }
    return this.pending.get(folder);
  }
  async confirm(folder, input) {
    const s = structuredClone(await this.preview(folder, true));
    if (input.id !== s.id) throw Error('仓库内容刚有变化，请重新看一下目前进度');
    const selected = input.layers;
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      selected.length > 4 ||
      new Set(selected).size !== selected.length ||
      selected.some((k) => !Object.hasOwn(names, k))
    )
      throw Error('请至少选择一种楼层');
    if (input.runIds) {
      if (!Array.isArray(input.runIds)) throw Error('请勾选要接手的实验');
      s.info.research.runs = s.info.research.runs.filter((r) => input.runIds.includes(r.id));
    }
    for (const patch of input.experiments || []) {
      const run = s.info.research.runs.find((r) => r.id === patch.id);
      if (!run) continue;
      const refs = s.info.research.assets.map((a) => a.path);
      if (
        (patch.checkpoint != null && !refs.includes(patch.checkpoint)) ||
        (patch.config != null && !s.info.research.configs.includes(patch.config))
      )
        throw Error('权重和配置必须来自盘点清单');
      run.checkpoint = patch.checkpoint || null;
      run.config = patch.config || null;
      for (const key of Object.keys(run.metrics)) {
        const value = patch.metrics?.[key];
        if (value !== undefined) {
          if (!Number.isFinite(value)) throw Error('请填写有效的实测数字');
          run.metrics[key] = value;
        }
      }
    }
    const original = { ...s.notes };
    s.notes = describe(s);
    for (const k of Object.keys(names))
      if (input.notes?.[k] !== original[k] && typeof input.notes?.[k] === 'string')
        s.notes[k] = inventory.clean(input.notes[k]);
    const best = input.best || inventory.bestRun(s.info.research.runs, s.info.research.thresholds);
    if (best != null && !s.info.research.runs.some((r) => r.id === best)) throw Error('请选择清单中要接着跑的那一轮');
    const rev = inventory.hash(JSON.stringify([s.id, selected, best, s.notes, s.info.research.runs]));
    const confirmed = { ...s, layers: selected, best, revision: rev, confirmed: true };
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(folder);
    fs.writeFileSync(file + '.tmp', JSON.stringify(confirmed), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    return confirmed;
  }
  sync(folder, vault, s) {
    for (const layer of s.layers) {
      const content = [
        s.confirmed ? '用户已确认' : '盘点草稿，等你确认',
        s.notes[layer],
        layer === 'research' && s.best ? '从 ' + s.best + ' 的最好结果继续' : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      vaultFiles.write(
        vault,
        [
          'Super Agent',
          '目前进度',
          path.basename(folder) + '-' + inventory.hash(folder).slice(0, 8),
          names[layer] + (s.confirmed ? '' : '-待确认') + '.md',
        ],
        content,
        { managed: true }
      );
    }
  }
  context(folder, layer) {
    const s = this.get(folder);
    if (!s?.layers.includes(layer)) return '';
    const draft =
      layer === 'writing'
        ? s.info.writing.chapters
            .map((c) => c.title + '（' + c.path + '）\n' + c.draft)
            .join('\n')
            .slice(0, 12000)
        : '';
    return (
      '\n用户已确认的接手进度。保留已有成果，只规划、调研或续写待完成部分：\n' + s.notes[layer].slice(0, 6000) + '\n' + draft
    );
  }
  importResearch(s, state) {
    if (
      !s?.layers.includes('research') ||
      state.confirmed ||
      state.rounds.some((r) => !r.imported) ||
      !s.info.research.runs.length
    )
      return;
    if (state.intakeId === s.revision && state.resume?.source === s.best) return;
    state.intakeId = s.revision;
    const data = s.info.research,
      selected = data.runs.find((r) => r.id === s.best);
    state.rounds = data.runs.map((r, n) => ({
      n,
      imported: true,
      title: r.id + '（接手前）',
      plan: { title: r.id, what: r.changes?.join('、') || '接手前的实验，依据 '+r.files.join('、') },
      step: 'decided',
      sources: r.files,
      params: r.changes || [],
      data: { metrics: r.metrics, curves: r.curves },
      change: { summary: [r.config, ...(r.changes || []), ...r.files].filter(Boolean).join('、') },
      verdict: judge(data.thresholds, r.metrics),
      checkpoint: r.checkpoint,
      config: r.config,
      passed: false,
    }));
    const n = data.runs.indexOf(selected);
    state.resume = {
      n,
      source: s.best,
      checkpoint: selected?.checkpoint ?? null,
      config: selected?.config ?? null,
      thresholds: data.thresholds,
    };
    state.stairs =
      (state.stairs || '') +
      '\n' +
      s.notes.research +
      (n >= 0 ? '\n接着第 ' + n + ' 轮的最好结果。' : '\n已有实验未选定起点。') +
      '\n训练命令使用独立参数 {checkpoint} 和 {config} 引用已选文件。不要重跑已有实验，除非用户指定复现。';
  }
}
module.exports = { Takeover, describe, names };
