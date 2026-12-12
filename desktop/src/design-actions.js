'use strict';
// Design IPC, chat outbox and read-only delivery capture. UI never receives an on-disk filename.
// No action starts work or changes the user's project directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DesignArchive, LIMITS, safePath, inspect } = require('./design-archive');
const { decodeDataUrl } = require('./attachments');
const { safeRelative } = require('./workspace');
const operation = (s) => crypto.createHash('sha256').update(s).digest('hex');
function register({
  handle,
  root,
  nativeImage,
  projectInfo,
  knownFolder,
  dialog,
  getWindow,
  projectStore,
  floors,
  attachments,
  send,
  worker,
  artifacts,
  log = () => {},
}) {
  const archive = new DesignArchive(root, { nativeImage, log });
  const failure = (error) => {
    log('design-action-error', { message: String(error?.message || '').slice(0, 200) });
    const message = error?.message;
    // Filesystem and native errors may contain private paths; only our short, plain Chinese explanations leave the main process.
    throw new Error(
      typeof message === 'string' && message.length <= 200 && /^[\u4e00-\u9fff]/.test(message) && !/[\\/]/.test(message)
        ? message
        : '设计稿暂时读写不了，请检查磁盘空间或重新打开项目后再试'
    );
  };
  const action = (channel, fn) =>
    handle(channel, (input) => {
      try {
        const result = fn(input);
        return result?.then ? result.catch(failure) : result;
      } catch (error) {
        return failure(error);
      }
    });
  const queues = new Map(),
    waiting = new Map();
  const queue = (folder, fn) => {
    const count = waiting.get(folder) || 0;
    if (count >= 16) throw new Error('正在保存的设计操作太多，请等这一批完成');
    waiting.set(folder, count + 1);
    const task = (queues.get(folder) || Promise.resolve()).catch(() => {}).then(fn);
    queues.set(folder, task);
    task
      .finally(() => {
        const left = (waiting.get(folder) || 1) - 1;
        if (left) waiting.set(folder, left);
        else waiting.delete(folder);
        if (queues.get(folder) === task) queues.delete(folder);
      })
      .catch(() => {});
    return task;
  };
  const folderOf = (input) => {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      typeof input.folder !== 'string' ||
      input.folder.length > 4096 ||
      !knownFolder(input.folder)
    )
      throw new Error('找不到这个项目，请重新打开项目');
    return input.folder;
  };
  function mutation(input) {
    if (typeof input.op !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.op))
      throw new Error('操作编号不对，请重试');
    for (const [name, max] of [
      ['name', 80],
      ['note', 500],
      ['text', 2000],
      ['messageId', 100],
      ['imageId', 32],
    ])
      if (input[name] !== undefined && (typeof input[name] !== 'string' || input[name].length > max))
        throw new Error('填写的内容太长或格式不对');
    if (input.id !== undefined && (typeof input.id !== 'string' || !/^d-[a-f0-9]{24}$/.test(input.id)))
      throw new Error('设计编号不对');
    if (input.n !== undefined && (!Number.isInteger(input.n) || input.n < 1 || input.n > 100))
      throw new Error('版本号不对');
    if (input.key !== undefined && (typeof input.key !== 'string' || !/^[A-H]$/.test(input.key)))
      throw new Error('方案编号不对');
  }
  function attachmentImages(message, thumbnail = false) {
    if (!message || typeof message.attachmentKey !== 'string' || !/^chat-[0-9a-f-]{36}$/.test(message.attachmentKey))
      throw new Error('这句话的附件找不到了');
    const base = safePath(attachments.dirFor(message.attachmentKey));
    const metaFile = safePath(path.join(base, 'index.json')),
      stat = fs.lstatSync(metaFile);
    if (!stat.isFile() || stat.size > 64000) throw new Error('附件记录不完整，请重新添加');
    const raw = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (!Array.isArray(raw)) throw new Error('附件记录不完整，请重新添加');
    const out = [];
    for (const item of raw.slice(0, 4)) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !/^img-[a-f0-9]{12}$/.test(item.id) ||
        !['png', 'jpg', 'webp', 'gif'].includes(item.ext) ||
        item.file !== item.id + '.' + item.ext
      )
        continue;
      try {
        const file = safePath(path.join(base, item.file)),
          st = fs.lstatSync(file);
        if (!st.isFile() || st.size > LIMITS.bytes) continue;
        const bytes = fs.readFileSync(file),
          info = inspect(bytes);
        let shown = bytes,
          ext = info.ext;
        if (thumbnail) {
          const picture = nativeImage.createFromBuffer(bytes);
          if (picture.isEmpty()) continue;
          const scale = Math.min(1, 320 / info.w, 320 / info.h);
          shown = picture
            .resize({
              width: Math.max(1, Math.round(info.w * scale)),
              height: Math.max(1, Math.round(info.h * scale)),
              quality: 'good',
            })
            .toPNG();
          inspect(shown);
          ext = 'png';
        }
        out.push({
          id: item.id,
          name: typeof item.name === 'string' ? item.name.slice(0, 80) : '图片',
          kind: 'image',
          dataUrl: 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + shown.toString('base64'),
        });
      } catch {
        /* ignore a damaged attachment only */
      }
    }
    return out;
  }
  function messages(folder) {
    return [
      ...projectStore.get(folder).messages,
      ...floors.list(folder).flatMap((f) => (f.chat || []).map((m) => ({ ...m, floor: f.id }))),
    ];
  }
  function publish(folder) {
    let changed = false;
    for (const event of archive.read(folder).events.filter((e) => !e.messageId)) {
      const design = archive.read(folder).designs.find((d) => d.id === event.design.id),
        version = design?.versions.find((v) => v.n === event.design.n);
      const target = version?.from?.startsWith('floor:') ? version.from.slice(6) : null;
      const floor = target && floors.list(folder).find((f) => f.id === target && !f.virtual);
      const entry = {
        role: event.from === 'user' ? 'user' : 'coordinator',
        kind: event.kind,
        text: event.text,
        design: event.design,
        dedupeKey: 'design-' + event.op,
      };
      // A stable outbox receipt makes retries after a crash safe; mutation is already durable before chat publication.
      let msg = messages(folder).find((m) => m.dedupeKey === entry.dedupeKey);
      if (!msg) {
        msg = floor
          ? floors.say(folder, floor.id, { ...entry, role: event.from === 'user' ? 'user' : 'floor' })
          : projectStore.appendMessage(folder, entry);
      }
      if (msg) {
        // appendMessage historically swallows I/O errors; the outbox must only mark a durable chat receipt.
        if (floor) floors.save();
        else projectStore.save(true);
        archive.link(folder, event.op, msg.id);
        changed = true;
      }
    }
    if (changed) {
      send('coordinator:changed', { folder });
      send('floors:changed', { folder });
    }
  }
  const view = (folder) => {
    const state = archive.read(folder);
    return { folder, version: state.version, designs: state.designs };
  };
  action('design:list', (input) => {
    const folder = folderOf(input);
    try {
      publish(folder);
    } catch (e) {
      log('design-chat-retry', { message: '设计记录已保存，对话暂未同步' });
    }
    return view(folder);
  });
  action('design:image', (input) => {
    const folder = folderOf(input);
    if (input.thumbnail !== undefined && typeof input.thumbnail !== 'boolean') throw new Error('图片参数不对');
    return archive.image(folder, input.image, input.thumbnail !== false);
  });
  action('design:attachments', (input) => {
    const folder = folderOf(input);
    if (typeof input.messageId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.messageId))
      throw new Error('消息编号不对');
    const message = messages(folder).find((m) => m.id === input.messageId);
    if (!message || !/^chat-[0-9a-f-]{36}$/.test(message.attachmentKey || '')) throw new Error('这句话的附件找不到了');
    return attachmentImages(message, true);
  });
  action('design:add', (input) => {
    const folder = folderOf(input);
    mutation(input);
    if (!['file', 'attachment'].includes(input.source)) throw new Error('请选择聊天图片，或从电脑添加一张图片');
    return queue(folder, async () => {
      const prior = archive.read(folder).receipts.find((r) => r.op === input.op);
      if (prior) {
        publish(folder);
        return { ...view(folder), result: prior.result };
      }
      let buf;
      if (input.source === 'file') {
        const chosen = await dialog.showOpenDialog(getWindow(), {
          title: '加一版设计稿',
          properties: ['openFile'],
          filters: [{ name: '设计稿图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
        });
        if (chosen.canceled || chosen.filePaths.length !== 1) return { canceled: true };
        const file = safePath(chosen.filePaths[0]),
          stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > LIMITS.bytes) throw new Error('请选一张不超过 5 MB 的图片');
        buf = fs.readFileSync(file);
      } else if (input.source === 'attachment') {
        const message = messages(folder).find((m) => m.id === input.messageId);
        if (!message || !/^chat-[0-9a-f-]{36}$/.test(message.attachmentKey || ''))
          throw new Error('这句话的附件找不到了');
        const image = attachmentImages(message).find((i) => i.id === input.imageId);
        if (!image) throw new Error('这句话里没有这张图片');
        buf = decodeDataUrl(image.dataUrl).buf;
      } else throw new Error('请选择聊天图片，或从电脑添加一张图片');
      const saved = archive.add(folder, input, buf);
      publish(folder);
      return { ...view(folder), result: saved.result };
    });
  });
  action('design:pin', (input) => {
    const folder = folderOf(input);
    mutation(input);
    return queue(folder, () => {
      let by = 'user';
      if (input.messageId !== undefined) {
        const message = messages(folder).find((m) => m.id === input.messageId);
        if (!message || message.role !== 'floor' || !message.floor) throw new Error('这句层回复找不到了');
        const d = archive.read(folder).designs.find((d) => d.id === input.id);
        if (
          !d ||
          typeof message.text !== 'string' ||
          !message.text.includes(d.name) ||
          !new RegExp('(?:^|[^0-9])v' + input.n + '(?:[^0-9]|$)', 'i').test(message.text)
        )
          throw new Error('请选一条提到这份设计和版本号的层回复');
        input = { ...input, text: message.text.slice(0, LIMITS.text) };
        by = 'floor:' + message.floor;
      }
      const saved = archive.pin(folder, input, by);
      publish(folder);
      return { ...view(folder), result: saved.result };
    });
  });
  action('design:choose', (input) => {
    const folder = folderOf(input);
    mutation(input);
    return queue(folder, () => {
      const saved = archive.choose(folder, input);
      publish(folder);
      return { ...view(folder), result: saved.result };
    });
  });
  // Called only after a module reaches accepting/done; inspect changed Git blobs, never walk arbitrary paths.
  async function captureModule({ folder, request, module, model }) {
    if (
      !knownFolder(folder) ||
      typeof request !== 'string' ||
      request.length > 100 ||
      typeof model?.commit !== 'string' ||
      !/^[a-f0-9]{40,64}$/i.test(model.commit) ||
      !Number.isInteger(module) ||
      module < 0 ||
      module > 1000
    )
      return;
    return queue(folder, async () => {
      const ws = worker.workspace(request),
        changes = await ws.changesBetween(ws.base().commit, model.commit);
      const touched = new Set(
        (Array.isArray(model.files) ? model.files : []).filter((f) => typeof f === 'string').slice(0, 300)
      );
      const files = (Array.isArray(changes?.files) ? changes.files : [])
        .slice(0, 300)
        .filter(
          (f) => f && f.status !== 'D' && typeof f.path === 'string' && safeRelative(f.path) && touched.has(f.path)
        );
      if (!files.length) return;
      const candidates = [];
      for (const f of files.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.path)).slice(0, 6)) {
        try {
          const bytes = await ws.blob(model.commit, f.path);
          inspect(bytes);
          candidates.push({ name: f.path, bytes });
        } catch {
          /* one file cannot stop delivery */
        }
      }
      if (!candidates.length) {
        const lane = ws.laneDir(module),
          dir = fs.existsSync(lane) ? lane : ws.files;
        const capture = await artifacts.capture(
          request,
          module,
          dir,
          files.map((f) => f.path),
          { commit: model.commit }
        );
        if (capture?.captured) {
          const url = artifacts.image(request, String(module), 'desktop');
          if (url) candidates.push({ name: '页面', bytes: decodeDataUrl(url).buf });
        }
      }
      const source = floors.list(folder, [request]).find((f) => f.requests.includes(request));
      for (const c of candidates) {
        const name = (
          (typeof model.name === 'string' && model.name.trim() ? model.name : '模块 ' + (module + 1)) +
          (candidates.length > 1 ? ' · ' + path.basename(c.name) : '')
        ).slice(0, LIMITS.name);
        const existing = archive.read(folder).designs.find((d) => d.name === name);
        try {
          archive.add(
            folder,
            {
              op: operation(request + '|' + module + '|' + model.commit + '|' + c.name),
              ...(existing ? { id: existing.id } : {}),
              name,
              note: '开发层交付时自动存档',
            },
            c.bytes,
            source ? 'floor:' + source.id : 'user'
          );
        } catch (e) {
          log('design-capture-failed', { message: e.message });
        }
      }
      publish(folder);
    });
  }
  return { archive, captureModule };
}
module.exports = { register };
