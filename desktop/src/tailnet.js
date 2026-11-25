'use strict';
// 在外面也能用 (docs/mobile.md): runs the app's own Tailscale node (desktop/tailnet, a small Go program built with tsnet) and keeps
// track of what it says. It gives the phone link a fixed public https address (Tailscale Funnel), so the phone needs nothing
// installed and works away from home. The user chose this on 2026-11-24.
//
// States the page shows: off, starting, login (sign in once in the browser: url), no-funnel (Funnel is not allowed on the tailnet
// yet: the user turns it on once in Tailscale's own page), public (url), missing (the program is not in this build), error.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const NAME = process.platform === 'win32' ? 'super-agent-tailnet.exe' : 'super-agent-tailnet';
const LOGIN_PREFIX = 'https://login.tailscale.com/';
const FUNNEL_HELP = 'https://login.tailscale.com/admin/acls/file';
const FUNNEL_PAGE = /^https:\/\/login\.tailscale\.com\/f\/funnel\?node=[A-Za-z0-9]+$/;
const PUBLIC_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/;

// Where the program is: the installed app's resources (build/tailnet/<platform-arch>/ copied by electron-builder), or the
// development build (desktop/tailnet/bin/, made by build/build-tailnet.js).
function findProgram(resources = process.resourcesPath) {
  const places = [
    resources && path.join(resources, 'tailnet', NAME),
    path.join(__dirname, '..', 'tailnet', 'bin', NAME),
  ].filter(Boolean);
  return places.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

class Tailnet {
  // onChange(state) whenever the state changes. program: the path to the Go program (tests pass a fake).
  constructor({ dir, program = findProgram(), hostname = 'super-agent', onChange = () => {}, spawnFn = spawn } = {}) {
    this.dir = dir;
    this.program = program;
    this.hostname = hostname;
    this.onChange = onChange;
    this.spawn = spawnFn;
    this.child = null;
    this.current = { state: program ? 'off' : 'missing' };
  }

  state() { return { ...this.current }; }

  _set(next) {
    this.current = next;
    this.onChange(this.state());
  }

  // Start it for the phone link on 127.0.0.1:<port>. Again while running: nothing.
  start(port) {
    if (!this.program) { this._set({ state: 'missing' }); return; }
    if (this.child) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const child = this.spawn(this.program, ['-dir', this.dir, '-port', String(port), '-hostname', this.hostname],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.child = child;
    this._set({ state: 'starting' });
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer = (buffer + chunk).slice(-65536);
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line) this._line(line);
      }
    });
    child.on('error', () => { if (this.child === child) { this.child = null; this._set({ state: 'error', error: '没能启动' }); } });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.current.state !== 'off') this._set({ state: 'error', error: '意外停了' });
    });
  }

  // Only what the program may say, each value checked: the page and the QR code use these.
  _line(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m.state !== 'string') return;
    if (m.state === 'starting') this._set({ state: 'starting' });
    else if (m.state === 'login' && typeof m.url === 'string' && m.url.startsWith(LOGIN_PREFIX) && m.url.length < 300) this._set({ state: 'login', url: m.url });
    else if (m.state === 'no-funnel') {
      const page = typeof m.url === 'string' && FUNNEL_PAGE.test(m.url) ? m.url : FUNNEL_HELP;
      if (this.current.state !== 'no-funnel' || this.current.url !== page) this._set({ state: 'no-funnel', url: page });
    }
    else if (m.state === 'public' && typeof m.url === 'string' && PUBLIC_URL.test(m.url) && m.url.length < 260) this._set({ state: 'public', url: m.url });
    else if (m.state === 'error') this._set({ state: 'error', error: '出了点问题' });
  }

  stop() {
    const child = this.child;
    this.child = null;
    if (this.current.state !== 'missing') this._set({ state: 'off' });
    if (child) {
      try { child.stdin.end(); } catch { /* gone */ }
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000).unref();
    }
  }

  // Sign this computer out of Tailscale (the next start asks to sign in again).
  logout() {
    if (this.child) { try { this.child.stdin.write('logout\n'); } catch { /* gone */ } }
  }
}

// The public host the phone link lets in, from a "public" state: name.tailnet.ts.net
const hostOf = state => (state && state.state === 'public' ? new URL(state.url).host : null);

module.exports = { Tailnet, findProgram, hostOf, LOGIN_PREFIX, FUNNEL_HELP };
