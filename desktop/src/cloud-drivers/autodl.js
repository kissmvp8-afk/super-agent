'use strict';
const { json } = require('node:stream/consumers');
const BASE = 'https://api.autodl.com/api/v1/dev/instance/pro/';
module.exports = {
  name: 'AutoDL', instance: /^pro-[\w-]{3,80}$/, proxy: /^(?:[a-z0-9-]+\.)+(?:autodl\.com|seetacloud\.com)$/i,
  async request(instance, action, key, request) {
    const get = ['snapshot', 'status'].includes(action);
    if (!get && !['power_on', 'power_off'].includes(action)) throw Error('不支持此平台动作');
    const payload = { instance_uuid: instance };
    if (action === 'power_on') payload.payload = 'gpu';
    // AutoDL Pro documents a JSON body even for GET status and snapshot. Fetch rejects GET bodies.
    const body = JSON.stringify(payload);
    const options = {
      method: get ? 'GET' : 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(15000),
    };
    const res = await new Promise((resolve, reject) => {
      const req = request(new URL(action, BASE), options, resolve);
      req.once('error', reject);
      req.end(body);
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.destroy();
      throw Error('AutoDL 接口不可用，请在 AutoDL 控制台手动检查开关机');
    }
    const answer = await json(res);
    if (answer.code !== 'Success') throw Error('AutoDL 未确认操作，请在 AutoDL 控制台手动检查');
    return answer.data;
  }
};
