'use strict';
// 从列表移除项目，再放回来 (2026-12-23 用户：「项目应该是被允许移除项目列表的」)。Only the list changes: the folder, the conversation, the
// ledger and the GitHub repository all stay, so putting a project back finds everything where it was. A project that is at work is
// stopped first, after one question. Three ways in, one way through: the row's 「⋯」, a sentence to the 小区总管 (parse/say), and a
// new project whose idea was handed to an older one (main.js ideaAction).
const path = require('node:path');

const VERB = '(?:移除|移出|移走|移掉|去掉|删掉|删除|删了|拿掉|清掉)';
const BACK = '(?:放回来?|恢复|找回来?|加回来?)';
const LEAD = /^(?:请|麻烦|帮我|帮忙|给我|你|我想|我要|想)+/;
const ASKING = /怎么|怎样|如何|哪里|在哪|能不能|可不可以|可以.*吗|能.*吗|什么|为什么|会不会|不要|别(?=[移删去拿清把从])|[？?]/;
const nameOf = folder => path.basename(folder) || folder;

// Takes away the words around the project: 「把…从项目列表里移除」「移除项目…」. null: some other sentence. explicit: it says itself that a
// project or the list is meant, so a part of a name is enough; without that only a whole name counts.
function core(text, verb) {
  let s = text;
  const list = /(?:从|在)?(?:我的)?(?:项目|侧栏|左栏|左边|首页)?的?(?:项目)?(?:列表|侧栏|左栏)(?:里面|里|中|上)?的?/;
  const explicit = list.test(s) || /项目/.test(s);
  s = s.replace(list, '').replace(new RegExp(verb), '').replace(/^(?:把|将)/, '').replace(/(?:从首页|从左边|从已移除(?:里|中)?|已移除的?)/, '');
  s = s.replace(/(?:掉|了|一下|吧|去|到)+$/, '').replace(/^(?:掉|了|一下)+/, '');
  s = s.replace(/^(?:这个|那个|这|那)?项目(?:的|：|:)?/, '').replace(/(?:这个|那个|的那个|的)?项目$/, '').replace(/(?:这个|那个)$/, '');
  return { words: s.replace(/^[「『“"'《\s]+|[」』”"'》\s]+$/g, '').trim(), explicit };
}

// Which of `list` ({ name }) the words mean: a whole name, else every name holding each piece of them.
function named(words, list, explicit) {
  const low = words.toLowerCase();
  const same = list.filter(p => p.name.toLowerCase() === low);
  if (same.length || !explicit) return same;
  const pieces = low.split(/[\s，,、·_-]+|的|那个|这个/).filter(x => x.length > 1);
  return pieces.length ? list.filter(p => pieces.every(x => p.name.toLowerCase().includes(x))) : [];
}

// A sentence → { do: 'remove' | 'restore', stop, hits } or null (an ordinary sentence, answered by the AI). hits empty: which one
// must be asked.
function parse(text, { projects = [], removed = [] } = {}) {
  let s = String(text || '').trim().replace(/[。！!~～.\s]+$/, '');
  if (!s || s.length > 120) return null;
  // the names themselves may hold any of the words looked for here (「删除重复照片」 can be a project)
  const everyone = [...projects, ...removed].sort((a, b) => b.name.length - a.name.length);
  const whole = everyone.find(p => p.name.length > 1 && s.includes(p.name));
  const bare = whole ? s.replace(whole.name, '\u0001') : s;
  if (ASKING.test(bare)) return null;
  s = bare.replace(LEAD, '');
  const stop = /^(?:先)?停下(?:手里的活|来)?[，,、\s]*(?:再|并|然后|后)?/.exec(s);
  if (stop) s = s.slice(stop[0].length);
  const going = new RegExp(VERB).test(s), back = !going && removed.length > 0 && new RegExp(BACK).test(s);
  if (!going && !back) return null;
  const at = core(s, going ? VERB : BACK), list = going ? projects : removed;
  const words = whole ? at.words.replace('\u0001', whole.name) : at.words;
  if (!words) return at.explicit ? { do: going ? 'remove' : 'restore', stop: Boolean(stop), hits: [] } : null;
  const hits = named(words, list, at.explicit);
  return hits.length ? { do: going ? 'remove' : 'restore', stop: Boolean(stop), hits } : null;
}

// settings: projects / removed / removeProject / restoreProject. running(folder): what is at work there, as words. stop(folder): stops
// all of it. told(what): the page and the phone hear about it.
function make({ settings, projectId, exists, running, stop, told, log = () => {} }) {
  const view = folder => ({ id: projectId(folder), folder, name: nameOf(folder) });
  const list = () => settings.projects.map(view);
  const removed = () => settings.removed.map(r => ({ ...view(r.folder), at: r.at, missing: !exists(r.folder) }));

  // { busy: [words] } when it is at work and nobody said to stop it; otherwise it is off the list.
  async function remove(folder, { stop: mayStop = false, why = null } = {}) {
    if (!settings.projects.includes(folder)) throw new Error('这个项目已经不在列表里了');
    const busy = await running(folder);
    if (busy.length && !mayStop) return { removed: false, busy };
    // asked for even when nothing seemed to run: a retry arranged for later must not start behind a list that no longer shows it
    try { await stop(folder); }
    catch (error) { log(error); if (busy.length) throw new Error('没能停下它手里的活，所以还没移除，请再试一次'); }
    const wasOpen = settings.project === folder;
    settings.removeProject(folder, exists);
    const out = { removed: true, folder, name: nameOf(folder), stopped: busy.length, wasOpen, why };
    await told({ kind: 'removed', ...out });
    return out;
  }
  function restore(folder) {
    if (!settings.removed.some(r => r.folder === folder)) throw new Error('这个项目不在「已移除」里');
    settings.restoreProject(folder);
    const out = { restored: true, folder, name: nameOf(folder) };
    told({ kind: 'restored', ...out });
    return out;
  }

  // For phone.js askAssistant. picked: the id or folder of the project tapped on the choices. null: not such a sentence.
  async function say(text, picked = null) {
    const all = { projects: list(), removed: removed() };
    const said = parse(text, all);
    if (!said) return null;
    const from = said.do === 'remove' ? all.projects : all.removed;
    const target = picked ? from.find(p => p.id === picked || p.folder === picked) : said.hits.length === 1 ? said.hits[0] : null;
    if (picked && !target) return null;
    const reply = (words, choices = []) => ({ reply: words, links: [], choices });
    if (!target) {
      const some = (said.hits.length ? said.hits : from).slice(0, 12);
      if (!some.length) return reply(said.do === 'remove' ? '列表里现在没有项目。' : '「已移除」里现在没有项目。');
      const twice = name => some.filter(p => p.name === name).length > 1;
      return reply(said.do === 'remove' ? '要从列表移除哪一个？文件和 GitHub 仓库都会留着。' : '要放回哪一个？',
        some.map(p => ({ project: p.id, folder: p.folder, name: twice(p.name) ? p.name + '（' + path.basename(path.dirname(p.folder)) + '）' : p.name })));
    }
    if (said.do === 'restore') { restore(target.folder); return reply('「' + target.name + '」放回列表了，进度和聊天都在。'); }
    const done = await remove(target.folder, { stop: said.stop });
    if (done.busy) return reply('「' + target.name + '」还在干活：' + done.busy.slice(0, 3).join('、') + (done.busy.length > 3 ? ' 等 ' + done.busy.length + ' 件' : '')
      + '。停下手里的活再移除吗？做过的都留着。', [{ project: target.id, folder: target.folder, name: '停下并移除', ask: '停下再移除这个项目' }]);
    return reply('「' + target.name + '」已从列表移除' + (done.stopped ? '，手里的活也停了' : '') + '。文件、聊天和 GitHub 仓库都没动，想要回来就说「把' + target.name + '放回来」。');
  }
  return { list, removed, remove, restore, say };
}

module.exports = { parse, make };
