'use strict';
// Private, bounded design archive. Every mutation re-reads and atomically publishes the index in
// the single Electron main process. Content-addressed copies outlive chat attachment cleanup.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeStateJson } = require('./state-json');
const { detectImageExt, MAX_BYTES } = require('./attachments');
const { key: folderKey } = require('./workspace');
const LIMITS = Object.freeze({
  designs: 40,
  versions: 100,
  options: 8,
  pins: 100,
  text: 2000,
  name: 80,
  pixels: 16000000,
  edge: 16000,
  bytes: MAX_BYTES,
  total: 256 * 1024 * 1024,
  indexBytes: 8 * 1024 * 1024,
  receipts: 300,
  events: 300,
  scan: 4000,
});
const ID = /^d-[a-f0-9]{24}$/;
const PIN = /^dp-[a-f0-9]{24}$/;
const SHA = /^[a-f0-9]{64}$/;
const OP = /^[a-zA-Z0-9_-]{8,100}$/;
const FROM = /^(user|floor:f-[a-z0-9-]{1,80})$/i;
const MESSAGE = /^[a-zA-Z0-9_-]{1,100}$/;
const clean = (s, n) =>
  typeof s === 'string'
    ? s
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim()
        .slice(0, n)
    : '';
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
const stamp = (v) => (Number.isFinite(v) && v >= 0 && v <= 8640000000000000 ? v : 0);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const uid = (prefix) => prefix + crypto.randomBytes(12).toString('hex');
const empty = () => ({ format: 1, version: 0, designs: [], receipts: [], events: [] });
function ref(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !matches(ID, v.id) || !positive(v.n)) return null;
  return {
    id: v.id,
    n: v.n,
    ...(typeof v.key === 'string' && /^[A-H]$/.test(v.key) ? { key: v.key } : {}),
    ...(typeof v.pinId === 'string' && matches(PIN, v.pinId) ? { pinId: v.pinId } : {}),
  };
}
// Check dimensions before nativeImage decodes bytes. All format reads are bounded by the input buffer.
function dimensions(b, ext) {
  if (ext === 'png' && b.length >= 24 && b.subarray(12, 16).toString() === 'IHDR')
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (ext === 'gif' && b.length >= 10) return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (ext === 'webp' && b.length >= 30) {
    const kind = b.subarray(12, 16).toString();
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 1 && b[25] === 0x2a)
      return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L' && b[20] === 0x2f)
      return [1 + ((b[21] | (b[22] << 8)) & 0x3fff), 1 + (((b[22] >> 6) | (b[23] << 2) | (b[24] << 10)) & 0x3fff)];
  }
  if (ext === 'jpg') {
    for (let i = 2, count = 0; i + 3 < b.length && count < 4096; count++) {
      if (b[i++] !== 0xff) break;
      while (i < b.length && b[i] === 0xff) i++;
      const marker = b[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > b.length) break;
      const len = b.readUInt16BE(i);
      if (len < 2 || i + len > b.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && len >= 7)
        return [b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)];
      i += len;
    }
  }
  return null;
}
function inspect(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > LIMITS.bytes)
    throw new Error('单张设计稿不能为空，也不能超过 5 MB');
  const ext = detectImageExt(buf),
    size = dimensions(buf, ext);
  if (!ext || !size) throw new Error('只收 PNG、JPEG、WebP、GIF 位图，请先把网页或矢量图导出成图片');
  const [w, h] = size;
  if (!positive(w) || !positive(h) || w > LIMITS.edge || h > LIMITS.edge || w * h > LIMITS.pixels)
    throw new Error('这张图太大，请缩小到 1600 万像素以内');
  return { ext, w, h, image: crypto.createHash('sha256').update(buf).digest('hex') };
}
function normalize(raw) {
  const out = empty();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.version = Number.isSafeInteger(raw.version) && raw.version >= 0 ? raw.version : 0;
  const seen = new Set();
  for (const d of list(raw.designs, LIMITS.designs)) {
    if (!d || !matches(ID, d.id) || seen.has(d.id)) continue;
    seen.add(d.id);
    const design = {
      id: d.id,
      name: clean(d.name, LIMITS.name) || '未命名设计',
      createdAt: stamp(d.createdAt),
      versions: [],
    };
    const ns = new Set();
    for (const v of list(d.versions, LIMITS.versions)) {
      if (!v || !positive(v.n) || ns.has(v.n)) continue;
      ns.add(v.n);
      const version = {
        n: v.n,
        at: stamp(v.at),
        note: clean(v.note, 500),
        from: matches(FROM, v.from) ? v.from : 'user',
        options: [],
      };
      if (matches(MESSAGE, v.messageId)) version.messageId = v.messageId;
      const keys = new Set();
      for (const o of list(v.options, LIMITS.options)) {
        if (
          !o ||
          typeof o.key !== 'string' ||
          !/^[A-H]$/.test(o.key) ||
          keys.has(o.key) ||
          !matches(SHA, o.image) ||
          !['png', 'jpg', 'webp', 'gif'].includes(o.ext) ||
          !positive(o.w) ||
          !positive(o.h) ||
          o.w > LIMITS.edge ||
          o.h > LIMITS.edge ||
          o.w * o.h > LIMITS.pixels
        )
          continue;
        keys.add(o.key);
        const pins = [],
          ids = new Set();
        for (const p of list(o.pins, LIMITS.pins)) {
          if (
            !p ||
            !matches(PIN, p.id) ||
            ids.has(p.id) ||
            !Number.isFinite(p.x) ||
            !Number.isFinite(p.y) ||
            !clean(p.text, LIMITS.text)
          )
            continue;
          ids.add(p.id);
          pins.push({
            id: p.id,
            x: Math.max(0, Math.min(1, p.x)),
            y: Math.max(0, Math.min(1, p.y)),
            by: matches(FROM, p.by) ? p.by : 'user',
            text: clean(p.text, LIMITS.text),
            ...(matches(MESSAGE, p.messageId) ? { messageId: p.messageId } : {}),
          });
        }
        version.options.push({ key: o.key, image: o.image, ext: o.ext, w: o.w, h: o.h, pins });
      }
      if (version.options.length) design.versions.push(version);
    }
    design.versions.sort((a, b) => a.n - b.n);
    if (positive(d.choosing) && design.versions.some((v) => v.n === d.choosing)) design.choosing = d.choosing;
    const chosen = ref({ id: d.id, n: d.chosen?.n, key: d.chosen?.key });
    if (chosen && design.versions.some((v) => v.n === chosen.n && v.options.some((o) => o.key === chosen.key)))
      design.chosen = { n: chosen.n, key: chosen.key };
    out.designs.push(design);
  }
  out.receipts = list(raw.receipts, LIMITS.receipts)
    .filter((r) => r && matches(OP, r.op) && ref(r.result))
    .map((r) => ({ op: r.op, result: ref(r.result) }));
  out.events = list(raw.events, LIMITS.events)
    .filter((e) => e && matches(OP, e.op) && ref(e.design) && clean(e.text, LIMITS.text))
    .map((e) => ({
      op: e.op,
      design: ref(e.design),
      text: clean(e.text, LIMITS.text),
      from: matches(FROM, e.from) ? e.from : 'user',
      kind: ['design-version', 'design-pin', 'design-choice'].includes(e.kind) ? e.kind : 'design-version',
      ...(matches(MESSAGE, e.messageId) ? { messageId: e.messageId } : {}),
      ...(['pending', 'running', 'done', 'failed'].includes(e.turn) ? {turn: e.turn} : {}),
    }));
  return out;
}
// Walk every existing ancestor; symlinks are not accepted even when their targets happen to be inside the archive.
function safePath(file) {
  const resolved = path.resolve(file),
    root = path.parse(resolved).root,
    parts = resolved.slice(root.length).split(path.sep);
  let cur = root;
  for (const part of parts.filter(Boolean)) {
    cur = path.join(cur, part);
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) throw new Error('设计稿目录含有链接，请换一个正常目录');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return resolved;
}
class DesignArchive {
  constructor(root, { nativeImage, now = Date.now, log = () => {}, write = writeStateJson } = {}) {
    Object.assign(this, { root: path.resolve(root), nativeImage, now, log, write });
  }
  dir(folder) {
    if (typeof folder !== 'string' || !folder || folder.length > 4096 || folder.includes('\0'))
      throw new Error('项目不对，请重新打开项目');
    return safePath(path.join(this.root, folderKey(folder)));
  }
  file(folder, name) {
    if (!/^(index\.json(?:\.bak)?|[a-f0-9]{64}(?:\.thumb)?\.(?:png|jpg|webp|gif))$/.test(name))
      throw new Error('图片编号不对');
    return safePath(path.join(this.dir(folder), name));
  }
  readJson(file) {
    const st = fs.lstatSync(safePath(file));
    if (!st.isFile() || st.size > LIMITS.indexBytes) throw new Error('设计索引过大');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  read(folder) {
    const file = this.file(folder, 'index.json');
    try {
      const raw = this.readJson(file);
      if (!raw || raw.format !== 1 || !Array.isArray(raw.designs)) throw new Error('设计索引格式不对');
      return normalize(raw);
    } catch (e) {
      if (e.code === 'ENOENT' && !fs.existsSync(this.dir(folder))) return empty();
      // Preserve evidence before rebuilding. If the rename is impossible, leave the file untouched and refuse to overwrite it.
      // A crash after preserving a corrupt index can leave only the backup and original pictures: recover those too.
      if (e.code !== 'ENOENT')
        fs.renameSync(file, file + '.corrupt-' + this.now() + '-' + crypto.randomBytes(3).toString('hex'));
      this.log('design-index-corrupt', { message: '设计索引损坏，已保留原件' });
      let recovered;
      try {
        recovered = normalize(this.readJson(this.file(folder, 'index.json.bak')));
      } catch {
        recovered = empty();
      }
      // Recover unreferenced, validated originals without inventing old version relations.
      const referenced = new Set(
        recovered.designs.flatMap((d) => d.versions.flatMap((v) => v.options.map((o) => o.image)))
      );
      for (const name of this.names(folder, false)) {
        if (
          !/^[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(name) ||
          referenced.has(name.split('.')[0]) ||
          recovered.designs.length >= LIMITS.designs
        )
          continue;
        try {
          const buf = this.readImageFile(folder, name),
            info = inspect(buf);
          if (info.image !== name.split('.')[0]) continue;
          recovered.designs.push({
            id: uid('d-'),
            name: '恢复的设计稿',
            createdAt: this.now(),
            versions: [
              {
                n: 1,
                at: this.now(),
                note: '旧索引损坏，原图已找回；原版本关系请手动核对。',
                from: 'user',
                options: [{ ...info, key: 'A', pins: [] }],
              },
            ],
          });
        } catch {
          /* a corrupt picture cannot prevent the rest from opening */
        }
      }
      this.publish(folder, recovered, false);
      return recovered;
    }
  }
  publish(folder, state, backup = true) {
    if (Buffer.byteLength(JSON.stringify(state)) > LIMITS.indexBytes)
      throw new Error('设计意见太多，请新建一份设计后继续');
    fs.mkdirSync(this.dir(folder), { recursive: true, mode: 0o700 });
    const file = this.file(folder, 'index.json');
    if (backup && fs.existsSync(file)) this.write(this.file(folder, 'index.json.bak'), this.readJson(file));
    this.write(file, state);
  }
  readImageFile(folder, name) {
    const file = this.file(folder, name),
      st = fs.lstatSync(file);
    if (!st.isFile() || st.size > LIMITS.bytes) throw new Error('这张设计稿读不到，请重新添加');
    return fs.readFileSync(file);
  }
  image(folder, sha, thumbnail = true) {
    if (typeof sha !== 'string' || !matches(SHA, sha)) throw new Error('图片编号不对');
    const state = this.read(folder),
      option = state.designs.flatMap((d) => d.versions.flatMap((v) => v.options)).find((o) => o.image === sha);
    if (!option) throw new Error('这个项目里没有这张设计稿');
    const name = sha + (thumbnail ? '.thumb.png' : '.' + option.ext);
    let buf;
    try {
      buf = this.readImageFile(folder, name);
    } catch (e) {
      if (!thumbnail) throw e;
      buf = this.readImageFile(folder, sha + '.' + option.ext);
    }
    const checked = inspect(buf),
      ext = checked.ext;
    if (!thumbnail && checked.image !== sha) throw new Error('这张图片损坏了，请重新添加');
    return 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + buf.toString('base64');
  }
  *names(folder, strict = true) {
    const dir = fs.opendirSync(this.dir(folder));
    try {
      for (let count = 0, entry; (entry = dir.readSync()); count++) {
        if (count >= LIMITS.scan) {
          if (strict) throw new Error('设计稿文件太多，请先整理存档');
          return;
        }
        yield entry.name;
      }
    } finally {
      dir.closeSync();
    }
  }
  total(folder) {
    if (!fs.existsSync(this.dir(folder))) return 0;
    let bytes = 0;
    for (const name of this.names(folder)) {
      if (/^[a-f0-9]{64}(?:\.thumb)?\.(png|jpg|webp|gif)$/.test(name))
        bytes += fs.lstatSync(this.file(folder, name)).size;
    }
    return bytes;
  }
  event(state, event) {
    // Never discard an unpublished chat receipt to make space. A local failure remains visible and retryable.
    if (state.events.length >= LIMITS.events) state.events = state.events.filter((e) => !e.messageId || ['pending', 'running'].includes(e.turn));
    if (state.events.length >= LIMITS.events) throw new Error('还有设计意见没有同步到对话，请重开项目后再试');
    state.events.push(event);
  }
  mutate(folder, input, fn) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !matches(OP, input.op))
      throw new Error('操作编号不对，请重新打开后重试');
    const state = this.read(folder),
      prior = state.receipts.find((r) => r.op === input.op);
    if (prior) return { state, result: prior.result, repeated: true };
    const result = fn(state);
    state.receipts.push({ op: input.op, result });
    state.receipts = state.receipts.slice(-LIMITS.receipts);
    state.version++;
    this.publish(folder, state);
    return { state, result, repeated: false };
  }
  add(folder, input, buf, from = 'user') {
    return this.mutate(folder, input, (state) => {
      if (!matches(FROM, from)) throw new Error('设计稿来源不对');
      const info = inspect(buf);
      if (typeof input.name !== 'undefined' && (typeof input.name !== 'string' || input.name.length > LIMITS.name))
        throw new Error('设计名最多 80 个字');
      let design = input.id ? state.designs.find((d) => d.id === input.id) : null;
      if (input.id && !design) throw new Error('找不到这份设计，请刷新后重试');
      if (!design) {
        if (state.designs.length >= LIMITS.designs) throw new Error('一个项目最多保存 40 份设计');
        design = {
          id: uid('d-'),
          name: clean(input.name, LIMITS.name) || '新设计',
          createdAt: this.now(),
          versions: [],
        };
        state.designs.push(design);
      }
      let version;
      if (input.n !== undefined) {
        if (!positive(input.n)) throw new Error('版本号不对');
        version = design.versions.find((v) => v.n === input.n);
        if (!version) throw new Error('找不到这个版本');
        if (design.chosen?.n === version.n) throw new Error('这一版已经选定，请加一个新版本');
      } else {
        if (design.versions.length >= LIMITS.versions) throw new Error('这份设计已有 100 版，请另建一份设计');
        version = {
          n: (design.versions.at(-1)?.n || 0) + 1,
          at: this.now(),
          note: clean(input.note, 500),
          from,
          options: [],
        };
        design.versions.push(version);
      }
      if (version.options.length >= LIMITS.options) throw new Error('一版最多 8 个方案');
      const same = version.options.find((o) => o.image === info.image);
      if (same) return { id: design.id, n: version.n, key: same.key };
      if (!this.nativeImage) throw new Error('暂时无法处理图片，请重启后再试');
      const image = this.nativeImage.createFromBuffer(buf);
      if (image.isEmpty()) throw new Error('这张图片打不开，请重新导出后再添加');
      const actual = image.getSize();
      if (
        (actual.width !== info.w || actual.height !== info.h) &&
        (actual.width !== info.h || actual.height !== info.w)
      )
        throw new Error('图片尺寸不一致，请重新导出');
      // JPEG orientation can turn the decoded image; store the displayed dimensions, after validating both axes.
      info.w = actual.width;
      info.h = actual.height;
      const scale = Math.min(1, 480 / info.w, 480 / info.h);
      const thumb = image
        .resize({
          width: Math.max(1, Math.round(info.w * scale)),
          height: Math.max(1, Math.round(info.h * scale)),
          quality: 'good',
        })
        .toPNG();
      if (!thumb.length || thumb.length > LIMITS.bytes) throw new Error('缩略图太大，请缩小原图');
      const original = this.file(folder, info.image + '.' + info.ext),
        small = this.file(folder, info.image + '.thumb.png');
      const extra = (fs.existsSync(original) ? 0 : buf.length) + (fs.existsSync(small) ? 0 : thumb.length);
      if (this.total(folder) + extra > LIMITS.total) throw new Error('这个项目的设计稿已超过 256 MB，请换一个项目保存');
      fs.mkdirSync(this.dir(folder), { recursive: true, mode: 0o700 });
      for (const [file, bytes] of [
        [original, buf],
        [small, thumb],
      ]) {
        if (fs.existsSync(file)) {
          if (!this.readImageFile(folder, path.basename(file)).equals(bytes))
            throw new Error('存档图片不完整，请先恢复存档');
        } else {
          const temporary = safePath(file + '.tmp-' + crypto.randomBytes(8).toString('hex'));
          try {
            fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
            fs.renameSync(temporary, safePath(file));
          } finally {
            fs.rmSync(temporary, { force: true });
          }
        }
      }
      const key = String.fromCharCode(65 + version.options.length);
      version.options.push({ ...info, key, pins: [] });
      if (version.options.length > 1) design.choosing = version.n;
      const result = { id: design.id, n: version.n, key };
      this.event(state, {
        op: input.op,
        design: result,
        kind: 'design-version',
        from,
        text:
          design.name +
          ' v' +
          version.n +
          ' 来了' +
          (version.options.length > 1 ? '，' + version.options.length + ' 个方案等你挑' : ''),
      });
      return result;
    });
  }
  pin(folder, input, by = 'user') {
    return this.mutate(folder, input, (state) => {
      const r = ref(input),
        d = r && state.designs.find((d) => d.id === r.id),
        v = d?.versions.find((v) => v.n === r.n),
        o = v?.options.find((o) => o.key === r.key);
      if (!o) throw new Error('找不到这个方案，请刷新后重试');
      if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) throw new Error('图钉位置不对');
      const text = clean(input.text, LIMITS.text);
      if (!text || typeof input.text !== 'string' || input.text.length > LIMITS.text)
        throw new Error('意见请写 1 到 2000 个字');
      if (matches(MESSAGE, input.messageId)) {
        const previous = o.pins.find((p) => p.messageId === input.messageId && p.by === by);
        if (previous) return { ...r, pinId: previous.id };
      }
      if (o.pins.length >= LIMITS.pins) throw new Error('一张图最多钉 100 条意见');
      if (!matches(FROM, by)) throw new Error('意见来源不对');
      const pin = {
        id: uid('dp-'),
        x: Math.max(0, Math.min(1, input.x)),
        y: Math.max(0, Math.min(1, input.y)),
        by,
        text,
      };
      if (input.messageId !== undefined) {
        if (!matches(MESSAGE, input.messageId)) throw new Error('消息编号不对');
        pin.messageId = input.messageId;
      }
      o.pins.push(pin);
      const result = { ...r, pinId: pin.id };
      if (!pin.messageId)
        this.event(state, {
          op: input.op,
          design: result,
          kind: 'design-pin',
          ...(by === 'user' ? {turn: 'pending'} : {}),
          from: by,
          text: d.name + ' v' + v.n + ' ' + o.key + '：' + text,
        });
      return result;
    });
  }
  choose(folder, input) {
    return this.mutate(folder, input, (state) => {
      const r = ref(input),
        d = r && state.designs.find((d) => d.id === r.id),
        v = d?.versions.find((v) => v.n === r.n);
      if (!v?.options.some((o) => o.key === r.key)) throw new Error('找不到这个方案');
      if (d.chosen?.n === r.n) {
        if (d.chosen.key !== r.key) throw new Error('这版已经选定了另一个方案，请刷新看看');
        return r;
      }
      if (d.choosing !== r.n) throw new Error('这版目前不需要选择，请刷新看看');
      d.chosen = { n: r.n, key: r.key };
      delete d.choosing;
      this.event(state, {
        op: input.op,
        design: r,
        from: 'user',
        kind: 'design-choice',
        text: '已选 ' + d.name + ' v' + r.n + ' 的 ' + r.key + ' 方案',
      });
      return r;
    });
  }
  turn(folder, op, status) {
    if (!matches(OP, op) || !['running', 'done', 'failed'].includes(status)) throw new Error('意见状态不对');
    const state = this.read(folder), event = state.events.find(e => e.op === op);
    if (!event?.messageId || (status === 'running' ? event.turn !== 'pending' : event.turn !== 'running')) return false;
    event.turn = status;
    state.version++;
    this.publish(folder, state);
    return true;
  }
  link(folder, op, messageId) {
    if (!matches(OP, op) || !matches(MESSAGE, messageId)) return;
    const state = this.read(folder),
      event = state.events.find((e) => e.op === op);
    if (!event || event.messageId) return;
    event.messageId = messageId;
    const d = state.designs.find((d) => d.id === event.design.id),
      v = d?.versions.find((v) => v.n === event.design.n);
    if (event.design.pinId) {
      const pin = v?.options.flatMap((o) => o.pins).find((p) => p.id === event.design.pinId);
      if (pin) pin.messageId = messageId;
    } else if (event.kind === 'design-version' && v) v.messageId = messageId;
    state.version++;
    this.publish(folder, state);
  }
}
module.exports = { DesignArchive, LIMITS, inspect, dimensions, normalize, ref, safePath };
