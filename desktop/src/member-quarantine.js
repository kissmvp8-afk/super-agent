'use strict';
// The phone never supplies a source identity, a destination or a filesystem name.
// asset_quarantine.py repeats the size/type check before committing the isolated bytes.
const MAX_BYTES = 5 * 1024 * 1024;
const MAGIC = new Map([['image/png', '89504e470d0a1a0a'], ['image/jpeg', 'ffd8ff'], ['application/pdf', '255044462d']]);

function attachment({ mediaType, data }) {
  if (!MAGIC.has(mediaType) || typeof data !== 'string' || !data.length || data.length > Math.ceil(MAX_BYTES / 3) * 4)
    throw new Error('请选择 5 MB 以内的 PNG、JPEG 或 PDF');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_BYTES || bytes.toString('base64') !== data ||
      !bytes.subarray(0, 8).toString('hex').startsWith(MAGIC.get(mediaType))) throw new Error('附件格式不符');
  return { mediaType, data };
}
module.exports = { attachment, MAX_BYTES };
