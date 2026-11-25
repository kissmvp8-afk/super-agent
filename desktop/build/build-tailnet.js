'use strict';
// Builds the app's own Tailscale program (desktop/tailnet, docs/mobile.md "在外面也能用") for this computer into tailnet/bin/,
// where electron-builder picks it up (package.json build.extraResources). Needs Go (brew install go / winget install GoLang.Go);
// an older Go fetches the version tailnet/go.mod names by itself (GOTOOLCHAIN=auto). Dependencies are checked against tailnet/go.sum.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'tailnet');
const out = path.join(dir, 'bin', process.platform === 'win32' ? 'super-agent-tailnet.exe' : 'super-agent-tailnet');
try {
  execFileSync('go', ['version'], { stdio: 'ignore' });
} catch {
  console.error('需要先安装 Go：Mac 上 brew install go，Windows 上 winget install GoLang.Go');
  process.exit(1);
}
execFileSync('go', ['build', '-trimpath', '-mod=readonly', '-ldflags', '-s -w', '-o', out, '.'], {
  cwd: dir, stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0', GOTOOLCHAIN: process.env.GOTOOLCHAIN || 'auto', GOFLAGS: '-mod=readonly' },
});
// Tailscale's licence goes next to the program in the installer (BSD 3-Clause: binaries carry the notice)
const tailscaleDir = execFileSync('go', ['list', '-m', '-f', '{{.Dir}}', 'tailscale.com'], { cwd: dir, encoding: 'utf8',
  env: { ...process.env, GOTOOLCHAIN: process.env.GOTOOLCHAIN || 'auto' } }).trim();
require('node:fs').copyFileSync(path.join(tailscaleDir, 'LICENSE'), path.join(dir, 'bin', 'LICENSE-tailscale.txt'));
console.log('built ' + out);
