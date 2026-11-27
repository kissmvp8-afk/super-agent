'use strict';
const crypto = require('node:crypto');
const http = require('node:http');
const SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3/';
const escapeQ = (value) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
class DriveVerification {
  constructor({ keys, open, client, secret, fetcher = fetch }) {
    Object.assign(this, { keys, open, client, secret, fetcher });
  }
  async exchange(params) {
    const secret = this.secret || (this.keys?.has('drive-client-secret') ? this.keys.get('drive-client-secret') : null);
    const raw = await this.fetcher(TOKEN, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ ...params, client_id: this.client, ...(secret ? { client_secret: secret } : {}) }),
    });
    if (!raw.ok) throw Error('Google 只读授权未完成，请在电脑上重新连接');
    return raw.json();
  }
  async authorize(folder, remoteFolderId) {
    if (!folder || !this.keys?.available() || !this.client)
      throw Error('请先选网盘文件夹并配置 Google 桌面应用的 OAuth 客户端及系统钥匙串');
    const verifier = crypto.randomBytes(48).toString('base64url'),
      state = crypto.randomBytes(24).toString('hex');
    const server = http.createServer(),
      cb = new Promise((resolve, reject) => {
        server.on('request', (req, res) => {
          const q = new URL(req.url, 'http://127.0.0.1');
          if (req.method !== 'GET' || q.pathname !== '/callback' || q.searchParams.get('state') !== state) {
            res.writeHead(400).end();
            return;
          }
          res.setHeader('Cache-Control', 'no-store');
          res.end('You may return to Super Agent.');
          const code = q.searchParams.get('code');
          if (code) resolve(code);
          else reject(Error('已取消网盘只读授权'));
        });
      });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const redirect = 'http://127.0.0.1:' + server.address().port + '/callback';
    let timer;
    try {
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      auth.search = new URLSearchParams({
        client_id: this.client,
        redirect_uri: redirect,
        response_type: 'code',
        scope: SCOPE,
        state,
        code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
        access_type: 'offline',
        prompt: 'select_account consent',
      }).toString();
      await this.open(auth.href);
      const code = await Promise.race([
        cb,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('网盘授权已超时')), 120000);
        }),
      ]);
      const data = await this.exchange({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
      });
      if (!data.refresh_token || data.scope?.split(' ').some((s) => s !== SCOPE))
        throw Error('授权范围或令牌不对，请重新连接');
      const account = await this.get('about', { fields: 'user(emailAddress,permissionId)' }, data.access_token);
      if (!account.user?.permissionId) throw Error('未能确认网盘账号');
      const tag = folder.match(/GoogleDrive-([^/\\]+@[^/\\]+)/i)?.[1];
      if (tag && tag.toLowerCase() !== account.user.emailAddress?.toLowerCase())
        throw Error('授权账号和所选同步文件夹不同');
      const names = folder.split(/[\\/]/).filter(Boolean);
      const rootAt = names.findLastIndex((name) => ['My Drive', '我的云端硬盘'].includes(name));
      if (remoteFolderId != null && (typeof remoteFolderId !== 'string' || !/^[\w-]{1,160}$/.test(remoteFolderId)))
        throw Error('网盘文件夹编号无效');
      if (rootAt < 0 && !remoteFolderId) throw Error('请选 My Drive 下的文件夹，或提供与本地同步的网盘文件夹编号');
      if (remoteFolderId && remoteFolderId !== 'root') {
        const item = await this.get(
          'files/' + encodeURIComponent(remoteFolderId),
          { fields: 'id,mimeType,trashed' },
          data.access_token,
        );
        if (item.trashed || item.mimeType !== 'application/vnd.google-apps.folder') throw Error('所选网盘文件夹不可用');
      }
      this.keys.set('drive-refresh', data.refresh_token);
      this.binding = {
        folder,
        account: account.user.permissionId,
        parent: remoteFolderId || 'root',
        prefix: remoteFolderId ? [] : names.slice(rootAt + 1),
      };
      return this.binding;
    } finally {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
  }
  async get(resource, params, token) {
    const url = new URL(resource, API);
    url.search = new URLSearchParams(params).toString();
    const res = await this.fetcher(url, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw Error('Google Drive 暂时不能核对文件');
    return res.json();
  }
  async verify(relative, row) {
    if (!this.client || !this.keys.has('drive-refresh') || !this.binding || this.folder?.() !== this.binding.folder)
      return { confirmed: false, message: '等网盘上传确认，请授权核对所选账号' };
    const { access_token: token } = await this.exchange({
      grant_type: 'refresh_token',
      refresh_token: this.keys.get('drive-refresh'),
    });
    const about = await this.get('about', { fields: 'user(permissionId)' }, token);
    if (about.user?.permissionId !== this.binding.account) return { confirmed: false };
    let parent = this.binding.parent || 'root',
      found;
    const parts = [...(this.binding.prefix || []), ...relative.split('/')];
    for (const [i, name] of parts.entries()) {
      let q = "'" + escapeQ(parent) + "' in parents and trashed=false and name='" + escapeQ(name) + "'";
      if (i !== parts.length - 1) q += " and mimeType='application/vnd.google-apps.folder'";
      const matches = await this.get(
        'files',
        { q, spaces: 'drive', pageSize: '2', fields: 'nextPageToken,files(id,name,size,md5Checksum,parents,mimeType)' },
        token,
      );
      if (matches.nextPageToken || matches.files?.length !== 1) return { confirmed: false };
      found = matches.files[0];
      parent = found.id;
    }
    return {
      confirmed: Boolean(
        found?.md5Checksum && found.md5Checksum.toLowerCase() === row.md5 && Number(found.size) === row.size,
      ),
    };
  }
}
module.exports = { DriveVerification, SCOPE };
