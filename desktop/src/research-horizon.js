'use strict';
// Quiet follow-up on a project's chosen sources. State belongs to its survey floor, not another database.
const { digest } = require('./research-protocol');
const { sourceKey, doiOf } = require('./source-link');
const { words } = require('./research-method');
const DAY = 86400000;
function identity(item) { const doi = item.doi || doiOf(item.link); return sourceKey(doi ? 'https://doi.org/' + doi : item.link); }
function version(item) { return digest([identity(item), item.title, item.year, Boolean(item.retracted), item.text || item.abstract || '']); }
const ACTIONS = ['watch', 'test', 'adopt', 'defer', 'scooped'];
const ACTIVE = ['test', 'adopt', 'scooped'];
const WEEK = 7 * DAY;
// 论文发表后常要几周才进 OpenAlex：按发表日期往前多看两个月，看过的由 seen 去重
const INDEX_LAG = 60 * DAY;
// 关键论文（基线、最相近的工作）：之后谁引用了它们，往往就是同方向的新进展
function anchorsFrom(sources, value) {
  const out = [], seen = new Set();
  const add = s => {
    const doi = s.doi || doiOf(s.link);
    if (!doi || seen.has(doi.toLowerCase())) return;
    seen.add(doi.toLowerCase()); out.push({ title: String(s.title || '').slice(0, 300), doi });
  };
  for (const r of value?.novelty?.refs || []) add(r);
  for (const s of sources) add(s);
  return out.slice(0, 4);
}
// OpenAlex：先把 DOI 换成作品编号（记在 horizon.anchors 里，只换一次），再查这之后引用它的新作品
async function citingPapers(anchors, fetcher, since, signal) {
  const found = [];
  for (const a of anchors) {
    signal?.throwIfAborted();
    try {
      if (!a.openalex) {
        const res = await fetcher('https://api.openalex.org/works/doi:' + encodeURIComponent(a.doi) + '?select=id', { headers: { Accept: 'application/json' } });
        if (!res.ok) continue;
        a.openalex = String((await res.json()).id || '').split('/').pop();
        if (!/^W\d+$/.test(a.openalex)) { delete a.openalex; continue; }
      }
      const from = new Date(since - INDEX_LAG).toISOString().slice(0, 10);
      const res = await fetcher('https://api.openalex.org/works?filter=cites:' + a.openalex + ',from_publication_date:' + from
        + '&sort=publication_date:desc&per-page=25&select=id,doi,title,publication_year,abstract_inverted_index,is_retracted', { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      for (const w of (await res.json()).results || []) {
        const abstract = require('./field-papers').abstractFrom(w.abstract_inverted_index);
        found.push({ title: w.title || '', link: w.doi || w.id, doi: doiOf(w.doi), year: w.publication_year || null, abstract,
          retracted: Boolean(w.is_retracted), cites: a.title });
      }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
    }
  }
  return found;
}
// 每周一次请研究负责人按最新进展更新检索词。只收公开学术词，不收路径、邮箱和项目内部名。
const PRIVATE = /(?:^|[\s"'`])(?:\/(?:Users|home|etc|var|tmp|private|opt|root)\/|[A-Za-z]:\\|\\\\)|\S+@\S+\.\S+/i;
function refreshedQueries(text, old) {
  const m = String(text || '').match(/<<<QUERIES_JSON\s*([\s\S]*?)\s*QUERIES_JSON>>>/);
  if (!m) throw Error('没有交回新的检索词');
  const list = JSON.parse(m[1]);
  if (!Array.isArray(list)) throw Error('检索词格式不对');
  const clean = [...new Set(list.filter(q => typeof q === 'string').map(q => q.replace(/\s+/g, ' ').trim()).filter(q => q && q.length <= 160 && !PRIVATE.test(q)))].slice(0, 6);
  if (!clean.length) throw Error('新的检索词都不能用');
  return clean.length >= 2 ? clean : [...new Set([...clean, ...old])].slice(0, 6);
}
function decisions(text, findings, owners) {
  const match = text.match(/<<<SIGNALS_JSON\s*([\s\S]*?)\s*SIGNALS_JSON>>>/);
  if (!match) throw Error('新资料没有交回影响判断');
  const rows = JSON.parse(match[1]);
  if (!Array.isArray(rows) || rows.length !== findings.length || new Set(rows.map(r => r.n)).size !== findings.length)
    throw Error('每项新资料需要记录一次影响判断');
  return findings.map((f, i) => {
    const r = rows.find(r => r.n === i + 1);
    if (!r || !ACTIONS.includes(r.action)) throw Error('新资料的处理行动不对');
    const active = ACTIVE.includes(r.action);
    if (active && !owners.includes(r.owner)) throw Error('需要跟进的新资料必须交给本项目现有的办公室');
    return { id: digest([identity(f), version(f)]), source: identity(f), title: f.title, link: f.link,
      retracted: Boolean(f.retracted), action: r.action, reason: words(r.reason),
      ...(active ? { owner: r.owner, question: words(r.question) } : {}) };
  });
}
class ResearchHorizon {
  constructor({ floors, find, decide, deliver, changed, refresh = null, scooped = null, now = Date.now }) {
    Object.assign(this, { floors, find, decide, deliver, changed, refresh, scooped, now });
    this.active = new Map();
  }
  // fallback：调研没列「继续追踪的问题」时，用本课题拟新增的贡献或目标当默认问题，跟进照样开着（2026-12-22）
  track(folder, floor, request, plans, sources, method, { fallback = '', value = null } = {}) {
    this.active.get(folder + '\0' + floor.id)?.controller.abort();
    const questions = method?.questions?.length ? method.questions
      : fallback ? ['有没有新工作已经做了、或者推翻了：' + String(fallback).slice(0, 300)] : [];
    if (!questions.length) {
      if (floor.horizon) Object.assign(floor.horizon, { questions: [], status: 'done' });
      this.floors.save(); return;
    }
    const prior = floor.horizon;
    sources = sources.filter(s => s.link || s.doi);
    floor.horizon = { request, questions, anchors: anchorsFrom(sources, value), refreshedAt: prior?.refreshedAt ?? this.now(),
      ...(value?.contribution ? { contribution: value.contribution } : {}),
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
      if (!h.pending && this.refresh && this.now() - (h.refreshedAt ?? h.checked ?? 0) >= WEEK) {
        try {
          const text = await this.refresh(folder, h.request, '按最近一周的进展更新本课题的跟进检索词。只写公开学术英文词，2～6 条，覆盖原问题和新出现的说法。'
            + '\n要持续追踪的问题：' + JSON.stringify(h.questions) + (h.contribution ? '\n本课题拟新增的贡献：' + h.contribution : '')
            + '\n现在的检索词：' + JSON.stringify(h.queries) + '\n最近登记的新资料：' + JSON.stringify(h.signals.slice(-8).map(x => x.title))
            + '\n返回 <<<QUERIES_JSON 和 QUERIES_JSON>>> 包住字符串数组。', signal);
          h.previousQueries = h.queries;
          h.queries = refreshedQueries(text, h.queries);
        } catch (error) {
          if (signal.aborted) throw error;   // a failed refresh keeps the old queries until next week
        }
        h.refreshedAt = this.now();
        this.floors.save();
      }
      if (!h.pending) {
        const found = (await this.find(h, signal)).filter(f => f.link || f.doi);
        signal.throwIfAborted();
        const fresh = [...new Map(found.filter(f => h.seen[identity(f)] !== version(f)).map(f => [identity(f), f])).values()];
        if (fresh.length) {
          const output = await this.decide(folder, h.request, '这些是已选信源的新材料或变化，不是已证实结论。判断是否影响当前研究，避免被新鲜度、引用数或媒体声量带偏。'
            + (h.contribution ? '\n本课题拟新增的贡献：' + h.contribution + '。新材料已经做了同样的事、会让这个贡献不再成立时用 scooped，并交给研究办公室。' : '')
            + '涉及重要前提时追原文、独立反例和发表后质疑。adopt/test 只表示递单核对或提出实验，不修改已批准目标、协议或开始训练。'
            + '\n项目现状：' + context + '\n要持续追踪的问题：' + JSON.stringify(h.questions)
            + '\n可以接手的办公室：' + JSON.stringify(owners) + '\n新材料：' + JSON.stringify(fresh.map((f, i) => ({ n: i + 1, ...f })))
            + '\n返回 <<<SIGNALS_JSON 和 SIGNALS_JSON>>> 包住数组 [{n,action:"watch|test|adopt|defer|scooped",reason,owner:"办公室 id",question:"要核对什么"}]。不影响当前方向的只登记，不通知用户；scooped 会通知用户并在下一轮结束时请规划会审要不要换方向。', signal,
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
          // 可能被抢先：告诉用户，并让研究办公室在下一轮结束时会审方向（只提醒一次）
          if (item.action === 'scooped' && item.owner && !item.flagged && this.scooped) {
            await this.scooped(folder, item);
            item.flagged = true;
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
    ...(horizon.anchors?.length ? ['跟踪引用：' + horizon.anchors.map(a => a.title || a.doi).join('；')] : []),
    ...(horizon.queries?.length ? ['检索词：' + horizon.queries.join('；')] : []),
    ...horizon.signals.slice(-12).map(s => '- ' + s.title + ' · ' + ({ watch: '继续关注', test: '值得验证', adopt: '考虑采用', defer: '暂缓', scooped: '可能被抢先' })[s.action] + ' · ' + s.reason + ' · ' + s.link
      + (s.retracted ? '（来源已标为撤稿）' : '') + (s.ticket ? ' · 跟进单：' + s.ticket : ''))].join('\n');
}
module.exports = { ResearchHorizon, decisions, identity, version, text, anchorsFrom, citingPapers, refreshedQueries, WEEK };
