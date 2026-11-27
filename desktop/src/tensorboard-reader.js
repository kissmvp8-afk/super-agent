'use strict';
// TensorFlow Event -> Summary.Value. Only scalar float/double tensors and simple_value
// are needed for an intake chart. No graph, plugin, or executable checkpoint is loaded.
const fs = require('node:fs');
function fields(buf) {
  let i = 0;
  function integer() {
    let x = 0;
    for (let shift = 0; i < buf.length && shift < 64; shift += 7) {
      const b = buf[i++];
      x += (b & 127) * 2 ** shift;
      if (!(b & 128)) return x;
    }
    throw Error('invalid varint');
  }
  const out = [];
  while (i < buf.length) {
    const tag = integer(),
      wire = tag % 8,
      key = Math.floor(tag / 8);
    if (wire === 0) {
      out.push([key, integer()]);
      continue;
    }
    const len = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? integer() : -1;
    if (len < 0 || len > buf.length - i) throw Error('invalid field');
    out.push([key, buf.subarray(i, i + len)]);
    i += len;
  }
  return out;
}
async function scalars(file) {
  const f = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const points = [];
  let pos = 0;
  try {
    const max = Math.min((await f.stat()).size, 8 * 1024 * 1024),
      header = Buffer.alloc(12);
    while (pos + 16 <= max) {
      if ((await f.read(header, 0, 12, pos)).bytesRead !== 12) break;
      const len = Number(header.readBigUInt64LE());
      if (len > 1024 * 1024 || pos + 16 + len > max) break;
      const data = Buffer.alloc(len);
      if ((await f.read(data, 0, len, pos + 12)).bytesRead !== len) break;
      pos += 16 + len;
      const event = new Map(fields(data));
      if (!event.has(5)) continue;
      for (const [k, raw] of fields(event.get(5))) {
        if (k !== 1) continue;
        const v = new Map(fields(raw)),
          tag = v.get(1)?.toString();
        if (!tag || !/^[a-zA-Z][\w./-]{0,59}$/.test(tag)) continue;
        let value;
        if (v.get(2)?.length === 4) value = v.get(2).readFloatLE();
        else if (v.has(8)) {
          const t = new Map(fields(v.get(8)));
          const b = t.get(4) || t.get(5) || t.get(6);
          if (t.get(1) === 1 && b?.length === 4) value = b.readFloatLE();
          if (t.get(1) === 2 && b?.length === 8) value = b.readDoubleLE();
        }
        if (Number.isFinite(value)) points.push([tag, event.get(2) || 0, value]);
      }
    }
  } catch {
    /* keep complete scalars before a partially written record */
  } finally {
    await f.close();
  }
  return points;
}
module.exports = { scalars };
