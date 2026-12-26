'use strict';
module.exports = {
  name: 'RunPod', instance: /^[a-zA-Z0-9_-]{4,64}$/, publicIP: true,
  operation(id, action) {
    const path = { power_on: '/start', power_off: '/stop' }[action];
    return { url: 'https://rest.runpod.io/v1/pods/' + id + (path || ''), method: path ? 'POST' : 'GET' };
  },
  status(pod) { return ({ RUNNING: 'running', EXITED: 'shutdown', STOPPED: 'shutdown' })[pod.desiredStatus] || 'unknown'; },
  snapshot(pod) { return { proxy_host: pod.publicIp, ssh_port: pod.portMappings?.['22'] }; },
};
