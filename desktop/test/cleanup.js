'use strict';
// Shared by the unit tests that start the real Python backend. backend.stop() only asks the process to finish; on Windows its
// files (the data folder, SQLite) stay locked until it has really exited, so removing the temporary folder right away fails with
// EPERM. Wait for the process to close, then remove with retries (Windows virus scanners and indexers can hold a file briefly).
const fs = require('node:fs');
const { once } = require('node:events');

async function stopBackend(backend, { timeout = 10000 } = {}) {
  const child = backend && backend.child;
  if (backend) backend.stop();
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); }, timeout);
  try { await once(child, 'close'); } finally { clearTimeout(timer); }
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

async function cleanup(backend, dir) {
  try { await stopBackend(backend); } finally { if (dir) removeDir(dir); }
}

module.exports = { stopBackend, removeDir, cleanup };
