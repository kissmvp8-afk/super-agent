'use strict';

// 项目总管出的选择题（2026-12-18 用户：「尽量给用户的东西都是选择题，而不是填空题……你需要给出几个选择，然后让用户去选。
// 你要给出你的推荐选择，然后并说出每一个选择的后果，然后推荐的理由也要说上」）。
// 总管回答 JSON 里的 choice：一个问题、2–4 个选项（每个说清选了会怎样）、推荐哪个和为什么。存在那条回答上，电脑和手机画成
// 决定卡片（renderer/room.js 的 Room.card），点一个选项就当作用户说了这个选项的 say：默认是「我选「…」」，也可以是一条
// / 命令（slash-commands.js 认得的，点了就执行）。用户说出这句话时 pick() 认出是哪张卡的哪个选项，记下 choiceAnswered，
// 并把问题和后果一起交给总管（words()），所以总管知道用户选的是什么。
const slashCommands = require('./slash-commands');

const MAX_OPTIONS = 4;
const LOOKBACK = 20;
const cut = (value, max) => {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
};
const defaultSay = label => '我选「' + label + '」';

// A / command an option may carry: one the app knows and can run from the conversation (desktop panels open locally only).
function commandSay(value) {
  const text = cut(String(value || '').replace(/^／/, '/'), 160);
  const hit = text.startsWith('/') && slashCommands.read(text);
  return hit && hit.command.kind !== 'panel' ? text : null;
}

// 「你问的是哪个项目？」(ask-across.js): the option stands for a project and `say` is 「@那个项目 问的话」. Only the app itself makes these, so
// they are kept from a stored message (`own`), never from what an AI wrote.
const projectOption = (o, own) => own && typeof o.project === 'string' && /^[\w-]{1,80}$/.test(o.project) && /^@\S/.test(String(o.say || ''))
  ? { say: cut(o.say, 160), project: o.project } : null;

// 「对，就这么办」 (heard-first.js): pressing it means these very words of the person's, already understood; '' means leave it. App-made only, too.
const orderOption = (o, own) => own && typeof o.order === 'string' && o.order.length <= 600 && String(o.say || '').trim()
  ? { say: cut(o.say, 160), order: o.order } : null;

// What the AI wrote, kept only when it is a real question with 2–4 different options: { question, options, recommended, why } or null.
function clean(raw, { own = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const question = cut(raw.question, 120);
  if (!question) return null;
  const seen = new Set();
  const options = [];
  for (const o of Array.isArray(raw.options) ? raw.options : []) {
    const label = cut(o && o.label, 24);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    options.push({ label, consequence: cut(o.consequence, 140), ...(projectOption(o, own) || orderOption(o, own) || { say: commandSay(o.say) || defaultSay(label) }) });
    if (options.length >= MAX_OPTIONS) break;
  }
  if (options.length < 2) return null;
  const recommended = Number.isInteger(raw.recommended) && raw.recommended >= 0 && raw.recommended < options.length ? raw.recommended : null;
  return { question, options, recommended, why: cut(raw.why, 200),
    ...(own && typeof raw.ask === 'string' && raw.ask.trim() && options.every(o => o.project) ? { ask: raw.ask.slice(0, 2000) } : {}) };
}

// The card and option these words answer: the newest unanswered choice among the last messages whose option says exactly this.
function pick(messages, text) {
  const said = String(text || '').trim();
  if (!said || !Array.isArray(messages)) return null;
  for (const m of messages.slice(-LOOKBACK).reverse()) {
    if (!m || m.role !== 'coordinator' || !m.choice || Number.isInteger(m.choiceAnswered)) continue;
    const index = m.choice.options.findIndex(o => o.say === said);
    if (index >= 0) return { message: m, index };
  }
  return null;
}

// The question still open at the end of the conversation: asked, not answered, and nothing said by the person since.
function waiting(messages) {
  for (const m of (messages || []).slice(-LOOKBACK).reverse()) {
    if (m.role === 'user') return null;
    if (m.role === 'coordinator' && m.choice) return Number.isInteger(m.choiceAnswered) ? null : m;
  }
  return null;
}

// What the coordinator reads for a plain pick: the question, the option and what it leads to, in the person's voice.
function words(choice, index) {
  const o = choice.options[index];
  return '关于「' + choice.question + '」，我选「' + o.label + '」' + (o.consequence ? '（' + o.consequence + '）' : '') + '。';
}

// None of the options: the person's own words (own-words.js), with the question they answer when the message had one of its own.
function ownWords(messages, id, text) {
  const m = (messages || []).find(x => x.id === id && x.role === 'coordinator' && x.choice);
  return m ? '关于「' + m.choice.question + '」，给的选项我都不选，按我说的做：' + text : text;
}

module.exports = { clean, pick, waiting, words, ownWords, defaultSay, MAX_OPTIONS };
