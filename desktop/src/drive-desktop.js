'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
// Drive for desktop exposes the user's Offline access menu. There is no Drive v3
// endpoint for local hydration. Only inspect placeholder metadata; never read its data.
async function onlyOnline(folder, relative, { platform = process.platform, exec = run } = {}) {
  const file = require('./vault-files').locate(folder, relative.split('/'));
  if (platform === 'darwin' && folder.includes('/Library/CloudStorage/GoogleDrive-')) {
    const { stdout } = await exec('/usr/bin/stat', ['-f', '%Sf', file], { timeout: 3000 });
    return /\bdataless\b/i.test(stdout);
  }
  if (platform === 'win32') {
    const env = { ...process.env, SUPER_AGENT_CHECK_FILE: file };
    const { stdout } = await exec(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[int][System.IO.File]::GetAttributes($env:SUPER_AGENT_CHECK_FILE)',
      ],
      { env, timeout: 5000, windowsHide: true },
    );
    const attrs = Number(stdout.trim());
    return Number.isInteger(attrs) && (attrs & 0x400) !== 0 && (attrs & 0x1000) !== 0;
  }
  return false;
}
module.exports = { onlyOnline };
