'use strict';
// One shared gateway keeps sender checks, login readiness and error policy identical for every route.
function createRegistry({ install, trusted, before, failure }) {
  const channels = new Set();
  return function handle(channel, fn) {
    if (!channel || typeof fn !== 'function' || channels.has(channel)) throw Error('重复或无效的 IPC 动作 ' + channel);
    channels.add(channel);
    install(channel, async (event, ...args) => {
      if (!trusted(event)) throw Error('refused');
      try {
        const ready = before(channel);
        if (ready) await ready;
        return await fn(...args);
      } catch (error) { throw failure(error, channel); }
    });
  };
}
module.exports = { createRegistry };
