'use strict';
// 过程回放的两个口子（2026-12-22）：story:read hands the page one request's story from the work ledger (who, when, how it went; no texts), and
// story:save writes the picture or film the page drew (renderer/request-scroll.js) where the person says. The page only sends bytes of a
// known kind; the place always comes from the system's own save dialog. flow:read is 流程统计 (flow-stats.js), one line under that picture.
const fs = require('node:fs');
const path = require('node:path');
const flowStats = require('./flow-stats');
const { writeStateJson } = require('./state-json');

const KINDS = {
  png: { name: '图片', title: '存长图', ok: b => b.readUInt32BE(0) === 0x89504e47 },
  mp4: { name: '视频', title: '存视频', ok: b => b.toString('latin1', 4, 8) === 'ftyp' },
  webm: { name: '视频', title: '存视频', ok: b => b.readUInt32BE(0) === 0x1a45dfa3 },
};
const MAX = 400 * 1024 * 1024;
const safeName = (title, otherwise) => String(title || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 40) || otherwise;
const fileName = title => safeName(title, '需求') + ' 过程回放';

function register({ handle, dialog, getWindow, call, folder, documents, stats = null, usage = null }) {
  handle('story:read', async request => {
    if (typeof request !== 'string' || !request) throw new Error('refused');
    return folder() ? call(folder(), 'work.story', { request }) : null;
  });
  handle('flow:read', async request => {
    if (typeof request !== 'string' || !request) throw new Error('refused');
    const at = folder();
    const found = at && stats ? stats.of(at, request, await call(at, 'work.flow_stats', { request })) : null;
    return found ? { ...found, words: flowStats.words(found), canExport: Boolean(stats.enabled && usage) } : null;
  });
  handle('flow:export', async request => {
    if (typeof request !== 'string' || !request) throw new Error('refused');
    const at = folder();
    if (!at || !stats?.enabled || !usage) return { saved: null };
    const report = stats.report(at, request, await call(at, 'work.flow_stats', { request }), usage);
    if (!report || folder() !== at) throw new Error('请打开已完成的需求再导出');
    stats.recordTrace?.(report);   // 顺带留一行脱敏轨迹（core/run-trace-sink.js），取消存盘也留
    const pick = await dialog.showSaveDialog(getWindow(), { title: '导出流程报告', buttonLabel: '存下',
      defaultPath: path.join(documents(), '流程报告.json'), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (pick.canceled || !pick.filePath) return { saved: null };
    writeStateJson(pick.filePath, report, 2);
    return { saved: path.basename(pick.filePath) };
  });
  handle('story:save', async (kind, data, title) => {
    const known = Object.hasOwn(KINDS, kind) ? KINDS[kind] : null;
    if (!known || !(data instanceof Uint8Array) || data.byteLength < 12 || data.byteLength > MAX) throw new Error('refused');
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (!known.ok(bytes)) throw new Error('refused');
    const pick = await dialog.showSaveDialog(getWindow(), { title: known.title, buttonLabel: '存下', defaultPath: path.join(documents(), fileName(title) + '.' + kind),
      filters: [{ name: known.name, extensions: [kind] }] });
    if (pick.canceled || !pick.filePath) return { saved: null };
    await fs.promises.writeFile(pick.filePath, bytes);
    return { saved: path.basename(pick.filePath) };
  });
}

module.exports = { register, fileName, safeName };
