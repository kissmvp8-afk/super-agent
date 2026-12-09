'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { scrubArchiveText, assertArchiveClean } = require('./redaction');

function cleanText(value, options = {}) {
  // URL credentials and API parameters are not part of a reproducible database search.
  const text = String(value ?? '').replace(
    /\b(?:api[_-]?key|x-api[_-]?key|x-els-(?:apikey|insttoken)|access_token)\s*(?:=|:|%3d)\s*[^&\s"'<>]+/gi,
    '[REDACTED]'
  );
  return scrubArchiveText(text, options).text;
}
function cleanRecord(value, options) {
  if (typeof value === 'string') return cleanText(value, options);
  if (Array.isArray(value)) return value.map((item) => cleanRecord(item, options));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanRecord(v, options)]));
  return value;
}
function checkedPair(jsonName, mdName, record, markdown, options) {
  const safe = cleanRecord(options?.scrub ? options.scrub(record) : record, options);
  const files = new Map([
    [jsonName, JSON.stringify(safe, null, 2) + '\n'],
    [mdName, markdown(safe) + '\n'],
  ]);
  assertArchiveClean(files);
  return files;
}
function writeExport(root, request, files, { readOnly = false } = {}) {
  if (!/^[\w-]{1,80}$/.test(request)) throw Error('研究编号无效');
  assertArchiveClean(files);
  const parent = path.join(root, request);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(parent, 'export-'));
  try {
    for (const [name, data] of files)
      fs.writeFileSync(path.join(dir, path.basename(name)), data, { mode: readOnly ? 0o400 : 0o600 });
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
module.exports = { cleanText, cleanRecord, checkedPair, writeExport };
