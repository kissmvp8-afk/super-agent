'use strict';
// 做完能直接用 (2026-11-25): after the work is put into the project folder, the person should not have to find a file. This works out
// what the project is and how it opens, writes one file they can double-click next time (in the project folder, named in plain words),
// and opens it for them now from the delivery card:
//   page    a web page with no build step (index.html): opened in the browser;
//   node    a package.json with a dev / start / serve / preview script: `npm install` once (when node_modules is missing), then the
//           script; the first local address it prints (http://localhost:5173 and the like) is opened in the browser;
//   python  app.py / main.py (a Flask or Streamlit app, or a plain script): run with the computer's Python; an address it prints is opened;
//   none    nothing that opens: the card shows the files instead.
// Only programs the project itself names are run, in the project folder, with the app's own PATH (its Node.js and npm on Windows);
// never a shell line built from file contents. At most one runs per request; quitting the app stops them all.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SCRIPTS = ['dev', 'start', 'serve', 'preview'];
const PY_FILES = ['app.py', 'main.py', 'server.py', 'run.py'];
const ADDRESS = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[^\s'"<>\u001b]*)?/i;
const MAX_LOG = 16 * 1024;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const SCRIPT_NAME = /^[A-Za-z0-9:_-]{1,40}$/;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isFile(file) {
  try { return fs.lstatSync(file).isFile(); } catch { return false; }
}

// A short name for the launcher, from the project folder (letters, digits, CJK, spaces, - and _ only).
function plainName(folder) {
  const base = path.basename(folder).replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 30);
  return base || '项目';
}

// What the project is and how it opens. files: what the work put there (the shallowest web page among them is preferred).
function detect(folder, files = []) {
  const pkg = readJson(path.join(folder, 'package.json'));
  if (pkg && pkg.scripts && typeof pkg.scripts === 'object') {
    const script = SCRIPTS.find(s => typeof pkg.scripts[s] === 'string' && pkg.scripts[s].trim());
    if (script) return { kind: 'node', script, words: '网页程序', how: '第一次打开会先装好需要的东西（要几分钟），然后自动在浏览器里打开。' };
  }
  const pages = [...new Set([...files.filter(f => /\.html?$/i.test(f)), 'index.html'])]
    .filter(f => isFile(path.join(folder, ...f.split('/'))))
    .sort((a, b) => a.split('/').length - b.split('/').length || (/index\.html?$/i.test(b) - /index\.html?$/i.test(a)));
  const py = PY_FILES.find(f => isFile(path.join(folder, f)));
  if (py) {
    const text = (() => { try { return fs.readFileSync(path.join(folder, py), 'utf8').slice(0, 20000); } catch { return ''; } })();
    const streamlit = /\bimport streamlit\b|\bfrom streamlit\b/.test(text);
    if (streamlit || /\bflask\b|\bfastapi\b|\buvicorn\b|\bhttp\.server\b/i.test(text) || !pages.length) {
      return { kind: 'python', file: py, streamlit, words: streamlit || /flask|fastapi|uvicorn|http\.server/i.test(text) ? '网页程序' : '小程序',
        how: '用电脑上的 Python 打开。' };
    }
  }
  if (pages.length) return { kind: 'page', file: pages[0], words: '网页', how: '在浏览器里打开。' };
  return { kind: 'none' };
}

// The launcher's file name and text for this platform, or null when nothing opens. Every line is a constant or a checked name.
function launcherFor(folder, plan, platform = process.platform) {
  if (!plan || plan.kind === 'none') return null;
  const name = '打开' + plainName(folder);
  const win = platform === 'win32';
  const file = name + (win ? '.bat' : platform === 'darwin' ? '.command' : '.sh');
  let body;
  if (plan.kind === 'node') {
    if (!SCRIPT_NAME.test(plan.script)) return null;
    body = win ? ['@echo off', 'chcp 65001 >nul', 'cd /d "%~dp0"', 'if not exist node_modules (echo 第一次打开，正在准备…… & call npm install)',
      'call npm run ' + plan.script, 'pause']
      : ['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1', '[ -d node_modules ] || { echo "第一次打开，正在准备……"; npm install || exit 1; }',
        'exec npm run ' + plan.script];
  } else if (plan.kind === 'python') {
    const run = plan.streamlit ? '-m streamlit run ' + plan.file : plan.file;
    body = win ? ['@echo off', 'chcp 65001 >nul', 'cd /d "%~dp0"', 'py -3 ' + run + ' || python ' + run, 'pause']
      : ['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1', 'exec python3 ' + run];
  } else {
    const page = plan.file.split('/').join(win ? '\\' : '/');
    body = win ? ['@echo off', 'cd /d "%~dp0"', 'start "" "' + page + '"']
      : platform === 'darwin' ? ['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1', 'open "' + page + '"']
        : ['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1', 'xdg-open "' + page + '"'];
  }
  if (plan.file && !/^[\p{L}\p{N} ._/-]{1,200}$/u.test(plan.file)) return null;   // nothing odd ever goes into a script line
  return { file, text: body.join(win ? '\r\n' : '\n') + (win ? '\r\n' : '\n') };
}

// Write the launcher into the project folder (replacing only a launcher the app wrote before). Returns its file name, or null.
function writeLauncher(folder, plan, platform = process.platform) {
  const made = launcherFor(folder, plan, platform);
  if (!made) return null;
  const target = path.join(folder, made.file);
  try {
    if (fs.existsSync(target)) {
      if (!fs.lstatSync(target).isFile()) return null;
      const old = fs.readFileSync(target, 'utf8');
      if (old !== made.text && !/^(#!\/bin\/sh|@echo off)/.test(old)) return null;   // someone else's file of that name: left alone
    }
    fs.writeFileSync(target + '.super-agent-new', made.text, { mode: 0o755 });
    fs.renameSync(target + '.super-agent-new', target);
    if (platform !== 'win32') fs.chmodSync(target, 0o755);
    return made.file;
  } catch {
    return null;
  }
}

// The programs run for "打开": one per request.
class Launches {
  // openUrl(url), openFile(path): the system's browser and file opener; onChange(request, view); env: the app's environment.
  constructor({ openUrl, openFile, onChange = () => {}, env = process.env, platform = process.platform, spawnImpl = spawn }) {
    Object.assign(this, { openUrl, openFile, onChange, env, platform, spawnImpl });
    this.running = new Map();   // request -> {child, plan, url, log, state}
  }

  view(request) {
    const r = this.running.get(request);
    return r ? { state: r.state, url: r.url, kind: r.plan.kind, log: r.log.slice(-2000) } : null;
  }

  // Open the project now. Returns the view ({state: opened | starting | running | ended, url}).
  async open(request, folder, plan) {
    if (!plan || plan.kind === 'none') throw new Error('这个项目里没有找到能直接打开的东西');
    if (plan.kind === 'page') {
      const failed = await this.openFile(path.join(folder, ...plan.file.split('/')));
      if (failed) throw new Error('没能打开：' + failed);
      return { state: 'opened', url: null, kind: 'page' };
    }
    const now = this.running.get(request);
    if (now && now.state !== 'ended') {
      if (now.url) await this.openUrl(now.url);
      return this.view(request);
    }
    const steps = this.steps(folder, plan);
    const entry = { plan, url: null, log: '', state: 'starting', child: null, stopped: false };
    this.running.set(request, entry);
    this.onChange(request, this.view(request));
    this.chain(request, folder, entry, steps);
    return this.view(request);
  }

  // The programs to run, in order: [{file, args}]. npm through the app's own PATH; Python as the computer has it.
  steps(folder, plan) {
    const win = this.platform === 'win32';
    if (plan.kind === 'node') {
      const npm = win ? 'npm.cmd' : 'npm';
      const out = [];
      if (!fs.existsSync(path.join(folder, 'node_modules'))) out.push({ file: npm, args: ['install'] });
      out.push({ file: npm, args: ['run', plan.script] });
      return out;
    }
    const python = win ? 'py' : 'python3';
    const pre = win ? ['-3'] : [];
    return [{ file: python, args: plan.streamlit ? [...pre, '-m', 'streamlit', 'run', plan.file] : [...pre, plan.file] }];
  }

  chain(request, folder, entry, steps) {
    const next = n => {
      if (entry.stopped) return;
      const { file, args } = steps[n];
      let child;
      try {
        child = this.spawnImpl(file, args, { cwd: folder, env: { ...this.env, BROWSER: 'none', FORCE_COLOR: '0' }, shell: this.platform === 'win32',
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        entry.state = 'ended';
        entry.log += '\n没能启动：' + error.message;
        this.onChange(request, this.view(request));
        return;
      }
      entry.child = child;
      const take = chunk => {
        const text = String(chunk).replace(ANSI, '');
        entry.log = (entry.log + text).slice(-MAX_LOG);
        if (!entry.url) {
          const found = text.match(ADDRESS);
          if (found) {
            entry.url = found[0].replace('0.0.0.0', 'localhost').replace(/[.,;)]+$/, '');
            entry.state = 'running';
            Promise.resolve(this.openUrl(entry.url)).catch(() => {});
            this.onChange(request, this.view(request));
          }
        }
      };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      child.on('error', error => { entry.log += '\n' + error.message; });
      child.on('close', code => {
        if (!entry.stopped && code === 0 && n + 1 < steps.length) { next(n + 1); return; }
        entry.state = 'ended';
        entry.child = null;
        if (!entry.stopped && code !== 0) entry.log += '\n（程序停下了，代码 ' + code + '）';
        this.onChange(request, this.view(request));
      });
    };
    next(0);
  }

  stop(request) {
    const entry = this.running.get(request);
    if (!entry) return false;
    entry.stopped = true;
    if (entry.child) {
      try { entry.child.kill(); } catch { /* already gone */ }
    }
    entry.state = 'ended';
    this.onChange(request, this.view(request));
    return true;
  }

  stopAll() { for (const request of this.running.keys()) this.stop(request); }
}

module.exports = { detect, launcherFor, writeLauncher, Launches, plainName, ADDRESS };
