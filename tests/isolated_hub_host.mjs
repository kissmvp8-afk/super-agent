// A throwaway hub for rehearsals: the pinned upstream kernel (reducer, store, HTTP
// handler, state reader) over a real SQLite file, on a loopback port of its own.
// Synthetic keys and names only. No production home, Lark connection or model.
//
//   node isolated_hub_host.mjs <patched fixture dir> <home dir> <config json>
//
// config: { port, operator, source, rule, keys: {source, worker, channel, owner} }
// Prints one JSON line {"ready":true,"port":N,"db":"..."} and then serves until
// stdin closes. The global card queue is refused and counted; /__rehearsal/bump
// makes a real, harmless hub write so a test can move the projection on.
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [fixture, home, rawConfig] = process.argv.slice(2);
const config = JSON.parse(rawConfig);
const load = p => import(pathToFileURL(join(fixture, p)).href);
const { empty } = await load('kernel/evolve.ts');
const { decide } = await load('kernel/decide.ts');
const { commit } = await load('kernel/store.ts');
const { cardView, configuration } = await load('kernel/query.ts');
const { digest, credential } = await load('kernel/credentials.ts');
const { stateOf } = await load('kernel/state.ts');
const { createHandler } = await load('kernel/http.ts');
process.umask(0o077);
const path = join(home, 'hub.db');
const db = new DatabaseSync(path);
const env = { secret: 'rehearsal-hub-host', publicUrl: '' };
let view = empty(db), nextCalls = 0, bumps = 0, server;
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
dispatch('rules', [{ timezone: 'UTC', askFirst: [], elsewhere: [],
  sources: { [config.source]: { name: 'Rehearsal source' } },
  agents: { planner: { name: 'Rehearsal planner', worker: 'planning', use: 'command', command: ['/bin/false'], access: 'read' } },
  channels: { athena: { name: 'Rehearsal channel', answerers: [config.operator] } },
  rules: [{ name: config.rule, when: { source: config.source, types: ['planning.start'] }, to: 'planner',
    cwd: '/tmp', group: 'rehearsal-resource-review', parallel: 1, tell: 'never' }] }]);
for (const [kind, name] of [['source', config.source], ['worker', 'planning'], ['channel', 'athena'], ['owner', 'owner']]) {
  dispatch('key', [kind, name, digest(config.keys[kind])]);
}
const handler = createHandler({ now: Date.now, view: () => view, environment: env,
  commit: '22312e16419fc9f542a58044cfbb76f4aec80623', dispatch,
  state: (now, before) => stateOf(now, before, configuration(view), {
    all: (sql, params = []) => db.prepare(sql).all(...params),
    view: card => cardView(card, env), unrouted: () => [] }),
  wait: () => Promise.resolve() });
server = createServer(async (req, res) => {
  try {
    if (req.url.startsWith('/v1/cards/next')) {
      nextCalls++; writeFileSync(join(home, 'global-next-calls'), String(nextCalls));
      throw Error('global next forbidden');
    }
    if (req.url === '/__rehearsal/bump' && req.method === 'POST') {
      bumps++; dispatch('key', ['worker', 'bump-' + bumps, digest('bump-' + bumps)]);
      res.writeHead(200); res.end('{"ok":true}'); return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = new Request('http://127.0.0.1' + req.url,
      { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) });
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500); res.end('rehearsal host failure');
  }
});
await new Promise((resolve, reject) => { server.listen(config.port ?? 0, '127.0.0.1', resolve); server.once('error', reject); });
console.log(JSON.stringify({ ready: true, port: server.address().port, db: path }));
process.stdin.resume();
await new Promise(resolve => { process.stdin.on('end', resolve); process.on('SIGTERM', resolve); });
server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close();
