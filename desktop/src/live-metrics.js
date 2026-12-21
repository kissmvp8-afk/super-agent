'use strict';

// Extracts live scalar progress and early-warning anomalies from incremental training logs.
// Domain-agnostic: works for RL (Isaac Lab, Mujoco, Gym), PyTorch/Lightning, HuggingFace, and custom scripts.

const MAX_POINTS = 120;
const MAX_SERIES = 4;

const STEP_RE = /\b(?:step|iter(?:ation)?|epoch|episode|update|round)\s*[:=\s]\s*(\d+(?:\.\d+)?)/i;
const KV_RE = /\b([a-zA-Z][a-zA-Z0-9_/-]{1,30})\s*[:=]\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?!\s*[%a-zA-Z_/])/g;
const INTERESTING_KEY = /(reward|return|loss|acc(?:uracy)?|score|success|distance|error|mae|rmse|f1|bleu|psnr|val_)/i;
const IGNORE_KEY = /^(step|iter|iteration|epoch|episode|update|round|time|eta|fps|sps|lr|learning_rate|mem|gpu|pid|seed|batch)$/i;

const FATAL_PATTERNS = [
  { re: /\b(?:CUDA out of memory|OutOfMemoryError|CUBLAS_STATUS_ALLOC_FAILED)\b/i, words: '训练日志出现显存不足（CUDA OOM），建议先「停下」调小批量或并行环境数' },
  { re: /\b(?:nan|inf|-inf)\b/i, lineHint: /(?:loss|reward|grad|return|metric|score|value)\s*[:=]\s*(?:nan|[-+]?inf)\b/i, words: '训练指标出现 NaN / Inf，可能已经发散，建议尽早「停下」止损检查' },
  { re: /\b(?:RuntimeError:\s*CUDA error|Segmentation fault|Killed\b)/i, words: '训练日志出现严重运行异常，建议查看日志并决定是否「停下」' },
];

function thinPoints(points, max = MAX_POINTS) {
  if (points.length <= max) return points;
  const out = [];
  const stride = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * stride)]);
  return out;
}

function parseLogLine(line, fallbackStep) {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.length > 1000) return null;

  // 1. JSON-line format: {"step": 100, "reward": 1.25, "loss": 0.4}
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const step = Number(obj.step ?? obj.iter ?? obj.iteration ?? obj.epoch ?? obj.episode ?? fallbackStep);
        const metrics = {};
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'number' && Number.isFinite(v) && !IGNORE_KEY.test(k) && INTERESTING_KEY.test(k)) {
            metrics[k] = v;
          }
        }
        if (Object.keys(metrics).length) return { step: Number.isFinite(step) ? step : fallbackStep, metrics };
      }
    } catch { /* fall through to regex */ }
  }

  // 2. Key-value text lines: "iter 200 | mean_reward: 12.4 | loss: 0.32"
  const stepMatch = trimmed.match(STEP_RE);
  const step = stepMatch ? Number(stepMatch[1]) : fallbackStep;
  const metrics = {};
  KV_RE.lastIndex = 0;
  let m;
  while ((m = KV_RE.exec(trimmed))) {
    const key = m[1];
    const val = Number(m[2]);
    if (!Number.isFinite(val) || IGNORE_KEY.test(key) || !INTERESTING_KEY.test(key)) continue;
    metrics[key] = val;
  }
  return Object.keys(metrics).length ? { step: Number.isFinite(step) ? step : fallbackStep, metrics } : null;
}

function detectAnomaly(tail, series) {
  const text = String(tail || '');
  for (const p of FATAL_PATTERNS) {
    if (p.lineHint) {
      if (p.lineHint.test(text)) return { kind: 'fatal', words: p.words };
    } else if (p.re.test(text)) {
      return { kind: 'fatal', words: p.words };
    }
  }
  // Check sustained reward/return collapse (>= 8 points, dropped > 60% from positive peak for last 4 points)
  for (const [key, pts] of Object.entries(series || {})) {
    if (!/(reward|return|score|success|acc)/i.test(key) || pts.length < 8) continue;
    const vals = pts.map(p => p[1]);
    const peak = Math.max(...vals);
    if (!(peak > 0.5)) continue;
    const recent = vals.slice(-4);
    if (recent.every(v => v < peak * 0.35)) {
      return {
        kind: 'collapse',
        metric: key,
        words: '实时指标「' + key + '」较峰值（' + Number(peak.toPrecision(4)) + '）大幅回落并持续走低，可考虑先「停下」检查',
      };
    }
  }
  return null;
}

function updateLiveMetrics(prev, tail, { now = Date.now() } = {}) {
  const state = {
    updatedAt: now,
    seq: prev?.seq || 0,
    series: Object.fromEntries(Object.entries(prev?.series || {}).map(([k, pts]) => [k, pts.slice()])),
    latest: { ...(prev?.latest || {}) },
    alert: null,
  };

  const lines = String(tail || '').split(/\r?\n/);
  for (const line of lines) {
    const parsed = parseLogLine(line, state.seq + 1);
    if (!parsed) continue;
    const step = parsed.step;
    for (const [key, val] of Object.entries(parsed.metrics)) {
      if (!state.series[key] && Object.keys(state.series).length >= MAX_SERIES) continue;
      const pts = (state.series[key] ||= []);
      const last = pts[pts.length - 1];
      // Deduplicate identical (step, val) pairs when tail overlaps across polls
      if (last && last[0] === step && last[1] === val) continue;
      if (last && step < last[0]) continue;
      if (last && step === last[0]) {
        pts[pts.length - 1] = [step, val, now];
      } else {
        pts.push([step, val, now]);
        state.seq = Math.max(state.seq, Math.round(step));
      }
      if (pts.length > MAX_POINTS * 2) state.series[key] = thinPoints(pts, MAX_POINTS);
      state.latest[key] = val;
    }
  }

  for (const [key, pts] of Object.entries(state.series)) {
    if (pts.length > MAX_POINTS) state.series[key] = thinPoints(pts, MAX_POINTS);
  }
  state.alert = detectAnomaly(tail, state.series);
  return Object.keys(state.series).length || state.alert ? state : prev || null;
}

module.exports = { updateLiveMetrics, parseLogLine, detectAnomaly, thinPoints };
