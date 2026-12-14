'use strict';
const https = require('node:https');
const dns = require('node:dns').promises;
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

// Extract text with its font mapping. An unreadable PDF must not become a source of scientific measurements.
function pdfText(bytes, limit = 18000) {
  if (bytes.length > MAX_PDF || bytes.subarray(0, 5).toString() !== '%PDF-') return Promise.resolve('');
  return new Promise((resolve, reject) => {
    const child = execFile(
      'pdftotext',
      ['-f', '1', '-l', '30', '-enc', 'UTF-8', '-', '-'],
      { timeout: 10000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, out) => {
        if (!err && out && out.trim()) return resolve(smartSliceDocument(out, limit));
        if (err?.code === 'ENOENT') return reject(new Error('读取 PDF 原文需要 Poppler 的 pdftotext'));
        if (err) return reject(new Error('这份 PDF 的正文未能可靠读取，请补充可读的原文或摘要'));
        return resolve('');
      },
    );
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
          if (bytes > (pdf || full ? MAX_PDF : 1024 * 1024)) req.destroy(new Error('文档过大，请选择具体的文档页'));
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
module.exports = { readOfficial, pdfText, smartSliceDocument, MAX_PDF };
