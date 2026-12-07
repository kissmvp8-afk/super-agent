'use strict';
const { writeStateJson } = require('./state-json');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const guides = require('./guide-experts');
const guide = require('./idea-guide');
const vaultFiles = require('./vault-files');
const { START, END, noteName } = require('./obsidian');
const tastes = require('./expert-tastes');
const doing = require('./doing');

function note(card, cards) {
  return [
    '# ' + card.title,
    '状态：' + { open: '在聊', grown: '已长成', archived: '已归档', planting: '正在交接' }[card.status],
    '## 原话',
    ...card.originals.map((s) =>
      s
        .split('\n')
        .map((l) => '> ' + l)
        .join('\n'),
    ),
    '## 总管的理解',
    card.understanding,
    '## 已经知道',
    guide.background(card),
    '## 还缺的部分',
    card.missing.join('、') || '已经齐了',
    '## 相关的想法',
    ...card.related
      .map((id) => cards[id])
      .filter(Boolean)
      .map((c) => '[[' + c.file.slice(0, -3) + '|' + c.title + ']]'),
    card.result && (card.kind === 'project' ? '项目卡已确认，已交给规划。' : '已交给「' + card.result.name + '」的项目总管。'),
  ]
    .filter(Boolean)
    .join('\n\n');
}
function originalNote(file) {
  if (!fs.existsSync(file)) return null;
  const bytes = fs.readFileSync(file);
  const source = bytes.toString('utf8');
  if (
    source.split('<!-- super-agent:start').length !== 2 ||
    source.split(END).length !== 2 ||
    source.indexOf(START) < 0 ||
    source.indexOf(START) > source.indexOf(END)
  )
    throw new Error('这张笔记的标记已改动，请在 Obsidian 核对');
  return bytes;
}
function writeNote(root, card, cards) {
  const parts = ['Super Agent', card.kind === 'project' ? '项目卡' : '灵感箱', ...(card.scope ? ['项目', card.scope] : []), card.file];
  const file = vaultFiles.locate(root, parts);
  let original = originalNote(file);
  if (card.status === 'archived') {
    const archive = [...parts.slice(0, 2), '归档', ...parts.slice(2)];
    const dest = vaultFiles.locate(root, archive);
    if (fs.existsSync(file)) {
      if (fs.existsSync(dest)) throw new Error('归档里已有同名笔记，请在 Obsidian 核对');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(file, dest);
    } else original = originalNote(dest);
    parts.splice(0, parts.length, ...archive);
  }
  vaultFiles.write(root, parts, note(card, cards), { managed: true, expected: original });
}
function view(c, projects = []) {
  const name = projects.find((p) => p.id === c.target)?.name;
  const district = !c.scope;
  const ready = ['open', 'planting'].includes(c.status) && !c.missing.length && (c.kind !== 'project' || c.prepared);
  return {
    id: c.id,
    version: c.version,
    title: c.title,
    reply: c.last,
    status: c.status,
    originals: c.originals.slice(),
    understanding: c.understanding,
    known: guide.background(c),
    missing: c.missing,
    related: c.related,
    sync: c.sync,
    scope: c.scope,
    kind: c.kind || 'idea',
    prepared: c.prepared !== false,
    action:
      c.status === 'planting'
        ? '继续上次交接'
        : c.kind === 'project'
          ? '确认项目卡，交给规划'
        : c.target
          ? (c.addFloor ? '加一层到' : '加进') + '「' + (name || c.targetName || '这个项目') + '」'
          : '建成项目',
    ready: Boolean(ready),
    research: c.research,
    seed: district
      ? (!c.missing.length ? { name: c.title, core: c.facts.problem?.value || c.understanding, repo: c.repo } : null)
      : !c.missing.length || c.kind === 'project'
      ? {
          name: c.title,
          who: c.facts.who?.value,
          core: c.facts.first?.value,
          skip: c.facts.skip?.value,
          success: c.facts.success?.value.join('；'),
          sources: (c.sources || []).join('；'),
          experts: c.experts.map((p) => p.name).join('、'),
          floors: guide.floorNames(c).join(' → '),
          directions: (c.topic?.directions || []).map(d => d.direction).join('、'),
          repo: c.repo,
        }
      : null,
    result: c.result ? { project: c.result.project, request: c.result.request, name: c.result.name } : null,
  };
}

class IdeaInbox {
  constructor(file, services) {
    this.file = file;
    this.s = services;
    this.busy = new Set();
    this.cards = {};
    try {
      this.cards = JSON.parse(fs.readFileSync(file, 'utf8')).cards;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, { cards: this.cards });
  }
  received(c, scope) {
    return Boolean(scope && c?.scope === null && c.status === 'grown' && c.result?.project === scope);
  }
  // Project cards share the existing ledger but are not district inspirations. Their stable origin prevents a retried
  // handoff (including a crash after creating the folder) from producing a second project card or replaying the AI.
  receive(c, folder, project) {
    const id = 'project-' + c.id;
    let next = this.cards[id];
    if (!next) {
      next = { ...structuredClone(c), id, scope: project, target: project, targetName: path.basename(folder),
        kind: 'project', origin: c.id, establish: !c.target, version: 0, status: 'open', prepared: false,
        originals: c.originals.slice(), last: '想法和已有资料已经交到这里。我来整理具体项目卡，你不用重新说一遍。',
        created: Date.now(), updated: Date.now(), experts: [] };
      for (const key of ['folder','result','accepted','options','repoAttempted','github','githubError','file','vault','sync','placedFloor']) delete next[key];
      next.file = noteName(next.title).slice(0, 38) + '-' + id + '.md';
      next.missing = guide.missing(next);
      this.cards[id] = next;
      this.save();
      this.s.projectCard?.(view(next));
    }
    return view(next);
  }
  legacy(seed, topic = null) {
    // Older cached clients still send a seed, not a card reference. It is a handoff too, never a shortcut into planning.
    const id = 'legacy-' + require('./experts').hash(JSON.stringify([seed, topic]));
    if (!this.cards[id]) {
      const facts = { problem: { value: seed.core, quote: seed.core, source: '用户确认' } };
      for (const [key, val] of Object.entries({ who: seed.who, first: seed.core, skip: seed.skip, success: seed.success }))
        if (val) facts[key] = { value: key === 'success' ? [val] : val, quote: val, source: '用户确认' };
      const c = { id, scope: null, version: 0, status: 'open', title: seed.name, understanding: seed.core,
        originals: [...new Set(Object.values(facts).map(f => f.quote))], facts, guesses: {}, extra: {}, corrections: [], related: [],
        sources: [], experts: [], missing: [], research: Boolean(topic), topic, repo: seed.repo,
        file: noteName(seed.name) + '-' + id + '.md', created: Date.now(), updated: Date.now() };
      this.cards[id] = c;
      this.save();
    }
    return view(this.cards[id]);
  }
  pending(scope) {
    return Object.values(this.cards).filter(c => c.scope === scope && c.kind === 'project' && c.status === 'open')
      .sort((a,b) => b.updated - a.updated)[0] || null;
  }
  async prepare(scope, ref) {
    const c = this.card(ref.id, scope, ref.version);
    if (c.kind !== 'project') throw new Error('这不是项目总管的项目卡');
    if (c.prepared || c.status !== 'open') return view(c);
    if (this.busy.has(scope)) return view(c);
    try {
      const out = await this.turn({ text: '接手小区总管交来的想法，整理项目卡，只问还缺的部分。', scope, ref, inherited: true });
      if (!out.card) throw new Error('项目总管没有返回项目卡');
      return out.card;
    } catch (err) {
      // The project and original handoff already exist. A missing AI must not make the person build them again.
      const current = this.cards[c.id];
      if (current.prepared) return view(current);
      current.last = '项目已建好，交接资料也在。项目总管这次还没整理好项目卡，请重试；不会提前开工。';
      this.save();
      this.s.projectCard?.(view(current));
      return view(current);
    }
  }
  openCount(scope = null) {
    return Object.values(this.cards).filter(c => c.scope === scope && (c.status === 'open' || c.status === 'planting')).length;
  }
  list(scope = null) {
    return Object.values(this.cards)
      .filter((c) => c.scope === scope || this.received(c, scope))
      .sort((a, b) => b.updated - a.updated)
      .map((c) => view(c));
  }
  card(id, scope, version) {
    const c = this.cards[id];
    if (!c || c.scope !== scope) throw new Error('这个灵感箱里没有这张卡片');
    if (version != null && c.version !== version) throw new Error('卡片刚刚更新，请打开最新版再确认');
    return c;
  }
  async locked(scope, fn) {
    if (this.busy.has(scope)) throw new Error('正在整理上一句话，请稍等再试');
    this.busy.add(scope);
    try {
      return await fn();
    } finally {
      this.busy.delete(scope);
    }
  }
  history(c, id = c.scope ? guides.PROJECT : guides.DISTRICT) {
    const all = Object.values(this.cards).filter((x) =>
      id === guides.PROJECT ? x.scope || (x.status === 'grown' && !this.cards['project-' + x.id]) : !x.scope,
    );
    const folder =
      id === guides.PROJECT
        ? this.s.folderFor?.(c.scope || c.result?.project) || c.scope || c.result?.project
        : '小区';
    const ledger = this.s.experts.seat(folder, c.id, id);
    if (!ledger) return;
    ledger.ideas = {
      total: all.length,
      grown: all.filter((c) => c.status === 'grown').length,
      archived: all.filter((c) => c.status === 'archived').length,
      open: all.filter((c) => ['open', 'planting'].includes(c.status)).length,
      outcomes: all.slice(-50).map((x) => ({ file: x.file, title: x.title, status: x.status })),
      researchProjects: all.filter((x) => x.status === 'grown' && x.research).length,
      corrections: all.flatMap((x) => x.corrections.map((t) => x.title + '：' + t)).slice(-30),
    };
    this.s.experts.save();
  }
  async sync(c, choose = false) {
    let root = this.s.vault(c.scope);
    if (!root && choose) root = await this.s.chooseVault?.();
    const experts = this.s.experts;
    c.sync = '已存在这台电脑。选一个笔记文件夹后会写成 Markdown 笔记（不需要装 Obsidian）。';
    if (root && fs.existsSync(root)) {
      doing.say('正在把' + (c.kind === 'project' ? '项目卡' : '灵感卡') + '存进笔记');
      try {
        if (!c.vault || c.vault === fs.realpathSync(root)) {
          const real = fs.realpathSync(root),
            apartment = experts.vault();
          const roots = [
            ...new Set([real, apartment && fs.existsSync(apartment) ? fs.realpathSync(apartment) : real]),
          ];
          if (await this.s.allowNotes(c.scope, roots, c)) {
            if (
              fs.realpathSync(root) !== real ||
              (apartment && fs.existsSync(apartment) && !roots.includes(fs.realpathSync(apartment)))
            )
              throw new Error('笔记库位置已经改变');
            writeNote(real, c, this.cards);
            c.vault = real;
            if (!apartment || fs.existsSync(apartment))
              experts.sync(roots.at(-1), [guides.DISTRICT, guides.PROJECT, guides.PLANNER]);
            c.sync = '已同步到 Obsidian';
          }
        } else c.sync = '卡片在原来的 Obsidian 库里，接回原库后可同步。';
      } catch (err) {
        c.sync = '卡片已保存在电脑。Obsidian 同步待重试。';
      }
    }
    this.save();
  }
  async turn({ text, scope = null, floor = null, ref = null, classify = false, strict = false, attachmentKey = null, inherited = false }) {
    if (typeof text !== 'string' || !(text = text.trim()) || text.length > 4000)
      throw new Error('请写一到四千字以内的想法');
    if (!ref && !attachmentKey && guide.casual(text)) return { reply: '好，需要时我们再接着聊。', links: [], choices: [] };
    const open = Object.values(this.cards)
      .filter((c) => c.scope === scope && c.status === 'open')
      .sort((a, b) => b.updated - a.updated);
    const fresh = strict ? guide.tentative(text) : guide.intent(text);
    const previous = ref ? this.card(ref.id, scope) : null;
    if (previous && previous.status !== 'open' && !fresh)
      throw new Error('这张卡已经交接或归档，请打开灵感箱选另一张');
    const close = fresh ? guide.related(text, open) : [];
    const exact = close.find(
      (c) => c.originals.includes(text) || guide.compactGoal(text) === guide.compactGoal(c.originals[0]),
    );
    let active = previous?.status === 'open'
      ? previous
      : fresh
        ? exact
        : guide.nextWords.test(text) || guide.delegated(text)
          ? open[0]
          : null;
    const communication = guides.conversationTaste(text);
    if (!active && !fresh && !classify && !communication) return null;
    return this.locked(scope, async () => {
      if (
        !attachmentKey && active?.status === 'open' &&
        active.originals.at(-1) === text &&
        (fresh || (ref?.id === active.id && ref.version === active.version - 1))
      ) {
        const card = view(active);
        return { reply: active.last, idea: true, card, seed: card.seed, links: [], choices: [] };
      }
      if (
        active &&
        (active.status !== 'open' || (previous === active && ref.version != null && active.version !== ref.version))
      )
        throw new Error('灵感卡有新进展，请重新打开再聊');
      const projects = await this.s.projects(scope),
        project = projects.find((p) => p.id === scope);
      if (attachmentKey && active?.attachmentKey && attachmentKey !== active.attachmentKey)
        attachmentKey = this.s.mergeReferences?.(active.attachmentKey,attachmentKey) || attachmentKey;
      const id = scope ? guides.PROJECT : guides.DISTRICT,
        experts = this.s.experts;
      const folder = scope && this.s.folderFor?.(scope);
      const projectLabel = folder ? experts.projectLabel(folder) : project?.name;
      if (communication && !attachmentKey) {
        experts.seat('小区', '沟通习惯', guides.DISTRICT);
        experts.rememberTaste(guides.DISTRICT, communication);
        if (!active && !fresh) {
          const vault = experts.vault();
          if (vault && fs.existsSync(vault)) {
            const real = fs.realpathSync(vault);
            if (
              (await this.s.allowNotes(scope, [real], { title: '两位总管共用的说话习惯' })) &&
              fs.realpathSync(vault) === real
            )
              experts.sync(real, [guides.DISTRICT]);
          }
          return { reply: '记住了，以后两位总管都会按这个习惯和你聊。', links: [], choices: [] };
        }
      }
      if (scope && (fresh || active) && !communication) {
        const pref = tastes.preference(text);
        if (pref?.persistent && /风格|配色|留白|克制|大胆|界面/.test(text)) {
          experts.seat(folder || scope, active?.id || '项目口味', guides.PROJECT);
          experts.rememberTaste(
            guides.PROJECT,
            '场合：' + tastes.scenario(active?.originals[0] || text) + ' · ' + pref.text + ' · 用于：' + projectLabel,
          );
        }
      }
      doing.say('正在翻看总管笔记');
      const standards = guides.guidance(experts, id, projectLabel);
      const shared = scope ? guides.guidance(experts, guides.DISTRICT, null, true).tastes : [];
      const corrections = Object.values(this.cards)
        .filter((c) => c.scope === scope)
        .sort((a, b) => a.updated - b.updated)
        .flatMap((c) => c.corrections)
        .slice(-3);
      const inputs = {
        text,
        card: active,
        guide: standards,
        shared,
        projects,
        corrections,
        otherCards: open.filter((c) => c !== active),
      };
      let model = null,
        by = null;
      const everyone = () => experts.ids().map((id) => experts.get(id));
      const projectCard = active?.kind === 'project';
      // Every new message is interpreted by AI, including short answers and seemingly complete cards.
      // Only an exact delivery retry above can reuse the previous answer without a model call.
      for (let attempt = 0; attempt < 2; attempt++) {
        doing.say(attempt ? '换个问法，再想一次' : active ? '正在把你的回答补进灵感卡' : '正在理解这个想法');
        const result = await this.s.model(
          guide.prompt({
            ...inputs,
            correction: attempt ? '上次的格式或问题数量不合适，请重写，只问当前最重要的一句。' : '',
          }),
          scope,
          // an answer that cannot be read goes on to the next coordinator at once (main.js model), not back to the same one
          (output) => guide.parse(output, !active),
          { attachmentKey: attachmentKey || active?.attachmentKey, light: Boolean(active), text, hasCard: Boolean(active), turns: active ? active.originals.length : 0 },
        );
        if (!result) break;
        model = guide.parse(result.output, !active);
        // Only a successfully parsed answer can update the card or carry a provider's name.
        if (model) { by = result.by; break; }
      }
      if ((attachmentKey || active?.attachmentKey) && !model) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
      if (!model) throw new Error('这次还没能理解完整，请重试；灵感卡没有改动');
      if (model.kind === 'route' && !scope) {
        const target = projects.find((p) => p.id === model.target || p.name === model.target);
        return {
          reply: model.reply,
          idea: true,
          by,
          links: [],
          choices: (target ? [target] : projects).map((p) => ({ project: p.id, name: p.name })),
        };
      }
      if ((!active || model.new === true) && model.kind !== 'idea')
        return { reply: model.reply, by, links: [], choices: [] };
      if (model.new === true && !inherited) active = null;
      if (!active && model.match) active = open.find((c) => c.id === model.match);
      // For uncertain matches keep the originals on separate linked cards. An exact repeat already selected its card.
      const key = active?.id || randomUUID();
      const c = active
        ? structuredClone(active)
        : {
            id: key,
            scope,
            floor,
            version: 0,
            status: 'open',
            title: noteName(guide.compactGoal(text)).slice(0, 32),
            originals: [],
            facts: {},
            guesses: {},
            sources: [],
            extra: {},
            corrections: [],
            related: [],
            missing: [],
            created: Date.now(),
            ...(projectCard ? {kind:'project', prepared:false} : {}),
          };
      if (attachmentKey) c.attachmentKey = attachmentKey;
      doing.say('正在整理' + (c.kind === 'project' ? '项目卡' : '灵感卡'));
      guide.apply(
        c,
        inherited ? '' : text,
        model,
        standards,
        projects,
        scope,
        everyone(),
      );
      c.file ||= noteName(c.title).slice(0, 38) + '-' + key + '.md';
      c.targetName = projects.find((p) => p.id === c.target)?.name || '';
      const peers = [...close.map((x) => x.id), ...(Array.isArray(model?.related) ? model.related : [])];
      c.related = [...new Set([...c.related, ...peers.filter((id) => id !== key && open.some((x) => x.id === id))])];
      c.version++;
      if (c.kind === 'project') c.prepared = true;
      c.updated = Date.now();
      this.cards[key] = c;
      this.save();
      this.history(c);
      await this.sync(c);
      const card = view(c, projects);
      if (c.kind === 'project') this.s.projectCard?.(card, inherited ? null : text);
      return { reply: c.last, idea: true, by, card, seed: card.seed, links: [], choices: [] };
    });
  }
  act(action, scope, ref, options = {}) {
    if (action === 'list') return this.list(scope);
    return this.locked(scope, async () => {
      const received = this.cards[ref?.id];
      if (action === 'read' && this.received(received, scope))
        return { ...view(received), readOnly: true, related: [] };
      const c = this.card(ref?.id, scope);
      if (action === 'read') {
        if (c.status === 'open') {
          const expert = guides.guidance(this.s.experts, scope ? guides.PROJECT : guides.DISTRICT, c.targetName);
          const current = guide.missing(c, expert.checks);
          if (current.join('\n') !== c.missing.join('\n')) {
            c.missing = current;
            c.version++;
            c.last = current.length ? '还有一件需要说清楚：' + current[0] + '。' : '现在可以交给项目总管了。';
            this.save();
          }
        }
        return view(c);
      }
      if (action === 'confirm' && c.status === 'grown' && ref.version === c.accepted) return c.result;
      this.card(ref.id, scope, ref.version);
      if (action === 'sync') {
        await this.sync(c, true);
        return view(c);
      }
      if (action === 'archive' && c.status === 'open' && Number.isInteger(ref.version)) {
        c.status = 'archived';
        c.version++;
        c.updated = Date.now();
        this.save();
        this.history(c);
        await this.sync(c);
        return view(c);
      }
      if (action !== 'confirm' || !Number.isInteger(ref.version) || !['open', 'planting'].includes(c.status))
        throw new Error('这张卡片目前不能交接');
      const expert = guides.guidance(this.s.experts, c.scope ? guides.PROJECT : guides.DISTRICT, c.targetName);
      if (c.kind === 'project' && !c.prepared) throw new Error('请先让项目总管整理项目卡');
      if (guide.missing(c, expert.checks).length) throw new Error('想法还缺几项，先聊清楚再开始');
      if (c.status === 'open') {
        c.accepted = c.version;
        c.status = 'planting';
        c.options = {
          repo:
            typeof options.repo === 'string' && /^[a-zA-Z0-9._-]{0,100}$/.test(options.repo) ? options.repo : null,
        };
        this.save();
      }
      const result = await this.s.plant(c, () => this.save());
      c.result = result;
      c.status = 'grown';
      if (c.kind === 'project') c.last = '项目卡已确认，接下来按这份卡片推进。';
      c.version++;
      c.updated = Date.now();
      this.save();
      this.history(c);
      if (!scope) this.history(c, guides.PROJECT);
      await this.sync(c);
      if (c.kind === 'project') this.s.projectCard?.(view(c));
      return result;
    });
  }
}
module.exports = { IdeaInbox, writeNote, view };
