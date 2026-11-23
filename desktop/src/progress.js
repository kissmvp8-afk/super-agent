'use strict';
// What an install or update looks like from outside. A vendor's installer (Antigravity's `agy update`, its install.sh) downloads
// quietly, so a slow connection looks like a hang. While an install or update terminal is open, the app looks at the download file
// the installer is writing (a file that is growing in its usual folders), and tells the person how much has arrived, how fast, and
// when it is so slow or so still that they may want to cancel. It only reads file sizes; it never touches the files.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DOWNLOAD_NAME = /(\.new|\.part|\.partial|\.download|\.tmp|\.tar\.gz|\.tgz|\.zip)$/i;
const FRESH_MS = 60 * 1000;          // a file that has not changed for this long is not the download in progress
const WINDOW_MS = 15 * 1000;         // speed is measured over about this long
const SLOW_BYTES_PER_SECOND = 200 * 1024;
const STALLED_MS = 45 * 1000;        // no new bytes for this long

// Where the installers put a download in progress (Antigravity: ~/.local/bin/.new.tar.gz while updating,
// ~/.cache/antigravity/staging while installing).
function downloadDirs(home = os.homedir()) {
  return [path.join(home, '.local', 'bin'), path.join(home, '.cache', 'antigravity', 'staging'), path.join(home, '.cache', 'antigravity')];
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(0, Math.round(bytes / 1024)) + ' KB';
}

function formatSpeed(bytesPerSecond) {
  return bytesPerSecond >= 1024 * 1024 ? (bytesPerSecond / 1024 / 1024).toFixed(1) + ' MB/s' : Math.round(bytesPerSecond / 1024) + ' KB/s';
}

// The growing download file in these folders: the most recently changed file that looks like a download. null if there is none.
function findDownload(dirs, now, fsImpl = fs) {
  let best = null;
  for (const dir of dirs) {
    let names = [];
    try { names = fsImpl.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!DOWNLOAD_NAME.test(name)) continue;
      const file = path.join(dir, name);
      let info;
      try { info = fsImpl.statSync(file); } catch { continue; }
      if (!info.isFile() || now - info.mtimeMs > FRESH_MS) continue;
      if (!best || info.mtimeMs > best.mtimeMs) best = { file, size: info.size, mtimeMs: info.mtimeMs };
    }
  }
  return best;
}

// Every `intervalMs`, calls onUpdate({ level, text }) once a download is seen: level 'ok', 'slow' (a few hundred KB/s or less) or
// 'stalled' (no new bytes for a while). Returns { stop, tick } (tick is for tests).
function watchDownload({ dirs = downloadDirs(), onUpdate, intervalMs = 3000, now = Date.now, fsImpl = fs } = {}) {
  let samples = [];
  let current = null;
  let lastGrowth = null;
  function tick() {
    const t = now();
    // A download already being followed stays followed while its file exists, even when it stops growing (that is the stall to report);
    // a new one has to be recent.
    let found = null;
    if (current) { try { const info = fsImpl.statSync(current); if (info.isFile()) found = { file: current, size: info.size, mtimeMs: info.mtimeMs }; } catch { current = null; } }
    if (!found) found = findDownload(dirs, t, fsImpl);
    if (!found) return;
    if (!current || found.file !== current) { current = found.file; samples = []; lastGrowth = t; }
    const last = samples[samples.length - 1];
    if (!last || found.size > last.size) lastGrowth = t;
    samples.push({ t, size: found.size });
    samples = samples.filter(s => t - s.t <= WINDOW_MS * 2);
    const base = samples.find(s => t - s.t <= WINDOW_MS) || samples[0];
    const seconds = (t - base.t) / 1000;
    const speed = seconds >= 3 ? (found.size - base.size) / seconds : null;
    const size = formatBytes(found.size);
    if (t - lastGrowth >= STALLED_MS) {
      onUpdate({ level: 'stalled', text: '已下载 ' + size + '，但 ' + Math.round((t - lastGrowth) / 1000) + ' 秒没有新数据了，可能卡住了。可以再等一会儿，或点“取消”后检查网络、代理再试。' });
    } else if (speed !== null && speed < SLOW_BYTES_PER_SECOND) {
      onUpdate({ level: 'slow', text: '已下载 ' + size + '，速度约 ' + formatSpeed(speed) + '，很慢。这条网络到下载服务器不太通畅，可以继续等，或点“取消”，设好代理或换个网络后再试。' });
    } else {
      onUpdate({ level: 'ok', text: '已下载 ' + size + (speed !== null ? '，速度约 ' + formatSpeed(speed) : '') + '。' });
    }
  }
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return { stop: () => clearInterval(timer), tick };
}

module.exports = { watchDownload, findDownload, downloadDirs, formatBytes, formatSpeed, DOWNLOAD_NAME };
