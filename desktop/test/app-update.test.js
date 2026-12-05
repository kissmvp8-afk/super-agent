'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  AppUpdater,
  register,
  compareSemver,
  pickAssetForPlatform,
  pickLatestDesktopRelease,
  parseSha256File,
  RELEASE_PAGE_URL,
} = require('../src/app-update');

const DL_BASE = 'https://github.com/kissmvp8-afk/super-agent-releases/releases/download/desktop-v0.6.0/';

test('app-update: compares semver and selects highest non-draft desktop-v* release while ignoring android tags', () => {
  assert.equal(compareSemver('0.6.0', '0.5.1'), 1);
  assert.equal(compareSemver('0.5.1', '0.5.1'), 0);
  assert.equal(compareSemver('0.5.1', '0.5.9'), -1);

  const best = pickLatestDesktopRelease([
    { tag_name: 'android-v0.9.0', draft: false, body: 'Android shell' },
    { tag_name: 'desktop-v0.7.0', draft: true, body: 'Unpublished draft' },
    { tag_name: 'desktop-v0.5.2', draft: false, body: 'Minor fix' },
    {
      tag_name: 'desktop-v0.6.0',
      draft: false,
      html_url: 'https://github.com/kissmvp8-afk/super-agent-releases/releases/tag/desktop-v0.6.0',
      body: '新增崩溃兜底与软件自更新',
      assets: [],
    },
  ]);
  assert.equal(best.version, '0.6.0');
  assert.equal(best.tag, 'desktop-v0.6.0');
});

test('app-update: matches platform/arch installer and rejects untrusted asset hosts', () => {
  const assets = [
    { name: 'SuperAgent-Setup-0.6.0.exe', browser_download_url: DL_BASE + 'SuperAgent-Setup-0.6.0.exe', size: 100 },
    { name: 'SuperAgent-Setup-0.6.0.exe.sha256', browser_download_url: DL_BASE + 'SuperAgent-Setup-0.6.0.exe.sha256', size: 80 },
    { name: 'SuperAgent-0.6.0-mac-arm64.dmg', browser_download_url: DL_BASE + 'SuperAgent-0.6.0-mac-arm64.dmg', size: 200 },
    { name: 'SuperAgent-0.6.0-mac-arm64.dmg.sha256', browser_download_url: DL_BASE + 'SuperAgent-0.6.0-mac-arm64.dmg.sha256', size: 80 },
    { name: 'SuperAgent-0.6.0-mac-x64.dmg', browser_download_url: 'https://evil.example.com/SuperAgent-0.6.0-mac-x64.dmg', size: 200 },
  ];

  const win = pickAssetForPlatform(assets, { platform: 'win32', arch: 'x64' });
  assert.equal(win.name, 'SuperAgent-Setup-0.6.0.exe');
  assert.equal(win.sha256Url, DL_BASE + 'SuperAgent-Setup-0.6.0.exe.sha256');

  const macArm = pickAssetForPlatform(assets, { platform: 'darwin', arch: 'arm64' });
  assert.equal(macArm.name, 'SuperAgent-0.6.0-mac-arm64.dmg');
  assert.equal(macArm.sha256Url, DL_BASE + 'SuperAgent-0.6.0-mac-arm64.dmg.sha256');

  // Untrusted x64 host was filtered out
  assert.equal(pickAssetForPlatform(assets, { platform: 'darwin', arch: 'x64' }), null);
  assert.equal(pickAssetForPlatform(assets, { platform: 'linux', arch: 'x64' }), null);
});

test('app-update: respects offline mode, caches for 12h, and verifies SHA-256 on download', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-app-upd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fakeBinary = Buffer.from('fake-dmg-installer-payload');
  const realHash = crypto.createHash('sha256').update(fakeBinary).digest('hex');
  assert.equal(parseSha256File(`${realHash}  SuperAgent-0.6.0-mac-arm64.dmg\n`, 'SuperAgent-0.6.0-mac-arm64.dmg'), realHash);

  let apiHits = 0;
  let serveCorrupt = false;
  let clock = 1_700_000_000_000;

  const fetcher = async url => {
    if (url.includes('/repos/kissmvp8-afk/super-agent-releases/releases')) {
      apiHits += 1;
      return {
        ok: true,
        json: async () => ([{
          tag_name: 'desktop-v0.6.0',
          draft: false,
          body: '更稳更快的新版本',
          assets: [
            { name: 'SuperAgent-0.6.0-mac-arm64.dmg', browser_download_url: DL_BASE + 'SuperAgent-0.6.0-mac-arm64.dmg' },
            { name: 'SuperAgent-0.6.0-mac-arm64.dmg.sha256', browser_download_url: DL_BASE + 'SuperAgent-0.6.0-mac-arm64.dmg.sha256' },
          ],
        }]),
      };
    }
    if (url.endsWith('.sha256')) {
      return { ok: true, text: async () => `${realHash}  SuperAgent-0.6.0-mac-arm64.dmg\n` };
    }
    if (url.endsWith('.dmg')) {
      const data = serveCorrupt ? Buffer.from('tampered-bytes') : fakeBinary;
      return { ok: true, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
    }
    throw new Error('unexpected url: ' + url);
  };

  const cacheFile = path.join(dir, 'app-update.json');
  let isOffline = true;
  const updater = new AppUpdater({
    currentVersion: '0.5.1',
    cacheFile,
    fetcher,
    offline: () => isOffline,
    platform: 'darwin',
    arch: 'arm64',
    now: () => clock,
  });

  // Offline check never hits network
  const vOffline = await updater.check({ force: true });
  assert.equal(apiHits, 0);
  assert.equal(vOffline.hasUpdate, false);

  // Online check fetches & caches
  isOffline = false;
  const v1 = await updater.check();
  assert.equal(apiHits, 1);
  assert.equal(v1.hasUpdate, true);
  assert.equal(v1.latestVersion, '0.6.0');
  assert.equal(v1.canDownload, true);

  // Second non-forced check within 12h uses cache
  clock += 60_000;
  await updater.check();
  assert.equal(apiHits, 1);

  // Tampered download is rejected and leaves no file behind
  const dlDir = path.join(dir, 'downloads');
  serveCorrupt = true;
  await assert.rejects(() => updater.downloadInstaller(dlDir), /SHA-256 校验未通过/);
  assert.equal(fs.existsSync(path.join(dlDir, 'SuperAgent-0.6.0-mac-arm64.dmg')), false);

  // Valid download verifies SHA-256 and writes installer
  serveCorrupt = false;
  const handlers = new Map();
  let openedExternal = null;
  let revealed = null;
  register({
    updater,
    handle: (ch, fn) => handlers.set(ch, fn),
    send: () => {},
    shell: {
      showItemInFolder: p => { revealed = p; },
      openExternal: u => { openedExternal = u; },
    },
    downloadsDir: () => dlDir,
  });
  const saved = await handlers.get('app-update:download')();
  assert.equal(saved.ok, true);
  assert.equal(saved.sha256, realHash);
  assert.equal(revealed, path.join(dlDir, 'SuperAgent-0.6.0-mac-arm64.dmg'));
  assert.deepEqual(fs.readFileSync(revealed), fakeBinary);

  await handlers.get('app-update:open-release')();
  assert.equal(openedExternal, RELEASE_PAGE_URL);

  // Once user upgrades to 0.6.0, existing cache immediately reports hasUpdate: false
  const upgraded = new AppUpdater({
    currentVersion: '0.6.0',
    cacheFile,
    fetcher,
    offline: () => true,
    platform: 'darwin',
    arch: 'arm64',
  });
  assert.equal(upgraded.view().hasUpdate, false);
});

test('app-update: on a Mac the zipped .app wins over a dmg, matches the chip, and never picks a Windows zip', () => {
  const a = n => ({ name: n, browser_download_url: DL_BASE + n, size: 1 });
  const assets = [
    a('SuperAgent-Setup-1.0.0.exe'), a('SuperAgent-1.0.0-win-x64.zip'),
    a('SuperAgent-1.0.0-mac-arm64.dmg'), a('SuperAgent-1.0.0-mac-arm64.dmg.sha256'),
    a('SuperAgent-1.0.0-mac-x64.zip'), a('SuperAgent-1.0.0-mac-x64.zip.sha256'),
    a('SuperAgent-1.0.0-mac-arm64.zip'), a('SuperAgent-1.0.0-mac-arm64.zip.sha256'),
  ];
  const arm = pickAssetForPlatform(assets, { platform: 'darwin', arch: 'arm64' });
  assert.equal(arm.name, 'SuperAgent-1.0.0-mac-arm64.zip');
  assert.equal(arm.sha256Url, DL_BASE + 'SuperAgent-1.0.0-mac-arm64.zip.sha256');
  assert.equal(pickAssetForPlatform(assets, { platform: 'darwin', arch: 'x64' }).name, 'SuperAgent-1.0.0-mac-x64.zip');
  // only the other chip's zip: fall back to this chip's dmg rather than a wrong-chip app
  const armOnlyDmg = assets.filter(x => !x.name.includes('mac-arm64.zip'));
  assert.equal(pickAssetForPlatform(armOnlyDmg, { platform: 'darwin', arch: 'arm64' }).name, 'SuperAgent-1.0.0-mac-arm64.dmg');
  assert.equal(pickAssetForPlatform([a('SuperAgent-1.0.0-win-x64.zip')], { platform: 'darwin', arch: 'arm64' }), null);
});

test('app-update: a verified Mac zip is unpacked and its .app is what gets shown; a failed unpack keeps the zip', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-app-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const name = 'SuperAgent-1.0.0-mac-arm64.zip';
  const payload = Buffer.from('fake-zip');
  const hash = crypto.createHash('sha256').update(payload).digest('hex');
  const fetcher = async url => {
    if (url.includes('/repos/')) {
      return { ok: true, json: async () => ([{ tag_name: 'desktop-v1.0.0', draft: false, body: '1.0', assets: [
        { name, browser_download_url: DL_BASE + name }, { name: name + '.sha256', browser_download_url: DL_BASE + name + '.sha256' },
      ] }]) };
    }
    if (url.endsWith('.sha256')) return { ok: true, text: async () => `${hash}  ${name}\n` };
    return { ok: true, arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) };
  };
  const unpacked = [];
  let failUnpack = false;
  const updater = new AppUpdater({
    currentVersion: '0.6.0', fetcher, offline: () => false, platform: 'darwin', arch: 'arm64',
    unpack: async (zip, dest) => {
      unpacked.push([zip, dest]);
      if (failUnpack) throw new Error('ditto failed');
      fs.mkdirSync(path.join(dest, 'Super Agent.app', 'Contents'), { recursive: true });
    },
  });
  assert.equal((await updater.check({ force: true })).canDownload, true);
  const dl = path.join(dir, 'dl');
  const res = await updater.downloadInstaller(dl);
  assert.equal(res.unpacked, true);
  assert.equal(res.file, 'Super Agent.app');
  assert.equal(res.filePath, path.join(dl, 'SuperAgent-1.0.0-mac-arm64', 'Super Agent.app'));
  assert.equal(res.archive, path.join(dl, name));
  assert.deepEqual(unpacked[0], [path.join(dl, name), path.join(dl, 'SuperAgent-1.0.0-mac-arm64')]);
  // a second download never unpacks over the first one
  const again = await updater.downloadInstaller(dl);
  assert.equal(again.filePath, path.join(dl, 'SuperAgent-1.0.0-mac-arm64 (2)', 'Super Agent.app'));
  failUnpack = true;
  const kept = await updater.downloadInstaller(dl);
  assert.equal(kept.unpacked, undefined);
  assert.equal(kept.filePath, path.join(dl, name));
  assert.deepEqual(fs.readFileSync(kept.filePath), payload);
  assert.equal(fs.existsSync(path.join(dl, 'SuperAgent-1.0.0-mac-arm64 (3)')), false);
});
