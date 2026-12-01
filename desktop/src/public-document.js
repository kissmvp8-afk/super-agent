'use strict';
const https = require('node:https');
const dns = require('node:dns').promises;
const { execFile } = require('node:child_process');
const MAX_PDF = 8 * 1024 * 1024;

// Poppler reads stdin and writes stdout. No cited file name becomes a command argument.
function pdfText(bytes) {
  if (bytes.length > MAX_PDF || bytes.subarray(0, 5).toString() !== '%PDF-') return Promise.resolve('');
  return new Promise((resolve, reject) => {
    const child = execFile(
      'pdftotext',
      ['-f', '1', '-l', '20', '-enc', 'UTF-8', '-', '-'],
      { timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, out) =>
        err
          ? reject(new Error('读取 PDF 原文需要 Poppler 的 pdftotext'))
          : resolve(out.replace(/\s+/g, ' ').trim().slice(0, 18000)),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}
function readOfficial(address, redirects = 0, full = false) {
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
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: /\/fullTextXML$/i.test(url.pathname) ? 'application/xml' : 'text/html,text/plain,application/pdf,application/xml,text/xml',
          'User-Agent': 'Super-Agent-Documentation',
        },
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
            resolve(readOfficial(new URL(res.headers.location, url).href, redirects + 1, full));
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
          const text=pdf ? await pdfText(body) : body
                  .toString()
                  .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
                  .replace(/<[^>]+>/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 18000);
          resolve(full?{text,body,extension:pdf?'pdf':/xml/.test(type)?'xml':'html'}:text);
        }catch(error){reject(error);}});
      },
    );
    const timer = setTimeout(() => req.destroy(new Error('读取文档超时')), full ? 30000 : 8000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
}
module.exports = { readOfficial, pdfText, MAX_PDF };
