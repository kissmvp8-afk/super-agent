'use strict';
const net = require('node:net');
const drivers = Object.freeze({ autodl: require('./autodl'), runpod: require('./runpod'), vastai: require('./vastai') });
const managed = m => typeof m?.platform === 'string' && Object.hasOwn(drivers, m.platform);
const slot = m => m.platform + '-' + m.id;

function driver(m) {
  if (!managed(m)) throw Error('不支持此平台');
  const d = drivers[m.platform];
  if (typeof m.instance !== 'string' || !d.instance.test(m.instance)) throw Error('请检查云平台实例编号');
  return d;
}

// Only the provider's SSH proxies or a canonical, public IPv4 port mapping. No DNS for arbitrary hosts.
function endpoint(m, snap) {
  const d = driver(m);
  const host = snap?.proxy_host, port = snap?.ssh_port;
  const invalid = () => { throw Object.assign(Error('云平台返回的 SSH 地址不安全'), { unsafeEndpoint: true }); };
  if (typeof host !== 'string' || host.length > 240 || !['string','number'].includes(typeof port)
    || !/^[1-9]\d{0,4}$/.test(String(port)) || +port > 65535) invalid();
  if (d.publicIP && net.isIPv4(host)) {
    if (/^(?:0|10|127|22[4-9]|2[3-5]\d)\.|^(?:100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.(?:0|88|168)|198\.(?:18|19|51)|203\.0)\./.test(host)) invalid();
  } else if (!d.proxy?.test(host)) invalid();
  return { host: (m.host.includes('@') ? m.host.split('@')[0] + '@' : '') + host, port: +port };
}

async function invoke(m, action, { keys, request, fetcher = fetch }) {
  const d = driver(m);
  if (!['status','snapshot','power_on','power_off'].includes(action)) throw Error('不支持此平台动作');
  const key = keys?.get(slot(m));
  if (!key) throw Error('请先保存云平台开发者令牌');
  try {
    if (d.request) return await d.request(m.instance, action, key, request);
    const { url, method, body } = d.operation(m.instance, action);
    const res = await fetcher(url, { method, body, redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw Error();
    if (method !== 'GET') {
      if (res.status === 204) return;
      const text = await res.text();
      if (text && JSON.parse(text)?.success === false) throw Error();
      return;
    }
    const data = await res.json();
    return action === 'status' ? d.status(data) : d.snapshot(data);
  } catch { throw Error(d.name + ' 接口不可用，请在控制台核对计费状态'); }
}
module.exports = { driver, managed, slot, endpoint, invoke };
