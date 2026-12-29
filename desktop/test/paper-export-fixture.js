'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inflateRawSync } = require('node:zlib');
const assert = require('node:assert/strict');
const paper = require('../src/paper');
const { crc32 } = require('../src/zip');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-paper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function unzip(file) {
  const bytes = fs.readFileSync(file), parts = new Map();
  let pos = 0;
  while (bytes.readUInt32LE(pos) === 0x04034b50) {
    const size = bytes.readUInt32LE(pos + 18), n = bytes.readUInt16LE(pos + 26);
    const name = bytes.subarray(pos + 30, pos + 30 + n).toString();
    const start = pos + 30 + n + bytes.readUInt16LE(pos + 28);
    const raw = bytes.subarray(start, start + size);
    const body = bytes.readUInt16LE(pos + 8) === 8 ? inflateRawSync(raw) : raw;
    assert.equal(crc32(body), bytes.readUInt32LE(pos + 14));
    assert.equal(parts.has(name), false);
    parts.set(name, body);
    pos = start + size;
  }
  assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
  return parts;
}
function manuscript(folder, figures = true) {
  const quote = '控制初速度后测制动距离，由 Alice Wang 记录';
  const section = (title, body) => ({ title, body, author: 'writer', reviewer: 'critic', review: '核对通过',
    reviewPass: true, sourceChecks: [{ id: 'S1', supported: true, evidence: quote }] });
  return { folder, request: 'writing-test', status: 'done', template: 'writing', goal: '制动研究',
    paper: { format: 'article', anonymous: true, authorNames: ['Alice Wang'], includeManifest: true,
      sections: [section('摘要', quote + ' [[S1]]'), section('实验', '{{F1}} [[S1]]')],
      references: { S1: { source: 'Test Source', meta: { title: 'Brake & Control', author: 'Alice Wang', year: '2023' } } },
      evidence: { sources: ['Test Source'], texts: { S1: quote }, facts: { F1: '制动距离实测为 0.91' }, factInfo: {},
        registers: [], attempts: [], executions: [],
        experiments: figures ? [{ name: 'Test', thresholds: [{ key: 'distance', label: 'A & B', op: '<=', target: 1, unit: 'm' }],
          rounds: [1.2, 0.91].map((distance, n) => ({ n, metrics: { distance }, curves: {} })) }] : [],
        barComparisons: figures ? [{ title: 'A & B', yLabel: 'Distance', bars: [{ label: 'A', value: 1.2 }, { label: 'B', value: 0.91 }] }] : [] } } };
}
async function build(root, s = manuscript(root)) {
  await approve(s);
  s.paper.bundle = await paper.build(root, s, async () => { throw Error('offline fixture'); });
  return s;
}
module.exports = { temp, unzip, manuscript, build };

// Exercise the real sign-off path with offline human decisions for delivery fixtures.
async function approve(s) {
  const work = require('../src/paper-work');
  const status = s.status, index = s.paper.index;
  try {
    for (;;) {
      try { await work.sealFinal({}, s); return; }
      catch (e) {
        const audit = s.paper.finalEval;
        if (!audit?.pending || !/逐项核对/.test(e.message)) throw e;
        s.status = 'waiting';
        work.confirmEvidence(s, { identity: audit.identity, sample: audit.pending, supported: true });
      }
    }
  } finally { s.status = status; s.paper.index = index; }
}
async function deliver(engine, s, signal, work = require('../src/paper-work')) {
  for (let i=0; i<8; i++) {
    try { return await work.advance(engine,s,signal); }
    catch (e) {
      if (!/逐项核对/.test(e.message)) throw e;
      await approve(s);
    }
  }
  throw Error('终评未完成');
}
module.exports.approve = approve;
module.exports.deliver = deliver;
