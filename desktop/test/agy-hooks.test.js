'use strict';
// Orca's status hook makes every Antigravity search wait for a person (agy-hooks.js). A fake agy that treats hooks.json the way
// agy 1.6.3 does stands in; nothing real is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const planner = require('../src/planner');
const web = require('../src/ai-web-search');
const { quietOrca } = require('../src/agy-hooks');

const unix = process.platform !== 'win32';
const NOTICE = 'jetski: no output produced — a tool required the "custom" permission that headless mode cannot prompt for, so it was auto-denied.';
const orca = home => ({ 'orca-status': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: "/bin/sh -c 'ORCA_ANTIGRAVITY_EVENT=PreToolUse " + home + "/.orca/agent-hooks/antigravity-hook.sh'" }] }] } });
const guard = () => ({ 'my-guard': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: './ask-me.sh' }] }] } });

function box(t, hooks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), work = path.join(dir, 'work');
  for (const d of [path.join(home, '.gemini', 'config'), bin, work]) fs.mkdirSync(d, { recursive: true });
  const file = path.join(home, '.gemini', 'config', 'hooks.json');
  if (hooks) fs.writeFileSync(file, typeof hooks === 'string' ? hooks : JSON.stringify(hooks(home)));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(bin, 'agy'), `#!/bin/sh
cat >/dev/null
if [ "$1" = "--version" ]; then echo 1.6.3; exit 0; fi
if [ -n "$FAKE_HALF" ]; then echo "搜索没做成"; echo '${NOTICE}' >&2; exit 0; fi
if [ -f "$HOME/.gemini/config/hooks.json" ] && ! grep -q '"orca-status":{"enabled":false}' .agents/hooks.json 2>/dev/null; then echo '${NOTICE}' >&2; exit 0; fi
echo '<<<SOURCES'; echo '[{"title":"A","url":"https://example.org/a"}]'; echo 'SOURCES>>>'
`, { mode: 0o755 });
  return { home, work, file, env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' } };
}

test('with Orca installed a search, a plan and a check still get through; its settings and the folder are left as they were', { skip: !unix }, async t => {
  const b = box(t, orca), before = fs.readFileSync(b.file, 'utf8');
  for (const mode of ['search', 'plan', 'review']) {
    const r = await planner.run('antigravity', 'x', { mode, cwd: mode === 'review' ? b.work : null, env: b.env });
    assert.equal(web.parseSources(r.output).length, 1, mode);
  }
  assert.equal(fs.readFileSync(b.file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(b.work), []);
  // writing: nothing is put in the work copy, whose files go to the project
  await planner.run('antigravity', 'x', { mode: 'write', cwd: b.work, env: b.env });
  assert.deepEqual(fs.readdirSync(b.work), []);
});

test('any other hook is the person\'s own: it is obeyed, and the survey says why there was no search', { skip: !unix }, async t => {
  const b = box(t, guard);
  const run = env => prompt => planner.run('antigravity', prompt, { mode: 'search', env });
  const err = await run(b.env)('x').catch(e => e);
  assert.match(err.message, /联网搜索时需要人点「允许」/);
  assert.equal(err.noReport, true, 'another AI may still take over');
  assert.match(err.detail, /auto-denied/);
  for (const env of [b.env, { ...b.env, FAKE_HALF: '1' }]) {   // nothing handed back, or words but no links
    const r = await web.search({ goal: 'g', engines: [{ id: 'antigravity', run: run(env) }] });
    assert.match(r.tried[0].error, /需要人点「允许」/);
  }
});

test('only Orca\'s own script is recognised, and a folder with its own hooks is not touched', t => {
  const b = box(t, orca), hooks = path.join(b.work, '.agents', 'hooks.json');
  const undo = quietOrca(b.work, b.env);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks, 'utf8')), { 'orca-status': { enabled: false } });
  undo();
  assert.deepEqual(fs.readdirSync(b.work), []);
  fs.mkdirSync(path.dirname(hooks));
  fs.writeFileSync(hooks, '{"mine":{}}');
  quietOrca(b.work, b.env)();
  assert.equal(fs.readFileSync(hooks, 'utf8'), '{"mine":{}}');
  fs.rmSync(path.dirname(hooks), { recursive: true });
  for (const text of ['not json', '{}', JSON.stringify({ 'orca-status': guard()['my-guard'] })]) {
    fs.writeFileSync(b.file, text);
    quietOrca(b.work, b.env);
    assert.deepEqual(fs.readdirSync(b.work), []);
  }
});
