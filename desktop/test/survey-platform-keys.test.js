'use strict';
// 调研层查 GitHub / 美国专利时带上设置里的钥匙（survey-sources.js platformTokens）：GitHub 没填就用已登录的账号，都没有就照旧匿名。
const test = require('node:test');
const assert = require('node:assert/strict');
const { platformTokens, PLATFORM_KEY_IDS, searchMultiPlatform, lookupFailureSolutions, fetchRepoReadme } = require('../src/survey-sources');

const GH = 'ghp_' + 'a'.repeat(36);
function recorder() {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), headers: { ...(init.headers || {}) } });
    const body = /patentsview/.test(url) ? { patents: [] } : /readme/i.test(url) ? { content: Buffer.from('# hi').toString('base64'), encoding: 'base64' } : { items: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetcher };
}

test('platform keys: the saved key wins, GitHub falls back to the signed-in account, junk and failures become anonymous', async () => {
  assert.deepEqual([...PLATFORM_KEY_IDS], ['github', 'patentsview']);
  const saved = { github: ' ' + GH + ' ', patentsview: 'pv-key-123' };
  let asked = 0;
  const signedIn = async () => { asked++; return 'gho_' + 'b'.repeat(36); };
  assert.deepEqual(await platformTokens({ keyOf: id => saved[id], signedIn }), { githubToken: GH, patentsKey: 'pv-key-123' });
  assert.equal(asked, 0, 'a saved GitHub key does not ask the account');
  assert.deepEqual(await platformTokens({ keyOf: () => null, signedIn }), { githubToken: 'gho_' + 'b'.repeat(36), patentsKey: null });
  assert.deepEqual(await platformTokens({ keyOf: () => { throw new Error('keychain locked'); }, signedIn: async () => { throw new Error('no gh'); } }),
    { githubToken: null, patentsKey: null });
  assert.deepEqual(await platformTokens({ keyOf: () => 'has space\nnewline', signedIn: () => null }), { githubToken: null, patentsKey: null });
  assert.deepEqual(await platformTokens(), { githubToken: null, patentsKey: null });
});

test('the platform search sends the GitHub token and the PatentsView key, and nothing without them', async () => {
  for (const tokens of [{ githubToken: GH, patentsKey: 'pv-key-123' }, {}]) {
    const { calls, fetcher } = recorder();
    await searchMultiPlatform({ goal: 'robot gripper patent', queries: ['robot gripper'], platforms: ['github_repos', 'github_issues', 'uspto_patents'], fetcher, tokens });
    const gh = calls.filter(c => c.url.startsWith('https://api.github.com/'));
    const pv = calls.filter(c => c.url.includes('patentsview'));
    assert.ok(gh.length >= 2 && pv.length >= 1, 'both platforms were searched');
    for (const c of gh) assert.equal(c.headers.Authorization, tokens.githubToken ? 'Bearer ' + GH : undefined);
    for (const c of pv) assert.equal(c.headers['X-Api-Key'], tokens.patentsKey || undefined);
  }
});

test('the failure lookup and README reading use the GitHub token too', async () => {
  const { calls, fetcher } = recorder();
  await lookupFailureSolutions('RuntimeError: CUDA out of memory while allocating tensor', { fetcher, tokens: { githubToken: GH } });
  await fetchRepoReadme('octo/demo', { fetcher, githubToken: GH });
  const gh = calls.filter(c => c.url.startsWith('https://api.github.com/'));
  assert.ok(gh.length >= 2);
  for (const c of gh) assert.equal(c.headers.Authorization, 'Bearer ' + GH);
});

test('the survey settings keep the GitHub and PatentsView keys in the keychain, and the floors pass them on', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
  const { Secrets } = require('../src/secrets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cipherKey = crypto.randomBytes(32);
  const shim = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      const nonce = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', cipherKey, nonce);
      return Buffer.concat([nonce, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
    },
  };
  const credentials = new Secrets(path.join(dir, 'keys.json'), shim, { platform: 'linux' });
  const handlers = new Map();
  const { calls, fetcher } = recorder();
  let signedIn = 'gho_' + 'c'.repeat(36);
  const folder = path.join(dir, 'project'); fs.mkdirSync(folder);
  const app = require('../src/floor-actions').register({
    dataDir: dir, handle: (k, fn) => handlers.set(k, fn), projectInfo: () => ({ folder }), credentials, fetcher,
    githubToken: async () => signedIn,
    settings: { roles: {}, projects: [], notesVault: () => null, surveyPapers: 8, surveyDepth: 'standard', surveyEngine: 'papers-only', scholarSearch: false },
    agents: () => [], send() {}, notify() {},
  });
  const papers = (...args) => handlers.get('papers:settings')(...args);
  const errorText = 'RuntimeError: CUDA out of memory while allocating tensor';

  // Nothing saved: the signed-in GitHub account is used.
  await app.research.lookupFailure(errorText);
  let gh = calls.splice(0).filter(c => c.url.startsWith('https://api.github.com/'));
  assert.ok(gh.length && gh.every(c => c.headers.Authorization === 'Bearer ' + signedIn));

  // A saved key wins, and the page only learns that one is saved.
  for (const [id, key] of [['github', GH], ['patentsview', 'pv-key-123']]) {
    const view = await papers('key-save', id, key);
    assert.equal(view.keys[id], true);
    assert.doesNotMatch(JSON.stringify(view), /ghp_|pv-key/);
  }
  await app.research.lookupFailure(errorText);
  gh = calls.splice(0).filter(c => c.url.startsWith('https://api.github.com/'));
  assert.ok(gh.length && gh.every(c => c.headers.Authorization === 'Bearer ' + GH));

  // Removed and signed out: anonymous, as before.
  await papers('key-remove', 'github');
  signedIn = null;
  await app.research.lookupFailure(errorText);
  gh = calls.splice(0).filter(c => c.url.startsWith('https://api.github.com/'));
  assert.ok(gh.length && gh.every(c => c.headers.Authorization === undefined));
  assert.equal((await papers('view')).keys.github, false);
  await assert.rejects(papers('key-save', 'not-a-platform', 'x'), /refused/);
});
