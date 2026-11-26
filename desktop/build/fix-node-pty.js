'use strict';
// node-pty 1.1.0 publishes prebuilds/darwin-*/spawn-helper without the execute bit (0644), so on a Mac every terminal in the
// development app (`npm start`, `npm test`) fails with "posix_spawnp failed". The packaged app is not affected (electron-builder
// rebuilds node-pty), but the development copy is. Runs after `npm install` / `npm ci`; does nothing elsewhere.
const fs = require('node:fs');
const path = require('node:path');

const prebuilds = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
let fixed = 0;
for (const dir of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) {
  if (!dir.startsWith('darwin-')) continue;
  const helper = path.join(prebuilds, dir, 'spawn-helper');
  try {
    const mode = fs.statSync(helper).mode;
    if ((mode & 0o111) !== 0o111) { fs.chmodSync(helper, mode | 0o755); fixed++; }
  } catch { /* not in this version */ }
}
if (fixed) console.log('node-pty: made ' + fixed + ' spawn-helper file(s) executable');
