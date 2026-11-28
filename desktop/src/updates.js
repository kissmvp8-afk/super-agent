'use strict';
// Updating (or installing) several AI programs at once, each followed from start to end. npm says almost nothing while it works, so an
// npm install is run with `--loglevel=http`: every request it makes is printed (first the package lists, then the downloads), and the
// app turns that into steps a person understands (looking up what to download, downloading N of M, setting up, checking), a bar, and,
// when it ends, a plain reason for a failure. Antigravity's own updater is followed by the size of its download file (progress.js).
// Nothing here starts a program: main.js runs the commands; this file only reads what they print, and keeps the queue.

const STALLED_MS = 45 * 1000;   // no new output for this long: the step may be stuck
const TAIL_LINES = 40;          // how much of the output is kept to show under "看过程"

// npm's own words for what went wrong, said plainly. The first matching code wins.
const NPM_ERRORS = [
  [/^(EACCES|EPERM)$/, '没有权限写进安装文件夹。软件自己的安装文件夹不需要管理员权限，如果这个 AI 是以前用别的方法装的，可以先删掉旧的那份再试。'],
  [/^(ENOTFOUND|EAI_AGAIN)$/, '连不上 npm 的服务器。检查一下网络；如果平时上网要开代理，先把代理打开再试。'],
  [/^(ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|ERR_SOCKET_TIMEOUT|UND_ERR_CONNECT_TIMEOUT)$/, '网络太慢，下载超时了。换个网络或打开代理，再点“更新”。'],
  [/^(SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_HAS_EXPIRED)$/, '网络上有东西拦住了安全连接（常见于公司网络或代理）。换个网络再试。'],
  [/^E404$/, '在 npm 上找不到这个程序，可能改名了。'],
  [/^EINTEGRITY$/, '下载的文件不完整（网络中途断过）。再点一次“更新”就好。'],
  [/^ENOSPC$/, '磁盘空间不够了。清理出一些空间再试。'],
  [/^EEXIST$/, '电脑上已经有一个同名的文件挡住了。先删掉旧的那份再试。'],
  [/^(EBADENGINE|ENOTSUP)$/, '这个版本需要更新的 Node.js。到 nodejs.org 装最新的“LTS”版本后再试。'],
  [/^ELIFECYCLE$/, '下载好了，但安装时它自带的设置步骤出错了。'],
];

const strip = text => String(text).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\r(?!\n)/g, '\n');

// Asks npm to print each request it makes, and leaves out the questions npm asks at the end (funding, audit, its own update).
// Any other command (agy update, curl | bash) is returned unchanged.
// A reinstall (npm uninstall … && npm install …) has the flags added to its install part.
const FOLLOW = ' --loglevel=http --no-fund --no-audit --no-update-notifier';
function followable(line) {
  if (/^npm (install|i) /.test(line)) return line + FOLLOW;
  if (/^npm uninstall \S.* && npm (install|i) [^&|;]+$/.test(line)) return line + FOLLOW;
  return line;
}

// Follows one npm install from its output. feed(chunk) as it arrives; view() says where it is:
// { step: 'start'|'resolve'|'download'|'setup'|'finish', percent, text, lists, files, error, tail }.
function npmTracker({ now = Date.now } = {}) {
  const lists = new Set();    // package lists asked for (what to download is worked out from these)
  const files = new Set();    // packages downloaded
  const tail = [];
  let partial = '';
  let step = 'start';
  let code = null;
  let errorLines = [];
  let lastOutput = now();
  function line(text) {
    const l = text.trim();
    if (!l) return;
    tail.push(l.slice(0, 300));
    if (tail.length > TAIL_LINES) tail.shift();
    const fetch = /^npm (?:http|verbose) fetch GET (\d{3}) (\S+)/.exec(l);
    if (fetch) {
      const url = fetch[2].split('?')[0];
      if (/\/-\/[^/]+\.tgz$/.test(url)) { files.add(url); step = 'download'; } else { lists.add(url); if (step === 'start' || step === 'finish') step = 'resolve'; }
      return;
    }
    const failed = /^npm (?:error|ERR!) code (\S+)/.exec(l);
    if (failed) { code = failed[1]; return; }
    if (/^npm (?:error|ERR!) /.test(l)) { errorLines.push(l.replace(/^npm (?:error|ERR!) ?/, '')); return; }
    if (/^> \S+@\S+ (preinstall|install|postinstall)/.test(l) || /^npm (?:info|verbose) run /.test(l)) { step = 'setup'; return; }
    if (/^(added|changed|removed|up to date)\b.*\bin \d/.test(l)) step = 'finish';
  }
  return {
    feed(chunk) {
      lastOutput = now();
      const text = partial + strip(chunk);
      const parts = text.split('\n');
      partial = parts.pop();
      parts.forEach(line);
    },
    end() { if (partial) line(partial); partial = ''; },
    stalledFor() { return now() - lastOutput; },
    view() {
      const n = lists.size;
      const got = files.size;
      let percent = 4, text = '准备中……';
      if (step === 'resolve') { percent = 8 + Math.min(12, n / 3); text = '正在查要下载哪些文件（已查 ' + n + ' 个）'; }
      if (step === 'download') {
        const whole = Math.max(n, got);
        percent = 20 + Math.round(65 * got / whole);
        text = '正在下载：' + got + ' / ' + whole + ' 个文件';
      }
      if (step === 'setup') { percent = 88; text = '下载好了，正在安装……'; }
      if (step === 'finish') { percent = 95; text = '装好了，正在检查版本……'; }
      if (code) text = '出错了（' + code + '）';
      return { step, percent: Math.min(95, Math.round(percent)), text, lists: n, files: got, error: code ? { code, lines: errorLines.slice(0, 6) } : null, tail: tail.slice() };
    },
  };
}

// The reason to show when an install or update ended badly: npm's error code said plainly, else the last thing the program printed.
function failureText({ exitCode, error, tail = [] }) {
  if (error && error.code) {
    const known = NPM_ERRORS.find(([re]) => re.test(error.code));
    if (known) return known[1];
    return '安装没成功（npm 的错误码 ' + error.code + '）。' + (error.lines && error.lines[0] ? error.lines[0].slice(0, 160) : '');
  }
  const last = [...tail].reverse().find(l => /error|fail|denied|not found|错误|失败/i.test(l)) || tail[tail.length - 1];
  return '没有成功（结束码 ' + exitCode + '）。' + (last ? '最后一句是：' + last.slice(0, 160) : '');
}

// How it ended, from the exit code and the program found afterwards (providers.detect): done, or failed with a reason.
function outcome({ exitCode, after, before, view }) {
  if (exitCode === 0 && after && after.installed && after.broken) {
    return { status: 'failed', percent: 100, version: null, broken: true, text: '装完了，但它还是打不开' +
      (after.path ? '（正在用的是 ' + after.path + '）' : '') + '。可能电脑上还有一份坏的挡在前面，或者下载的文件又不完整。检查一下网络，再点“重装”。' };
  }
  if (exitCode === 0 && after && after.installed && !after.outdated) {
    const words = before && before.broken ? '已重装好 ' : before && before.installed ? '已更新到 ' : '已装好 ';
    return { status: 'done', percent: 100, version: after.version, text: words + shortVersion(after.version) };
  }
  if (exitCode === 0 && after && after.installed && after.outdated) {
    return { status: 'failed', percent: 100, version: after.version, text: '新版本装好了，但电脑上正在用的还是旧的 ' + shortVersion(after.version) +
      (after.path ? '（' + after.path + '）' : '') + '。可能还有一份旧的装在别处，删掉它就好。' };
  }
  if (exitCode === 0) return { status: 'failed', percent: 100, version: null, text: '装完了，但找不到这个程序。关掉软件重新打开一次再看看。' };
  return { status: 'failed', percent: view ? view.percent : 0, version: null, text: failureText({ exitCode, error: view && view.error, tail: view ? view.tail : [] }) };
}

function shortVersion(text) {
  const m = /(\d+\.\d+\.\d+)/.exec(String(text || ''));
  return m ? m[1] : String(text || '').slice(0, 30);
}

// The queue: at most `limit` run at once, the rest wait their turn. run(id) starts one and resolves when it has ended; onChange is
// called with the whole list whenever anything changes. A provider already queued or running is not added again.
function updateQueue({ run, onChange = () => {}, limit = 3 }) {
  const items = new Map();   // id -> { id, status: 'queued'|'running'|'done'|'failed'|'cancelled', ... }
  const order = [];
  let running = 0;
  const changed = () => onChange(list());
  function list() { return order.map(id => ({ ...items.get(id) })); }
  function next() {
    while (running < limit) {
      const id = order.find(x => items.get(x).status === 'queued');
      if (!id) return;
      const item = items.get(id);
      item.status = 'running';
      item.startedAt = Date.now();
      running++;
      changed();
      Promise.resolve().then(() => run(id)).then(result => Object.assign(item, result || {}), error => {
        Object.assign(item, { status: 'failed', text: String(error && error.message || error) });
      }).finally(() => {
        running--;
        if (item.status === 'running') item.status = 'failed';
        next();
        changed();
      });
    }
  }
  return {
    add(ids, extra = {}) {
      for (const id of ids) {
        const was = items.get(id);
        if (was && (was.status === 'queued' || was.status === 'running')) continue;
        items.set(id, { id, status: 'queued', percent: 0, text: '排队中', ...(extra[id] || {}) });
        if (!order.includes(id)) order.push(id);
      }
      changed();
      next();
      return list();
    },
    update(id, fields) {
      const item = items.get(id);
      if (!item || item.status !== 'running') return;
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) item[k] = v;
      changed();
    },
    cancel(id) {
      const item = items.get(id);
      if (!item) return false;
      if (item.status === 'queued') { item.status = 'cancelled'; item.text = '已取消'; changed(); return true; }
      return item.status === 'running';   // the caller stops the program; run(id) then ends as cancelled
    },
    // Forgets the finished ones (when the person closes the list), keeps what is still going.
    clear() {
      for (const id of [...order]) {
        if (['done', 'failed', 'cancelled'].includes(items.get(id).status)) { items.delete(id); order.splice(order.indexOf(id), 1); }
      }
      changed();
    },
    list,
    busy: () => order.some(id => ['queued', 'running'].includes(items.get(id).status)),
  };
}

// What to tell the person about a program that is there but cannot run (providers.brokenOf), in words they understand.
function brokenText(broken, { interrupted = false } = {}) {
  if (!broken) return null;
  const why = interrupted ? '上次更新被打断了，' : broken === 'killed' ? '多半是上次安装或更新被打断了，' : '';
  return '装是装了，但打不开：' + why + '程序没装完整。点“重装”修好它（账号和设置都不会丢）。';
}

// Updates that were still going when the app last closed: kept in a small file so the next start can look at those programs again.
// { id: { kind, startedAt } }. Every function here leaves the file alone when it cannot read or write it.
function pendingStore(file, fsImpl = require('node:fs')) {
  const read = () => { try { const v = JSON.parse(fsImpl.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const write = v => {
    try {
      if (!Object.keys(v).length) { fsImpl.rmSync(file, { force: true }); return; }
      fsImpl.writeFileSync(file + '.tmp', JSON.stringify(v));
      fsImpl.renameSync(file + '.tmp', file);
    } catch { /* not kept */ }
  };
  return {
    start(id, kind, now = Date.now()) { const v = read(); v[id] = { kind, startedAt: now }; write(v); },
    end(id) { const v = read(); if (v[id]) { delete v[id]; write(v); } },
    // What was left from last time, emptied at once: the caller looks at those programs again.
    takeLeftover() { const v = read(); write({}); return Object.keys(v).filter(id => /^[a-z0-9-]{1,40}$/.test(id)); },
  };
}

module.exports = { brokenText, pendingStore, followable, npmTracker, failureText, outcome, updateQueue, shortVersion, strip, STALLED_MS, NPM_ERRORS };
