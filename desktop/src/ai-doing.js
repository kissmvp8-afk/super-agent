'use strict';
// 此刻哪家 AI 在做哪一类事（2026-12-28 用户发来录屏：「这个圈圈显示AI在干什么的也做进去」）：左栏正在干活的那一行画成一个转着的圈，圈里是
// 当时的动作（renderer/doing-ring.js）。只记类别：命令、文件名、网址和 AI 说的话都不进来，也不落盘。
//
//   kindOf({ kind, name, input })   一次工具调用 → 类别；想和写字是 'think'
//   kindOfLine(line)                没有事件流的程序打印的一行 → 类别，认不出是 null（圈照转，圈里空着，不猜）
//   new Doing(push).begin({ folder, request, root, provider }) → { start, step, line, end }
//   doing.view(folder) → [{ ai, request, root, kind, at }]   最近有动作的在前
//
// 各家报得出什么：Claude 的事件流每次工具调用都说；Codex 说跑命令、改文件、查网、用外接工具和在想；Gemini、Kimi、DeepSeek、智谱、Grok 干活时没有
// 事件流，只认它们打印出来的清楚的那几种行（doing.js fromLine，总管「正在…」那句也靠它）。
const { fromLine } = require('./doing');

const KINDS = Object.freeze(['think', 'read', 'find', 'web', 'edit', 'run', 'python', 'test', 'agent', 'plan', 'server', 'tool']);
const TESTS = /(?:^|[\s;&|/"'(])(?:pytest|jest|vitest|mocha|ctest|unittest|(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+test|node\s+--test|go\s+test|cargo\s+test|playwright\s+test|swift\s+test|gradlew?\s+test|mvn\s+test)(?=$|[\s:;&|"')])/;
const PYTHON = /(?:^|[\s;&|/"'(])(?:python[\d.]*|ipython|torchrun|uv\s+run|accelerate\s+launch)(?=$|[\s;&|"')])/;

function ofCommand(command) {
  const c = String(command || '').slice(0, 4000);
  return TESTS.test(c) ? 'test' : PYTHON.test(c) ? 'python' : 'run';
}
function kindOf(event) {
  if (event?.kind === 'think' || event?.kind === 'text') return 'think';
  if (event?.kind !== 'tool') return null;
  const name = String(event.name || ''), input = event.input && typeof event.input === 'object' ? event.input : {};
  if (/^(?:bash|shell|run_shell_command|exec|execute)$/i.test(name)) return ofCommand(input.command);
  if (/^(?:read|read_file|readfile|view|notebookread)$/i.test(name)) return 'read';
  if (/^(?:grep|glob|ls|list_directory|search_file_content|find)$/i.test(name)) return 'find';
  if (/^(?:edit|write|multiedit|notebookedit|write_file|replace|apply_patch)$/i.test(name)) return 'edit';
  if (/^(?:web_?search|google_web_search|search|web_?fetch|fetch_url|fetch)$/i.test(name)) return 'web';
  if (/^(?:task|agent)$/i.test(name)) return 'agent';
  if (/^todo/i.test(name)) return 'plan';
  if (/(?:^|_)project_(?:list|find|read)$/.test(name)) return 'read';
  if (/(?:^|_)server_\w+$/.test(name)) return 'server';   // server-tools.js: something on the person's own machine
  return name ? 'tool' : null;
}
const SAID = [[/^正在思考/, 'think'], [/^正在查资料|^正在看网页/, 'web'], [/^正在看文件/, 'read'], [/^正在翻找/, 'find'], [/^正在改文件/, 'edit'], [/^正在运行一条命令/, 'run']];
function kindOfLine(line) {
  const words = fromLine(line), found = words && SAID.find(([re]) => re.test(words));
  if (!found) return null;
  return found[1] === 'run' ? ofCommand(line) : found[1];
}

const GAP = 350;   // the page hears of changes at most this often; a tool call that is over sooner is not worth a flicker

class Doing {
  constructor(push, { now = Date.now, later = setTimeout } = {}) {
    Object.assign(this, { push, now, later, runs: new Set(), dirty: new Set(), timer: null });
  }
  begin({ folder, request = null, root = null, provider }) {
    const run = { folder, request, root, ai: provider, kind: null, at: 0, on: false };
    let pending = '', events = false;
    const turn = kind => { if (!run.on || !kind || kind === run.kind) return; run.kind = kind; run.at = this.now(); this._soon(folder); };
    return {
      start: () => { if (run.on) return; run.on = true; run.at = this.now(); this.runs.add(run); this._soon(folder); },
      step: event => { events = true; turn(kindOf(event)); },
      line: chunk => {
        if (events) return;   // its events say it better
        pending += String(chunk || '');
        const lines = pending.split('\n');
        pending = lines.pop().slice(-400);
        for (const l of lines) turn(kindOfLine(l));
      },
      end: () => { if (!run.on) return; run.on = false; this.runs.delete(run); this._soon(folder); },
    };
  }
  view(folder) {
    return [...this.runs].filter(r => r.folder === folder).sort((a, b) => b.at - a.at).map(({ ai, request, root, kind, at }) => ({ ai, request, root, kind, at }));
  }
  all() { return [...new Set([...this.runs].map(r => r.folder))].map(folder => ({ folder, runs: this.view(folder) })); }
  _soon(folder) {
    this.dirty.add(folder);
    if (this.timer) return;
    this.timer = this.later(() => {
      this.timer = null;
      const folders = [...this.dirty];
      this.dirty.clear();
      for (const f of folders) this.push({ folder: f, runs: this.view(f) });
    }, GAP);
    this.timer?.unref?.();
  }
}

module.exports = { Doing, kindOf, kindOfLine, KINDS, GAP };
