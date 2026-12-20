'use strict';
// Super Agent desktop self-update checker & SHA-256 verified downloader.
// Reads only this project's own public repository kissmvp8-afk/super-agent (its GitHub Releases, tags desktop-v<major>.<minor>.<patch>;
// since 2.0 the release workflow publishes there and the separate super-agent-releases repository is no longer used),
// obeys SUPER_AGENT_OFFLINE=1, caches results for 12 hours, and verifies every downloaded installer against its .sha256 file.
// On a Mac the release carries a .zip of Super Agent.app; once verified it is unpacked with ditto and the .app is shown in Finder.

const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const RELEASES_OWNER = 'kissmvp8-afk';
const RELEASES_REPO = 'super-agent';
const API_URL = `https://api.github.com/repos/${RELEASES_OWNER}/${RELEASES_REPO}/releases?per_page=15`;
const RELEASE_PAGE_URL = `https://github.com/${RELEASES_OWNER}/${RELEASES_REPO}/releases`;
const DOWNLOAD_PREFIX = `https://github.com/${RELEASES_OWNER}/${RELEASES_REPO}/releases/download/`;
const TAG_RE = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const CHECK_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10 * 1000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

function parseSemver(raw) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(raw || '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 3; i++) {
    if (va[i] > vb[i]) return 1;
    if (va[i] < vb[i]) return -1;
  }
  return 0;
}

function safeAssetName(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 120 || /[\\/\0:]|\.\./.test(s)) return null;
  return s;
}

function allowedDownloadUrl(url) {
  return typeof url === 'string' && url.startsWith(DOWNLOAD_PREFIX);
}

function pickAssetForPlatform(assets, { platform = process.platform, arch = process.arch } = {}) {
  if (!Array.isArray(assets) || !assets.length) return null;
  const valid = assets
    .map(a => ({
      name: safeAssetName(a?.name),
      url: String(a?.browser_download_url || ''),
      size: Number(a?.size) || 0,
    }))
    .filter(a => a.name && allowedDownloadUrl(a.url));

  const findSha = targetName => {
    const shaAsset = valid.find(a => a.name === targetName + '.sha256');
    return shaAsset ? shaAsset.url : null;
  };

  if (platform === 'win32') {
    const exe = valid.find(a => /^SuperAgent-Setup-.*\.exe$/i.test(a.name))
      || valid.find(a => a.name.toLowerCase().endsWith('.exe'));
    if (!exe) return null;
    return { name: exe.name, url: exe.url, size: exe.size, sha256Url: findSha(exe.name) };
  }

  if (platform === 'darwin') {
    // build/build-mac.sh ships SuperAgent-<v>-mac-<arch>.zip (the .app zipped with ditto); a .dmg is still taken if a release has one.
    const lower = a => a.name.toLowerCase();
    const ofType = ext => a => lower(a).endsWith(ext) && (ext === '.dmg' || /mac|darwin|universal/.test(lower(a)));
    const archFree = a => !/-(arm64|x64)\.(zip|dmg)$/i.test(a.name);
    let pkg = null;
    for (const ext of ['.zip', '.dmg']) {
      const mine = valid.filter(ofType(ext));
      pkg = mine.find(a => lower(a).endsWith(`-${arch}${ext}`.toLowerCase()))
        || mine.find(a => lower(a).includes('universal'))
        || mine.find(archFree);
      if (pkg) break;
    }
    if (!pkg) return null;
    return { name: pkg.name, url: pkg.url, size: pkg.size, sha256Url: findSha(pkg.name) };
  }

  return null;
}

function parseSha256File(text, expectedName = '') {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = /^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$/.exec(line);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const filePart = m[2] ? path.basename(m[2].trim()) : '';
    if (!expectedName || !filePart || filePart === expectedName) return hash;
  }
  return null;
}

function summarizeNotes(body, limit = 480) {
  const cleaned = String(body || '')
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > limit ? cleaned.slice(0, limit).trimEnd() + '…' : cleaned;
}

function pickLatestDesktopRelease(releases) {
  if (!Array.isArray(releases)) return null;
  let best = null;
  for (const r of releases) {
    if (!r || r.draft) continue;
    const m = TAG_RE.exec(String(r.tag_name || '').trim());
    if (!m) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    if (!best || compareSemver(version, best.version) > 0) {
      best = {
        version,
        tag: r.tag_name,
        htmlUrl: typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${RELEASES_OWNER}/${RELEASES_REPO}/`)
          ? r.html_url
          : RELEASE_PAGE_URL,
        publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
        notes: summarizeNotes(r.body),
        assets: Array.isArray(r.assets) ? r.assets : [],
      };
    }
  }
  return best;
}

class AppUpdater {
  constructor({
    currentVersion = '0.0.0',
    cacheFile = null,
    fetcher = globalThis.fetch,
    offline = () => process.env.SUPER_AGENT_OFFLINE === '1',
    platform = process.platform,
    arch = process.arch,
    now = Date.now,
    unpack = unpackWithDitto,
  } = {}) {
    this.currentVersion = String(currentVersion || '0.0.0');
    this.cacheFile = cacheFile;
    this.fetcher = fetcher;
    this.offline = offline;
    this.platform = platform;
    this.arch = arch;
    this.now = now;
    this.unpack = unpack;
    this.cached = this._loadCache();
  }

  _loadCache() {
    if (!this.cacheFile) return null;
    try {
      if (!fs.existsSync(this.cacheFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parseSemver(parsed.latestVersion)) return null;
      return parsed;
    } catch { return null; }
  }

  _saveCache(data) {
    this.cached = data;
    if (!this.cacheFile) return;
    try { writeStateJson(this.cacheFile, data, 2); } catch {}
  }

  view() {
    const c = this.cached;
    const latestVersion = c?.latestVersion || null;
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, this.currentVersion) > 0);
    return {
      currentVersion: this.currentVersion,
      latestVersion,
      hasUpdate,
      tag: c?.tag || null,
      htmlUrl: c?.htmlUrl || RELEASE_PAGE_URL,
      publishedAt: c?.publishedAt || null,
      notes: hasUpdate ? (c?.notes || '') : '',
      assetName: hasUpdate && allowedDownloadUrl(c?.assetUrl) ? safeAssetName(c?.assetName) : null,
      canDownload: Boolean(hasUpdate && safeAssetName(c?.assetName) && allowedDownloadUrl(c?.assetUrl) && allowedDownloadUrl(c?.sha256Url)),
      checkedAt: c?.checkedAt || null,
    };
  }

  async check({ force = false } = {}) {
    if (this.offline()) return this.view();
    const ts = this.now();
    if (!force && this.cached?.checkedAt && ts - this.cached.checkedAt < CHECK_TTL_MS) {
      return this.view();
    }
    const res = await this.fetcher(API_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Super-Agent-Desktop' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res || !res.ok) throw new Error('暂时无法连接版本发布页，请稍后重试');
    const releases = await res.json();
    const best = pickLatestDesktopRelease(releases);
    if (!best) {
      this._saveCache({ checkedAt: ts, latestVersion: this.currentVersion, tag: null, htmlUrl: RELEASE_PAGE_URL, notes: '' });
      return this.view();
    }
    const asset = pickAssetForPlatform(best.assets, { platform: this.platform, arch: this.arch });
    this._saveCache({
      checkedAt: ts,
      latestVersion: best.version,
      tag: best.tag,
      htmlUrl: best.htmlUrl,
      publishedAt: best.publishedAt,
      notes: best.notes,
      assetName: asset?.name || null,
      assetUrl: asset?.url || null,
      sha256Url: asset?.sha256Url || null,
    });
    return this.view();
  }

  async downloadInstaller(destDir) {
    if (this.offline()) throw new Error('当前处于离线模式，无法下载更新');
    const c = this.cached;
    const view = this.view();
    if (!view.hasUpdate || !view.canDownload || !c) {
      throw new Error('当前平台暂无可直接校验下载的安装包，请前往发布页查看');
    }
    const name = safeAssetName(c.assetName);
    if (!name || !allowedDownloadUrl(c.assetUrl) || !allowedDownloadUrl(c.sha256Url)) {
      throw new Error('更新安装包地址未通过安全检查');
    }

    const shaRes = await this.fetcher(c.sha256Url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!shaRes || !shaRes.ok) throw new Error('无法读取安装包的 SHA-256 校验文件');
    const expectedHash = parseSha256File(await shaRes.text(), name);
    if (!expectedHash) throw new Error('安装包的 SHA-256 校验文件格式不正确');

    const binRes = await this.fetcher(c.assetUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!binRes || !binRes.ok) throw new Error('安装包下载未成功，请稍后重试');
    const bytes = Buffer.from(await binRes.arrayBuffer());
    const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');

    fs.mkdirSync(destDir, { recursive: true });
    const partPath = path.join(destDir, `${name}.${process.pid}.part`);
    const finalPath = path.join(destDir, name);
    if (actualHash !== expectedHash) {
      try { fs.rmSync(partPath, { force: true }); } catch {}
      throw new Error('安装包 SHA-256 校验未通过（可能下载不完整），已自动清理，请重试');
    }
    fs.writeFileSync(partPath, bytes);
    fs.renameSync(partPath, finalPath);
    const done = { ok: true, filePath: finalPath, file: name, sha256: actualHash };
    if (this.platform === 'darwin' && /\.zip$/i.test(name)) {
      const app = await this._unpackApp(finalPath, destDir, name.replace(/\.zip$/i, '')).catch(() => null);
      // a failed unpack still leaves the verified zip in Downloads: a double-click in Finder unpacks it
      if (app) return { ...done, filePath: app, file: path.basename(app), archive: finalPath, unpacked: true };
    }
    return done;
  }

  async _unpackApp(zipPath, destDir, base) {
    let dir = path.join(destDir, base);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(destDir, `${base} (${n})`);
    fs.mkdirSync(dir, { recursive: true });
    try {
      await this.unpack(zipPath, dir);
      const app = fs.readdirSync(dir).find(f => f.endsWith('.app') && fs.statSync(path.join(dir, f)).isDirectory());
      if (!app) throw new Error('压缩包里没有 .app');
      return path.join(dir, app);
    } catch (err) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      throw err;
    }
  }
}

// ditto keeps the .app's symlinks, permissions and resource forks, as Finder's own unpacking does.
function unpackWithDitto(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/ditto', ['-x', '-k', zipPath, destDir], { timeout: 5 * 60 * 1000 }, err => (err ? reject(err) : resolve()));
  });
}

function register({ updater, handle, send, shell, downloadsDir }) {
  handle('app-update:status', () => updater.view());
  handle('app-update:check', async force => {
    const v = await updater.check({ force: force === true });
    send?.('app-update:changed', v);
    return v;
  });
  handle('app-update:download', async () => {
    const dir = typeof downloadsDir === 'function' ? downloadsDir() : downloadsDir;
    const res = await updater.downloadInstaller(dir);
    try { shell?.showItemInFolder?.(res.filePath); } catch {}
    return res;
  });
  handle('app-update:open-release', async () => {
    await shell?.openExternal?.(RELEASE_PAGE_URL);
    return true;
  });
}

module.exports = {
  AppUpdater,
  register,
  parseSemver,
  compareSemver,
  pickAssetForPlatform,
  parseSha256File,
  pickLatestDesktopRelease,
  RELEASE_PAGE_URL,
};
