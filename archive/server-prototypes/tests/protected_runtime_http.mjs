// Real pinned kernel HTTP/reducer/store with a temporary local transport host.
// No production home, Lark connection, external search or model execution.
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
const [fixture, python, driver] = process.argv.slice(2);
const load = p => import(pathToFileURL(join(fixture, p)).href);
const { empty } = await load('kernel/evolve.ts');
const { decide } = await load('kernel/decide.ts');
const { commit } = await load('kernel/store.ts');
const { cardView, configuration } = await load('kernel/query.ts');
const { digest, credential } = await load('kernel/credentials.ts');
const { stateOf } = await load('kernel/state.ts');
const { createHandler } = await load('kernel/http.ts');
process.umask(0o077);
const home = mkdtempSync(join(tmpdir(), 'athena-contract-'));
const path = join(home, 'hub.db');
const db = new DatabaseSync(path);
const env = { secret: 'synthetic-protected-http-test', publicUrl: '' };
let view = empty(db), nextCalls = 0, server;
// The pinned host projects legacy SQL views from this exact schema. This
// temporary host applies the same column mapping for the real stateOf reader.
db.function('card_token', { deterministic: true }, (id, at) => credential(env, 'card', id, at));
const schema = readFileSync(join(fixture, 'kernel/schema.sql'), 'utf8');
for (const [, table, body] of schema.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g)) {
  const columns = [...body.matchAll(/^  (\w+) (?:INTEGER|TEXT)/gm)].map(([, column]) => column);
  const selected = columns.map(column => column === 'token'
    ? "card_token(json_extract(data,'$.id'),json_extract(data,'$.created_at')) AS token"
    : `json_extract(data,'$.${column}') AS ${column}`);
  db.exec(`CREATE VIEW ${table} AS SELECT ${selected.join(',')} FROM projections WHERE collection='${table}'`);
}
function dispatch(type, args) {
  const result = decide(view, { type, args }, Date.now(), env);
  view = commit(db, view, () => result.facts);
  return result.value;
}
try {
  dispatch('rules', [{ timezone: 'UTC', askFirst: [], elsewhere: [],
    sources: { lab: { name: 'Synthetic source' } },
    agents: { planner: { name: 'Synthetic planner', worker: 'planning', use: 'command', command: ['/bin/false'], access: 'read' } },
    channels: { athena: { name: 'Synthetic channel', answerers: ['ou_decision_owner'] } },
    rules: [{ name: 'planner', when: { source: 'lab', types: ['planning.start'] }, to: 'planner',
      cwd: '/tmp', group: 'synthetic-planning', parallel: 1, tell: 'never' }] }]);
  for (const [kind, name] of [['source', 'lab'], ['worker', 'planning'], ['channel', 'athena'], ['owner', 'owner']]) {
    dispatch('key', [kind, name, digest('synthetic-' + kind)]);
  }
  const handler = createHandler({ now: Date.now, view: () => view, environment: env,
    commit: '22312e16419fc9f542a58044cfbb76f4aec80623', dispatch,
    state: (now, before) => stateOf(now, before, configuration(view), {
      all: (sql, params = []) => db.prepare(sql).all(...params),
      view: card => cardView(card, env), unrouted: () => [] }),
    wait: () => Promise.resolve() });
  server = createServer(async (req, res) => {
    try {
      if (req.url.startsWith('/v1/cards/next')) { nextCalls++; throw Error('global next forbidden'); }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const request = new Request('http://127.0.0.1' + req.url,
        { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) });
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500); res.end('synthetic host failure');
    }
  });
  await new Promise((resolve, reject) => { server.listen(0, '127.0.0.1', resolve); server.once('error', reject); });
  const code = await new Promise((resolve, reject) => {
    const child = spawn(python, [driver, 'http://127.0.0.1:' + server.address().port, path], { stdio: 'inherit' });
    child.once('exit', resolve); child.once('error', reject);
  });
  if (code !== 0 || nextCalls !== 0) throw Error('protected runtime contract failed');
  console.log('GLOBAL_NEXT_CALLS=0');
} finally {
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  db.close(); rmSync(home, { recursive: true, force: true });
}
