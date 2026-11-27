'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
// Never run a repository's install scripts or tests in the user's login session.
// Only selected non-secret source files are visible. /tmp and the OS namespace are disposable.
async function inspect(folder, build) {
  const files = [...new Set([...build.files, ...build.tests])];
  if (files.length > 350) return build.testStatus;
  const js = build.tests.filter((p) => /\.[cm]?js$/.test(p)),
    py = build.tests.filter((p) => /\.py$/.test(p));
  if (!js.length && !py.length) return build.testStatus;
  const unavailable = () => (build.testStatus === '尚未验证' ? '未能运行：测试沙盒或所需依赖不可用' : build.testStatus);
  const mac = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec');
  const linux = process.platform === 'linux' && fs.existsSync('/usr/bin/bwrap');
  if (!mac && !linux) return unavailable();
  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '--ro-bind',
    '/usr',
    '/usr',
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/src',
    '--chdir',
    '/src',
  ];
  for (const p of files) args.push('--ro-bind', path.join(folder, p), '/src/' + p);
  const manifest = path.join(folder, 'package.json');
  try {
    if (fs.lstatSync(manifest).isFile()) args.push('--ro-bind', manifest, '/src/package.json');
  } catch {}
  const macFiles = files.map((p) => '(literal ' + JSON.stringify(path.join(folder, p)) + ')').join(' ');
  const policy =
    '(version 1)(deny default)(allow process-exec process-fork sysctl-read mach-lookup)' +
    '(allow file-read-metadata)(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/Library/Apple") (subpath "/opt/homebrew/Cellar") (subpath "/dev") ' +
    macFiles +
    (fs.existsSync(manifest) && !fs.lstatSync(manifest).isSymbolicLink()
      ? ' (literal ' + JSON.stringify(manifest) + ')'
      : '') +
    ')';
  const commands = [];
  if (js.length)
    commands.push([
      mac
        ? ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find((f) => fs.existsSync(f)) || '/usr/bin/node'
        : '/usr/bin/node',
      '--test',
      ...js,
    ]);
  if (py.length) commands.push(['/usr/bin/python3', '-B', '-m', 'unittest', ...py]);
  for (const cmd of commands) {
    try {
      await run(mac ? '/usr/bin/sandbox-exec' : '/usr/bin/bwrap', mac ? ['-p', policy, ...cmd] : [...args, ...cmd], {
        cwd: folder,
        env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', PYTHONDONTWRITEBYTECODE: '1' },
        timeout: 8000,
        killSignal: 'SIGKILL',
        maxBuffer: 128 * 1024,
      });
    } catch (e) {
      if (/^(?:.*\n)?(?:not ok \d+|FAIL:|FAILED \()/m.test(String(e.stdout || '') + '\n' + String(e.stderr || '')))
        return '只读测试沙盒：有测试没有通过';
      return unavailable();
    }
  }
  return '已在只读沙盒跑通检测到的测试';
}
module.exports = { inspect };
