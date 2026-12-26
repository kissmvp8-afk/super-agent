'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Publish a complete snapshot in the store's existing directory. Each writer owns its
// staging file. Readers see the last completed rename, even when another writer fails.
function writeStateJson(file, value, indent, { exclusive = false } = {}) {
  const content = JSON.stringify(value, null, indent);
  const staged = path.join(path.dirname(file), '.super-agent-' + randomUUID() + '.tmp');
  const fd = fs.openSync(staged, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    if (exclusive) {
      // Publish exactly once. Unlike rename, link fails if another writer already owns the name.
      fs.linkSync(staged, file);
      fs.unlinkSync(staged);
    } else fs.renameSync(staged, file);
  } catch (error) {
    try { fs.unlinkSync(staged); } catch { /* preserve the original storage error */ }
    throw error;
  }
}

module.exports = { writeStateJson };
