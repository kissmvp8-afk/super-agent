'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const paper = require('./paper');
const { paperTarget } = require('./target-digest');

// All derivative formats consume precisely the reviewed, redacted manuscript and its checked assets.
function reviewed(root, state, expected) {
  const p = state?.paper, bundle = p?.bundle;
  if (!p?.sections?.length || !p.evidence || !bundle?.files?.length || (state.status && state.status !== 'done'))
    throw Error('请等全部章节独立复核并生成论文后再导出');
  if (![state.request, bundle.revision].every(x => typeof x === 'string' && /^[\w-]{1,80}$/.test(x)))
    throw Error('论文编号或版本不对');
  if (p.anonymous && bundle.anonymousVersion !== 2) throw Error('请重新核对身份并生成匿名稿');
  const files = new Map(paper.checkStoredBundle(root, state).map(({ name, data }) => [name, data]));
  if (!files.has('paper.md')) throw Error('缺少核验过的论文正文');
  const targetDigest = paperTarget(files.get('paper.md'), files.get('evidence-manifest.json'));
  const dir = path.join(root, state.request, bundle.revision);
  if (expected && (expected.dir !== dir || expected.revision !== bundle.revision || expected.targetDigest !== targetDigest))
    throw Error('论文导出提案已失效，请重新核对正文和证据清单');
  return { files, dir, revision: bundle.revision, targetDigest };
}

function publish(dir, name, bytes) {
  const file = path.join(dir, name);
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  return { file, name };
}

function exportBibtex(root, state) {
  const { dir, revision, files } = reviewed(root, state);
  const bib = files.get('references.bib');
  if (!bib?.toString().trim()) throw Error('当前版本没有可导出的 BibTeX 引文');
  return publish(dir, 'zotero-' + revision + '.bib', bib);
}

// Runs in an isolated Chromium page. The input is loaded as an image, never as an HTML document.
async function renderImage(base64) {
  const image = new Image();
  image.src = 'data:image/svg+xml;base64,' + base64;
  await image.decode();
  const scale = Math.min(1800 / image.naturalWidth, 2400 / image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png').split(',')[1];
}

async function rasterizeSvg(bytes) {
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  let timer;
  try {
    const page = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">';
    const draw = async () => {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
      const png = await win.webContents.executeJavaScript('(' + renderImage + ')("' + bytes.toString('base64') + '")');
      return Buffer.from(png, 'base64');
    };
    return await Promise.race([draw(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('图像转换超时')), 15000);
    })]);
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}

async function pngFor(svg, draw = rasterizeSvg) {
  const text = svg.toString('utf8');
  if (!/<svg[\s>]/i.test(text) || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|animate\w*|set)\b|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?!#)|@import|url\(\s*["']?(?!#)/i.test(text))
    throw Error('请使用无脚本、无外部资源的静态 SVG 图像');
  const png = await draw(svg);
  if (!Buffer.isBuffer(png) || png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw Error('无法生成 PNG 兼容图');
  return png;
}

module.exports = { reviewed, publish, exportBibtex, pngFor };
