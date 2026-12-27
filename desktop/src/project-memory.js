'use strict';
// MEMORY.md and its topics remain the only copies of the words. An id follows a line
// across compaction, so pinning and provenance also work with old, hand-edited indexes.
const crypto = require('node:crypto');
const { taskTerms, identifiers, matchingId } = require('./experience');
const { blockingKinds } = require('./redaction');

const MAX_MEMORY_LINES = 200;
const MAX_MEMORY_BYTES = 25 * 1024;
const MAX_TOPICS = 24;
const MAX_TOPIC_BYTES = 8 * 1024;
const MAX_PINS = 3;

// The preview and live prompts read the same budgets. Scientific work never
// backfills an unrelated recent decision when there is room left.
const science = { limit: 6, chars: 1000, recent: 0 };
const budgets = {
  worker: { limit: 8, chars: 1600, perLine: 320, recent: 2 },
  coordinator: { limit: 12, chars: 2400, recent: 4 },
  planning: { limit: 4, perLine: 175 },
  survey: science, research: science, paper: science,
};
const PIN_LENGTH = 160;
const POINTER = /^\s*[-*]?\s*\[归档主题:([^\]]+)\]/;
const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
// A successful change replaces the whole snapshot. Avoid serializing every topic
// again on unrelated reads of the project hub.
const revisions = new WeakMap();
function revision(folder, memory) {
  const last = revisions.get(memory);
  if (last?.folder === folder) return last.value;
  const value = hash(JSON.stringify([folder, memory]));
  revisions.set(memory, { folder, value });
  return value;
}
const clean = text => String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim();
const words = line => POINTER.test(line) || /^\s*#{1,6}\s/.test(line) ? '' : line.trim().replace(/^[-*]\s+/, '').trim();
const withoutPointers = text => text.split('\n').filter(line => !POINTER.test(line)).join('\n').trim();

function readTopics(topics, now) {
  return (Array.isArray(topics) ? topics : [])
    .filter(t => t && typeof t.id === 'string' && typeof t.title === 'string' && typeof t.content === 'string')
    .map(t => ({ id: clean(t.id).slice(0, 32), title: clean(t.title).slice(0, 80),
      content: withoutPointers(clean(t.content)), updatedAt: Number(t.updatedAt) || now() }))
    .filter(t => t.content);
}

// On a legacy file the original index may be larger than the current archive
// can hold. Leave it available for repair instead of failing to open every project.
function restore(raw) {
  const details = raw.details && typeof raw.details === 'object' ? raw.details : {};
  const index = clean(raw.index);
  const topics = readTopics(raw.topics, Date.now);
  if (index.split('\n').length > MAX_MEMORY_LINES || Buffer.byteLength(index) > MAX_MEMORY_BYTES) {
    try {
      const bounded = enforceMemoryBounds(index, topics, Date.now, pinnedWords(index, details));
      return { index: bounded.index, topics: bounded.topics, details };
    } catch { return { index, topics, details }; }
  }
  return { index, topics, details };
}

function pinnedWords(index, details) {
  return new Set(index.split('\n').map(words).filter(t => t && details[hash(t)]?.pinned));
}

function enforceMemoryBounds(index, topics, now = Date.now, pinned = new Set()) {
  const list = readTopics(topics, now);
  let text = clean(index).split('\n').filter(line => {
    const pointer = line.match(POINTER);
    return !pointer || list.some(t => t.id === pointer[1]);
  }).join('\n').trim();
  if (text.split('\n').length <= MAX_MEMORY_LINES && Buffer.byteLength(text) <= MAX_MEMORY_BYTES)
    return { index: text, topics: list, compacted: false, archivedTopic: null };

  // Reserve space for the pointer and all pins before choosing the newest whole lines.
  const lines = withoutPointers(text).split('\n');
  const keep = new Set();
  let bytes = 256;
  for (const [i, line] of lines.entries()) {
    if (pinned.has(words(line))) { keep.add(i); bytes += Buffer.byteLength(line) + 1; }
  }
  const target = Math.min(160, Math.max(20, Math.floor(lines.length * 0.6)));
  for (let i = lines.length - 1; i >= 0 && keep.size < target; i--) {
    if (keep.has(i)) continue;
    const n = Buffer.byteLength(lines[i]) + 1;
    if (bytes + n > MAX_MEMORY_BYTES) break;
    keep.add(i);
    bytes += n;
  }
  const at = now(), stamp = new Date(at).toISOString().slice(0, 10);
  let chunk = '';
  function archive() {
    if (!chunk.trim()) return;
    if (list.length >= MAX_TOPICS) throw new Error('归档已满，请先整理旧记忆。原有记录已保留。');
    list.unshift({ id: 't-' + crypto.randomBytes(4).toString('hex'), title: stamp + ' · ' + (chunk.trim().split('\n').length) + ' 行项目记忆',
      content: chunk.trim(), updatedAt: at });
    chunk = '';
  }
  for (const [i, line] of lines.entries()) {
    if (keep.has(i)) continue;
    if (Buffer.byteLength(line) > MAX_TOPIC_BYTES) throw new Error('有一行记忆超过 8 KB，请分成几行后保存。');
    if (Buffer.byteLength(chunk) + Buffer.byteLength(line) + 1 > MAX_TOPIC_BYTES) archive();
    chunk += line + '\n';
  }
  archive();
  const archivedTopic = list[0];
  const kept = lines.filter((_, i) => keep.has(i));
  if (archivedTopic) kept.unshift('- [归档主题:' + archivedTopic.id + '] ' + archivedTopic.title + '（按需读取）');
  text = kept.join('\n').trim();
  if (Buffer.byteLength(text) > MAX_MEMORY_BYTES || kept.length > MAX_MEMORY_LINES) throw new Error('置顶的记忆太长，请缩短或去掉重复行。');
  return { index: text, topics: list, compacted: true, archivedTopic };
}

// Most recent first. Multiple identical copies are one decision, even in an old archive.
function entries(memory, { forPrompt = false } = {}) {
  const rows = new Map();
  function read(body, archived) {
    if (forPrompt && body.includes('PRIVATE KEY-----') && blockingKinds(body).includes('私钥')) return;
    for (const line of body.split('\n').reverse()) {
      const text = words(line);
      if (!text || rows.has(text) || (forPrompt && blockingKinds(text).length)) continue;
      const id = hash(text), meta = memory.details?.[id];
      rows.set(text, { id, text, archived, pinned: meta?.pinned === true,
        source: typeof meta?.source === 'string' ? meta.source : 'legacy', at: Number(meta?.at) || null });
    }
  }
  read(memory.index, false);
  for (const topic of memory.topics) read(topic.content, true);
  return [...rows.values()];
}

function decision(value) {
  const text = clean(value).replace(/\n+/g, ' ');
  if (!text || POINTER.test(text)) throw new Error('请填写一条完整的记忆。');
  if (blockingKinds(text).length) throw new Error('这条记忆可能包含密钥或口令，请移除后再保存。');
  if (Buffer.byteLength('- ' + text) > MAX_TOPIC_BYTES) throw new Error('单条记忆最多 8 KB，请分成几条。');
  return text;
}

function change(memory, { index, addDecision, removeTopicId, action, id, text, source = 'manual' }, now) {
  let body = index === undefined ? memory.index : clean(index);
  let topics = memory.topics.filter(t => t.id !== removeTopicId);
  const details = { ...memory.details };
  const rows = entries(memory);
  let decided = null;
  if (index !== undefined) {
    if (body !== memory.index && blockingKinds(body).includes('私钥')) throw new Error('请移除私钥后再保存项目记忆。');
    const previous = new Set(rows.map(r => r.text));
    for (const line of body.split('\n')) {
      const next = words(line);
      if (next && !previous.has(next)) {
        decision(next);
        details[hash(next)] = { at: now(), source: 'manual' };
      }
    }
  }
  if (action) {
    const row = rows.find(r => r.id === id);
    if (!row) throw new Error('这条记忆已变动，请刷新。');
    if (action === 'pin' || action === 'unpin') {
      if (action === 'pin' && !row.pinned && rows.filter(r => r.pinned).length >= MAX_PINS) throw new Error('最多置顶 ' + MAX_PINS + ' 条，请先取消一条置顶。');
      if (action === 'pin' && row.text.length > PIN_LENGTH) throw new Error('请先把这条记忆缩短到 ' + PIN_LENGTH + ' 字以内再置顶。');
      details[id] = { ...details[id], pinned: action === 'pin' };
    }
    if (['edit', 'forget', 'restore'].includes(action) || (action === 'pin' && row.archived)) {
      const remove = value => value.split('\n').filter(line => words(line) !== row.text).join('\n').trim();
      body = remove(body);
      topics = topics.map(t => {
        const content = remove(t.content);
        if (content === t.content) return t;
        // Old automatic titles and pointers quoted the first decision verbatim.
        body = body.split('\n').filter(line => line.match(POINTER)?.[1] !== t.id).join('\n');
        return { ...t, title: '历史项目记忆', content };
      }).filter(t => t.content);
      if (action !== 'forget') {
        const next = action === 'edit' ? decision(text) : row.text;
        if (rows.some(r => r.id !== id && r.text === next)) throw new Error('已有相同的记忆。');
        if (details[id]?.pinned && next.length > PIN_LENGTH) throw new Error('置顶记忆最多 ' + PIN_LENGTH + ' 字。');
        body += '\n- ' + next;
        if (action === 'edit') {
          details[hash(next)] = { pinned: row.pinned, at: now(), source: 'edit' };
          decided = next;
        }
      }
    } else if (!['pin', 'unpin'].includes(action)) throw new Error('不支持的记忆操作。');
  } else if (typeof addDecision === 'string') {
    const next = decision(addDecision);
    const existing = rows.find(r => r.text === next);
    if (existing?.archived) return change(memory, { action: 'restore', id: existing.id }, now);
    if (!existing) {
      body += '\n- ' + next;
      details[hash(next)] = { at: now(), source };
      decided = next;
    }
  }
  const bounded = enforceMemoryBounds(body, topics, now, pinnedWords(body, details));
  const result = { index: bounded.index, topics: bounded.topics, details: {} };
  for (const row of entries(result)) {
    if (details[row.id]) result.details[row.id] = details[row.id];
  }
  return { memory: result, decided, compacted: bounded.compacted, archivedTopic: bounded.archivedTopic };
}

// Use the same bilingual terms as verified lessons. Score individual lines, never
// entire topic files: the matching sentence may be at the very end of an archive.
// Cache only prompt-safe rows. Every successful edit, restore or deletion
// replaces the memory snapshot, so no project or subsequent version shares it.
const indexes = new WeakMap();
function searchable(memory) {
  if (!indexes.has(memory)) {
    const rows = entries(memory, { forPrompt: true });
    for (const row of rows) row.lower = row.text.toLowerCase();
    indexes.set(memory, rows);
  }
  return indexes.get(memory);
}

function matcher(query) {
  const q = String(query || '').trim().toLowerCase().slice(0, 3000);
  const terms = taskTerms(q), wanted = identifiers(q);
  const digits = /^\d+$/.test(q) ? new RegExp('(?<!\\d)' + q + '(?!\\d)') : null;
  const neutral = { score: 0, hit: '' };
  const needles = terms.size <= 16 ? [...terms] : null;
  return row => {
    if (!q) return neutral;
    const { text, lower } = row;
    const id = wanted.size ? matchingId(wanted, row.ids ??= identifiers(text)) : '';
    if (!row.pinned && id === null) return null;
    if (digits ? digits.test(lower) : q.length >= 2 && terms.size && lower.includes(q)) return { score: 10000, hit: q };
    // A short query usually eliminates most lines without tokenizing them.
    if (!wanted.size && needles && !needles.some(term => lower.includes(term))) return neutral;
    let score = id ? 5 : 0, hit = id || '';
    const tokens = row.terms ??= taskTerms(text);
    const [smaller, larger] = terms.size < tokens.size ? [terms, tokens] : [tokens, terms];
    for (const term of smaller) {
      if (!larger.has(term)) continue;
      if (term.length > hit.length) hit = term;
      score += /^[a-z0-9]/.test(term) ? 3 : 1;
    }
    // Common words alone do not make an archived decision relevant to a
    // more specific question. A literal query for the word still matches.
    if (score === 1 && terms.size > 1 && /^(实验|数据|记录|项目|任务|报告)$/.test(hit)) return neutral;
    // Chinese bigrams measure overlap, but a whole phrase explains the match
    // better than its first two characters and centres long excerpts correctly.
    if (score >= 2 && hit.length < 12) {
      for (const [run] of text.matchAll(/[\u4e00-\u9fff]{3,}/g)) {
        for (let i = 0; i + hit.length < run.length && hit.length < 12; i++) {
          for (let n = hit.length + 1; n <= Math.min(12, run.length - i); n++) {
            const phrase = run.slice(i, i + n);
            if (!q.includes(phrase)) break;
            hit = phrase;
          }
        }
      }
    }
    return { score, hit };
  };
}

function matchTopics(topics, query, limit = 2) {
  const match = matcher(query);
  return (Array.isArray(topics) ? topics : []).map(topic => {
    const text = topic.title + '\n' + topic.content;
    return { topic, ...match({ text, lower: text.toLowerCase() }) };
  })
    .filter(t => t.score).sort((a, b) => b.score - a.score || b.topic.updatedAt - a.topic.updatedAt)
    .slice(0, limit).map(t => t.topic);
}

function excerpt(text, hit, limit) {
  if (text.length <= limit) return text;
  const start = Math.max(0, Math.min(text.length - limit + 2, text.toLowerCase().indexOf(hit) - Math.floor(limit / 3)));
  const end = start + limit - 2;
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

function recall(memory, query, options = {}) {
  let { limit, chars, perLine, recent } = { ...budgets.worker, ...options };
  if (!memory) return [];
  const match = matcher(query);
  const ranked = [];
  let fallback = recent;
  for (const row of searchable(memory)) {
    const result = match(row);
    if (!result || (!row.pinned && !result.score && (row.archived || fallback-- <= 0))) continue;
    ranked.push({ row, ...result });
  }
  ranked.sort((a, b) => b.row.pinned - a.row.pinned || b.score - a.score);
  const selected = [];
  for (const { row, hit } of ranked) {
    if (selected.length >= limit || chars < 20) break;
    const text = excerpt(row.text, hit, Math.min(chars, perLine));
    chars -= text.length;
    selected.push({ id: row.id, text, pinned: row.pinned, archived: row.archived, reason: row.pinned ? '置顶' : hit ? '命中「' + hit.slice(0, 24) + '」' : '最近记录' });
  }
  return selected;
}

module.exports = { budgets, excerpt, MAX_MEMORY_LINES, MAX_MEMORY_BYTES, MAX_PINS, PIN_LENGTH,
  enforceMemoryBounds, matchTopics, revision, entries, restore, change, recall };
