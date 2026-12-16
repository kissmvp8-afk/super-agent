'use strict';
// A design event's chat message has an id derived from its outbox operation, so the shared room log (room-log.js, which
// appends each id once) is the only record needed: a retry after a crash finds the message instead of writing a second one.
// No conversation is mirrored here.
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const OP = /^[a-zA-Z0-9_-]{8,100}$/;
const context = new AsyncLocalStorage();
function operation(value) { return typeof value === 'string' && OP.test(value) ? value : null; }
// 'c' for the coordinator's scope, 'fc' for a floor's: the same shape as ordinary message ids.
function messageId(prefix, op) {
  if (!['c', 'fc'].includes(prefix) || !operation(op)) throw new Error('设计记录编号不对');
  return prefix + '-' + crypto.createHash('sha256').update('design\0' + op).digest('hex').slice(0, 12);
}
// The usual @floor turn can record the user's words in several branches. Reuse its already-published design message in every
// branch, including nested asynchronous calls, without intercepting another project's concurrent conversation.
function original(folder, entry) {
  const current = context.getStore();
  return current?.folder === folder && entry?.role === 'user' && entry.text === current.message.text ? current.message : null;
}
function feedback(folder) { const current = context.getStore(); return current?.folder === folder && Boolean(current.message?.design?.pinId); }
function run(folder, message, fn) { return message ? context.run({folder, message}, fn) : fn(); }
module.exports = { operation, messageId, original, feedback, run };
