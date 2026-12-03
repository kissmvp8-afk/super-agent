'use strict';

const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const git = promisify(execFile);
const digest = (data) => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
const { schedule } = require('./renderer/routine-schedule');

// Latest eligible local date; a sleeping computer catches up once on wake.
function dueSlot(schedule, now) {
  const next = new Date(now);
  const [hour, min] = schedule.time.split(':').map(Number);
  next.setHours(hour, min, 0, 0);
  if (next.getTime() > now) next.setDate(next.getDate() - 1);
  while (
    (schedule.period === 'weekly' && next.getDay() !== schedule.day) ||
    (schedule.period === 'weekdays' && (next.getDay() === 6 || next.getDay() === 0))
  )
    next.setDate(next.getDate() - 1);
  return next.getTime();
}

function researchRows(project, read) {
  const rows = [];
  for (const floor of project.floors.filter((f) => f.template === 'research')) {
    for (const request of floor.requests) {
      const state = read(request);
      if (!state) continue;
      for (const r of state.rounds || []) {
        if (r.step !== 'decided' || !Array.isArray(r.verdict) || !r.data?.metrics) continue;
        const metrics = r.verdict
          .filter((g) => Number.isFinite(g.value))
          .map((g) => ({
            key: g.key,
            name: g.label || g.key,
            unit: g.unit || '',
            op: g.op,
            target: g.target,
            value: g.value,
          }));
        if (metrics.length)
          rows.push({
            request,
            room: state.direction || state.roadmap?.direction || state.goal || floor.name,
            n: r.n,
            improvement: require('./research-cycles').settings(state.pivotSettings).improvement,
            group: [r.data.mode || '', r.protocolVersion || state.protocol?.version || ''].join('/'),
            metrics,
          });
      }
    }
  }
  return rows.sort((a, b) => a.request.localeCompare(b.request) || a.n - b.n);
}

async function projectRows(folder, list) {
  const requests = await list(folder);
  const rows = requests
    .map((r) => ({
      request: r.id,
      title: String(r.plain || r.text || '')
        .split('\n')[0]
        .slice(0, 80),
      done: r.work?.done ?? r.done ?? 0,
      total: r.work?.total ?? r.total ?? 0,
      failed: r.failed || r.attention?.failed || 0,
      status: r.outline?.status || r.status || '',
      version: r.outline?.version || 0,
      applied: Boolean(r.work?.applied),
    }))
    .sort((a, b) => a.request.localeCompare(b.request));
  let commit = null;
  try {
    commit = (await git('git', ['-C', folder, 'log', '-1', '--format=%H', '--', '.'], { timeout: 3000 })).stdout.trim();
  } catch (e) {
    if (
      !/not a git repository|does not have any commits|Needed a single revision|unknown revision|not found/i.test(
        e.stderr || e.message,
      ) &&
      e.code !== 'ENOENT'
    )
      throw e;
  }
  return { rows, commit };
}

const cell = (v) =>
  String(v ?? '')
    .replace(/[\r\n|<>]/g, ' ')
    .slice(0, 120);
function compare(source, snapshot, known) {
  const previous = new Set(known),
    ids = [],
    lines = [],
    alerts = [];
  if (source === 'external') {
    const nextIds = Array.isArray(snapshot?.ids) ? snapshot.ids : [...known];
    // The first look only learns which papers already exist: a dozen "new" papers on day one would just be noise.
    // A security advisory or an archived dependency is worth saying even the first time.
    const first = !known.length;
    const findings = (snapshot?.findings || []).filter(f => !first || f.kind !== 'new_paper');
    if (first && !findings.length) return { ids: nextIds, body: '', alert: '' };
    for (const f of findings) {
      lines.push('- **' + cell(f.title) + '**' + (f.link ? ' ' + f.link : '') + (f.suggestion ? ' — 建议：' + cell(f.suggestion) : ''));
      if (f.actionable) alerts.push(cell(f.title));
    }
    return { ids: nextIds, body: lines.join('\n'), alert: first ? alerts[0] || '' : snapshot?.alert || alerts[0] || '' };
  }
  if (source === 'rounds') {
    const last = new Map();
    for (const r of snapshot.rows) {
      const hash = digest(r);
      ids.push(hash);
      for (const m of r.metrics) {
        const key = JSON.stringify([r.request, r.group, m.key, m.unit, m.op, m.target]),
          before = last.get(key);
        if (!previous.has(hash)) {
          lines.push([r.room, r.n, m.name, before?.value ?? '—', m.value, m.unit].map(cell).join(' | '));
          if (
            before &&
            Math.abs(m.value - before.value) >= (r.improvement || 0) * (Math.abs(m.target) || 1) &&
            ((m.op === '<=' && m.value > before.value) || (m.op === '>=' && m.value < before.value))
          )
            alerts.push(
              cell(r.room) +
                ' 第 ' +
                r.n +
                ' 轮' +
                cell(m.name) +
                '从 ' +
                before.value +
                ' 变为 ' +
                m.value +
                ' ' +
                cell(m.unit),
            );
        }
        last.set(key, m);
      }
    }
    if (lines.length) lines.unshift('方向 | 轮次 | 指标 | 上轮 | 本轮 | 单位', '--- | --- | --- | --- | --- | ---');
  } else {
    for (const r of snapshot.rows) {
      const hash = digest(r);
      ids.push(hash);
      if (!previous.has(hash)) {
        lines.push('- ' + cell(r.title) + ' · 已完成 ' + r.done + '/' + r.total + (r.failed ? ' · 遇到问题' : ''));
        if (r.failed) alerts.push(cell(r.title) + ' 遇到问题');
      }
    }
    if (snapshot.commit) {
      ids.push(snapshot.commit);
      if (!previous.has(snapshot.commit)) lines.push('项目提交 ' + snapshot.commit.slice(0, 12));
    }
  }
  return { ids, body: lines.join('\n'), alert: alerts[0] || '' };
}

class Routines {
  // work(folder, floor, { findings, signal }): a routine whose words ask for work starts a request (routine-work.js startRun).
  constructor({ store, read, write, changed, notify, work = null, now = Date.now }) {
    Object.assign(this, { store, read, write, changed, notify, work, now });
    this.active = new Map();
    let recovered = false;
    for (const project of Object.values(store.data?.projects || {}))
      for (const f of project.floors) {
        if (f.routine && ['checking', 'working'].includes(f.routine.status)) {
          f.routine.status = 'waiting';
          f.routine.error = '上次检查中断，可点现在检查续上';
          recovered = true;
        }
      }
    if (recovered) store.save();
  }
  run(folder, floor, manual = false) {
    const key = folder + '\0' + floor.id;
    if (this.active.has(key)) return this.active.get(key).promise;
    const controller = new AbortController();
    const promise = this.check(folder, floor, manual, controller.signal).finally(() => this.active.delete(key));
    this.active.set(key, { controller, promise });
    return promise;
  }
  cancel(folder, floor) {
    this.active.get(folder + '\0' + floor.id)?.controller.abort();
  }
  stop() {
    for (const { controller } of this.active.values()) controller.abort();
  }
  async check(folder, floor, manual, signal) {
    const r = floor.routine;
    if (!r || floor.state === 'done') return;
    const onceWhilePaused = !r.enabled && manual === 'once';
    const stopped = () => signal.aborted || (!r.enabled && !onceWhilePaused);
    if (stopped()) return;
    const now = this.now(),
      slot = dueSlot(r.schedule, now);
    if (!manual && (slot < floor.createdAt || slot <= (r.slot || 0))) return;
    if (!onceWhilePaused) r.slot = Math.max(slot, r.slot || 0);
    r.status = 'checking';
    this.store.save();
    try {
      if (r.schedule.action === 'work') return await this.startWork(folder, floor, now, stopped, signal);
      const view = await this.read(folder, r.schedule.source, floor);
      const result = compare(r.schedule.source, view, r.known || []);
      if (stopped()) return;
      r.checked = now;
      if (!result.body) {
        r.known = result.ids;
        r.status = 'skipped';
        return;
      }
      // Persist the scheduled period before dispatch. A restart never repeats an uncertain billed call.
      r.status = 'working';
      this.store.save();
      const note = r.schedule.ai ? await this.write(folder, floor, result.body, signal) : '';
      if (stopped()) return;
      const report = { at: now, body: result.body, note, alert: result.alert };
      r.reports = [...(r.reports || []), report].slice(-8);
      r.known = result.ids;
      r.status = 'done';
      r.error = null;
      this.store.save();
      if (result.alert) this.notify(folder, '例行检查发现变化', result.alert);
    } catch (error) {
      if (stopped()) return;
      r.error = String(error.message || '这次没有完成').slice(0, 200);
      r.status = 'waiting';
    } finally {
      this.store.save();
      this.changed(folder);
    }
  }
  // 到点开工. Watching outside sources first ('external'): no new finding, no request. Other routines start each time; the AI
  // says "这次不用改" when there is nothing to do. Outside the 例行授权 it stops with the reason and tells the person.
  async startWork(folder, floor, now, stopped, signal) {
    const r = floor.routine;
    if (!this.work) throw new Error('这一版还不能按时开工');
    let findings = '', ids = r.known || [];
    if (r.schedule.source === 'external') {
      const result = compare('external', await this.read(folder, 'external', floor), r.known || []);
      if (stopped()) return;
      r.checked = now;
      if (!result.body) {
        r.known = result.ids;
        r.status = 'skipped';
        return;
      }
      ({ body: findings, ids } = result);
    }
    r.checked = now;
    // Saved before anything is opened: a restart never opens a second request for the same time.
    r.status = 'working';
    this.store.save();
    const run = await this.work(folder, floor, { findings, signal });
    r.known = ids;
    r.runs = [...(r.runs || []), { at: now, ...(run.request ? { request: run.request } : {}), ...(run.blocked ? { blocked: run.blocked } : {}) }].slice(-8);
    if (stopped()) return;
    if (run.blocked) {
      r.status = 'waiting';
      r.error = run.blocked;
      this.notify(folder, '例行任务没有开工', run.blocked);
    } else {
      r.status = 'started';
      r.error = null;
    }
  }
}

// External watch for Ops / Routine floors: tracks new papers, GitHub repo updates/releases, and OSV dependency advisories,
// returning structured actionable suggestions instead of passive logs.
async function externalWatch({ keywords = [], repos = [], packages = [], knownIds = [], fetcher = fetch, tokens = {} } = {}) {
  const surveySources = require('./survey-sources');
  const seen = new Set(knownIds);
  const findings = [];
  const nextIds = new Set(knownIds);
  const fromYear = new Date().getFullYear() - 1;

  for (const kw of (keywords || []).slice(0, 3)) {
    try {
      const papers = await surveySources.CONNECTORS.crossref(kw, 5, fromYear, fetcher);
      for (const p of papers) {
        const id = 'paper:' + (p.doi || p.link || p.title);
        nextIds.add(id);
        if (!seen.has(id)) {
          findings.push({
            id, kind: 'new_paper', actionable: true,
            title: '发现相关新论文：' + p.title,
            link: p.link, suggestion: '交由调研层评估新论文《' + p.title + '》是否影响当前路线',
          });
        }
      }
    } catch { /* best-effort watch */ }
  }

  for (const repo of (repos || []).slice(0, 5)) {
    try {
      const hits = await surveySources.CONNECTORS.github_repos(repo, 1, fromYear, fetcher, tokens);
      const hit = hits[0];
      if (!hit) continue;
      const id = 'repo:' + hit.repo + ':' + (hit.health?.days != null ? Math.floor(hit.health.days / 7) : '0');
      nextIds.add(id);
      if (hit.archived && !seen.has('archived:' + hit.repo)) {
        nextIds.add('archived:' + hit.repo);
        findings.push({
          id: 'archived:' + hit.repo, kind: 'repo_archived', actionable: true,
          title: '依赖仓库已归档停更：' + hit.repo,
          link: hit.link, suggestion: '调研替代方案替换已归档的 ' + hit.repo,
        });
      }
    } catch { /* best-effort watch */ }
  }

  if (packages?.length) {
    const vulns = await surveySources.checkVulnerabilities(packages, fetcher);
    for (const v of vulns) {
      for (const cve of v.vulns) {
        const id = 'vuln:' + v.ecosystem + ':' + v.package + ':' + cve.id;
        nextIds.add(id);
        if (!seen.has(id)) {
          findings.push({
            id, kind: 'security_vuln', actionable: true,
            title: '依赖安全漏洞预警：' + v.package + ' (' + cve.id + ')',
            link: 'https://osv.dev/vulnerability/' + encodeURIComponent(cve.id),
            suggestion: '在开发层升级或替换存在 ' + cve.id + ' 的依赖 ' + v.package,
          });
        }
      }
    }
  }

  return {
    findings,
    ids: [...nextIds].slice(-300),
    alert: findings.length ? '外部巡检发现 ' + findings.length + ' 项新动态：' + findings.slice(0, 2).map(f => f.title).join('；') : '',
  };
}

module.exports = { schedule, dueSlot, researchRows, projectRows, compare, externalWatch, Routines };
