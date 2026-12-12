'use strict';
// Design IPC, chat outbox and read-only delivery capture. UI never receives an on-disk filename.
// Pin feedback uses the existing chat turn and its native permission flow. Archive operations never write project files.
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
  turn,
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
  function targetFloor(folder, event) {
    const version = archive.read(folder).designs.find(d => d.id === event.design.id)?.versions.find(v => v.n === event.design.n);
    const target = version?.from?.startsWith('floor:') ? version.from.slice(6) : null;
    return target && floors.list(folder).find(f => f.id === target && !f.virtual);
  }
  function publish(folder) {
    let changed = false;
    for (const event of archive.read(folder).events.filter(e => e.messageId)) {
      projectStore.acknowledgeDesign(folder, event.op);
      floors.acknowledgeDesign(folder, event.op);
    }
    for (const event of archive.read(folder).events.filter((e) => !e.messageId)) {
      const floor = targetFloor(folder, event);
      const entry = {
        role: event.from === 'user' ? 'user' : 'coordinator',
        kind: event.kind,
        text: event.text,
        design: event.design,
        dedupeKey: 'design-' + event.op,
        designOperation: event.op,
      };
      // A stable outbox receipt makes retries after a crash safe; mutation is already durable before chat publication.
      const projectReceipt = projectStore.pendingDesign(folder, event.op), floorReceipt = floors.pendingDesign(folder, event.op);
      let msg = projectReceipt || floorReceipt;
      if (!msg) {
        msg = floor
          ? floors.say(folder, floor.id, { ...entry, role: event.from === 'user' ? 'user' : 'floor' })
          : projectStore.appendMessage(folder, entry);
      }
      if (msg) {
        // appendMessage historically swallows I/O errors; the outbox must only mark a durable chat receipt.
        if (floorReceipt || (!projectReceipt && floor)) floors.save();
        else projectStore.save(true);
        archive.link(folder, event.op, msg.id);
        projectStore.acknowledgeDesign(folder, event.op);
        floors.acknowledgeDesign(folder, event.op);
        changed = true;
      }
    }
    if (changed) {
      send('coordinator:changed', { folder });
      send('floors:changed', { folder });
    }
  }
  const activeTurns = new Set(), scheduled = new Set();
  const turnKey = (folder, op) => folder + '\u0000' + op;
  async function dispatch(folder) {
    for (const event of archive.read(folder).events.filter(e => e.messageId && e.turn === 'pending')) {
      if (!archive.turn(folder, event.op, 'running')) continue;
      const key = turnKey(folder, event.op);
      activeTurns.add(key);
      try {
        if (typeof turn !== 'function') throw new Error('暂时无法处理意见');
        await turn({folder, text: event.text, floor: targetFloor(folder, event)?.id || null,
          message: {id: event.messageId, role: 'user', text: event.text, design: event.design}});
        archive.turn(folder, event.op, 'done');
      } catch (error) {
        log('design-feedback-failed', {message: '意见已保存，回应未完成'});
        archive.turn(folder, event.op, 'failed');
      } finally {
        activeTurns.delete(key);
        send('coordinator:changed', {folder});
        send('floors:changed', {folder});
      }
    }
  }
  const view = (folder) => {
    const state = archive.read(folder);
    const interrupted = state.events.some(e => e.turn === 'failed' || (e.turn === 'running' && !activeTurns.has(turnKey(folder, e.op))));
    const unpublished = state.events.some(e => !e.messageId);
    return { folder, version: state.version, designs: state.designs,
      ...(interrupted ? {issue: '意见已保存，但有一条回应没有完成。请回到对话确认处理进度，再补充说明。'}
        : unpublished ? {issue: '设计记录已保存，对话暂未同步。请重新打开项目后再试。'} : {}) };
  };
  // Used by project:hub as well as design:list: reopening a project is sufficient to recover a durable outbox.
  // A claimed turn is never automatically replayed after a crash; it may already have changed a request or opened a native approval.
  function recover(folder) {
    try { publish(folder); } catch { log('design-chat-retry', {message: '设计记录已保存，对话暂未同步'}); }
    if (!scheduled.has(folder) && archive.read(folder).events.some(e => e.messageId && e.turn === 'pending')) {
      try {
        const pending = queue(folder, () => dispatch(folder));
        scheduled.add(folder);
        pending.catch(() => log('design-feedback-retry', {message: '意见回应暂未完成'}))
          .finally(() => scheduled.delete(folder));
      } catch { log('design-feedback-busy', {message: '正在保存设计，稍后继续处理意见'}); }
    }
    return view(folder);
  }
  action('design:list', (input) => {
    const folder = folderOf(input);
    return recover(folder);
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
    return queue(folder, async () => {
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
      await dispatch(folder);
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
      let failed = false;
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
          failed = true;
          log('design-capture-failed', { message: e.message });
        }
      }
      publish(folder);
      if (failed) throw new Error('有设计稿没有存好，请检查版本墙的容量，再点「加一版」重试');
    });
  }
  return { archive, captureModule, recover };
}
module.exports = { register };
