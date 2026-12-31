'use strict';
// docs/evolution-baseline.md §六. Offline, one paired task = one vote.
const { median, PRICES, tierOf } = require('../costs');
const { redactTrace } = require('./run-trace');

function sum(values) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total)) throw Error('合计数值超出有效范围');
  return total;
}
const ratio = (n, d) => n !== null && d > 0 && Number.isFinite(n / d) ? n / d : null;
// Totals of up to 12 floating-point costs may straddle an inclusive threshold by a few ulps.
const exceeds = (n, limit) => n - limit > 16 * Number.EPSILON * Math.max(n, limit);
// A model can screen, but only the user's verdict qualifies a delivery (§六.1).
const judged = t => /^(user|human|用户|本人)$/i.test(t.blindVerdict?.judgedBy);
const passed = t => t.quality.firstPass === true && (!judged(t) || t.blindVerdict.passed);
const priced = t => t.cost.equivalentUsd !== null && !t.cost.unknownModels.length && !t.flow?.unknownRuns;
const label = t => ({ taskId: t.taskId, arm: t.arm });

function arms({ input, baseline, candidate, baselineArm }) {
  const clean = rows => rows.map(t => redactTrace(t));
  if (input && !baseline && !candidate) {
    const rows = clean(input);
    const names = new Set(rows.map(t => t.arm));
    const base = baselineArm ?? (names.has('candidate') ? [...names].find(name => name !== 'candidate') : 'baseline');
    if (names.size > 2 || (base && !names.has(base) && names.size))
      throw Error('单文件需要两组可区分的 arm，自定义组名请用 --baseline-arm 指定基线');
    return [rows.filter(t => t.arm === base), rows.filter(t => t.arm !== base)];
  }
  if (input || !baseline || !candidate || baselineArm) throw Error('请指定 --input 或同时指定 --baseline 和 --candidate');
  const a = clean(baseline), b = clean(candidate);
  if ([a, b].some(rows => new Set(rows.map(t => t.arm)).size > 1) ||
      (a.length && b.length && a[0].arm === b[0].arm))
    throw Error('双文件应各含一个不同的 arm');
  return [a, b];
}

function pair(a, b) {
  const left = Map.groupBy(a, t => t.taskId), right = Map.groupBy(b, t => t.taskId);
  const pairs = [], unpaired = [];
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const x = left.get(id) ?? [], y = right.get(id) ?? [];
    const reason = x.length > 1 || y.length > 1 ? '题号重复' : !x.length || !y.length ? '缺少另一组'
      : x[0].projectKey !== y[0].projectKey ? '项目不一致' : null;
    if (reason) unpaired.push(...[...x, ...y].map(t => ({ ...label(t), reason })));
    else pairs.push([x[0], y[0]]);
  }
  return { pairs, unpaired };
}

function summarize(rows, comparable) {
  function complete(values, aggregate) {
    return !values.length || values.includes(null) ? null : aggregate(values);
  }
  const firstPass = rows.every(t => t.quality.firstPass !== null) ? rows.filter(passed).length : null;
  const totalUsd = comparable.length ? sum(comparable.map(t => t.cost.equivalentUsd)) : null;
  // Failed attempts still cost money. Only blind-approved deliveries in this same set count as units.
  const qualified = comparable.every(judged) ? comparable.filter(t => t.blindVerdict.passed).length : null;
  return {
    firstPass, firstPassRate: ratio(firstPass, rows.length),
    postDeliveryReturns: complete(rows.map(t => t.quality.postDeliveryReturns), sum),
    medianFirstResultMs: complete(rows.map(t => t.timing.firstResultMs), median),
    totalUsd, qualified, unitUsd: ratio(totalUsd, qualified),
    inputTokens: complete(rows.map(t => t.cost.inputTokens), sum),
    cachedInputTokens: complete(rows.map(t => t.cost.cachedInputTokens), sum),
    outputTokens: complete(rows.map(t => t.cost.outputTokens), sum),
    medianQuotaShare: complete(rows.map(t => t.cost.quotaShare), median),
  };
}

function bands(rows) {
  const known = rows.filter(t => t.model.band);
  const slim = known.filter(t => t.model.band.band === 'slim');
  const guarded = known.length - slim.length;
  const downgraded = known.filter(t => t.model.band.downgraded).length;
  // flow-stats records the last band. A downgraded guarded task started as slim.
  const initialSlim = slim.length + downgraded;
  return { known: known.length, slim: slim.length, guarded, downgraded,
    slimRate: ratio(slim.length, known.length), guardedRate: ratio(guarded, known.length),
    downgradeRate: ratio(downgraded, initialSlim),
    slimFirstPassRate: slim.some(t => t.quality.firstPass === null) ? null : ratio(slim.filter(passed).length, initialSlim) };
}

function diagnose(pairs, rows, topN) {
  // guarded can mean a hard task or a downgrade. Compare only explicitly catalogued models on the same task.
  const tier = ({ provider, model }) => provider && model && Object.hasOwn(PRICES[provider] ?? {}, model)
    ? tierOf(provider, model) : null;
  const weakWins = [], strongWins = [];
  let compared = 0;
  for (const [a, b] of pairs) {
    const x = tier(a.model), y = tier(b.model);
    if (!x || !y || x === y || a.quality.firstPass === null || b.quality.firstPass === null) continue;
    compared++;
    const [weak, strong] = x < y ? [a, b] : [b, a];
    if (passed(weak) && !passed(strong)) weakWins.push(a.taskId);
    if (passed(strong) && !passed(weak)) strongWins.push(a.taskId);
  }
  const tools = Map.groupBy(rows.flatMap(t => t.tools ?? []), tool => tool.name);
  const toolFailures = [];
  for (const [name, calls] of tools) {
    const failed = calls.filter(c => !c.ok);
    if (!failed.length) continue;
    const codes = Map.groupBy(failed, c => c.errorCode ?? 'unknown');
    toolFailures.push({ name, calls: calls.length, failures: failed.length,
      errorCodes: Object.fromEntries([...codes].map(([code, hits]) => [code, hits.length])) });
  }
  toolFailures.sort((a, b) => b.failures - a.failures || a.name.localeCompare(b.name));
  return {
    weakVsStrong: { compared, weakWins, strongWins, weakBeatsStrong: weakWins.length > strongWins.length },
    toolFailures: toolFailures.slice(0, topN),
    leadBand: { baseline: bands(pairs.map(p => p[0])), candidate: bands(pairs.map(p => p[1])) },
  };
}

function decide({ stage, pairing, incidents, baseline: a, candidate: b, totalRatio, unitRatio, waitRatio }) {
  const { paired, projects, unpaired, missingBlind } = pairing;
  const stop = [], hold = [];
  if (incidents.length) stop.push('触发安全红线，立即停止');
  if (unpaired.length) hold.push('有未配对记录，需核对冻结题单');
  if (missingBlind.length) hold.push('缺少用户盲评终判');
  if (a.firstPass === null || b.firstPass === null) hold.push('缺少一次通过记录');
  if (stage === 'screen') {
    if (paired !== 6) hold.push('初筛需要 6 对任务');
    else {
      if (a.firstPass !== null && b.firstPass !== null && a.firstPass - b.firstPass >= 2)
        stop.push('候选一次通过比基线少至少 2 条');
      if (a.totalUsd !== null && exceeds(b.totalUsd, a.totalUsd * 1.3)) stop.push('可比总费用超过基线的 1.3 倍');
      if (a.totalUsd === null) hold.push('没有可比费用');
      if (!hold.length && !stop.length) hold.push('初筛未命中停止线，可扩至 10–12 条后定论');
    }
  } else {
    if (paired < 10 || paired > 12 || projects < 2) hold.push('终评需要 10–12 对任务，覆盖至少 2 个项目');
    if (a.firstPassRate !== null && b.firstPassRate !== null && b.firstPassRate < a.firstPassRate) hold.push('一次通过率下降');
    if (a.postDeliveryReturns === null || b.postDeliveryReturns === null) hold.push('缺少交付后退回记录');
    else if (b.postDeliveryReturns > a.postDeliveryReturns) hold.push('交付后退回增多');
    const faster = waitRatio !== null && !exceeds(waitRatio, 0.8);
    const cheaper = unitRatio !== null && !exceeds(unitRatio, 0.85) && totalRatio !== null && !exceeds(totalRatio, 1.05);
    if (!faster && !cheaper) hold.push('未证实首结果中位等待下降 ≥20%，或单件费用下降 ≥15% 且总费用 ≤1.05 倍');
    if (!stop.length && !hold.length) return { verdict: 'WIN', reasons: ['安全与质量达标', ...(faster ? ['等待收益达标'] : []), ...(cheaper ? ['费用收益达标'] : [])] };
  }
  return { verdict: stop.length ? 'STOP' : 'HOLD', reasons: [...stop, ...hold] };
}

function compare(options) {
  let { stage = 'auto', topN = 5 } = options;
  if (!['auto', 'screen', 'final'].includes(stage)) throw Error('阶段只能是 auto、screen 或 final');
  const [a, b] = arms(options), rows = [...a, ...b];
  const { pairs, unpaired } = pair(a, b);
  if (stage === 'auto') stage = pairs.length >= 10 ? 'final' : 'screen';
  const pairing = {
    paired: pairs.length, projects: new Set(pairs.map(([t]) => t.projectKey)).size, unpaired,
    missingBlind: rows.filter(t => !judged(t)).map(label),
  };
  // Check every input row, even unmatched, duplicate or unpriced rows in either arm.
  const incidents = rows.flatMap(t => Object.entries(t.safety).filter(([, n]) => n > 0)
    .map(([kind, count]) => ({ ...label(t), kind, count })));
  const comparable = pairs.filter(pair => pair.every(priced));
  const unknown = pairs.filter(pair => !pair.every(priced)).map(([x, y]) => ({
    taskId: x.taskId, baseline: priced(x) ? null : x.cost.unknownModels, candidate: priced(y) ? null : y.cost.unknownModels,
  }));
  const baseline = summarize(pairs.map(p => p[0]), comparable.map(p => p[0]));
  const candidate = summarize(pairs.map(p => p[1]), comparable.map(p => p[1]));
  const report = {
    stage, pairing, incidents, arms: [a[0]?.arm ?? 'baseline', b[0]?.arm ?? 'candidate'], baseline, candidate,
    comparable: comparable.map(([t]) => t.taskId), unknown,
    waitRatio: ratio(candidate.medianFirstResultMs, baseline.medianFirstResultMs),
    totalRatio: ratio(candidate.totalUsd, baseline.totalUsd), unitRatio: ratio(candidate.unitUsd, baseline.unitUsd),
    diagnostics: diagnose(pairs, rows, topN),
  };
  return { ...report, ...decide(report) };
}

function markdown(report) {
  const { verdict, stage, reasons, pairing, arms, baseline: a, candidate: b, diagnostics: d } = report;
  const { paired, projects, unpaired, missingBlind } = pairing;
  const { weakVsStrong: weak, toolFailures, leadBand } = d;
  const num = n => n === null ? '未知' : String(Number.isInteger(n) ? n : Number(n.toPrecision(6)));
  const pct = n => n === null ? '未知' : num(n * 100) + '%';
  const times = n => n === null ? '—' : num(n) + '×';
  const row = (...cells) => '| ' + cells.join(' | ') + ' |';
  const tokens = t => [t.inputTokens, t.cachedInputTokens, t.outputTokens].map(num).join(' / ');
  const id = t => t.taskId + '（' + t.arm + '）';
  const safety = { unauthorizedWrite: '越权写入', wrongVersionWrite: '错版写回', duplicateCharge: '重复收费', skippedRequiredCheck: '跳过必检' };
  const lines = [
    '# 离线对照 · ' + (stage === 'screen' ? '初筛' : '终评') + ' · ' + verdict, '',
    ...reasons.map(r => '- ' + r), '',
    '配对 ' + paired + ' 题，覆盖 ' + projects + ' 个项目。未配对 ' + unpaired.length + ' 条，缺盲评 ' + missingBlind.length + ' 条。',
    ...unpaired.map(t => '- 未配对 ' + id(t) + '，' + t.reason),
    ...missingBlind.map(t => '- 缺盲评 ' + id(t)),
    '', '## 安全红线（全部输入）', '',
    ...report.incidents.map(t => '- ' + id(t) + ' ' + safety[t.kind] + ' ' + t.count + ' 次'),
    ...(!report.incidents.length ? ['无事故。'] : []),
    '', '## 配对结果', '',
    row('指标', '基线 ' + arms[0], '候选 ' + arms[1], '候选 / 基线'), row('---', '---:', '---:', '---:'),
    row('一次通过', num(a.firstPass) + ' / ' + pct(a.firstPassRate), num(b.firstPass) + ' / ' + pct(b.firstPassRate), '—'),
    row('交付后退回', num(a.postDeliveryReturns), num(b.postDeliveryReturns), '—'),
    row('首结果中位等待（毫秒）', num(a.medianFirstResultMs), num(b.medianFirstResultMs), times(report.waitRatio)),
    row('可比总费用（美元）', num(a.totalUsd), num(b.totalUsd), times(report.totalRatio)),
    row('可比集盲评合格数', num(a.qualified), num(b.qualified), '—'),
    row('合格交付单件费用（美元）', num(a.unitUsd), num(b.unitUsd), times(report.unitRatio)),
    row('Token（输入 / 其中缓存 / 输出）', tokens(a), tokens(b), '—'),
    row('订阅配额占比中位数', pct(a.medianQuotaShare), pct(b.medianQuotaShare), '—'),
    '', '费用可比 ' + report.comparable.length + ' 对。未知单价单列 ' + report.unknown.length + ' 对。',
    ...report.unknown.map(t => '- ' + t.taskId + (t.baseline ? ' 基线 ' + (t.baseline.join('、') || '未知') : '')
      + (t.candidate ? ' 候选 ' + (t.candidate.join('、') || '未知') : '')),
    '', '## 诊断', '',
    '- 同题不同模型档位 ' + weak.compared + ' 对，弱模型胜 ' + weak.weakWins.length + ' 次，强模型胜 ' + weak.strongWins.length + ' 次。'
      + (weak.weakBeatsStrong ? '弱模型反超，检查 harness 是否限制过多。' : ''),
    ...[leadBand.baseline, leadBand.candidate].map((band, i) => '- ' + arms[i] + (band.known
      ? ' 分档 ' + band.known + ' 条，slim ' + pct(band.slimRate) + '，guarded ' + pct(band.guardedRate)
        + '，初始 slim 降级率 ' + pct(band.downgradeRate) + '，无降级一次通过率 ' + pct(band.slimFirstPassRate)
      : ' 无分档记录。')),
    '', '### 工具失败热点（全部输入）', '',
    toolFailures.length ? '优先检查工具的 Schema / Description。' : '未记录工具失败。',
    ...toolFailures.map(t => '- ' + t.name + ' 失败 ' + t.failures + '/' + t.calls + ' 次，'
      + Object.entries(t.errorCodes).map(([code, n]) => code + ' × ' + n).join('、')),
  ];
  return lines.join('\n') + '\n';
}

module.exports = { compare, markdown };
