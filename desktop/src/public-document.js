'use strict';
const https = require('node:https');
const dns = require('node:dns').promises;
const path = require('node:path');
const { execFile } = require('node:child_process');
const MAX_PDF = 24 * 1024 * 1024;

// Keeps the beginning (abstract/intro/method) PLUS Experiments/Results and Limitations/Conclusion sections
// instead of blindly cutting off the second half of long papers.
function smartSliceDocument(rawText, limit = 18000) {
  const cleanText = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (cleanText.length <= limit) return cleanText;
  const headBudget = Math.floor(limit * 0.44);
  const expBudget = Math.floor(limit * 0.30);
  const tailBudget = limit - headBudget - expBudget;
  const head = cleanText.slice(0, headBudget);
  const rest = cleanText.slice(headBudget);
  const expMatch = rest.match(/(?:\b(?:experiments?|experimental\s+results?|results|evaluation|ablation|empirical\s+results?)\b|实验结果|消融实验|性能评估)/i);
  const limMatch = rest.match(/(?:\b(?:limitations?|discussion|failure\s+cases?|threats\s+to\s+validity|conclusions?|future\s+work)\b|局限性|失败案例|结论与展望)/i);
  const expSlice = expMatch ? rest.slice(expMatch.index, expMatch.index + expBudget) : rest.slice(0, expBudget);
  const limSlice = limMatch
    ? rest.slice(limMatch.index, limMatch.index + tailBudget)
    : cleanText.slice(-tailBudget);
  const parts = [head];
  if (expSlice && !head.includes(expSlice.slice(0, 60))) parts.push('\n[...实验与评测节选...]\n' + expSlice);
  if (limSlice && !expSlice.includes(limSlice.slice(0, 60))) parts.push('\n[...局限与结论节选...]\n' + limSlice);
  return parts.join('').slice(0, limit);
}

// Why a paper's own text was not read. error.unread and a note's `unread` carry the key; people see the words.
const UNREAD = Object.freeze({
  scan: '是扫描件，里面只有图片没有文字',
  locked: '有密码锁着',
  broken: '文件坏了，打不开',
  big: '太大，没在限定时间内读完',
  net: '网站没给出原文',
  tool: '没读成：软件自带的 PDF 读取组件坏了，重新安装软件就好',
});
const unreadError = (why, detail) => Object.assign(new Error('这份 PDF ' + UNREAD[why]), { unread: why, ...(detail ? { detail } : {}) });
// { scan: 2, net: 1 } -> 「2 篇是扫描件…，1 篇网站没给出原文」
const unreadCounts = notes => notes.reduce((n, x) => (Object.hasOwn(UNREAD, x?.unread || '') ? { ...n, [x.unread]: (n[x.unread] || 0) + 1 } : n), {});
const unreadWords = counts => Object.keys(UNREAD).filter(k => counts?.[k] > 0).map(k => counts[k] + ' 篇' + UNREAD[k]).join('；');

// The text of a PDF, read by the reader the app carries (pdf-reader.js) in a process of its own, a few at a time.
// '' means there is no text in it (a scan). An unreadable PDF rejects: it must not become a source of scientific measurements.
const READERS = 3, READ_MS = 45000;
let reading = 0;
const queue = [];
async function pdfText(bytes, limit = 18000) {
  if (bytes.length > MAX_PDF) throw unreadError('big');
  // A few bytes may come before the header, as every PDF viewer allows.
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw unreadError('broken');
  if (reading >= READERS) await new Promise(go => queue.push(go));
  else reading++;
  let out;
  try { out = await runReader(bytes); }
  finally { if (queue.length) queue.shift()(); else reading--; }
  if (out.error) throw unreadError(out.error, out.detail);
  return out.text.trim() ? smartSliceDocument(out.text, limit) : '';
}
function runReader(bytes) {
  return new Promise(resolve => {
    // In the app process.execPath is the app itself; ELECTRON_RUN_AS_NODE makes this copy plain Node.
    const child = execFile(process.execPath, [path.join(__dirname, 'pdf-reader.js')],
      { timeout: READ_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, NODE_OPTIONS: '', ELECTRON_RUN_AS_NODE: '1' } },
      (err, out) => {
        try { return resolve(JSON.parse(out)); } catch { /* it ended before answering */ }
        resolve({ error: err?.killed ? 'big' : typeof err?.code === 'string' ? 'tool' : 'broken', detail: String(err?.message || '').slice(0, 300) });
      });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}
function readOfficial(address, redirects = 0, full = false, signal) {
  signal?.throwIfAborted();
  const url = new URL(address);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^[a-z\d.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
    redirects > 3
  )
    throw new Error('请提供公开的 HTTPS 官方文档地址');
  const keys = [...url.searchParams.keys()];
  if (keys.some((k) => /password|passwd|token|signature|secret|api.?key|credential/i.test(k)))
    throw new Error('请选择不带账号或密钥的公开文档链接');
  // (6th CartPole run) a GitHub link read anywhere (writing floor, review prompts, survey platforms) gave the web page —
  // 「Skip to content Navigation Menu…」 — not the file. A repository, folder or file link reads GitHub's plain-text copy instead.
  if (redirects === 0 && (url.hostname === 'github.com' || url.hostname === 'www.github.com')) {
    let source = null;
    try { source = require('./github-source').githubSource(url, ''); } catch { source = null; }
    if (source?.download && source.download !== source.url) return readGithubCopy(source, full, signal, url.href);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: /\/fullTextXML$/i.test(url.pathname) ? 'application/xml' : 'text/html,text/plain,application/pdf,application/xml,text/xml',
          'User-Agent': 'Super-Agent-Documentation',
        },
        signal,
        family: 4,
        lookup: (host, opts, cb) =>
          dns.lookup(host, { family: 4 }).then(({ address, family }) => {
            const [a, b] = address.split('.').map(Number);
            if (
              a === 0 ||
              a === 10 ||
              a === 127 ||
              a >= 224 ||
              (a === 100 && b >= 64 && b < 128) ||
              (a === 169 && b === 254) ||
              (a === 172 && b >= 16 && b <= 31) ||
              (a === 192 && b === 168) ||
              (a === 198 && (b === 18 || b === 19))
            )
              return cb(new Error('文档地址必须是公网地址'));
            if (opts.all) cb(null, [{ address, family }]);
            else cb(null, address, family);
          }, cb),
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          try {
            resolve(readOfficial(new URL(res.headers.location, url).href, redirects + 1, full, signal));
          } catch (e) {
            reject(e);
          }
          return;
        }
        const type = res.headers['content-type'] || '';
        const pdf = /application\/pdf/i.test(type);
        if (res.statusCode !== 200 || (!pdf && !/(?:text\/(?:plain|html|xml)|application\/xml)/i.test(type))) {
          res.resume();
          reject(Object.assign(new Error('官方文档暂时读不到'), { retryable: res.statusCode === 429 || res.statusCode >= 500 }));
          return;
        }
        let bytes = 0;
        const chunks = [];
        res.on('data', (buf) => {
          bytes += buf.length;
          if (bytes > (pdf || full ? MAX_PDF : 1024 * 1024)) req.destroy(Object.assign(new Error('文档过大，请选择具体的文档页'), { unread: 'big' }));
          else chunks.push(buf);
        });
        res.on('error', reject);
        res.on('end', async () => {try {
          const body=Buffer.concat(chunks);
          const text = pdf
            ? await pdfText(body)
            : smartSliceDocument(
                body
                  .toString()
                  .replace(/<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
                  .replace(/<[^>]+>/g, ' '),
                18000,
              );
          resolve(full?{text,body,extension:pdf?'pdf':/xml/.test(type)?'xml':'html'}:text);
        }catch(error){reject(error);}});
      },
    );
    const timer = setTimeout(() => req.destroy(new Error('读取文档超时')), full ? 30000 : 8000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
}
// The plain-text copy of a GitHub source; the web page only when no copy opens.
async function readGithubCopy(source, full, signal, page) {
  const { fileText } = require('./github-source');
  for (const link of [source.download, ...(source.fallbacks || [])]) {
    try {
      const doc = await readOfficial(link, 0, true, signal);
      const text = source.file ? fileText(doc.body ? doc.body.toString('utf8') : doc.text, source) : doc.text;
      return full ? { ...doc, text } : text;
    } catch (error) {
      if (signal?.aborted || error?.retryable) break;
    }
  }
  return readOfficial(page, 1, full, signal);
}
module.exports = { readOfficial, pdfText, UNREAD, unreadCounts, unreadWords, smartSliceDocument, MAX_PDF };
