'use strict';
// The MCP server an AI program starts to use the person's own servers (server-bridge.js writes this file next to the app's data and
// gives the program its command line). It knows nothing itself: the tools and every call go to the app over 127.0.0.1 with this
// run's token; the app decides, asks the person and does the work. Plain Node only: no packages.

const http = require('node:http');

const [HOST, PORT] = String(process.env.SUPER_AGENT_SERVERS || '').split(':');
const TOKEN = process.env.SUPER_AGENT_SERVERS_TOKEN || '';
const ALIVE_MS = 10000;   // programs give up on a silent call after a minute or so; a word now and then keeps it open

function app(path, body) {
  return new Promise(resolve => {
    const text = JSON.stringify(body || {});
    const req = http.request({ host: HOST, port: Number(PORT), path, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'x-token': TOKEN } }, res => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', c => { out += c; });
      res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve({ error: '软件没有正常回应' }); } });
    });
    req.on('error', () => resolve({ error: '连不上 Super Agent（软件可能关了）' }));
    req.end(text);
  });
}

const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

async function handle(msg) {
  if (msg.method === 'initialize') {
    return { protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'super-agent-servers', version: '1.0.0' } };
  }
  if (msg.method === 'ping') return {};
  if (msg.method === 'tools/list') return { tools: (await app('/tools')).tools || [] };
  if (msg.method !== 'tools/call') return undefined;
  const params = msg.params || {}, progressToken = params._meta && params._meta.progressToken;
  let n = 0;
  const alive = progressToken === undefined ? null
    : setInterval(() => write({ method: 'notifications/progress', params: { progressToken, progress: ++n, message: '还在进行' } }), ALIVE_MS);
  try {
    const r = await app('/act', { tool: String(params.name || ''), args: params.arguments || {} });
    return { content: [{ type: 'text', text: r.error ? '出错：' + r.error : String(r.text || '好了') }], isError: Boolean(r.error) };
  } finally { clearInterval(alive); }
}

function serve() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id === undefined || msg.id === null) continue;   // a notification
      handle(msg).then(result => write(result === undefined ? { id: msg.id, error: { code: -32601, message: 'Method not found' } } : { id: msg.id, result }),
        error => write({ id: msg.id, error: { code: -32000, message: String(error && error.message || error) } }));
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
if (require.main === module) serve();
