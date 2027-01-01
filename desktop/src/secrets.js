'use strict';
const { writeStateJson } = require('./state-json');
// API keys, kept with the operating system's keychain (docs/desktop.md): Electron's safeStorage encrypts each key with a key held by
// macOS Keychain, Windows DPAPI, or the Linux Secret Service / KWallet; only the encrypted bytes are written, to a 0600 file in the
// app's data folder. Where no real keychain exists (Linux "basic_text"), keys are refused rather than stored weakly.
// A key never goes back to the page: the page can only ask whether one is saved, save one, or delete one.

const fs = require('node:fs');
const path = require('node:path');

const WEAK_BACKENDS = new Set(['basic_text', 'unknown']);
const MIN = 8;
const MAX = 512;

class SecretError extends Error {}

class Secrets {
  constructor(file, safeStorage, { platform = process.platform } = {}) {
    this.file = file;
    this.safe = safeStorage;
    this.platform = platform;
  }

  available() {
    try {
      if (!this.safe.isEncryptionAvailable()) return false;
      if (this.platform === 'linux' && typeof this.safe.getSelectedStorageBackend === 'function'
          && WEAK_BACKENDS.has(this.safe.getSelectedStorageBackend())) return false;
      return true;
    } catch {
      return false;
    }
  }

  names(prefix) {
    return Object.entries(this._load()).filter(([id, value]) => id.startsWith(prefix) && typeof value === 'string')
      .map(([id]) => id.slice(prefix.length));
  }

  has(id) {
    return typeof this._load()[id] === 'string';
  }

  set(id, key) {
    if (!this.available()) throw new SecretError('这台电脑没有可用的系统钥匙串，无法安全保存 Key');
    if (typeof key !== 'string') throw new SecretError('请粘贴 Key');
    const trimmed = key.trim();
    // MCP headers use the entire value (e.g. "Bearer …"). Never allow line breaks.
    const mcp = id.startsWith('mcp:');
    if (trimmed.length < MIN || trimmed.length > (mcp || id === 'drive-refresh' ? 4096 : MAX)
        || !(mcp ? /^[\x20-\x7e]+$/ : /^[\x21-\x7e]+$/).test(trimmed)) {
      throw new SecretError('这看起来不是一个完整的 Key，请重新复制粘贴');
    }
    const all = this._load();
    try { all[id] = this.safe.encryptString(trimmed).toString('base64'); }
    catch { throw new SecretError('系统钥匙串无法加密密钥'); }
    this._save(all);
  }

  get(id) {
    const stored = this._load()[id];
    if (typeof stored !== 'string') return null;
    if (!this.available()) throw new SecretError('系统钥匙串现在不可用');
    return this.safe.decryptString(Buffer.from(stored, 'base64'));
  }

  remove(id) {
    const all = this._load();
    delete all[id];
    this._save(all);
  }

  _load() {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  _save(all) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, all);
  }
}

module.exports = { Secrets, SecretError };
