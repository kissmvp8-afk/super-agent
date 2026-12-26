'use strict';

const { createHash } = require('node:crypto');
const { lessonText } = require('./redaction');

// n is room, not a target: a design, a step or a finding is read by the next AI, which needs all of it. Labels pass their own n.
const words = (s, n = 8000) => (typeof s === 'string' ? [...lessonText(s, n * 2)].slice(0, n).join('').trim() : '');
const keyOK = (k) =>
  typeof k === 'string' &&
  /^[A-Za-z][\w.]{0,79}$/.test(k) &&
  !/secret|password|passwd|token|private|auth|credential|api.?key/i.test(k);
const sharedKeys = (value) => [...new Set((Array.isArray(value) ? value : []).filter(keyOK))].slice(0, 24);
function directions(list) {
  if (!Array.isArray(list) || !list.length || list.length > 12) throw Error('请选择一到十二个研究方向');
  const rows = list.map((raw, index) => {
    const direction = words(raw?.direction, 12);
    if (!direction) throw Error('请给每个研究方向起名');
    const key = typeof raw.key === 'string' && /^[\w-]{1,50}$/.test(raw.key) ? raw.key : 'direction-' + (index + 1);
    return {
      key,
      direction,
      goal: words(raw.goal) || direction,
      shared: sharedKeys(raw.shared),
      affects: (Array.isArray(raw.affects) ? raw.affects : [])
        .slice(0, 12)
        .map((a) => ({ room: words(a.room, 80), why: words(a.why) }))
        .filter((a) => a.room && a.why),
    };
  });
  if (new Set(rows.map((row) => row.direction)).size !== rows.length) throw Error('方向重名，请合并或改名');
  if (new Set(rows.map((r) => r.key)).size !== rows.length) throw Error('研究方向的编号重复');
  for (const row of rows)
    row.affects = row.affects.map((a) => ({ ...a, room: rows.find((r) => r.direction === a.room)?.key || a.room }));
  return rows;
}
function metadata(floor, id, source) {
  const current = floor.roomMeta?.[id] || {};
  const shared = sharedKeys(source.shared ?? current.shared);
  if (source.affects != null && !Array.isArray(source.affects)) throw Error('请给每个受影响的方向写一句理由');
  const affects = (source.affects ?? current.affects ?? [])
    .filter((a) => a && floor.requests.includes(a.room) && a.room !== id && words(a.why))
    .map((a) => ({ room: a.room, why: words(a.why) }));
  return { direction: words(source.direction || current.direction, 12), shared, affects };
}
function inbox(f, id) {
  return (f.talk || []).filter((m) =>
    m.to !== id ? m.to === 'all' && m.from !== id && !m.seen?.includes(id) : !m.handled,
  );
}
function talkView(m) {
  const { id, n, from, to, kind, text, round, reply_to, at, handled } = m;
  return { id, n, from, to, kind, text, round, reply_to, at, handled };
}
function send(f, from, to, round, kind, text, extra = {}) {
  if (!f.requests.includes(from) || from === to || (to !== 'all' && !f.requests.includes(to))) return;
  text = words(text);
  if (!text) return;
  const n = (f.talkNo = (f.talkNo || 0) + 1);
  const m = {
    id: f.id + '-msg-' + n,
    n,
    from,
    to,
    round,
    kind,
    text,
    at: Date.now(),
    reply_to: null,
    handled: false,
    ...extra,
  };
  (f.talk ??= []).push(m);
  return m;
}
function read(f, room, numbers) {
  for (const m of inbox(f, room)) {
    if (!numbers.includes(m.n)) continue;
    if (m.to === 'all') {
      (m.seen ??= []).push(room);
      m.handled = f.requests.every((id) => id === m.from || m.seen.includes(id));
    } else m.handled = true;
  }
}
function reportLetters(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, 3).flatMap((m) => {
    if (
      !m ||
      typeof m.to !== 'string' ||
      !/^[\w-]{1,120}$/.test(m.to) ||
      !['question', 'answer', 'heads-up', 'joint'].includes(m.kind) ||
      !words(m.text)
    )
      return [];
    return [
      {
        to: m.to,
        kind: m.kind,
        text: words(m.text),
        reply_to: Number.isSafeInteger(m.reply_to) && m.reply_to > 0 ? m.reply_to : null,
        ...(m.kind === 'answer' ? { agree: m.agree === true } : {}),
      },
    ];
  });
}
function letters(f, id, round, rows) {
  let participants = null;
  for (const raw of (Array.isArray(rows) ? rows : []).slice(0, 3)) {
    if (!raw || !['heads-up', 'question', 'answer', 'joint'].includes(raw.kind)) continue;
    const original = Number.isInteger(raw.reply_to) && f.talk?.find((m) => m.n === raw.reply_to);
    if (
      raw.reply_to != null &&
      (!original || !(original.to === id || original.to === 'all') || (raw.to && original.from !== raw.to))
    )
      continue;
    if (raw.kind === 'answer' && !original) continue;
    const to = original ? original.from : raw.to;
    const sent = f.talk?.filter((m) => m.author === 'ai' && m.round === round) || [];
    if (sent.filter((m) => m.from === id).length >= 3) break;
    const peers = to === 'all' ? f.requests.filter((r) => r !== id) : [to];
    if (
      peers.some(
        (p) =>
          sent.filter(
            (m) =>
              (m.from === id && (m.to === p || m.to === 'all')) || (m.from === p && (m.to === id || m.to === 'all')),
          ).length >= 4,
      )
    )
      continue;
    const msg = send(f, id, to, round, raw.kind, raw.text, { author: 'ai', reply_to: original?.n ?? null });
    if (msg && original) read(f, id, [original.n]);
    if (msg && original?.kind === 'joint' && raw.kind === 'answer' && raw.agree === true) participants = [to, id];
  }
  return participants;
}
function context(f, id) {
  if (!f || f.requests.length < 2) return '';
  const mail = inbox(f, id)
    .filter((m) => m.kind !== 'result')
    .slice(-12);
  const briefs = (f.talk || [])
    .filter((m) => m.kind === 'result' && m.to === id)
    .slice(-5)
    .reverse();
  return (
    '\n同层办公室：' +
    JSON.stringify(f.requests.map((room) => ({ room, direction: f.roomMeta?.[room]?.direction }))) +
    '\n别的办公室最近的结果：' +
    JSON.stringify(briefs.map(talkView)) +
    '\n收件箱：' +
    JSON.stringify(mail.map(talkView)) +
    '\n汇报可附 messages:[{to,kind:"question|answer|heads-up|joint",text,reply_to?,agree?}]。'
  );
}
// Only share scalar settings read from the old and new Git blobs. An ambiguous key stays unknown.
function scalar(source, key) {
  const lines = String(source).split(/\r?\n/);
  const escaped = key.replace(/\./g, '\\.');
  const re = new RegExp(
    '^\\s*["\\x27]?' +
      escaped +
      '["\\x27]?\\s*[:=]\\s*(true|false|null|-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?|["\\x27][\\w. -]{1,60}["\\x27])\\s*[,;]?\\s*(?:#.*)?$',
    'i',
  );
  const hits = lines.map((l) => l.match(re)?.[1]).filter((v) => v != null);
  if (hits.length !== 1) return undefined;
  const v = hits[0];
  if (/^['"]/.test(v)) return words(v.slice(1, -1), 60);
  try {
    return JSON.parse(v.toLowerCase());
  } catch {
    return undefined;
  }
}
async function differences(ws, before, after, keys) {
  if (!before || !keys?.length || before === after) return [];
  const diff = await ws.changesBetween(before, after),
    result = new Map();
  for (const file of diff.files
    .filter((f) => f.status !== 'D' && /\.(?:py|json|yaml|yml|toml|cfg)$/i.test(f.path))
    .slice(0, 50)) {
    const blobs = await Promise.all([before, after].map((rev) => ws.blob(rev, file.path).catch(() => Buffer.alloc(0))));
    if (blobs.some((b) => b.length > 256000)) continue;
    const pair = blobs.map((b) => b.toString('utf8'));
    const parsedJSON = file.path.endsWith('.json') ? pair.map((src) => { try { return JSON.parse(src); } catch { return undefined; } }) : null;
    for (const key of keys) {
      const [old, value] = pair.map((src, i) => {
        if (parsedJSON) {
          try {
            const v = key.split('.').reduce((o, k) => o?.[k], parsedJSON[i]);
            return typeof v === 'string'
              ? words(v, 60)
              : typeof v === 'number' || typeof v === 'boolean'
                ? v
                : undefined;
          } catch {
            return undefined;
          }
        }
        return scalar(src, key);
      });
      if (value !== undefined && old !== value)
        result.set(key, result.has(key) ? null : { key, old: old ?? null, value });
    }
  }
  return [...result.values()].filter(Boolean);
}
// Every scalar setting a round changed in its config files, not only the shared ones (2026-12-01 reviews: an office's own
// entropy_coef change reached the synthesis as nothing; actor.lr and critic.lr were one ambiguous "lr"; a private note's
// child came along). Each version of a file is read once into full dotted paths (actor.lr), a field whose own name looks private
// takes its whole subtree out, and a changed file whose public change could not be read is named in unreadable.
const sharedName = (path, shared) => shared.find((k) => path === k || path.endsWith('.' + k));
const PRIVATE = /secret|password|passwd|token|private|auth|credential|api.?key|note|comment|memo|备注|私有|私人|密码/i;
function scalarValue(raw) {
  const v = String(raw).trim().replace(/\s+#.*$/, '').replace(/,\s*$/, '');
  if (/^(true|false|null|none|True|False|None)$/.test(v)) return { true: true, True: true, false: false, False: false }[v] ?? null;
  if (/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v)) return Number(v);
  const q = v.match(/^["']([^"']{0,60})["']$/);
  if (q) return words(q[1], 60);
  return /^[\w.-]{1,60}$/.test(v) ? v : undefined;
}
// {values: Map(path -> value), dynamic: Set(path) whose value is computed (schedule(...), a call), hidden: private leaves seen}
function flatten(path, src) {
  const out = new Map(), dynamic = new Map();   // dynamic: path -> the expression, compared only, never passed on
  let hidden = 0;
  const put = (key, value, raw = '') => {
    if (key.split('.').some((k) => PRIVATE.test(k))) { hidden++; return; }
    // the same full name twice in one file (two Python classes without a recognised parent): neither value can be vouched for
    if (out.has(key) || dynamic.has(key)) {
      const before = dynamic.has(key) ? dynamic.get(key) : JSON.stringify(out.get(key));
      out.delete(key);
      dynamic.set(key, before + '|' + (value === undefined ? String(raw).trim() : JSON.stringify(value)));
      return;
    }
    if (value === undefined) { if (dynamic.size < 400) dynamic.set(key, String(raw).trim()); return; }
    if (out.size < 400) out.set(key, value);
  };
  if (/\.json$/i.test(path)) {
    const walk = (o, at) => {
      for (const [k, v] of Object.entries(o)) {
        const key = at ? at + '.' + k : k;
        if (PRIVATE.test(k)) { hidden++; continue; }
        if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key);
        else if (typeof v === 'number' || typeof v === 'boolean' || v === null) put(key, v);
        else if (typeof v === 'string') put(key, words(v, 60));
      }
    };
    try { const o = JSON.parse(src); if (o && typeof o === 'object' && !Array.isArray(o)) walk(o, ''); } catch { /* unreadable */ }
    return { values: out, dynamic, hidden };
  }
  const stack = [];   // [{indent, key, item?}]
  const items = new Map();   // parent path -> list items seen, so each YAML list item gets its own index (experiments.0.lr)
  const py = /\.py$/i.test(path), sections = /\.(?:toml|ini|cfg)$/i.test(path);
  let section = '', skip = -1;   // skip: indent of a line that could not be read; the lines nested under it are not attributed
  let fn = null;   // a Python function: {indent, owner (its class path, or null)}; only self.x = ... in a method is read, as to check
  let quote = null;   // inside a multi-line string (""" or ''' in Python and TOML): text, never settings
  const pop = (indent) => { while (stack.length && stack.at(-1).indent >= indent) stack.pop(); };
  for (let line of src.split(/\r?\n/)) {
    if (quote) { if ((line.split(quote).length - 1) % 2) quote = null; continue; }
    const opens = (py || sections) && ['"""', "'''"].find((q) => (line.split(q).length - 1) % 2);
    if (!line.trim() || /^\s*(#|\/\/|;)/.test(line)) continue;
    const at = line.match(/^\s*/)[0].length;
    if (fn && at > fn.indent) {
      if (opens) quote = opens;
      const self = fn.owner && line.match(/^\s*self\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,5})\s*(?::[^=]*)?=(?!=)(.*)$/);
      // set when the object is built (__post_init__): a real value, but one the app cannot vouch for without running it
      if (self) put(fn.owner + '.' + self[1], undefined, self[2].replace(/(^|\s)#.*$/, '').trim());
      continue;
    }
    fn = null;
    if (opens) { quote = opens; continue; }   // notes = """ ... : the whole string is text
    if (skip >= 0 && at > skip) continue;
    skip = -1;
    // [section] and [[table]] in TOML/INI, a trailing comment allowed ([private_notes] # 实验员随记); in YAML [a] is a list
    const head = sections && line.match(/^\s*\[\[?\s*([^\]\s]{1,80})\s*\]\]?\s*(?:[#;].*)?$/);
    if (head) { section = head[1]; stack.length = 0; continue; }
    // a Python class is a parent too (class ActorConfig: learning_rate = ...)
    const cls = py && line.match(/^(\s*)class\s+([A-Za-z_]\w{0,79})\b.*:\s*(?:#.*)?$/);
    if (cls) {
      pop(cls[1].length);
      stack.push({ indent: cls[1].length, key: cls[2] });
      continue;
    }
    // a function (or a control block) is its own scope: it ends the class above it, and its locals are nobody's setting
    if (py && /^\s*(?:async\s+def|def)\b/.test(line)) {
      pop(at);
      const owner = stack.length ? stack.map((x) => x.key).join('.') : null;
      fn = { indent: at, owner: owner && !owner.split('.').some((k) => PRIVATE.test(k)) ? owner : null };
      continue;
    }
    if (py && /^\s*(?:if|elif|else|for|while|with|try|except|finally)\b/.test(line)) { pop(at); skip = at; continue; }
    // a YAML list item: its fields are children of their own item (experiments.0.private_notes), never of the list's parent
    const dash = !py && line.match(/^(\s*)-(?:\s+|$)/);
    if (dash) {
      const d = dash[1].length;
      while (stack.length && (stack.at(-1).indent > d || (stack.at(-1).item && stack.at(-1).indent >= d))) stack.pop();
      const parent = [section, ...stack.map((x) => x.key)].filter(Boolean).join('.');
      const i = items.get(parent) || 0;
      items.set(parent, i + 1);
      stack.push({ indent: d, key: String(i), item: true });
      const rest = line.slice(dash[0].length);
      if (!rest.trim()) continue;
      // a field on the dash line (- name: x); anything else there (a scalar, a flow map) is not read, nor what is nested under it
      if (!/^["']?[^\s:=#"'\[\]{}(),]{1,80}["']?\s*:(?:\s|$)/.test(rest)) { skip = d; continue; }
      line = ' '.repeat(dash[0].length) + rest;
    }
    // any name, Chinese included (备注:), so that a private parent is recognised and its children are not read as a sibling's
    const m = line.match(/^(\s*)["']?([^\s:=#"'\[\]{}(),]{1,80})["']?\s*[:=](?![=])(.*)$/);
    if (!m) { pop(at); skip = at; continue; }
    const indent = m[1].length;
    let rest = m[3].replace(/(^|\s)#.*$/, '').trim();   // 备注:  # 私有 is still a parent
    // a Python annotation (lr: float = 0.01): the value is after the =
    if (py && /^[\w.\[\], ]+=(?!=)/.test(rest) && line.slice(m[1].length + m[2].length).trimStart().startsWith(':')) rest = rest.replace(/^[^=]+=/, '').trim();
    pop(indent);
    const key = [section, ...stack.map((x) => x.key), m[2]].filter(Boolean).join('.');
    // a YAML block of text (notes: | or >): every line under it is that text, whatever it looks like
    if (!py && /^[|>][-+0-9]*$/.test(rest)) { skip = indent; continue; }
    if (!rest || /^[{(\[]?$/.test(rest)) { stack.push({ indent, key: m[2] }); continue; }
    put(key, scalarValue(rest), rest);
  }
  return { values: out, dynamic, hidden };
}
// shared: names the roadmap declared shared; their changes are kept before the cap on ordinary ones applies.
async function configChanges(ws, before, after, shared = []) {
  if (!before || before === after) return { changes: [], unreadable: [], more: 0 };
  const diff = await ws.changesBetween(before, after);
  const changes = [], unreadable = [];
  let more = 0;
  for (const file of diff.files.filter((f) => f.status !== 'D' && /\.(?:py|json|yaml|yml|toml|cfg|ini)$/i.test(f.path)).slice(0, 50)) {
    const blobs = await Promise.all([before, after].map((rev) => ws.blob(rev, file.path).catch(() => Buffer.alloc(0))));
    if (blobs.some((b) => b.length > 256000)) { unreadable.push(words(file.path.split('/').pop(), 60)); continue; }
    const [old, now] = blobs.map((b) => flatten(file.path, b.toString('utf8')));
    let found = 0;
    for (const key of new Set([...old.values.keys(), ...now.values.keys(), ...old.dynamic.keys(), ...now.dynamic.keys()])) {
      const a = old.values.has(key) ? old.values.get(key) : undefined, b = now.values.has(key) ? now.values.get(key) : undefined;
      const computed = old.dynamic.has(key) || now.dynamic.has(key);
      if (!computed && a === b) continue;
      // computed both times: changed only when the expression changed (schedule(0.01) -> schedule(0.02))
      if (old.dynamic.has(key) && now.dynamic.has(key) && old.dynamic.get(key) === now.dynamic.get(key)) continue;
      found++;
      // a value computed at run time (lr = schedule(...)) is not a number the app can vouch for: kept, marked to check
      // file: shown (its name); fileId: the project-relative path, hashed, so two configs in different folders stay apart
      const row = { key, file: words(file.path.split('/').pop(), 80), fileId: createHash('sha256').update(file.path).digest('hex').slice(0, 12),
        old: a ?? null, value: b ?? null, ...(computed ? { unverified: true } : {}) };
      if (sharedName(key, shared) || changes.length < 40) changes.push(row);
      else more++;
    }
    const privateOnly = !found && old.hidden + now.hidden > 0;
    if (!found && !privateOnly && blobs[0].toString('utf8') !== blobs[1].toString('utf8')) unreadable.push(words(file.path.split('/').pop(), 60));
  }
  return { changes, unreadable, more };
}
// One reading for both kinds: a shared key (as the roadmap names it, actor.learning_rate or learning_rate) matches the full path
// that ends with it; it keeps its shared name for the offices' bookkeeping and the full path for the synthesis.
async function ownDifferences(ws, before, after, shared = []) {
  const { changes, unreadable, more } = await configChanges(ws, before, after, shared);
  const keys = [], own = [];
  for (const c of changes) {
    const name = sharedName(c.key, shared);
    if (name) keys.push({ ...c, key: name, path: c.key });
    else own.push(c);
  }
  return { keys, own: own.slice(0, 20), unreadable, more: more + Math.max(0, own.length - 20) };
}
function record(f, state, r, bestRound) {
  const id = state.request;
  if (f.requests.length < 2 || r.step !== 'decided' || r.imported || r.run?.ok !== true || f.published?.[id] >= r.n)
    return;
  (f.published ??= {})[id] = r.n;
  const meta = f.roomMeta?.[id] || {},
    changes = r.change?.keys || [];
  const primary = state.roadmap.thresholds[0],
    value = r.data.metrics[primary.key];
  const history = (f.samples ??= {});
  const previous = history[id]?.at(-1);
  const sample = { n: r.n, at: r.endedAt || Date.now(), metric: primary.key, value, changes };
  history[id] = [...(history[id] || []), sample].slice(-3);
  const result =
    '第 ' +
    r.n +
    ' 轮' +
    (bestRound === r.n ? '（本房最好）' : '') +
    ' · ' +
    words(JSON.stringify(r.data.metrics), 100) +
    '。' +
    words((r.conclusion?.text || '').split(/[。！？\n]/)[0], 90) +
    '。改动：' +
    words(JSON.stringify(changes), 140) +
    ' ' +
    words(r.change?.summary, 45);
  for (const peer of f.requests.filter((p) => p !== id)) {
    const other = f.roomMeta?.[peer];
    const common = (meta.shared || []).filter((k) => other?.shared?.includes(k));
    if (common.length || meta.affects?.some((a) => a.room === peer)) send(f, id, peer, r.n, 'result', result);
    for (const ch of changes.filter((c) => common.includes(c.key)))
      send(
        f,
        id,
        peer,
        r.n,
        'heads-up',
        '第 ' + r.n + ' 轮 ' + (ch.file ? ch.file + ' 的 ' : '') + (ch.path || ch.key) + ' 从 ' + JSON.stringify(ch.old) + ' 改为 ' + JSON.stringify(ch.value),
        { key: ch.key },
      );
    if (!other) continue;
    const a = history[peer]?.at(-1),
      changed = a?.changes.find((ch) => common.includes(ch.key));
    if (
      changed &&
      previous?.metric === primary.key &&
      previous.at < a.at &&
      a.at <= sample.at &&
      Number.isFinite(value) &&
      Number.isFinite(previous.value) &&
      Math.abs(value - previous.value) >=
        (state.pivotSettings?.improvement || 0.02) * (Math.abs(primary.target) || 1) &&
      !other.affects.some((row) => row.room === id)
    ) {
      other.affects.push({
        room: id,
        why:
          '第 ' +
          a.n +
          ' 轮 ' +
          other.direction +
          ' 改了 ' +
          changed.key +
          ' 后，' +
          meta.direction +
          ' 的 ' +
          primary.key +
          ' 从 ' +
          previous.value +
          ' 变为 ' +
          value +
          '（同期变化）',
      });
    }
  }
  const joint = letters(f, id, r.n, r.conclusion?.messages);
  if (joint) return { rooms: joint, why: '两间办公室同意一起安排实验' };
  for (const peer of f.requests.filter((p) => p !== id)) {
    const a = history[id].slice(-2),
      b = (history[peer] || []).slice(-2);
    if (a.length !== 2 || b.length !== 2 || a[1].n !== a[0].n + 1 || b[1].n !== b[0].n + 1) continue;
    for (const k of (meta.shared || []).filter((k) => f.roomMeta?.[peer]?.shared.includes(k))) {
      // the same full setting in all four changes, not two settings under one short shared name (actor/critic learning_rate)
      // and in the same file: actor.json and critic.json may each have optimizer.learning_rate, read by different trainings
      const where = (d) => (d.fileId || d.file || '') + ':' + (d.path || k);
      const paths = (row) => new Set(row.changes.filter((d) => d.key === k).map(where));
      const sign = (row, p) => {
        const d = row.changes.find((d) => d.key === k && where(d) === p);
        return Number.isFinite(d?.old) && Number.isFinite(d.value) ? Math.sign(d.value - d.old) : 0;
      };
      const common = [...paths(a[0])].filter((p) => [a[1], b[0], b[1]].every((row) => paths(row).has(p)));
      if (common.some((p) => a.every((s, i) => sign(s, p) && sign(s, p) === -sign(b[i], p))))
        return { rooms: [id, peer], why: '两个方向连续两轮反向调整 ' + k };
    }
  }
}
module.exports = {
  words,
  sharedKeys,
  directions,
  metadata,
  inbox,
  read,
  send,
  letters,
  reportLetters,
  talkView,
  context,
  differences,
  ownDifferences,
  configChanges,
  flatten,
  record,
};
