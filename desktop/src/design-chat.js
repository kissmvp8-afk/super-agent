'use strict';
// Pending publication receipts live in the SAME atomic file as their chat message, independently of the 60-message window.
// No conversation is mirrored here. Receipts disappear only after the design archive durably links the original message id.
const { AsyncLocalStorage } = require('node:async_hooks');
const MAX_PENDING = 300;
const OP = /^[a-zA-Z0-9_-]{8,100}$/;
const ID = /^(?:c|fc)-[a-f0-9]{12}$/;
const context = new AsyncLocalStorage();
function operation(value) { return typeof value === 'string' && OP.test(value) ? value : null; }
function clean(value) {
  return (Array.isArray(value) ? value : []).slice(0, MAX_PENDING)
    .filter(r => r && operation(r.op) && typeof r.id === 'string' && ID.test(r.id))
    .map(r => ({ op: r.op, id: r.id }));
}
function receipt(owner, op) { return clean(owner?.designReceipts).find(r => r.op === op); }
function reserve(owner, op) {
  owner.designReceipts = clean(owner.designReceipts);
  if (owner.designReceipts.length >= MAX_PENDING && !receipt(owner, op))
    throw new Error('还有设计记录没有同步，请重开项目后再试');
}
function remember(owner, op, id) { reserve(owner, op); if (!receipt(owner, op)) owner.designReceipts.push({op, id}); }
function acknowledge(owner, op) { owner.designReceipts = clean(owner?.designReceipts).filter(r => r.op !== op); }
// The usual @floor turn can record the user's words in several branches. Reuse its already-published design message in every
// branch, including nested asynchronous calls, without intercepting another project's concurrent conversation.
function original(folder, entry) {
  const current = context.getStore();
  return current?.folder === folder && entry?.role === 'user' && entry.text === current.message.text ? current.message : null;
}
function feedback(folder) { const current = context.getStore(); return current?.folder === folder && Boolean(current.message?.design?.pinId); }
function run(folder, message, fn) { return message ? context.run({folder, message}, fn) : fn(); }
module.exports = { MAX_PENDING, operation, clean, receipt, reserve, remember, acknowledge, original, feedback, run };
