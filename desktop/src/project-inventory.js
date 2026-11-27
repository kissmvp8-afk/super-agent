'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { isSensitivePath } = require('./risk-classifier');
const run = promisify(execFile);
const skip = new Set([
  '.git',
  'node_modules',
  'venv',
  '.venv',
  '__pycache__',
  '.super-agent',
  '.super-agent-run',
  'Super Agent',
  '.obsidian',
  'dist',
  'build',
  '.cache',
]);
const readingLimit = 256 * 1024;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const assetPath = (rel) =>
  /(?:^|\/)(?:datasets?|checkpoints?|weights|recordings|videos)(?:\/|$)|\.(?:pt|pth|ckpt|safetensors|onnx|h5|hdf5|npy|npz|parquet|bin|bag|mp4|mov|avi|mkv|webm|zip|tar|gz)$/i.test(
    rel
  );
const weightPath = (rel) => /\.(?:pt|pth|ckpt|safetensors|onnx)$/i.test(rel);
const safeRel = (rel) =>
  typeof rel === 'string' &&
  rel.length <= 400 &&
  !/[\x00-\x1f\\:*?"<>|]/.test(rel) &&
  rel.split('/').every((p) => p && p !== '.' && p !== '..' && !p.startsWith('.')) &&
  !isSensitivePath(rel) &&
  !/(?:gh[pousr]_[A-Za-z0-9]{15,}|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})/.test(rel);
function clean(value) {
  const { scrub, leftovers } = require('./share');
  const text = String(value || '').slice(0, 16000);
  const pack = scrub({ files: { 'note.md': Buffer.from(text).toString('base64') } });
  return pack.files['note.md'] && !leftovers(pack.files).length
    ? Buffer.from(pack.files['note.md'], 'base64').toString().trim()
    : '';
}
async function readOrdinary(file, max) {
  let fd;
  try {
    if ((await fs.promises.realpath(file)) !== file) return null;
    fd = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = await fd.stat();
    if (!st.isFile() || st.size > max) return null;
    const bytes = Buffer.alloc(st.size);
    let pos = 0;
    while (pos < bytes.length) {
      const read = await fd.read(bytes, pos, bytes.length - pos, pos);
      if (!read.bytesRead) return null;
      pos += read.bytesRead;
    }
    return bytes;
  } catch {
    return null;
  } finally {
    if (fd) await fd.close();
  }
}
function csv(text) {
  const rows = [];
  let cells = [],
    value = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      cells.push(value.trim());
      value = '';
    } else if (c === '\n' && !quoted) {
      cells.push(value.trim());
      rows.push(cells);
      cells = [];
      value = '';
    } else value += c;
  }
  if (value || cells.length) {
    cells.push(value.trim());
    rows.push(cells);
  }
  const keys = rows.shift() || [];
  return rows.filter((r) => r.length === keys.length).map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i]])));
}
function gitRead(root, args) {
  return run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, ...args], {
    timeout: 4000,
    maxBuffer: 192 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  })
    .then((x) => x.stdout.trim().split('\n').filter(Boolean))
    .catch(() => []);
}
function metricMap(row) {
  const map = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      !/^[a-zA-Z][\w./-]{0,59}$/.test(k) ||
      /^(id|run|run_id|step|epoch|iteration|time|round|seed|checkpoint|weight|config|initial|mode)$/i.test(k)
    )
      continue;
    if ((typeof v === 'number' || (typeof v === 'string' && v.trim())) && Number.isFinite(Number(v))) map[k] = Number(v);
  }
  return map;
}
function rootFor(file) {
  const dir = path.posix.dirname(file);
  return dir === '.' ? '' : dir.replace(/\/(?:files|checkpoints|weights|tb|tensorboard)$/i, '');
}
function configMatch(files, runDir, pattern) {
  return files.filter((p) => pattern.test(p) && (rootFor(p) === runDir || p.startsWith(runDir + '/')));
}
async function scan(folder, { github, tests, assets } = {}) {
  const root = await fs.promises.realpath(folder);
  const info = {
    build: { files: [], readme: '', tests: [], branches: [], todos: [], issues: null, prs: null, testStatus: '尚未验证' },
    research: { scripts: [], configs: [], logs: [], assets: [], runs: [], thresholds: [], gaps: [] },
    survey: { sources: [], notes: [] },
    writing: { chapters: [], figures: [] },
  };
  const paramsByFile = new Map(),
    runs = new Map(),
    digests = [],
    files = [],
    summaries = [],
    rawConfigs = [],
    gaps = [];
  let inspected = 0,
    bytes = 0;
  function runRow(id, dir, p) {
    const key = safeRel(id) ? id : dir || p;
    if (!runs.has(key)) runs.set(key, { id: key, dir, files: [], metrics: {}, curves: {}, checkpoint: null, config: null });
    const r = runs.get(key);
    if (!r.files.includes(p)) r.files.push(p);
    return r;
  }
  async function walk(dir) {
    const here = path.join(root, dir);
    if ((await fs.promises.realpath(here).catch(() => null)) !== here) return;
    for (const de of (await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])).sort(
      (a, b) => a.name.localeCompare(b.name)
    )) {
      const p = dir ? dir + '/' + de.name : de.name;
      if (skip.has(de.name) || !safeRel(p) || de.isSymbolicLink()) continue;
      if (++inspected > 10000) {
        if (!gaps.includes('文件较多，仅盘点前一万个条目')) gaps.push('文件较多，仅盘点前一万个条目');
        return;
      }
      if (de.isDirectory()) {
        await walk(p);
        continue;
      }
      if (!de.isFile()) continue;
      const f = path.join(root, p),
        st = await fs.promises.lstat(f).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile()) continue;
      files.push(p);
      if (assetPath(p) || (st.size > 8 * 1024 * 1024 && !/tfevents/.test(p))) {
        info.research.assets.push({ path: p, size: st.size, mtime: Math.trunc(st.mtimeMs) });
        digests.push([p, st.size, st.mtimeMs]);
        continue;
      }
      if (/\.(py|[cm]?[jt]sx?|go|rs|cpp|c|java)$/i.test(p)) info.build.files.push(p);
      if (/(?:^|\/)(?:tests?\/|test[_-]|[^/]*[._-](?:test|spec)\.)/i.test(p)) info.build.tests.push(p);
      if (/(?:train|training|eval|evaluate|runner|训练|评估).*\.(py|sh|ps1|js)$/i.test(de.name))
        info.research.scripts.push(p);
      if (/\.(yaml|yml|toml)$/i.test(p) || /(?:config|params)[^/]*\.json$/i.test(p)) info.research.configs.push(p);
      if (
        /\.(bib|pdf)$/i.test(p) ||
        (/(文献|参考|references|sources|literature|资料|笔记|notes|survey)/i.test(p) && /\.(md|txt)$/i.test(p))
      )
        info.survey.sources.push(p);
      if (/\.(png|svg|jpe?g|pdf)$/i.test(p) && /fig|chart|图/i.test(p)) info.writing.figures.push(p);
      if (/tfevents/.test(p)) {
        info.research.logs.push(p);
        const scalars = await require('./tensorboard-reader').scalars(f);
        if (scalars.length) {
          const r = runRow(rootFor(p), rootFor(p), p);
          for (const [k, step, v] of scalars) {
            r.metrics[k] = v;
            (r.curves[k] ??= []).push([step, v]);
          }
        } else gaps.push(p + ' 未读到标量');
        continue;
      }
      if (
        info.survey.sources.includes(p) &&
        /\.pdf$/i.test(p) &&
        st.size <= 2 * 1024 * 1024 &&
        bytes + st.size <= 8 * 1024 * 1024
      ) {
        try {
          const txt = await require('./public-document').pdfText(
            (await readOrdinary(f, 2 * 1024 * 1024)) || Buffer.alloc(0)
          );
          if (txt) info.survey.notes.push({ path: p, text: clean(txt).slice(0, 1400) });
          else gaps.push(p + ' 的原文还需要核对');
        } catch {
          gaps.push(p + ' 未能读取文字');
        }
        bytes += st.size;
      }
      if (
        st.size > readingLimit ||
        bytes + st.size > 8 * 1024 * 1024 ||
        !/\.(?:py|[cm]?[jt]sx?|md|rst|tex|txt|json|csv|bib|ya?ml|toml|xml|tap)$/i.test(p)
      )
        continue;
      const content = await readOrdinary(f, readingLimit);
      if (content === null) {
        gaps.push(p + ' 暂时不可读');
        continue;
      }
      const raw = content.toString('utf8');
      bytes += content.length;
      digests.push([p, hash(raw)]);
      if (info.research.configs.includes(p)) {
        const params = {};
        for (const line of raw.split(/[\n,]/)) {
          const m = line.match(/^\s*["']?([\w.-]+)["']?\s*[:=]\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false)\s*(?:#.*)?$/i);
          if (m && !/token|key|pass|account|secret/i.test(m[1]) && Object.keys(params).length < 50) params[m[1]] = m[2];
        }
        paramsByFile.set(p, params);
      }
      if (/(?:^|\/)readme\./i.test(p) && !info.build.readme) info.build.readme = clean(raw).slice(0, 1000);
      for (const line of raw
        .split('\n')
        .filter((s) => /\b(?:TODO|FIXME)\b|\[ \]/.test(s))
        .slice(0, 4))
        info.build.todos.push(p + ' · ' + clean(line).slice(0, 120));
      if (/\.(xml|tap|json)$/i.test(p) && /junit|test[-_]?results?|\.tap$/i.test(p)) {
        const values = [...raw.matchAll(/\b(?:failures|errors)=["'](\d+)["']|"numFailedTests"\s*:\s*(\d+)/g)].map((m) =>
          Number(m[1] ?? m[2])
        );
        const n = values.length ? String(values.reduce((sum, v) => sum + v, 0)) : null;
        if (Number(n) > 0 || /^not ok\b|<(?:failure|error)[\s>]/m.test(raw))
          info.build.testStatus = '已有测试报告记录了失败（' + p + '）';
        else if (info.build.testStatus === '尚未验证' && (n === '0' || /^ok /m.test(raw)))
          info.build.testStatus = '已有报告显示通过（' + p + '）';
      }
      if (info.survey.sources.includes(p)) info.survey.notes.push({ path: p, text: clean(raw).slice(0, 1400) });
      if (
        /\.tex$/i.test(p) ||
        (/\.md$/i.test(p) &&
          !/(?:^|\/)readme\./i.test(p) &&
          /(?:论文|稿|章节|paper|manuscript|chapter|draft|abstract|intro|method|conclusion|摘要|引言|方法|实验|结论)/i.test(
            p + ' ' + raw.slice(0, 100)
          ))
      ) {
        const headings = [...raw.matchAll(/\\(?:chapter|section)\*?\{([^}]+)\}|^#{1,2}\s+(.+)$/gm)];
        if (!headings.length)
          info.writing.chapters.push({ path: p, title: path.parse(p).name, draft: clean(raw).slice(0, 4000) });
        for (const [i, h] of headings.entries())
          info.writing.chapters.push({
            path: p,
            title: clean(h[1] || h[2]).slice(0, 120),
            draft: clean(raw.slice(h.index, headings[i + 1]?.index)).slice(0, 4000),
          });
      }
      if (/\.csv$/i.test(p) || /wandb-summary\.json$|metrics\.json$|results?\.json$/i.test(p)) {
        info.research.logs.push(p);
        try {
          const json = /\.csv$/i.test(p) ? null : JSON.parse(raw);
          if (Array.isArray(json?.thresholds)) rawConfigs.push(...json.thresholds);
          const rows =
            json === null ? csv(raw) : Array.isArray(json) ? json : Array.isArray(json.results) ? json.results : [json];
          for (const [i, row] of rows.entries()) {
            const metrics = metricMap(row.metrics || row);
            if (
              !Object.keys(metrics).length ||
              (json === null &&
                !/run|step|epoch|iter|result|metric|log|reward|train|eval|实验/i.test(p + ' ' + Object.keys(row).join(' ')))
            )
              continue;
            const dir = rootFor(p),
              id = String(row.run_id ?? row.run ?? row.experiment ?? dir);
            const r = runRow(id, dir, p);
            for (const [k, v] of Object.entries(metrics)) {
              r.metrics[k] = v;
              (r.curves[k] ??= []).push([Number(row.step ?? row.epoch ?? i), v]);
            }
            if (row.checkpoint || row.weight || row.config)
              summaries.push({ r, checkpoint: row.checkpoint || row.weight, config: row.config });
          }
        } catch {
          gaps.push(p + ' 的记录格式需要核对');
        }
      }
      if (/(?:thresholds|protocol|config)\.json$/i.test(p)) {
        try {
          const v = JSON.parse(raw);
          if (Array.isArray(v.thresholds)) rawConfigs.push(...v.thresholds);
        } catch {}
      }
    }
  }
  await walk('');
  for (const a of assets?.(folder) || [])
    if (safeRel(a.path) && !files.includes(a.path)) {
      info.research.assets.push(a);
      files.push(a.path);
    }
  for (const a of info.research.assets.filter((a) => a.mtime == null).slice(0, 100)) {
    const [stamp] = await gitRead(root, ['log', '-1', '--format=%ct', '--', a.path]);
    if (stamp && Number.isFinite(Number(stamp))) {
      a.mtime = Number(stamp) * 1000;
      a.gitTime = true;
    }
  }
  // A summary may identify a run by basename while the log names its full directory.
  for (const [key, r] of runs) {
    const duplicates = [...runs.entries()].filter(
      ([k, x]) => k !== key && path.posix.basename(x.dir) === key && x.dir !== r.dir
    );
    if (duplicates.length !== 1) continue;
    const dest = duplicates[0][1];
    Object.assign(dest.metrics, r.metrics);
    dest.files.push(...r.files.filter((p) => !dest.files.includes(p)));
    for (const s of summaries) if (s.r === r) s.r = dest;
    runs.delete(key);
  }
  for (const r of runs.values()) {
    const weights = configMatch(
      info.research.assets.map((a) => a.path),
      r.dir,
      /\.(pt|pth|ckpt|safetensors|onnx)$/i
    );
    const configs = configMatch(info.research.configs, r.dir, /.*/);
    r.checkpoint = weights.length === 1 ? weights[0] : null;
    r.config = configs.length === 1 ? configs[0] : info.research.configs.length === 1 ? info.research.configs[0] : null;
    for (const k of Object.keys(r.curves)) {
      const v = r.curves[k];
      if (v.length > 180) r.curves[k] = Array.from({ length: 180 }, (_, i) => v[Math.round((i * (v.length - 1)) / 179)]);
    }
  }
  for (const { r, checkpoint, config } of summaries) {
    if (safeRel(checkpoint) && files.includes(checkpoint)) r.checkpoint = checkpoint;
    if (safeRel(config) && files.includes(config)) r.config = config;
  }
  info.research.runs = [...runs.values()];
  let previous = {};
  for (const r of info.research.runs) {
    const current = paramsByFile.get(r.config) || {};
    r.changes = Object.entries(current)
      .filter(([k, v]) => previous[k] !== v)
      .map(([k, v]) => k + ' ' + (previous[k] === undefined ? '' : previous[k] + ' → ') + v);
    previous = current;
  }
  const seen = new Set();
  for (const t of rawConfigs)
    if (
      t &&
      typeof t.key === 'string' &&
      /^[\w.-]{1,60}$/.test(t.key) &&
      ['<=', '>='].includes(t.op) &&
      Number.isFinite(t.target) &&
      !seen.has(t.key)
    ) {
      seen.add(t.key);
      info.research.thresholds.push({
        key: t.key,
        label: clean(t.label || t.key).slice(0, 60),
        op: t.op,
        target: t.target,
        unit: clean(t.unit).slice(0, 20),
      });
    }
  info.research.gaps = gaps;
  if (
    await fs.promises.stat(path.join(root, '.git')).then(
      () => true,
      () => false
    )
  ) {
    info.build.branches = (await gitRead(root, ['branch', '-a', '--no-merged', 'HEAD', '--format=%(refname:short)']))
      .filter((s) => !s.includes('HEAD'))
      .map(clean);
    if (github)
      try {
        Object.assign(info.build, await github(root));
      } catch {}
  }
  if (tests && info.build.tests.length) info.build.testStatus = (await tests(root, info.build)) || info.build.testStatus;
  const train =
    info.research.scripts.some((p) => /train|训练/i.test(p)) &&
    (info.research.runs.length || info.research.assets.some((a) => weightPath(a.path)));
  const layers = train ? ['survey', 'research', 'writing'] : info.writing.chapters.length ? ['writing'] : ['build'];
  if (
    (train || layers[0] === 'writing') &&
    info.build.files.some(
      (p) =>
        !info.research.scripts.includes(p) &&
        !info.build.tests.includes(p) &&
        !/(^|\/)(?:configs?|experiments?|scripts?)\//.test(p)
    )
  )
    layers.push('build');
  return { id: hash(JSON.stringify([digests, info])), info, layers, hasContent: files.length > 0 };
}
function bestRun(runs, thresholds) {
  if (!thresholds.length) return null;
  const ranked = runs
    .filter((r) => thresholds.every((t) => Number.isFinite(r.metrics[t.key])))
    .map((r) => ({
      r,
      met: thresholds.filter((t) => (t.op === '<=' ? r.metrics[t.key] <= t.target : r.metrics[t.key] >= t.target)).length,
      distance: thresholds.reduce(
        (a, t) => a + ((t.op === '<=' ? 1 : -1) * (r.metrics[t.key] - t.target)) / (Math.abs(t.target) || 1),
        0
      ),
    }))
    .sort((a, b) => b.met - a.met || a.distance - b.distance);
  return ranked[0]?.r.id ?? null;
}
module.exports = { scan, assetPath, safeRel, clean, bestRun, hash };
