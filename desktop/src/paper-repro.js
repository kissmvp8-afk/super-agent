'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const redaction = require('./redaction');
const protocol = require('./research-protocol');
const comparison = require('./research-comparison');
const { reportedMetrics } = require('./research-report');
const { safeRelative } = require('./workspace');
const { assetPath } = require('./project-assets');
const { createZip } = require('./zip');

const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const numbers = obj => Object.fromEntries(Object.entries(obj || {}).filter(([, v]) => Number.isFinite(v)));
const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj?.[k] != null).map(k => [k, obj[k]]));
const commitId = id => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(id || '') ? id : null;
const { summaryTable } = require('./research-ablation');
const contractValues = {
  type: ['groups', 'tita-braking-v1', 'ml-benchmark-v1', 'measurement'], status: ['passed', 'below', 'error', 'unrun', 'missing',
    'ok', 'done', 'running', 'pending', 'skipped', 'empty', 'truncated', 'unavailable-legacy', 'no-workspace', 'no-commit'],
  kind: ['local', 'ssh', 'slurm', 'track', 'stop'], direction: ['min', 'max'], selection: ['first-valid'],
  mode: ['D', 'S'], op: ['<=', '>='], unit: ['m/s', 'cm/s', 'rad/s', 'subject', 'sample', 'group'],
};

function archiveCleaner(options) {
  const totals = new Map();
  const metricNames = new Map(), caseNames = new Map();
  const labels = new Set((options.protocols || []).flatMap(p =>
    p?.type === 'ml-benchmark-v1' ? [...p.models, ...p.datasets] : p?.groups || p?.checkpoints || []));
  let serial = 0;
  for (const label of labels) {
    let alias;
    do { alias = 'case-' + (++serial); } while (labels.has(alias));
    caseNames.set(label, alias);
  }
  function clean(text) {
    const result = redaction.scrubArchiveText(text, options);
    if (!result) throw Error('可复现归档含有无法检查的文本');
    for (const { kind, count } of result.redactions) totals.set(kind, (totals.get(kind) || 0) + count);
    return result.text;
  }
  function metricName(value) {
    if (clean(value) === value) return value;
    if (!metricNames.has(value)) metricNames.set(value, '[metric-' + (metricNames.size + 1) + ']');
    return metricNames.get(value);
  }
  function tree(value, field) {
    if (typeof value === 'string') {
      if (['commit', 'headCommit', 'baseCommit', 'projectHead'].includes(field)) return options.anonymous ? null : commitId(value);
      if (['key', 'primaryKey', 'budgetKey'].includes(field)) return metricName(value);
      // Preserve protocol discriminators even when a project or person has the same name.
      if (Object.hasOwn(contractValues, field) && contractValues[field].includes(value)) return value;
      const text = clean(value);
      return text !== value && ['caseLabel', 'checkpoint', 'group', 'mode'].includes(field) && caseNames.has(value) ? caseNames.get(value) : text;
    }
    if (Array.isArray(value)) return value.map(item => tree(item, ['groups', 'checkpoints', 'models', 'datasets'].includes(field) ? 'caseLabel' : undefined));
    if (!value || typeof value !== 'object') return value;
    const entries = Object.entries(value).map(([k, v]) => [
      ['metrics', 'observations', 'units', 'precision', 'bounds', 'lo', 'hi'].includes(field) ? metricName(k) : k, tree(v, k),
    ]);
    const out = Object.fromEntries(entries);
    if (Object.keys(out).length !== entries.length) throw Error('脱敏后的指标名称发生重名，请核对指标定义');
    return out;
  }
  return { clean, tree, report: () => [...totals].map(([kind, count]) => ({ kind, count })) };
}

function changesFromNames(list) {
  const fields = list.split('\0'), changes = [];
  for (let i = 0; i < fields.length && fields[i];) {
    const status = fields[i++], names = [fields[i++]];
    if (/^[RC]/.test(status)) names.push(fields[i++]);
    changes.push(names);
  }
  return changes;
}

function binaryPaths(numstat) {
  const parts = numstat.split('\0'), files = new Set();
  for (let i = 0; i < parts.length && parts[i];) {
    const [, added, removed, file] = /^([^\t]+)\t([^\t]+)\t([\s\S]*)$/.exec(parts[i++]);
    const paths = file ? [file] : [parts[i++], parts[i++]]; // rename record with -z
    if (added === '-' && removed === '-') for (const rel of paths) files.add(rel);
  }
  return files;
}

async function capturePatch(ws, winner, cleaner, legacy) {
  const patch = { status: legacy ? 'unavailable-legacy' : 'no-workspace', baseCommit: null,
    headCommit: commitId(winner?.change?.commit), filesChanged: [], binaryFiles: [], droppedPrivateFiles: [], patchText: '' };
  let projectHead = null;
  if (!ws || legacy) return { patch, projectHead };
  const unavailable = Symbol('workspace unavailable');
  const git = async (...args) => {
    try { return await ws.git(...args); } catch { throw unavailable; }
  };
  try {
    let base;
    try { base = ws.base(); } catch { throw unavailable; }
    patch.baseCommit = commitId(base?.commit);
    projectHead = commitId(base?.projectHead);
    if (!patch.baseCommit || !patch.headCommit) patch.status = 'no-commit';
    else if (patch.baseCommit === patch.headCommit) patch.status = 'empty';
    else {
      const range = [patch.baseCommit, patch.headCommit];
      const diff = ['--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames'];
      const changes = changesFromNames(await git([...diff, '--name-status', '-z', ...range]));
      const safe = [];
      for (const names of changes) {
        const excluded = names.filter(rel => !safeRelative(rel) || /[\x00-\x1f]/.test(rel) || redaction.privateFile(rel));
        if (excluded.length) {
          patch.droppedPrivateFiles.push(...excluded.filter(rel => safeRelative(rel) && !/[\x00-\x1f]/.test(rel)));
        } else safe.push(names);
      }
      patch.status = 'empty';
      let bytes = 0;
      // Bound the pathspec argument list. Preserve both endpoints of a rename in each invocation.
      for (let i = 0; i < safe.length; i += 32) {
        const batch = safe.slice(i, i + 32);
        const binary = binaryPaths(await git([...diff, '--numstat', '-z', ...range, '--', ...batch.flat()]));
        for (const names of batch) {
          if (names.some(rel => binary.has(rel))) { patch.binaryFiles.push(...names); continue; }
          if (names.some(assetPath)) { patch.droppedPrivateFiles.push(...names); continue; }
          patch.filesChanged.push(...names);
          if (patch.status === 'truncated') continue;
          const raw = await git([...diff, ...range, '--', ...names], { buffer: true });
          if (!redaction.scrubText(raw)) {
            patch.binaryFiles.push(...names);
            patch.filesChanged.splice(-names.length);
            continue;
          }
          const text = cleaner.clean(raw);
          const next = Buffer.byteLength(text);
          if (bytes + next > MAX_PATCH_BYTES) { patch.status = 'truncated'; continue; }
          bytes += next;
          patch.patchText += text;
          if (bytes) patch.status = 'ok';
        }
      }
    }
  } catch (error) {
    // Git may disappear between exists(), listing the paths and reading a blob.
    // Privacy/format errors must reach the caller, never bypass the export gate.
    if (error !== unavailable) throw error;
    Object.assign(patch, { status: 'no-workspace', patchText: '', filesChanged: [] });
  }
  return { patch, projectHead };
}

// Keep only the measurement contract. User-provided extra fields (including sample IDs) never enter the spool.
function rawTrials(trials, thresholds) {
  return trials.map(raw => {
    if (!raw || typeof raw !== 'object') return null;
    const row = numbers(pick(raw, ['initial', 'seed', 'trainingSeed', 'evaluationSeed', 'exitCode', 'decimals']));
    if (raw.metrics) row.metrics = numbers(raw.metrics);
    if (raw.exitCode != null && row.exitCode == null) row.exitCode = -1;
    if (raw.decimals != null && row.decimals == null) row.decimals = -1;
    for (const k of ['group', 'checkpoint', 'mode']) if (typeof raw[k] === 'string') row[k] = raw[k];
    for (const k of ['survived', 'taskPass']) if (typeof raw[k] === 'boolean') row[k] = raw[k];
    if (raw.observations && typeof raw.observations === 'object') {
      row.observations = Object.fromEntries(thresholds.filter(t => raw.observations[t.key]).map(t => {
        const item = raw.observations[t.key], fields = numbers(pick(item, ['value', 'decimals']));
        for (const k of ['type', 'unit', 'statistic']) if (typeof item[k] === 'string') fields[k] = item[k];
        return [t.key, fields];
      }));
    }
    if (Array.isArray(raw.samples)) row.samples = raw.samples.map(s => s == null ? null : numbers(pick(s, ['step', 'vx', 'vy', 'wz'])));
    return row;
  });
}

function splitCounts(data) {
  if (!data) return null;
  let audit = data;
  if (!audit.counts && Array.isArray(audit.train) && Array.isArray(audit.test)) audit = require('./research-method').splitAudit(audit);
  if (!audit.counts) return null;
  const sets = ['train', 'validation', 'test'];
  return { unit: audit.unit, counts: numbers(pick(audit.counts, sets)), duplicate: numbers(pick(audit.duplicate, sets)),
    overlap: (audit.overlap || []).filter(p => sets.includes(p.a) && sets.includes(p.b) && Number.isInteger(p.count))
      .map(p => pick(p, ['a', 'b', 'count'])), status: audit.status,
    ...(audit.temporalOverlap ? { temporalLeak: audit.temporalLeak, temporalOverlap: audit.temporalOverlap.map(p => pick(p, ['a', 'b'])) } : {}) };
}

function gpuCount(machine) {
  if (machine?.assigned?.gpu != null) return 1;
  if (Number.isInteger(machine?.gpuCount) && machine.gpuCount >= 0) return machine.gpuCount;
  return Array.isArray(machine?.gpus) ? machine.gpus.length : null;
}

function elapsed(run) {
  if (Number.isFinite(run?.elapsedMs)) return Math.max(0, run.elapsedMs);
  const end = run?.endedAt ?? run?.stopped;
  return Number.isFinite(end) && Number.isFinite(run?.startedAt) ? Math.max(0, end - run.startedAt) : null;
}

// Run tokens survive reconnects. Use each once, even when the same terminal status is polled again.
function computeSummary(rounds, machine, accepted) {
  let totalRuns = 0, totalRoundsAttempted = 0, failedRuns = 0, totalElapsedMs = 0, gpuMs = 0, missingElapsedRuns = 0;
  let unknownGpu = false;
  for (const r of rounds.filter(r => !r.imported && !r.sharedResult)) {
    const runs = new Map((r.runHistory || []).map(a => [a.attempt, a]));
    const tokens = [...(r.trace?.attempts || []), r.comparison?.pilot?.attempt, ...(r.observations || []).map(a => a.attempt)];
    for (const attempt of tokens) if (attempt != null && !runs.has(attempt)) runs.set(attempt, {});
    for (const { attempt } of r.executionErrors || []) runs.set(attempt, { ...runs.get(attempt), failed: true });
    const last = r.run?.job?.token || r.trace?.attempts?.at(-1) || 'last';
    if (r.run && (r.run.job || r.run.ok != null || elapsed(r.run) != null))
      runs.set(last, { elapsedMs: elapsed(r.run), gpuCount: gpuCount(r.run.config || machine), ...runs.get(last),
        failed: runs.get(last)?.failed || r.run.ok === false });
    // Early states have measurements but no job tokens or timings.
    if (!tokens.some(t => t != null) && !r.runHistory?.length) {
      for (const [i] of (r.expertTrials || []).entries()) runs.set('prior-' + i, {});
      if (r.data?.metrics && !runs.has(last)) runs.set(last, {});
    }
    if (runs.size) totalRoundsAttempted++;
    for (const run of runs.values()) {
      totalRuns++;
      if (run.failed) failedRuns++;
      if (run.elapsedMs == null) missingElapsedRuns++;
      else totalElapsedMs += run.elapsedMs;
      if (run.gpuCount == null || run.elapsedMs == null) unknownGpu = true;
      else gpuMs += run.gpuCount * run.elapsedMs;
    }
  }
  return { totalRoundsAttempted, acceptedRounds: accepted.filter(r => !r.imported && !r.sharedResult).length, totalRuns,
    failedRuns, totalElapsedMs, missingElapsedRuns, estimatedGpuHours: unknownGpu || !totalRuns ? null : gpuMs / 3600000 };
}

function trialRound(r, accepted, attemptId, readTrials, ablation, metric = null) {
  const commit = r.trace?.commit || r.change?.commit;
  const latest = r.trace?.attempts?.at(-1) || r.run?.job?.token;
  const observations = (r.observations || []).map(row => ({
    ...pick(row, ['protocol', 'checkpoint', 'initial', 'mode', 'trainingSeed', 'evaluationSeed', 'status', 'reason', 'survived', 'taskPass', 'windows', 'bounds', 'units']),
    ...(row.metrics ? { metrics: numbers(row.metrics) } : {}), attempt: attemptId(row.attempt),
  }));
  const attempts = [...new Set([...(r.trace?.attempts || []), ...(r.observations || []).map(row => row.attempt)].filter(Boolean))];
  const raw = attempts.flatMap(id => {
    const record = readTrials?.(id);
    return (record?.batches || (record ? [record] : [])).map(trials => ({ attempt: attemptId(id), ...(r.attemptSeeds && Object.hasOwn(r.attemptSeeds, id) ? { seed: r.attemptSeeds[id] } : {}), trials }));
  });
  const c = r.comparison;
  return { n: r.n, title: r.title || '', accepted, imported: Boolean(r.imported), shared: Boolean(r.sharedResult),
    ...(r.ablationId ? { ablationId: r.ablationId, fromA0: r.baseCommit === ablation?.baseCommit, evaluatorDigest: r.evaluatorDigest } : {}),
    ...(r.data?.controls ? { controls: { passed: r.data.controls.passed, failed: r.data.controls.failed.length } } : {}),
    ...(r.data?.replicates ? { replicates: Object.fromEntries(Object.entries(r.data.replicates).map(([k, s]) => [k, { independentN: s.independentN, totalRows: s.totalRows, technicalCollapseCount: s.technicalCollapseCount }])) } : {}),
    commit: commitId(commit), seed: r.trace?.seed ?? null, attempt: attemptId(latest),
    protocol: r.protocol?.id || r.coverage?.protocol || r.observations?.at(-1)?.protocol || null,
    comparison: c ? { ...pick(c, ['result', 'scope', 'mean']), ...(c.pilot ? { pilot: {
      ...pick(c.pilot, ['commit', 'seed']), metrics: numbers(c.pilot.metrics), attempt: attemptId(c.pilot.attempt) } } : {}) } : null,
    ...(r.data?.seedRuns?.length ? { seedRuns: r.data.seedRuns.map(t => ({ seed: t.seed, metrics: numbers(t.metrics) })) } : {}),
    metrics: numbers(r.data?.metrics), verdict: (r.verdict || []).map(t => ({ key: t.key, value: t.value ?? null, pass: t.pass })),
    passed: r.passed ?? null, observations, trials: raw,
    expertTrials: (r.expertTrials || []).map(t => ({ replicated: t.replicated === true, commit: commitId(t.commit),
      sameVersion: Boolean(t.commit && t.commit === commit), ...(t.comparable === false ? { comparable: false } : {}), seed: t.seed ?? null, metrics: numbers(t.metrics) })),
    splits: splitCounts(r.data?.splits), mode: r.data?.mode ?? null, precision: r.data?.precision ? numbers(r.data.precision) : null,
    // (9th CartPole run) the plans tried beside this one in the same round and not taken: their judged numbers, so the package
    // shows what else was tried, not only the winner
    ...(r.fork?.children?.length && r.step !== 'fork' ? { alternatives: r.fork.children.filter(c => !c.chosen).map(c => ({
      title: String(c.title || '').slice(0, 120), finished: Boolean(c.done && !c.failed), passed: c.passed ?? null,
      primary: metric ? { key: metric.key, value: require('./research-fork').valueOf(c, metric.key) } : null,
      metrics: numbers(c.metrics), verdict: (c.verdict || []).map(t => ({ key: t.key, value: t.value ?? null, pass: Boolean(t.pass) })) })) } : {}) };
}

async function captureResearchRepro({ state, accepted, ws, machine, legacy = false, readTrials, winnerRound }) {
  const rounds = state.rounds || [], roadmap = state.roadmap || {};
  accepted ??= rounds.filter(r => r.step === 'decided' && r.verdict && r.critique?.verdict !== 'changes' && !r.expertProblems?.length);
  const winner = accepted.find(r => r.n === (state.handoff ? state.handoff.best?.n : winnerRound));
  const previous = new Map();
  for (const r of rounds) {
    const id = r.protocol?.id || r.coverage?.protocol;
    if (!id || id === state.protocol?.id || previous.has(id)) continue;
    if (r.protocol?.type) previous.set(id, r.protocol);
    else if (r.coverage?.rows) {
      const labels = key => [...new Set(r.coverage.rows.map(row => row[key]))];
      const type = r.coverage.type;
      if (type === 'ml-benchmark-v1') {
        previous.set(id, { id, type, models: labels('checkpoint'), datasets: labels('mode'), evaluationSeeds: labels('initial') });
      } else previous.set(id, { id, type, [type === 'groups' ? 'groups' : 'checkpoints']: labels('checkpoint') });
    }
  }
  const previousProtocols = [...previous.values()];
  const cleaner = archiveCleaner({ protocols: [state.protocol, ...previousProtocols],
    extraSensitive: [state.folder, ws?.root, ws?.files, machine?.folder, machine?.host].filter(Boolean) });
  const { patch, projectHead } = await capturePatch(ws, winner, cleaner, legacy);
  const attemptIds = new Map();
  const attemptId = id => {
    if (id == null) return null;
    if (!attemptIds.has(id)) attemptIds.set(id, 'attempt-' + (attemptIds.size + 1));
    return attemptIds.get(id);
  };
  const thresholds = roadmap.thresholds || [];
  // Roadmap amendments and imported rounds can have their own locked targets.
  const roundThresholds = Object.fromEntries(accepted.flatMap(r => {
    const locked = r.verdict.map(t => pick(t, ['key', 'label', 'op', 'target', 'unit', 'statistic']));
    return locked.every(t => t.op && Number.isFinite(t.target)) && JSON.stringify(locked) !== JSON.stringify(thresholds) ? [[r.n, locked]] : [];
  }));
  const metric = require('./research-report').primaryMetric(state);
  const trialsRaw = rounds.map(r => trialRound(r, accepted.includes(r), attemptId, readTrials, state.ablation, metric));
  let ablation;
  if (state.ablation) {
    ablation = { ...pick(state.ablation, ['schema', 'status', 'baseRound', 'baseCommit', 'evaluationFiles', 'seeds', 'primaryKey', 'direction']),
      evaluatorDigest: state.ablation.evaluatorDigest, variants: state.ablation.variants.map(v => ({
        ...pick(v, ['id', 'variant', 'disabled', 'role', 'status', 'link', 'reason']), round: v.round })) };
    same(ablationChecks(ablation, trialsRaw), summaryTable(state.ablation), '消融实测汇总', 1e-9);
  }
  const seedRounds = winner ? trialsRaw.filter(r => r.n === winner.n) : trialsRaw;
  const measuredSeeds = [...new Set(seedRounds.flatMap(r => [...ownMeasurements(r).map(t => t.seed), ...r.expertTrials.filter(t => t.sameVersion).map(t => t.seed)])
    .filter(Number.isInteger))].sort((a, b) => a - b);
  const currentMachine = winner?.run?.config || machine;
  const snapshot = cleaner.tree({ schema: 1, frozenAt: state.doneAt ?? Date.now(), request: state.request, goal: roadmap.goal || state.goal || '',
    winner: winner ? { round: winner.n, title: winner.title, commit: winner.change?.commit ?? null, baseCommit: patch.baseCommit,
      projectHead, checkpoint: safeRelative(winner.checkpoint) ? winner.checkpoint : null, seed: winner.trace?.seed ?? null } : null,
    commands: { train: winner?.trace?.commands?.train || roadmap.train || '', eval: winner?.trace?.commands?.eval || roadmap.eval || '',
      optimization: roadmap.optimization ?? null, evaluationFiles: roadmap.optimization?.evaluationFiles || [],
      seeds: roadmap.optimization ? comparison.requiredSeeds(state) : measuredSeeds },
    protocol: state.protocol ?? null, previousProtocols, thresholds, roundThresholds, trialsRaw, ...(ablation ? { ablation } : {}),
    environment: { osPlatform: process.platform, osArch: process.arch, nodeVersion: process.version,
      machine: { kind: currentMachine?.kind || null, paid: Boolean(currentMachine?.paid),
        gpuModel: currentMachine?.gpuModel ?? currentMachine?.gpus?.[0]?.name ?? winner?.trace?.env?.gpu?.[0]?.split(',')[0]?.trim() ?? null, gpuCount: gpuCount(currentMachine) },
      // 训练机上记下的环境（machine.js 的环境快照）和登记数据集的校验值；旧轮次没有时为 null
      trainingMachine: winner?.trace?.env ? { python: winner.trace.env.python, packages: winner.trace.env.packages, key: winner.trace.env.key,
        gpu: winner.trace.env.gpu, cuda: winner.trace.env.cuda, os: winner.trace.env.os } : null,
      datasets: (winner?.trace?.datasets || []).map(d => ({ path: d.path, sha256: d.sha256, ...(d.missing ? { missing: true } : {}), ...(d.large ? { large: true } : {}) })),
      logs: (winner?.trace?.artifacts || []).filter(a => a.attempt === winner?.trace?.attempts?.at(-1)).flatMap(a => a.files)
        .filter(f => !f.missing).map(f => ({ name: f.name, size: f.size, sha256: f.sha256, ...(f.truncated ? { truncated: true } : {}) })),
      computeSummary: computeSummary(rounds, machine, accepted) } });
  // patchText was scrubbed per file so the size limit applies to whole, already-redacted diffs.
  snapshot.codePatch = { ...cleaner.tree({ ...patch, patchText: '' }), patchText: patch.patchText };
  snapshot.redactions = cleaner.report();
  return snapshot;
}

function cleanRawTrials(trials, thresholds, folder) {
  const cleaned = archiveCleaner({ extraSensitive: [folder] }).tree(rawTrials(trials, thresholds));
  redaction.assertArchiveClean(new Map([['trials-raw.json', json(cleaned)]]));
  return cleaned;
}

function recordRawTrials(file, trials, thresholds, folder) {
  const raw = cleanRawTrials(trials, thresholds, folder);
  let batches = [];
  try { ({ batches } = JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (require('node:util').isDeepStrictEqual(raw, batches.at(-1))) return;
  batches.push(raw);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  require('./state-json').writeStateJson(file, { batches });
}

// Also embedded in the standalone verifier. The batch average is not an additional seed.
function ownMeasurements(round) {
  return round.seedRuns?.length ? round.seedRuns : [round];
}

// Rebuild the comparison from accepted measurements. The plan contains only assignments and locked conditions.
function ablationChecks(plan, rounds) {
  const variants = plan.variants.map(v => {
    if (v.status !== 'done') return { ...v, seedValues: [] };
    const round = rounds.find(r => r.n === v.round);
    if (!round?.accepted || round.controls?.failed || (v.role !== 'full' &&
        (round.ablationId !== v.id || !round.fromA0 || round.evaluatorDigest !== plan.evaluatorDigest)) ||
        (v.role === 'full' && (v.round !== plan.baseRound || round.commit !== plan.baseCommit))) throw Error(v.id + ' 消融轮次或条件不符');
    const runs = [...round.expertTrials.filter(t => t.sameVersion && t.replicated && t.comparable !== false), ...ownMeasurements(round)];
    const values = new Map(runs.filter(t => Number.isSafeInteger(t.seed) && Number.isFinite(t.metrics?.[plan.primaryKey]))
      .map(t => [t.seed, t.metrics[plan.primaryKey]]));
    if (!plan.seeds.every(s => values.has(s))) throw Error(v.id + ' 缺少指定种子的实测');
    return { ...v, seedValues: plan.seeds.map(s => values.get(s)) };
  });
  return summaryTable({ ...plan, variants });
}

function comparisonChecks(rounds, plan, winnerRound, independent, compare) {
  const base = rounds.find(r => r.n === 0), winner = rounds.find(r => r.n === winnerRound);
  if (!base || !winner || winner === base) return {};
  const objective = winner.comparison && plan.optimization;
  if (objective && winner.comparison.scope !== base.comparison?.scope) return {};
  const metrics = objective ? [{ key: objective.key, op: objective.direction === 'min' ? '<=' : '>=' },
    ...plan.thresholds.filter(t => t.key !== objective.key)] : plan.thresholds;
  const samples = (r, k) => independent([...r.expertTrials.filter(t => t.sameVersion), ...ownMeasurements(r)], k);
  const checks = [];
  for (const { key, op } of metrics) {
    const result = compare(samples(base, key), samples(winner, key), { lowerIsBetter: op === '<=' });
    if (result.ok) {
      const { nBaseline, nTreatment, baselineMean, treatmentMean, tStat, pValue, cohenD } = result;
      checks.push([key, { nBaseline, nTreatment, baselineMean, treatmentMean, tStat, pValue, cohenD }]);
    }
  }
  return Object.fromEntries(checks);
}

function coverageChecks(plan, rounds, manifest) {
  if (!plan) return null;
  const coverage = manifest(plan, rounds.flatMap(r => r.observations.map(a => ({ ...a, round: r.n }))));
  return { ...coverage.counts, ...(plan.type === 'tita-braking-v1' ? { survived: coverage.survived, taskPassed: coverage.taskPassed } : {}) };
}

function metricChecks(rounds, winnerRound) {
  const measured = rounds.map(r => ({ n: r.n, metrics: r.metrics }));
  return { winner: measured.find(r => r.n === winnerRound) || null, rounds: measured };
}

// This independent implementation supplies the Student-t tail to the portable Welch calculation.
function studentTwoSided(t, df) {
  const x = df / (df + t * t), a = df / 2, b = 0.5;
  if (x === 0 || x === 1) return x;
  function logGamma(z) {
    const c = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.61502916214059,
      12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7];
    let sum = 0.99999999999980993;
    for (let i = 0; i < c.length; i++) sum += c[i] / (z + i);
    const v = z + 6.5;
    return 0.5 * Math.log(2 * Math.PI) + (z - 0.5) * Math.log(v) - v + Math.log(sum);
  }
  function fraction(p, q, v) {
    const nonzero = n => Math.abs(n) < 1e-30 ? 1e-30 : n;
    let c = 1, d = 1 / nonzero(1 - (p + q) * v / (p + 1)), result = d;
    for (let m = 1; m <= 200; m++) {
      const k = 2 * m;
      const even = m * (q - m) * v / ((p + k - 1) * (p + k));
      const odd = -(p + m) * (p + q + m) * v / ((p + k) * (p + k + 1));
      for (const h of [even, odd]) {
        d = 1 / nonzero(1 + h * d);
        c = nonzero(1 + h / c);
        result *= c * d;
      }
      if (Math.abs(c * d - 1) < 3e-12) break;
    }
    return result;
  }
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  return x < (a + 1) / (a + b + 2) ? front * fraction(a, b, x) / a : 1 - front * fraction(b, a, 1 - x) / b;
}

function same(actual, expected, field, tolerance = 0) {
  if (typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) <= tolerance) return;
  if (actual === expected) return;
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object' && Array.isArray(actual) === Array.isArray(expected)) {
    const keys = Object.keys(actual);
    if (keys.length === Object.keys(expected).length && keys.every(k => Object.hasOwn(expected, k))) {
      for (const k of keys) same(actual[k], expected[k], field + '.' + k, tolerance);
      return;
    }
  }
  throw Error(field + ' 不匹配');
}

function verifyRounds(room, rounds, plan, winnerRound, checks) {
  const seen = new Set();
  for (const r of rounds) {
    const at = room + ' round ' + r.n;
    if (!Number.isInteger(r.n) || seen.has(r.n)) throw Error(at + ' 轮次编号不符');
    seen.add(r.n);
    const thresholds = plan.roundThresholds?.[r.n] || plan.thresholds;
    const active = [plan.protocol, ...(plan.previousProtocols || [])].find(p => p && p.id === r.protocol);
    if (active) {
      const batches = new Map();
      for (const batch of r.trials) {
        if (!batches.has(batch.attempt)) batches.set(batch.attempt, []);
        batches.get(batch.attempt).push(...batch.trials.map(raw => measure(active, raw, thresholds, batch.seed)));
      }
      const unique = rows => [...new Map(rows.map(row => [JSON.stringify(row), row])).values()];
      for (const [attempt, measurements] of batches) {
        const recorded = unique(r.observations.filter(row => row.attempt === attempt));
        const derived = unique(measurements);
        same(derived.length, recorded.length, at + ' observations.length');
        for (const [i, row] of derived.entries()) {
          for (const [key, value] of Object.entries(row)) {
            if (value != null) same(recorded[i][key], value, at + ' observations.' + i + '.' + key);
          }
        }
      }
    }
    if (!r.accepted) continue;
    if (r.controls?.failed) throw Error(at + ' 对照失活');
    const replicated = r.expertTrials.filter(t => t.sameVersion && t.replicated);
    const own = ownMeasurements(r);
    const verdict = thresholds.map(t => {
      const values = replicated.length || own.length > 1 ? independentValues([...replicated, ...own], t.key) : [];
      const value = values.length ? values.reduce((a, b) => a + b, 0) / values.length : r.metrics[t.key] ?? null;
      if (!['<=', '>='].includes(t.op) || !Number.isFinite(t.target)) throw Error(at + ' threshold ' + t.key);
      return { key: t.key, value, pass: value !== null && (t.op === '<=' ? value <= t.target : value >= t.target) };
    });
    same(verdict, r.verdict, at + ' verdict', 1e-10);
    if (r.comparison?.result === 'confirmed' && plan.optimization && plan.seeds?.length) {
      const rows = [...replicated.filter(t => t.comparable !== false), ...own];
      const values = new Map(rows.map(t => [t.seed, t.metrics[plan.optimization.key]]));
      if (!plan.seeds.every(seed => Number.isFinite(values.get(seed)))) throw Error(at + ' 缺少指定种子的实测');
      same(plan.seeds.reduce((sum, seed) => sum + values.get(seed), 0) / plan.seeds.length,
        r.comparison.mean, at + ' comparison.mean', 1e-10);
    }
    const measurements = r.comparison || r.ablationId || active?.trainingSeeds ? r.observations.filter(row => row.attempt === r.attempt) : r.observations;
    const coverage = active ? manifest(active, measurements) : null;
    const passed = !r.imported && !r.shared && verdict.every(t => t.pass) &&
      (!coverage || (coverage.planned > 0 && coverage.counts.passed === coverage.planned));
    if (r.passed != null) same(passed, r.passed, at + ' passed');
  }
  same(comparisonChecks(rounds, plan, winnerRound, independentValues, compareAgainstBaseline), checks.comparisons[room],
    room + ' comparisons', 1e-5);
  if (plan.ablation || checks.ablation?.[room])
    same(ablationChecks(plan.ablation, rounds), checks.ablation?.[room], room + ' ablation', 1e-9);
  same(coverageChecks(plan.protocol, rounds, manifest), checks.protocol[room], room + ' protocol');
}

function runVerifier(root) {
  const checks = {};
  let stage, manifestData, contents = new Map();
  const readJson = name => JSON.parse(contents.get(name).toString('utf8'));
  function check(name, fn) {
    stage = name;
    fn();
    checks[name] = { ok: true };
  }
  try {
    check('integrity', () => {
      const manifestName = 'repro-manifest.json';
      const readMember = name => {
        const file = path.join(root, name);
        if (!fs.lstatSync(file).isFile()) throw Error('归档成员类型无效');
        return fs.readFileSync(file);
      };
      contents.set(manifestName, readMember(manifestName));
      manifestData = readJson(manifestName);
      const files = new Set(['README.md', 'redaction-report.json', 'verify_repro.mjs', manifestName]);
      if (manifestData.schema !== 1 || !Array.isArray(manifestData.rooms)) throw Error('清单格式不符');
      for (const [i, room] of manifestData.rooms.entries()) {
        same(room.id, 'room-' + (i + 1), 'room.id');
        for (const name of ['code.patch', 'commands.json', 'protocol.json', 'trials-raw.json', 'environment.json'])
          files.add('rooms/' + room.id + '/' + name);
      }
      // Inventory the directory before opening listed paths. Never follow a symlink or an unlisted path.
      function inventory(prefix) {
        for (const item of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
          const name = prefix + item.name;
          if (item.isDirectory() && (name === 'rooms' || /^rooms\/room-[1-9]\d*$/.test(name))) inventory(name + '/');
          else if (!item.isFile() || !files.has(name)) throw Error('存在清单之外的文件或链接');
        }
      }
      inventory('');
      files.delete(manifestName);
      for (const entry of manifestData.files) {
        if (!files.delete(entry.path)) throw Error('文件列表有重复或无效路径');
        let bytes;
        try { bytes = readMember(entry.path); } catch { throw Error(entry.path + ' 缺失或无法读取'); }
        if (sha256(bytes) !== entry.sha256 || bytes.length !== entry.bytes) throw Error(entry.path + ' SHA-256 或字节数不匹配');
        contents.set(entry.path, bytes);
      }
      if (files.size) throw Error('清单缺少 ' + [...files][0]);
    });
    check('privacy', () => {
      for (const [name, bytes] of contents) {
        const text = bytes.toString('utf8');
        const kinds = fileKinds(name, text);
        if (/[\0\ufffd]/.test(text) || kinds.length) throw Error(name + ' 隐私复检失败 ' + kinds.join('、'));
      }
    });
    const data = [];
    check('statistics', () => {
      for (const room of manifestData.rooms) {
        const folder = 'rooms/' + room.id + '/';
        const rounds = readJson(folder + 'trials-raw.json');
        const plan = readJson(folder + 'protocol.json');
        const winner = room.winner?.round ?? null;
        if (winner != null && !rounds.some(r => r.n === winner && r.accepted)) throw Error(room.id + ' 获胜轮次无效');
        verifyRounds(room.id, rounds, plan, winner, manifestData.expectedChecks);
        data.push({ id: room.id, winner, rounds, plan });
      }
    });
    check('metrics', () => {
      for (const { id, winner, rounds, plan } of data) {
        const measured = rounds.filter(r => r.accepted && !r.shared && !r.ablationId);
        const published = manifestData.metricsSource === 'paper.evidence'
          ? measured.map(r => ({ n: r.n, metrics: reportedMetrics({ ...r, data: r }, plan.optimization?.key) })) : measured;
        same(metricChecks(published, winner), manifestData.expectedChecks.metrics[id], id + ' paper.evidence metrics', 1e-6);
        // Also bind individual observations, failed attempts and repeated measurements that can leave a mean unchanged.
        same(rounds.map(r => sha256(JSON.stringify(r))), manifestData.expectedChecks.trialDigests[id], id + ' trials-raw.json');
      }
      const { files, ...metadata } = manifestData;
      same(sha256(JSON.stringify(metadata)), readJson('redaction-report.json').metadataSha256, 'repro-manifest.json metadata');
    });
  } catch (error) {
    checks[stage] = { ok: false, error: error.message };
    process.exitCode = 1;
  }
  const result = { ok: !process.exitCode, checks };
  console.log(process.argv.includes('--json') ? JSON.stringify(result) :
    Object.entries(checks).map(([name, c]) => name + ' ' + (c.ok ? 'OK' : c.error)).join('\n'));
}

function buildVerifierScript() {
  return ["import fs from 'node:fs';", "import path from 'node:path';", "import { createHash } from 'node:crypto';",
    "import { fileURLToPath } from 'node:url';", 'const sha256 = ' + sha256 + ';', 'const digest = data => sha256(JSON.stringify(data));',
    'const LIMITS = ' + JSON.stringify(protocol.LIMITS) + ';',
    "const UNITS = { 'm/s': ['speed',1], 'cm/s': ['speed',0.01], 'rad/s': ['angular',1] };",
    "const token = s => typeof s === 'string' && /^[\\w.-]{1,60}$/.test(s);",
    'const caseKey = ({checkpoint, initial, mode}) => JSON.stringify([checkpoint, initial, mode]);',
    redaction.archiveScannerSource(), protocol.compare, ...Object.values(require('./protocol-registry').portable),
    protocol.independentValues, studentTwoSided, protocol.welchInterval, protocol.compareAgainstBaseline,
    protocol.adjustedPValues, protocol.holmBonferroni, protocol.benjaminiHochberg, summaryTable, ablationChecks, comparisonChecks, coverageChecks,
    ownMeasurements, reportedMetrics, metricChecks, same, verifyRounds, runVerifier, 'runVerifier(path.dirname(fileURLToPath(import.meta.url)));\n'].join('\n\n');
}

function sensitiveTerms(s, inputs, snapshots, anonymous) {
  const folders = [s.folder, ...inputs.map(input => input.state?.folder)].filter(Boolean);
  const terms = [...folders];
  if (anonymous) {
    terms.push(s.request, ...(s.paper?.authorNames || []), ...(s.paper?.institutions || []),
      ...folders.map(f => path.win32.basename(f)), ...snapshots.map(snap => snap.request));
    for (const snap of snapshots) {
      const ids = [snap.winner?.commit, snap.winner?.baseCommit, snap.winner?.projectHead, snap.codePatch.baseCommit, snap.codePatch.headCommit,
        ...snap.trialsRaw.flatMap(r => [r.commit, r.comparison?.pilot?.commit, ...r.expertTrials.map(t => t.commit)])].filter(commitId);
      for (const id of new Set(ids)) terms.push(id, id.slice(0, 7), id.slice(0, 12));
    }
  }
  return terms;
}

// Existing paper revisions keep the room ID in factInfo and the numerical records in experiments.
function paperExperiments(evidence, inputs) {
  const experiments = evidence?.experiments || [];
  const requests = [...new Set(Object.values(evidence?.factInfo || {})
    .filter(f => f.type === 'measurement' && f.request && f.origin && !f.scope?.includes('个种子均值')).map(f => f.request))];
  const remaining = new Set(inputs);
  const byRoom = new Map();
  for (const [i, exp] of experiments.entries()) {
    const input = [...remaining].find(x => x.request === exp.request) || [...remaining].find(x => x.evidenceName === exp.name) ||
      (requests.length === experiments.length && [...remaining].find(x => x.request === requests[i])) ||
      (remaining.size === 1 && experiments.length === 1 ? [...remaining][0] : null);
    if (!input) throw Error('论文的实测证据无法对应到下层研究房间');
    remaining.delete(input);
    byRoom.set(input.request, exp.rounds);
  }
  return byRoom;
}

async function buildReproFiles(s, roomInputs, options = {}) {
  const anonymous = Boolean(s.paper?.anonymous || options.anonymous);
  const evidence = Array.isArray(s.paper?.evidence?.experiments) ? s.paper.evidence : options.evidence;
  const snapshots = [];
  for (const input of roomInputs) {
    if (!input.snapshot && !input.state) throw Error('缺少下层研究记录，无法导出归档');
    const snapshot = input.snapshot ?? await captureResearchRepro({ state: input.state, legacy: true, winnerRound: input.winnerRound });
    if (snapshot.schema !== 1) throw Error('无法识别研究冻结快照的版本');
    snapshots.push(snapshot);
  }
  const inputs = roomInputs.map((input, i) => ({ ...input, request: input.request || snapshots[i].request }));
  const experiments = paperExperiments(evidence, inputs);
  const cleaner = archiveCleaner({ anonymous, protocols: snapshots.flatMap(snap => [snap.protocol, ...(snap.previousProtocols || [])]),
    extraSensitive: sensitiveTerms(s, inputs, snapshots, anonymous) });
  const files = new Map(), rooms = [], report = [];
  const expectedChecks = { comparisons: {}, protocol: {}, metrics: {}, trialDigests: {} };
  const projectCompute = { totalRoundsAttempted: 0, acceptedRounds: 0, totalRuns: 0, failedRuns: 0, totalElapsedMs: 0,
    missingElapsedRuns: 0, estimatedGpuHours: 0 };
  const readme = ['# 科研可复现归档', '', '解压到空目录，用 Node.js 运行以下命令。验算仅在本地读取归档内的文件。', '',
    '    node verify_repro.mjs', '    node verify_repro.mjs --json', '',
    '每间房的 commands.json 记录训练、评估命令和种子，protocol.json 记录实验条件。trials-raw.json 收录各轮实测、重复测量与协议观测，同一轮同时试过但没采用的方案记在该轮的 alternatives 里。',
    '准备相应的基线代码与数据，先运行 git apply --check rooms/room-1/code.patch 检查补丁，再应用补丁并执行锁定的命令。'
      + '按 seeds 中的每个值设置环境变量 SUPER_AGENT_SEED，依次执行 train 和 eval。脱敏占位符需要接收方填写本地值。模型权重和数据由接收方提供。',
    'environment.json 的系统、架构和 Node 版本来自冻结或恢复旧记录时的桌面进程。GPU 小时按记录的耗时与设备数估算，空值表示缺少测量。missingElapsedRuns 是缺少耗时记录的运行数。',
    'trainingMachine 是最好一轮开跑前在训练机上记下的 Python、关键库版本、显卡和 CUDA；datasets 是登记数据集的 SHA-256；logs 是取回本机的完整日志的大小和校验值（日志本身留在应用数据目录，不进归档）。旧记录没有这些项时为空。',
    'SHA-256 用于检查归档内部一致性。来源认证需要独立保存的可信摘要或签名。', ''];
  for (const [i, snapshot] of snapshots.entries()) {
    const id = 'room-' + (i + 1), prefix = 'rooms/' + id + '/';
    const { patchText, ...patch } = snapshot.codePatch;
    const winner = cleaner.tree(snapshot.winner);
    if (anonymous && winner) delete winner.projectHead;
    const trials = cleaner.tree(snapshot.trialsRaw), commands = cleaner.tree(snapshot.commands);
    const plan = cleaner.tree({ protocol: snapshot.protocol, previousProtocols: snapshot.previousProtocols || [],
      thresholds: snapshot.thresholds, roundThresholds: snapshot.roundThresholds,
      optimization: snapshot.commands.optimization, seeds: snapshot.commands.seeds, ...(snapshot.ablation ? { ablation: snapshot.ablation } : {}) });
    const environment = cleaner.tree(snapshot.environment);
    const room = { id, ...(anonymous ? {} : { request: cleaner.clean(snapshot.request) }), goal: cleaner.clean(snapshot.goal),
      frozenAt: snapshot.frozenAt, winner, codePatch: cleaner.tree(patch) };
    rooms.push(room);
    let patchBody = cleaner.clean(patchText);
    if (Buffer.byteLength(patchBody) > MAX_PATCH_BYTES) {
      let remaining = MAX_PATCH_BYTES;
      const complete = [];
      for (const part of patchBody.split(/(?=^diff --git )/m)) {
        remaining -= Buffer.byteLength(part);
        if (remaining < 0) break;
        complete.push(part);
      }
      patchBody = complete.join('');
      room.codePatch.status = 'truncated';
    }
    files.set(prefix + 'code.patch', patchBody);
    for (const [name, value] of [['commands.json', commands], ['protocol.json', plan], ['trials-raw.json', trials], ['environment.json', environment]])
      files.set(prefix + name, json(value));
    report.push({ room: id, frozen: snapshot.redactions, droppedPrivateFiles: patch.droppedPrivateFiles.length, binaryFiles: patch.binaryFiles.length });
    for (const key of Object.keys(projectCompute)) {
      const value = environment.computeSummary[key];
      if (projectCompute[key] !== null) projectCompute[key] = value == null ? null : projectCompute[key] + value;
    }
    const winnerRound = winner?.round ?? null;
    expectedChecks.comparisons[id] = comparisonChecks(trials, plan, winnerRound, protocol.independentValues, protocol.compareAgainstBaseline);
    if (plan.ablation) (expectedChecks.ablation ??= {})[id] = ablationChecks(plan.ablation, trials);
    expectedChecks.protocol[id] = coverageChecks(plan.protocol, trials, protocol.manifest);
    const facts = evidence ? (experiments.get(inputs[i].request) || []).map(r => ({ n: r.n, metrics: cleaner.tree(numbers(r.metrics), 'metrics') })) :
      trials.filter(r => r.accepted && !r.shared && !r.ablationId);
    expectedChecks.metrics[id] = metricChecks(facts, winnerRound);
    expectedChecks.trialDigests[id] = trials.map(r => sha256(JSON.stringify(r)));
    const notes = { ok: '包含获胜版本的文本补丁。', truncated: '补丁达到 2 MiB 上限，仅保存能完整容纳的文件差异。完整变更清单见清单文件。',
      'unavailable-legacy': '旧项目没有冻结补丁，按现存研究记录恢复实验条件与实测值。',
      'no-workspace': '研究工作副本不可用，缺少代码差异。', 'no-commit': '缺少基线或获胜版本，无法生成补丁。', empty: '可归档的文本差异为空。' };
    readme.push('## ' + id, '', notes[room.codePatch.status], '');
  }
  files.set('README.md', readme.join('\n'));
  files.set('verify_repro.mjs', buildVerifierScript());
  const metadata = { schema: 1, revision: s.paper.bundle.revision, anonymous, rooms, computeSummary: projectCompute,
    metricsSource: evidence ? 'paper.evidence' : 'research-state', expectedChecks };
  files.set('redaction-report.json', json({ rooms: report, export: cleaner.report(), metadataSha256: sha256(JSON.stringify(metadata)) }));
  redaction.assertArchiveClean(files);
  const manifest = { ...metadata, files: [...files].map(([name, data]) =>
      ({ path: name, bytes: Buffer.byteLength(data), sha256: sha256(data) })) };
  const manifestText = json(manifest);
  redaction.assertArchiveClean(new Map([['repro-manifest.json', manifestText]]));
  files.set('repro-manifest.json', manifestText);
  return files;
}

async function exportReproZip(root, s, roomInputs, options = {}) {
  if (!/^[\w-]{1,80}$/.test(s?.request || '')) throw Error('论文编号不对');
  const revision = s.paper?.bundle?.revision;
  if (!revision || !/^[\w-]{1,80}$/.test(revision)) throw Error('请等论文成品生成后再打包');
  const anonymous = Boolean(s.paper.anonymous || options.anonymous);
  if (anonymous && s.paper.bundle.anonymousVersion !== 2) throw Error('请重新核对匿名稿的身份设置并重编');
  // Repro archives are rebuilt from current evidence, including legacy projects with named revisions.
  require('./paper').validateBundle(s, { requireCurrentRevision: false });
  const files = await buildReproFiles(s, roomInputs, { ...options, anonymous });
  const name = 'repro-' + (anonymous ? 'anonymous-' : '') + revision + '.zip';
  const dir = path.join(root, s.request, revision), file = path.join(dir, name);
  const data = createZip([...files].map(([name, data]) => ({ name, data })));
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  return { file, name, files: [...files.keys()] };
}

module.exports = { captureResearchRepro, cleanRawTrials, recordRawTrials, gpuCount, buildReproFiles, buildVerifierScript, exportReproZip };
