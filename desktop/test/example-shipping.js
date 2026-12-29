'use strict';
// The example of docs/evolution-dod.md 1B: 「包邮门槛设在 100 元，优惠券也能用」, read four ways, on 11 amounts and 6 coupons.
const rule = (text, sum, op) => ({ text, if: [{ sum, op, value: 100 }], result: '包邮', otherwise: '收运费' });
const BEFORE = { 商品金额: 1 }, AFTER = { 商品金额: 1, 优惠券: -1 };
const SHIPPING = { topic: '包邮门槛', when: '普通订单', inputs: [{ name: '商品金额', unit: '元', from: 95, to: 105 }, { name: '优惠券', unit: '元', from: 0, to: 5 }], results: ['包邮', '收运费'],
  rules: [rule('用券前满 100 就包邮', BEFORE, '>='), rule('用券前超过 100 才包邮', BEFORE, '>'), rule('用券后满 100 才包邮', AFTER, '>='), rule('用券后超过 100 才包邮', AFTER, '>')],
  recommended: 3, why: '商家通常按实际付的钱算' };
const PAGE = { fill: { 商品金额: '商品金额（元）', 优惠券: '优惠券（元）' }, click: '算运费', see: { 包邮: '本单免运费', 收运费: '本单运费 10 元' } };
// its first card as the pages get it (chat-ask.js)
function askView() {
  const { exampleSpec, exampleCard, nextExample } = require('../src/decision-cards'), ChatAsk = require('../src/chat-ask');
  const ask = ChatAsk.create({ dialog: { showMessageBox() { throw new Error('native'); } }, getWindow: () => ({ webContents: { id: 7 } }), send() {} }), spec = exampleSpec(SHIPPING);
  ask.ready(7);
  ChatAsk.picker(ask.dialog.showMessageBox)({ ...exampleCard(spec, nextExample(spec)), recommended: 0 });
  return ask.list()[0];
}
module.exports = { SHIPPING, PAGE, askView };
