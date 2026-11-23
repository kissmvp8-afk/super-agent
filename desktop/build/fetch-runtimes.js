'use strict';
// Download the runtimes the Windows installer carries (build/runtimes.json), check each against its pinned sha256, and lay them out
// in build/runtimes/{python,node,git} for electron-builder (package.json "build.extraResources"). Windows only (PortableGit is a
// self-extracting archive). A file whose sha256 is not pinned, or does not match, stops the build: nothing unchecked is shipped.
//
//   node build/fetch-runtimes.js
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'runtimes.json'), 'utf8'));
const CACHE = path.join(ROOT, 'cache');
const OUT = path.join(ROOT, 'runtimes');

async function download(name, item) {
  const file = path.join(CACHE, path.basename(new URL(item.url).pathname));
  if (!fs.existsSync(file)) {
    const response = await fetch(item.url, { redirect: 'follow' });
    if (!response.ok) throw new Error(name + ': download failed, HTTP ' + response.status);
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (!item.sha256) throw new Error(name + ': no sha256 pinned in build/runtimes.json; the downloaded file has ' + actual + ' (check it against the official source, then pin it)');
  if (actual !== item.sha256) throw new Error(name + ': sha256 mismatch: expected ' + item.sha256 + ', got ' + actual);
  if (item.published) {   // the vendor's own published checksum list must name this file with this sha256
    const response = await fetch(item.published, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'super-agent-build' } });
    if (!response.ok) throw new Error(name + ': could not read the published checksums, HTTP ' + response.status);
    const body = String((await response.json()).body || '').toLowerCase();
    const asset = path.basename(new URL(item.url).pathname).toLowerCase();
    const line = body.split('\n').find(l => l.includes(asset));
    if (!line || !line.includes(item.sha256)) throw new Error(name + ': the published release notes do not list ' + asset + ' with this sha256');
    console.log(name + ': matches the checksum published in the release notes');
  }
  console.log(name + ' ' + item.version + ': sha256 ok');
  return file;
}

function unzip(file, into) {
  fs.mkdirSync(into, { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');   // Windows' own tar (bsdtar) reads zip
  execFileSync(tar, ['-xf', file, '-C', into], { stdio: 'inherit' });
}

async function main() {
  if (process.platform !== 'win32') throw new Error('the Windows runtimes are prepared on Windows');
  fs.mkdirSync(CACHE, { recursive: true });
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const work = path.join(CACHE, 'unpack');
  fs.rmSync(work, { recursive: true, force: true });

  const python = await download('python', spec.python);
  unzip(python, path.join(work, 'python'));
  fs.renameSync(path.join(work, 'python', 'tools'), path.join(OUT, 'python'));   // the package's tools/ is the Python runtime

  const node = await download('node', spec.node);
  unzip(node, path.join(work, 'node'));
  const nodeDir = fs.readdirSync(path.join(work, 'node')).find(n => n.startsWith('node-v'));
  fs.renameSync(path.join(work, 'node', nodeDir), path.join(OUT, 'node'));

  const git = await download('git', spec.git);
  execFileSync(git, ['-o' + path.join(OUT, 'git'), '-y'], { stdio: 'inherit' });   // PortableGit extracts itself

  for (const [exe, args] of [[path.join(OUT, 'python', 'python.exe'), ['--version']], [path.join(OUT, 'node', 'node.exe'), ['--version']],
    [path.join(OUT, 'git', 'cmd', 'git.exe'), ['--version']]]) {
    console.log(path.relative(OUT, exe) + ': ' + execFileSync(exe, args).toString().trim());
  }
  fs.writeFileSync(path.join(OUT, 'versions.json'), JSON.stringify({ python: spec.python.version, node: spec.node.version, git: spec.git.version }));
  fs.rmSync(work, { recursive: true, force: true });
}

main().catch(error => { console.error(error.message); process.exit(1); });
