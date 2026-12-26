import { experience, leaderboard } from './experience.js';
// 愚公投稿口：让没有 GitHub 账号的 Super Agent 用户也能投稿（部署见同目录 README.md）。
//
// 软件把已经脱敏、已经由本人确认的一份投稿签名后发到这里；这里只做「代开合并请求」这一件事：
//   1. 核对签名（每台电脑第一次投稿时生成的 Ed25519 投稿钥匙）、时间（10 分钟内）、没有重放；
//   2. 核对文件名、分支名、标题、大小，专家卡片的作者必须是这把钥匙对应的「anon-<16 位>」，别人冒充不了；
//   3. 限额：每把钥匙每天 5 次、每个网络地址每天 10 次、全站每天 100 次；
//   4. 用愚公机器人（GitHub App）在愚公仓库里建分支、放文件、开合并请求。
// 格式检查（三项说明、四节经验、标题）仍由愚公自己的检查程序做，收录仍由维护方审核；这里不判断内容好坏。
// 补齐重交（resubmit）只认当初投稿的那把钥匙，只改那一份文件和合并请求的标题、描述。
//
// 需要的设置（wrangler secret / vars）：APP_ID、APP_PRIVATE_KEY（GitHub App 私钥 PEM，PKCS#1 或 PKCS#8 都行）、
// INSTALLATION_ID、REPO（默认 kissmvp8-afk/Yu-Gong）、BRANCH（默认 main）；KV 绑定 INBOX。

const PATH = /^(modules\/m-[0-9a-f]{16}\.json|roles\/r-[0-9a-f]{16}\.json|lessons\/[0-9a-f]{20}\.md)$/;
const TITLE = /^\[(模块|角色|经验)\] \S/;
const KIND = { modules: '模块', roles: '角色', lessons: '经验' };
const EXPERT = /^专家公寓 · [a-f0-9]{16} · v[1-9]\d{0,5} · @([a-z\d-]{1,39}) · (?:first|r-[a-f0-9]{16})$/i;
export const LIMITS = Object.freeze({ key: 5, ip: 10, all: 100, content: 1024 * 1024, body: 60000, title: 80, skew: 10 * 60 * 1000 });

class Refused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const enc = new TextEncoder();
const b64 = bytes => {
  const all = new Uint8Array(bytes);
  let text = '';
  for (let i = 0; i < all.length; i += 0x8000) text += String.fromCharCode(...all.subarray(i, i + 0x8000));
  return btoa(text);
};
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const b64url = bytes => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = text => unb64(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4));
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async data => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
const day = now => new Date(now).toISOString().slice(0, 10);

// The author id the app shows as 「匿名投稿者 #xxxx」: the first 16 hex digits of SHA-256 over the raw 32-byte public key.
export async function anonId(publicKey) {
  const raw = unb64url(publicKey);
  if (raw.length !== 32) throw new Refused('投稿钥匙格式不对');
  return 'anon-' + (await sha256(raw)).slice(0, 16);
}

async function verify(envelope, now) {
  if (!envelope || typeof envelope.payload !== 'string' || typeof envelope.key !== 'string' || typeof envelope.signature !== 'string') throw new Refused('投稿格式不对');
  if (envelope.payload.length > LIMITS.content * 2 + LIMITS.body + 4096) throw new Refused('投稿太大', 413);
  let key;
  try { key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: envelope.key }, { name: 'Ed25519' }, false, ['verify']); }
  catch { throw new Refused('投稿钥匙格式不对'); }
  let ok = false;
  try { ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, unb64(envelope.signature), enc.encode(envelope.payload)); } catch { ok = false; }
  if (!ok) throw new Refused('签名对不上', 401);
  let payload;
  try { payload = JSON.parse(envelope.payload); } catch { throw new Refused('投稿格式不对'); }
  if (!payload || typeof payload !== 'object' || !Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > LIMITS.skew) throw new Refused('电脑时间和标准时间差太多，请校准后重试');
  return { payload, author: await anonId(envelope.key), seen: await sha256(envelope.signature) };
}

function texts(p) {
  for (const [field, limit] of [['title', LIMITS.title], ['body', LIMITS.body], ['content', LIMITS.content]]) {
    if (typeof p[field] !== 'string' || !p[field].length || p[field].length > limit) throw new Refused('投稿的' + { title: '标题', body: '说明', content: '内容' }[field] + '缺失或过长');
  }
  if (/[\u0000-\u001f\u007f]/.test(p.title) || !TITLE.test(p.title)) throw new Refused('标题要写成「[模块|角色|经验] 主题」');
}

// Experts carry their author in the summary; through the inbox that author must be this key, so nobody can publish as someone else.
function checkAuthor(file, content, author) {
  if (!file.startsWith('roles/')) return;
  let role;
  try { role = JSON.parse(content); } catch { throw new Refused('角色文件不是合法 JSON'); }
  const m = EXPERT.exec(role?.summary || '');
  if (m && m[1].toLowerCase() !== author) throw new Refused('专家卡片的作者和投稿钥匙对不上', 403);
}

function checkFile(p) {
  if (typeof p.file !== 'string' || !PATH.test(p.file)) throw new Refused('只能交 modules/、roles/、lessons/ 下规定名称的文件');
  const [dir, name] = p.file.split('/');
  if (!p.title.startsWith('[' + KIND[dir] + ']')) throw new Refused('标题的类别和文件不一致');
  const branch = { modules: 'module-', roles: 'role-', lessons: 'lesson-' }[dir] + name.replace(/^[mr]-/, '').replace(/\.(json|md)$/, '');
  return branch;
}

// ---- GitHub App ------------------------------------------------------------------------------------------------------------------
function der(tag, body) {
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255];
  return Uint8Array.from([tag, ...len, ...body]);
}
// GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto only reads PKCS#8, so wrap it.
export function pkcs8(pem) {
  const body = unb64(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  if (!/BEGIN RSA PRIVATE KEY/.test(pem)) return body;
  const algorithm = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return der(0x30, [...Uint8Array.from([0x02, 0x01, 0x00]), ...algorithm, ...der(0x04, body)]);
}

async function appToken(env, now) {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(env.APP_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const seconds = Math.floor(now / 1000);
  const part = obj => b64url(enc.encode(JSON.stringify(obj)));
  const unsigned = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({ iat: seconds - 60, exp: seconds + 540, iss: String(env.APP_ID) });
  const jwt = unsigned + '.' + b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned)));
  const res = await github(env, jwt, 'POST', `/app/installations/${env.INSTALLATION_ID}/access_tokens`);
  return res.token;
}

async function github(env, token, method, endpoint, body) {
  const res = await (env.fetch || fetch)('https://api.github.com' + endpoint, {
    method,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'yugong-inbox', 'X-GitHub-Api-Version': '2022-11-28',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const error = new Error('GitHub ' + method + ' ' + endpoint + ': ' + res.status);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

// ---- limits ----------------------------------------------------------------------------------------------------------------------
async function spend(env, keys) {
  const counts = await Promise.all(keys.map(async ([k]) => Number(await env.INBOX.get(k)) || 0));
  keys.forEach(([, limit, words], i) => { if (counts[i] >= limit) throw new Refused(words, 429); });
  await Promise.all(keys.map(([k], i) => env.INBOX.put(k, String(counts[i] + 1), { expirationTtl: 2 * 86400 })));
}

// ---- actions ---------------------------------------------------------------------------------------------------------------------
async function submit(env, p, author, ip, now) {
  texts(p);
  const branch = checkFile(p);
  checkAuthor(p.file, p.content, author);
  const today = day(now);
  await spend(env, [['n:' + author + ':' + today, LIMITS.key, '这台电脑今天已经投了 ' + LIMITS.key + ' 份，明天再来'],
    ['ip:' + ip + ':' + today, LIMITS.ip, '这个网络今天投稿太多了，明天再来'], ['all:' + today, LIMITS.all, '投稿口今天已满，明天再来']]);
  const repo = env.REPO || 'kissmvp8-afk/Yu-Gong', base = env.BRANCH || 'main';
  const token = await appToken(env, now);
  const sha = (await github(env, token, 'GET', `/repos/${repo}/git/ref/heads/${base}`)).object.sha;
  try {
    await github(env, token, 'POST', `/repos/${repo}/git/refs`, { ref: 'refs/heads/' + branch, sha });
  } catch (error) {
    if (error.status === 422) throw new Refused('同样的内容已经有人交过了', 409);
    throw error;
  }
  await github(env, token, 'PUT', `/repos/${repo}/contents/${p.file}`, { message: p.title, branch, content: b64(enc.encode(p.content)) });
  const pr = await github(env, token, 'POST', `/repos/${repo}/pulls`, { title: p.title, head: branch, base, body: p.body });
  await env.INBOX.put('pr:' + pr.number, JSON.stringify({ author, file: p.file, branch }));
  return { url: pr.html_url, number: pr.number, target: repo, branch, author };
}

async function resubmit(env, p, author, now) {
  texts(p);
  if (!Number.isSafeInteger(p.number) || p.number < 1) throw new Refused('合并请求编号不对');
  const record = JSON.parse((await env.INBOX.get('pr:' + p.number)) || 'null');
  if (!record) throw new Refused('找不到这份投稿', 404);
  if (record.author !== author) throw new Refused('只有当初投稿的那台电脑能补交', 403);
  if (typeof p.expect !== 'string' || !/^[0-9a-f]{40}$/.test(p.expect)) throw new Refused('缺少原文件的版本号');
  checkAuthor(record.file, p.content, author);
  const repo = env.REPO || 'kissmvp8-afk/Yu-Gong';
  const token = await appToken(env, now);
  const pr = await github(env, token, 'GET', `/repos/${repo}/pulls/${p.number}`);
  if (pr.state !== 'open' || pr.head.ref !== record.branch) throw new Refused('这份投稿已经不在待补充状态', 409);
  const remote = await github(env, token, 'GET', `/repos/${repo}/contents/${record.file}?ref=${encodeURIComponent(record.branch)}`);
  const target = 'blob ' + enc.encode(p.content).length + '\0' + p.content;
  const same = remote.sha === hex(await crypto.subtle.digest('SHA-1', enc.encode(target)));
  if (remote.sha !== p.expect && !same) throw new Refused('投稿分支已被维护方改过，请等维护方处理', 409);
  await github(env, token, 'PATCH', `/repos/${repo}/pulls/${p.number}`, { title: p.title, body: p.body });
  if (!same) await github(env, token, 'PUT', `/repos/${repo}/contents/${record.file}`, { message: '补齐分享说明', branch: record.branch, sha: remote.sha, content: b64(enc.encode(p.content)) });
  return { url: pr.html_url, number: p.number, target: repo, branch: record.branch, author };
}

export async function handle(request, env, now = Date.now()) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/') return reply(200, { ok: true, service: 'yugong-inbox' });
  if (request.method === 'GET' && url.pathname === '/leaderboard') {
    try { return reply(200,await leaderboard(env.EXPERIENCE,now)); }
    catch { return reply(503,{error:'社区榜暂时不可用'}); }
  }
  if (request.method !== 'POST' || !['/submit', '/resubmit','/experience'].includes(url.pathname)) return reply(404, { error: '没有这个地址' });
  try {
    const envelope = await request.json().catch(() => null);
    if (url.pathname === '/experience' && envelope?.payload?.length > 128000) throw new Refused('汇总太大',413);
    const { payload, author, seen } = await verify(envelope, now);
    if (payload.action !== url.pathname.slice(1)) throw new Refused('投稿格式不对');
    if (payload.action === 'experience') return reply(200, await experience(env,payload,envelope.key,request.headers.get('CF-Connecting-IP') || 'unknown',now,sha256,Refused));
    if (await env.INBOX.get('seen:' + seen)) throw new Refused('这份投稿已经收到过了', 409);
    await env.INBOX.put('seen:' + seen, '1', { expirationTtl: 3600 });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    return reply(200, url.pathname === '/submit' ? await submit(env, payload, author, ip, now) : await resubmit(env, payload, author, now));
  } catch (error) {
    if (error instanceof Refused) return reply(error.status, { error: error.message });
    console.log(String(error && error.stack || error));
    return reply(502, { error: '投稿口暂时连不上公共库，请稍后再试' });
  }
}

export default { fetch: (request, env) => handle(request, env) };
