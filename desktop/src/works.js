'use strict';
// 作品（2026-12-22，用户发来 Claude App 的 Artifacts 页：「还有Claude的这个功能」；选了多宝格、手机也能打开用、一条公开链接、先做自己的）:
// everything the projects have delivered, in one place, each opened and used where it stands.
//   网页  a project whose build work was put into its folder and that opens (launch.js); one work a project, however many times it changed
//   文稿  a delivered paper or survey (documents.js)
//   图    a finished study with at least two measured rounds: its curve (research.js)
//   设计  a design with its version settled (design-archive.js)
// Nothing here writes into a project. The words under a work go to that project's 总管 like any other sentence, so a change still
// starts with the person's yes. What a page is made of is works-site.js; the public link works-share.js; the page renderer/works-page.js.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const launch = require('./launch');
const siteOf = require('./works-site');
const { WorksShare } = require('./works-share');
const { projectId } = require('./attention');
const { writeStateJson } = require('./state-json');

const MAX_SAY = 2000, SHOT_WIDTH = 960, BUILD_MS = 15 * 60 * 1000;
const SHOT_TRIES = 3;
const idOf = (...parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
const plain = md => String(md || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*`>|_]/g, '').replace(/\s+/g, ' ').trim();

// How a delivered project opens: { how: 'page', file } as it is; 'build' after the project's own build; 'server' by running it (this
// computer only); null when there is nothing to look at (a script, a library).
function wayOf(folder, files) {
  const plan = launch.detect(folder, files);
  if (plan.kind === 'page') return { how: 'page', file: plan.file };
  if (plan.kind === 'python') return plan.words === '网页程序' ? { how: 'server', plan } : null;
  if (plan.kind !== 'node') return null;
  let build = '';
  try { build = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).scripts.build || ''; } catch { /* no build */ }
  return build.trim() ? { how: 'build', plan, build } : { how: 'server', plan };
}

class Works {
  constructor(deps) {
    Object.assign(this, { spawnImpl: spawn, now: () => Date.now(), capture: null, shotPause: 800, onState: () => {}, ...deps });
    this.file = path.join(this.dir, 'works.json');
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    for (const k of ['ports', 'seen', 'shared']) this.data[k] ??= {};
    if (!this.data.since) { this.data.since = this.now(); this._save(); }   // what was there before this page existed is not news
    this.found = new Map();     // id -> { item, folder, way, site() } of the last look
    this.open = new Map();      // id -> { origin, close } of the pages served now
    this.builds = new Map();    // id -> { state, words, at, child }
    this.shots = new Map();     // id -> a picture being taken
    this.shooting = Promise.resolve();
    this.runs = new launch.Launches({ openUrl: () => {}, openFile: () => {}, env: this.env, spawnImpl: this.spawnImpl, onChange: id => this._told(id) });
  }
  _save() { fs.mkdirSync(this.dir, { recursive: true }); writeStateJson(this.file, this.data, 1); }

  // ---- what there is ----------------------------------------------------------------------------------------------------------
  async list() {
    const groups = await Promise.all(this.folders().map(folder => this._of(folder).catch(error => { this.log(error); return []; })));
    const found = new Map(groups.flat().map(w => [w.item.id, w]));
    this.found = found;
    return [...found.values()].map(w => this._view(w)).sort((a, b) => b.at - a.at);
  }
  _view({ item, way }) {
    const shared = this.data.shared[item.id];
    return { ...item, runs: way?.how || 'page', phone: way?.how !== 'server', fresh: item.at > this.data.since && !(this.data.seen[item.id] >= item.at),
      shared: shared ? { url: shared.url, old: shared.at < item.at } : null };
  }
  async _of(folder) {
    const project = path.basename(folder) || folder, base = { project, projectId: projectId(folder) };
    const requests = await this.requests(folder);
    const out = [], built = [];
    for (const r of requests) {
      const doc = this.documents.peek(r.id), study = doc ? null : this.research.peek(r.id);
      if (doc) { if (doc.folder === folder && doc.status === 'done') out.push(this._document(doc, base)); }
      else if (study) { if (study.folder === folder && study.status === 'done') out.push(this._study(study, base)); }
      else if (r.work?.applied) built.push(r);
    }
    built.sort((a, b) => (a.work.applied_at || 0) - (b.work.applied_at || 0));
    if (built.length) {
      const last = built.at(-1), state = await this.workState(folder, last.id).catch(() => null);   // without it, the project's own index.html
      const way = wayOf(folder, state?.applied_files || []);
      if (way) {
        const at = ms(last.work.applied_at);
        out.push({ folder, way, requests: built.map(r => r.id), item: { ...base, id: idOf('web', folder), kind: 'web', title: project, at,
          versions: built.slice(-8).map(r => ({ at: ms(r.work.applied_at), text: String(r.text || '').split('\n')[0].slice(0, 60) })), count: built.length },
        site: () => this._webSite(idOf('web', folder), folder, way, at) });
      }
    }
    for (const d of this.designs(folder).designs) out.push(this._design(folder, d, base));
    return out.filter(Boolean).map(w => ({ folder, ...w }));
  }

  _document(s, base) {
    const survey = s.template === 'survey', d = s.draft || {};
    const title = survey ? firstLine(s.goal) : this.paperTitle(s);
    const at = ms(s.updatedAt || s.createdAt), bundle = s.paper?.bundle;
    const dir = bundle && /^[\w-]{1,80}$/.test(bundle.revision || '') ? path.join(this.paperRoot, s.request, bundle.revision) : null;
    const file = name => () => fs.readFileSync(path.join(dir, name));
    const names = dir && Array.isArray(bundle.files) ? bundle.files.filter(f => /^[\w.-]+$/.test(f)) : [];
    const md = () => {
      if (names.includes('paper.md')) return file('paper.md')().toString('utf8');
      const sources = Array.isArray(d.sources) && d.sources.length ? '\n\n## 出处\n\n' + d.sources.map(x => '- ' + x).join('\n')
        + (d.moreSources?.length ? '\n\n另列的出处（没有逐条核对）\n\n' + d.moreSources.map(x => '- ' + x).join('\n') : '') : '';
      return survey ? surveyText(title, d) + sources : '# ' + title + '\n\n' + (d.document || '') + sources;
    };
    let text;
    try { text = md(); } catch { return null; }   // the files were removed by hand
    if (survey ? !d.chosen : text.length < 20) return null;
    const pdf = bundle?.pdf && names.includes('main.pdf') ? path.join(dir, 'main.pdf') : null;
    const pictures = Object.fromEntries(names.filter(f => /\.(svg|png|jpe?g)$/i.test(f)).map(f => [f, file(f)]));
    const abstract = text.replace(/^#\s.*$/m, '');
    const own = () => (names.length ? names.map(rel => ({ rel, data: file(rel)() })) : [{ rel: 'document.md', data: Buffer.from(text) }]);   // as it was written, not only as a page
    return { pdf, own, item: { ...base, id: idOf('doc', s.request), kind: 'doc', look: survey ? 'book' : 'paper', title, at,
      text: survey ? '选了「' + d.chosen + '」' : plain(abstract).slice(0, 420), ...(pdf ? { pdf: true } : {}) },
    site: () => siteOf.documentSite(siteOf.pageOf(title, siteOf.markdown(/^#\s/m.test(text) ? text : '# ' + title + '\n\n' + text)), pictures) };
  }

  _study(s, base) {
    const view = this.research.view(s.request), line = this.labLine(view, firstLine(s.goal));
    if (!line || line.points.length < 2) return null;
    const points = line.points.map(p => ({ n: p.n, value: p.value, ...(p.n === view.best ? { best: true } : {}) }));
    const metric = view.roadmap?.thresholds?.[0], goal = Number.isFinite(metric?.target) ? metric.target : null;
    const name = metric?.label || metric?.key || '', title = firstLine(s.goal);
    const html = () => siteOf.pageOf(title, '<h1>' + siteOf.esc(title) + '</h1>\n<figure>' + siteOf.curveSvg({ points, goal }) + '<figcaption>' + siteOf.esc(name)
      + '</figcaption></figure>\n' + line.points.map(p => '<h2>第 ' + p.n + ' 轮 · ' + siteOf.esc(p.title) + '</h2><p>' + siteOf.esc(name + ' ' + p.value) + '</p>'
        + (view.rounds.find(r => r.n === p.n)?.conclusion?.text ? '<p>' + siteOf.esc(view.rounds.find(r => r.n === p.n).conclusion.text) + '</p>' : '')).join('\n'));
    return { item: { ...base, id: idOf('chart', s.request), kind: 'chart', look: 'curve', title, at: ms(s.updatedAt || s.createdAt), points, goal, metric: name },
      site: () => siteOf.documentSite(html()) };
  }

  _design(folder, d, base) {
    const last = d.versions.at(-1);
    if (d.versions.some(x => x.note === '开发层交付时自动存档')) return null;   // a picture of a page: the page itself is here
    const v = d.chosen ? d.versions.find(x => x.n === d.chosen.n) : last?.options.length === 1 ? last : null;   // still choosing between several: not done
    const o = v?.options.find(x => x.key === (d.chosen?.key || v.options[0].key));
    if (!o) return null;
    const bytes = () => { const uri = this.designImage(folder, o.image, false); return Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'); };
    const name = 'design.' + o.ext;
    return { image: () => this.designImage(folder, o.image, true), item: { ...base, id: idOf('design', folder, d.id), kind: 'design', look: 'scroll', title: d.name, at: ms(v.at), shape: o.w / o.h, count: d.versions.length },
      site: () => siteOf.documentSite(siteOf.pageOf(d.name, '<div class="sheet"><div><img src="' + name + '" alt="' + siteOf.esc(d.name) + '"></div></div>', 'is-sheet'), { [name]: bytes }) };
  }

  async get(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) throw new Error('refused');
    if (!this.found.has(id)) await this.list();
    const w = this.found.get(id);
    if (!w) throw new Error('这件作品已经不在了');
    return w;
  }

  // For the project archive (project-export.js): one project's works, each with its files. files() is null when the work has to be built
  // or run first, which an export never does.
  async delivered(folder) {
    return (await this._of(folder)).map(({ item, site, own }) => ({ item, files: () => {
      const made = site();
      if (!made) return null;
      const files = made.files(), have = new Set(files.map(f => f.rel));
      return [...files, ...(own?.() || []).filter(f => !have.has(f.rel))];
    } }));
  }

  // ---- a web project, as files --------------------------------------------------------------------------------------------------
  // The site of a page, or of a project already built for this delivery; null while it has to be built or run first.
  _webSite(id, folder, way, at) {
    if (way.how === 'page') return siteOf.folderSite(folder, way.file);
    if (way.how !== 'build') return null;
    const root = this._builtRoot(id, at);
    return root ? siteOf.folderSite(root, 'index.html') : null;
  }
  _builtRoot(id, at) {
    const dir = path.join(this.dir, 'build', id);
    try {
      const done = JSON.parse(fs.readFileSync(path.join(dir, 'built.json'), 'utf8'));
      return done.at === at && ['dist', 'build', 'out'].includes(done.out) ? path.join(dir, 'files', done.out) : null;
    } catch { return null; }
  }
  // The project's own `npm run build`, in a private copy: nothing appears in the project folder. Keys (.env) are not copied.
  _build(w) {
    const { id, at } = w.item, now = this.builds.get(id);
    if (now && now.at === at && now.state === 'building') return now;
    const job = { state: 'building', at, words: '', child: null };
    this.builds.set(id, job);
    const dir = path.join(this.dir, 'build', id), files = path.join(dir, 'files'), win = process.platform === 'win32', npm = win ? 'npm.cmd' : 'npm';
    const run = args => new Promise((resolve, reject) => {
      if (job.state !== 'building') return reject(new Error('stopped'));
      const child = this.spawnImpl(npm, args, { cwd: files, env: { ...this.env, BROWSER: 'none', FORCE_COLOR: '0', PUBLIC_URL: '.' }, shell: win, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      job.child = child;
      const timer = setTimeout(() => child.kill(), BUILD_MS);
      const take = c => { job.words = (job.words + c).slice(-2000); };
      child.stdout.on('data', take); child.stderr.on('data', take);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error('npm ' + args[0] + ' ' + code)); });
    });
    job.done = (async () => {
      await fs.promises.rm(dir, { recursive: true, force: true });
      await fs.promises.cp(w.folder, files, { recursive: true, filter: async from => {
        const name = path.basename(from);
        return from === w.folder || (name !== 'node_modules' && !['dist', 'build', 'out'].includes(path.relative(w.folder, from)) && !/^\.(git|env.*)$/.test(name) && !(await fs.promises.lstat(from)).isSymbolicLink());
      } });
      const mods = path.join(w.folder, 'node_modules');
      if (fs.existsSync(mods)) await fs.promises.symlink(mods, path.join(files, 'node_modules'), 'junction');
      else await run(['install']);
      await run(['run', 'build', ...(/\bvite build\b[^&|;]*$/.test(w.way.build) ? ['--', '--base=./'] : [])]);
      const out = ['dist', 'build', 'out'].find(d => fs.existsSync(path.join(files, d, 'index.html')));
      if (!out) throw new Error('no page');
      fs.writeFileSync(path.join(dir, 'built.json'), JSON.stringify({ at, out }));
      job.state = 'ready';
    })().catch(error => { this.log(error); if (job.state === 'building') job.state = 'failed'; }).finally(() => { job.child = null; this._told(id); });
    return job;
  }

  // ---- opening it -----------------------------------------------------------------------------------------------------------------
  _told(id) { this.onState(id, this.state(id)); }
  // { state: ready | building | starting | failed, url }
  state(id) {
    const up = this.open.get(id), run = this.runs.view(id), build = this.builds.get(id);
    if (up) return { state: 'ready', url: up.url };
    if (run) return run.url && run.state === 'running' ? { state: 'ready', url: run.url } : { state: run.state === 'ended' ? 'failed' : 'starting', url: null };
    if (build && build.state !== 'ready') return { state: build.state, url: null };
    return { state: 'closed', url: null };
  }
  async start(id) {
    const w = await this.get(id);
    this.markSeen(id, w.item.at);
    const up = this.open.get(id);
    if (up && up.at !== w.item.at) await this.close(id);   // delivered again since: the new one
    if (this.open.has(id)) return this.state(id);
    const site = w.site();
    if (site) {
      const server = await siteOf.serve(site, this.data.ports[id] || 0);
      if (this.open.has(id)) { await server.close(); return this.state(id); }
      if (this.data.ports[id] !== server.port) { this.data.ports[id] = server.port; this._save(); }   // the same address next time: what the page keeps is still there
      this.open.set(id, { ...server, at: w.item.at });
      return this.state(id);
    }
    if (w.way.how === 'build' && this.builds.get(id)?.state !== 'failed') { this._build(w).done.then(() => { if (this.builds.get(id)?.state === 'failed') this.start(id).catch(this.log); }); return this.state(id); }
    this.builds.delete(id);   // its build does not come out: run it as it is
    await this.runs.open(id, w.folder, w.way.plan);
    return this.state(id);
  }
  async close(id) {
    const up = this.open.get(id);
    this.open.delete(id);
    if (up) await up.close();
    if (this.runs.running.has(id)) { this.runs.stop(id); this.runs.running.delete(id); }
  }
  // May a frame of the app's page go there: only the works open now.
  allows(url) {
    let origin;
    try { origin = new URL(url).origin; } catch { return false; }
    return [...this.open.values()].some(o => o.origin === origin) || [...this.runs.running.values()].some(r => r.url && new URL(r.url).origin === origin);
  }
  markSeen(id, at) { if (!(this.data.seen[id] >= at)) { this.data.seen[id] = at; this._save(); } }
  // For the phone: the site itself, or 'building' while the project's build runs; a work that needs its own server stays on the computer.
  async forPhone(id) {
    const w = await this.get(id);
    this.markSeen(id, w.item.at);
    if (w.way?.how === 'server') throw new Error('这件要在电脑上打开');
    const site = w.site();
    if (site) return { state: 'ready', site };
    const build = this.builds.get(id);
    if (build?.state === 'failed') { this.builds.delete(id); throw new Error('没能做成网页，请在电脑上打开'); }
    this._build(w);
    return { state: 'building' };
  }

  // ---- its picture on the shelf --------------------------------------------------------------------------------------------------
  // On a busy computer the hidden window sometimes gives no picture. That passes, so it is tried again before the shelf goes without.
  async _capture({ root, entry }) {
    for (let left = SHOT_TRIES - 1; ; left--) {
      try { return await this.capture(root, entry); }
      catch (error) { if (!left) throw error; }
      await new Promise(r => setTimeout(r, this.shotPause));
    }
  }
  async shot(id) {
    const w = await this.get(id);
    if (w.image) return w.image();
    if (w.item.kind !== 'web') return null;
    const file = path.join(this.dir, 'shots', id + '-' + w.item.at + '.jpg');
    const read = () => { try { const jpeg = fs.readFileSync(file); return jpeg.length ? 'data:image/jpeg;base64,' + jpeg.toString('base64') : null; } catch { return null; } };
    const have = read();
    if (have) return have;
    const site = w.site();
    if (site && this.capture) {
      if (!this.shots.has(id)) {
        const job = this.shooting.then(() => this._capture(site)).then(jpeg => {
          if (!jpeg?.length) return;
          fs.mkdirSync(path.dirname(file), { recursive: true });
          for (const old of fs.readdirSync(path.dirname(file))) if (old.startsWith(id + '-')) fs.rmSync(path.join(path.dirname(file), old));
          fs.writeFileSync(file, jpeg, { mode: 0o600 });
        }).catch(this.log).finally(() => this.shots.delete(id));
        this.shots.set(id, job);
        this.shooting = job;
      }
      await this.shots.get(id);
    }
    return read() || this.trialShot(w.requests);   // the last trial run's picture, for a project that has to be built or run
  }

  // ---- words, files and the public link --------------------------------------------------------------------------------------------
  async say(id, text) {
    const w = await this.get(id), words = typeof text === 'string' ? text.trim() : '';
    if (!words || words.length > MAX_SAY) throw new Error('请说一句想改哪里');
    return { ...(await this.tell(w.folder, '改一下作品「' + w.item.title + '」：' + words)), project: w.item.project, folder: w.folder };
  }
  async _files(id) {
    const w = await this.get(id);
    if (w.way?.how === 'server') throw new Error('这件要在电脑上运行，做不成链接或单个文件');
    if (!w.site()) {
      const job = this._build(w);
      await job.done;
      if (job.state !== 'ready') throw new Error('没能做成网页，没有分享');
    }
    const site = w.site();
    return { w, site, files: site.files() };
  }
  async save(id) {
    const w0 = await this.get(id), name = w0.item.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 60) || '作品';
    if (w0.pdf) return this._keep(name + '.pdf', fs.readFileSync(w0.pdf));
    const { site } = await this._files(id);
    const one = siteOf.single(site);
    return one ? this._keep(name + '.html', one) : this._keep(name + '.zip', siteOf.pack(site));
  }
  _keep(name, data) {
    const dir = this.downloads(), ext = path.extname(name), base = name.slice(0, -ext.length);
    for (let n = 1; ; n++) {
      const file = path.join(dir, base + (n > 1 ? ' ' + n : '') + ext);
      try { fs.writeFileSync(file, data, { flag: 'wx' }); return { file, name: path.basename(file) }; } catch (error) { if (error.code !== 'EEXIST' || n > 99) throw error; }
    }
  }
  // Checked first, then shown to the person with what was found, and only their yes puts it up.
  async share(id, onStep = () => {}) {
    if (!await this.sharing.login()) return { need: 'github' };
    const { w, site, files } = await this._files(id);
    onStep('check');
    const found = siteOf.check(files);
    if (found.secrets.length) throw new Error('里面有像密钥的内容（' + [...new Set(found.secrets.map(s => s.file))].slice(0, 3).join('、') + '），没有公开。请先让 AI 拿掉它');
    const known = this.data.shared[id];
    if (!await this.confirm({ title: w.item.title, again: Boolean(known), count: files.length, notes: found.notes })) return { canceled: true };
    const made = await this.sharing.publish({ slug: known?.slug, name: w.item.project, id, title: w.item.title, entry: site.entry, files, onStep });
    this.data.shared[id] = { url: made.url, slug: made.slug, repo: made.repo, at: w.item.at };
    this._save();
    return { url: made.url, live: made.live };
  }
  async takeBack(id) {
    const w = await this.get(id), known = this.data.shared[id];
    if (!known) return { gone: true };
    await this.sharing.takeBack({ slug: known.slug, repo: known.repo, title: w.item.title });
    delete this.data.shared[id];
    this._save();
    return { gone: true };
  }
  stopAll() {
    for (const id of this.open.keys()) this.close(id).catch(() => {});
    for (const b of this.builds.values()) if (b.state === 'building') { b.state = 'stopped'; b.child?.kill(); }
    this.runs.stopAll();
  }
}

// Times come as seconds from the ledger and as milliseconds from the floors.
const ms = t => { const n = Number(t) || 0; return Math.round(n < 1e11 ? n * 1000 : n); };
const firstLine = goal => String(goal || '').split(/\r?\n/).map(l => l.trim()).find(Boolean)?.slice(0, 80) || '未命名';
function surveyText(title, d) {
  return '# ' + title + '\n\n## 选了「' + d.chosen + '」\n\n' + (d.reason || '')
    + (d.unverified?.length ? '\n\n## 待核实\n\n没拿到原文，先别当结论用。\n\n' + d.unverified.map(p => '- ' + p).join('\n') : '')
    + (d.later?.length ? '\n\n## ' + require('./research-guidance').LATER + '\n\n' + d.later.map(p => '- ' + p).join('\n') : '') + (d.discarded || []).map(o => '\n\n## 没选「' + o.title + '」\n\n' + o.tradeoff).join('')
    + (d.checks?.length ? '\n\n## 核对依据\n\n' + d.checks.map(c => '- ' + c.option + '：' + c.reason + '（' + c.source + '）').join('\n') : '');
}

function register({ handle, send, electron, dialog, getWindow, github, dir, capture, ...deps }) {
  const { shell, clipboard, nativeImage } = electron;
  const works = new Works({ ...deps, dir,
    capture: async (folder, entry) => {
      const shot = await capture(folder, entry);
      if (shot?.blank) return null;   // nothing on the page: asking again changes nothing
      if (!shot?.desktopPng?.length) throw new Error('没有截到画面：' + (shot?.errors?.[0] || '空图'));
      return nativeImage.createFromBuffer(shot.desktopPng).resize({ width: SHOT_WIDTH, quality: 'better' }).toJPEG(86);
    },
    onState: (id, state) => send('works:state', { id, ...state }),
    confirm: async ({ title, again, count, notes }) => (await dialog.showMessageBox(getWindow(), { type: 'question', noLink: true,
      message: (again ? '更新「' : '公开「') + title + '」的链接？',
      detail: '拿到链接的人都能打开。' + count + ' 个文件会放进你 GitHub 上的公开仓库 super-agent-works。\n'
        + (notes.length ? '查到可能是隐私的内容：' + notes.map(n => n.kind + ' ' + n.count + ' 处（' + n.file + '）').join('、') + '。确认能公开再点。' : '已经查过：没有密钥，也没有邮箱、手机号这类隐私。'),
      buttons: [again ? '更新链接' : '公开', '先不了'], defaultId: notes.length ? 1 : 0, cancelId: 1 })).response === 0 });
  works.sharing = deps.sharing || new WorksShare({ github, dir: path.join(dir, 'public'), repo: () => works.data.repo, keepRepo: name => { works.data.repo = name; works._save(); } });

  handle('works:list', () => works.list());
  handle('works:shot', id => works.shot(id));
  handle('works:open', id => works.start(id));
  handle('works:close', async id => { await works.get(id); await works.close(id); return true; });
  handle('works:say', (id, text) => works.say(id, text));
  handle('works:folder', async id => { const failed = await shell.openPath((await works.get(id)).folder); if (failed) throw new Error('没能打开：' + failed); return true; });
  handle('works:pdf', async id => {
    const { pdf } = await works.get(id);
    if (!pdf) throw new Error('这份文稿还没有 PDF');
    const failed = await shell.openPath(pdf);
    if (failed) throw new Error('没能打开：' + failed);
    return true;
  });
  handle('works:save', async id => { const kept = await works.save(id); shell.showItemInFolder(kept.file); return { name: kept.name }; });
  handle('works:share', async id => {
    const done = await works.share(id, step => send('works:state', { id, share: step }));
    if (done.url) clipboard.writeText(done.url);
    return done;
  });
  handle('works:take-back', id => works.takeBack(id));
  handle('works:copy', async id => {
    await works.get(id);
    const url = works.data.shared[id]?.url;
    if (!url) throw new Error('还没有公开链接');
    clipboard.writeText(url);
    return true;
  });
  return works;
}

module.exports = { Works, register, wayOf };
