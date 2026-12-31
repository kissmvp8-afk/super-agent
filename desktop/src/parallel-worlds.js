'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Workspace, key, BACKUP_MANIFEST } = require('./workspace');
const { writeStateJson } = require('./state-json');
const { digest } = require('./target-digest');
const { childId, childState, snapshot, summary } = require('./research-fork');
const { floorLines } = require('./floor-lines');
const { evidenceIndex } = require('./claim-links');
const { ArenaStore } = require('./arena');
const { DesignArchive } = require('./design-archive');

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const mkdir = dir => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; };
const remove = dir => fs.rmSync(dir, { recursive: true, force: true });
const stale = () => Error('版本已变化，请重新比较和验收');

// Only descriptive, inert values cross the boundary. No jobs, chats, permissions or pending operations.
function context(layers) {
  const drafts = [], research = [], races = [], refs = new Set();
  for (const { id, document, study, arena } of layers.requests) {
    const paper = document?.paper;
    const text = paper?.sections?.map(s => s.body).filter(Boolean).join('\n\n') || document?.draft?.document;
    if (typeof text === 'string') {
      drafts.push(text);
      for (const ref of text.match(/M-[\w-]+/g) || []) refs.add(ref);
    }
    if (paper) {
      const index = evidenceIndex(paper);
      for (const e of index.entries) {
        for (const value of [e.request, e.version, ...e.ids]) if (value) refs.add(value);
      }
      for (const missing of index.unknown.missing) refs.add(missing.id);
    }
    if (study?.rounds?.length) {
      const round = study.rounds.at(-1);
      research.push({ id, n: round.n, ...snapshot({ step: round.step, change: round.change }) });
      for (const r of study.rounds) {
        if (r.trace?.commit) refs.add(r.trace.commit);
        if (r.record?.id) refs.add(r.record.id);
      }
    }
    for (const [index, record] of Object.entries(arena || {}))
      races.push({ id, index, picked: String(record?.picked || '') });
  }
  const designs = layers.designs.map(d => ({ id: d.id, version: d.chosen?.n, option: d.chosen?.key }));
  return { draft: drafts.join('\n\n'), research, races, designs, refs: [...refs] };
}

class Worlds {
  constructor({ root, decisions, layers = () => ({ requests: [], designs: [] }) }) {
    this.root = root;
    this.decisions = decisions;
    this.layers = layers;
    this.busy = new Map();
  }
  project(folder) { return path.join(this.root, key(folder)); }
  point(folder, at) { return path.join(this.project(folder), key(at) + '.json'); }
  history(folder) { return new Workspace(path.join(this.project(folder), 'history')); }
  dir(folder, id) {
    if (!/^world-[a-f0-9-]{36}-r0c0$/.test(id)) throw Error('分支编号不对');
    return path.join(this.project(folder), id);
  }
  state(folder, id) { return read(path.join(this.dir(folder, id), 'state.json')); }
  code(folder, id) { return new Workspace(path.join(this.dir(folder, id), 'code')); }
  evidence(folder, id) {
    return path.join(this.code(folder, id).files, '.super-agent-evidence');
  }
  stores(folder, id) {
    const root = this.dir(folder, id);
    return { arena: new ArenaStore(path.join(root, 'arena')), designs: new DesignArchive(path.join(root, 'designs')) };
  }
  async serial(k, fn) {
    const job = (this.busy.get(k) || Promise.resolve()).catch(() => {}).then(fn);
    this.busy.set(k, job);
    try { return await job; } finally { if (this.busy.get(k) === job) this.busy.delete(k); }
  }

  // Stage before yielding to the next step of the answered task. Independent root commits
  // share objects in one local Git store but never expose other decisions to a child.
  async capture(folder, at) {
    const decision = this.decisions.locate(folder, at);
    const history = this.history(folder), project = mkdir(this.project(folder));
    const relative = path.relative(fs.realpathSync(folder), fs.realpathSync(project));
    if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw Error('项目包含软件存储目录');
    const stage = fs.mkdtempSync(path.join(project, 'stage-'));
    try {
      const layers = context(this.layers(folder));
      const { files, bytes } = history.copyProject(folder, stage);
      await this.serial(project, async () => {
        const file = this.point(folder, at);
        if (fs.existsSync(file)) return;
        await history.create(mkdir(path.join(project, 'empty')));
        const options = { workTree: stage, env: { GIT_INDEX_FILE: stage + '.index' } };
        await history.git(['add', '-A'], options);
        const tree = (await history.git(['write-tree'], options)).trim();
        const baseCommit = (await history.git(['commit-tree', tree, '-m', '决定 ' + at])).trim();
        await history.git(['update-ref', 'refs/decisions/' + key(at), baseCommit]);
        writeStateJson(file, { decision, baseCommit, bytes, layers, files });
      });
    } finally { remove(stage); remove(stage + '.index'); }
  }

  async drop(folder, at) {
    await this.serial(this.project(folder), async () => {
      const file = this.point(folder, at);
      if (!fs.existsSync(file)) return;
      remove(file);
      await this.history(folder).git(['update-ref', '-d', 'refs/decisions/' + key(at)]);
    });
  }

  // A private copy must stay reachable even when its decision leaves Memory's recent 24.
  active(folder) {
    const project = this.project(folder);
    if (!fs.existsSync(project)) return [];
    return fs.readdirSync(project).filter(id => id.startsWith('world-'))
      .filter(id => fs.existsSync(path.join(this.dir(folder, id), 'state.json')))
      .map(id => this.state(folder, id));
  }

  // The copies as the 白板 names them: what they are and how much is in them. No draft, no notes, no path.
  brief(folder) {
    return this.active(folder).map(s => ({ id: s.id, title: s.title, decision: { at: s.decision.at, q: s.decision.q },
      detail: [[s.research, ' 项实验'], [s.designs, ' 份设计'], [s.races, ' 组比选']].filter(([x]) => x?.length).map(([x, word]) => x.length + word).join(' · ') || '只有代码副本',
      updatedAt: Math.round(fs.statSync(path.join(this.dir(folder, s.id), 'state.json')).mtimeMs) }));
  }

  async list(folder, at) {
    await this.busy.get(this.project(folder));
    const file = this.point(folder, at);
    const worlds = this.active(folder).filter(s => s.decision.at === at);
    if (fs.existsSync(file) || !worlds.length) this.decisions.locate(folder, at);
    const rooms = [{ id: 'parent', text: '主线' }, ...worlds.map(s => ({ id: s.id, text: s.title }))];
    const lines = floorLines({ template: 'build', rooms, raw: rooms, stepsOf: () => ({ steps: [{ name: '验收', state: 'todo' }] }) });
    return { bytes: fs.existsSync(file) ? read(file).bytes : null, worlds: worlds.map(s => ({
      id: s.id, title: lines.find(l => l.request === s.id)?.title || s.title, draft: s.draft, notes: s.session.log.join('\n'),
      detail: [s.designs.length + ' 份设计', s.races.length + ' 组比选',
        summary(s.research.map(r => ({ title: r.change?.summary || r.id })))].filter(Boolean).join(' · '),
    })) };
  }

  async fork(folder, at) {
    await this.busy.get(this.project(folder));
    const decision = this.decisions.locate(folder, at);
    const { baseCommit, layers, files, bytes, decision: saved } = read(this.point(folder, at));
    if (digest(saved) !== digest(decision)) throw stale();
    const id = childId('world-' + randomUUID(), 0, 0), dir = this.dir(folder, id);
    const session = childState({ request: key(folder), rounds: [] }, null, id, baseCommit, Date.now());
    try {
      const code = this.code(folder, id);
      await code.forkFrom(path.join(this.project(folder), 'empty'), this.history(folder), baseCommit);
      code._writeBase({ commit: baseCommit, files });
      fs.appendFileSync(path.join(code.gitDir, 'info', 'exclude'), '/.super-agent-evidence/\n');
      mkdir(this.evidence(folder, id));
      writeStateJson(path.join(dir, 'state.json'), { id, title: '分支 ' + id.slice(6, 14), decision,
        baseCommit, bytes, session, ...layers });
      return id;
    } catch (error) { remove(dir); throw error; }
  }

  save(folder, id, draft, notes) {
    const state = this.state(folder, id);
    if (typeof draft !== 'string' || typeof notes !== 'string') throw Error('草稿或笔记格式不对');
    state.draft = draft;
    state.session.log = notes.split('\n');
    writeStateJson(path.join(this.dir(folder, id), 'state.json'), state);
  }

  async changes(folder, id) {
    return this.serial(this.dir(folder, id), () => this.record(folder, id));
  }

  async record(folder, id) {
    const { baseCommit } = this.state(folder, id), code = this.code(folder, id);
    if (await code.git(['status', '--porcelain'])) await code.commit('分支改动');
    return code.changesBetween(baseCommit, await code.head());
  }

  async merge(folder, id, selection, confirm) {
    return this.serial(this.dir(folder, id), async () => {
      const { baseCommit } = this.state(folder, id), source = this.code(folder, id);
      const { head } = selection;
      const paths = [...new Set(selection.paths)].sort();
      const op = digest(id, head, paths);
      const log = path.join(this.project(folder), 'deliveries', op);
      // The 0B rollback manifest is also the durable receipt, including after a restart.
      const [last] = Workspace.listBackups(log);
      if (last) {
        const { files, targetDigest, proposalId } = read(path.join(log, last.id, BACKUP_MANIFEST));
        return { files: files.map(f => f.path), targetDigest, proposalId };
      }
      const current = await this.record(folder, id);
      const changed = new Set(current.files.map(f => f.path));
      if (head !== current.head || !paths.length || paths.some(p => !changed.has(p) ||
          source._projectFile(folder, p) === undefined || source._projectFile(source.files, p) === undefined)) throw stale();
      const candidate = new Workspace(path.join(this.dir(folder, id), 'review'));
      remove(candidate.root);
      try {
        await candidate.create(folder);
        const conflicts = await candidate.selectFrom(source, baseCommit, head, paths);
        if (conflicts.length) return { conflicts };
        const proposal = await candidate.propose(folder, async () => {
          if (head !== await source.head() || await source.git(['status', '--porcelain'])) throw stale();
          return { op, baseCommit };
        });
        if (!proposal.files.length) return { unchanged: true };
        const originals = candidate.base().files;
        if (proposal.files.some(f => !paths.includes(f.path) || f.path.startsWith('.super-agent-evidence/') ||
            (f.status === 'A' && Object.hasOwn(originals, f.path)))) throw stale();
        const diff = await candidate.diffText(proposal.baseCommit, proposal.headCommit, 3200);
        const answer = await confirm(proposal, diff);
        if (answer?.response !== 0 || answer.expired) return { declined: true };
        const result = await candidate.apply(folder, log, { proposal, label: '选择性合回' });
        return { files: result.files, targetDigest: proposal.targetDigest, proposalId: proposal.proposalId };
      } finally { remove(candidate.root); }
    });
  }

  // Only this branch's private files are collectible. Parent ledgers and checkpoints are never removed.
  cancel(folder, id) {
    const dir = this.dir(folder, id);
    if (this.busy.has(dir)) throw Error('请先完成或取消验收');
    this.state(folder, id);
    const project = this.project(folder), refs = new Set(context(this.layers(folder)).refs);
    for (const sibling of this.active(folder)) {
      if (sibling.id === id) continue;
      for (const ref of sibling.refs) refs.add(ref);
      for (const ref of sibling.draft.match(/M-[\w-]+|[FS]\d+/g) || []) refs.add(ref);
    }
    const evidence = this.evidence(folder, id);
    for (const part of [path.join(dir, 'code'), this.code(folder, id).files, evidence]) {
      if (fs.lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('证据目录不能是链接');
    }
    const kept = [];
    if (fs.existsSync(evidence)) for (const file of fs.readdirSync(evidence)) {
      if (refs.has(id) || refs.has(file) || refs.has(path.parse(file).name) ||
          fs.lstatSync(path.join(evidence, file)).isDirectory()) {
        const retained = mkdir(path.join(project, 'retained', id));
        fs.renameSync(path.join(evidence, file), path.join(retained, file));
        kept.push(file);
      }
    }
    remove(dir);
    return kept;
  }
}

module.exports = { Worlds };
