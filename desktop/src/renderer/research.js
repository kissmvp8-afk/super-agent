// The page of one research request (docs/desktop-floors-research.md "研究层"): the experiment roadmap and its rounds. What waits for
// the user is on top, in one card (confirm the roadmap, agree to a paid run, pick the next round, a stuck step); below it the
// numbers of every round against the thresholds (one small chart per threshold), the curves of the last rounds laid over each
// other, and the rounds themselves, folded. Everything the AIs or the user wrote is shown with textContent only.
//
//   const view = ResearchView.mount(host, { api, nameOf(provider), onBack() })
//   view.open(request) ; view.refresh() ; view.output(chunk) ; view.close()
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const plainError = error => String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const num = n => (typeof n !== 'number' ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
  const op = o => (o === '<=' ? '≤' : '≥');
  const ago = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' 分钟' : Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分'; };

  function button(text, cls, onClick) { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', onClick); return b; }

  function mount(host, { api, nameOf = id => id, trouble = null, onBack = () => {}, peersOf = () => [], onPeer = () => {} }) {
    let request = null, item = null, v = null, error = '', openRounds = new Set(), turnSeals = null, expandedCharts = new Set(), shownCharts = null, logOpen = false, draft = null, addingMachine = false, busy = false;
    const root = el('div', 'rs');
    // 折页（2026-12-22）: the roadmap, one leaf per round, and 成绩 (numbers, curves, method). What is going on stands above the book.
    const top = el('div', 'rs-top'), folds = el('div', 'rs-book');
    const peers = el('div', 'rp');   // 同一层的几个方向（research-peers.js）：切换和对照图
    peers.hidden = true;
    const across = window.ResearchPeers.mount(peers, { onPick: onPeer });
    root.append(top, peers, folds);
    host.append(root);
    // 每轮的成绩单（round-card.js）：built once per change, so the training log's redraws leave its drawing alone; drawn in as its leaf opens
    const cards = new Map();
    const book = window.FoldBook.mount(folds, { onTurn: key => { if (key === 'marks') window.ResearchCharts.grow(book.page(key)); else window.RoundCard.play(cards.get(key)?.node); } });
    function keep(key, data, make) {
      const sig = JSON.stringify([request, data]), had = cards.get(key);
      if (had?.sig === sig) return had.node;
      const node = make();
      cards.set(key, { sig, node });
      if (book.open === key) window.RoundCard.play(node);
      return node;
    }

    async function act(fn) {
      if (busy) return;
      busy = true; error = '';
      try { const out = await fn(); if (out && out.request) v = out; } catch (e) { error = plainError(e); }
      busy = false;
      await refresh();
    }

    function status() {
      const line = el('div', 'rs-status');
      const r = v.rounds[v.rounds.length - 1];
      let words;
      if (v.status === 'done') words = '这一层做完了' + (v.best !== null ? '，最好的是第 ' + v.best + ' 轮' : '');
      else if (v.evidenceReview && !v.ask && v.status !== 'stopped') words = '正在补查会影响训练方向的资料：' + v.evidenceReview.questions[0].text;
      else if (v.running && !v.roadmap) words = (nameOf(v.who && v.who.maker) || 'AI') + ' 正在看你的训练项目，拟实验路线图……';
      else if (v.running && r) {
        words = '第 ' + r.n + ' 轮「' + r.title + '」· ' + (v.stepWords[r.step] || r.step);
        if (r.step === 'run' && r.run) words += (r.run.phase ? '（' + r.run.phase + '中）' : '') + ' · 在「' + r.run.machine + '」上已跑 ' + ago(Date.now() - r.run.startedAt)
          + (r.run.words ? ' · ' + r.run.words : '');
      } else if (v.running) words = '正在准备……';
      else if (v.ask) words = (v.ask.kind === 'stuck' && trouble ? '卡住了' : '等你：' + v.ask.words);
      else words = v.early?.waiting ? '等' + v.early.name + '定稿' : '停着';
      line.append(el('span', 'rs-dot-live' + (v.running ? ' on' : v.ask ? ' ask' : '')), el('span', '', words));
      if (v.running) line.append(button('停下', 'link', () => act(() => api.researchStop(request))));
      else if (v.status !== 'done' && !v.ask && (!v.evidenceReview || v.status === 'stopped')) {
        line.append(button('接着做', 'link', () => act(() => api.researchStart(request))));
        if (v.canEnd) line.append(endButton());
      }
      return line;
    }

    function machineForm() {
      const f = el('form', 'rs-machine-form');
      const row = (label, input) => { const l = el('label', 'rs-field'); l.append(el('span', '', label), input); return l; };
      const input = (name, placeholder, value = '') => { const i = el('input'); i.name = name; i.placeholder = placeholder; i.value = value; return i; };
      const kind = el('select'); kind.name = 'kind';
      for (const [k, t] of [['ssh', '用 SSH 连的电脑（自己的 Windows 显卡、租的云服务器，Tailscale 机器名也行）'], ['local', '就是这台电脑']]) { const o = el('option', '', t); o.value = k; kind.append(o); }
      const os = el('select'); os.name = 'os';
      for (const [k, t] of [['windows', 'Windows'], ['unix', 'Linux / macOS']]) { const o = el('option', '', t); o.value = k; os.append(o); }
      const paid = el('input'); paid.type = 'checkbox'; paid.name = 'paid';
      const paidRow = el('label', 'rs-check'); paidRow.append(paid, document.createTextNode(' 这台是租的，要花钱（每轮开跑前都先问你）'));
      const price = input('price', '每小时多少钱（元）'), cap = input('maxHours', '一轮最多跑几小时', '8');
      const money = el('div', 'rs-row'); money.append(row('价格', price), row('上限', cap)); money.hidden = true;
      const platform = el('select');
      for (const [id, label] of [['none','手动开关机'],['autodl','AutoDL Pro'],['runpod','RunPod'],['vastai','Vast.ai']]) {
        const option = el('option', '', label); option.value = id; platform.append(option);
      }
      const instance = input('instance', '已有实例的 ID');
      const token = input('cloudKey', '保存到系统钥匙串'); token.type = 'password'; token.autocomplete = 'new-password';
      const connection = el('div'); connection.hidden = true;
      connection.append(row('实例编号', instance), row('平台令牌', token));
      platform.onchange = () => { connection.hidden = platform.value === 'none'; token.value = ''; instance.value = ''; };
      money.append(row('自动启停', platform), connection);
      const early = el('input'); early.type = 'checkbox'; early.name = 'autoEarlyStop';
      const earlyRow = el('label', 'rs-check');
      earlyRow.append(early, document.createTextNode(' 训练明显跑崩了（出现 NaN、显存爆掉、成绩连续一分钟崩盘）就自动停下，省算力和钱'));
      paid.addEventListener('change', () => { money.hidden = !paid.checked; if (paid.checked) early.checked = true; });
      // A university / company cluster: jobs wait in a queue (Slurm) instead of starting at once.
      const slurm = el('input'); slurm.type = 'checkbox'; slurm.name = 'slurm';
      const slurmRow = el('label', 'rs-check');
      slurmRow.append(slurm, document.createTextNode(' 这是学校或单位的计算集群，任务要排队提交（Slurm，登录后能用 sbatch 命令的那种）'));
      const slurmPart = el('div'); slurmPart.hidden = true;
      const slurmRowA = el('div', 'rs-row'), slurmRowB = el('div', 'rs-row');
      slurmRowA.append(row('分区（不知道可空着）', input('slurmPartition', '比如 gpu')), row('显卡', input('slurmGpus', '比如 1 或 a100:1')));
      slurmRowB.append(row('最长运行时间', input('slurmTime', '比如 12:00:00 或 1-00:00')), row('计费账户（不知道可空着）', input('slurmAccount', '比如 lab-zhang')));
      slurmPart.append(slurmRowA, slurmRowB, el('p', 'note', '这些在集群的使用说明里都有，问管理员也行。排队时软件显示「排队中」，排上了才开始算时间。'));
      slurm.addEventListener('change', () => { slurmPart.hidden = !slurm.checked; if (slurm.checked) os.value = 'unix'; });
      const sshPart = el('div');
      sshPart.append(row('地址', input('host', '用户名@机器名，比如 me@gpu-pc')), row('系统', os), row('训练项目在那台电脑上的文件夹', input('folder', '比如 C:/Users/me/tita')), slurmRow, slurmPart);
      const localPart = el('div'); localPart.hidden = true;
      localPart.append(row('训练文件夹（空着就在软件的工作副本里跑）', input('localFolder', '完整路径，可不填')));
      const sshNote = el('p', 'note', '软件用你电脑上已经配好的 SSH 钥匙连。要输密码的服务器请到「设置 → 服务器」加，输一次就行。网页版终端（WebShell）不能自动操作，不支持。');
      // 就是这台电脑: nothing is rented and there is no SSH key, so neither question is asked (2026-12-11 实测).
      kind.addEventListener('change', () => {
        const ssh = kind.value === 'ssh';
        sshPart.hidden = !ssh; localPart.hidden = ssh; paidRow.hidden = !ssh; sshNote.hidden = !ssh;
        if (!ssh) { paid.checked = false; money.hidden = true; }
      });
      f.append(row('名字', input('name', '比如 家里的 Windows 显卡')), row('怎么连', kind), sshPart, localPart, paidRow, money, earlyRow, sshNote);
      const save = el('button', 'secondary small', '保存训练机'); save.type = 'submit';
      const cancel = button('取消', 'link', () => { addingMachine = false; render(); });
      const bar = el('div', 'rs-actions'); bar.append(save, cancel);
      f.append(bar);
      f.addEventListener('submit', async e => {
        e.preventDefault();
        const g = n => f.elements[n].value;
        try {
          const cloud = kind.value === 'ssh' && paid.checked && platform.value !== 'none';
          if (cloud && (slurm.checked || !token.value.trim())) throw Error('请关闭 Slurm 并填写平台令牌');
          const m = await api.saveMachine({ name: g('name'), kind: kind.value, host: g('host'), os: os.value, folder: kind.value === 'ssh' ? g('folder') : g('localFolder'),
            ...(cloud ? { platform: platform.value, instance: instance.value.trim() } : {}),
            paid: paid.checked, price: g('price'), maxHours: g('maxHours'), autoEarlyStop: early.checked,
            ...(kind.value === 'ssh' && slurm.checked ? { platform: 'slurm', slurm: { partition: g('slurmPartition'), gpus: g('slurmGpus'), time: g('slurmTime'), account: g('slurmAccount') } } : {}) });
          if (cloud) {
            const saving = api.setMachineToken({ machine: m.id, token: token.value.trim() });
            token.value = '';
            if (!(await saving).saved) throw Error('已添加机器，未保存令牌');
          }
          draft.machine = m.id; addingMachine = false; error = '';
          v = await api.researchView(request);
        } catch (err) { error = plainError(err); }
        render();
      });
      return f;
    }

    function protocolInput(plugin, values) {
      const input = { type: plugin.id };
      for (const field of plugin.uiFields) {
        const value = (values[field.key] || '').trim();
        if (field.kind === 'list') input[field.key] = value.split(/[,，]/).map(v => v.trim()).filter(Boolean);
        else if (field.kind === 'integer') input[field.key] = value ? Number(value) : null;
        else if (field.kind === 'windows') {
          const windows = input[field.target] ||= [];
          for (const range of value.split(/[,，]/)) {
            const m = range.trim().match(/^(\d+)\s*-\s*(\d+)(?:\s*=\s*(-?\d+(?:\.\d+)?))?$/);
            if (!m) throw Error('请核对窗口起止步号和跟踪目标速度');
            windows.push({ kind: field.key, from: Number(m[1]), to: Number(m[2]), ...(m[3] ? { target: Number(m[3]) } : {}) });
          }
        } else input[field.key] = value;
      }
      return input;
    }
    let designForm = {}, supplyDraft = { note: '', files: [] };
    function supplyBox({ placeholder, submitLabel, submitCls = 'secondary small', compact = false, onSend }) {
      const box = el('div', 'material-supply');
      const ta = el('textarea');
      ta.rows = compact ? 1 : 2;
      ta.maxLength = 2000;
      ta.value = supplyDraft.note;
      ta.placeholder = placeholder;
      ta.setAttribute('aria-label', '补充资料或说明');
      const filesRow = el('div', 'material-files');
      const go = button(submitLabel, submitCls + ' material-send', async () => {
        const note = supplyDraft.note.trim();
        const files = [...supplyDraft.files];
        if (!note && !files.length) return;
        const sent = await onSend({ note, files });
        if (sent !== false) supplyDraft = { note: '', files: [] };
      });
      const syncSubmit = () => {
        go.disabled = busy || (!supplyDraft.note.trim() && !supplyDraft.files.length);
      };
      const drawChips = () => {
        filesRow.replaceChildren(...supplyDraft.files.map((rel, idx) => {
          const chip = el('span', 'material-chip', rel);
          const del = button('', 'chip-x', () => { supplyDraft.files.splice(idx, 1); drawChips(); syncSubmit(); });
          del.append(window.Icon ? window.Icon('x') : '×');
          del.setAttribute('aria-label', '移除 ' + rel);
          chip.append(del);
          return chip;
        }));
      };
      drawChips();
      ta.addEventListener('input', () => { supplyDraft.note = ta.value; syncSubmit(); });
      if (compact) ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go.click(); } });
      const bar = el('div', 'rs-actions');
      if (api.importFloorMaterial) {
        const pick = button(compact ? '' : '导入本地资料（PDF/文档/数据）', compact ? 'material-pick' : 'link', async () => {
          try {
            const res = await api.importFloorMaterial();
            if (res?.note) window.Isle.say(document.getElementById('isle'), res.note);
            if (res && !res.canceled && res.relPath && !supplyDraft.files.includes(res.relPath)) {
              supplyDraft.files.push(res.relPath);
              drawChips();
              syncSubmit();
            }
          } catch (e) { error = plainError(e); render(); }
        });
        if (compact) { pick.append(window.Icon ? window.Icon('plus') : '+'); pick.title = '导入本地资料（PDF/文档/数据）'; pick.setAttribute('aria-label', pick.title); }
        bar.append(pick);
      }
      syncSubmit();
      bar.append(go);
      box.append(ta, filesRow, bar);
      return box;
    }

    // Words said to the roadmap that change the draft on the page (nothing runs until 「开跑」). true = handled.
    function roadmapWords(note) {
      const words = String(note || '').trim();
      if (!words || words.length > 40 || !draft) return false;
      const find = text => draft.thresholds.find(t => t.label && (text.includes(t.label) || t.label.includes(text.trim()))) || (draft.thresholds.length === 1 ? draft.thresholds[0] : null);
      if (/(?:加|添加|新增|再加|接)(?:一台|个)?(?:新的)?训练机|(?:租|用)(?:一台)?(?:新)?机器/.test(words)) { addingMachine = true; draft.route.station = 'machine'; render(); return true; }
      if (/导出.{0,6}进展/.test(words)) { exportBrief(); return true; }
      const drop = /^(?:去掉|删掉|删除|不要)(.+?)(?:那条|这条|门槛)?[。！!]?$/.exec(words);
      if (drop && draft.thresholds.length > 1) {
        const t = find(drop[1]);
        if (t) { draft.thresholds.splice(draft.thresholds.indexOf(t), 1); draft.route.station = 'gate'; render(); return true; }
      }
      const set = /^(.*?)(?:门槛|目标)?(?:改成|改为|设成|设为|定成|调到|要)\s*(不超过|不低于|小于|大于|低于|高于|至少|最多)?\s*(-?\d+(?:\.\d+)?)/.exec(words);
      if (set) {
        const t = find(set[1] || '');
        if (t) {
          t.target = set[3];
          if (set[2]) t.op = /不低于|大于|高于|至少/.test(set[2]) ? '>=' : '<=';
          draft.route.station = 'gate'; render(); return true;
        }
      }
      return false;
    }
    async function exportBrief() {
      try { await api.floorDocument(request, 'export-brief'); error = ''; }
      catch (e) { error = plainError(e); render(); }
    }

    // 开跑前那一页（2026-12-25，用户选「一条路线」）：路线画成图（research-route.js），每样设置放进它那一站；要用户答的那一站亮着，其余 AI 先填好。
    function roadmapCard() {
      const rm = v.roadmap;
      if (!draft) draft = { collection: rm.collection || null, instrument: rm.instrument || '', thresholds: rm.thresholds.map(t => ({ ...t })), train: rm.train, eval: rm.eval, machine: v.machine || (v.machines[0] && v.machines[0].id) || null, autoRounds: v.autoRounds, targetSeeds: rm.targetSeeds || null, route: {} };
      const card = el('section', 'card rs-ask rs-route'), manual = draft.collection === 'manual', pro = Boolean(rm.professional);
      if (v.ask?.relay) card.append(el('p', 'rr-q', v.ask.relay));
      const stop = question => { const box = el('div'); if (question) box.append(el('p', 'rr-q', question)); return box; };
      const data = stop(), base = stop('第一轮照原样跑，后面都和它比'), again = stop(), gate = stop('做到什么程度算成'), seed = stop('达标后换随机种子再跑，看看是不是碰巧'), versus = stop('达标以后和谁比'), where = stop('在哪台电脑上训练');
      const machine = () => v.machines.find(m => m.id === draft.machine);
      // 没动过就照默认：自己的机器凑满 3 个种子，租的机器不自动加钱（research.js confirm 里是同一条）
      const seeds = () => draft.targetSeeds || (!draft.optimization && !rm.optimization && machine() && !machine().paid && !v.rounds.length ? 3 : 1);
      const hasCommands = () => Boolean(String(draft.train || '').trim() && String(draft.eval || '').trim());
      const comparing = () => Boolean(rm.optimization && draft.optimization !== null && !manual);

      // 数据：从哪来、要不要批件（research-design.js ethics），再是线下采集和别人的资产
      const sendEthics = async input => {   // 「改用公开数据集」 draws the roadmap again: what was typed on this one goes with it
        draft.route.station = null;
        await act(() => api.researchEthics(request, input));
        if (error) return;
        if (input.how === 'public') { draft = null; render(); }
      };
      if (v.ethics && window.ResearchDesign?.ethics) {
        const asked = window.ResearchDesign.ethics(data, { view: v.ethics, draft, busy, send: sendEthics });
        if (error) asked.append(el('p', 'error rs-ethics-error', error));
      }
      // 正在问的时候只看见这一题，不常用的收成一行
      const more = v.ethics && !manual ? el('details', 'rs-cmds rr-more') : data;
      if (more !== data) { more.append(el('summary', '', '线下采集、用了别人的资产')); more.open = Boolean(draft.moreData); more.addEventListener('toggle', () => { if (more.isConnected) draft.moreData = more.open; }); }
      window.ResearchDesign?.compliance(more, draft, rm.compliance, rm.ethicsScreen, { asking: Boolean(v.ethics), reopen: () => sendEthics({ how: 'reopen' }) });
      // Questionnaires, wet labs and hand measurements: no commands or machine; each round waits for a batch of data entered below.
      const sourceRow = el('label', 'rs-auto rs-collection');
      const sourceBox = el('input'); sourceBox.type = 'checkbox'; sourceBox.checked = manual;
      sourceBox.addEventListener('change', () => { draft.collection = sourceBox.checked ? 'manual' : null; render(); });
      sourceRow.append(sourceBox, document.createTextNode(' 数据靠线下采集（问卷、湿实验、人工测量），每轮由我录入实测，不用训练机'));
      more.append(sourceRow);
      if (more !== data) data.append(more);
      if (manual) {
        const l = el('label', 'rs-field'), ta = el('textarea');
        ta.rows = 3; ta.maxLength = 400; ta.value = draft.instrument; ta.placeholder = '每轮采什么、怎么采、一份样本是什么，例如：每位受试者填一份满意度问卷（1～5 分）';
        ta.addEventListener('input', () => { draft.instrument = ta.value; });
        l.append(el('span', '', '采集方式'), ta);
        data.append(l);
      }

      // 基线：训练和评估命令、接着哪个权重跑、AI 的说明
      if (rm.notes) base.append(el('p', 'rs-notes', (nameOf(rm.by) || 'AI') + '：' + rm.notes));
      if (rm.professional) {
        draft.professional ||= Object.fromEntries(Object.entries(rm.professional).map(([k, row]) => [k, row.text]));
        for (const [key, label] of Object.entries(window.ProfessionalView.fields)) {
          const field = el('label', 'rs-field'), input = el('textarea');
          input.value = draft.professional[key]; input.maxLength = 20000;
          input.oninput = () => { draft.professional[key] = input.value; };
          field.append(document.createTextNode(label + ' · ' + window.ProfessionalView.label(rm.professional[key].source, false)), input);
          base.append(field);
        }
      }
      if (v.resume) {
        const choice = el('label', 'rs-check'),
          check = el('input');
        check.type = 'checkbox';
        check.checked = draft.reproduce === true;
        check.onchange = () => (draft.reproduce = check.checked);
        choice.append(check, document.createTextNode(' 这一次我要复现已有实验，使用我填写的训练命令'));
        base.append(choice);
        const paths = el('details', 'rs-cmds');
        paths.append(el('summary', '', '训练机上的文件位置不同'));
        draft.remoteResume ||= {};
        for (const [key, name] of [
          ['checkpoint', '训练机上的权重'],
          ['config', '训练机上的配置'],
        ]) {
          const l = el('label', 'rs-field'),
            i = el('input');
          i.value = draft.remoteResume[key] || '';
          i.placeholder = v.resume[key] || '';
          i.oninput = () => (draft.remoteResume[key] = i.value);
          l.append(el('span', '', name), i);
          paths.append(l);
        }
        base.append(paths);
      }
      const cmds = el('details', 'rs-cmds');
      // Always there to look at (2026-12-11 实测: with both commands filled in, the roadmap showed neither); opened when one is missing.
      const hasBoth = hasCommands();
      cmds.hidden = manual;
      cmds.append(el('summary', '', hasBoth || pro ? '训练和评估命令（之后每轮照这两条原样跑，AI 改不了）' : '还缺训练或评估的命令，补上才能开跑'));
      if (!hasBoth && !manual) cmds.open = true;
      for (const [k, label] of [['train', '训练'], ['eval', '评估']]) {
        const l = el('label', 'rs-field'); const ta = el('textarea', 'mono'); ta.rows = 2; ta.value = draft[k];
        ta.addEventListener('input', () => { draft[k] = ta.value; });
        l.append(el('span', '', label), ta); cmds.append(l);
      }
      base.append(cmds);

      // 改进：没达标时自己连着改几轮
      if (manual) again.append(el('p', 'rr-q', '每一轮采完数据，由你录进来'));
      else if (machine()?.paid) again.append(el('p', 'rr-q', '这台是租的，每一轮开跑前都先问你'), el('p', 'note', '嫌麻烦的话，第一次问你时可以批一个总预算，后面就不用一轮一轮点'));
      else {
        const words = () => (Number(draft.autoRounds) ? '最多 ' + draft.autoRounds + ' 轮，在自己的机器上跑，不另花钱' : '跑完一轮就来问你');
        const dial = el('div', 'rs-auto rr-dial'), note = el('span', 'note', words());
        dial.append(window.ResearchRoute.beads({ max: 10, value: draft.autoRounds, label: '没达标时自动连跑几轮', onChange: n => { draft.autoRounds = n; note.textContent = words(); } }), note);
        again.append(el('p', 'rr-q', '没达标时，AI 自己连着改几轮再来问你？'), dial);
      }
      if (rm.optimization && !manual) {
        const o = rm.optimization;
        const toggle = el('input'); toggle.type = 'checkbox'; toggle.checked = draft.optimization !== null; toggle.disabled = !draft.thresholds.length;
        toggle.onchange = () => { draft.optimization = toggle.checked ? o : null; render(); };
        const line = el('label', 'rs-auto');
        line.append(toggle, document.createTextNode(' 在同样的训练量下比较 ' + o.rounds + ' 个方案（含基线），选 ' +
          o.key + (o.direction === 'min' ? ' 最低' : ' 最高') + ' 的。每次 ' + o.budgetKey + ' = ' + o.budget +
          (o.pilotBudget ? '，初筛减到 ' + o.pilotBudget : '') + '，先用同一种子初筛，再用独立种子确认。' + (draft.thresholds.length ? '取消勾选可改为达标即停。' : '')));
        again.append(line);
      }

      // 达标：门槛、要证明什么、怎么量
      // (2026-12-01) plain words for everyone; the metric's code name only in 专业模式
      const table = el('div', 'rs-thresholds');
      draft.thresholds.forEach((t, i) => {
        const row = el('div', 'rs-th' + (pro ? '' : ' plain'));
        const label = el('input', 'rs-th-label'); label.value = t.label; label.setAttribute('aria-label', '指标名称');
        label.addEventListener('input', () => { t.label = label.value; });
        const sel = el('select'); for (const o of ['<=', '>=']) { const x = el('option', '', o === '<=' ? '不超过' : '不低于'); x.value = o; x.selected = t.op === o; sel.append(x); }
        sel.addEventListener('change', () => { t.op = sel.value; });
        const target = el('input', 'rs-th-num'); target.value = String(t.target); target.inputMode = 'decimal'; target.setAttribute('aria-label', '门槛数字');
        target.addEventListener('input', () => { t.target = target.value; });
        const unit = el('span', 'rs-th-unit', t.unit || '');
        row.append(label, ...(pro ? [el('code', 'rs-key-name', t.key)] : []), sel, target, unit, el('span'));   // 去掉一条: say it below
        table.append(row);
      });
      gate.append(table);
      // The claim written down before the first run, and which parts of the method an ablation would switch off.
      draft.hypothesis ||= { claim: rm.hypothesis?.claim || '', falsification: rm.hypothesis?.falsification || '' };
      draft.components ??= (rm.components || []).join('，');
      const hyp = el('details', 'rs-hypothesis');
      hyp.open = Boolean(rm.hypothesis);
      hyp.append(el('summary', '', '这次要验证的假设（写论文时用来判断结论站不站得住）'));
      for (const [key, label, hint] of [['claim', '主张', '例如：加入温度自适应后刹车距离会变短'], ['falsification', '什么结果说明主张错了', '例如：三个种子平均刹车距离没有比第 0 轮短']]) {
        const l = el('label', 'rs-field'), i = el('input');
        i.value = draft.hypothesis[key]; i.placeholder = hint; i.maxLength = 300;
        i.oninput = () => { draft.hypothesis[key] = i.value; };
        l.append(el('span', '', label), i); hyp.append(l);
      }
      hyp.open = false;
      gate.append(hyp);
      const protocols = draft.collection === 'manual' ? [] : v.availableProtocols || [];
      const savedFields = draft.protocolFields ||= {};
      for (const plugin of protocols) {
        const opts = el('details'), toggle = el('input'), label = el('label');
        toggle.type = 'checkbox';
        toggle.checked = draft.protocolId === plugin.id;
        toggle.onchange = () => { draft.protocolId = toggle.checked ? plugin.id : null; render(); };
        label.append(toggle, document.createTextNode('启用' + plugin.label));
        opts.open = toggle.checked;
        opts.append(el('summary', '', plugin.label), label);
        if (plugin.description) opts.append(el('p', 'note', plugin.description));
        const values = savedFields[plugin.id] ||= {};
        // The roadmap's own groups fill 「计划要测哪些组」, so the person checks names instead of inventing them.
        if (plugin.id === 'groups' && values.groups == null && rm.groups?.length) values.groups = rm.groups.join(', ');
        for (const field of plugin.uiFields) {
          const row = el('label', 'rs-field'), input = el(field.choices ? 'select' : 'input');
          if (field.choices) {
            input.add(new Option('未注明', ''));
            for (const [key, label] of field.choices) input.add(new Option(label, key));
          } else input.placeholder = field.hint || '';
          input.value = values[field.key] || '';
          input.oninput = () => { values[field.key] = input.value; };
          row.append(el('span', '', field.label), input); opts.append(row);
        }
        gate.append(opts);
      }

      // 复现：换种子
      if (!manual) {
        const seedRow = el('label', 'rs-auto'), seedBox = el('input');
        seedBox.type = 'checkbox'; seedBox.checked = seeds() >= 2;
        seedBox.addEventListener('change', () => { draft.targetSeeds = seedBox.checked ? 3 : 1; draft.seedList = seedBox.checked ? '0, 1, 2' : ''; render(); });
        seedRow.append(seedBox, document.createTextNode(' 凑满 ' + Math.max(3, seeds()) + ' 次取平均' + (machine()?.paid ? '，租的机器要另花钱，跑之前先问你' : '，训练时间会变长')));
        seed.append(seedRow);
        if (draft.targetSeeds >= 2) {
          const label = el('label', 'rs-field'), input = el('input');
          input.value = draft.seedList ?? (rm.replicationSeeds || [0, 1, 2]).join(', ');
          draft.seedList = input.value;
          input.oninput = () => { draft.seedList = input.value; };
          label.append(el('span', '', '预先指定的训练种子'), input); seed.append(label);
        }
      }

      // 同场比：已发表的方法、逐块去掉
      // Published methods to run on the same data once the thresholds pass (research-ablation.js); unticking one leaves it out.
      if (rm.comparators?.length && draft.collection !== 'manual') {
        draft.comparators ||= rm.comparators.map(c => c.name);
        const box = el('div', 'rs-versus');
        box.append(el('span', '', '已发表的方法，用同样的数据、训练量和种子'));
        for (const c of rm.comparators) {
          const row = el('label', 'rs-check'), tick = el('input'); tick.type = 'checkbox'; tick.checked = draft.comparators.includes(c.name);
          tick.addEventListener('change', () => { draft.comparators = tick.checked ? [...draft.comparators, c.name] : draft.comparators.filter(n => n !== c.name); });
          row.append(tick, document.createTextNode(' ' + c.name + (c.why ? ' · ' + c.why : '')));
          if (c.link) row.title = c.link;
          box.append(row);
        }
        versus.append(box);
      }
      const compField = el('label', 'rs-field'), compInput = el('input');
      compInput.value = draft.components; compInput.placeholder = '方法里能单独去掉的部分，用逗号分开，例如：温度自适应, 经验回放';
      compInput.oninput = () => { draft.components = compInput.value; };
      compField.append(el('span', '', '关键组成部分（达标后逐个去掉，看各起多大作用）'), compInput);
      versus.append(compField);

      // 训练机
      const machines = el('div', 'rs-machines');
      for (const m of v.machines) {
        const b = el('button', 'rs-machine' + (draft.machine === m.id ? ' on' : ''));
        b.type = 'button';
        b.append(el('b', '', m.name), el('span', 'muted', m.kind === 'local' ? (m.folder || '本机') : m.host + (m.paid ? ' · 租的' + (m.price !== null && m.price !== undefined ? ' · ¥' + m.price + '/小时' : '') : '')));
        b.addEventListener('click', () => { draft.machine = m.id; draft.route.station = 'machine'; render(); });
        machines.append(b);
      }
      if (!addingMachine) machines.append(button('加一台训练机', v.machines.length ? 'link' : 'secondary small', () => { addingMachine = true; draft.route.station = 'machine'; render(); }));
      where.append(machines);
      if (addingMachine && !manual) where.append(machineForm());

      const missing = () => (v.ethics ? 'data' : manual ? null : !draft.machine ? 'machine' : !hasCommands() ? 'base' : null);
      const versusCount = () => (draft.comparators || []).length, parts = () => String(draft.components || '').split(/[,，、]/).filter(x => x.trim()).length;
      const held = rm.compliance?.ethics?.isFormalApproval && rm.compliance.ethics.approvalNumber;
      const route = window.ResearchRoute.build({
        claim: draft.hypothesis.claim ? '要证明：' + draft.hypothesis.claim : rm.goal || v.goal, state: draft.route,
        goal: draft.hypothesis.claim && rm.goal && rm.goal !== v.goal ? rm.goal : '',
        numbers: () => draft.thresholds.map(t => ({ sign: op(t.op), value: String(t.target), unit: t.unit || '', label: t.label })),
        stops: () => [
          { key: 'data', name: '数据', words: v.ethics ? (v.ethics.step === 'judging' ? 'AI 在判断' : '等你选') : manual ? '你来录入' : held ? '有伦理批件' : '不用批件', need: Boolean(v.ethics) },
          { key: 'base', name: '基线', words: manual || hasCommands() ? '先跑一次' : '缺命令', need: !manual && !hasCommands() },
          { key: 'loop', name: '改进', words: comparing() ? '比较 ' + rm.optimization.rounds + ' 个方案' : 'AI 换方案' },
          { key: 'gate', name: '达标', words: !draft.thresholds.length ? '选最好的' : draft.thresholds.length === 1 ? '过这一条' : draft.thresholds.length + ' 条都过' },
          ...(manual ? [] : [
            { key: 'seed', name: '复现', words: seeds() >= 2 ? '凑满 ' + seeds() + ' 次' : '不复现', off: seeds() < 2 },
            { key: 'versus', name: '同场比', words: versusCount() ? versusCount() + ' 个已发表方法' : parts() ? '逐块去掉' : '没有可比的', off: !versusCount() && !parts() }]),
        ],
        loop: () => (manual ? '没达标，再采一轮' : machine()?.paid ? '没达标，每轮先问你' : Number(draft.autoRounds) ? '没达标，最多连跑 ' + draft.autoRounds + ' 轮' : '没达标就问你'),
        ground: () => (manual ? null : machine() ? { name: machine().name } : { name: v.machines.length ? '还没选训练机' : '还没有训练机', need: true }),
        panels: { data, base, loop: again, gate, ...(manual ? {} : { seed, versus, machine: where }) },
        pick: missing,
      });

      const go = el('button', 'primary');
      go.type = 'button';
      // A grey button says why (3rd CartPole run: no training machine set, the button went grey without a word).
      const settle = () => {
        const lacks = missing();
        go.disabled = busy || Boolean(lacks);
        go.textContent = lacks === 'data' ? (v.ethics.step === 'judging' ? 'AI 在判断要不要批件' : '答完这一题就能开跑') : lacks === 'machine' ? (v.machines.length ? '选一台训练机就能开跑' : '加一台训练机就能开跑')
          : lacks === 'base' ? '补上命令就能开跑' : manual ? '开始录入实测' : '开跑';
      };
      settle();
      go.addEventListener('click', () => act(() => api.researchConfirm(request, manual ? { ...window.ResearchDesign?.complianceValue(draft), collection: 'manual', instrument: draft.instrument,
        thresholds: draft.thresholds, professional: draft.professional, hypothesis: draft.hypothesis, components: String(draft.components || '').split(/[,，、]/) }
        : { ...window.ResearchDesign?.complianceValue(draft), ...(rm.collection ? { collection: null } : {}), ...(draft.comparators ? { comparators: draft.comparators } : {}), thresholds: draft.thresholds, train: draft.train, eval: draft.eval,
        ...(draft.optimization === null ? { optimization: null } : {}), machine: draft.machine, autoRounds: Number(draft.autoRounds), ...(draft.targetSeeds || seeds() < 2 ? { targetSeeds: Number(draft.targetSeeds) || 1 } : {}),
        ...(draft.seedList ? { seeds: draft.seedList.split(/[,，]/).map(s => s.trim() ? Number(s) : null) } : {}), professional: draft.professional, reproduce:draft.reproduce===true, remoteResume:draft.remoteResume,
        hypothesis: draft.hypothesis, components: String(draft.components || '').split(/[,，、]/),
        ...(draft.protocolId ? { protocol: protocolInput(protocols.find(p => p.id === draft.protocolId), savedFields[draft.protocolId]) } : {}) })));
      for (const kind of ['input', 'change']) route.node.addEventListener(kind, () => { route.paint(); settle(); });
      const foot = el('div', 'rs-foot');
      // (2026-12-02) the roadmap's one talk box: 「刹车距离改成 0.4」「去掉能耗那条」「加一台训练机」「导出进展页」 are done here
      // at once (roadmapWords); anything else is background for the AI and the roadmap is drafted again with it.
      if (!v.confirmed) foot.append(supplyBox({
        compact: true, submitLabel: '发送', placeholder: '想改什么，说一句',
        onSend: async payload => {
          if (!payload.files.length && roadmapWords(payload.note)) { supplyDraft = { note: '', files: [] }; render(); return true; }
          await act(() => api.researchRetry(request, { ...payload, regenRoadmap: true })); draft = null;
        },
      }));
      foot.append(go);
      card.append(el('div', 'tag', '实验路线图 · 等你确认'), route.node, foot);
      return card;
    }

    const planningNow = () => v.ask?.kind === 'roadmap' && Boolean(v.roadmap);
    function endButton() {
      return button('够了，这一层到这里为止', 'link', () => act(() => api.researchEnd(request)));
    }

    function chooseCard(r) {
      const card = el('section', 'card rs-ask');
      card.append(el('div', 'tag', '等你选下一轮'));   // why it stopped is said above the book
      const c = r.conclusion;
      if (c) {
        const opts = el('div', 'rs-options');
        c.options.forEach((o, i) => {
          if (o.stop && v.early) return;
          const b = el('button', 'rs-option' + (i === c.recommended ? ' rec' : ''));
          b.type = 'button';
          b.append(el('b', '', o.title + (i === c.recommended ? '（推荐）' : '')), el('span', '', o.what));
          if (o.stop) b.append(el('span', 'muted', '选这个就结束这一层，把现有结果交给下一层'));
          // "Stop here" ends the floor; it never starts another round.
          b.addEventListener('click', () => act(() => o.stop ? api.researchEnd(request) : api.researchChoose(request, i)));
          opts.append(b);
        });
        card.append(opts);
      }
      const own = el('form', 'rs-own');
      const ta = el('textarea'); ta.rows = 2; ta.placeholder = '或者写下你想试的……';
      const send = el('button', 'secondary small', '按我说的试'); send.type = 'submit';
      own.append(ta, send);
      own.addEventListener('submit', e => { e.preventDefault(); if (ta.value.trim()) act(() => api.researchChoose(request, { title: '你的方案', what: ta.value })); });
      card.append(own); if (!v.early) card.append(endButton());
      return card;
    }

    // One batch of measurements for the round that waits for it: numbers typed per metric, or a CSV/TSV table (chosen or pasted).
    let collect = null;
    function collectCard(r) {
      const rm = v.roadmap;
      if (!collect || collect.round !== r.n) {
        const guess = /问卷|量表|访谈|受试者|被试/.test(rm.instrument || '') ? 'survey' : /湿实验|样品|试剂|细胞|培养|滴定|PCR/i.test(rm.instrument || '') ? 'wetlab' : 'manual';
        collect = { round: r.n, kind: guess, values: {}, text: '', file: null, note: '' };
      }
      const card = el('section', 'card rs-ask rs-collect');
      card.append(el('div', 'tag', '等你录入实测'), el('p', '', v.ask.words));
      const kind = el('select'); kind.setAttribute('aria-label', '数据类型');
      for (const [k, t] of Object.entries(v.recordKinds || { survey: '问卷', wetlab: '湿实验', manual: '人工测量', field: '现场观测' })) kind.add(new Option(t, k, false, collect.kind === k));
      kind.addEventListener('change', () => { collect.kind = kind.value; });
      const kindRow = el('label', 'rs-field'); kindRow.append(el('span', '', '这批数据是'), kind); card.append(kindRow);
      const typed = el('div', 'rs-collect-values');
      typed.hidden = Boolean(collect.text);
      for (const t of rm.thresholds) {
        const l = el('label', 'rs-field'), ta = el('textarea');
        ta.rows = 2; ta.value = collect.values[t.key] || ''; ta.placeholder = '每份样本一个数，用逗号、空格或换行分开（门槛 ' + op(t.op) + ' ' + t.target + (t.unit || '') + '）';
        ta.dataset.key = t.key;
        ta.addEventListener('input', () => { collect.values[t.key] = ta.value; });
        l.append(el('span', '', t.label + (t.unit ? '（' + t.unit + '）' : '')), ta); typed.append(l);
      }
      card.append(typed);
      const table = el('details', 'rs-cmds');
      table.open = Boolean(collect.text);
      table.append(el('summary', '', '或者导入整张表格（CSV / TSV，Excel 里「另存为 CSV」）'));
      table.append(el('p', 'note', '第一行是表头：指标列写指标名（' + rm.thresholds.map(t => t.label).join('、') + '）或英文 key；'
        + '可加「编号」列（同一编号的多次测量合成一个样本）和「组别」列（两组编号不重叠时自动比较差异）。空格、NA 当作缺失。'));
      const file = el('input'); file.type = 'file'; file.accept = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain';
      file.setAttribute('aria-label', '选择实测表格');
      file.addEventListener('change', async () => {
        const f = file.files && file.files[0];
        if (!f) return;
        if (f.size > 2 * 1024 * 1024) { error = '表格太大了，一次最多 2 MB'; render(); return; }
        collect.text = await f.text(); collect.file = f.name; render();
      });
      const paste = el('textarea', 'mono'); paste.rows = 5; paste.value = collect.text; paste.placeholder = '编号,组别,满意度\nP01,对照,3.8\nP02,干预,4.4';
      paste.setAttribute('aria-label', '粘贴实测表格');
      paste.addEventListener('input', () => { collect.text = paste.value; collect.file = null; typed.hidden = Boolean(paste.value.trim()); });
      table.append(file, paste);
      if (collect.file) table.append(el('p', 'muted', '已选：' + collect.file));
      card.append(table);
      const note = el('input'); note.maxLength = 400; note.value = collect.note; note.placeholder = '可选：这批怎么采的、有什么特殊情况（会写进实测记录）';
      note.addEventListener('input', () => { collect.note = note.value; });
      const noteRow = el('label', 'rs-field'); noteRow.append(el('span', '', '备注'), note); card.append(noteRow);
      const go = el('button', 'primary', '录入这批实测'); go.type = 'button'; go.disabled = busy;
      go.addEventListener('click', () => act(async () => {
        const out = await api.researchRecord(request, collect.text.trim() ? { text: collect.text, kind: collect.kind, note: collect.note, file: collect.file }
          : { values: collect.values, kind: collect.kind, note: collect.note });
        collect = null;
        return out;
      }));
      const bar = el('div', 'rs-actions'); bar.append(go); if (!v.early) bar.append(endButton());
      card.append(bar);
      return card;
    }

    function askCard() {
      const r = v.rounds[v.rounds.length - 1];
      if (v.ask.kind === 'roadmap' && v.roadmap) return roadmapCard();
      if (v.ask.kind === 'choose' && r) return chooseCard(r);
      if (v.ask.kind === 'collect' && r) return collectCard(r);
      const supply = () => supplyBox({
        placeholder: '如果因为缺资料、数据集路径、依赖说明或文献而卡住，可直接补在这里或导入文件……',
        submitLabel: '带着补充再试',
        onSend: payload => act(() => api.researchRetry(request, payload)),
      });
      // 断在哪的图、一句话、一个按钮（trouble-figure.js）；补充资料、到此为止、原始信息在「···」里
      if (v.ask.kind === 'stuck' && trouble) return trouble(v.ask.words, { request, always: true, retry: () => act(() => api.researchRetry(request)),
        more: [supply(), ...(v.canEnd ? [endButton()] : [])] });
      const card = el('section', 'card rs-ask' + (v.ask.kind === 'stuck' ? ' stuck' : ''));
      card.append(el('div', 'tag', v.ask.kind === 'paid' ? '要花钱，先问你' : '卡住了'), el('p', '', v.ask.words));
      const bar = el('div', 'rs-actions');
      if (v.ask.kind === 'paid') {
        const pending = r?.step === 'decided', study = v.quote?.study;   // study: the whole comparison is agreed to once
        const one = el('button', 'primary', study ? '跑这 ' + study.runs + ' 次' + (study.cap ? '（最多 ¥' + Number(study.cap).toFixed(2) + '）' : '') : pending ? '批准本次复现' : '开跑这一轮');
        one.type = 'button';
        one.addEventListener('click', () => act(() => api.researchApproveRun(request, v.quote?.version)));
        bar.append(one);
        if (v.quote && !study && v.envelopeRoundMax > 0) {
          const count = pending ? v.roadmap.targetSeeds - v.quote.verified : 3;
          const cap = Math.ceil(v.envelopeRoundMax * count * 100) / 100;
          const pack = el('button', 'secondary', '连批 ' + count + ' 轮（最多 ¥' + cap.toFixed(2) + '，限额内免逐轮确认）');
          pack.type = 'button';
          pack.addEventListener('click', () => act(() => api.researchApproveRun(request, v.quote?.version, { rounds: count, maxCost: cap })));
          if (count > 1) bar.append(pack);
        }
        bar.append(button(study ? '先放着' : '先不跑', 'link', () => act(() => api.researchStop(request))));
        if (pending && v.canEnd) bar.append(button(study ? '不跑，直接交付' : '按未完成复现交付', 'link', () => act(() => api.researchEnd(request))));
      } else {
        const again = el('button', 'primary', '再试一次');
        again.type = 'button';
        again.addEventListener('click', () => act(() => api.researchRetry(request)));
        bar.append(again);
        if (v.canEnd) bar.append(endButton());
      }
      if (v.ask.kind === 'paid' && !v.quote) {
        bar.firstChild.disabled = true;
        const price = el('input'); price.type = 'number'; price.min = '0.01'; price.step = '0.01'; price.placeholder = '每小时多少元'; price.setAttribute('aria-label', '租机每小时单价');
        bar.append(price, button('保存单价', 'link', () => act(() => api.saveMachine({ ...v.machineInfo, price: price.value }))));
      }
      card.append(bar);
      if (v.ask.kind === 'stuck') {
        card.append(supply());
      }
      return card;
    }

    // own: the round has a leaf to itself, all of it shows; else it is one of the older rounds folded together, opened by its head
    function roundCard(r, own) {
      const open = own || openRounds.has(r.n);
      const card = el('article', 'rs-round' + (r.n === v.best ? ' best' : '') + (open ? ' open' : '') + (own ? ' is-own' : ''));
      const head = el(own ? 'header' : 'button', 'rs-round-head');
      if (!own) { head.type = 'button'; head.setAttribute('aria-expanded', String(open)); }
      head.append(el('span', 'rs-round-n', '第 ' + r.n + ' 轮'), el('span', 'rs-round-title', r.title + (r.basisChanged ? ' · 依据已改：' + r.basisChanged : '')));
      const marks = el('span', 'rs-round-marks');
      // on its own leaf the card below draws these numbers
      if (r.verdict && own && r.card) { /* drawn */ } else if (r.verdict) for (const t of r.verdict) marks.append(el('span', 'rs-mark' + (t.pass ? ' pass' : ''), (t.pass ? '✓ ' : '✗ ') + t.label + ' ' + num(t.value)));
      else marks.append(el('span', 'muted', v.stepWords[r.step] || r.step));
      if (r.n === v.best) marks.append(el('span', 'rs-best', '目前最好'));
      if (r.seedOnly) marks.append(el('span', 'muted', '换种子重跑，不比优劣'));
      if (r.forkLines?.length) marks.append(el('span', 'muted', '同时试了 ' + (r.forkLines.length + 1) + ' 个方案，展开看其余'));
      head.append(marks);
      if (!own) head.addEventListener('click', () => { if (open) openRounds.delete(r.n); else openRounds.add(r.n); render(); });
      card.append(head);
      if (!open) return card;
      const body = el('div', 'rs-round-body');
      const choosing = r === v.rounds[v.rounds.length - 1] && v.ask?.kind === 'choose';
      if (own && r.card) card.append(keep('r' + r.n, [r.card, r.figures], () => {
        const node = window.RoundCard.node(r.card);
        if (r.figures?.length) {
          node.figures = window.ResultFigures.mount(node, { figures: r.figures, load: id => api.researchFigureImage(request, id) });
          node.insertBefore(node.figures.root, node.querySelector('.rc-slot'));
        }
        return node;
      }));
      const part = (title, text, who) => { if (!text) return; const p = el('div', 'rs-part'); p.append(el('div', 'rs-label', title + (who ? ' · ' + nameOf(who) : '')), el('p', '', text)); body.append(p); };
      part('这一轮试什么', r.plan?.what || r.title);
      if (r.change) part('实验准备', r.change.summary, r.change.by);
      if (r.forkLines?.length) part('同一轮同时试的其他方案（没采用）', r.forkLines.join('\n'));
      if (r.record) part('实测记录 ' + r.record.id, (({ survey: '问卷', wetlab: '湿实验', manual: '人工测量', field: '现场观测' })[r.record.kind] || '实测') + ' · '
        + r.record.units + ' 个独立样本' + (r.record.file ? ' · ' + r.record.file : '') + (r.record.groups ? ' · 分组 ' + r.record.groups.join(' / ') : '')
        + (r.record.ignored ? ' · 没用到的列：' + r.record.ignored.join('、') : '') + (r.record.note ? '\n' + r.record.note : ''));
      if (r.data?.groupWarning) part('分组核对', r.data.groupWarning);
      if (r.professional) body.append(window.ProfessionalView.report(r.professional, { part: 'round', index: r.n, read: (...args) => api.reportDiff(request, ...args) }));
      if (r.review) part('开跑前复核', r.review.problems.join('；') || '实验改动已通过复核。', r.review.by);
      if (r.conclusion) part('实验结论和下一步', r.conclusion.text, r.conclusion.by);
      if (r.expertAdvice?.length) {
        const advice = el('details', 'rs-cmds'), list = el('ul', 'rs-advice');
        for (const line of r.expertAdvice) list.append(el('li', '', line));
        advice.append(el('summary', '', '交付建议 · ' + r.expertAdvice.length + ' 条'), list); body.append(advice);
      }
      let again = null;
      if (r.significance) {
        part('和第 0 轮比，是不是运气', r.significance.words);
        const last = v.rounds[v.rounds.length - 1];
        if (r.significance.moreSeeds && r === last && v.status !== 'done') {
          const asked = (v.userNotes || []).some(n => n.note?.startsWith('多跑几次再判断'));
          again = asked ? el('p', 'note', '已记下：下一轮会换随机种子多跑两次。')
            : button('下一轮多跑两次再判断', 'secondary small', () => act(() => api.researchSupply(request, {
              note: '多跑几次再判断：下一轮请保持方法不变，换 2 个不同的随机种子各再跑一次（第 0 轮也补跑同样次数），用来判断第 ' + r.n + ' 轮的变化是不是运气。在租的机器上仍按每轮先问我。' })));
        }
      }
      if (r.critique) part('结果复核', (r.flaws || r.critique.problems || []).join('；') || '已核对本轮结论。', r.critique.by);
      if (r.trace) part('记录', '版本 ' + r.trace.commit.slice(0, 8) + (r.trace.seed !== null && r.trace.seed !== undefined ? ' · 种子 ' + r.trace.seed : '') + ' · 数据在 ' + r.trace.machine.name + '：' + r.trace.metricsFile);
      if (own && r.card) {
        // one number and one line; the finer drawings and every word the AIs wrote are one click below
        if (again) card.append(again);
        const more = el('details', 'rc-more');
        more.open = openRounds.has(r.n);
        const finer = keep('d' + r.n, [r.card, choosing], () => window.RoundCard.detail(r.card, { next: !choosing }));
        const sum = el('summary', '', '细节');   // noted at the click: the toggle event comes later, after a redraw it is lost
        sum.addEventListener('click', () => { if (more.open) openRounds.delete(r.n); else { openRounds.add(r.n); window.RoundCard.play(finer); } });
        more.append(sum, finer, body);
        card.append(more);
        return card;
      }
      if (again) body.append(again);
      card.append(body);
      return card;
    }

    // Once the thresholds pass: switch each key part off in turn (everything else unchanged) to show what each one adds.
    function ablationCard() {
      const plan = v.ablation, summary = v.methodology?.ablation;
      if (!plan && (!(v.roadmap?.components?.length) || v.status !== 'done' || v.best == null)) return null;
      const card = el('section', 'card rs-ablation');
      const external = plan?.variants.some(x => x.role === 'external'), removed = !plan || plan.variants.some(x => x.role !== 'external' && x.role !== 'full');
      card.append(el('h3', '', [external ? '和已发表方法同场比' : '', removed ? '逐块去掉看效果' : ''].filter(Boolean).join(' · ')));
      if (!plan) {
        card.append(el('p', 'note', '从第 ' + v.best + ' 轮分别去掉 ' + v.roadmap.components.join('、') + '，复用基线的实测种子。'),
          button('开始逐块去掉', 'secondary', () => act(() => api.researchAblationStart(request, { baseRound: v.best }))));
        return card;
      }
      // One row per version: how far it is from our full method, drawn on one shared scale with its 95% interval.
      const rows = summary?.rows || [], show = x => Number.isFinite(x) ? String(Number(x.toPrecision(4))) : '—';
      const reach = Math.max(1e-9, ...rows.flatMap(r => [Math.abs(r.deltaFromA0 || 0), ...(r.ci95 || []).map(Math.abs)]));
      const at = x => 50 + x / reach * 46;
      const list = el('div', 'rs-versions');
      for (const variant of plan.variants) {
        const row = rows.find(r => r.id === variant.id), line = el('div', 'rs-version is-' + variant.status + (variant.role === 'full' ? ' is-ours' : ''));
        const name = el('span', 'rs-version-name', variant.role === 'full' ? '我们的完整方法' : variant.role === 'external' ? variant.variant : '去掉「' + (variant.disabled?.[0] || variant.variant) + '」');
        if (variant.role === 'external') name.append(el('i', 'rs-version-tag', '已发表'));
        line.append(name);
        const bar = el('span', 'rs-version-bar'); bar.setAttribute('aria-hidden', 'true');
        if (row && variant.role !== 'full' && Number.isFinite(row.deltaFromA0)) {
          const worse = plan.direction === 'min' ? row.deltaFromA0 > 0 : row.deltaFromA0 < 0;
          const fill = el('b', worse ? 'worse' : 'better'), x = at(row.deltaFromA0);
          fill.style.left = Math.min(50, x) + '%'; fill.style.width = Math.abs(x - 50) + '%'; bar.append(fill);
          if (row.ci95) { const ci = el('u'); ci.style.left = at(row.ci95[0]) + '%'; ci.style.width = at(row.ci95[1]) - at(row.ci95[0]) + '%'; bar.append(ci); }
        }
        line.append(bar);
        const words = variant.status === 'skipped' ? '没跑成' : variant.status !== 'done' ? (variant.status === 'running' ? '在跑' : '排队')
          : variant.role === 'full' ? show(row?.mean) : (row?.deltaFromA0 > 0 ? '+' : '') + show(row?.deltaFromA0);
        line.append(el('span', 'rs-version-num', words));
        line.title = variant.status === 'skipped' ? variant.reason || '' : row ? [row.nSeeds + ' 个种子', row.ci95 ? '95% 区间 ' + row.ci95.map(show).join(' ～ ') : '种子不够，给不出区间',
          row.pHolm != null ? 'Holm p ' + show(row.pHolm) : '', row.pFdr != null ? 'FDR q ' + show(row.pFdr) : ''].filter(Boolean).join('，') : '';
        list.append(line);
        if (variant.status === 'skipped' && variant.reason) list.append(el('p', 'note rs-version-why', variant.reason));
      }
      card.append(list);
      return card;
    }

    function liveCard(r) {
      const live = r?.step === 'run' && r.run?.live;
      if (!live) return null;
      const card = el('section', 'card rs-live' + (live.alert ? ' alert' : ''));
      const head = el('div', 'rs-live-head');
      head.append(el('div', 'tag', '训练中 · 实时趋势'));
      const entries = Object.entries(live.latest || {});
      if (entries.length) {
        const stats = el('div', 'rs-live-stats');
        for (const [k, val] of entries) stats.append(el('span', 'rs-live-pill', k + ' ' + num(val)));
        head.append(stats);
      }
      card.append(head);
      const firstSeries = Object.entries(live.series || {}).find(([, pts]) => pts.length >= 2);
      if (firstSeries) {
        const [name, pts] = firstSeries;
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 320 64');
        svg.setAttribute('class', 'rs-spark');
        svg.setAttribute('aria-label', name + ' 实时趋势');
        const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', 'currentColor');
        poly.setAttribute('stroke-width', '1.8');
        const samples = pts.map(([x, y, at]) => ({
          id: x, x: 4 + ((x - minX) / (maxX - minX || 1)) * 312,
          dots: [{ y: 58 - ((y - minY) / (maxY - minY || 1)) * 50 }],
          at, label: '第 ' + x + ' 步' + (at ? ' · 收到日志' : ''), detail: name + ' ' + Number(y.toPrecision(8)),
        }));
        poly.setAttribute('points', samples.map(p => p.x.toFixed(1) + ',' + p.dots[0].y.toFixed(1)).join(' '));
        svg.append(poly);
        card.append(el('div', 'note', name + '（最低 ' + num(minY) + ' · 最高 ' + num(maxY) + '）'), svg);
        window.ResearchCharts.cursor(card, svg, samples, {
          key: JSON.stringify([request, 'live', r.n, name]), title: name, top: 4, bottom: 60,
        });
      }
      if (live.alert) {
        const warn = el('div', 'rs-live-alert');
        warn.append(el('p', '', live.alert.words), button('停下止损', 'secondary small', () => act(() => api.researchStop(request))));
        if (v.machineInfo && !v.machineInfo.autoEarlyStop)
          warn.append(button('以后这台机器遇到这种情况自动停', 'link small', () => act(() => api.saveMachine({ ...v.machineInfo, autoEarlyStop: true }))));
        card.append(warn);
      }
      return card;
    }

    function kpiStrip() {
      const ths = v.roadmap?.thresholds || [];
      if (!ths.length) return null;
      const strip = el('section', 'rs-kpi-strip');
      strip.setAttribute('aria-label', '核心实验指标总览');
      const doneRounds = v.rounds.filter(rd => rd.verdict);
      const firstRound = doneRounds[0];
      const bestRound = v.rounds.find(rd => rd.n === v.best);
      for (const t of ths.slice(0, 4)) {
        const vals = doneRounds.map(rd => {
          const hit = rd.verdict.find(x => x.key === t.key);
          return { n: rd.n, val: hit?.value, pass: hit?.pass };
        }).filter(x => Number.isFinite(x.val));
        const cur = vals.find(x => x.n === bestRound?.n) || vals[vals.length - 1];
        const base = vals.find(x => x.n === firstRound?.n) || vals[0];
        const card = el('article', 'rs-kpi' + (cur?.pass ? ' is-pass' : ''));
        const head = el('div', 'rs-kpi-head');
        head.append(el('span', 'rs-kpi-label', t.label || t.key), el('span', '', cur?.pass ? '✓ 达标' : '目标 ' + op(t.op) + ' ' + num(t.target)));
        const valRow = el('div', 'rs-kpi-val', cur ? num(cur.val) + (t.unit ? ' ' + t.unit : '') : '—');
        const meta = el('div', 'rs-kpi-meta');
        if (cur && cur.n !== base.n) {
          const diff = cur.val - base.val;
          const good = t.op === '<=' ? diff < 0 : diff > 0;
          const cls = Math.abs(diff) < 1e-9 ? 'is-flat' : good ? 'is-good' : 'is-warn';
          const sign = diff > 0 ? '+' : '';
          const arrow = diff > 0 ? ' ↑' : diff < 0 ? ' ↓' : '';
          meta.append(el('span', 'rs-kpi-delta ' + cls, 'Δ ' + sign + num(diff) + arrow), el('span', '', '较第 ' + base.n + ' 轮'));
        } else {
          meta.append(el('span', 'rs-kpi-delta is-flat', cur ? '第 ' + cur.n + ' 轮' : '待测量'), el('span', '', doneRounds.length ? '共 ' + doneRounds.length + ' 轮' : ''));
        }
        const bar = el('div', 'rs-kpi-bar');
        const fill = el('div', 'rs-kpi-fill');
        // how much of the way from the first round to the threshold is covered; the same for negative numbers and for 越低越好
        const way = cur && !cur.pass ? (cur.val - base.val) / (t.target - base.val) : 0;
        const pct = cur?.pass ? 100 : Math.round(Math.max(0, Math.min(.96, way || 0)) * 100);
        fill.style.width = pct + '%';
        bar.title = '从第 1 次测到门槛，走了 ' + pct + '%';
        bar.append(fill);
        card.append(head, valRow, meta, bar);
        strip.append(card);
      }
      return strip;
    }

    // Every line of the training log renders the page again; the charts are only rebuilt when their own data changed.
    function chartsPanel() {
      const data = JSON.stringify([request, v.roadmap.thresholds, v.cycles, v.curveLabels, v.rounds.map(r => [r.n, r.title, r.endedAt, r.verdict, r.data?.curves, r.data?.curveTimes])]);
      if (shownCharts?.data === data) return shownCharts.node;
      const node = window.ResearchCharts.panel(v.roadmap.thresholds, v.rounds, v.cycles, v.curveLabels, request);
      node?.querySelectorAll('.rs-chart').forEach((card, idx) => {
        const toggle = button('', 'rs-chart-focus', () => { if (!expandedCharts.delete(idx)) expandedCharts.add(idx); paint(); });
        const paint = () => {
          const wide = expandedCharts.has(idx);
          card.classList.toggle('is-wide', wide);
          toggle.textContent = wide ? '恢复双列' : '全宽聚焦';
          toggle.setAttribute('aria-pressed', String(wide));
        };
        paint();
        card.querySelector('.rs-chart-title').append(toggle);
      });
      shownCharts = { data, node };
      return node;
    }

    const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    const roundWord = n => (n <= 10 ? CN[n] : n < 20 ? '十' + CN[n - 10] : String(n));
    const OWN = 6;   // so many of the latest rounds have a leaf each; the ones before them share one
    function supplied() {
      if (!v.userNotes?.length) return null;
      const box = el('details', 'rs-cmds');
      box.append(el('summary', '', '已补充的资料与说明（' + v.userNotes.length + ' 条）'));
      for (const entry of [...v.userNotes].reverse()) {
        const text = [entry.note, entry.files?.length ? '资料：' + entry.files.join('、') : ''].filter(Boolean).join(' · ');
        if (text) box.append(el('p', 'note', text));
      }
      return box;
    }
    // the roadmap once it is agreed: read as sentences
    function roadmapRead() {
      const rm = v.roadmap, box = el('div', 'rs-plan');
      box.append(el('h4', 'rs-goal', rm.goal || v.goal));
      const list = el('ul', 'rs-goals');
      for (const t of rm.thresholds) { const li = el('li', ''); li.append(el('span', '', t.label + (t.op === '<=' ? ' 不超过 ' : ' 不低于 ')), el('b', '', num(t.target)), el('span', '', t.unit ? ' ' + t.unit : '')); list.append(li); }
      box.append(list);
      if (rm.hypothesis) { const h = el('div', 'rs-part'); h.append(el('div', 'rs-label', '要验证的主张'), el('p', '', rm.hypothesis.claim), el('div', 'rs-label', '什么结果说明它错了'), el('p', '', rm.hypothesis.falsification)); box.append(h); }
      if (rm.optimization) box.append(el('p', 'note', '固定训练量比较 · ' + rm.optimization.key + ' · 最多 ' + rm.optimization.rounds + ' 个方案（含基线）'));
      if (rm.train || rm.eval) { const c = el('details', 'rs-cmds'); c.append(el('summary', '', '训练和评估命令'), el('pre', 'log', [rm.train, rm.eval].filter(Boolean).join('\n'))); box.append(c); }
      return box;
    }
    const leafHead = (title, seal) => {
      const h = el('header', 'leaf-head');
      h.append(el('h3', '', title));
      if (seal) { const s = el('span', 'leaf-stamp'); s.append(window.Seal.make(seal.kind, { pressed: seal.fresh })); h.append(s); }
      return h;
    };
    function render() {
      if (window.ResearchCharts.afterDrag(root, render)) return;
      if (!v) { folds.hidden = true; top.replaceChildren(el('p', 'muted', error || '正在读取……')); return; }
      folds.hidden = false;
      across.draw(peersOf(request), request);
      const head = el('div', 'outline-head');
      const title = el('h2', 'outline-title', v.goal || (item && item.text) || '');
      title.title = title.textContent;
      head.append(button('← 返回项目', 'link', onBack), title, el('span', 'note rs-head-right', v.floorName || '研究层'));
      const line = [head, status()];
      if (error && !(v.ethics && planningNow())) line.push(el('div', 'error', error));   // said on the question itself (research-design.js ethics)
      if (v.envelopeActive && v.budgetEnvelope) {
        const env = v.budgetEnvelope, bar = el('div', 'note');
        bar.append(
          document.createTextNode('已授权租机连跑预算包：还剩 ' + env.remainingRounds + ' 轮 · 已计约 ¥' + Number(env.spentCost || 0).toFixed(2) + ' / 上限 ¥' + Number(env.maxCost).toFixed(2) + '　'),
          button('撤销自动连跑', 'link small', () => act(() => api.researchApproveRun(request, null, { cancelEnvelope: true })))
        );
        line.push(bar);
      }
      top.replaceChildren(...line);

      const rounds = v.rounds, r = rounds[rounds.length - 1], own = rounds.slice(-OWN), older = rounds.slice(0, -OWN);
      const planning = v.ask?.kind === 'roadmap' && v.roadmap, agreed = Boolean(v.roadmap) && !planning, done = v.status === 'done';
      const fresh = turnSeals || { agreed, done };   // a seal that comes while you watch is pressed in front of you
      const signed = agreed && !fresh.agreed, ended = done && !fresh.done;
      turnSeals = { agreed, done };
      const roundKey = x => 'r' + x.n;
      book.leaves([{ key: 'plan', name: '路线' }, ...(older.length ? [{ key: 'older', name: '前' + roundWord(older.length) + '轮' }] : []),
        ...own.map(x => ({ key: roundKey(x), name: x.n === 0 ? '基线' : '第' + roundWord(x.n) + '轮' })), { key: 'marks', name: '成绩' }]);

      const plan = planning ? [] : [leafHead('路线', agreed ? { kind: 'nuo', fresh: signed } : null)];
      const said = item ? item.text : v.goal;
      if (said && !planning && said !== v.roadmap?.goal) { const echo = el('div', 'request-echo'); echo.append(el('div', 'text', said)); plan.push(echo); }
      if (planning || (v.ask && !r)) plan.push(askCard());
      else if (agreed) plan.push(roadmapRead());
      const more = supplied();
      if (more) plan.push(more);
      book.page('plan').replaceChildren(...plan);
      book.set('plan', { seal: agreed ? 'nuo' : null, ask: Boolean(planning) });

      if (older.length) { const list = el('section', 'rs-rounds'); for (const x of [...older].reverse()) list.append(roundCard(x)); book.page('older').replaceChildren(leafHead('前 ' + older.length + ' 轮'), list); book.set('older', { words: older.length + ' 轮' }); }
      for (const x of own) {
        // what waits for you, or runs now, comes right under the round's name; what the round was about follows
        const last = x === r, own = roundCard(x, true), parts = [own], live = last && liveCard(x);
        if (live) own.firstElementChild.after(live);
        const slot = own.querySelector('.rc-slot'), ask = last && v.ask && !planning ? askCard() : null;
        if (slot) slot.replaceChildren(...(ask ? [ask] : []));   // the result first, then what to decide about it
        else if (ask) own.firstElementChild.after(ask);
        if (last && x.run?.tail) {
          const log = el('details', 'rs-log');
          log.open = logOpen;
          log.addEventListener('toggle', () => { logOpen = log.open; });
          log.append(el('summary', '', '训练机上最后的输出'), el('pre', 'log', x.run.tail));
          parts.push(log);
        }
        book.page(roundKey(x)).replaceChildren(...parts);
        const main = x.verdict?.[0];
        book.set(roundKey(x), { beads: x.verdict ? x.verdict.slice(0, 5).map(t => (t.pass ? 'done' : 'todo')) : last && v.running ? ['working'] : null,
          words: main ? num(main.value) : last && v.running ? v.stepWords[x.step] || '' : '', ask: Boolean(last && v.ask && !planning) });
        folds.querySelector('[data-fold="' + roundKey(x) + '"]').classList.toggle('is-best', x.n === v.best);
      }

      const marks = [leafHead('成绩', done ? { kind: 'cheng', fresh: ended } : null)];
      const kpis = v.roadmap && kpiStrip();
      if (kpis) marks.push(kpis);
      // 研究循环：方向卡住时那盏灯、每个大循环的轮次和最好成绩、为什么回头（数据由电脑给，没有就不画）
      const loop = window.ResearchCharts.cycles(v, {
        onPivot: api.researchPivot ? (pivot, approve) => act(() => api.researchPivot({ request, pivot, approve })) : null,
        onChoice: api.reviewChoice ? (item, side) => act(() => api.reviewChoice({ request, item, side })) : null,
      });
      if (loop) marks.push(loop);
      const charts = v.roadmap && chartsPanel();
      if (charts) marks.push(charts);
      if (v.roadmap && api.researchMockReview && window.ResearchDesign) {
        const design = el('div'); window.ResearchDesign.research(design, { v, api, request, act, state: designForm }); marks.push(design);
      }
      const method = window.ResearchCharts.methodology(v.methodology);
      if (method) marks.push(method);
      const ablation = ablationCard();
      if (ablation) marks.push(ablation);
      // the charts stay where they are when nothing in them changed: their animation, hover and drag go on
      const page = book.page('marks'), at = marks.indexOf(charts);
      if (at >= 0 && charts.parentNode === page) {
        for (const c of [...page.children]) if (c !== charts) c.remove();
        charts.before(...marks.slice(0, at));
        charts.after(...marks.slice(at + 1));
      } else page.replaceChildren(...marks);
      const best = rounds.find(x => x.n === v.best)?.verdict?.[0];
      book.set('marks', { off: !v.roadmap || !rounds.some(x => x.verdict), seal: done ? 'cheng' : null, words: best ? num(best.value) : '', ask: Boolean(loop?.querySelector('button.primary')) });
      const first = !book.open;
      book.natural(planning || !r ? 'plan' : done ? 'marks' : roundKey(r), { pause: !first && (signed || ended) ? 1300 : 0 });
    }

    let refreshSeq = 0;
    async function refresh() {
      if (!request) return;
      const want = request, seq = ++refreshSeq;
      try { const got = await api.researchView(want); if (want !== request || seq !== refreshSeq) return; v = got; } catch (e) { if (seq !== refreshSeq) return; error = plainError(e); }
      if (v && item) v.floorName = item.floorName;
      render();
    }

    return {
      async open(it) { item = it; request = it.id; v = null; draft = null; designForm = {}; supplyDraft = { note: '', files: [] }; error = ''; openRounds = new Set(); cards.clear(); turnSeals = null; book.leaves([]); book.reset(); expandedCharts = new Set(); shownCharts = null; addingMachine = false; render(); await refresh(); },
      output(chunk, live) {
        const r = v?.rounds?.[v.rounds.length - 1];
        if (!r?.run) return;
        if (typeof chunk === 'string') r.run.tail = chunk;
        if (live) r.run.live = live;
        const active = document.activeElement;
        const editing = active && root.contains(active) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);
        if (editing && typeof chunk === 'string') {
          const logEl = root.querySelector('.rs-live pre.log, pre.log');
          if (logEl) { logEl.textContent = chunk; return; }
        }
        render();
      },
      refresh, peers() { if (request && v) across.draw(peersOf(request), request); }, close() { refreshSeq++; request = null; item = null; v = null; },
      get request() { return request; },
    };
  }

  window.ResearchView = { mount, ...window.ResearchCharts };
})();
