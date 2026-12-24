'use strict';
// 软件自带的 PDF 读取：一份 PDF 一个子进程（软件自己的 Node），从标准输入收文件，把文字用 JSON 写到标准输出。
// 放在子进程里，坏文件或特别大的论文卡住、撑爆内存时只丢这一份，不会拖住窗口。由 public-document.js 的 pdfText 调用。
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PAGES = 30;
const MAX_TEXT = 2 * 1024 * 1024;

async function extract(bytes) {
  let pdfjs, root;
  // pdf.js mentions the drawing canvas it does not find; only text is wanted here, and stdout carries nothing but the answer.
  console.log = console.info = console.warn = () => {};
  try {
    root = path.dirname(require.resolve('pdfjs-dist/package.json'));
    pdfjs = await import(pathToFileURL(path.join(root, 'legacy', 'build', 'pdf.min.mjs')).href);
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(root, 'legacy', 'build', 'pdf.worker.min.mjs')).href;
    await import(pdfjs.GlobalWorkerOptions.workerSrc);
  } catch (error) {
    return { error: 'tool', detail: String(error?.message || error).slice(0, 300) };
  }
  // pdf.js refuses a folder that does not end in "/", so Windows paths are written with forward slashes too.
  const folder = name => path.join(root, name).replaceAll(path.sep, '/') + '/';
  try {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      cMapUrl: folder('cmaps'),   // Chinese, Japanese and Korean fonts
      cMapPacked: true,
      standardFontDataUrl: folder('standard_fonts'),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;
    let text = '';
    for (let n = 1; n <= Math.min(doc.numPages, PAGES) && text.length < MAX_TEXT; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      text += items.map(i => (i.str || '') + (i.hasEOL ? '\n' : '')).join('') + '\n\f';
      page.cleanup();
    }
    return { pages: doc.numPages, text: text.slice(0, MAX_TEXT) };
  } catch (error) {
    return { error: error?.name === 'PasswordException' ? 'locked' : 'broken', detail: String(error?.message || error).slice(0, 300) };
  }
}

if (require.main === module) {
  const chunks = [];
  process.stdin.on('data', c => chunks.push(c));
  process.stdin.on('end', async () => {
    const out = await extract(Buffer.concat(chunks));
    process.stdout.write(JSON.stringify(out), () => process.exit(0));
  });
}
module.exports = { extract };
