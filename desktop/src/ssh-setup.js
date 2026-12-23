'use strict';
// 加一台服务器（2026-12-22 用户：「我的服务器要输入密码的」，选了「软件里输一次密码」）。
//   hosts()                 你电脑的 SSH 配置（~/.ssh/config）里已经写着的服务器，点一下就能加
//   connect({ host, port, password })  先不用密码试（钥匙、终端里还开着的共用连接）；不行就用这一次密码登录，把软件自己的钥匙装上去，以后免密
// 密码只在这一次登录的内存里：不写进文件、日志、命令行，也不留在环境变量里。软件自己的钥匙放在数据目录里，只有这个用户能读。
// 第一次见到的服务器会先把指纹给人看，点了头才继续。Windows 服务器的钥匙要自己放（它的位置和权限因账号而异）。

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sshArgs, sshWords } = require('./machine');

const HOST = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,252}$/;
const CODE_SITES = /(?:^|\.)(?:github|gitlab|gitee|bitbucket)\.(?:com|org)$|(?:^|\.)dev\.azure\.com$|codeup\.aliyun\.com$/i;
const LOGIN_MS = 60000;
const MARK = 'super-agent';
const DONE = 'SUPER_AGENT_KEY_READY';

// Host lines of an ssh config, with the files it includes (one level is what people use; five is a stop).
function hostsIn(file, depth = 0) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  let now = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(/^(\w+)(?:\s*=\s*|\s+)(.+?)\s*$/);
    if (!m || raw.trim().startsWith('#')) continue;
    const key = m[1].toLowerCase(), value = m[2].replace(/^"(.*)"$/, '$1');
    if (key === 'host') {
      now = value.split(/\s+/).filter(h => HOST.test(h) && !/[*?!]/.test(h)).map(host => ({ host, address: null, user: null }));
      out.push(...now);
    } else if (key === 'match') now = [];
    else if (key === 'hostname') for (const h of now) h.address ??= value;
    else if (key === 'user') for (const h of now) h.user ??= value;
    else if (key === 'include' && depth < 5) {
      for (const p of value.split(/\s+/)) {
        const full = p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.isAbsolute(p) ? p : path.join(path.dirname(file), p);
        const re = new RegExp('^' + path.basename(full).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
        let names = [];
        try { names = fs.readdirSync(path.dirname(full)).filter(n => re.test(n)); } catch { /* none */ }
        for (const n of names.slice(0, 50)) out.push(...hostsIn(path.join(path.dirname(full), n), depth + 1));
      }
    }
  }
  return out;
}
function hosts(file = path.join(os.homedir(), '.ssh', 'config')) {
  const seen = new Set();
  return hostsIn(file).filter(h => !seen.has(h.host) && seen.add(h.host) && !CODE_SITES.test(h.address || h.host)).slice(0, 40);
}

class SshSetup {
  // exec(file, args, options): machine.js Machines.exec; pty: node-pty; confirm(message, detail) → true when the person agrees.
  constructor({ dir, exec, pty, confirm, env = process.env, ssh = 'ssh', keygen = 'ssh-keygen', extra = [] }) {
    Object.assign(this, { dir, exec, pty, confirm, env, sshProgram: ssh, keygen, extra });
    this.key = path.join(dir, 'super_agent_ed25519');
  }
  async ensureKey() {
    if (fs.existsSync(this.key) && fs.existsSync(this.key + '.pub')) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.rmSync(this.key, { force: true });
    await new Promise((resolve, reject) => execFile(this.keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', MARK, '-f', this.key], { windowsHide: true },
      error => (error ? reject(new Error(error.code === 'ENOENT' ? '这台电脑上没有找到 ssh-keygen（要先装好 OpenSSH）' : '没能生成钥匙')) : resolve())));
  }
  publicKey() { return fs.readFileSync(this.key + '.pub', 'utf8').trim().split(/\s+/).slice(0, 2).join(' '); }

  // What it is once we are in: { ok, os, home } or { ok: false, words, needs: 'password' | 'trust' | null }
  async look(m) {
    const probe = await this.exec(this.sshProgram, [...this.extra, ...sshArgs(m), m.host, 'echo "SA=$HOME=%USERPROFILE%="']);
    const found = probe.tail.match(/SA=(.*?)=(.*?)=/);
    if (found) {
      const windows = found[1] === '$HOME';
      return { ok: true, os: windows ? 'windows' : 'unix', home: (windows ? found[2] : found[1]).replace(/\\/g, '/') };
    }
    return { ok: false, words: sshWords(probe.tail), needs: /Permission denied|Too many authentication failures/i.test(probe.tail) ? 'password' : /Host key verification failed/i.test(probe.tail) ? 'trust' : null };
  }

  async connect({ host, port = null, password = null }) {
    if (typeof host !== 'string' || !HOST.test(host.trim())) throw new Error('地址写成 用户名@地址，比如 root@123.45.6.7');
    const m = { host: host.trim(), port: port ? Number(port) : null };
    if (m.port !== null && (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535)) throw new Error('端口不对');
    const tryKeys = async () => {
      const own = await this.look(m);
      if (own.ok || own.needs === 'trust' || !fs.existsSync(this.key)) return { ...own, key: false };
      const ours = await this.look({ ...m, key: true });
      return ours.ok ? { ...ours, key: true } : own;
    };
    let seen = await tryKeys();
    if (seen.needs === 'trust') { await this.login(m, null); seen = await tryKeys(); }   // never seen before: the person looks at its fingerprint first
    if (seen.ok) return { ...seen, key: seen.key === true };
    if (!seen.needs) return seen;
    if (!password) return { ...seen, words: '这台服务器要密码：输一次就行，软件会装好钥匙，以后不用再输，密码不保存' };
    if (typeof password !== 'string' || password.length > 1000 || /[\r\n\0]/.test(password)) throw new Error('密码里有不能用的字符');
    await this.ensureKey();
    await this.login(m, password);
    seen = await this.look({ ...m, key: true });
    return seen.ok ? { ...seen, key: true } : { ...seen, needs: null, words: '密码对了，但服务器不接受钥匙登录，请让管理员打开公钥登录（PubkeyAuthentication）' };
  }

  // Log in once in a terminal of our own, answering ssh's questions, and add the key there (once). password null: only get to know the server.
  login(m, password) {
    const known = password === null, line = known ? '' : this.publicKey() + ' ' + MARK;
    const add = known ? ':' : 'umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && { grep -qF "' + this.publicKey() + '" ~/.ssh/authorized_keys || { [ -z "$(tail -c1 ~/.ssh/authorized_keys)" ] || echo >> ~/.ssh/authorized_keys; echo "' + line + '" >> ~/.ssh/authorized_keys; }; } && echo ' + DONE.slice(0, 11) + '""' + DONE.slice(11);
    const args = [...this.extra, '-tt', '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=' + (known ? 'none' : 'keyboard-interactive,password'), '-o', 'NumberOfPasswordPrompts=1', '-o', 'StrictHostKeyChecking=ask',
      '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ConnectTimeout=20', ...(m.port ? ['-p', String(m.port)] : []), m.host, "sh -c '" + add.replace(/'/g, "'\\''") + "'"];
    return new Promise((resolve, reject) => {
      let term, text = '', sent = false, asked = false, timer, over = false;
      const end = (error = null) => { if (over) return; over = true; clearTimeout(timer); try { term.kill(); } catch { /* gone */ } if (error) reject(new Error(error)); else resolve(); };
      const wait = () => { clearTimeout(timer); timer = setTimeout(() => end('登录太久没有回应'), LOGIN_MS); };
      try { term = this.pty.spawn(this.sshProgram, args, { name: 'dumb', cols: 400, rows: 30, cwd: os.homedir(), env: { ...this.env, LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' } }); } catch { reject(new Error('这台电脑上没有找到 ssh（要先装好 OpenSSH）')); return; }
      wait();
      term.onData(async chunk => {
        // eslint-disable-next-line no-control-regex
        text = (text + chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).slice(-8000);
        if (text.includes(DONE)) return end();
        if (!asked && /continue connecting \(yes\/no/i.test(text)) {
          asked = true;
          clearTimeout(timer);
          const print = text.match(/(\S+) key fingerprint is:?\s+(\S+)/i);
          const yes = await this.confirm('第一次连这台服务器，确认是它吗？', m.host + (m.port ? ' 端口 ' + m.port : '') + '\n指纹：' + (print ? print[2].replace(/\.$/, '') + '（' + print[1] + '）' : '没有读到')
            + '\n\n是你自己的服务器就点确认；服务商页面上写着指纹的话，可以对一下。');
          if (!yes) return end('没有确认这台服务器，先不连');
          if (!over) { text = ''; wait(); term.write('yes\r'); }
          return;
        }
        if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)) return end('这台服务器的指纹和以前不一样：可能重装过系统，也可能有人冒充。确认是重装的，请先在终端运行 ssh-keygen -R ' + m.host.replace(/^.*@/, ''));
        if (/Permission denied/i.test(text)) return known ? end() : end(sent ? '密码不对，或这台服务器不让用密码登录' : '这台服务器不让用密码登录');
        if (sent && /is not recognized as|不是内部或外部命令|CommandNotFoundException/i.test(text)) return end('密码对了，但这是 Windows 服务器，软件没法替你装钥匙。请把 ' + this.key + '.pub 里的那一行放进它的 authorized_keys，再点一次');
        if (!sent && /(?:password|passcode|密码)[^\n]*[:：]\s*$/i.test(text)) { sent = true; text = ''; wait(); term.write(password + '\r'); return; }
        if (sent && /(?:verification code|one-time|OTP|token|passcode)[^\n]*[:：]\s*$/i.test(text)) return end('这台服务器登录还要动态验证码，软件没法替你输。请在终端连好并开着共用连接（ControlMaster），再来加它');
      });
      term.onExit(() => setTimeout(() => end(known || text.includes(DONE) ? null : /denied/i.test(text) ? '密码不对，或这台服务器不让用密码登录' : '没能连上：' + sshWords(text)), 50));
    });
  }

  // Take the app's key off a server that is being removed, when it can be reached.
  async uninstall(m) {
    if (!m.key || !fs.existsSync(this.key + '.pub')) return;
    const id = this.publicKey().split(' ')[1];
    await this.exec(this.sshProgram, [...this.extra, ...sshArgs(m), m.host, "sh -c 'f=~/.ssh/authorized_keys; [ -f $f ] && grep -vF \"" + id + "\" $f > $f.sa; [ -f $f.sa ] && chmod 600 $f.sa && cat $f.sa > $f; rm -f $f.sa'"], { signal: AbortSignal.timeout(25000) }).catch(() => {});
  }
}

module.exports = { SshSetup, hosts, hostsIn };
