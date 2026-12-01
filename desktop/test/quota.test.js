'use strict';
// What is left of each vendor's subscription (quota.js): where the sign-in is read, what is sent where, and how answers become bars.
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

const quota = require('../src/quota');
const { QuotaReadings } = require('../src/quota-readings');

test('concurrent quota readers await the same first answer, cache errors and can refresh explicitly', async () => {
  let now = 100, calls = 0, answer;
  const cache = new QuotaReadings(() => { calls++; return new Promise(resolve => { answer = resolve; }); }, () => now);
  const first = cache.read('claude');
  assert.equal(cache.read('claude'), first);
  assert.equal(cache.read('claude', true), first);
  await Promise.resolve();
  const ok = { status: 'ok', windows: [{ label: '本周', usedPercent: 60, resetsAt: 3600100 }] };
  answer(ok);
  assert.equal(await first, ok);
  assert.equal(await cache.read('claude'), ok);
  now += 5 * 60000;
  const refresh = cache.read('claude');
  await Promise.resolve();
  const unavailable = { status: 'unavailable', message: '请登录' };
  answer(unavailable);
  assert.equal(await refresh, unavailable);
  now += 10 * 60000;
  assert.equal(await cache.read('claude'), unavailable);
  assert.equal(calls, 2);
  const forced = cache.read('claude', true);
  await Promise.resolve();
  answer(ok);
  assert.equal(await forced, ok);
  assert.equal(calls, 3);
});

test('routing, throttling and patrol use the same tightest subscription window', async () => {
  const now = 100, reset = now + 3600000;
  const cache = new QuotaReadings(async id => ({ status: 'ok', windows: [
    { label: '短窗口', usedPercent: 50, resetsAt: null },
    { label: '本周', usedPercent: id === 'codex' ? 92 : 50, resetsAt: reset },
  ] }), () => now);
  const ids = ['claude', 'codex'];
  await Promise.all(ids.map(id => cache.read(id)));
  assert.equal(cache.low('claude'), null);
  assert.deepEqual(cache.forRouting(ids), {
    claude: { left: 50, hours: null, label: '短窗口', at: now,
      windows: [{ label: '短窗口', left: 50, hours: null }, { label: '本周', left: 50, hours: 1 }] },
    codex: { left: 8, hours: 1, label: '本周', at: now,
      windows: [{ label: '短窗口', left: 50, hours: null }, { label: '本周', left: 8, hours: 1 }] },
  });
  assert.deepEqual(cache.lowReadings(), [{ id: 'codex', at: now, left: 8, resetsAt: reset, label: '本周' }]);
  const notifications = [];
  const notify = id => notifications.push(id);
  assert.deepEqual(cache.throttled(ids, () => true, notify), []);
  assert.deepEqual(cache.throttled(ids, () => false, notify), ['codex']);
  assert.deepEqual(cache.throttled(ids, () => false, notify), ['codex']);
  assert.deepEqual(notifications, ['codex']);
});

function fakeFetch(answer, seen) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers });
    const { status = 200, body = {} } = typeof answer === 'function' ? answer(url) : answer;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

const HOME = '/home/u';
const files = map => async file => { if (file in map) return map[file]; throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };

test('claude: keychain first on macOS, the token goes only to Anthropic, windows and per-model weeks become bars', async () => {
  const seen = [];
  const services = [];
  const creds = JSON.stringify({ claudeAiOauth: { accessToken: 'tok-1', refreshToken: 'r', subscriptionType: 'max' } });
  const q = await quota.read('claude', {
    env: {}, home: HOME, platform: 'darwin', readFile: files({}),
    readKeychain: async s => { services.push(s); return creds; },
    fetch: fakeFetch({ body: {
      five_hour: { utilization: 38.4, resets_at: '2026-11-23T15:00:00Z' },
      seven_day: { utilization: 71, resets_at: '2026-11-27T09:00:00Z' },
      seven_day_opus: { utilization: 12, resets_at: null },
      limits: [{ kind: 'weekly_scoped', percent: 50, scope: { model: { display_name: 'Fable' } } }],
      extra_usage: { is_enabled: true, used_credits: 250, monthly_limit: 1000 },
    } }, seen),
  });
  assert.deepEqual(services, ['Claude Code-credentials']);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.anthropic.com/api/oauth/usage');
  assert.equal(seen[0].headers.Authorization, 'Bearer tok-1');
  assert.equal(q.status, 'ok');
  assert.equal(q.plan, 'max');
  assert.deepEqual(q.windows.map(w => [w.label, w.usedPercent]),
    [['5 小时', 38], ['本周', 71], ['本周 · Opus', 12], ['本周 · Fable', 50], ['额外用量（本月）', 25]]);
  assert.equal(q.windows[0].resetsAt, Date.parse('2026-11-23T15:00:00Z'));
  assert.ok(!JSON.stringify(q).includes('tok-1'), 'the token never comes back');
});

test('claude: the credentials file elsewhere (CLAUDE_CONFIG_DIR); expired sign-in and no sign-in say what to do', async () => {
  const dir = '/cfg/claude';
  const file = path.join(dir, '.credentials.json');
  const seen = [];
  const expired = await quota.read('claude', { env: { CLAUDE_CONFIG_DIR: dir }, home: HOME, platform: 'linux',
    readFile: files({ [file]: JSON.stringify({ claudeAiOauth: { accessToken: 'tok-2' } }) }), fetch: fakeFetch({ status: 401 }, seen) });
  assert.equal(seen[0].headers.Authorization, 'Bearer tok-2');
  assert.equal(expired.status, 'error');
  assert.match(expired.message, /重新登录/);

  let tokenFile = JSON.stringify({ claudeAiOauth: { accessToken: 'tok-old', refreshToken: 'ref-1', expiresAt: 1 } });
  let refreshed = 0;
  const refreshedReads = [];
  const recovered = await quota.read('claude', {
    env: { CLAUDE_CONFIG_DIR: dir }, home: HOME, platform: 'linux',
    readFile: async p => (p === file ? tokenFile : ''),
    refreshClaude: async () => {
      refreshed++;
      tokenFile = JSON.stringify({ claudeAiOauth: { accessToken: 'tok-new', refreshToken: 'ref-2', expiresAt: Date.now() + 3600_000 } });
      return true;
    },
    fetch: fakeFetch({ body: { five_hour: { utilization: 10 }, seven_day: { utilization: 20 } } }, refreshedReads),
  });
  assert.equal(refreshed, 1);
  assert.equal(refreshedReads[0].headers.Authorization, 'Bearer tok-new');
  assert.equal(recovered.status, 'ok');
  assert.deepEqual(recovered.windows.map(w => [w.label, w.usedPercent]), [['5 小时', 10], ['本周', 20]]);

  const none = await quota.read('claude', { env: {}, home: HOME, platform: 'linux', readFile: files({}), fetch: () => assert.fail('no request') });
  assert.equal(none.status, 'unavailable');
  assert.match(quota.claudeKeychainService({ CLAUDE_CONFIG_DIR: dir }), /^Claude Code-credentials-[0-9a-f]{8}$/);
});

test('codex: auth.json under CODEX_HOME, the account id header, window lengths decide the labels', async () => {
  const seen = [];
  const auth = path.join('/c', 'auth.json');
  const q = await quota.read('codex', { env: { CODEX_HOME: '/c' }, home: HOME, platform: 'linux',
    readFile: files({ [auth]: JSON.stringify({ tokens: { access_token: 'tok-3', account_id: 'acc' } }) }),
    fetch: fakeFetch({ body: { plan_type: 'plus', rate_limit: {
      primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_at: 1795000000 },
      secondary_window: { used_percent: 90.6, limit_window_seconds: 604800, reset_at: 1795500000 } } } }, seen) });
  assert.equal(seen[0].url, 'https://chatgpt.com/backend-api/wham/usage');
  assert.equal(seen[0].headers.Authorization, 'Bearer tok-3');
  assert.equal(seen[0].headers['ChatGPT-Account-Id'], 'acc');
  assert.deepEqual(q.windows.map(w => [w.label, w.usedPercent, w.resetsAt]), [['5 小时', 20, 1795000000000], ['本周', 91, 1795500000000]]);
  assert.equal(q.plan, 'plus');
});

test('codex: a free plan without lengths is monthly; an API-key login has no subscription quota', async () => {
  assert.deepEqual(quota.codexWindows({ plan_type: 'free', rate_limit: { primary_window: { used_percent: 5 } } }).map(w => w.label), ['本月']);
  const auth = path.join(HOME, '.codex', 'auth.json');
  const q = await quota.read('codex', { env: {}, home: HOME, platform: 'linux', readFile: files({ [auth]: JSON.stringify({ OPENAI_API_KEY: 'sk' }) }),
    fetch: () => assert.fail('no request') });
  assert.equal(q.status, 'unavailable');
  assert.match(q.message, /API Key/);
});

test('antigravity: never asked below 1.1.11 (it would spend quota); the JSON envelope becomes bars, disabled pools are left out', async () => {
  const calls = [];
  const old = await quota.read('antigravity', { runAgy: async args => { calls.push(args); return { stdout: 'agy 1.1.10\n', stderr: '' }; } });
  assert.equal(old.status, 'unavailable');
  assert.deepEqual(calls, [['--version']]);
  const envelope = JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
    { name: 'Gemini', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-11-28T00:00:00Z' }] },
    { name: 'Claude', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 0.1 }, { id: 'x', window: 'weekly', remaining_fraction: 1, disabled: true }] },
  ] } } });
  const runs = [];
  const q = await quota.read('antigravity', { runAgy: async args => {
    runs.push(args);
    return args[0] === '--version' ? { stdout: '1.4.2', stderr: '' } : { stdout: 'noise\n' + envelope + '\n', stderr: '' };
  } });
  assert.deepEqual(runs[1], [...quota.AGY_ARGS]);
  assert.ok(!runs[1].includes('--disable-slash-commands'), '/usage must stay a command, not a billed prompt');
  assert.deepEqual(q.windows.map(w => [w.label, w.usedPercent, w.group]), [['Gemini · 本周', 25, 'Gemini'], ['Claude · 5 小时', 90, 'Claude']]);
  assert.equal(quota.parseAgyUsage('{"status":"ERROR"}'), null);
});

test('only the three providers with a verified way are read; a network failure is a plain message', async () => {
  await assert.rejects(quota.read('kimi', {}), /unknown provider/);
  const auth = path.join(HOME, '.codex', 'auth.json');
  const q = await quota.read('codex', { env: {}, home: HOME, platform: 'linux',
    readFile: files({ [auth]: JSON.stringify({ tokens: { access_token: 't' } }) }), fetch: async () => { throw new Error('ECONNRESET'); } });
  assert.equal(q.status, 'error');
  assert.match(q.message, /代理/);
  assert.ok(quota.versionAtLeast('agy version 1.1.11 (abc)', '1.1.11'));
  assert.ok(!quota.versionAtLeast('1.0.99', '1.1.11'));
});

test('antigravity: the three pools agy 1.5.15 reports (from a real Mac, no account data) become three groups', () => {
  const groups = [
    { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.7956159710884094 },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.7365191578865051 }] },
    { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.48024439811706543 },
      { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 }] },
    { name: 'Gemini 4 Argon', buckets: [{ id: 'gemini-argon-wtu-weekly', name: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remaining_fraction: 1 }] },
  ];
  const windows = quota.parseAgyUsage(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } }));
  assert.deepEqual(windows.map(w => [w.group, w.label, w.usedPercent]), [
    ['Gemini Models', 'Gemini Models · 本周', 20], ['Gemini Models', 'Gemini Models · 5 小时', 26],
    ['Claude and GPT models', 'Claude and GPT models · 本周', 52], ['Claude and GPT models', 'Claude and GPT models · 5 小时', 0],
    ['Gemini 4 Argon', 'Gemini 4 Argon · 本周', 0]]);
});
