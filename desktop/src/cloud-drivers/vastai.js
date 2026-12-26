'use strict';
module.exports = {
  name: 'Vast.ai', instance: /^[1-9]\d{0,15}$/, publicIP: true, proxy: /^ssh\d*\.vast\.ai$/i,
  operation(id, action) {
    const state = { power_on: 'running', power_off: 'stopped' }[action];
    return { url: 'https://console.vast.ai/api/v0/instances/' + id + '/', method: state ? 'PUT' : 'GET',
      body: state ? JSON.stringify({ state }) : undefined };
  },
  status(data) { return ({ running: 'running', stopped: 'shutdown', exited: 'shutdown' })[data.instances?.actual_status] || 'unknown'; },
  snapshot({ instances: m }) {
    const port = m.ports?.['22/tcp']?.[0]?.HostPort;
    return port ? { proxy_host: m.public_ipaddr, ssh_port: port } : { proxy_host: m.ssh_host, ssh_port: m.ssh_port };
  },
};
