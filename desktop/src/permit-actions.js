'use strict';
// IPC actions for 授权记录 & 额度限流 (permits.js): listing, revoking approvals/rules, widening learned rules, and lifting quota throttles.

const providers = require('./providers');

function register({ handle, permits, permitsView, worker, dialog, getWindow, liveQuota }) {
  handle('permits:list', async () => permitsView());

  // Taking something back never needs a dialog: it only ever asks more often. What a revoked approval covered stops (the running step finishes).
  handle('permits:revoke', async id => {
    if (typeof id !== 'string') throw new Error('refused');
    const p = permits.revoke(id);
    if (p) {
      for (const a of worker.current()) {
        if ((p.kind === 'project' && a.folder === p.folder) || (p.request && a.request === p.request)
          || (p.kind === 'routine' && (p.requests || []).includes(a.request))) {
          await worker.stop(a.request, 'stopped').catch(() => {});
        }
      }
    }
    return permitsView();
  });

  handle('permits:revoke-rule', async id => {
    if (typeof id !== 'string') throw new Error('refused');
    permits.revokeRule(id);
    return permitsView();
  });

  // A learned rule for every project: more permission, so the person confirms it in a native dialog.
  handle('permits:widen-rule', async id => {
    const rule = permits.list().rules.find(r => r.id === id);
    if (!rule) throw new Error('这条规则已经不在了');
    const answer = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['所有项目都自动放行', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '让“' + rule.words + '”在所有项目里都自动放行？',
      detail: '以后在任何项目里遇到这类操作都不再问你。随时可以在授权记录里撤销。',
    });
    if (answer.response === 0) permits.widen(id);
    return permitsView();
  });

  handle('throttle:lift', async id => {
    providers.provider(id);
    const low = liveQuota.low(id);
    permits.lift(id, low && low.resetsAt ? low.resetsAt : Date.now() + 5 * 3600 * 1000);
    worker.wake();
    return permitsView();
  });

  handle('throttle:restore', async id => {
    providers.provider(id);
    permits.unlift(id);
    return permitsView();
  });
}

module.exports = { register };
