'use strict';
// 自己把配对过的浏览器打开（2026-12-27 用户：「而且需要我手动打开浏览器」，选「自己打开，打不开就换路继续」）。
//   identify(port)  扩展连上来时，看这条本机连接是哪个程序的，得到浏览器的位置（配对信息里没有是哪款浏览器）
//   open(place)     在后台打开它，不抢到最前面；没记住是哪款（老版本配对的）就开这台电脑上装着的第一款
// 什么时候打开、等多久由 gemini-member-surveys.js 定。做不到时只返回 null / false，不报错。
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAC = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Arc', 'Vivaldi', 'Chromium'];
const WINDOWS = [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'], ['Vivaldi', 'Application', 'vivaldi.exe']];

function runProgram(file, args, env = {}) {
  return new Promise(resolve => execFile(file, args, { timeout: 15000, windowsHide: true, env: { ...process.env, ...env } },
    (error, stdout) => resolve(error ? null : String(stdout))));
}
// The connection belongs to a helper process deep inside the browser: the app is the outermost .app around it.
const appAround = file => /^(\/.*?\.app)\//.exec(String(file || '').trim())?.[1] || null;

class PairedBrowser {
  constructor({ platform = process.platform, run = runProgram, exists = fs.existsSync, home = os.homedir(), env = process.env, self = process.pid } = {}) {
    Object.assign(this, { platform, run, exists, home, env, self });
  }

  async identify(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (this.platform === 'darwin') {
      const found = await this.run('/usr/sbin/lsof', ['-nP', '-a', '-iTCP:' + port, '-sTCP:ESTABLISHED', '-Fp']);
      for (const pid of String(found || '').split('\n').filter(x => /^p\d+$/.test(x)).map(x => Number(x.slice(1)))) {
        if (pid === this.self) continue;   // our own end of the same connection
        const place = appAround(await this.run('/bin/ps', ['-o', 'comm=', '-p', String(pid)]));
        if (place) return place;
      }
    }
    if (this.platform === 'win32') {
      const place = String(await this._powershell('$c = Get-NetTCPConnection -State Established -LocalPort ' + port + ' -ErrorAction Stop | Where-Object OwningProcess -ne ' + this.self
        + ' | Select-Object -First 1; (Get-Process -Id $c.OwningProcess).Path') || '').trim();
      if (/^[a-z]:\\.+\.exe$/i.test(place)) return place;
    }
    return null;
  }

  _usual() {
    if (this.platform === 'darwin') return MAC.flatMap(name => ['/Applications', path.posix.join(this.home, 'Applications')].map(dir => path.posix.join(dir, name + '.app')));
    if (this.platform === 'win32') return WINDOWS.flatMap(parts => [this.env.ProgramFiles, this.env['ProgramFiles(x86)'], this.env.LOCALAPPDATA].filter(Boolean).map(dir => path.win32.join(dir, ...parts)));
    return [];
  }

  async open(place = null) {
    const target = [place, ...this._usual()].find(x => x && this.exists(x));
    if (!target) return false;
    if (this.platform === 'darwin') return await this.run('/usr/bin/open', ['-g', '-a', target]) !== null;
    if (this.platform === 'win32') return await this._powershell('Start-Process -FilePath $env:SUPER_AGENT_BROWSER -WindowStyle Minimized', { SUPER_AGENT_BROWSER: target }) !== null;
    return false;
  }

  _powershell(script, env) {
    return this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference="Stop"; ' + script], env);
  }
}

module.exports = { PairedBrowser };
