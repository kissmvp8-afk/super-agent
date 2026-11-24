'use strict';
// The first look around (2026-11-24, after T3 Code's welcome page): which AI programs are already on this computer and which of them
// are already signed in, so a newcomer does not have to tick "I have …" and connect each one by hand.
//   * signedIn(id, deps): true when the vendor's own program keeps a sign-in here, false when it surely keeps none, null when the
//     app cannot tell for that program (it is then shown as "installed, sign in once" and the person confirms it as before);
//   * plan(found, current): what to change in the settings. On the first run (nothing chosen yet) every AI found becomes "yours";
//     afterwards only a sign-in found for one of yours is marked connected. Nothing is ever taken away by a look around.
// Only whether a sign-in exists is checked: no token is read or kept (on macOS the keychain item is looked up without its secret, so
// the system asks nothing).
const path = require('node:path');
const { claudeKeychainService } = require('./quota');

async function claude({ env, home, platform, readFile, hasKeychainItem }) {
  if (platform === 'darwin' && await hasKeychainItem(claudeKeychainService(env)).catch(() => false)) return true;
  try {
    const o = JSON.parse(await readFile(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), '.credentials.json'))).claudeAiOauth;
    if (o && typeof o.accessToken === 'string' && o.accessToken) return true;
  } catch { /* no file */ }
  return false;
}

async function codex({ env, home, readFile }) {
  try {
    const auth = JSON.parse(await readFile(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'auth.json')));
    return Boolean(auth && ((auth.tokens && typeof auth.tokens.access_token === 'string' && auth.tokens.access_token) || auth.OPENAI_API_KEY));
  } catch { return false; }
}

const CHECKS = Object.freeze({ claude, codex });

async function signedIn(id, deps) {
  const check = CHECKS[id];
  if (!check) return null;
  try { return await check(deps); } catch { return null; }
}

// found: [{id, method, installed, signedIn}] (an API-key provider: installed and signedIn are "its key is saved").
// current: {available: [ids], connected: id → bool}. Returns {available: [ids] | null (unchanged), connect: [ids]}.
function plan(found, current) {
  const first = !current.available.length;
  const usable = found.filter(f => f.installed || f.signedIn === true).map(f => f.id);
  const available = first && usable.length ? usable : null;
  const mine = available || current.available;
  const connect = found.filter(f => f.method === 'login' && f.signedIn === true && mine.includes(f.id) && !current.connected(f.id)).map(f => f.id);
  return { available, connect };
}

module.exports = { signedIn, plan };
