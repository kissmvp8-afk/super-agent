'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { safeInventoryPath } = require('../project-assets');
const { blockingKinds, privateFile } = require('../redaction');
const { streamTurn, configOf, outOfRoom } = require('./http-transport');

const MAX_TURNS = 8, MAX_CALLS = 24, MAX_FILE = 64 * 1024;
function tool(name, description, fields) {
  return { name, description, parameters: { type: 'object',
    properties: Object.fromEntries(fields.map(k => [k, { type: 'string' }])), required: fields } };
}
const tools = [
  tool('list_files', 'List one relative directory. Use "." for the root.', ['path']),
  tool('read_file', 'Read a UTF-8 text file relative to the work copy.', ['path']),
  tool('write_file', 'Create a new text file. Use edit_file for existing files.', ['path', 'content']),
  tool('edit_file', 'Replace one exact, unique substring of an existing file.', ['path', 'oldText', 'newText']),
];
const allowed = rel => safeInventoryPath(rel) && !privateFile(rel) &&
  !rel.split('/').some(p => /[. ]$|^(?:node_modules|con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(p));
function checkText(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_FILE || !text.isWellFormed() ||
      text.includes('\0') || text.includes('\ufffd') || blockingKinds(text).length) refuse('仅支持 64 KiB 内且不含密钥的文本，这个文件不能读写，请绕开它');
  return text;
}

// A call the model can put right itself (a wrong name, a text that is not unique, a file it may not open): it is told so and goes on.
// Nothing is read or written by such a call. Anything else (a tool that was not offered, a work copy that moved) ends the run.
class ToolError extends Error {}
const refuse = message => { throw new ToolError(message); };
// './src/a.js', 'src/' and '' are the ways models write src/a.js, src and the root; what is left still has to pass `allowed`.
const tidy = rel => (typeof rel === 'string' ? rel.replace(/^(?:\.\/)+/, '').replace(/(?<=[^/])\/$/, '') || '.' : rel);

// Writes are visible to subsequent tool turns, but a cancellation or a failed stream never publishes a partial answer.
function workspace(cwd, writable) {
  if (!cwd || !path.isAbsolute(cwd) || !fs.lstatSync(cwd).isDirectory()) throw Error('工作副本不正确');
  const root = fs.realpathSync(cwd), identity = fs.statSync(root), changes = new Map();
  function inspect(rel, directory = false) {
    const now = fs.lstatSync(root);
    if (!now.isDirectory() || now.dev !== identity.dev || now.ino !== identity.ino || fs.realpathSync(root) !== root)
      throw Error('工作副本位置已变化');
    if (directory && rel === '.') return { file: root, stat: now };
    if (!allowed(rel)) refuse('文件路径超出允许范围，只能用工作副本里的相对路径');
    const parts = rel.split('/');
    let file = root, stat;
    for (const [index, part] of parts.entries()) {
      file = path.join(file, part);
      stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      const dir = directory || index < parts.length - 1;
      if (stat.isSymbolicLink() || (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE))
        refuse('不支持链接、特殊文件或超过 64 KiB 的文件');
    }
    return { file, stat };
  }
  function run({ name, input }) {
    const rel = tidy(input.path);
    if (name === 'list_files') {
      const { file, stat } = inspect(rel, true);
      const names = new Set();
      if (stat) for (const d of fs.readdirSync(file, { withFileTypes: true })) {
        if (names.size >= 200) break;
        if ((d.isDirectory() || d.isFile()) && allowed(d.name)) names.add(d.name + (d.isDirectory() ? '/' : ''));
      }
      const prefix = rel === '.' ? '' : rel + '/';
      for (const key of changes.keys()) if (key.startsWith(prefix)) {
        const [first, next] = key.slice(prefix.length).split('/');
        names.add(first + (next ? '/' : ''));
      }
      return [...names].sort().join('\n');
    }
    const { file, stat } = inspect(rel);
    const original = stat ? checkText(fs.readFileSync(file, 'utf8')) : null;
    const current = changes.get(rel)?.text ?? original;
    if (name === 'read_file') return current ?? refuse('没有这个文件，可以先用 list_files 看看有哪些');
    if (!writable) throw Error('当前为只读模式');
    let text;
    if (name === 'write_file' && current === null) text = checkText(input.content);
    else if (name === 'edit_file' && current !== null) {
      const { oldText, newText } = input;
      if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string' || !current.includes(oldText) ||
          current.indexOf(oldText) !== current.lastIndexOf(oldText)) refuse('oldText 在文件里找不到，或出现了不止一次。请先读一遍文件，再多带几行上下文');
      text = checkText(current.replace(oldText, () => newText));
      if (!text.trim()) refuse('不能清空文件');
    } else refuse(current === null ? '没有这个文件，新建请用 write_file' : '文件已经有了，修改请用 edit_file');
    for (const key of changes.keys()) {
      if (key.startsWith(rel + '/') || rel.startsWith(key + '/')) refuse('文件与目录重名');
    }
    changes.set(rel, { original: changes.has(rel) ? changes.get(rel).original : original, text });
    return 'OK';
  }
  function commit() {
    for (const [rel, change] of changes) {
      const { file, stat } = inspect(rel);
      if ((stat ? fs.readFileSync(file, 'utf8') : null) !== change.original) throw Error('工作副本已有变化，请重新运行');
    }
    for (const [rel, { text }] of changes) {
      const { file, stat } = inspect(rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        fs.writeFileSync(tmp, text, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o600 });
        if (stat) fs.renameSync(tmp, file);
        else fs.linkSync(tmp, file);
      } finally { fs.rmSync(tmp, { force: true }); }
    }
  }
  return { run, commit };
}

function appendResults(protocol, history, turn, results) {
  const { actions, text } = turn;
  if (protocol === 'anthropic') {
    history.push({ role: 'assistant', content: [
      ...(text ? [{ type: 'text', text }] : []), ...actions.map(a => ({ type: 'tool_use', ...a })),
    ] }, { role: 'user', content: actions.map((a, i) => ({ type: 'tool_result', tool_use_id: a.id, content: results[i].text,
      ...(results[i].failed ? { is_error: true } : {}) })) });
  } else if (protocol === 'gemini') {
    history.push({ role: 'model', parts: turn.parts }, { role: 'user', parts: actions.map((a, i) => ({
      functionResponse: { name: a.name, ...(a.id ? { id: a.id } : {}), response: { [results[i].failed ? 'error' : 'result']: results[i].text } },
    })) });
  } else if (protocol === 'responses') {
    history.push(...turn.responseItems.filter(item => item.type === 'reasoning'),
      ...actions.map(a => ({ type: 'function_call', call_id: a.id, name: a.name, arguments: JSON.stringify(a.input) })),
      ...actions.map((a, i) => ({ type: 'function_call_output', call_id: a.id, output: results[i].text })));
  } else {
    history.push({ role: 'assistant', content: text || null, ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
      tool_calls: actions.map(a => ({ type: 'function', id: a.id, function: { name: a.name, arguments: JSON.stringify(a.input) } })) },
      ...actions.map((a, i) => ({ role: 'tool', tool_call_id: a.id, content: results[i].text })));
  }
}

async function runHttp(prompt, options) {
  const { mode = 'plan', cwd, secret, fetcher, stageRefs, timeout, signal: parent } = options;
  if (!['plan', 'text', 'write', 'review'].includes(mode) || options.browser) throw Error('直连模式不支持联网搜索和浏览器操作');
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('没有要发给 AI 的内容');
  const config = configOf(options.http);
  if (options.model && options.model !== config.model) throw Error('直连模型与已确认的型号不一致，请重新选择');
  const timer = AbortSignal.timeout(timeout);
  const signal = parent ? AbortSignal.any([parent, timer]) : timer;
  const work = ['write', 'review'].includes(mode) ? workspace(cwd, mode === 'write') : null;
  const available = work ? tools.slice(0, mode === 'write' ? 4 : 2) : [];
  const totals = { input: 0, output: 0, cached: 0, cacheWrite: 0, total: 0 };
  let missing = false, received = false, count = 0;
  const reported = () => received ? { ...totals, ...(missing ? { partial: true } : {}) } : null;
  try {
    signal.throwIfAborted();
    if (stageRefs && mode !== 'text') {
      const dir = work ? cwd : fs.mkdtempSync(path.join(os.tmpdir(), 'sa-direct-'));
      try { prompt += stageRefs(dir) || ''; }
      finally { if (!work) fs.rmSync(dir, { recursive: true, force: true }); }
    }
    const history = [config.protocol === 'gemini' ? { role: 'user', parts: [{ text: prompt }] } : { role: 'user', content: prompt }];
    for (let n = 0; n < MAX_TURNS; n++) {
      const turn = await streamTurn(config, { secret, history, fetcher, tools: available, signal,
        onExecuted: n ? undefined : options.onExecuted,
        onText(chunk) { options.onProgress?.(chunk); options.onText?.(chunk); options.onWords?.(chunk); },
        onUsage(usage) {
          if (!usage) missing = true;
          else {
            received = true;
            if (usage.partial) missing = true;
            for (const key of Object.keys(totals)) totals[key] += usage[key];
          }
        },
      });
      signal.throwIfAborted();
      if (!turn.actions.length) {
        if (!turn.text.trim()) throw Object.assign(Error('直连模型未返回正文'), { noReport: true });
        work?.commit();
        return { output: turn.text, tail: turn.text.slice(-120 * 1024), model: config.model, tokens: reported(),
          promptChars: prompt.length, effort: options.effortRecord || null, session: null, resumed: false };
      }
      const results = [];
      for (const action of turn.actions) {
        if (++count > MAX_CALLS || !available.some(t => t.name === action.name)) throw outOfRoom('工具未获授权或调用次数超限');
        options.onStep?.({ kind: 'tool', name: action.name });
        signal.throwIfAborted();
        try { results.push({ text: work.run(action) }); }
        catch (error) {
          if (!(error instanceof ToolError)) throw Error(error.code ? '工作副本文件操作失败' : error.message);
          results.push({ text: '没有做成：' + error.message, failed: true });
        }
      }
      appendResults(config.protocol, history, turn, results);
    }
    throw outOfRoom('直连工具循环超过 ' + MAX_TURNS + ' 轮，未保存改动');
  } catch (cause) {
    const error = parent?.aborted ? Object.assign(Error('已取消'), { aborted: true })
      : timer.aborted ? Object.assign(Error('API 调用超时'), { timedOut: true }) : cause;
    error.tokens = reported();
    throw error;
  }
}
module.exports = { runHttp, MAX_TURNS };
