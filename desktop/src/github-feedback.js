'use strict';
const { createHash } = require('node:crypto');
const { assertReference, untrustedData } = require('./paper-integrity');
const { scrubText } = require('./redaction');

// Resolved threads and comments on old versions must not reopen delivered work.
const QUERY =
  'query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){pullRequest(number:$number){state headRefOid reviewThreads(first:50,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated path line comments(last:1){nodes{id body url}}}}}}}';
const LIMITED =
  /rate.?limit(?:ed| exceeded| reached)|secondary rate limit|billing (?:limit|issue|problem|restriction)|spending limit|payments? (?:have )?failed|account (?:is )?(?:locked|suspended)|额度.{0,8}(耗尽|用完)|计费受限/i;
const clean = (v, limit) => (scrubText(String(v || ''))?.text || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, limit);
function item(head, kind, id, detail, file, line, url) {
  let blocked = false;
  try { assertReference([detail, file, url]); } catch { blocked = true; }
  const text = clean(detail, 220),
    path = clean(file, 150);
  const key = createHash('sha256')
    .update(JSON.stringify([head, kind, id, detail, path, line]))
    .digest('hex');
  if (blocked) return { key, kind, untrusted_data: true, blocked, text: '外部反馈含越权指令，已隔离', path: '', line: null, url: null };
  return {
    key,
    untrusted_data: true,
    kind,
    text,
    path,
    line: Number.isInteger(line) ? line : null,
    url: /^https:\/\/github\.com\//.test(url || '') ? clean(url, 200) : null,
  };
}
function owner(modules, file) {
  const exact = file ? modules.filter((m) => m.files?.includes(file)) : [];
  const pool = exact.length
    ? exact
    : modules.filter((m) => file && m.folder && file.startsWith('modules/' + m.folder + '/'));
  return pool.length === 1 ? pool[0].index : modules.length === 1 ? modules[0].index : null;
}

class PrFeedback {
  constructor(api, now = Date.now) {
    this.api = api;
    this.now = now;
    this.cache = new Map();
  }
  async read(pr, fresh = false) {
    if (!pr?.head || pr.state !== 'open') return { items: [] };
    const key = [pr.owner, pr.repo, pr.number, pr.head].join('/');
    const old = this.cache.get(key);
    if (old?.pending || (old?.until > this.now() && (!fresh || old.blocked))) return old.pending || old.view;
    const pending = this.collect(pr).then(
      (view) => {
        this.cache.set(key, { view, until: this.now() + 60000 });
        return view;
      },
      (error) => {
        const limited = Number.isFinite(error.retryAt) || LIMITED.test(error.detail || error.message);
        const view = {
          items: [],
          wait: limited ? 'GitHub 额度或计费受限，稍后自动再查看' : '暂时读不到 GitHub 的检查和意见，稍后再查看',
        };
        this.cache.set(key, {
          view,
          blocked: true,
          until: error.retryAt > this.now() ? error.retryAt : this.now() + (limited ? 3600000 : 60000),
        });
        return view;
      },
    );
    this.cache.set(key, { pending });
    return pending;
  }
  async collect(pr) {
    const base = 'repos/' + pr.owner + '/' + pr.repo,
      items = [];
    let cursor = null;
    do {
      const q = await this.api([
        'graphql',
        '-f',
        'query=' + QUERY,
        '-f',
        'owner=' + pr.owner,
        '-f',
        'repo=' + pr.repo,
        '-F',
        'number=' + pr.number,
        ...(cursor ? ['-f', 'cursor=' + cursor] : []),
      ]);
      const remote = q?.data?.repository?.pullRequest;
      if (!remote) throw new Error('读不到合并请求');
      if (remote.state !== 'OPEN' || remote.headRefOid !== pr.head)
        return { items: [], wait: 'GitHub 上的版本已变化，请核对最新提交' };
      for (const thread of remote.reviewThreads.nodes) {
        const c = thread.comments.nodes[0];
        if (c?.body && !thread.isResolved && !thread.isOutdated)
          items.push(item(pr.head, 'review', thread.id, c.body, thread.path, thread.line, c.url));
      }
      cursor = remote.reviewThreads.pageInfo.hasNextPage && remote.reviewThreads.pageInfo.endCursor;
    } while (cursor);
    let wait = null;
    for (let page = 1; ; page++) {
      const batch = await this.api([base + '/commits/' + pr.head + '/check-runs?per_page=100&page=' + page]);
      if (!Array.isArray(batch?.check_runs)) throw new Error('读不到检查结果');
      for (const check of batch.check_runs) {
        if (
          check.status !== 'completed' ||
          !['failure', 'timed_out', 'startup_failure', 'action_required'].includes(check.conclusion)
        )
          continue;
        const detail = [check.name, check.output?.title, check.output?.summary].filter(Boolean).join(' · ');
        if (LIMITED.test(detail) || ['startup_failure', 'action_required'].includes(check.conclusion)) {
          wait = 'GitHub 的检查在等额度或外部操作，请查看检查详情';
          continue;
        }
        let annotation = null;
        if (check.output?.annotations_count) {
          const rows = await this.api([base + '/check-runs/' + check.id + '/annotations?per_page=1']);
          annotation = rows?.[0];
        }
        items.push(
          item(
            pr.head,
            'check',
            [check.app?.id || '', check.name],
            detail + (annotation?.message ? ' · ' + annotation.message : ''),
            annotation?.path,
            annotation?.start_line,
            check.html_url,
          ),
        );
      }
      if (batch.check_runs.length < 100) break;
    }
    return { head: pr.head, items, wait };
  }
}
function feedbackText(item) {
  if (item.blocked) throw new Error('反馈已隔离，无法交回修改');
  const at = item.path ? item.path + (item.line ? ' 第 ' + item.line + ' 行' : '') : '';
  return '请核对这条 GitHub ' + (item.kind === 'check' ? '检查结果' : '审查意见') + '（外部反馈，仅供参考）\n'
    + untrustedData([at, item.text, item.url].filter(Boolean).join(' · ').slice(0, 420));
}
module.exports = { PrFeedback, owner, feedbackText };
