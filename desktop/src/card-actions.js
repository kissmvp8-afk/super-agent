'use strict';
// 灵动岛和首页的卡片点一下就办（2026-12-25 用户：「所有问题尽量能让用户在灵动岛就能选择选项，不要再让用户打开软件」）。
// 以前「开工」「放进项目」「合并」「付费」这些卡片只有一个「打开看看」；现在选项直接带着要做的事（pending-cards.js 的 direct），在这里按卡片
// 所在的项目去办，不用先切到那个项目。每件事走的都是软件里原来的那条路，要另外确认的（放进项目、合并）照样出「请你定夺」（chat-ask.js），
// 人在别的程序里时那一问也在灵动岛上。
//   · 每个动作都要紧跟真人点击（touched），页面脚本自己发不出来；开工还要对得上卡片写的那一版大纲，付费要对得上卡片写的报价。
//   · 办得久的（总管回话、开工前同步）不让卡片干等：过一会儿就说「在办了」，没办成再用 say 说一声。
//   register({ handle, touched, asks, say, changed(request), folderFor, owns, run }) ；run: { 动作名: (folder, input) => Promise<{ words? }> }
//   返回 { how: 'done' | 'asked', words }：asked = 接着有一张「请你定夺」要答

const PATIENCE_MS = 12000;   // less than desk-isle.js waits for an answer
const LOOK_MS = 100;
const NO_PROJECT = new Set(['pay', 'limit']);
const NO_REQUEST = new Set(['say', 'idea', 'fetch']);

function register({ handle, touched, asks, say, changed = () => {}, folderFor, owns, run, patience = PATIENCE_MS }) {
  const busy = new Set();
  // phone: a tap on the person's own paired phone, already checked by phone.js
  async function act(input, { phone = false } = {}) {
    const a = input?.act, name = a?.do;
    if (typeof name !== 'string' || !Object.hasOwn(run, name)) throw new Error('refused');
    if (!phone && !touched()) throw new Error('请直接点卡片上的按钮');
    const folder = NO_PROJECT.has(name) ? null : folderFor(input.project);
    if (!NO_PROJECT.has(name)) {
      if (!folder) throw new Error('找不到这个项目');
      if (!NO_REQUEST.has(name) && (typeof input.request !== 'string' || !(await owns(folder, input.request)))) throw new Error('这个项目里找不到这条需求');
    }
    const key = JSON.stringify([name, input.project, input.request]);
    if (busy.has(key)) throw new Error('这件正在办，稍等一下');
    busy.add(key);
    const before = new Set(asks().map(x => x.id));
    const work = Promise.resolve().then(() => run[name](folder, input)).finally(() => { busy.delete(key); if (typeof input.request === 'string') changed(input.request); });
    let look, late;
    const first = await Promise.race([
      work.then(value => ({ value })),
      new Promise(resolve => { look = setInterval(() => { if (asks().some(x => !before.has(x.id))) resolve({ asked: true }); }, LOOK_MS); }),
      new Promise(resolve => { late = setTimeout(() => resolve({ late: true }), patience); }),
    ]).finally(() => { clearInterval(look); clearTimeout(late); });
    if ('value' in first) return { how: 'done', words: first.value?.words || '' };
    work.then(value => { if (value?.words) say(value.words, 'ok'); }, error => say(String(error?.message || error), 'warn'));
    return first.asked ? { how: 'asked', words: '' } : { how: 'done', words: '在办了' };
  }
  handle('card:act', input => act(input));
  return { act };
}
module.exports = { register };
