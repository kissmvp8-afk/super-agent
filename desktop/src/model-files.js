'use strict';
const { safeInventoryPath } = require('./project-assets');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vault = require('./vault-files');
const { noteName } = require('./obsidian');
function checkpoint(p) {
  if (p === '') return '';
  if (
    typeof p !== 'string' ||
    !/^[\p{L}\p{N}_ ./-]{1,240}\.(?:pt|pth|ckpt|onnx|safetensors|h5|bin)$/iu.test(p) ||
    !safeInventoryPath(p) ||
    p.split('/').some((s) => s.startsWith('.') || !s.trim())
  )
    throw Error('请选择项目里的模型相对路径');
  return p;
}
function detectFolders({ platform = process.platform, home = os.homedir(), fsImpl = fs } = {}) {
  const candidates = [];
  if (platform === 'darwin') {
    const root = path.join(home, 'Library', 'CloudStorage');
    try {
      for (const entry of fsImpl.readdirSync(root))
        if (entry.startsWith('GoogleDrive-')) candidates.push(path.join(root, entry));
    } catch {}
  } else if (platform === 'win32') for (let i = 65; i <= 90; i++) candidates.push(String.fromCharCode(i) + ':\\');
  const join = platform === 'win32' ? path.win32.join : path.join;
  return candidates
    .flatMap((p) => ['My Drive', '我的云端硬盘'].map((s) => join(p, s)))
    .filter((p) => {
      try {
        return fsImpl.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
}
async function digest(file) {
  const sha = crypto.createHash('sha256'),
    md5 = crypto.createHash('md5');
  let size = 0;
  for await (const bytes of fs.createReadStream(file)) {
    size += bytes.length;
    sha.update(bytes);
    md5.update(bytes);
  }
  return { size, sha256: sha.digest('hex'), md5: md5.digest('hex') };
}
function manifest(entries) {
  const cells = (s) => String(s ?? '').replace(/[|\r\n]/g, ' ');
  const header =
    '| 方向 | 轮次 | 类型 | 主要指标 | 代码版本 | 配置版本 | 网盘相对位置 | SHA-256 | 时间 |\n|---|---:|---|---|---|---|---|---|---|';
  return (
    header +
    '\n' +
    entries
      .filter((x) => x.path && x.sha256)
      .map(
        (x) =>
          '| ' +
          [
            x.direction,
            x.round,
            x.kind,
            JSON.stringify(x.metrics),
            x.commit,
            x.config,
            x.path,
            x.sha256,
            new Date(x.at).toISOString(),
          ]
            .map(cells)
            .join(' | ') +
          ' |',
      )
      .join('\n')
  );
}
function view(row) {
  const { round, kind, metrics, commit, path, size, status, error } = row;
  return { round, kind, metrics, commit, path, size, status, error };
}
class ModelFiles {
  constructor(deps) {
    Object.assign(this, deps);
    this.locks = new Map();
  }
  rows(folder, create = false) {
    const p = this.floors.data.projects[folder];
    return create ? (p.models ??= []) : p?.models || [];
  }
  list(folder, request) {
    return this.rows(folder)
      .filter((r) => r.request === request)
      .map(view);
  }
  change(folder) {
    this.floors.save();
    this.changed(folder);
  }
  record(s, r, best) {
    if (!r.run?.job?.folder || !r.run.ok || !(r.checkpoint || s.roadmap?.expectsCheckpoint)) return;
    const rows = this.rows(s.folder, true);
    let source = null;
    try {
      source = checkpoint(r.checkpoint) || null;
    } catch {
      // Retain a visible failure so an automatic shutdown cannot strand the checkpoint.
    }
    let row = rows.find((x) => x.request === s.request && x.round === r.n && x.token === r.run.job.token);
    if (!row) {
      row = {
        request: s.request,
        direction: s.roadmap.direction || s.goal.slice(0, 12),
        round: r.n,
        kind: best === r.n ? 'best' : 'latest',
        metrics: r.data.metrics,
        commit: r.change?.commit || null,
        config: r.config || r.change?.commit || null,
        status: source ? 'kept-on-machine' : 'failed',
        error: source ? null : '本轮模型位置不明，请核对训练脚本里的模型相对路径',
        machine: s.machine,
        source,
        sourceFolder: r.run.job.folder,
        token: r.run.job.token,
        at: r.endedAt || Date.now(),
      };
      for (const prev of rows.filter(
        (x) => x.request === s.request && x !== row && x.round !== r.n && (x.round !== best || best === r.n),
      ))
        prev.superseded = true;
      rows.push(row);
      this.change(s.folder);
    }
    return row;
  }
  async storeFolder() {
    const selected = this.settings.modelStore?.folder;
    if (selected) return selected;
    const found = detectFolders();
    if (found.length === 1) {
      this.settings.setModelStore(found[0], true);
      return found[0];
    }
    if (this.selecting) return this.selecting;
    if (this.chooseFolder && this.settings.noteModelFolder()) {
      this.selecting = Promise.resolve(this.chooseFolder())
        .then((selected) => {
          if (!selected) throw Error('等你选择 Google Drive 同步文件夹');
          this.settings.setModelStore(selected);
          return selected;
        })
        .finally(() => {
          this.selecting = null;
        });
      return this.selecting;
    }
    throw Error(
      found.length
        ? '检测到多个 Google Drive 账号，请在电脑上选一个同步文件夹'
        : '请在电脑上选择 Google Drive 同步文件夹',
    );
  }
  fetch(folder, request, n, { extra = false } = {}) {
    const key = folder + '\0' + request;
    const previous = this.locks.get(key) || Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.copy(folder, request, n, extra))
      .finally(() => {
        if (this.locks.get(key) === next) this.locks.delete(key);
      });
    this.locks.set(key, next);
    return next;
  }
  async copy(folder, request, n, extra) {
    const rows = this.rows(folder),
      row = rows.findLast((x) => x.request === request && x.round === n);
    if (!row) throw Error('这一轮没有已记录的模型');
    if (!row.source) return view(row);
    let stage;
    try {
      if (row.path && row.sha256) {
        if (!row.listed) await this.finishCopy(folder, row, await this.storeFolder());
        await this.verify(folder, row);
        return view(row);
      }
      const root = await this.storeFolder(),
        m = this.machines.store.get(row.machine);
      if (!root || !fs.statSync(root).isDirectory() || !m) throw Error('同步文件夹或训练机不可用');
      const rel = path.relative(fs.realpathSync(folder), fs.realpathSync(root));
      if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
        throw Error('请选择项目仓库以外的同步文件夹');
      const source = { ...m, folder: row.sourceFolder };
      const expected = await this.machines.inspectModel(source, checkpoint(row.source));
      if (row.sourceHash && row.sourceHash !== expected.sha256)
        throw Error('训练机上的同名文件已被覆盖，无法把它记作原来那一轮');
      row.sourceHash = expected.sha256;
      row.sourceSize = expected.size;
      this.change(folder);
      const free = await fs.promises.statfs(root);
      if (free.bavail * free.bsize < expected.size + 1024 * 1024)
        throw Error('电脑磁盘空间不够，请腾出空间后再取回模型');
      if (!(await this.confirmWrite(folder, root))) throw Error('等你批准把这份模型存入网盘同步文件夹');
      // Stage outside the synced tree. Check capacity on both volumes before downloading.
      const tmp = await fs.promises.statfs(os.tmpdir());
      if (tmp.bavail * tmp.bsize < expected.size + 1024 * 1024) throw Error('中转磁盘空间不够，本轮尚未取回');
      row.status = 'copying';
      row.error = null;
      if (extra && row.superseded) row.kind = 'extra';
      this.change(folder);
      stage = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'super-agent-model-'));
      const staged = path.join(stage, 'model');
      await this.machines.copyModel(source, row.source, staged);
      const got = await digest(staged);
      if (got.size !== expected.size || got.sha256 !== expected.sha256)
        throw Error('取回文件的大小或 SHA-256 不一致，已保留训练机原件');
      const parts = ['Super Agent', noteName(path.basename(folder)), noteName(row.direction)];
      const base = vault.locate(root, parts);
      fs.mkdirSync(base, { recursive: true });
      const label = { best: '最好', latest: '最新', extra: '另存' }[row.kind];
      const name =
        '第' +
        row.round +
        '轮-' +
        label +
        '-' +
        new Date(row.at).toISOString().replace(/[:.]/g, '-') +
        '-' +
        row.token.slice(-6) +
        path.extname(row.source);
      const target = vault.locate(root, [...parts, name]);
      if (fs.existsSync(target)) {
        const same = await digest(target);
        if (same.sha256 !== got.sha256) throw Error('网盘已存在同名的不同文件');
      } else {
        try {
          await fs.promises.link(staged, target);
        } catch (e) {
          if (!['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS'].includes(e.code)) throw e;
          await fs.promises.copyFile(staged, target, fs.constants.COPYFILE_EXCL);
        }
      }
      await fs.promises.rm(stage, { recursive: true, force: true });
      stage = null;
      Object.assign(row, got, { syncRoot: root, path: [...parts, name].join('/'), status: 'uploading', error: null });
      this.change(folder);
      await this.finishCopy(folder, row, root);
    } catch (e) {
      row.status = row.path ? 'uploading' : 'failed';
      row.error = require('./research-rooms').words(e.message);
      this.change(folder);
      return view(row);
    } finally {
      if (stage) await fs.promises.rm(stage, { recursive: true, force: true });
    }
    await this.verify(folder, row);
    return view(row);
  }
  async finishCopy(folder, row, root) {
    if (row.syncRoot && row.syncRoot !== root) throw Error('请先切回保存本轮模型的网盘文件夹');
    const rows = this.rows(folder);
    for (const old of rows.filter(
      (x) =>
        (!x.syncRoot || x.syncRoot === root) &&
        row.kind !== 'extra' &&
        x.request === row.request &&
        x !== row &&
        x.path &&
        !x.archived &&
        (x.kind === 'latest' || (row.kind === 'best' && x.kind === 'best')) &&
        x.at <= row.at,
    )) {
      const oldParts = old.path.split('/'),
        oldFile = vault.locate(root, oldParts);
      const into = [...oldParts.slice(0, -1), '旧版本', oldParts.at(-1)];
      const archived = vault.locate(root, into);
      fs.mkdirSync(path.dirname(archived), { recursive: true });
      if (fs.existsSync(oldFile)) {
        if (fs.existsSync(archived)) throw Error('旧版本里已有同名文件，请核对后再继续');
        fs.renameSync(oldFile, archived);
      }
      if (fs.existsSync(archived)) {
        old.path = into.join('/');
        old.archived = true;
        old.status = 'uploading';
        this.change(folder);
      }
    }
    await this.writeManifest(folder, manifest(rows));
    row.listed = true;
    row.error = null;
    this.change(folder);
  }
  async verify(folder, row) {
    if (!row.path || row.status === 'online-only' || (row.syncRoot && row.syncRoot !== this.settings.modelStore.folder))
      return;
    const before = [row.status, row.error];
    if (row.status === 'saved') {
      if (
        this.onlineOnly &&
        (await Promise.resolve()
          .then(() => this.onlineOnly(this.settings.modelStore.folder, row.path))
          .catch(() => false))
      ) {
        row.status = 'online-only';
        row.error = null;
        this.change(folder);
      }
      return;
    }
    try {
      const result = await this.drive?.verify(row.path, row);
      if (!result?.confirmed) {
        row.status = 'uploading';
        row.error = result?.message || '等网盘上传确认，请在电脑上授权只读核对';
      } else {
        row.status = 'saved';
        row.error = '上传已确认，可在 Google Drive 桌面版将文件设为仅在线';
      }
      // Only a positive OS/client result can mark the local copy as evicted.
      if (result?.confirmed && this.settings.modelStore.mode === 'mirror' && this.settings.noteMirror?.())
        this.notify?.(folder, '网盘正在使用镜像模式', '切换为流式传输后，可以在文件的离线访问菜单中腾出本地空间。');
      if (result?.confirmed && this.onlineOnly && (await this.onlineOnly(this.settings.modelStore.folder, row.path))) {
        row.status = 'online-only';
        row.error = null;
      }
    } catch {
      row.status = 'uploading';
      row.error = '稍后再核对网盘的大小和摘要';
    }
    if (row.status !== before[0] || row.error !== before[1]) this.change(folder);
  }
}
module.exports = { checkpoint, detectFolders, digest, manifest, view, ModelFiles };
