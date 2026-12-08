'use strict';
// Quiet follow-up on a project's chosen sources. State belongs to its survey floor, not another database.
const { digest } = require('./research-protocol');
const { sourceKey, doiOf } = require('./source-link');
const { words } = require('./research-method');
const DAY = 86400000;
function identity(item) { const doi = item.doi || doiOf(item.link); return sourceKey(doi ? 'https://doi.org/' + doi : item.link); }
function version(item) { return digest([identity(item), item.title, item.year, Boolean(item.retracted), item.text || item.abstract || '']); }
function decisions(text, findings, owners) {
  const match = text.match(/<<<SIGNALS_JSON\s*([\s\S]*?)\s*SIGNALS_JSON>>>/);
  if (!match) throw Error('新资料没有交回影响判断');
  const rows = JSON.parse(match[1]);
  if (!Array.isArray(rows) || rows.length !== findings.length || new Set(rows.map(r => r.n)).size !== findings.length)
    throw Error('每项新资料需要记录一次影响判断');
  return findings.map((f, i) => {
    const r = rows.find(r => r.n === i + 1);
    if (!r || !['watch', 'test', 'adopt', 'defer'].includes(r.action)) throw Error('新资料的处理行动不对');
    const active = ['test', 'adopt'].includes(r.action);
    if (active && !owners.includes(r.owner)) throw Error('需要跟进的新资料必须交给本项目现有的办公室');
    return { id: digest([identity(f), version(f)]), source: identity(f), title: f.title, link: f.link,
      retracted: Boolean(f.retracted), action: r.action, reason: words(r.reason),
      ...(active ? { owner: r.owner, question: words(r.question) } : {}) };
  });
}
class ResearchHorizon {
  constructor({ floors, find, decide, deliver, changed, now = Date.now }) {
    Object.assign(this, { floors, find, decide, deliver, changed, now });
    this.active = new Map();
  }
  track(folder, floor, request, plans, sources, method) {
    this.active.get(folder + '\0' + floor.id)?.controller.abort();
    if (!method.questions.length) {
      if (floor.horizon) Object.assign(floor.horizon, { questions: [], status: 'done' });
      this.floors.save(); return;
    }
    const prior = floor.horizon;
    sources = sources.filter(s => s.link || s.doi);
    floor.horizon = { request, questions: method.questions,
      queries: [...new Set(plans.flatMap(p => [...p.queries, ...p.counterQueries]))].slice(0, 6),
      indexes: [...new Set(plans.flatMap(p => p.indexes))],
      pages: sources.filter(s => s.text && s.link).map(s => ({ link: s.link, title: s.title })).slice(0, 6),
      seen: { ...prior?.seen, ...Object.fromEntries(sources.map(s => [identity(s), version(s)])) },
      signals: prior?.signals || [], checked: this.now(), nextAt: this.now() + DAY, status: 'watching' };
    this.floors.save();
  }
  check(folder, floor, owners, context) {
    const key = folder + '\0' + floor.id;
    if (this.active.has(key)) return this.active.get(key).promise;
    const controller = new AbortController();
    const promise = this._check(folder, floor, owners, context, controller.signal).finally(() => this.active.delete(key));
    this.active.set(key, { controller, promise });
    return promise;
  }
  stop() { for (const run of this.active.values()) run.controller.abort(); }
  async _check(folder, floor, owners, context, signal) {
    const h = floor.horizon;
    if (!h || !h.questions.length || !owners.length || this.now() < h.nextAt) return;
    const prevNextAt = h.nextAt, prevError = h.error, prevSignals = h.signals.length;
    h.status = 'checking';
    this.floors.save();
    let updated = false;
    try {
      // A pending delivery is resumed before any new model call. Tickets themselves deduplicate the source/question.
      if (!h.pending) {
        const found = (await this.find(h, signal)).filter(f => f.link || f.doi);
        signal.throwIfAborted();
        const fresh = [...new Map(found.filter(f => h.seen[identity(f)] !== version(f)).map(f => [identity(f), f])).values()];
        if (fresh.length) {
          const output = await this.decide(folder, h.request, '这些是已选信源的新材料或变化，不是已证实结论。判断是否影响当前研究，避免被新鲜度、引用数或媒体声量带偏。'
            + '涉及重要前提时追原文、独立反例和发表后质疑。adopt/test 只表示递单核对或提出实验，不修改已批准目标、协议或开始训练。'
            + '\n项目现状：' + context + '\n要持续追踪的问题：' + JSON.stringify(h.questions)
            + '\n可以接手的办公室：' + JSON.stringify(owners) + '\n新材料：' + JSON.stringify(fresh.map((f, i) => ({ n: i + 1, ...f })))
            + '\n返回 <<<SIGNALS_JSON 和 SIGNALS_JSON>>> 包住数组 [{n,action:"watch|test|adopt|defer",reason,owner:"办公室 id",question:"要核对什么"}]。不影响当前方向的只登记，不通知用户。', signal,
            output => decisions(output, fresh, owners));
          h.pending = { signals: decisions(output, fresh, owners), seen: Object.fromEntries(found.map(f => [identity(f), version(f)])) };
          this.floors.save();
        } else h.seen = { ...h.seen, ...Object.fromEntries(found.map(f => [identity(f), version(f)])) };
      }
      if (h.pending) {
        const nextReview = this.now() + DAY;
        for (const item of h.pending.signals) {
          signal.throwIfAborted();
          if (item.owner && !item.ticket) {
            if (!owners.includes(item.owner)) { item.action = 'watch'; delete item.owner; }
            else {
              const ticket = await this.deliver(folder, item);
              if (ticket) item.ticket = ticket.id;
              else { item.action = 'watch'; delete item.owner; } // The room finished while the model was considering the source.
            }
            this.floors.save();
          }
          if (!h.signals.some(s => s.id === item.id)) h.signals.push({ ...item, at: this.now(), nextReview });
        }
        h.seen = { ...h.seen, ...h.pending.seen };
        delete h.pending;
      }
      h.checked = this.now(); h.nextAt = this.now() + DAY; h.status = 'watching'; delete h.error;
      updated = h.signals.length !== prevSignals || Boolean(prevError);
    } catch (error) {
      h.status = signal.aborted ? 'stopped' : 'waiting';
      h.error = words(error.message);
      h.nextAt = signal.aborted ? prevNextAt : this.now() + (h.pending ? 3600000 : DAY);
      updated = !signal.aborted;
      throw error;
    } finally {
      this.floors.save();
      if (!signal.aborted) await this.changed(folder, floor, { updated });
    }
  }
}
function text(horizon) {
  if (!horizon) return '';
  return ['## 新资料跟进', '最近检查：' + new Date(horizon.checked).toISOString(),
    ...(horizon.error ? ['上次未完成：' + horizon.error] : []),
    ...horizon.signals.slice(-12).map(s => '- ' + s.title + ' · ' + ({ watch: '继续关注', test: '值得验证', adopt: '考虑采用', defer: '暂缓' })[s.action] + ' · ' + s.reason + ' · ' + s.link
      + (s.retracted ? '（来源已标为撤稿）' : '') + (s.ticket ? ' · 跟进单：' + s.ticket : ''))].join('\n');
}
module.exports = { ResearchHorizon, decisions, identity, version, text };
