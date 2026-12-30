'use strict';
function register(services) {
  const { providers, recommendNow, appState, handle, syncCliLogins, updateFetch, noteDetected, refillDefaultRoles, askDialog,
    execFile, fs, configOf, keySlot, QUOTA, IN_SESSION, resolveProgram, quota, liveQuota, dialog, writeStateJson,
    yugongInbox, terminalOf, app, projectInfo, progress, send, watchDownloads, updates, updatesPending, followed,
    stopWatching } = services;

  function chooseProviders(ids) {
    if (!Array.isArray(ids) || ids.length > providers.PROVIDERS.length || ids.some(id => typeof id !== 'string')) throw new Error('refused');
    ids.forEach(id => providers.provider(id));
    services.settings.setAvailable(ids);
    const recommended = recommendNow();   // a job with nobody yet gets the recommendation; a choice stays
    for (const r of providers.ROLES) {
      const standIn = !services.settings.pinnedRoles[r.id] && services.settings.roles[r.id] && providers.byNameOnly(services.settings.roles[r.id]);
      if ((!services.settings.roles[r.id] || standIn) && recommended[r.id] && recommended[r.id].provider) {
        services.settings.setRole(r.id, recommended[r.id].provider, { pinned: false });
      }
    }
    return appState();
  }
  handle('providers:choose', async ids => chooseProviders(ids));

  handle('providers:detect', async () => {
    await syncCliLogins();
    const chosen = services.settings.available;
    const [found, npm] = await Promise.all([Promise.all(chosen.map(id => providers.detect(id, { fetch: updateFetch }))), providers.detectNpm()]);
    noteDetected(found);
    refillDefaultRoles();
    return { npm, providers: found.map(d => ({ ...d, interrupted: services.interruptedUpdates.has(d.id) })) };
  });

  // Deleting an older copy of an AI program that an update cannot replace. The page names only the provider: the copies are looked
  // up again here, only an older copy inside the user's own home folder qualifies, and a native dialog the page cannot click asks
  // first. Only the program file (or the link to it) is removed, nothing else.
  handle('provider:removeOld', async id => {
    const p = providers.provider(id);
    if (p.method !== 'login' || !services.settings.available.includes(p.id)) throw new Error('refused');
    const found = await providers.detect(p.id);
    const leftovers = found.leftovers.map(b => b.path);
    if (!found.removable.length && !leftovers.length) return { removed: [], message: '没有可以安全删除的旧版本。' };
    const answer = await askDialog.showMessageBox(services.window, {
      permitCategory: 'delete', type: 'question', buttons: ['删除旧版本', '取消'], defaultId: 1, cancelId: 1, noLink: true,
      message: '删除 ' + p.name + ' 的旧版本？',
      detail: [...found.removable, ...found.leftovers.map(b => b.path + '（' + (b.bytes / 1024 / 1024).toFixed(0) + ' MB，更新时留下的旧版本备份）')].join('\n') +
        '\n\n只删除这些程序文件，不动你的账号、设置和项目。',
    });
    if (answer.response !== 0) return { removed: [], message: '已取消。' };
    const removed = [];
    for (const file of [...found.removable, ...leftovers]) {
      try {
        const uninstall = providers.removeLine(p.id, file);   // installed by npm: npm's own uninstall removes the package properly
        if (uninstall) {
          const { file: shell, args } = providers.shellFor(uninstall);
          await new Promise((resolve, reject) => execFile(shell, args, { timeout: 120000, windowsHide: true }, error => (error ? reject(error) : resolve())));
        }
        if (fs.lstatSync(file, { throwIfNoEntry: false })) fs.unlinkSync(file);
        removed.push(file);
      } catch { /* left as it is */ }
    }
    return { removed, message: removed.length ? '已删除。' : '没能删除，可以自己在终端里删除。' };
  });

  handle('provider:connected', async (id, yes) => {
    if (providers.provider(id).method !== 'login') throw new Error('refused');
    services.settings.setConnected(id, yes === true);
    return appState();
  });

  handle('key:save', async (id, key, config) => {
    if (providers.provider(id).method === 'http') {
      const previous = services.settings.directApi;
      const next = configOf(config);
      // Configuration is public in appState and exports. Never persist a credential pasted into either field.
      const { blockingKinds } = require('../redaction');
      for (const value of [next.baseUrl, next.model]) {
        if (blockingKinds(value).length || (typeof key === 'string' && key.trim() && value.includes(key.trim())))
          throw new Error('请只在密钥卡片填写密钥');
      }
      services.secrets.set(keySlot(next), key);
      services.settings.setDirectApi(next);
      if (previous && keySlot(previous) !== keySlot(next)) services.secrets.remove(keySlot(previous));
      return chooseProviders([...new Set([...services.settings.available, id])]);
    }
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    services.secrets.set(id, key);
    return appState();
  });

  handle('key:remove', async id => {
    if (providers.provider(id).method === 'http') {
      if (services.settings.directApi) services.secrets.remove(keySlot(services.settings.directApi));
      return appState();
    }
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    services.secrets.remove(id);
    return appState();
  });

  // The vendor's own quota: printed by its program where it can (usage.js QUOTA); otherwise the page opens the program itself.
  handle('quota:check', async id => {
    providers.provider(id);
    if (!services.settings.available.includes(id)) throw new Error('refused');
    const spec = QUOTA[id];
    if (!spec) return { inSession: IN_SESSION[id] || null };
    const where = await resolveProgram(providers.commandOf(id));
    if (!where || where.shell) return { text: null, what: spec.what, error: '没有找到它的程序' };
    const text = await new Promise(resolve => {
      execFile(where.file, spec.args, { env: { ...providers.childEnv('claude', null, process.env), PATH: where.path },   // every API key removed: none is needed
        timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        resolve(error ? null : String(stdout || stderr || ''));
      });
    });
    if (text === null) return { text: null, what: spec.what, error: '没能读出来（可能需要先登录或打开它的程序）' };
    return { what: spec.what, text: text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').slice(0, 8000) };
  });

  // What is left of the subscription.
  handle('quota:live', async (id, force) => {
    providers.provider(id);
    if (!quota.LIVE.includes(id) || !services.settings.available.includes(id)) return null;
    return liveQuota.read(id, force === true);
  });

  handle('research:samples', async action => {
    const mine = require('../model-samples').local(services.scorecard?.cells, services.boardHistory, Date.now());
    const filters = [{ name: '模型体验汇总', extensions: ['json'] }];
    if (action === 'export') {
      const data = services.modelSamples.export(mine);
      const pick = await dialog.showSaveDialog(services.window, { title: '仅导出本机汇总，含随机去重编号', defaultPath: 'model-experience.json', filters });
      if (!pick.canceled && pick.filePath) {
        if (!/\.json$/i.test(pick.filePath)) throw Error('请保存为 JSON 文件');
        writeStateJson(pick.filePath, data, 2);
      }
    } else if (action === 'import') {
      const pick = await dialog.showOpenDialog(services.window, { title: '选择自愿分享的模型体验汇总', properties: ['openFile'], filters });
      if (!pick.canceled && pick.filePaths[0]) {
        const stat = fs.statSync(pick.filePaths[0]);
        if (!stat.isFile() || stat.size > 128 * 1024) throw Error('请选择小于 128 KB 的模型体验文件');
        let snapshot;
        try { snapshot = JSON.parse(fs.readFileSync(pick.filePaths[0], 'utf8')); }
        catch { throw Error('无法读取模型体验文件'); }
        services.modelSamples.import(snapshot);
      }
    } else if (action === 'clear') {
      const result = await dialog.showMessageBox(services.window, { type: 'question', message: '清除所有已导入的汇总？本机评价将保留。', buttons: ['取消', '清除'], cancelId: 0 });
      if (result.response === 1) services.modelSamples.save([]);
    } else if (action === 'contribute') {
      const { rows } = services.modelSamples.export(mine);
      const site = yugongInbox().where();
      if (!site) throw Error('未配置社区投稿口');
      const result = await dialog.showMessageBox(services.window, { type: 'question', message: '自愿分享本机的 ' + rows.length + ' 组模型体验？',
        detail: site.url + ' 将收到任务类别、模型、评价数、复核数、调用数、耗时和估算费用。独立投稿钥匙用于去重，不发送项目内容或同伴数据。',
        buttons: ['取消','分享'], defaultId: 0, cancelId: 0 });
      if (result.response === 1 && site.url === yugongInbox().where()?.url) await yugongInbox().experience(rows);
    } else if (!['view','community'].includes(action)) throw Error('refused');
    return { ...services.modelSamples.compare(mine), enabled:yugongInbox().ready(),
      community:await services.modelSamples.community(yugongInbox(),action === 'community') };
  });

  handle('role:set', async (roleId, providerId) => {
    if(['research','runner'].includes(roleId)){
      const job = providerId && typeof providerId === 'object' && providerId.model === null && roleId === 'research'
        ? { provider: providerId.provider, model: providers.modelFor(providers.provider(providerId.provider).id, 'hard') } : providerId;
      services.settings.setRole(roleId,job);return appState();
    }
    providers.role(roleId);
    if (providerId !== null) providers.provider(providerId);
    services.settings.setRole(roleId, providerId);
    return appState();
  });

  handle('terminal:open', async (id, kind, cols, rows) => {
    if (id === 'github') {   // signing in to GitHub's own program, for sharing modules (share.js); a constant command
      if (kind !== 'connect') throw new Error('refused');
      const existing = terminalOf.get(id);
      if (existing !== undefined) services.terminals.close(existing);
      const { file, args } = providers.shellFor(await services.github.loginCommand());   // installs GitHub's own program first when there is none
      const terminal = services.terminals.open({ file, args, cols, rows, cwd: app.getPath('home'), env: { ...process.env } });
      terminalOf.set(id, terminal);
      return terminal;
    }
    const p = providers.provider(id);
    if (kind !== 'connect' && kind !== 'install' && kind !== 'update') throw new Error('refused');
    if (!services.settings.available.includes(id)) throw new Error('refused');
    const secret = kind === 'connect' && p.method === 'apikey' ? services.secrets.get(id) : null;
    if (kind === 'connect' && p.method === 'apikey' && !secret) throw new Error('请先保存这个服务的 Key');
    const existing = terminalOf.get(id);
    if (existing !== undefined) services.terminals.close(existing);
    // An update goes where the copy that runs lives (providers.updateLine), so an older copy earlier on PATH cannot keep the old version.
    const line = kind === 'update' ? providers.updateLine(id, (await providers.detect(id)).path) : null;
    const launched = providers.launch(id, kind, { secret, line });
    // An install or update downloads: a proxy set only in the system settings is filled in for it, and the download is watched so a
    // slow connection does not look like a hang (progress.js).
    const download = kind === 'install' || kind === 'update';
    const env = download ? { ...launched.env, ...(await providers.systemProxyEnv()) } : launched.env;
    const { file, args } = launched;
    const project = projectInfo();
    const terminal = services.terminals.open({ file, args, cols, rows, cwd: project ? project.folder : app.getPath('home'), env });
    terminalOf.set(id, terminal);
    if (download) {
      const watcher = progress.watchDownload({ onUpdate: u => send('terminal:progress', { id: terminal, ...u }) });
      watchDownloads.set(terminal, watcher);
      // Antigravity: how big the package is, so the bar can show a percentage (Electron's fetch follows the system proxy).
      if (providers.provider(id).id === 'antigravity') progress.agyTotalBytes(updateFetch).then(n => watcher.setTotal(n));
    }
    return terminal;
  });

  handle('terminal:input', async (terminal, data) => services.terminals.input(terminal, data));
  handle('terminal:resize', async (terminal, cols, rows) => services.terminals.resize(terminal, cols, rows));
  // ---- updating several AI programs at once, each followed to the end (updates.js) ------------------------------------------------
  // Each runs its own install or update command in its own hidden terminal (the same commands as the single "更新" button); npm is
  // asked to print every request, so the page can say what step it is at. Three at a time, the rest wait. When one ends, the program
  // is looked for again: only the new version actually in use counts as updated.
  const runUpdate = id => new Promise(resolve => {
    (async () => {
      const before = await providers.detect(id, { fetch: updateFetch });
      // there but cannot run (an update cut off half way): removed and installed again fresh
      const kind = before.broken ? 'reinstall' : before.installed ? 'update' : 'install';
      const line = updates.followable(kind === 'reinstall' ? providers.reinstallLine(id, before.path)
        : kind === 'update' ? providers.updateLine(id, before.path) : providers.installOf(id));
      updatesPending.start(id, kind);
      const launched = providers.launch(id, 'update', { line });
      const env = { ...launched.env, ...(await providers.systemProxyEnv()), NO_COLOR: '1' };
      const tracker = updates.npmTracker();
      const npm = /^npm /.test(line);
      const from = before.installed ? updates.shortVersion(before.version) : null;
      services.updateQueue.update(id, { kind, from: kind === 'update' ? from : null, to: before.latest || null,
        text: { reinstall: '开始重装……', update: '开始更新……', install: '开始安装……' }[kind], percent: 3 });
      const terminal = services.terminals.open({ file: launched.file, args: launched.args, cols: 160, rows: 40, cwd: app.getPath('home'), env });
      let cancelled = false;
      let tail = [];
      const report = () => {
        const v = tracker.view();
        tail = v.tail;
        const quiet = tracker.stalledFor();
        const text = quiet >= updates.STALLED_MS && v.step !== 'finish'
          ? v.text + '。已经 ' + Math.round(quiet / 1000) + ' 秒没有动静了，可能是网络卡住了，可以再等等，或者取消后重试。'
          : v.text;
        // The big program inside (Claude Code, Codex) is most of the wait: while it arrives, the bar follows its bytes instead.
        const big = native && (v.step === 'resolve' || v.step === 'download') && !v.error;
        if (big) {
          const percent = native.percent === null ? undefined : 20 + Math.round(0.65 * native.percent);
          services.updateQueue.update(id, { step: 'download', percent, text: '正在下载程序本体：' + native.text, slow: native.slow, tail: v.tail.slice(-12) });
        } else if (npm) services.updateQueue.update(id, { step: v.step, percent: v.percent, text, slow: quiet >= updates.STALLED_MS, tail: v.tail.slice(-12) });
        else services.updateQueue.update(id, { tail: v.tail.slice(-12) });
      };
      let native = null;   // the last word from the watcher on npm's cache folder
      let nativeWatcher = null;
      if (npm) {
        nativeWatcher = progress.watchDownload({ dirs: progress.npmCacheDirs(), names: progress.NPM_TMP_NAME, minBytes: progress.NPM_MIN_BYTES,
          claimed: npmDownloads, onUpdate: u => { native = u.level === 'done' ? null : { percent: u.percent, text: u.text, slow: u.level === 'slow' || u.level === 'stalled' }; } });
        const pkg = providers.packageOf(id);
        if (pkg) progress.npmNativeBytes(updateFetch, pkg).then(n => nativeWatcher.setTotal(n));
      }
      const timer = setInterval(report, 1000);
      // Antigravity's updater prints little: the size of its download file says how far it is (progress.js).
      let watcher = null;
      if (!npm) {
        services.updateQueue.update(id, { step: 'download', text: '正在下载……', percent: 10 });
        watcher = progress.watchDownload({ onUpdate: u => services.updateQueue.update(id, { step: u.level === 'done' ? 'setup' : 'download',
          percent: u.percent === null ? undefined : Math.max(10, Math.min(90, u.percent)), text: u.text, slow: u.level === 'slow' || u.level === 'stalled' }) });
        if (providers.provider(id).id === 'antigravity') progress.agyTotalBytes(updateFetch).then(n => watcher.setTotal(n));
      }
      followed.set(terminal, {
        feed: data => tracker.feed(data),
        exit: async code => {
          clearInterval(timer);
          if (watcher) watcher.stop();
          if (nativeWatcher) nativeWatcher.stop();
          tracker.end();
          const view = tracker.view();
          if (cancelled) { resolve({ status: 'cancelled', text: '已取消', tail: view.tail.slice(-12) }); return; }
          const after = await providers.detect(id, { fetch: updateFetch }).catch(() => null);
          if (after) noteDetected(after);
          const ended = updates.outcome({ exitCode: code, after, before, view });
          if (ended.status === 'done') services.interruptedUpdates.delete(id);
          resolve({ ...ended, tail: view.tail.slice(-12), step: 'end' });
        },
        cancel: () => { cancelled = true; services.terminals.close(terminal); },
      });
      updateCancel.set(id, () => { const f = followed.get(terminal); if (f) f.cancel(); });
    })().catch(error => resolve({ status: 'failed', text: plainMessage(error) }));
  }).finally(() => {
    updateCancel.delete(id);
    if (!services.quittingMidUpdate) updatesPending.end(id);   // quitting part way: kept, so the next start looks at it again
  });
  const updateCancel = new Map();   // provider id -> stop its running update
  const npmDownloads = new Set();    // files in npm's cache folder a running update already follows (progress.watchDownload)
  const plainMessage = error => String(error && error.message || error).slice(0, 200);
  services.updateQueue = updates.updateQueue({ run: runUpdate, onChange: list => send('updates:changed', list) });

  handle('updates:start', async ids => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 12) throw new Error('refused');
    const chosen = [...new Set(ids.map(String))].filter(id => services.settings.available.includes(id));
    chosen.forEach(id => providers.provider(id));
    return services.updateQueue.add(chosen);
  });
  handle('updates:cancel', async id => {
    if (services.updateQueue.cancel(String(id))) { const stop = updateCancel.get(String(id)); if (stop) stop(); }
    return services.updateQueue.list();
  });
  handle('updates:list', async () => services.updateQueue.list());
  handle('updates:clear', async () => { services.updateQueue.clear(); return services.updateQueue.list(); });

  handle('terminal:close', async terminal => {
    let providerId = null;
    for (const [id, t] of terminalOf) if (t === terminal) { providerId = id; terminalOf.delete(id); }
    stopWatching(terminal);
    const closed = services.terminals.close(terminal);
    if (providerId === 'claude' || providerId === 'codex') {
      await syncCliLogins({ onlyProvider: providerId, allowOffline: true }).catch(() => {});
    }
    return closed;
  });
}
module.exports = { register };
