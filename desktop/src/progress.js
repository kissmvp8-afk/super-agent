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

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return '不到 1 分钟';
  if (seconds < 3600) return Math.round(seconds / 60) + ' 分钟';
  return Math.floor(seconds / 3600) + ' 小时 ' + Math.round((seconds % 3600) / 60) + ' 分钟';
}

// How big the Antigravity download is, so the page can show a percentage. Antigravity's installer and `agy update` both read one small
// manifest from Google's updater service (platform, version and the address of the package); a HEAD request to that address gives the
// size. `fetchImpl` is fetch (the app passes Electron's, which uses the system's proxy settings). null whenever anything is missing:
// the page then shows a bar without a percentage.
const AGY_MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const AGY_PACKAGES = 'https://storage.googleapis.com/antigravity-public/';

// The newest Antigravity release for this computer: { version, url } from the manifest, or null (unsupported platform, offline, odd answer).
async function agyManifest(fetchImpl, { platform = process.platform, arch = process.arch, timeout = 8000 } = {}) {
  const os_ = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : null;
  const cpu = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : null;
  if (!os_ || !cpu) return null;
  try {
    const manifest = await fetchImpl(AGY_MANIFESTS + os_ + '_' + cpu + '.json', { signal: AbortSignal.timeout(timeout) });
    if (!manifest.ok) return null;
    const { version, url } = await manifest.json();
    if (typeof url !== 'string' || !url.startsWith(AGY_PACKAGES)) return null;   // only ever asks Google's own package store
    return { version: typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null, url };
  } catch { return null; }
}

async function agyTotalBytes(fetchImpl, options = {}) {
  const found = await agyManifest(fetchImpl, options);
  if (!found) return null;
  const timeout = options.timeout || 8000;
  try {
    const { url } = found;
    const head = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(timeout) });
    const length = Number(head.ok && head.headers.get('content-length'));
    return Number.isSafeInteger(length) && length > 1024 * 1024 ? length : null;
  } catch { return null; }
}

// Every `intervalMs`, calls onUpdate({ level, text, bytes, total, percent, speed, eta }) once a download is seen: level 'ok', 'slow'
// (a few hundred KB/s or less), 'stalled' (no new bytes for a while) or 'done' (the file is gone: moved into place). `total` is the
// size of the whole download when known (setTotal), else null. Returns { stop, tick, setTotal } (tick is for tests).
function watchDownload({ dirs = downloadDirs(), onUpdate, intervalMs = 3000, now = Date.now, fsImpl = fs, total = null } = {}) {
  let samples = [];
  let current = null;
  let lastGrowth = null;
  let lastSize = 0;
  let wholeSize = total;
  function tick() {
    const t = now();
    // A download already being followed stays followed while its file exists, even when it stops growing (that is the stall to report);
    // a new one has to be recent.
    let found = null;
    if (current) {
      try { const info = fsImpl.statSync(current); if (info.isFile()) found = { file: current, size: info.size, mtimeMs: info.mtimeMs }; } catch {
        // The file is gone: the installer has taken it (or the person cancelled). Only a download that was nearly all there is "done".
        if (wholeSize && lastSize >= wholeSize * 0.98) {
          onUpdate({ level: 'done', text: '下载完成，正在安装……', bytes: lastSize, total: wholeSize, percent: 100, speed: null, eta: null });
        }
        current = null;
        samples = [];
        return;
      }
    }
    if (!found) found = findDownload(dirs, t, fsImpl);
    if (!found) return;
    if (!current || found.file !== current) { current = found.file; samples = []; lastGrowth = t; }
    lastSize = found.size;
    const last = samples[samples.length - 1];
    if (!last || found.size > last.size) lastGrowth = t;
    samples.push({ t, size: found.size });
    samples = samples.filter(s => t - s.t <= WINDOW_MS * 2);
    const base = samples.find(s => t - s.t <= WINDOW_MS) || samples[0];
    const seconds = (t - base.t) / 1000;
    const speed = seconds >= 3 ? (found.size - base.size) / seconds : null;
    const whole = wholeSize && found.size <= wholeSize ? wholeSize : null;   // a file bigger than "the whole" is not what was measured
    const percent = whole ? Math.min(99, Math.floor((found.size / whole) * 100)) : null;
    const eta = whole && speed > 0 ? (whole - found.size) / speed : null;
    const sizeText = whole ? formatBytes(found.size) + ' / ' + formatBytes(whole) + '（' + percent + '%）' : formatBytes(found.size);
    const detail = { bytes: found.size, total: whole, percent, speed, eta };
    if (t - lastGrowth >= STALLED_MS) {
      onUpdate({ level: 'stalled', ...detail, text: '已下载 ' + sizeText + '，但 ' + Math.round((t - lastGrowth) / 1000) + ' 秒没有新数据了，可能卡住了。可以再等一会儿，或点“取消”后检查网络、代理再试。' });
    } else if (speed !== null && speed < SLOW_BYTES_PER_SECOND) {
      const left = formatEta(eta);
      onUpdate({ level: 'slow', ...detail, text: '已下载 ' + sizeText + '，速度约 ' + formatSpeed(speed) + (left ? '，还剩约 ' + left : '') +
        '，很慢。这条网络到下载服务器不太通畅，可以继续等，或点“取消”，设好代理或换个网络后再试。' });
    } else {
      const left = formatEta(eta);
      onUpdate({ level: 'ok', ...detail, text: '已下载 ' + sizeText + (speed !== null ? '，速度约 ' + formatSpeed(speed) : '') + (left ? '，还剩约 ' + left : '') + '。' });
    }
  }
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return { stop: () => clearInterval(timer), tick, setTotal: n => { wholeSize = Number.isSafeInteger(n) && n > 0 ? n : null; } };
}

module.exports = { watchDownload, findDownload, downloadDirs, formatBytes, formatSpeed, formatEta, agyManifest, agyTotalBytes, DOWNLOAD_NAME };
