'use strict';
const { writeStateJson } = require('./state-json');
// Super Agent desktop app, main process (docs/desktop.md). The window is a sandboxed page with no Node access; it can only call the
// handful of actions below, each checked here. Nothing in this app claims a server task, writes a control document or sends a message
// to any service. Work on a project starts only after the person at the computer confirms it: a card above the chat box (chat-ask.js:
// held by this process, single use, answered only right after a real click there, never by the page's script) or the native dialog
// before the page is ready; it happens in the app's own work copy, and the project folder changes only after a second confirmation.
// Sign-ins stay with each vendor's program; API keys stay in the system keychain (secrets.js) and only ever go into the environment
// of the one program that needs them. No key is ever returned to the page.

const { app, BaseWindow, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, net, nativeImage, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, WebContentsView } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const planner = require('./planner');
const planningReview = require('./planning-review');
const fairShare = require('./fair-share');
const expertTastes = require('./expert-tastes');
const { attachReports, nextDiff } = require('./professional-report');
const providers = require('./providers');
const { configOf, keySlot } = require('./transports/http-transport');
const directUse = require('./direct-use');
const { adoptLoginEnv, addUsualFolders, resolveProgram } = require('./shell-env');
const progress = require('./progress');
const updates = require('./updates');
const { Backend, findPython, repositoryRoot } = require('./backend');
const { Secrets, SecretError } = require('./secrets');
const { Settings, HANDS_OFF } = require('./settings');
const { Terminals } = require('./terminals');
const { Worker } = require('./worker');
const { AiSessions } = require('./ai-sessions');
const { Workspace, key: workKey } = require('./workspace');
const preflight = require('./preflight');
const preview = require('./preview');
const { BrowserPane, PARTITION: BROWSER_PARTITION } = require('./browser-pane');
const { ChromePane, findSystemChrome } = require('./chrome-pane');
const { ScholarGuard } = require('./scholar-guard');
const { BrowserBridge } = require('./browser-bridge');
const serverBridge = require('./server-bridge');
const { ServerTools } = require('./server-tools');
const browserAgent = require('./browser-agent');
const deepResearch = require('./deep-research');
const aiWebSearch = require('./ai-web-search');
const attachmentsMod = require('./attachments');
const arena = require('./arena');
const library = require('./library');
const libraryShelf = require('./library-shelf');
const { LibraryTexts } = require('./library-texts');
const customRoles = require('./custom-roles');
const habits = require('./habits');
const share = require('./share');
const { GitHub } = require('./github');
const { Usage, QUOTA, IN_SESSION } = require('./usage');
const quota = require('./quota');
const { QuotaReadings } = require('./quota-readings');
const { QuotaPlan, requestsOf } = require('./quota-plan');
const quotaMap = require('./quota-map');
const costs = require('./costs');
const difficulty = require('./difficulty');
const trackRecord = require('./track-record');
const maintenance = require('./cleaner');
const { Patrol } = require('./patrol');
const { districtView, districtReport, patrolId } = require('./attention');
const decisionCards = require('./decision-cards');
const pendingCards = require('./pending-cards');
const cardPush = require('./card-push');
const { IdeaInbox } = require('./idea-inbox');
const doing = require('./doing');
const ideaActions = require('./idea-actions');
const guideExperts = require('./guide-experts');
const { districtInquiry, handover } = require('./floor-mail');
const askAcross = require('./ask-across');
const floorTalk = require('./floor-talk');
// a floor's level (1F, 2F…) as floors.list numbers them; floors.floor() returns the stored floor, which has none
const floorLevel = (folder, f) => { try { return building.floors.list(folder).find(x => x.id === f.id)?.level ?? null; } catch { return null; } };
const { MonthlyBudget } = require('./budget');
const modelInfo = require('./model-info');
const { PermitStore, KINDS: PERMIT_KINDS, LEARNABLE: PERMIT_LEARNABLE } = require('./permits');
const RoutineWork = require('./routine-work');
const { buildingBrief, districtBrief, experimentCard, answerExperiment, floorScope } = require('./neighborhood');
const deliveryEta = require('./renderer/delivery-eta');
const { PhoneLink, PhoneLinkError, askAssistant, foundProject, projectId, requestView } = require('./phone');
const { Tailnet, LOGIN_PREFIX: TAILSCALE_LOGIN } = require('./tailnet');
const launch = require('./launch');
const obsidian = require('./obsidian');
const { Memory, PreferenceError } = require('./memory');
const { ProjectStore, ProjectStoreError } = require('./project-store');
const coordinator = require('./coordinator');
const coordinatorChoice = require('./coordinator-choice');
const { rentalQuote, thresholdLines } = require('./research');
const answerParts = require('./renderer/answer-parts');
const { role } = require('./roles');
const requestSplit = require('./request-split');
const requestScope = require('./request-scope');
const outlineGaps = require('./outline-gaps');
const intents = require('./assistant-intents');
const ideaGuide = require('./idea-guide');
const contextRules = require('./context-rules');
const snooze = require('./request-snooze');   // 「这条先放 3 天」
const riskClassifier = require('./risk-classifier');
const { Notifier } = require('./notify');
const reportDigest = require('./report-digest');
const floorActions = require('./floor-actions');
const slashCommands = require('./slash-commands');
const swarmPlan = require('./swarm');
const swarmIntent = require('./swarm-intent');   // 「第三章分头写」「蜂群都停了吧」said in plain words
const { SwarmStore } = swarmPlan;
const { HeldWork } = require('./held-work');
const stopWords = require('./stop-words');
// The person started this request again (a button, a choice made, 「继续」): nothing holds it any more.
function goAhead(request) { heldWork?.release(request); }
const { SwarmRouter, effectiveParallel } = require('./swarm-router');
const swarmRouter = new SwarmRouter();
let swarmStore = null;   // which requests were sent with /swarm, and how many at once (swarm.js)
// scope: the step asking ('modules', 'chapters', 'forks', 'seeds'); a swarm said for one step only is not used by the others (swarm.js)
const swarmFor = (id, scope = null) => (swarmStore ? swarmStore.get(id, scope) : null);
const requestTuning = require('./request-tuning');
let quotaPlan = null;     // 额度够不够做完、提前换谁 (quota-plan.js, drawn by renderer/quota-river.js)
let tuningStore = null;   // /model /effort /plan on one request (request-tuning.js)
const tuningOf = id => (tuningStore && typeof id === 'string' ? tuningStore.get(id) : null);
const neighborhoodGuild = require('./neighborhood-guild');
const diagnostics = require('./diagnostics');
const { execFile } = require('node:child_process');

if (process.env.SUPER_AGENT_USER_DATA) app.setPath('userData', process.env.SUPER_AGENT_USER_DATA);   // tests and portable use

// One app per data folder: a second launch (another click on the icon) brings the open window back instead of starting a second
// process that would share the same work copies and settings.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;   // nothing below runs in the second process: no window, timer, backend or IPC handler
}
app.on('second-instance', () => {
  if (!window || window.isDestroyed()) return;   // still starting: the first window shows itself when ready
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

const diagnosticsLog = new diagnostics.DiagnosticLog(path.join(app.getPath('userData'), 'logs'));
diagnostics.installCrashGuards({
  log: diagnosticsLog,
  app,
  getWindow: () => window,
  send: (channel, payload) => send(channel, payload),
});

// The installed app carries its own Python, Node.js (with npm) and Git (docs/desktop-installer.md): it uses only those, never asks for
// administrator rights and never changes what is installed on the computer. The AI programs the user installs go to the app's own
// npm folder. In development (not packaged) the computer's own programs are used, as before.
function useBundledRuntimes() {
  if (!app.isPackaged) return null;
  const root = path.join(process.resourcesPath, 'runtimes');
  // macOS (docs/desktop-installer.md): the app carries no runtimes yet; it uses the computer's own Python 3.10+ (Homebrew's is
  // found even though an app opened from the Finder does not get the terminal's PATH) and Git; the AI programs are found as the
  // user's login shell finds them.
  if (!fs.existsSync(root)) return { root: null, backend: path.join(process.resourcesPath, 'backend') };
  const npmPrefix = path.join(app.getPath('userData'), 'npm-global');
  fs.mkdirSync(npmPrefix, { recursive: true });
  const node = path.join(root, 'node');
  const gitCmd = path.join(root, 'git', 'cmd');
  const bash = path.join(root, 'git', 'bin', 'bash.exe');
  const before = process.env.PATH || process.env.Path || '';
  process.env.PATH = [node, npmPrefix, before, gitCmd].filter(Boolean).join(path.delimiter);   // node and the AI programs first; Git last
  process.env.NPM_CONFIG_PREFIX = npmPrefix;
  process.env.SUPER_AGENT_PYTHON = path.join(root, 'python', 'python.exe');
  if (fs.existsSync(bash)) process.env.CLAUDE_CODE_GIT_BASH_PATH = bash;   // Claude Code on Windows needs Git Bash
  return { root, backend: path.join(process.resourcesPath, 'backend') };
}
const bundled = useBundledRuntimes();

// The notes (项目笔记、经验、灵感箱、专家公寓) are plain Markdown files in a folder the user picks; Obsidian is only a nicer way to
// open that folder, never needed.
const NOTES_FOLDER_WORDS = '笔记是普通的 Markdown 文件，任何文件夹都行，没装 Obsidian 也照样能用。装了 Obsidian 的话，选它的仓库文件夹，就能在 Obsidian 里直接看。';
// The picker opens at the user's Obsidian vault when Obsidian knows one (obsidian.js knownVaults).
function notesStart() { const v = obsidian.knownVaults()[0]; return v ? { defaultPath: v } : {}; }
const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const SKETCH_URL = new URL('sketch.html', PAGE_URL).href;
let window = null;
let backend = null;
let settings = null;
let secrets = null;
let terminals = null;
// What the update checks ask of the network (Antigravity's release manifest). Electron's fetch follows the system's proxy settings;
// SUPER_AGENT_OFFLINE=1 (tests) asks nothing.
const updateFetch = (url, init) => (process.env.SUPER_AGENT_OFFLINE === '1' ? Promise.reject(new Error('offline')) : net.fetch(url, init));
const watchDownloads = new Map();   // terminal id -> the watcher of its download (progress.js)
function stopWatching(id) { const w = watchDownloads.get(id); if (w) { w.stop(); watchDownloads.delete(id); } }
const terminalOf = new Map();   // provider id -> terminal id (one terminal per provider)
const followed = new Map();     // terminal id -> { feed(data), exit(code) }: an install or update the app follows (updates.js)
let updateQueue = null;         // several installs and updates, at most three at once (updates.js)
// Updates still going: written down so that, if the app is closed part way, the next start checks those programs (updates.pendingStore).
const updatesPending = updates.pendingStore(path.join(app.getPath('userData'), 'updates-pending.json'));
let quittingMidUpdate = false;  // the person chose to quit while an update was running
const { PlanningProgress, reviewRunner } = require('./planning-progress');
const planningProgress = new PlanningProgress({
  providerName: id => providers.provider(id).name,
  emit: (payload, key, event) => {
    if (event === 'output') sendProgress('outline:progress', key, payload);
    else {
      const pending = progressPending.get(key);
      clearProgress(key);
      if (pending) send('outline:progress', pending.payload);
      send('outline:progress', payload);
      tellPhone('outline', payload.request);
    }
  },
});
const planning = new Map();     // request id (or request id + NUL + AI id, for a second opinion) -> AbortController of the AI running for it
let worker = null;              // the requests being worked on (worker.js), each with its modules side by side
let permits = null;             // what the user approved, their habits and the quota throttle (permits.js)
let phone = null;               // the phone link (phone.js, docs/mobile.md): off until the user first connects a phone
let tailnet = null;             // 在外面也能用: the app's own Tailscale node giving the phone link a public https address (tailnet.js)
let awake = null;               // the power save blocker held while work runs, so the computer does not fall asleep under it
let closing = false;            // the user closed the app while a step runs: it finishes, then the app quits
let closeNow = false;
const liveQuota = new QuotaReadings(id => quota.read(id, quotaDeps()));
let boardHistory, modelSamples;
let usage = null;               // how much the app has used each AI (usage.js)
let quotaUsage = null;          // how much of a subscription window one run takes, learnt from the app's own runs (quota-value.js)
let shadowLog = null;           // the quota view recorded next to each real dispatch (quota-value.js), for comparing later
let budget = null;
let patrol = null;
let cleaner = null;
let scorecard = null;           // how each AI did on each kind of work here (costs.js)
let track = null;               // why a module was moved by its record, and which habits were asked about (track-record.js)
let modelChoices = null;        // the user's own changes to who does each kind of task, weighed against the public table (model-choices.js)
let localLibrary = null;        // your module library, on this computer only (library.js)
let publicShares = null;
let shareOffers = null;         // 分享到愚公: made ready in the background, asked with one card, sent with one click (share-offers.js)
let stillOpen = async () => [];  // a project's requests that are not finished yet; set where the routing helpers live
// Sharing without a GitHub account goes through the owner's inbox (yugong-inbox.js); its key lives in the data folder.
let inboxStore = null;
function yugongInbox() {
  return inboxStore ??= new (require('./yugong-inbox').Inbox)(path.join(app.getPath('userData'), 'yugong-inbox-key.json'), { fetch: (url, init) => updateFetch(url, init) });
}
// Anonymous shares are followed through GitHub's public API (no sign-in).
async function publicGitHub(endpoint) {
  const res = await updateFetch('https://api.github.com/' + endpoint, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error('公共库的检查结果暂时读不到，请稍后重试');
  return res.json();
}
let catalog = null;             // the public module library, downloaded from GitHub and checked (library.js)
let libraryTexts = null;        // its full texts kept here, for every AI step to look in first (library-texts.js)
let habitStore = null;        // the team's rules, grown from what the user keeps asking for (habits.js)
let pushward = null;            // 手机灵动岛：任务换段时推到 PushWard App (pushward.js)
let deskIsle = null;            // 灵动岛 on the desktop while the person is in another program (desk-isle.js)
let aligner = null;             // 总管主动对齐: a change in one part of a project reaches the other work going on (align.js)
let memoryPage = null;          // the Memory page: what is kept, forgetting it, and saying it once when something new is (memory-page.js)
let memory = null;              // 项目记忆: what the user likes, carried into the next project (memory.js)
let projectStore = null;        // 持续项目总管、常驻简报、有上限项目记忆与协作节奏 (project-store.js)
const coordRunning = new Set(); // project folders currently running a Coordinator triage turn
let launches = null;            // 做完能直接用: the projects opened from the delivery card (launch.js)
let previewLaunches = null;     // 沙盒先试玩: isolated preview launcher before applying to project folder
let artifacts = null;           // 自动截图与页面报错体检制品 (preview.js)
let works = null;               // 作品页：各项目交付的东西 (works.js)
let designs = null;             // 私有设计稿存档与版本墙 (design-actions.js)
let attachments = null;         // 用户贴入的参考图与截图反馈 (attachments.js)
let arenaStore = null;          // 双 AI 赛马比选记录 (arena.js)
const arenaControllers = new Map();
let shelf = null;   // projects taken off the list and put back (project-shelf.js)
let quotaStarts = null;         // 花了多少: each request's quota readings from when its work started ({file, data: {request: {at, readings}}})
let roleStore = null;           // the user's own roles (custom-roles.js)
let ideaInbox = null;           // the ideas and project cards (idea-inbox.js)
let haltNotes = null;           // 停住了马上在聊天里说一声 (halt-notes.js)
let mender = null;              // 出错时让 AI 诊断、换办法 (mender.js)
let heldWork = null;            // what the person said to stop, until they say to go on (held-work.js)
let troubles = null;            // 出错先自己修，修不好才出图 (trouble-actions.js)
let serverTools = null;         // the person's servers for the AIs (server-tools.js)
let building = null;            // the floors of each project and its research floors (floor-actions.js)
let github = null;              // 项目放在 GitHub 上: repositories, pull requests and 合并 (github.js)

// 出错先自救: the AIs that may take over a module whose checks keep failing, best writer first (connected, not held back).
function feasibleJob(job, mode = 'write') {
  if (nearlyOut(job.provider)) return false;
  if (costs.billingOf(job.provider) !== 'metered' || !budget) return true;
  const exposure = (costs.rateOf(job.provider, job.model) * planner.timeoutFor(mode)) / 60000;
  return !budget.terms(Math.ceil(exposure * 100) / 100).exceeds;
}
function rescueHelpers() {
  if (!settings) return [];
  const held = new Set(throttledProviders());
  const own = new Set(providers.standing(connectedAgents()).map(a => a.id));   // API 直连 is never turned to unasked
  // taking over is always a step up: a provider without a stronger model does not rescue
  const list = providers.RANKING.write.filter(id => settings.available.includes(id) && usable(id) && !held.has(id) && providers.hasHardModel(id))
    .map(id => ({ provider: id, model: providers.modelFor(id, 'hard') })).filter(job=>feasibleJob(job) && own.has(job.provider));
  const ordered = costs.orderHelpers(list, { mode: settings.dispatchMode, ranking: providers.RANKING.write, scorecard:scorecard?.cells.available?null:scorecard, quotas: liveQuota.forRouting(quota.LIVE) });
  if (ordered.length) dispatchShadow('rescue', ordered[0], ordered.map(j => ({ ...j, mode: 'write' })), { task: { role: 'rescue' } });
  return ordered;
}

// Exact-cell history is applied after the outline exists. Only the legacy fallback uses pooled provider history.
function costWords(id) {
  return costs.costNote(id, liveQuota.forRouting(quota.LIVE)[id] || null) + (scorecard && !scorecard.cells.available ? scorecard.line(id) : '');
}

// The rules for handing out modules by cost, for the planning AI (the dial, try-outs of kinds of work with too few records).
function dispatchPolicy() {
  const ids = agents().map(a => a.id);
  const lines = costs.policy(settings.dispatchMode, {
    untried: scorecard ? scorecard.untried(ids) : [],
    metered: ids.some(id => costs.billingOf(id) === 'metered'),
  });
  // the user's own changes to who does a kind of task come first (model-choices.js); the planner takes at most 10 lines
  const own = modelChoices ? modelChoices.policyLines(providerNames(), 4, leftHabit) : [];
  return [...own, ...lines].slice(0, 10);
}
const providerNames = () => Object.fromEntries(providers.PROVIDERS.map(p => [p.id, p.name]));

// 每周账单: what the last 7 days cost (about), what that saved, who did best.
function weeklyBill() {
  const names = Object.fromEntries(providers.PROVIDERS.map(p => [p.id, p.name]));
  return costs.weeklyBill(usage ? usage.runs : [], scorecard, { names });
}

// 花了多少: the quota readings when a request's work first started (kept on this computer; compared with the readings at the end).
function noteQuotaStart(request) {
  if (!quotaStarts || quotaStarts.data[request]) return;
  const entry = { at: Date.now(), readings: {} };
  quotaStarts.data[request] = entry;
  const ids = quota.LIVE.filter(id => settings.available.includes(id) && ready(id));
  Promise.all(ids.map(id => liveQuota.read(id).then(r => { if (r && r.status === 'ok') entry.readings[id] = r; }).catch(() => {})))
    .then(() => {
      const keep = Object.entries(quotaStarts.data).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
      quotaStarts.data = Object.fromEntries(keep);
      try { writeStateJson(quotaStarts.file, quotaStarts.data); } catch { /* a convenience */ }
    });
}

// 做完能直接用: how the delivered project opens, and the file to double-click next time (when the app wrote it).
function openerOf(folder, request, files) {
  const plan = launch.detect(folder, files);
  if (plan.kind === 'none') return null;
  const made = launch.launcherFor(folder, plan);
  const launcher = made && fs.existsSync(path.join(folder, made.file)) ? made.file : null;
  return { kind: plan.kind, words: plan.words, how: plan.how, file: plan.file || null, launcher, running: launches ? launches.view(request) : null };
}

// The providers held back now (worker.js asks before every step). Readings older than 5 minutes are refreshed in the background for the
// providers that are working, so a quota that runs low is noticed while the work goes on.
function throttledProviders() {
  if (!worker || !settings) return [];
  for (const id of worker.runningProviders()) {
    if (quota.LIVE.includes(id) && settings.available.includes(id)) liveQuota.readFresh(id, 30000).catch(() => {});
  }
  const available = quota.LIVE.filter(id => settings.available.includes(id));
  return liveQuota.throttled(available, id => permits.lifted(id), tellThrottled);
}

function broadcastThrottleChange() {
  const folder = projectInfo()?.folder || null;
  send('floors:changed', { folder });
  tellPhone('requests', null);
}

function tellThrottled(id, low) {
  const name = providers.provider(id).name;
  if (settings && settings.autopilot) {
    permits.note({ category: 'throttle', folder: null, request: null, decision: 'auto',
      words: name + ' 额度剩 ' + Math.round(low.left) + '%（' + low.label + '），省心托管已静默降为一次一步' });
    permits.save();
    send('permits:changed', { quietThrottle: { provider: id, name, left: Math.round(low.left), label: low.label } });
    broadcastThrottleChange();
    return;
  }
  broadcastThrottleChange();
  if (!window || window.isDestroyed()) return;
  askDialog.showMessageBox(window, {
    type: 'info', buttons: ['知道了', '解除限流'], defaultId: 0, cancelId: 0, noLink: true,
    message: name + ' 的额度只剩 ' + Math.round(low.left) + '%（' + low.label + '），已改为一次只做一个模块',
    detail: '其他 AI 照常同时做。额度恢复后自动取消限流。\n点“解除限流”的话，到这个额度重置前都不再限流；也可以在“授权记录”里随时切换。',
  }).then(answer => {
    if (answer.response === 1) {
      permits.lift(id, low.resetsAt || Date.now() + 5 * 3600 * 1000);
      if (worker) worker.wake();
    }
    send('permits:changed', {});
    broadcastThrottleChange();
  }).catch(() => {});
}

function fromOurPage(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && frame.url === PAGE_URL && event.sender === (window && window.webContents);
}

// How quota.js reaches things: Electron's own network stack (it follows the system proxy, as a browser does), the files the vendors'
// programs keep, the macOS keychain through Apple's `security` tool, and agy as the user's login shell finds it.
const claudeRefreshState = { at: 0, pending: null };
function quotaDeps() {
  const capture = (file, args, { env = process.env, timeout = 10000 } = {}) => new Promise(resolve => {
    execFile(file, args, { env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
  return {
    fetch: (url, init) => net.fetch(url, init),
    readFile: file => fs.promises.readFile(file, 'utf8'),
    readKeychain: async service => {
      const r = await capture('/usr/bin/security', ['find-generic-password', '-s', service, '-w']);
      return r.error ? null : r.stdout.trim();
    },
    refreshClaude: async () => {
      if (process.env.SUPER_AGENT_OFFLINE === '1') return false;
      if (claudeRefreshState.pending) return claudeRefreshState.pending;
      if (Date.now() - claudeRefreshState.at < 5 * 60 * 1000) return false;
      claudeRefreshState.at = Date.now();
      claudeRefreshState.pending = (async () => {
        const where = await resolveProgram(providers.commandOf('claude'));
        if (!where || where.shell) return false;
        const r = await capture(where.file, ['-p', '.', '--model', 'haiku', '--tools', '', '--strict-mcp-config',
          '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands',
          '--no-session-persistence', '--output-format', 'json'], {
          timeout: 20000,
          // the subscription sign-in only: a stray API key would bill the call and refresh nothing
          env: (({ ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...rest }) => ({ ...rest, PATH: where.path }))(providers.childEnv('claude', null, process.env)),
        });
        return !r.error;
      })().finally(() => { claudeRefreshState.pending = null; });
      return claudeRefreshState.pending;
    },
    runAgy: async (args, timeout) => {
      const where = await resolveProgram(providers.commandOf('antigravity'));
      if (!where || where.shell) return null;
      const r = await capture(where.file, args, { timeout,
        env: { ...providers.childEnv('antigravity', null, process.env), PATH: where.path, ...quota.AGY_ENV } });
      return r.stdout || r.stderr ? { stdout: r.stdout, stderr: r.stderr } : null;
    },
  };
}

async function syncCliLogins({ onlyProvider = null, allowOffline = false } = {}) {
  if (!settings || (!allowOffline && process.env.SUPER_AGENT_OFFLINE === '1')) return false;
  const deps = { ...quotaDeps(), env: process.env, home: app.getPath('home'), platform: process.platform };
  let changed = false;
  if ((!onlyProvider || onlyProvider === 'claude') && !settings.connected('claude')) {
    const creds = await quota.readClaudeCredentials(deps).catch(() => null);
    if (creds && creds.token) {
      settings.setConnected('claude', true);
      changed = true;
    }
  }
  if ((!onlyProvider || onlyProvider === 'codex') && !settings.connected('codex')) {
    const auth = await quota.readCodexAuth(deps).catch(() => null);
    if (auth && (auth.token || auth.apiKey)) {
      settings.setConnected('codex', true);
      changed = true;
    }
  }
  return changed;
}

// What the page reads to draw itself: answered from what the app has stored, so it need not wait for the login shell (aiKnown). Every
// other call may start a program and does wait.
const READS = new Set(['app:state', 'ask:ready', 'requests:list', 'projects:list', 'project:switch', 'project:hub',
  'floors:list', 'floors:backstage', 'room:page', 'status:get', 'ideas:card', 'isle:desk', 'isle:desk-on', 'share:auto', 'app-update:status']);
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromOurPage(event)) throw new Error('refused');
    try {
      if (!loginRead && !READS.has(channel)) await aiKnown;
      return await fn(...args);
    } catch (error) {
      if (error && error.message !== 'refused' && !(error instanceof SecretError)) {
        diagnosticsLog.record('ipc_error', { error, meta: { channel } });
      }
      if (error instanceof SecretError) throw new Error(error.message);
      throw error;
    }
  });
}

function directoryExists(folder) {
  try { return Boolean(fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()); } catch { return false; }
}

function projectInfo() {
  const folder = settings.project;
  if (!folder || !directoryExists(folder)) return null;
  return { folder, id: projectId(folder), name: path.basename(folder) || folder };
}

function ready(id) {
  const p = providers.provider(id);
  if (p.method === 'http') return Boolean(settings.directApi && secrets.has(keySlot(settings.directApi)));
  return p.method === 'apikey' ? secrets.has(id) : settings.connected(id);
}

// AI programs that are there but cannot start (an install or update cut off half way): seen when the app looks for them
// (providers.detect) or when a run dies at once with the signs of it (planner.brokenRun). Work is not handed to them; another AI
// takes over, and the AI 助手 drawer offers to put them back. Cleared when a later look finds the program working.
const brokenAI = new Map();   // provider id -> 'killed' | 'failed' | 'run'
function usable(id) { return ready(id) && !brokenAI.has(id); }
// AI programs that were looked for and not found (an AI picked in ① but not installed yet): the recommendation passes over them while
// another the user has fits, so a default job never goes to a program that is not there (providers.recommend).
const missingAI = new Set();
function noteDetected(found) {
  for (const d of [].concat(found || [])) {
    if (!d || !d.id) continue;
    if (d.installed && d.broken) brokenAI.set(d.id, d.broken); else brokenAI.delete(d.id);
    if (d.installed === false && providers.provider(d.id).method !== 'apikey') missingAI.add(d.id); else missingAI.delete(d.id);
  }
}
const recommendNow = () => providers.recommend(settings.available, { missing: [...missingAI] });
// A job filled in by default (not chosen by the user) follows the recommendation again once a look shows its program is missing.
function refillDefaultRoles() {
  const pinned = settings.pinnedRoles;
  const recommended = recommendNow();
  for (const r of providers.ROLES) {
    const now = settings.roles[r.id];
    const rec = recommended[r.id] && recommended[r.id].provider;
    if (!pinned[r.id] && typeof now === 'string' && missingAI.has(now) && rec && rec !== now) settings.setRole(r.id, rec, { pinned: false });
  }
}
const brokenWords = id => providers.provider(id).name + ' 的程序没装完整，打不开了，请在「AI 助手」里点「重装」';

// 待你处理 the person has already looked at (attention.js): entry id -> when. An id no longer on the list is forgotten, so the same
// thing happening again later shows again.
const attentionSeen = { file: null, data: {} };
function seenStore() {
  if (!attentionSeen.file) {
    attentionSeen.file = path.join(app.getPath('userData'), 'attention-seen.json');
    try { const v = JSON.parse(fs.readFileSync(attentionSeen.file, 'utf8')); attentionSeen.data = v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { attentionSeen.data = {}; }
  }
  return attentionSeen;
}
function markSeen(ids, current) {
  const store = seenStore();
  const live = new Set(current);
  for (const id of Object.keys(store.data)) if (!live.has(id)) delete store.data[id];
  for (const id of ids) if (live.has(id)) store.data[id] = Date.now();
  try { fs.writeFileSync(store.file, JSON.stringify(store.data)); } catch { /* kept for this run */ }
}

function districtInputs() {
  const expertDrafts = Object.entries(building?.experts?.data?.drafts || {}).map(([id, d]) => ({
    id,
    name: String(d.name || '未命名专家').slice(0, 60),
    triggers: Array.isArray(d.triggers) ? d.triggers.slice(0, 4).map(t => String(t).slice(0, 40)) : [],
    checks: Array.isArray(d.checks) ? d.checks.slice(0, 4).map(c => ({ level: c.level === 'must' ? 'must' : 'advice', text: String(c.text || '').slice(0, 80) })) : [],
  }));
  return { seen: seenStore().data, troubles: troubles?.views() || [], projectCards: ideaInbox?.waiting() || [], snoozed: projectStore ? projectStore.snoozedNow() : {}, districtName:settings.districtName, budget:budget.view(), patrol:patrol?.items || [], patrolAt:patrol?.at || null, cleaner:cleaner?.view() || null, expertDrafts,
    planningNow:[...planning.keys()].filter(k => !k.includes('\u0000') || k.includes('\u0000refine:')).map(k => k.split('\u0000')[0]) };
}

// The same for this computer's own page, with what only its cards can settle: the questions the projects' 总管 asked in the conversation,
// the price of a paid round and what a waiting roadmap says. Never sent to a page as it is (rentOf and roadOf are functions).
const ASKED_LATELY_MS = 7 * 24 * 3600 * 1000;
function questionsNow() {
  const choices = !projectStore ? [] : settings.projects.flatMap(folder => {
    const m = coordinatorChoice.waiting(projectStore.get(folder).messages);
    return m && Date.now() - m.at < ASKED_LATELY_MS ? [{ project: projectId(folder), id: m.id, ...m.choice }] : [];
  });
  const lab = request => building?.research?.peek(request) || null;
  return { ...districtInputs(), choices,
    rentOf: request => {
      const s = lab(request), q = s?.machine ? rentalQuote(s, building.research.machineStore.get(s.machine), budget) : null;
      return q && { words: q.words, version: q.version };
    },
    roadOf: request => {
      const r = lab(request)?.roadmap;
      return r ? [r.goal, r.thresholds?.length ? '做到算成：\n' + thresholdLines(r.thresholds) : ''].filter(Boolean).join('\n') : null;
    } };
}

// The phone reads the project and live activity. Desktop-only settings and usage reports are built when the desktop asks for them.
function activityState() {
  return { project: projectInfo(), handsOff: settings.handsOff, working: worker ? worker.current() : [], ...districtInputs() };
}

function appState() {
  const activity = activityState();
  const available = settings.available;
  const custom = roleStore ? roleStore.list() : [];
  return {
    ...activity,
    professional: projectStore?.projects[settings.project]?.professional || { enabled: false, floors: {} },
    autopilot: settings.autopilot,
    directApi: settings.directApi,
    providers: providers.PROVIDERS.map(p => ({
      id: p.id, name: p.name, vendor: p.vendor, account: p.account, method: p.method, vision: p.vision, note: p.note || null, needsNpm: providers.needsNpm(p.id),
      chosen: available.includes(p.id), ready: ready(p.id), broken: brokenAI.get(p.id) || null, strengths: providers.strengths(p.id),
    })),
    roles: providers.ROLES.map(r => ({ id: r.id, name: r.name, provider: settings.roles[r.id] })),
    research: settings.roles.research || null,
    personalRouting: settings.personalRouting,
    researchModelTurnedDown: Boolean(settings.roles.research?.model && planner.modelTurnedDown(settings.roles.research.provider, settings.roles.research.model)),
    recommendation: recommendNow(), checkingAI: !loginRead,
    keychain: secrets.available(), modelStore:settings.modelStore,
    usage: usage ? usage.summary() : {}, usageKinds: usage ? usage.kinds() : [],
    modelChoices: modelChoices ? modelChoices.summary(providerNames()) : [],
    dispatchMode: settings.dispatchMode,
    bill: weeklyBill(),
    customRoles: custom,
    planRole: planningRole() ? settings.planRole : null,
    critics: settings.critics.filter(id => ready(id)),
    critiquingNow: [...planning.keys()].filter(k => k.includes('\u0000') && !k.includes('\u0000refine:'))
      .map(k => ({ request: k.split('\u0000')[0], provider: k.split('\u0000')[1] })),
    starters: customRoles.STARTERS.map(r => ({ ...r, mine: custom.some(x => x.id === r.id || x.name === r.name) })),
    rules: habitStore ? [...habitStore.rules] : [],
    habit: habitStore ? habitStore.suggestion() : null,
    preferences: memory ? memory.list() : [],
    gotchas: memory && activity.project ? memory.listGotchas(activity.project.folder) : [],
    teamGaps: teamGaps(custom),
  };
}

let notifier = null;            // background OS notifications when work finishes or needs the user (notify.js)
const progressPending = new Map();   // key -> { timer, channel, payload } for coalescing high-frequency stdout progress chunks
const PROGRESS_COALESCE_MS = 80;

// 待你处理一有就发 (card-push.js): anything that can bring a new entry (these channels, and what tellPhone hears) looks again shortly
// after; set up in registerActions.
const CARD_PUSH_DELAY_MS = 1500;
const CARD_PUSH_CHANNELS = new Set(['research:changed', 'floors:changed', 'work:event', 'patrol:changed', 'budget:changed', 'permits:changed']);
let cardPushCheck = null;     // async () => void: every project, each new 待你处理 sent as its own card
let cardPushTimer = null, cardPushRunning = false, cardPushAgain = false;
function cardPushSoon() {
  if (!cardPushCheck || cardPushTimer) return;
  cardPushTimer = setTimeout(async () => {
    cardPushTimer = null;
    if (cardPushRunning) { cardPushAgain = true; return; }
    cardPushRunning = true;
    try { await cardPushCheck(); } catch { /* the next change or the minute tick looks again */ }
    finally {
      cardPushRunning = false;
      if (cardPushAgain) { cardPushAgain = false; cardPushSoon(); }
    }
  }, CARD_PUSH_DELAY_MS);
  cardPushTimer.unref?.();
}

// 对话框里的权限请求 (chat-ask.js): every question that needs the person's yes is a card above the chat box, answered only after
// a real click or key there (input-event below); before the page has mounted the card it is the native dialog, as before.
const decisionLog = require('./decision-log').create({ file: path.join(app.getPath('userData'), 'decisions.json') });   // 决定账本·项目这一级
const chatAsk = require('./chat-ask').create({ dialog, getWindow: () => window, send: (c, p) => send(c, p), onChange: () => { tellPhone('asks', null); deskIsle?.refresh(); },
  onDesk: () => Boolean(deskIsle?.showing()),   // the capsule on the desktop asks it there
  onAnswer: (view, index, via) => { const p = projectInfo(); if (p && decisionLog.add(p.folder, view, index, via)) send('floors:changed', { folder: p.folder }); } });
const askDialog = chatAsk.dialog;

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
  if (channel === 'ai:notice' || channel === 'share:news') deskIsle?.say(typeof payload === 'string' ? { text: payload } : { text: payload?.words || payload?.text, tone: payload?.tone });   // what became of a tap there is said there too
  if (CARD_PUSH_CHANNELS.has(channel) && !(channel === 'work:event' && payload && payload.kind === 'progress')) { cardPushSoon(); pushward?.soon(); }
  if (channel === 'research:changed' || channel === 'floors:changed') { tellPhone('requests', payload && payload.request); noteFinished(payload); }
  if (channel === 'coordinator:changed') tellPhone('messages', null);   // the project conversation on the phone too
}

function sendProgress(channel, key, payload) {
  const entry = progressPending.get(key);
  if (entry) {
    if (channel === 'outline:progress' && entry.payload.text) payload = { ...payload, text: (entry.payload.text + (payload.text || '')).slice(-4000) };
    entry.channel = channel;
    entry.payload = payload;
    return;
  }
  const next = { channel, payload, timer: null };
  next.timer = setTimeout(() => {
    progressPending.delete(key);
    send(next.channel, next.payload);
  }, PROGRESS_COALESCE_MS);
  progressPending.set(key, next);
}

function clearProgress(key) {
  const entry = progressPending.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  progressPending.delete(key);
}

// The AIs the planning AI may hand modules to: those the user has and has connected, each with the models it can use (the verified
// presets; otherwise the program's own default) and what it is good at. The same list checks the AI's answer (local_planner).
// A model one of the user's roles names (custom-roles.js) is added to that AI's list, so a role with a fixed AI can be followed.
// An AI whose subscription is all but used up (10% or less of its tightest window left, and the person did not say to keep using it in
// 授权记录) is not handed new work while at least two others can write and check (2026-11-28: Claude at 2% still got a whole survey
// floor). With fewer it stays, put last, so a person with one or two AIs still gets work done; the work it has begun finishes.
// An AI that failed twice in a row is left out of new research, survey and writing work for half an hour (2026-11-29: DeepSeek
// failed at once every time and was still picked first as the 执行员, then handed over). A run that works clears it.
const FAILED_TWICE_MS = 30 * 60 * 1000;
const recentFailures = new Map();   // provider id -> { count, at }
function noteFailure(id) {
  const id0 = providers.canonical(id), f = recentFailures.get(id0);
  recentFailures.set(id0, { count: (f && Date.now() - f.at < FAILED_TWICE_MS ? f.count : 0) + 1, at: Date.now() });
}
function coolingDown(id) {
  const f = recentFailures.get(providers.canonical(id));
  return Boolean(f) && f.count >= 2 && Date.now() - f.at < FAILED_TWICE_MS;
}
const NEARLY_OUT = 10;
function nearlyOut(id) {
  const low = liveQuota.low(id);
  return Boolean(low) && low.left <= NEARLY_OUT && !(permits && permits.lifted(id));
}
// The AIs work is handed to now; connectedAgents() is every connected one (what the page lists, what the person may pick by name).
// An AI nearly out of quota is left out only while two others can really work now: one resting after two failures in a row
// (coolingDown) does not count as spare (2026-12-01 review: Codex resting and Gemini at 5% left the writing review with Codex alone).
// API 直连 is left out as well, unless the person chose it for the seat being filled (named) or it is the only one (providers.standing).
function agents(named = []) {
  return workPool(providers.standing(connectedAgents(), { named }), { nearlyOut, coolingDown }).agents;
}
// Whom the person themselves put on these jobs (a job filled in by default is nobody's choice).
const pinnedOn = (...jobs) => jobs.filter(r => settings.pinnedRoles[r]).map(r => settings.roles[r]);
function connectedAgents() {
  const connected = providers.PROVIDERS.filter(p => settings.available.includes(p.id) && usable(p.id));
  const roles = connected.length && roleStore ? roleStore.list() : [];
  return connected.map(p => {
    if (p.method === 'http') {
      const { model } = settings.directApi;
      return { id: p.id, name: p.name, strengths: costWords(p.id), models: [{ model, label: model.slice(0, 60) }] };
    }
    const models = providers.MODELS[p.id] ? providers.MODELS[p.id].options.map(([model, label]) => ({ model, label }))
      : [{ model: null, label: '默认模型' }];
    for (const r of roles) {
      for (const fixed of r.steps.map(s => customRoles.roleAi(r, s))) {
        if (fixed && fixed.provider === p.id && !models.some(m => m.model === fixed.model) && models.length < 6) {
          models.push({ model: fixed.model, label: fixed.model === null ? '默认模型' : fixed.model + '（角色「' + r.name + '」指定）' });
        }
      }
    }
    return { id: p.id, name: p.name, strengths: (providers.strengths(p.id) + costWords(p.id)).slice(0, 300), models };
  });
}

// The same list for the page: each model also says, in words, what it really is and how hard it thinks (model-info.js).
function agentsShown() {
  return connectedAgents().map(a => {
    const codex = a.id === 'codex' ? codexDefaults() : null;
    return { ...a, models: a.models.map(m => ({ ...m, detail: modelInfo.describe(a.id, m.model, { label: m.label.replace(/（.*）$/, ''), codex }) })) };
  });
}

// What Codex runs with by default (its own settings or its last session), read again at most once a minute.
let codexSeen = { at: 0, value: null };
function codexDefaults() {
  if (Date.now() - codexSeen.at > 60 * 1000) codexSeen = { at: Date.now(), value: modelInfo.codexDefaults() };
  return codexSeen.value;
}

// The roles offered to the planning AI for writing, checking and the extra jobs. A step fixed to an AI that is not connected now is
// left to the planning AI for this outline (the copy the outline keeps says so); the page shows which (teamGaps).
function offeredRoles() {
  return rolesWithTeam(roleStore.list().filter(r => r.steps.some(s => s !== 'plan'))).map(r => r.role);
}

// A role as it can be followed now: {role, gaps: [{step, provider}]}, every step whose AI is not connected handed to the app instead.
function rolesWithTeam(roles) {
  if (!roles.length) return [];
  const have = new Set(agents(roles.flatMap(r => r.steps.map(s => customRoles.roleAi(r, s)?.provider))).map(a => a.id));
  return roles.map(r => {
    const gaps = [], parts = {};
    for (const step of r.steps) {
      const fixed = customRoles.roleAi(r, step);
      const missing = fixed && !have.has(fixed.provider);
      if (missing) gaps.push({ step, provider: providers.provider(fixed.provider).name });
      parts[step] = { task: customRoles.roleTask(r, step), ai: missing ? null : fixed };
    }
    return { role: gaps.length ? customRoles.normalize({ ...r, ai: null, parts }) : r, gaps };
  });
}

// For the page: the user's roles with a step fixed to an AI that is not connected, said in words.
function teamGaps(roles) {
  return rolesWithTeam(roles).filter(x => x.gaps.length).map(({ role: r, gaps }) => ({
    role: r.name, steps: gaps.map(g => g.step),
    text: '「' + r.name + '」' + gaps.map(g => '“' + (customRoles.roleTask(r, g.step) || customRoles.STEP_WORDS[g.step]) + '”').join('、')
      + '指定了 ' + [...new Set(gaps.map(g => g.provider))].join('、') + '，还没连上：先由软件安排别的 AI 来做，连上后自动换回来',
  }));
}

// The role the user chose for planning, if it still exists and is meant for planning.
function planningRole() {
  const chosen = settings && roleStore && settings.planRole ? roleStore.get(settings.planRole) : null;
  return chosen && chosen.steps.includes('plan') ? chosen : null;
}

// The page sends an outline it changed; a module may now name a role the outline does not carry a copy of yet: the copy is the
// user's current role (the outline then fixes that wording when it is approved).
function withRoleCopies(outline) {
  const copies = Array.isArray(outline.roles) ? outline.roles.filter(r => r && typeof r === 'object') : [];
  for (const m of Array.isArray(outline.modules) ? outline.modules : []) {
    const given = m && m.roles && typeof m.roles === 'object' ? m.roles : {};
    for (const id of [given.write, given.review, ...(Array.isArray(given.extra) ? given.extra : [])]) {
      if (typeof id !== 'string' || copies.some(r => r.id === id)) continue;
      const role = roleStore.get(id);
      if (role) copies.push(role);
    }
  }
  const next = { ...outline };
  if (copies.length) next.roles = copies;
  else delete next.roles;
  return next;
}

function roleProvider(roleId, what) {
  const id = settings.roles[roleId];
  if (!id) throw new Error('请先在“AI 助手”里安排谁来' + what);
  if (!ready(id)) throw new Error('请先在“AI 助手”里连接 ' + providers.provider(id).name);
  if (brokenAI.has(id)) {   // cannot start: the next connected AI in this role's ranking takes over
    const have = agents().map(a => a.id);
    const next = (providers.RANKING[roleId] || []).find(x => have.includes(x));
    if (!next) throw new Error(brokenWords(id));
    return next;
  }
  return id;
}

// The second opinion on an outline: preferably not the AI that wrote it (review ranking), otherwise the planner itself.
// One that just failed twice in a row (coolingDown) or has nothing left is skipped while another can check (2026-12-01 simulation: with
// Codex out of quota, every chapter of a paper tried Codex first; research and survey floors already skipped it).
// What each AI did in the last day, for sharing the next piece out (fair-share.js); null: nothing to go by.
const workload = () => (usage ? fairShare.workOf(usage.runs, { inFlight: id => swarmRouter.inFlightOf(id) }) : null);
function critic(plannerId) {
  const have = agents().map(a => a.id).filter(id => id !== plannerId);
  const fit = have.filter(id => !coolingDown(id) && (liveQuota.low(id)?.left ?? 100) > 0);
  const usual = providers.RANKING.review.find(id => fit.includes(id));
  const work = usual && !settings.pinnedRoles.review ? workload() : null;
  if (work) return fairShare.next(usual, fairShare.suited('review', fit), { quotas: liveQuota.forRouting(quota.LIVE), work });
  return usual || providers.RANKING.review.find(id => have.includes(id)) || plannerId;
}

// Every module of the outline must be handed out to an AI the user has connected now.
function checkDispatch(outline) {
  outline.modules.forEach((m, i) => {
    if (!m.dispatch) throw new Error('模块 ' + (i + 1) + '「' + m.name + '」还没分配由谁来做，请点它的“改”分配，或让 AI 再整理一遍');
    for (const job of [m.dispatch.write, m.dispatch.review, ...Object.values(m.dispatch.extra || {})]) {
      if (!settings.available.includes(job.provider) || !ready(job.provider)) {
        throw new Error('模块 ' + (i + 1) + '「' + m.name + '」分给了 ' + providers.provider(job.provider).name + '，但它还没连接；请连接它，或改一下分配');
      }
      if (brokenAI.has(job.provider)) throw new Error('模块 ' + (i + 1) + '「' + m.name + '」分给了 ' + brokenWords(job.provider) + '，或改一下分配');
    }
  });
}

// The whole library for the planning AI to pick from itself (library-shelf.js, 2026-12-19: no pre-picking, no weights). The public
// index is refreshed at most once an hour; when it cannot be reached the cached one, or none, is used.
async function libraryShelfNow() {
  await libraryTexts.ready(12000);
  return libraryTexts.shelf();
}
// A public lesson is named by its content, so once read and checked it never changes.
const lessonCache = new Map();
async function publicLesson(id) {
  if (!lessonCache.has(id)) lessonCache.set(id, await catalog.getLesson(id));
  return lessonCache.get(id);
}

async function reusePackages(ids) {
  const out = [];
  for (const id of ids) {
    try {
      const pkg = localLibrary.get(id) || await catalog.get(id);
      if (pkg) out.push(pkg);
    } catch { /* a module that cannot be checked is not used */ }
  }
  return out;
}

function whoWords(job) {
  const p = providers.provider(job.provider);
  const preset = providers.MODELS[job.provider];
  const option = preset && preset.options.find(([value]) => value === job.model);
  const label = option ? option[1].replace(/（.*）$/, '')
    : job.model === coordinator.COORDINATOR_DEFAULT.model ? coordinator.COORDINATOR_DEFAULT.label : coordinator.chatLabel(job.model) || job.model;
  return p.name + '（' + modelInfo.describe(job.provider, job.model, { label, codex: job.provider === 'codex' ? codexDefaults() : null }) + '）';
}
// 难度打分公式 (difficulty.js): which model of each AI writes a light, ordinary or hard module.
const writerTiers = () => difficulty.modelTiers(agents(), providers.modelFor, settings.dispatchMode);
// How hard a module's writer or checker thinks: what the user's own /effort changes point to for this job (model-choices.js), else the
// default table. The outline's drums (outline-dials.js) show the same.
const workEffortFor = (id, model, action, level) => (modelChoices && modelChoices.effortFor(action === 'review' ? 'review' : 'write', id, model))
  || (settings.dispatchMode === 'quality' && providers.canonical(id) === 'claude' && model !== 'haiku' ? 'high' : providers.workEffort(id, model, action, level));
// A module's AI after this request's /model, /effort and the drums, in words; null when nothing was said for it.
function tunedWords(entry, index, side, job) {
  const want = requestTuning.overrideFor(entry, side === 'write' ? 'code' : 'check', 'module:' + index + (side === 'write' ? '' : ':check'));
  if (!want.provider && !want.effort) return null;
  const now = want.provider ? { provider: want.provider, model: want.model ?? providers.modelFor(want.provider, 'normal') } : job;
  const said = whoWords(now), effort = want.effort || workEffortFor(now.provider, now.model, side, 'normal');
  if (!effort || !providers.workEffort(now.provider, now.model, 'review', 'hard')) return said;
  const word = '思考强度 ' + { low: '低', medium: '中', high: '高', xhigh: '很高' }[effort];
  return /思考强度 [^）· ]+/.test(said) ? said.replace(/思考强度 [^）· ]+/, word) : said.replace(/）$/, ' · ' + word + '）');
}
// Who writes a module, with the thinking level it will really be given (providers.workEffort): an ordinary one by Claude at medium.
function writerWords(m) {
  const job = m.dispatch.write, said = whoWords(job);
  return job.provider === 'claude' && settings.dispatchMode !== 'quality' && providers.workEffort('claude', job.model, 'write', m.difficulty || m.level) === 'medium'
    ? said.replace('思考强度 高', '思考强度 中') : said;
}

function dispatchWords(outline, request = null) {
  const entry = tuningOf(request);
  const roleOf = (m, kind) => {
    const id = m.roles && m.roles[kind];
    const role = id && (outline.roles || []).find(r => r.id === id);
    return role ? '（按角色「' + role.name + '」）' : '';
  };
  const extras = m => ((m.roles && m.roles.extra) || []).map(id => {
    const role = (outline.roles || []).find(r => r.id === id);
    return role ? '，「' + role.name + '」' + (customRoles.extraStep(role) === 'act' ? '补充' : '也检查') + '（' + whoWords(m.dispatch.extra[id]) + '）' : '';
  }).join('');
  return outline.modules.map((m, i) => '模块 ' + (i + 1) + ' ' + m.name + '：' +
    (tunedWords(entry, i, 'write', m.dispatch.write) || writerWords(m)) + roleOf(m, 'write') + ' 写，' + (tunedWords(entry, i, 'review', m.dispatch.review) || whoWords(m.dispatch.review)) + roleOf(m, 'review') + ' 检查' + extras(m) +
    (m.reuse.length ? '；复用 ' + m.reuse.map(r => r.name).join('、') : '')).join('\n');
}

// The account turned the chosen model down (planner.run): the work went on with the program's own default model. Said once per AI
// and model while the app is open, in one sentence.
const modelFallbacksTold = new Set();
function tellModelFallback({ provider, model }) {
  const key = provider + ' ' + model;
  if (modelFallbacksTold.has(key)) return;
  modelFallbacksTold.add(key);
  send('ai:notice', providers.provider(provider).name + ' 的账号用不了「' + model + '」模型，已自动改用它的默认模型接着做。');
}

// A saved choice that names a model the user no longer allows (DeepSeek V4 Pro): the run uses the allowed one, said once.
const modelLimitsTold = new Set();
function tellModelLimit(id, model) {
  const key = id + ' ' + model;
  if (modelLimitsTold.has(key)) return;
  modelLimitsTold.add(key);
  send('ai:notice', providers.provider(id).name + ' 的「' + model + '」不在允许范围内，已改用「' + providers.ALLOWED_MODELS[id][0] + '」。');
}

// The models each program really offers (model-catalog.js): a preset the program does not list is swapped for the closest one it
// does, said once in one sentence.
const { ModelCatalog } = require('./model-catalog');
const modelCatalog = new ModelCatalog({ resolve: resolveProgram, envFor: id => {
  try { return providers.childEnv(id, secretOf(id), process.env); } catch { return { ...process.env }; }
} });
const modelSwapsTold = new Set();
async function realModel(id, model) {
  const picked = await modelCatalog.choose(id, model).catch(() => ({ model, changed: false }));
  if (picked.changed && !modelSwapsTold.has(id + ' ' + model)) {
    modelSwapsTold.add(id + ' ' + model);
    send('ai:notice', providers.provider(id).name + ' 没有「' + model + '」这个模型，已改用' + (picked.model ? '「' + picked.model + '」' : '它的默认模型') + '。');
  }
  return picked.model;
}

// Providers that run through the same program (OpenCode: DeepSeek and 智谱), and the signs that the program, not the account, failed.
function programSiblings(id) {
  const p = providers.provider(id);
  return p.method === 'apikey' ? providers.PROVIDERS.filter(x => x.method === 'apikey' && x.id !== p.id).map(x => x.id) : [];
}

// The person's /model and /effort for the request a run belongs to. A model whose AI is not connected, cooling down, or (a resumed
// session) bound to another program is left alone: the run goes on as planned. What was used is recorded as always (effortRecord).
function tunedRun(id, options) {
  const asked = options.request || options.activity?.request;
  // a branch of a forked research round (research-fork.js childId: <request>-r<n>c<i>) follows its main line's /model /effort
  const request = tuningOf(asked) ? asked : /^(.+)-r\d+c\d+$/.exec(String(asked || ''))?.[1] || asked;
  const entry = tuningOf(request);
  if (!entry) return { id, options };
  let template = null;
  try { template = building?.floors.floorOf(options.folder || options.activity?.folder, request)?.template || null; } catch { /* no floor */ }
  const tuned = requestTuning.tuneRun({ id, options, entry, template,
    canUse: p => (settings.available || []).includes(p) && !coolingDown(p),
    presetFor: (p, level) => (providers.MODELS[p] ? providers.modelFor(p, level) : null) });
  if (tuned.id !== id) tuned.options.secret = secretOf(tuned.id);
  return { id: tuned.id, options: tuned.options };
}

// Every AI run the app starts goes through here, so it is counted (provider, model, purpose, time; never content).
const activeOfficeSteps = new Set();
const requestRuns = new Set();   // every AI run in hand for a request: { folder, request, controller }, so 「停下」 can end it (stop-work.js)
const swarmStartPushAt = new Map();
function pushSwarmStart(folder, req) {
  const key = (folder || '') + ':' + (req || '');
  const now = Date.now();
  if (now - (swarmStartPushAt.get(key) || 0) < 1500) return;
  swarmStartPushAt.set(key, now);
  if (swarmStartPushAt.size > 200) swarmStartPushAt.delete(swarmStartPushAt.keys().next().value);
  send('floors:changed', { folder, request: req });
}
const activityPushState = new Map();
const ACTIVITY_PUSH_MS = 700;
function pushActivityChange(folder, req, immediate = false) {
  if (!folder || !req) return;
  const key = folder + ':' + req;
  let st = activityPushState.get(key);
  const now = Date.now();
  if (immediate) {
    if (st?.timer) clearTimeout(st.timer);
    activityPushState.delete(key);
    send('floors:changed', { folder, request: req });
    return;
  }
  const wait = st ? Math.max(0, st.at + ACTIVITY_PUSH_MS - now) : 0;
  if (!wait) {
    if (st?.timer) clearTimeout(st.timer);
    st = { at: now, timer: null };
    activityPushState.set(key, st);
    if (activityPushState.size > 200) {
      const oldestKey = activityPushState.keys().next().value;
      const oldest = activityPushState.get(oldestKey);
      if (oldest?.timer) clearTimeout(oldest.timer);
      activityPushState.delete(oldestKey);
    }
    send('floors:changed', { folder, request: req });
  } else if (!st.timer) {
    st.timer = setTimeout(() => {
      const cur = activityPushState.get(key);
      if (cur) { cur.timer = null; cur.at = Date.now(); }
      send('floors:changed', { folder, request: req });
    }, wait);
    st.timer.unref?.();
  }
}
async function runAI(id, prompt, options = {}) {
  await aiKnown;
  id = providers.canonical(id);
  // /model /effort on this request (request-tuning.js): only the stage it was asked for, only where it can be honoured
  ({ id, options } = tunedRun(id, options));
  // a step tried again after it failed (mender.js): what to put right goes along, and another AI does it when it is time for one
  const mend = mender?.guide(id, options);
  if (mend?.note) prompt += mend.note;
  if (mend?.provider) ({ id, options } = { id: mend.provider, options: { ...options, model: mend.model, effort: undefined, resume: undefined, secret: secretOf(mend.provider) } });
  tellStandIn(id, options);
  haltNotes?.began(id, options);
  try {
    const result = await runAIServed(id, prompt, options);
    signedOut.delete(id);
    haltNotes?.ran(result?.actualProvider || id, options, typeof result === 'string' ? result : result?.tail || result?.output || '');
    mender?.ran(options, { provider: result?.actualProvider || id, tail: typeof result === 'string' ? result : result?.output || result?.tail || '' });
    return result;
  } catch (error) {
    if (/需要重新登录/.test(String(error?.message || ''))) signedOut.set(id, { request: options.request || options.activity?.request || null, told: signedOut.get(id)?.told || false });
    mender?.ran(options, { provider: id, error });
    if (error && typeof error === 'object') error.actualProvider = id;   // as on a result: who really ran (/model may have changed it)
    throw error;
  }
}
// An AI that was signed out and another going on with the same request: said once, until it answers again (2026-12-23).
const signedOut = new Map();
function tellStandIn(id, options) {
  const request = options.request || options.activity?.request || null;
  for (const [gone, a] of signedOut) {
    if (a.told || !request || a.request !== request || gone === id) continue;
    a.told = true;
    send('ai:notice', providers.provider(gone).name + ' 要重新登录了，这几步先由 ' + providers.provider(id).name + ' 接着做。登录好后会换回来。');
  }
}
async function runAIServed(id, prompt, options) {
  if (!serverTools) return runAIOnce(id, prompt, options);
  // work that needs a server goes to an AI that can be given the server tools; a module's AI was already picked that way (pickJob)
  if (options.stage !== 'code' && (options.mode === 'write' || options.stage === 'draft') && !serverBridge.canUse(id) && serverTools.wants(options.purpose)) {
    const other = serverAble(options.excludeProviders, options.level || 'hard');
    if (other) ({ id, options } = { id: other.provider, options: { ...options, model: other.model, effort: undefined, secret: secretOf(other.provider) } });
  }
  return serverTools.run(id, prompt, options, runAIOnce);
}
// An AI that can be given the server tools (server-bridge.js PROVIDERS) and is able to work now.
function serverAble(exclude = [], level = 'hard') {
  if (!serverTools.usable().length) return null;
  const have = new Set(agents().map(a => a.id));
  return ['claude', 'codex', 'glm', 'deepseek'].filter(p => have.has(p) && !(exclude || []).includes(p) && !coolingDown(p))
    .map(p => ({ provider: p, model: providers.modelFor(p, level) })).find(job => feasibleJob(job)) || null;
}
// The AI programs that cannot be given them, when `text` asks for a server and another one can.
function serverless(text, exclude = []) {
  if (!serverTools?.usable().length || !serverTools.wants(text) || !serverAble(exclude)) return [];
  return agents().map(a => a.id).filter(p => !serverBridge.canUse(p));
}
async function runAIOnce(id, prompt, options = {}) {
  // 先查库再动手 (library-shelf.js forRun, 2026-12-22): every step that does or checks work, on every floor, finds the library in its folder
  if (libraryTexts && libraryShelf.forRun(options)) {
    await libraryTexts.ready();
    const refs = options.stageRefs, run = options;
    options = { ...options, stageRefs: dir => ((typeof refs === 'function' && refs(dir)) || '') + libraryTexts.stageRun(dir, run) };
  }
  const activity = options.activity && { ...options.activity, provider: id, lastActivity: null, liveAction: null, updatedAt: null };
  const request = options.request || options.activity?.request || null;   // the request this run belongs to (/swarm refresh)
  // a branch of a forked research round (research-fork.js childId: <request>-r<n>c<i>) counts for its main line's /swarm
  const rootReq = options.rootRequest
    || (request && (swarmFor(request) ? request : /^(.+)-r\d+c\d+$/.exec(request)?.[1] || request))
    || null;
  const swFolder = options.folder || options.activity?.folder || null;
  const isSwarmReq = Boolean(rootReq && swarmFor(rootReq));
  // Catalog permissions first, then this run's reasoning effort
  // (asked for directly, or from the level of the work), then the closest model the program really offers.
  const allowed = providers.allowedModel(id, options.model ?? null);
  if (allowed.replaced) tellModelLimit(id, options.model);
  if (allowed.model !== (options.model ?? null)) options = { ...options, model: allowed.model };
  const effort = options.effort !== undefined ? options.effort : options.level ? providers.effortFor(id, options.level, options.model ?? null) : null;
  if (effort) options = { ...options, effort, model: planner.modelWithEffort(id, options.model ?? null, effort) };
  if (id === 'openai-compat') {
    const http = settings.directApi;
    if (!http || !ready(id) || !settings.available.includes(id)) throw Error('请先在 AI 助手里配置 API 直连');
    if (options.model && options.model !== http.model) throw Error('直连模型已变更，请重新选择');
    options = { ...options, http, model: http.model, secret: secrets.get(keySlot(http)),
      fetcher: (url, init) => net.fetch(url, init) };
  } else if (options.model) options = { ...options, model: await realModel(id, options.model) };
  options = { ...options, effortRecord: planner.effortOf(id, options.model ?? null, options.effort ?? null) };
  if (activity) { activity.model = options.model ?? null; activity.effort = options.effortRecord?.sent ?? null; }   // the office seats say which model works there
  const told = { ...options, onModelFallback: info => { if (activity) activity.model = null; tellModelFallback(info); options.onModelFallback?.(info); } };
  let activityBuf = '';
  let sawActivityStep = false;
  const setActivityAction = action => {
    if (!activity || !action) return;
    const clean = String(action).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean || clean === activity.liveAction) return;
    activity.liveAction = clean;
    activity.updatedAt = Date.now();
    if (activity.folder && activity.request) pushActivityChange(activity.folder, activity.request);
  };
  let monitored = activity ? { ...told,
    onStart: () => {
      activity.startedAt = activity.lastActivity = activity.updatedAt = Date.now();
      activeOfficeSteps.add(activity);
      if (activity.request) send('board:changed', { folder: activity.folder });
      if (['mock-review', 'paper-review'].includes(activity.step)) send('floors:changed', { folder: activity.folder, request: activity.request });
      else if (isSwarmReq) pushSwarmStart(swFolder, rootReq);
      else if (activity.folder && activity.request) pushActivityChange(activity.folder, activity.request);
      options.onStart?.();
    },
    onStep: event => {
      activity.lastActivity = Date.now();
      sawActivityStep = true;
      activityBuf = '';
      if (event?.kind === 'tool') {
        const label = doing.fromTool(event.name, event.input);
        if (label) setActivityAction(label);
      } else if (event?.kind === 'think' || event?.kind === 'text') {
        setActivityAction('思考与整理判断中');
      }
      options.onStep?.(event);
    },
    onProgress: chunk => {
      activity.lastActivity = Date.now();
      if (id !== 'claude' && !sawActivityStep) {
        activityBuf += String(chunk || '');
        const lines = activityBuf.split('\n');
        activityBuf = lines.pop().slice(-400);
        for (const l of lines) {
          const w = doing.fromLine(l);
          if (w) setActivityAction(w);
        }
        if (lines.length === 0 && activityBuf.length <= 240) {
          const w = doing.fromLine(activityBuf);
          if (w) setActivityAction(w);
        }
      }
      options.onProgress?.(chunk);
    },
  } : isSwarmReq ? { ...told,
    onStart: () => {
      pushSwarmStart(swFolder, rootReq);
      options.onStart?.();
    },
  } : told;
  // A coordinator answering the person (doing.track): what this run does shows as its 「正在…」 line; 停 ends it (doing.signal).
  const stopSignal = doing.signal();
  if (stopSignal?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true });
  if (stopSignal && !options.signal) monitored = { ...monitored, signal: stopSignal };
  const inHand = request ? { folder: swFolder, request: rootReq || request, controller: new AbortController() } : null;
  if (inHand) monitored = { ...monitored, signal: AbortSignal.any([inHand.controller.signal, ...(monitored.signal ? [monitored.signal] : [])]) };
  const watched = doing.watchRun(id);
  if (watched) {
    doing.who(providers.provider(id).name, { model: options.model ?? null, effort: options.effortRecord?.sent ?? options.effort ?? null });
    const inner = monitored;
    monitored = { ...inner,
      onProgress: chunk => { watched.progress(chunk); inner.onProgress?.(chunk); },
      onStep: event => { watched.step(event); inner.onStep?.(event); },
      onText: chunk => { watched.text(chunk); inner.onText?.(chunk); },
    };
  }
  // How much of the subscription this run takes (quota-value.js): the reading before, and a fresh one after, when they can be compared.
  const metering = quotaUsage && quota.LIVE.includes(id) ? quotaUsage.begin(id, liveQuota.reading(id)) : null;
  let ran = false;
  const entry = boardHistory?.begin({ folder: swFolder, root: rootReq, request, provider: id, model: options.model, mode: options.mode,
    step: activity?.step, name: activity?.name, part: options.part, seat: activity?.seat, round: activity?.round, attempt: activity?.attempt });
  if (entry) {
    const inner = monitored;
    monitored = { ...inner, onStart: () => { entry.start(); inner.onStart?.(); },
      onStep: event => { entry.tool(event); inner.onStep?.(event); } };
    send('board:changed', { folder: swFolder });
  }
  swarmRouter.acquire(id);
  if (inHand) requestRuns.add(inHand);
  try {
    const result = await budget.runAI(id, prompt, monitored, {
      name: providers.provider(id).name, timeout: planner.timeoutFor(options.mode, options.timeout), run: planner.run, usage,
    });
    recentFailures.delete(providers.canonical(id));
    ran = true;
    if (result && typeof result === 'object') {
      result.actualProvider = id;
      result.actualModel = options.model ?? result.model ?? null;
    }
    entry?.finish('returned', activity?.model);
    return result;
  } catch (error) {
    entry?.finish(error?.aborted || monitored.signal?.aborted ? 'cancelled' : 'failed');
    // DeepSeek and 智谱 run through the same OpenCode program: when that program itself is at fault (cannot start, cannot read its
    // task file), the other one is no better off, so it rests with it (2026-12-01 simulation: after 智谱 failed twice, DeepSeek was
    // still tried once on the same broken program before Gemini Hydrogen took over).
    const sharing = programSiblings(id).filter(x => settings.available.includes(x));
    const programAtFault = error && !error.aborted && (error.broken || isProgramFault(String(error.message || '') + ' ' + String(error.detail || '')));
    for (const x of error && error.broken ? [id, ...sharing] : []) if (!brokenAI.has(x)) { brokenAI.set(x, 'run'); send('providers:broken', { id: x }); }
    if (error && !error.aborted && !error.resumeMissing) noteFailure(id);   // a session it no longer has is not the program failing
    if (programAtFault) for (const x of sharing) noteFailure(x);
    throw error;
  } finally {
    swarmRouter.release(id);
    if (activity) activeOfficeSteps.delete(activity);
    requestRuns.delete(inHand);
    if (entry) send('board:changed', { folder: swFolder });
    if (activity?.folder && activity?.request) {
      pushActivityChange(activity.folder, activity.request, true);
      if (isSwarmReq && rootReq && rootReq !== activity.request) send('floors:changed', { folder: swFolder, request: rootReq });
    } else if (['mock-review', 'paper-review'].includes(activity?.step) || isSwarmReq) {
      send('floors:changed', { folder: swFolder, request: (isSwarmReq ? rootReq : request) || activity?.request });
    }
    if (metering) {
      const how = { model: options.model ?? null, effort: options.effortRecord?.sent ?? null, mode: options.mode || 'plan', ok: ran, finishedAt: Date.now() };
      liveQuota.readFresh(id, 30000).then(() => {
        quotaUsage.end(metering, liveQuota.reading(id), how);
        if (isSwarmReq) send('floors:changed', { folder: swFolder, request: rootReq });
      }, () => quotaUsage.end(metering, null, how));
    }
  }
}

// 影子评分 (quota-value.js): next to each real choice, what every candidate would cost in new money and in quota, and which work already
// lined up it would push past the next reset. Only recorded; it never changes the choice.
function dispatchShadow(entry, chosen, candidates, { queue = [], task = null } = {}) {
  if (!shadowLog || !quotaUsage || !chosen) return null;
  try {
    const quotas = liveQuota.forRouting(quota.LIVE);
    // a run's usual length here: the middle of this AI's finished runs of the same kind (at least 3), else unknown
    const typicalMinutes = (id, mode) => {
      const ms = (usage?.runs || []).filter(r => r.ok && r.provider === id && r.mode === mode).map(r => r.ms).sort((a, b) => a - b);
      return ms.length >= 3 ? ms[Math.floor(ms.length / 2)] / 60000 : null;
    };
    const views = require('./quota-value').shadow(candidates, {
      windowsOf: id => quotas[id]?.windows || null, usage: quotaUsage, queue, billing: costs.billingOf,
      cashOf: job => { const m = typicalMinutes(job.provider, job.mode || 'plan'); return m === null ? null : costs.rateOf(job.provider, job.model) * m; },
    });
    return shadowLog.add(entry, chosen, views, task);
  } catch { return null; }
}

// A run that only needs a short answer (one word, one phrase, a small JSON) and no files or tools: the program's text mode where it
// has one (no tools, no project, no plugins: much less to load each time), otherwise its usual read-only planning mode.
function lightMode(id) {
  return planner.MODES.text[providers.canonical(id)] ? 'text' : 'plan';
}
// Who answers such a short judgment: obeys the dispatch dial, live quotas, and budget feasibility.
// The catalog may name a preferred replacement for an unavailable provider.
function quickJob(fallback = null, exclude = []) {
  const held = new Set([...throttledProviders(), ...exclude]);
  const all = agents().map(a => a.id);
  const availableIds = all.filter(id => !held.has(id) && !coolingDown(id));
  const out = all.find(id => !availableIds.includes(id) && costs.pickQuickJob.HANDOFF?.[id]) || null;
  const job = costs.pickQuickJob(availableIds, {
    mode: settings ? settings.dispatchMode : costs.DEFAULT_MODE,
    quotas: liveQuota.forRouting(quota.LIVE),
    modelFor: providers.modelFor,
    feasible: job => feasibleJob(job, lightMode(job.provider)),
    fallback,
    handoffFrom: exclude.at(-1) || out,
  });
  if (job) dispatchShadow('quick', job, availableIds.map(id => ({ provider: id, model: providers.modelFor(id, 'light'), mode: lightMode(id) })),
    { task: { role: 'quick', level: 'light' } });
  return job;
}
// One answer; if the AI cannot give it (out of quota, its program broken, its only allowed model turned down) another takes over once,
// at the same light level. A stop, or a plain wrong answer, is not handed on.
async function quickAnswer(prompt, { folder = null, purpose, timeout = 30000, fallback = null } = {}) {
  const { isRateOrQuotaError, isUnusableError } = require('./provider-relay');
  let job = quickJob(fallback);
  if (!job) return null;
  const ask = j => runAI(j.provider, prompt, { mode: lightMode(j.provider), folder, purpose, model: j.model, level: 'light',
    secret: secretOf(j.provider), timeout });
  try {
    return (await ask(job)).tail;
  } catch (error) {
    if (!error || error.aborted || !(isRateOrQuotaError(error) || isUnusableError(error))) throw error;
    const next = quickJob(null, [job.provider]);
    if (!next) throw error;
    return (await ask(next)).tail;
  }
}

const { replyWithRelay, isProgramFault, workPool } = require('./provider-relay');
// The project coordinator for this folder, skipping an AI resting after two failures in a row (coolingDown) and any listed in exclude.
// preferFast by default (2026-12-05, the user: 「助手不应该都是便宜模型吗」): when Gemini Hydrogen cannot answer, a routine turn and every
// side job asked of the assistant (splitting a sentence, the fallback of a quick judgment) stand in with a fast, cheap model, never
// the planner's ordinary one. Only tier 'deep' (corrections, trade-offs, pictures) reaches a strong model.
function coordinatorJobFor(folder, exclude = [], { tier = 'fast', preferFast = true, vision = false } = {}) {
  const p = folder && projectStore ? projectStore.get(folder) : null;
  const all = agents([p?.coordinatorModel?.provider]).filter(a => !exclude.includes(a.id));
  const resting = all.map(a => a.id).filter(coolingDown);
  const preference = p?.coordinatorModel && !exclude.includes(p.coordinatorModel.provider) && !resting.includes(p.coordinatorModel.provider) ? p.coordinatorModel : null;
  return coordinator.pickCoordinatorJob(all, preference, settings.roles.plan, { held: [...throttledProviders(), ...resting], tier, preferFast, vision });
}
// The quick, cheap AI for a simple question said to a floor (floor-talk.js askFloor): the one a routine 总管 turn gets, whatever AI the
// person chose for the 总管 seat. null when every connected AI is out of quota or resting: the floor's lead is asked instead.
function quickFloorJob() {
  const held = [...throttledProviders(), ...agents().map(a => a.id).filter(coolingDown)];
  const job = coordinator.pickCoordinatorJob(agents(), null, settings.roles.plan, { held, tier: 'fast', preferFast: true });
  return job && !held.includes(job.provider) ? job : null;
}
const standInWords = from => providers.provider(from.provider).name + ' 这次没能回答（' + from.why + '），由 ';

function secretOf(id) {
  return providers.provider(id).method === 'apikey' ? secrets.get(id) : null;
}

function projectLessons(folder) {
  try { return obsidian.readLessons(settings.notesVault(folder), path.basename(folder)); } catch { return []; }
}

function guildLessons(folder) {
  const fromVault = projectLessons(folder);
  const fromMemory = memory ? memory.portableGotchas(folder) : [];
  const seen = new Set(fromVault.map(g => g.text));
  const merged = [...fromVault];
  for (const g of fromMemory) {
    if (g && g.text && !seen.has(g.text)) { seen.add(g.text); merged.push(g); }
  }
  return merged;
}

function importVerifiedLessons(folder) {
  const vault = settings.notesVault(folder);
  const dir = obsidian.lessonDir(vault, path.basename(folder));
  if (dir) for (const g of memory.listGotchas(folder)) obsidian.writeLesson(vault, path.basename(folder), g.text, { onlyMissing: true });
}

// ---- 分享到愚公 (share-offers.js) ----------------------------------------------------------------------------------------------------
// What the project learned, from the user's notes or, without a notes folder, from the app's own memory.
function lessonsOf(folder) {
  return [...new Set([...projectLessons(folder), ...(memory ? memory.listGotchas(folder) : [])].map(g => g.text))];
}
const lightAsk = purpose => prompt => quickAnswer(prompt, { purpose, timeout: 60000 });
// The last look before anything is public: null, or the short reason it is not sent.
const checkPublic = text => require('./share-offers').check(text, lightAsk('分享前查隐私'));

function createShareOffers() {
  const { ShareOffers, heard } = require('./share-offers');
  const offers = new ShareOffers(path.join(app.getPath('userData'), 'share-offers.json'), {
    publicShares,
    ask: lightAsk('准备分享到愚公'),
    // the AI that checked the module, or the planner's critic, reads the copy for names and other business details
    review: async candidate => {
      const have = agents().map(a => a.id), r = candidate.reviewer;
      const own = r && ready(r.provider);
      const id = own ? r.provider : settings.roles.plan && have.includes(settings.roles.plan) ? critic(settings.roles.plan) : have[0];
      return id ? async (prompt, cwd) => (await runAI(id, prompt, { purpose: '分享前脱敏 · ' + candidate.name, mode: 'review', cwd,
        model: own ? r.model : null, secret: secretOf(id) })).tail : null;
    },
    candidates: async folder => {
      const requests = new Set((await requireBackend().request('request.list', { folder, all: true })).map(r => r.id));
      const sent = new Set(publicShares.records.filter(r => r.from).map(r => r.from));
      return [
        ...localLibrary.list().filter(m => requests.has(m.meta.request) && !m.meta.shared).map(m => ({ kind: 'module', key: m.id, name: m.name, summary: m.summary })),
        ...lessonsOf(folder).filter(text => !sent.has(lessonKey(folder, text))).map(text => ({ kind: 'lesson', key: text, name: text, folder })),
      ];
    },
    load: async candidate => {
      if (candidate.kind === 'module') return localLibrary.get(candidate.key);
      if (candidate.kind === 'role') return roleStore.get(candidate.key);
      return settings.everyProject.map(p => path.basename(p)).filter(name => name.length > 1).reduce((text, name) => text.split(name).join('该项目'), candidate.key);
    },
    busy: async folder => (await stillOpen(folder)).length > 0,
    canSend: () => share.canSend({ resolve: resolveProgram, inbox: yugongInbox() }),
    card: options => askDialog.showMessageBox(window, options),
    ready: () => chatAsk.isReady(),
    projectName: folder => path.basename(folder),
    sent: (item, url) => {
      if (item.kind === 'module') localLibrary.markShared(item.key, url);
      else if (item.kind === 'lesson') publicShares.mark(url, lessonKey(item.folder, item.key));
    },
    auto: () => settings.autoShare,
    setAuto: on => { settings.setAutoShare(on); send('share:auto-changed', settings.autoShare); },
    say: news => send('share:news', news),
  });
  offers.heard = heard;
  offers.canSend = offers.s.canSend;
  return offers;
}
const lessonKey = (folder, text) => require('node:crypto').createHash('sha256').update(folder + '\n' + text).digest('hex').slice(0, 20);

// A project was delivered: asked by itself at most once per project, never offline or while the project is set to 免打扰.
function offerShare(folder) {
  if (!shareOffers || process.env.SUPER_AGENT_OFFLINE === '1' || projectStore?.get(folder).pacing.notifyMode === 'quiet') return;
  shareOffers.delivered(folder).catch(error => diagnosticsLog.record('share_offer', { error }));
}
// A research, survey or writing floor has no 「放进项目」: its work turning to done while the app is open is the delivery.
const wasOpen = new Set();
function noteFinished(payload) {
  const { request, folder } = payload || {};
  if (!request || !folder || !building) return;
  const state = building.research.get(request)?.status || building.documents.get(request)?.status;
  if (!state) return;
  if (state !== 'done') wasOpen.add(request);
  else if (wasOpen.delete(request)) offerShare(folder);
}

// What became of the shares since the last look. Taken in: one line. Not something the app can put right by itself: a card.
function tellShares({ merged, closed, stuck }) {
  if (merged.length) send('share:news', { text: '愚公收录了你的 ' + merged.length + ' 件分享', tone: 'ok', party: true, url: merged[0].url });
  else if (closed.length) send('share:news', { text: '有 ' + closed.length + ' 件分享没有被愚公收录', tone: 'warn', url: closed[0].url });
  for (const record of stuck) {
    askDialog.showMessageBox(window, { type: 'info', buttons: ['打开看看', '知道了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '愚公没有收下「' + (record.item.topic || record.item.title) + '」，软件补不了', detail: record.message })
      .then(answer => { if (answer.response === 0) shell.openExternal(record.url); }).catch(() => {});
  }
}

// 同步到 Obsidian: after the work changed, the project's notes follow (a few seconds later, once for a burst of changes). Only for a
// project whose vault the user picked, and only while that folder is there (a vault that was moved or deleted is not recreated).
const notesTitles = new Map();   // request -> the title its notes are under (what the page called it when the user synced)
const notesTimers = new Map();
async function syncNotes(folder, request, asked = false) {
  const vault = settings.notesVault(folder);
  if (!vault || (!asked && !fs.existsSync(vault))) return null;
  importVerifiedLessons(folder);
  const state = await requireBackend().request('work.state', { folder, request });
  if (!state) return null;
  const title = notesTitles.get(request) || String(state.goal || '需求').slice(0, 40);
  return obsidian.writeNotes(vault, { project: path.basename(folder), title, state });
}
function scheduleNotes(request) {
  const active = worker && worker.current(request);
  const folder = active ? active.folder : projectInfo()?.folder;
  if (!folder || !settings.notesVault(folder)) return;
  clearTimeout(notesTimers.get(request));
  notesTimers.set(request, setTimeout(() => {
    notesTimers.delete(request);
    syncNotes(folder, request).catch(() => {});
  }, 3000));
}

function registerActions() {
  handle('app:state', async () => appState());
  // 对话框里的权限请求 (chat-ask.js): the page's dock says it is mounted, and answers the one question the main process is waiting on
  handle('ask:ready', async () => {
    setTimeout(() => shareOffers?.resume().catch(() => {}), 4000).unref?.();   // a share card nobody answered before the app closed
    return chatAsk.ready(window && !window.isDestroyed() ? window.webContents.id : null);
  });
  handle('ask:answer', async (id, index, picked, always) => chatAsk.answer(id, index, 'page', picked, always));
  // 以后默认分享: read, or switched in 设置 → 其他; turning it on takes a real click, like the card it stands in for
  handle('share:auto', async on => {
    if (typeof on === 'boolean') {
      if (on && !chatAsk.touched()) throw new Error('请直接点开关');
      settings.setAutoShare(on);
    }
    return settings.autoShare;
  });
  handle('budget:set', async value => { budget.setLimit(value); return budget.view(); });
  handle('budget:answer', async (id, allow, version) => {
    if (typeof allow !== 'boolean') throw new Error('refused');
    budget.answer(id, allow, version);
    return budget.view();
  });
  diagnostics.register({
    log: diagnosticsLog,
    getPython: () => backend?.python,
    handle,
    dialog,
    shell,
    getWindow: () => window,
    appVersion: app.getVersion(),
    getSnapshot: () => ({
      offline: process.env.SUPER_AGENT_OFFLINE === '1',
      backendAlive: Boolean(backend),
      activeWorkCount: worker ? worker.current().length : 0,
      providers: settings ? settings.available.map(id => ({ id, connected: usable(id) })) : [],
    }),
  });

  // ---- the building: floors, research floors, training machines (floor-actions.js, docs/desktop-floors-research.md) ----------
  const confirmExternal = async (message, detail) => (await askDialog.showMessageBox(window, {
    type: 'question', message, detail, buttons: ['确认', '取消'], defaultId: 1, cancelId: 1, noLink: true,
  })).response === 0;
  // research and survey offices skip an AI with nothing left, and one nearly out while two others can do the work (agents() above)
  const reviewAvailable = id => (liveQuota.low(id)?.left ?? 100) > 0 && (!nearlyOut(id) || workPool(providers.standing(connectedAgents()), { nearlyOut, coolingDown }).healthy < 2)
    && (!coolingDown(id) || agents().every(a => a.id === id || coolingDown(a.id)));
  // 例行任务按时开工 (routine-work.js, docs/desktop-routine-work.md): the 例行授权 is only ever given in this native dialog.
  const routineWork = {
    authorized: (folder, f) => {
      const p = permits.routineFor(folder, f.id);
      return Boolean(p && p.task === RoutineWork.taskKey(f.goal));
    },
    authorize: async (folder, f) => {
      if (!github.link(folder)) throw new Error('例行任务做完只开合并请求，请先把这个项目放到 GitHub 上');
      const answer = await askDialog.showMessageBox(window, {
        type: 'question', buttons: ['批准', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
        message: '批准「' + f.name + '」到点自动开工？', detail: RoutineWork.authorizeDetail(f),
      });
      if (answer.response !== 0) return false;
      permits.grantRoutine(folder, f.id, RoutineWork.taskKey(f.goal), f.goal);
      send('permits:changed', {});
      return true;
    },
    start: (folder, f, { findings, signal }) => RoutineWork.startRun({
      permit: () => permits.routineFor(folder, f.id),
      linked: () => Boolean(github.link(folder)),
      lastRun: async request => {
        const state = await callIn(folder, 'work.state', { request }).catch(() => null);
        return { finished: Boolean(state && (state.finished || state.applied)) };
      },
      submit: text => submitRequest(folder, text, null, null, text, null, 'plan'),
      draft: request => runOutline(request, 'draft', null, null, folder),
      outline: request => outlineFor(folder, request),
      professional: request => modeFor(folder, request),
      adopt: (permit, request) => permits.adopt(permit.id, request),
      approve: (request, permit) => approveWith(request, async () => permit, undefined, folder),
    }, f, { findings, signal }),
  };
  building = floorActions.register({
    heldWork,
    trouble: { research: state => troubles?.research(state), document: state => troubles?.document(state) },
    // the project's new files clash with a finished module of this request: it is on its way back to its writer (align.js)
    onOutside: async ({ state, ...clash }) => {
      if (state !== 'conflict') return;
      const item = await requireBackend().request('request.get', { folder: clash.folder, request: clash.request }).catch(() => null);
      await aligner?.clashed({ ...clash, title: item?.text || '这条需求' });
    },
    maxParallelFor: folder => (projectStore ? projectStore.get(folder).pacing.maxParallel : null),   // the project's cap on work at once
    swarmFor,   // /swarm N on a request: chapters / seeds side by side (paper-work.js, research-seed-batch.js)
    swarmRouter,
    quickJob: quickFloorJob,   // who answers a question one floor asks another first (floor-ask.js)
    held: throttledProviders,
    coolingDown,
    feasibleJob,
    budgetTotals: () => (budget && !budget.error ? budget.totals() : null),
    swarmSplits: id => (swarmStore ? swarmStore.splits(id) : null),   // 「/swarm 细分 温度」: what the user wants split finer or not (swarm-tree.js)
    tokensOf: (id, since) => usage?.forRequest(id, since)?.tokens || 0,   // 并行过程卡：这次调研用了多少
    planOnlyFor: id => Boolean(tuningOf(id)?.planOnly),   // /plan on a request: pause at roadmap/framing/setup before auto-running
    projectArchived: folder => Boolean(ideas.archived(projectId(folder))),
    projectRemoved: folder => settings.isRemoved(folder),   // off the list (project-shelf.js): nothing there goes on by itself
    githubToken: () => (github ? github.token() : null),   // 调研层查 GitHub 时没填钥匙就用已登录的账号，免得匿名限流
    routineWork, reviewAvailable, researchInDepth, searchScholar, scholarGuard, searchWithAIs, memberClipboard: clipboard,
    memberExtensionFolder: app.isPackaged ? path.join(process.resourcesPath, 'gemini-extension') : path.join(__dirname, '..', 'gemini-extension'),
    memory, fetcher: (url, init) => net.fetch(url, init), grades:()=>scorecard?.cells, quotas:()=>liveQuota.forRouting(quota.LIVE), work:workload, shadow:(...a)=>dispatchShadow(...a), credentials:secrets,openBrowser:url=>shell.openExternal(url),
    pickFolder:async()=>{const pick=await dialog.showOpenDialog(window,{title:'选择 Google Drive 同步文件夹',properties:['openDirectory']});return pick.canceled?null:pick.filePaths[0];},
    folderForProject:id=>phoneActions.folderFor(id),
    pickMaterial:async (folder,bibtex)=>{const pick=await dialog.showOpenDialog(window,{title:'导入资料到「'+path.basename(folder)+'」的资料室',properties:['openFile'],filters:bibtex?[{name:'Zotero BibTeX',extensions:['bib']}]:[{name:'研究与文档资料',extensions:['pdf','md','txt','csv','json','yaml','yml','toml','bib','tex','png','jpg','jpeg','webp']}]});return pick.canceled?null:pick.filePaths[0];},
    stageRefs:(request,dir)=>attachments?attachments.stageInto(request,dir):'',
    attachRefs:(source,request)=>attachments?.attachFrom(source,request),
    officesFor: (folder, items, detailed) => {
      const busySlots = detailed ? new Set((building?.research?.machineStore?.list?.() || [])
        .flatMap(m => (m.slots || []).map(sl => sl.busy?.request).filter(Boolean))) : null;
      return projectBrief(folder, items.map(item => ({ ...item, pr: prState(item.id) })), false, true, true,
        detailed ? (f, raw, view, key, now, context) => {
          const history = require('./board-history').withTraining(boardHistory?.forRoom(folder, raw.id) || [], raw.research, now);
          const tickets = building?.tickets?.view(folder, f) || [];
          const hasRunningSlot = f.template === 'research' && Boolean(busySlots?.has(raw.id));
          return {
            ...require('./collaboration').collaboration(f, raw, view, scorecard?.cells, key, now, { ...context, history, tickets, hasRunningSlot }),
            history,
            historyUnavailable: boardHistory?.unavailable,
          };
        } : null).floors;
    },
    inventoryAssets: folder=>github?.link(folder)?.assets || [],
    inventoryGithub: async folder=>{
      if(process.env.SUPER_AGENT_OFFLINE==='1' || !github)return {};
      const link=github.link(folder) || await github.detect(folder);
      return link ? github.openWork(folder) : {};
    },
    confirmExternal, openArtifact: async file => { const error = await shell.openPath(file); if (error) throw new Error(error); },
    expertServices: {
      supplements: (folder, request) => projectStore?.supplementContext(folder, request, { forAI: true }) || '',
      isProfessional: (folder, floor) => projectStore.professionalMode(folder, floor?.id || 'f-default'),
      projectGoal: folder => projectStore?.standing(folder).goal,
      askTaste: async (expert, choices, project) => {
        const answer = await askDialog.showMessageBox(window, { type: 'question', message: '这次还是' + choices[0] + '吗？',
          detail: project + ' · ' + expert + '会记住你为这个项目选的口味。', buttons: choices, defaultId: 0, cancelId: choices.length - 1, noLink: true });
        return choices[answer.response];
      },
      planningRoles: () => (roleStore?.list() || []).filter(role=>role.steps.includes('plan')),
      habits: () => habitStore?.rules || [], lessons: projectLessons, projects: () => settings.projects,
      catalog: () => catalog, account: () => github.account(), api: args => github.api(args),
      publicRead: async endpoint => {
        const res = await updateFetch('https://api.github.com/' + endpoint);
        if (!res.ok) throw new Error('公共库的作者和请用人数暂时读不到，请稍后重试');
        return res.json();
      },
      prepareSubmission: async role => {
        const prepared = await publicShares.prepare('role', role);
        const held = await checkPublic([role.name, role.prompt, require('./public-submission').words(prepared.submission)].join('\n\n'));
        if (held) throw new Error('先没有分享：' + held);
        return prepared;
      },
      upload: async (role, submission, via) => (await publicShares.upload('role', role, submission, via)).url, confirm: confirmExternal,
      get inbox() { return yugongInbox(); },
      offline: () => process.env.SUPER_AGENT_OFFLINE === '1',
      chooseVault: async () => {
        const result=await dialog.showOpenDialog(window,{title:'选一个放笔记的文件夹',message:NOTES_FOLDER_WORDS,...notesStart(),properties:['openDirectory','createDirectory']});
        return result.canceled?null:result.filePaths[0];
      },
    },
    handle, dataDir: app.getPath('userData'), projectInfo, decisionsFor: folder => decisionLog.list(folder), backend: requireBackend, settings, runAI, quickAnswer, secretOf, agents, critic, send, budget,
    chooseVault: async folder => {
      const picked = await dialog.showOpenDialog(window, { title: '选一个放笔记的文件夹', message: NOTES_FOLDER_WORDS, ...notesStart(), properties: ['openDirectory', 'createDirectory'] });
      if (picked.canceled || !picked.filePaths.length) return null;
      settings.setNotesVault(folder, picked.filePaths[0]); importVerifiedLessons(folder); return picked.filePaths[0];
    },
    planRequest: (folder, request) => {
      if (settings.roles.plan && ready(settings.roles.plan)) runOutline(request, 'draft', null, null, folder)
        .then(() => send('floors:changed', { folder, request })).catch(e => calmNotify(folder, 'wait_person', '补充需求已登记，大纲待拟定', e.message));
    },
    // a survey, research or writing floor reached its conclusion: the floors above read it anyway, the work already going on is told
    floorDone: (folder, floor, request, text) => {
      if (floor && floor.template !== 'build') aligner?.changed(folder, { request, what: '交了结论', title: floor.name, detail: text });
    },
    projectMemoryFor: (folder, query) => projectStore.memoryContext(folder, query, { limit: 6, chars: 1000, recent: 0 }),
    briefFor: (folder, f) => [projectStore.get(folder).brief?.goal, ...(f?.requests || []).map(id => {
      const r = building?.research.get(id); return r?.ask?.words || r?.rounds?.at(-1)?.conclusion?.text;
    })].filter(Boolean).join('\n'),
    notify: (folder, title, body) => calmNotify(folder, 'wait_person', title, body), onBusy: () => stayAwake(),
  });
  // 让各层自己用你的服务器（server-tools.js）：工具、确认、后台任务；加服务器时输一次密码（ssh-setup.js）
  const askServer = async q => (await askDialog.showMessageBox(window, { type: q.red ? 'warning' : 'question', buttons: [q.yes, q.no], defaultId: 1, cancelId: 1, noLink: true,
    message: q.message, detail: q.detail })).response === 0;
  const serverSetup = new (require('./ssh-setup').SshSetup)({ dir: path.join(app.getPath('userData'), 'ssh'), exec: (...a) => building.machineRunner.exec(...a), pty: require('node-pty'),
    confirm: (message, detail) => askServer({ message, detail, yes: '是它，继续', no: '先不连' }) });
  require('./machine').useKey(serverSetup.key);
  serverTools = new ServerTools({
    file: path.join(app.getPath('userData'), 'servers.json'), dir: path.join(app.getPath('userData'), 'server-bridge'),
    machines: building.machineRunner, store: building.machineStore, ask: askServer, budget, secretOf, projectId,
    operator: () => {   // 「尽量用 ds 在服务器上执行命令，因为他比较便宜」
      if (!agents().some(a => a.id === 'deepseek') || coolingDown('deepseek')) return null;
      const job = { provider: 'deepseek', model: providers.modelFor('deepseek', 'normal') };
      return feasibleJob(job) ? job : null;
    },
    notify: (folder, title, body) => calmNotify(folder, 'wait_person', title, body),
    onChange: job => { send('servers:changed', {}); if (job) send('floors:changed', { folder: job.folder, request: job.request }); },
  });
  require('./server-actions').register({ handle, tools: serverTools, store: building.machineStore, machines: building.machineRunner, setup: serverSetup, removeMachine: building.removeMachine,
    confirm: (message, detail) => askServer({ message, detail, yes: '移除', no: '先不移除' }) });

  function cleaningSites() {
    const sites = new Map();
    function site(root) {
      if (!sites.has(root)) sites.set(root, {root, projects:[], experts:false});
      return sites.get(root);
    }
    for (const folder of settings.projects) {
      const vault = settings.notesVault(folder);
      if (vault) site(vault).projects.push({folder, name:obsidian.noteName(path.basename(folder))});
    }
    const apartment = building.experts.vault();
    if (apartment) site(apartment).experts = true;
    return [...sites.values()];
  }
  cleaner = new maintenance.Cleaner({
    sites:cleaningSites, frequency:() => settings.cleaningFrequency,
    idle:() => Boolean(window && powerMonitor.getSystemIdleTime() >= 300),
    busy(site,note) {
      if (!note.project) return worker.busy() || planning.size || activeOfficeSteps.size || building.busy();
      const folder = note.project;
      if ([...planning.values()].some(c => c.folder === folder) || worker.current().some(w => w.folder === folder) || [...activeOfficeSteps].some(w => w.folder === folder)) return true;
      return building.floors.list(folder).some(f => f.requests.some(id => {
        const r = building.research.get(id), job = r?.rounds.at(-1)?.run?.job;
        return planning.has(id) || building.research.running(id) || building.documents.running(id) || job && !job.ended;
      }));
    },
    models:() => maintenance.team(settings.available.filter(ready),liveQuota.forRouting(quota.LIVE)),
    ask:async (job,prompt,signal,unchanged) => {
      const timeout = 90000, options = {mode:'text',model:job.model,signal,timeout,purpose:'整理笔记 · 独立复核'};
      const reply = await budget.runAI(job.id,prompt,options,{name:providers.provider(job.id).name, timeout, usage,
        run:(id,text,opts) => {
          if (!unchanged()) throw Object.assign(new Error('笔记刚有改动，保留原文'),{aborted:true});
          return maintenance.endpoints[id] ? maintenance.meteredText(id,text,{...opts,secret:secretOf(id),fetcher:(url,init)=>net.fetch(url,init)}) : planner.run(id,text,opts);
        }});
      return reply.output;
    },
    confirm:async (site, names) => {
      const inside = site.projects.length && site.projects.every(p => {
        try {
          const rel = path.relative(fs.realpathSync(p.folder),fs.realpathSync(site.root));
          return !rel || rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
        } catch { return false; }
      });
      return inside || Boolean(window && await confirmExternal('允许清洁工这一次写入项目外的笔记库？',
        site.root+'\n\n'+names.join('\n')+'\n\n仅整理这些笔记，原文和本次清洁记录保存在同一库里。'));
    },
    changed:() => { send('cleaner:changed',cleaner.view()); tellPhone('settings',null); },
  });
  handle('patrol:disk', async id => {
    const issue = patrol?.items.find(i => i.key.startsWith('disk:') && 'patrol:' + patrolId(i.key) === id);
    if (!issue || !knownFolder(issue.folder)) throw new Error('这条磁盘提醒已经结束');
    const problem = await shell.openPath(issue.folder);
    if (problem) throw new Error('暂时无法打开项目所在磁盘');
  });
  handle('cleaner:settings', async (action,value) => {
    if (action === 'frequency') { settings.setCleaningFrequency(value); cleaner.reschedule(); }
    else if (action === 'keep' && typeof value === 'string') await cleaner.keep(value);
    else throw new Error('这个清洁操作不可用');
    return cleaner.view();
  });
  const checkExperts = () => building.checkExpertUpdates().catch(() => {});
  setTimeout(checkExperts, 20000).unref();
  setInterval(checkExperts, 12 * 3600 * 1000).unref();

  handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择项目文件夹', buttonLabel: '用这个文件夹', properties: ['openDirectory', 'createDirectory'],
    });
    if (!result.canceled && result.filePaths.length) {
      settings.setProject(result.filePaths[0]); building.takeover.preview(result.filePaths[0],true).catch(()=>{});
    }
    return projectInfo();
  });

  function chooseProviders(ids) {
    if (!Array.isArray(ids) || ids.length > providers.PROVIDERS.length || ids.some(id => typeof id !== 'string')) throw new Error('refused');
    ids.forEach(id => providers.provider(id));
    settings.setAvailable(ids);
    const recommended = recommendNow();   // a job with nobody yet gets the recommendation; a choice stays
    for (const r of providers.ROLES) {
      // API 直连 sat there only because there was nobody else
      const standIn = !settings.pinnedRoles[r.id] && settings.roles[r.id] && providers.byNameOnly(settings.roles[r.id]);
      if ((!settings.roles[r.id] || standIn) && recommended[r.id] && recommended[r.id].provider) {
        settings.setRole(r.id, recommended[r.id].provider, { pinned: false });
      }
    }
    return appState();
  }
  handle('providers:choose', async ids => chooseProviders(ids));

  handle('providers:detect', async () => {
    await syncCliLogins();
    const chosen = settings.available;
    const [found, npm] = await Promise.all([Promise.all(chosen.map(id => providers.detect(id, { fetch: updateFetch }))), providers.detectNpm()]);
    noteDetected(found);
    refillDefaultRoles();
    return { npm, providers: found.map(d => ({ ...d, interrupted: interruptedUpdates.has(d.id) })) };
  });

  // Deleting an older copy of an AI program that an update cannot replace. The page names only the provider: the copies are looked
  // up again here, only an older copy inside the user's own home folder qualifies, and a native dialog the page cannot click asks
  // first. Only the program file (or the link to it) is removed, nothing else.
  handle('provider:removeOld', async id => {
    const p = providers.provider(id);
    if (p.method !== 'login' || !settings.available.includes(p.id)) throw new Error('refused');
    const found = await providers.detect(p.id);
    const leftovers = found.leftovers.map(b => b.path);
    if (!found.removable.length && !leftovers.length) return { removed: [], message: '没有可以安全删除的旧版本。' };
    const answer = await askDialog.showMessageBox(window, {
      type: 'question', buttons: ['删除旧版本', '取消'], defaultId: 1, cancelId: 1, noLink: true,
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
    settings.setConnected(id, yes === true);
    return appState();
  });

  handle('key:save', async (id, key, config) => {
    if (providers.provider(id).method === 'http') {
      const previous = settings.directApi;
      const next = configOf(config);
      secrets.set(keySlot(next), key);
      settings.setDirectApi(next);
      if (previous && keySlot(previous) !== keySlot(next)) secrets.remove(keySlot(previous));
      return chooseProviders([...new Set([...settings.available, id])]);
    }
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    secrets.set(id, key);
    return appState();
  });

  handle('key:remove', async id => {
    if (providers.provider(id).method === 'http') {
      if (settings.directApi) secrets.remove(keySlot(settings.directApi));
      return appState();
    }
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    secrets.remove(id);
    return appState();
  });

  // The vendor's own quota: printed by its program where it can (usage.js QUOTA); otherwise the page opens the program itself.
  handle('quota:check', async id => {
    providers.provider(id);
    if (!settings.available.includes(id)) throw new Error('refused');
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
    if (!quota.LIVE.includes(id) || !settings.available.includes(id)) return null;
    return liveQuota.read(id, force === true);
  });

  handle('research:samples', async action => {
    const mine = require('./model-samples').local(scorecard?.cells, boardHistory, Date.now());
    const filters = [{ name: '模型体验汇总', extensions: ['json'] }];
    if (action === 'export') {
      const data = modelSamples.export(mine);
      const pick = await dialog.showSaveDialog(window, { title: '仅导出本机汇总，含随机去重编号', defaultPath: 'model-experience.json', filters });
      if (!pick.canceled && pick.filePath) {
        if (!/\.json$/i.test(pick.filePath)) throw Error('请保存为 JSON 文件');
        writeStateJson(pick.filePath, data, 2);
      }
    } else if (action === 'import') {
      const pick = await dialog.showOpenDialog(window, { title: '选择自愿分享的模型体验汇总', properties: ['openFile'], filters });
      if (!pick.canceled && pick.filePaths[0]) {
        const stat = fs.statSync(pick.filePaths[0]);
        if (!stat.isFile() || stat.size > 128 * 1024) throw Error('请选择小于 128 KB 的模型体验文件');
        let snapshot;
        try { snapshot = JSON.parse(fs.readFileSync(pick.filePaths[0], 'utf8')); }
        catch { throw Error('无法读取模型体验文件'); }
        modelSamples.import(snapshot);
      }
    } else if (action === 'clear') {
      const result = await dialog.showMessageBox(window, { type: 'question', message: '清除所有已导入的汇总？本机评价将保留。', buttons: ['取消', '清除'], cancelId: 0 });
      if (result.response === 1) modelSamples.save([]);
    } else if (action !== 'view') throw Error('refused');
    return modelSamples.compare(mine);
  });

  handle('role:set', async (roleId, providerId) => {
    if(['research','runner'].includes(roleId)){
      const job = providerId && typeof providerId === 'object' && providerId.model === null && roleId === 'research'
        ? { provider: providerId.provider, model: providers.modelFor(providers.provider(providerId.provider).id, 'hard') } : providerId;
      settings.setRole(roleId,job);return appState();
    }
    providers.role(roleId);
    if (providerId !== null) providers.provider(providerId);
    settings.setRole(roleId, providerId);
    return appState();
  });

  handle('terminal:open', async (id, kind, cols, rows) => {
    if (id === 'github') {   // signing in to GitHub's own program, for sharing modules (share.js); a constant command
      if (kind !== 'connect') throw new Error('refused');
      const existing = terminalOf.get(id);
      if (existing !== undefined) terminals.close(existing);
      const { file, args } = providers.shellFor(await github.loginCommand());   // installs GitHub's own program first when there is none
      const terminal = terminals.open({ file, args, cols, rows, cwd: app.getPath('home'), env: { ...process.env } });
      terminalOf.set(id, terminal);
      return terminal;
    }
    const p = providers.provider(id);
    if (kind !== 'connect' && kind !== 'install' && kind !== 'update') throw new Error('refused');
    if (!settings.available.includes(id)) throw new Error('refused');
    const secret = kind === 'connect' && p.method === 'apikey' ? secrets.get(id) : null;
    if (kind === 'connect' && p.method === 'apikey' && !secret) throw new Error('请先保存这个服务的 Key');
    const existing = terminalOf.get(id);
    if (existing !== undefined) terminals.close(existing);
    // An update goes where the copy that runs lives (providers.updateLine), so an older copy earlier on PATH cannot keep the old version.
    const line = kind === 'update' ? providers.updateLine(id, (await providers.detect(id)).path) : null;
    const launched = providers.launch(id, kind, { secret, line });
    // An install or update downloads: a proxy set only in the system settings is filled in for it, and the download is watched so a
    // slow connection does not look like a hang (progress.js).
    const download = kind === 'install' || kind === 'update';
    const env = download ? { ...launched.env, ...(await providers.systemProxyEnv()) } : launched.env;
    const { file, args } = launched;
    const project = projectInfo();
    const terminal = terminals.open({ file, args, cols, rows, cwd: project ? project.folder : app.getPath('home'), env });
    terminalOf.set(id, terminal);
    if (download) {
      const watcher = progress.watchDownload({ onUpdate: u => send('terminal:progress', { id: terminal, ...u }) });
      watchDownloads.set(terminal, watcher);
      // Antigravity: how big the package is, so the bar can show a percentage (Electron's fetch follows the system proxy).
      if (providers.provider(id).id === 'antigravity') progress.agyTotalBytes(updateFetch).then(n => watcher.setTotal(n));
    }
    return terminal;
  });

  handle('terminal:input', async (terminal, data) => terminals.input(terminal, data));
  handle('terminal:resize', async (terminal, cols, rows) => terminals.resize(terminal, cols, rows));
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
      updateQueue.update(id, { kind, from: kind === 'update' ? from : null, to: before.latest || null,
        text: { reinstall: '开始重装……', update: '开始更新……', install: '开始安装……' }[kind], percent: 3 });
      const terminal = terminals.open({ file: launched.file, args: launched.args, cols: 160, rows: 40, cwd: app.getPath('home'), env });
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
          updateQueue.update(id, { step: 'download', percent, text: '正在下载程序本体：' + native.text, slow: native.slow, tail: v.tail.slice(-12) });
        } else if (npm) updateQueue.update(id, { step: v.step, percent: v.percent, text, slow: quiet >= updates.STALLED_MS, tail: v.tail.slice(-12) });
        else updateQueue.update(id, { tail: v.tail.slice(-12) });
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
        updateQueue.update(id, { step: 'download', text: '正在下载……', percent: 10 });
        watcher = progress.watchDownload({ onUpdate: u => updateQueue.update(id, { step: u.level === 'done' ? 'setup' : 'download',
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
          if (ended.status === 'done') interruptedUpdates.delete(id);
          resolve({ ...ended, tail: view.tail.slice(-12), step: 'end' });
        },
        cancel: () => { cancelled = true; terminals.close(terminal); },
      });
      updateCancel.set(id, () => { const f = followed.get(terminal); if (f) f.cancel(); });
    })().catch(error => resolve({ status: 'failed', text: plainMessage(error) }));
  }).finally(() => {
    updateCancel.delete(id);
    if (!quittingMidUpdate) updatesPending.end(id);   // quitting part way: kept, so the next start looks at it again
  });
  const updateCancel = new Map();   // provider id -> stop its running update
  const npmDownloads = new Set();    // files in npm's cache folder a running update already follows (progress.watchDownload)
  const plainMessage = error => String(error && error.message || error).slice(0, 200);
  updateQueue = updates.updateQueue({ run: runUpdate, onChange: list => send('updates:changed', list) });

  handle('updates:start', async ids => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 12) throw new Error('refused');
    const chosen = [...new Set(ids.map(String))].filter(id => settings.available.includes(id));
    chosen.forEach(id => providers.provider(id));
    return updateQueue.add(chosen);
  });
  handle('updates:cancel', async id => {
    if (updateQueue.cancel(String(id))) { const stop = updateCancel.get(String(id)); if (stop) stop(); }
    return updateQueue.list();
  });
  handle('updates:list', async () => updateQueue.list());
  handle('updates:clear', async () => { updateQueue.clear(); return updateQueue.list(); });

  handle('terminal:close', async terminal => {
    let providerId = null;
    for (const [id, t] of terminalOf) if (t === terminal) { providerId = id; terminalOf.delete(id); }
    stopWatching(terminal);
    const closed = terminals.close(terminal);
    if (providerId === 'claude' || providerId === 'codex') {
      await syncCliLogins({ onlyProvider: providerId, allowOffline: true }).catch(() => {});
    }
    return closed;
  });

  handle('requests:list', async () => {
    const project = projectInfo();
    if (!project) return [];
    const items = await requireBackend().request('request.list', { folder: project.folder, all: true });
    return items.filter(item => !building?.floors.data.projects[project.folder]?.retired?.includes(item.id)).map(item => ({ ...item,
      text: item.text + projectStore.supplementContext(project.folder, item.id), planning: planning.has(item.id), pr: prState(item.id) }));
  });

  const floorFor = (folder, request) => building.floors.floorOf(folder, request)?.id || 'f-default';
  const modeFor = (folder, request) => projectStore.professionalMode(folder, floorFor(folder, request));
  const teamRules = () => habitStore.rules.filter(text => /必须|一律|底线/.test(text) || expertTastes.PRINCIPLE.test(text) || !expertTastes.preference(text));

  function offerProfessional(folder, floor, words) {
    if (!projectStore.offerProfessional(folder, floor || 'f-default', words)) return;
    send('coordinator:changed', { folder });
  }
  handle('professional:set', async (expectedFolder, floor, value) => {
    const folder = projectInfo()?.folder;
    if (!folder || folder !== expectedFolder) throw new Error('项目已切换，请重新打开设置');
    if (floor !== null && floor !== 'f-default' && !building.floors.floor(folder, floor)) throw new Error('楼层已变化');
    projectStore.setProfessional(folder, value, floor);
    return appState();
  });
  handle('requests:submit', async (text, images, floor = null) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    if (typeof text !== 'string') throw new Error('请先写下你想做什么');
    if (floor !== null && typeof floor !== 'string') throw new Error('refused');
    offerProfessional(project.folder, floor, text);
    return submitRequest(project.folder, text, images, floor, text, null, 'auto');
  });

  // 小改动快车道 without a click: only for a plain build request in a project that already has files, outside 专业模式, with two AIs
  // connected (one writes, another checks). lane: 'auto' (the words alone decide, no AI), 'fast' or 'plan' (what the coordinator
  // judged; its "fast" still has to pass coordinator.fastAllowed). Anything else, or any doubt, keeps the full planning.
  function laneFor(folder, item, text, lane) {
    if (!lane || lane === 'plan' || tuningOf(item.id)?.planOnly) return 'plan';
    const small = lane === 'fast' ? coordinator.fastAllowed(text) : coordinator.smallChange(text);
    if (!small || (item.place && item.place.template !== 'build') || modeFor(folder, item.id)) return 'plan';
    const list = agents(pinnedOn('write', 'review'));
    if (list.length < 2 || coordinator.namedEmployee(text, list) || !listProjectFilesShallow(folder, 5).length) return 'plan';
    return 'fast';
  }

  // floor: the floor the user typed it on (or null: it goes on the ground floor, or on a research floor when it reads like an
  // experiment); item.place says where it went. kind: the kind of floor the coordinator's AI judged it needs (request-split.js);
  // it wins over the keywords, and the building gets that floor when it has none.
  async function submitRequest(folder, text, images, floor = null, words = text, sourceMessage = null, lane = null, kind = null) {
    building.checkFloor(folder,floor);
    if (images != null) attachmentsMod.validateAttachments(images);
    const item = sourceMessage
      ? (await requireBackend().request('request.submit_suggestions', { folder, message_id: sourceMessage, suggestions: [{ index: 0, text }] }))[0]
      : await requireBackend().request('request.submit', { folder, text });
    if (Array.isArray(images) && images.length && attachments) {
      try { attachments.save(item.id, images); } catch (error) {
        if (error instanceof attachmentsMod.AttachmentError) throw new Error(error.message);
        throw error;
      }
    }
    if (sourceMessage) attachments?.attachFrom(sourceMessage, item.id);
    const placed = sourceMessage && building.floors.floorOf(folder, item.id);
    try { item.place = placed ? { floor: placed.id, template: placed.template, auto: !floor } : await building.placed(folder, item, floor, words, kind); } catch (error) {
      if (floor) throw error;
      item.place = { floor: null, template: 'build', auto: false };
    }
    if (!(Array.isArray(images) && images.length) && laneFor(folder, item, words, lane) === 'fast') {
      projectStore.setFastLane(folder, item.id);
      item.lane = 'fast';
    }
    memory.noteRequest(text);
    tellPhone('requests', item.id);
    return item;
  }

  handle('attachments:list', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return attachments ? attachments.list(request) : [];
  });
  handle('attachments:add', async (request, images) => {
    if (typeof request !== 'string' || !Array.isArray(images)) throw new Error('refused');
    try { return attachments.save(request, images); } catch (error) {
      if (error instanceof attachmentsMod.AttachmentError) throw new Error(error.message);
      throw error;
    }
  });
  handle('attachments:remove', async (request, id) => {
    if (typeof request !== 'string' || typeof id !== 'string') throw new Error('refused');
    return attachments ? attachments.remove(request, id) : [];
  });

  handle('status:get', async () => requireBackend().request('status'));

  // ---- planning (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const backendCall = (method, params) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    return requireBackend().request(method, { folder: project.folder, ...params });
  };
  const callIn = (folder, method, params) => requireBackend().request(method, { ...params, folder });

  async function outlineFor(folder, request) {
    const state = await callIn(folder, 'outline.state', { request });
    const pro = modeFor(folder, request);
    if (state.latest?.outline.professional && !state.approval && !pro && !state.latest.outline.review?.items.some(planningReview.pending)) {
      const { professional, ...outline } = state.latest.outline;
      await callIn(folder, 'outline.edit', { request, outline, version: state.latest.version, leave_professional: true });
      return { ...(await callIn(folder, 'outline.state', { request })), professionalMode: false };
    }
    return { ...state, invitation: projectStore.projects[folder]?.professional.pending === true, professionalMode: state.approval ? Boolean(state.latest?.outline.professional) : pro };
  }
  // 大纲页的转轮 (outline-dials.js): which AI does each stage, and what turning one changes
  const outlineDials = require('./outline-dials');
  const dialsOf = async (state, folder, request) => {
    if ((building.floors.floorOf(folder, request)?.template || 'build') !== 'build') return null;
    const work = state.approval ? await callIn(folder, 'work.state', { request }) : null;
    let plan = null;
    try { plan = building.offices.peek('algorithm'); } catch { /* nobody can plan now: the drum has nothing to recommend */ }
    return outlineDials.view(state, { agents: connectedAgents(), entry: tuningOf(request), work, plan: plan && { provider: plan.provider, model: plan.model ?? null },
      tiers: settings.pinnedRoles.write ? {} : writerTiers(), effortOf: workEffortFor, table: modelChoices?.table(),
      presetOf: id => (providers.MODELS[id] ? providers.modelFor(id, 'normal') : null) });
  };
  const editFrom = (folder, request, outline, version) => callIn(folder, 'outline.edit', { request, outline: withRoleCopies(outline), version,
    difficulty_limits: settings.difficultyLimits, tiers: settings.pinnedRoles.write ? {} : writerTiers() });
  outlineDials.register({ handle, folder: () => projectInfo().folder, state: outlineFor, edit: editFrom, look: dialsOf,
    entry: tuningOf, tune: (request, patch) => tuningStore.set(request, patch),
    record: change => { try { modelChoices?.record(change); } catch { /* only a preference */ } } });
  handle('outline:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const folder = projectInfo().folder;
    const state = await outlineFor(folder, request);
    const plan = settings.roles.plan;
    const planner = plan;
    const progress = planningProgress.snapshot(folder, request);
    const critics = [...planning.keys()].filter(k => planning.get(k).folder === folder && k.startsWith(request + '\u0000')).map(k => k.split('\u0000')[1]);
    return { ...state, running: Boolean(progress), progress, critics, planner, reviewer: plan ? critic(plan) : null,
      agents: agentsShown(), attachments: attachments ? attachments.list(request) : [], dials: await dialsOf(state, folder, request),
      moved: track.why(request, state.latest?.outline),
      lane: projectStore.fastLane(folder, request) ? 'fast' : 'plan' };
  });

  async function reviewOutline(folder, request, job, output, context, signal, progress, area = null) {
    const plannerId=job.provider;
    const proposal = await callIn(folder, 'outline.review_input', { request, output });
    const seat = building.offices.panel(job,folder);
    const apply = (plan, change) => {
      if (area && !(change?.path?.[0] === 'modules' && ['tech','parts'].includes(change.path[2]))) {
        throw new Error('这条点评不属于当前细化的模块');
      }
      return planningReview.amendOutline(plan, change);
    };
    const result = await planningReview.convene({ planner:plannerId, ...seat, proposal, context, outline:true, arbitrate:settings.autopilot,
      validate: plan => Array.isArray(plan?.modules) && plan.modules.length > 0, apply,
      run: reviewRunner(runAI, progress, plannerId, provider => ({
        folder, signal, secret:secretOf(provider), model:provider===plannerId ? job.model : providers.modelFor(provider,'hard'),
        library:false, activity:{folder,request,step:'review',name:area ? '拆模块会审' : '大纲会审'}, purpose:area ? '拆模块会审' : '大纲会审',
      })),
    });
    return {output:'<<<OUTLINE_JSON\n' + JSON.stringify(result.proposal) + '\nOUTLINE_JSON>>>',
      panel:{review:result.review, changes:result.changes,
        ...(settings.critics.includes(result.review.critic) && !settings.autopilot ? {suggestions:result.suggestions} : {})}};
  }

  // Refine each area under its own lock. The project planner and an independent critic
  // settle its design before applying just those modules to the newest outline.
  async function refineArea(request, area, folder = projectInfo()?.folder) {
    if (typeof area !== 'string' || !area || area.length > 20) throw new Error('refused');
    if (planning.has(request)) throw new Error('这条需求正在规划中，请稍等');
    const key = request + '\u0000refine:' + area;
    if (planning.has(key)) throw new Error('「' + area + '」正在细化，请稍等');
    const controller = new AbortController();
    controller.folder = folder;
    controller.args = { kind: 'refine', who: area };
    planning.set(key, controller);
    const progress = planningProgress.begin(folder, request, key, 'refine');
    try {
      const state = await callIn(folder, 'outline.state', { request });
      const outline = state?.latest?.outline;
      const part = outline?.scale?.areas.find(a => a.name === area);
      const first = part && outline.modules.find(m => m.folder === part.folders[0]);
      if (!first?.dispatch) throw new Error('这部分还没分配由谁来写');
      const ask = await callIn(folder, 'outline.prompt', { request, kind: 'refine', area });
      const {job,result} = await building.offices.withLead('algorithm', job=>runAI(job.provider, ask.prompt, {
        folder, purpose: '细化大纲 · ' + area, secret: secretOf(job.provider), signal: controller.signal, model: job.model,
        stageRefs: dir => attachments ? attachments.stageInto(request, dir) : '',
        onProgress: progress.stage('refine', job.provider),
      }));
      const reviewed = await reviewOutline(folder, request, job, result.tail, '本次细化分区：' + area + '\n' + JSON.stringify({goal:outline.goal, contracts:outline.contracts, area:part}), controller.signal, progress, area);
      progress.stage('store');
      return await callIn(folder, 'outline.store', { request, kind: 'refine', area, provider: job.provider, ...reviewed });
    } finally {
      planning.delete(key);
      progress.finish();
    }
  }

  // Planning runs one at a time per request; second opinions ("挑毛病") can be asked of several AIs at once, each under its own key.
  async function runOutline(request, kind, note, who, folder, decisions, userWords = note) {
    if (typeof request !== 'string' || !['draft', 'revise', 'critique', 'refine'].includes(kind)) throw new Error('refused');
    if (kind === 'refine') return refineArea(request, who, folder || projectInfo()?.folder);
    const busy = planning.has(request) || [...planning.keys()].some(k => k.startsWith(request + '\u0000'));
    if (kind !== 'critique' && busy) throw new Error('这条需求正在规划中，请稍等');
    if (kind === 'critique' && planning.has(request)) throw new Error('这条需求正在规划中，请稍等');
    if (kind === 'critique' && who !== undefined && who !== null && !connectedAgents().some(a => a.id === who)) throw new Error('这个 AI 还没连接');
    const planRole = kind === 'critique' ? null : planningRole();
    const leadership=building.offices.job('algorithm');
    const planId=leadership.provider;
    const id = kind === 'critique' ? (who || critic(planId)) : planId;
    const key = kind === 'critique' ? request + '\u0000' + id : request;
    if (planning.has(key)) throw new Error(providers.provider(id).name + ' 正在挑毛病，请稍等');
    const lists = { agents: agents(), candidates: [], roles: offeredRoles(), rules: teamRules() };
    let named = null;   // API 直连 in this outline: only where the person put it (direct-use.js)
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    lists.professional = modeFor(project.folder, request);
    if (lists.professional && decisions && kind === 'draft') lists.decisions = decisions;
    if (kind === 'revise' && userWords !== null && typeof note === 'string') noteWishes(note, request);
    if (!lists.agents.length) throw new Error('请先在“AI 助手”里连接至少一个 AI');
    const controller = new AbortController();
    controller.folder = project.folder;
    controller.args = { kind, note, who, decisions, userWords };   // written again as asked after 「停下」 and 「继续」
    planning.set(key, controller);   // taken before the preparation, so a second click cannot start a second planner
    const progress = planningProgress.begin(project.folder, request, key, kind);
    try {
      if (kind === 'critique') {
        const latest = await callIn(project.folder, 'outline.state', {request});
        // Older desktop clients automatically request a critique after a draft. This version already had its one hearing.
        if (latest.latest?.outline.review) return latest.critiques.find(opinion => opinion.provider === id) || {suggestions:[]};
        if (latest.latest?.author === 'ai' && latest.latest.provider === id) throw new Error('请让另一家 AI 点评这份大纲');
      }
      const item = await callIn(project.folder, 'request.get', { request });
      const query = [userWords, item.text].filter(Boolean).join(' ');
      const preferences = kind === 'draft' || kind === 'revise'
        ? memory.forPlanning(project.folder, projectStore.planningLines(project.folder, 7, query), { scopedTastes: true, query }) : [];
      const floor = building.floors.floorOf(project.folder, request);
      const before = kind === 'draft' ? null : (await callIn(project.folder, 'outline.state', { request })).latest?.outline;
      named = directUse.of({ agents: connectedAgents(), words: [item.text, kind === 'revise' ? userWords : ''], pinned: settings.pinnedRoles, jobs: settings.roles,
        roles: lists.roles, before });
      if (named) lists.agents = agents(named.ids);
      await building.manager.prepareTaste(project.folder, item, floor);
      if (kind === 'revise' && typeof userWords === 'string' && userWords) await building.manager.prepareTaste(project.folder, item, floor, userWords, true);
      let shelf = null;
      if (kind !== 'critique') {
        shelf = await libraryShelfNow().catch(() => null);
        if (shelf) Object.assign(lists, libraryShelf.forPlanner(shelf));
      }
      const ask = await callIn(project.folder, 'outline.prompt', { request, kind, note: typeof note === 'string' ? note : '', ...lists,
        ...(preferences.length ? { preferences } : {}), ...(kind === 'draft' || kind === 'revise' ? { policy: dispatchPolicy() } : {}) });
      if(kind==='draft'||kind==='revise') {await building.takeover.preview(project.folder); ask.prompt+=building.takeover.context(project.folder,'build');}
      ask.prompt += building.experts.prompt(project.folder, request, floor?.template || 'build', [floor?.goal, item.text].filter(Boolean).join(' '));
      ask.prompt += projectStore.supplementContext(project.folder, request, { forAI: true });
      ask.prompt += ideaActions.plannerNotes(building.experts,project.folder,request,planRole);
      if (controller.signal.aborted) throw new Error('已取消');
      let usedJob, result;
      const activity = { folder: project.folder, request, step: kind, name: kind === 'critique' ? '审查大纲' : '拟定大纲' };
      const stageForPlan = dir => {
        if (shelf) { try { libraryTexts.stage(dir, libraryShelf.DIR, shelf); } catch { /* the names in the prompt are enough to pick from */ } }
        return attachments ? attachments.stageInto(request, dir) : '';
      };
      const run = (job, prompt = ask.prompt) => runAI(job.provider, prompt, {
        library: false,   // it has its own shelf (stageForPlan)
        activity, stage: kind === 'critique' ? 'check' : 'plan',   // /effort 规划 (request-tuning.js)
        secret:secretOf(job.provider),signal:controller.signal,model:job.model,
        purpose:path.basename(project.folder)+' · '+(kind==='critique'?'审查大纲':'拟定大纲')+' · '+request,stageRefs:stageForPlan,
        onProgress: progress.stage(kind === 'critique' ? 'critique' : 'draft', job.provider),
      });
      if(kind==='critique') {
        usedJob={provider:id,model:providers.modelFor(id,'hard')};
        result=await run(usedJob);
      } else {
        ({job:usedJob,result}=await building.offices.withLead('algorithm', job => run(job), leadership));
        if (result.actualProvider && result.actualProvider !== usedJob.provider) usedJob = { ...usedJob, provider: result.actualProvider, model: result.actualModel ?? null };
      }
      const usedId=usedJob.provider;
      let moves = [], habits = [];   // what the records moved, and the person's habits they speak against (track-record.js)
      const scoreFor = async output => {
        moves = []; habits = [];
        if (kind !== 'draft' && kind !== 'revise') return;
        try {
          const specified = coordinator.namedEmployee(item.text, lists.agents) ||
            (kind === 'revise' && coordinator.namedEmployee(userWords, lists.agents));
          // 难度打分公式: the level decides the writer's model, unless the user named who writes
          const tiers = specified || settings.pinnedRoles.write ? {} : writerTiers();
          Object.assign(lists, { tiers, difficulty_limits: settings.difficultyLimits });
          const { modules } = await callIn(project.folder, 'outline.review_input', {
            request, output, score_for: kind, professional: lists.professional, roles: lists.roles, tiers, difficulty_limits: lists.difficulty_limits,
          });
          const all = lists.agents.flatMap(a => a.models.map(m => ({provider:a.id, model:m.model}))).filter(job=>feasibleJob(job));
          const choices = providers.standing(all.map(job => ({ ...job, id: job.provider }))).map(({ id: _, ...job }) => job);   // what the app may move work to by itself
          const quotas = liveQuota.forRouting(quota.LIVE);
          lists.scores = modules.map(m => costs.recommend(m, choices, scorecard?.cells, settings.dispatchMode,
            specified || (kind === 'revise' && !m.fixed_dispatch) ? {write:true,review:true} : settings.pinnedRoles, { quotas, tiers }));
          // the user's own earlier changes on this kind of task (model-choices.js) move a module to the AI they point to
          const kept = new Set();   // the person's habit speaks for this one: not shared out below
          if (modelChoices && !specified && kind === 'draft') modules.forEach((m, i) => {
            const sc = lists.scores[i];
            for (const role of ['write', 'review']) {
              if (settings.pinnedRoles[role] || (m.fixed_dispatch?.includes(role) ?? m.roles?.[role])) continue;
              const current = sc[role] || m.dispatch?.[role];
              const other = (sc[role === 'write' ? 'review' : 'write'] || m.dispatch?.[role === 'write' ? 'review' : 'write'])?.provider;
              const want = modelChoices.steer(role, sc.kind, current, choices, lists.agents.length > 1 ? other : null);
              if (!want || leftHabit(role, sc.kind, want.provider)) continue;
              kept.add(i + role);
              if (sc.moves?.[role]) {   // the person's habit goes first; much worse here: asked about once
                habits.push({ role, kind: sc.kind, difficulty: sc.difficulty, habit: want, better: sc.moves[role].to });
                delete sc.moves[role];
              }
              sc[role] = role === 'write' && tiers[want.provider]?.[sc.difficulty] !== undefined ? { ...want, model: tiers[want.provider][sc.difficulty] } : want;
            }
          });
          named?.keep(modules, lists.scores, { agents: lists.agents, tiers });
          // 按剩余额度轮流分: what no record, habit or choice speaks for goes to whoever is freer
          const even = !specified && kind === 'draft' ? fairShare.modules(modules, lists.scores, { choices, tiers, quotas, work: workload() || {},
            available: lists.agents.filter(a => !coolingDown(a.id)).map(a => a.id),
            free: (i, role) => !settings.pinnedRoles[role] && !kept.has(i + role) && !lists.scores[i].moves?.[role]
              && !(modules[i].fixed_dispatch?.includes(role) ?? modules[i].roles?.[role]) }) : [];
          modules.forEach((m, i) => outlineDials.follow(lists.scores[i], m, tuningOf(request), all));   // the AI turned to for the whole stage
          // only what is still where the records put it: the person's own choice for the stage goes first, and is not asked about
          const still = (sc, role, job) => sc[role]?.provider === job.provider && (sc[role].model ?? null) === (job.model ?? null);
          moves = lists.scores.flatMap((sc, i) => Object.entries(sc.moves || {}).filter(([role, move]) => still(sc, role, move.to))
            .map(([role, move]) => ({ ...move, role, folder: modules[i].folder })));
          moves.push(...even.filter(move => still(lists.scores[modules.findIndex(m => m.folder === move.folder)] || {}, move.role, move.to)));
          if (tuningOf(request)?.follow) habits = habits.filter(h => !tuningOf(request).follow[h.role]);
          // shadow view of each module's writer, with the other modules as the work lined up after it
          const lined = lists.scores.map((sc, i) => ({ name: modules[i].name, ...(sc.write || modules[i].dispatch?.write || {}), mode: 'write' }))
            .filter(q => q.provider);
          lists.scores.forEach((sc, i) => sc.write && dispatchShadow('outline', sc.write, choices.map(c => ({ ...c, mode: 'write' })),
            { queue: lined.filter((_, j) => j > i), task: { kind: sc.kind, difficulty: sc.difficulty, role: 'write' } }));
        } catch { delete lists.scores; /* the planning ledger still validates the original output */ }
      };
      // 检查按难度: an outline of one or two simple modules is not argued over by two AIs first; each module is still checked by another
      // AI once written. The person's own critics and the professional mode keep the hearing.
      const simpleOutline = async output => {
        if (lists.professional || settings.critics.length) return false;
        const { modules } = await itsFault(callIn(project.folder, 'outline.review_input', { request, output, score_for: kind, professional: false,
          roles: lists.roles, tiers: {}, difficulty_limits: settings.difficultyLimits }));
        return modules.length <= 2 && modules.every(m => m.difficulty === 'light');
      };
      // what the outline itself has wrong, as against the plan having moved on meanwhile (approved, changed) or an AI that could not answer
      const itsFault = work => work.catch(error => {
        if (!/已经确认|刚有变化|还没有大纲|关键分歧|不支持的操作|已变化|当前细化|后台程序|请求格式不对/.test(error.message)) error.outlineWrong = true;
        throw error;
      });
      const storeOutline = async output => {
        if (kind !== 'critique') await itsFault(callIn(project.folder, 'outline.review_input', { request, output }));
        if (kind !== 'critique' && lists.professional !== modeFor(project.folder, request)) throw new Error('规划期间专业模式设置已变化，请重新规划');
        const reviewed = kind === 'critique' || await simpleOutline(output) ? {output}
          : await reviewOutline(project.folder, request, usedJob, output, item.text, controller.signal, progress);
        await scoreFor(reviewed.output);
        progress.stage('store', null, kind === 'critique' ? '保存大纲点评' : undefined);
        const was = tuningOf(request)?.parts ? (await callIn(project.folder, 'outline.state', { request })).latest?.outline : null;
        const saved = await itsFault(callIn(project.folder,'outline.store',{request,kind,provider:usedId,...reviewed,version:ask.version,...lists}));
        // what was said for one module follows it to its new place in the rewritten outline
        if (was && kind !== 'critique') {
          const now = (await callIn(project.folder, 'outline.state', { request })).latest?.outline;
          for (const patch of outlineDials.renumber(tuningOf(request), was, now)) tuningStore.set(request, patch);
        }
        return saved;
      };
      let stored;
      try { stored = await storeOutline(result.tail); }
      catch (error) {
        // anything wrong with the outline itself is put right once by the AI that wrote it, before the person hears of it
        if (!error.outlineWrong || controller.signal.aborted) throw error;
        const repair = await run(usedJob, ask.prompt + '\n上次的回答需要改一处：' + error.message + '。只改这一处，其余照旧，完整交回。\n' + result.tail);
        stored = await storeOutline(repair.tail);
      }
      track.moved(request, moves);
      askHabit(habits).catch(() => {});
      if (notifier) {
        notifier.tell(kind === 'critique' ? 'critique' : (settings.autopilot ? 'outline_ready' : 'outline'),
          { folder: project ? project.folder : null, request, quiet: settings.autopilot });
      }
      if (kind !== 'critique') troubles?.outlineDone(request);
      return usedId !== id ? { ...stored, switchedFrom: id, switchedTo: usedId } : stored;
    } catch (error) {
      if (kind !== 'critique' && !controller.signal.aborted)
        troubles?.outline({ folder: project.folder, request, provider: id, error, kind, note: typeof note === 'string' ? note : null, who, decisions, userWords });
      throw error;
    } finally {
      planning.delete(key);
      progress.finish();
    }
  }
  handle('outline:run', (request, kind, note, who, decisions, userWords) => goAhead(request) || runOutline(request, kind, note, who, null, decisions, userWords));

  // 小改动快车道 (Warp-style adaptive ceremony): skips heavyweight multi-module planning while keeping full sandbox isolation,
  // zero-token preflight checks, cross-AI review, native confirmation, and rollback.
  handle('outline:fast', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const item = await backendCall('request.get', { request });
    const list = agents(pinnedOn('write', 'review'));
    // A saved fast lane or the manual shortcut must respect complex work and the user's named team too.
    if (modeFor(projectInfo().folder, request) || !coordinator.fastAllowed(item.text, list)) {
      await runOutline(request, 'draft');
      return { approved: false };
    }
    if (!list.length) throw new Error('请先在“AI 助手”里连接至少一个 AI');
    const pick = id => list.find(a => a.id === id) || null;
    const writerAgent = pick(settings.roles.write) || providers.RANKING.write.map(pick).find(Boolean) || list[0];
    const reviewerAgent = (pick(settings.roles.review) && settings.roles.review !== writerAgent.id ? pick(settings.roles.review) : null)
      || providers.RANKING.review.map(pick).find(a => a && a.id !== writerAgent.id)
      || list.find(a => a.id !== writerAgent.id);
    if (!reviewerAgent) throw new Error('小改动也要由另一家 AI 检查，请在“AI 助手”里再连一家');
    const levels = costs.fastLevels(settings.dispatchMode);   // cheap ones do, expensive ones check (均衡)
    const fastJob = (a, level) => ({ provider: a.id,
      model: a.id === 'openai-compat' ? a.models[0].model : providers.modelFor(a.id, level) });
    const writeJob = fastJob(writerAgent, levels.write);
    const reviewJob = fastJob(reviewerAgent, levels.review);
    const fast={name:'快速改动',what:item.text,difficulty:'normal',dispatch:{write:writeJob,review:reviewJob}};
    const choices = level => list.map(a => fastJob(a, level)).filter(job => feasibleJob(job));
    const pin=settings.pinnedRoles;
    const quotas = liveQuota.forRouting(quota.LIVE);
    const write=costs.recommend(fast,choices(levels.write),scorecard?.cells,settings.dispatchMode,{...pin,review:true},{ quotas }).write || writeJob;
    fast.dispatch.write=write;
    const review=costs.recommend(fast,choices(levels.review),scorecard?.cells,settings.dispatchMode,{...pin,write:true},{ quotas }).review || reviewJob;
    dispatchShadow('fast', write, choices(levels.write).map(j => ({ ...j, mode: 'write' })), { queue: [{ name: '检查这次改动', ...review, mode: 'review' }], task: { role: 'write', level: levels.write } });
    await backendCall('outline.fast', { request, agents:list, write, review, score_kind:costs.classify(fast.name,fast.what), rules:teamRules() });
    return approveWith(request, async ({ folder, message, detail, covering }) => {
      if (covering) return covering;
      return askScope(folder, request, '小改动快车道：直接开工？', detail);
    });
  });

  handle('outline:cancel', async request => {
    const keys = [...planning.keys()].filter(k => k === request || k.startsWith(request + '\u0000'));
    for (const k of keys) planning.get(k).abort();
    return keys.length > 0;
  });

  handle('outline:edit', async (request, outline, version) => {
    if (typeof request !== 'string' || !outline || typeof outline !== 'object') throw new Error('refused');
    const before = modelChoices ? await backendCall('outline.state', { request }).then(s => s?.latest?.outline || null).catch(() => null) : null;
    const saved = await editFrom(projectInfo().folder, request, outline, version);
    // the person moved a module to another AI: that weighs on who gets this kind of task next time (model-choices.js)
    for (const change of require('./model-choices').outlineChanges(before, outline)) {
      try { modelChoices.record(change); } catch { /* only a preference */ }
    }
    return saved;
  });

  // The start approval. A card above the chat box (chat-ask.js; native dialog until the page is ready): the page's script cannot
  // answer it, only a real click there, so only the person at the computer can confirm. The person picks
  // how far the approval reaches (permits.js): within it, continuing asks nothing; red lines are still asked every time.
  const START_RULES = '没有前置的模块同时开工，有前置的等前置做完后自动接上；每个模块按大纲里的标准验收，由上面写的 AI 和模型来做，确认后不变。\n'
    + '做的过程中发现大纲漏了一块，会自己补上再告诉你；明显多花额度或会改变目标时先问你。\n'
    + '它们在软件自己的工作副本里做，不直接改你的项目文件夹；全部做完后，放进你的项目文件夹前会再问你。\n'
    + '随时可以点“停下”；关掉软件时会做完当前这一步再停。';
  const SCOPE_BUTTONS = ['开工（这个项目 7 天内不再问）', '开工（这条需求做完为止）', '开工（先做 2 小时）', '先不了'];
  const SCOPE_KINDS = ['project', 'request', 'hours'];
  const REQUEST_SCOPE_WORDS = '从现在到这条需求的所有模块完成，软件不再问你“要不要继续”，关掉软件再打开也会接着做。\n'
    + '只管这一条需求、这一版大纲；大纲改了会重新问你。做完后这个批准自动结束。\n'
    + '删除文件、写到项目以外、联网付费、碰账号和密钥，仍然每次单独问你。\n'
    + '随时可以点“停下”，或在“授权记录”里撤销。';

  // Ask for an approval and its scope. Returns the new permit, or null when the person said no.
  async function askScope(folder, request, message, detail) {
    for (;;) {
      const answer = await askDialog.showMessageBox(window, {
        type: 'question', buttons: SCOPE_BUTTONS, defaultId: 0, cancelId: 3, noLink: true, message,
        detail: detail + '\n\n批准范围：“这个项目 7 天内”这 7 天里这个项目的需求继续做、新需求确认大纲后直接开工，都不再多问；'
          + '“这条需求做完为止”只管这一条；“先做 2 小时”和以前一样，到时再问。',
      });
      if (answer.response === 3) return null;
      const kind = SCOPE_KINDS[answer.response];
      if (kind === 'request') {
        const sure = await askDialog.showMessageBox(window, {
          type: 'info', buttons: ['明白了，开工', '换一个范围'], defaultId: 0, cancelId: 1, noLink: true,
          message: '“这条需求做完为止”管什么', detail: REQUEST_SCOPE_WORDS,
        });
        if (sure.response !== 0) continue;
      }
      return permits.grant(kind, folder, request);
    }
  }

  askAgainScope = (folder, request) => askScope(folder, request, '这次批准的时间到了，要继续做吗？', START_RULES);

  // A grant in the work ledger under the permit (the ledger keeps its own time limit for it).
  const startUnder = (folder, request, permit) => callIn(folder, 'work.start', {
    request, ...PermitStore.ledger(permit),
    ...(settings && settings.autopilot ? { defer_person: true } : {}),
    go_ahead: true,   // 决定卡片: an acceptance that can be undone and has a clear recommendation goes on as recommended
  });

  async function begin(folder, request, permit) {
    goAhead(request);
    // a project on GitHub starts from GitHub's newest version (only a plain fast-forward; the user's own changes are never touched)
    if (github.link(folder) && !worker.workspace(request).exists()) await github.sync(folder).catch(() => null);
    await startUnder(folder, request, permit);
    await aligner.begun(folder, request).catch(() => {});   // what changed in the project since its outline was made
    noteQuotaStart(request);
    await Promise.race([quotaPlan.refresh(), new Promise(done => setTimeout(done, 3000))]);   // who will run out before it is done; never holds the start up
    worker.begin(folder, request);
    stayAwake();
  }

  // Confirming an outline starts its work. decide({ folder, message, detail, covering }) returns the approval to start under, or null:
  // at the computer, its native dialogs; from the phone, the scope picked there (docs/mobile.md). version: the version the phone
  // showed, which must still be the latest.
  async function approveWith(request, decide, version, folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await outlineFor(project.folder, request);
    if (state.professionalMode && !state.latest?.outline.professional) throw new Error('请先让 AI 补齐四项专业约束，再确认大纲');
    if (!state.latest) throw new Error('还没有大纲');
    if (version !== undefined && version !== state.latest.version) throw new Error('大纲刚改过，请先看一眼新的这一版');
    if (state.approval) throw new Error('这一版大纲已经确认过了');
    if (state.latest.outline.review?.items.some(planningReview.pending)) throw new Error('这版大纲有关键分歧，请先选定方向');
    checkDispatch(state.latest.outline);   // every module handed out to a connected AI before anything is confirmed
    if (worker.busy(request)) throw new Error('这条需求正在做');
    const message = '按第 ' + state.latest.version + ' 版大纲开工？';
    const detail = '确认后这一版大纲就定下来了，之后的开发和验收都按它来。\n\n' + dispatchWords(state.latest.outline, request) + '\n\n' + START_RULES;
    const permit = await decide({ folder: project.folder, message, detail, covering: permits.covering(project.folder, request) });
    if (!permit) return { approved: false };
    if (modeFor(project.folder, request) !== state.professionalMode) throw new Error('项目设置已变化，请重新看一眼大纲');
    const approval = await callIn(project.folder, 'outline.approve', { request, version: state.latest.version, digest: state.latest.digest });
    memory.noteAnswers(state.latest.outline.questions);
    await begin(project.folder, request, permit);
    return { approved: true, approval };
  }

  // 全交给 AI: a polished outline starts by itself, but only inside an approval the person already gave for this project (its 7 days).
  // Without one nothing starts: the outline waits for 开工 like at the other levels, and that question offers the 7 days.
  handle('outline:auto-start', async request => {
    if (settings.handsOff !== 'full' || modeFor(projectInfo().folder, request)) return { approved: false };
    if (tuningOf(request)?.planOnly) return { approved: false };   // /plan: the outline waits for 开工 even here
    return approveWith(request, async ({ covering }) => covering || null);
  });

  handle('outline:approve', async (request, version) => approveWith(request, async ({ folder, message, detail, covering }) => {
    if (covering) {   // the project's 7 days: the outline is still confirmed by the person, with no second question about starting
      const answer = await askDialog.showMessageBox(window, {
        type: 'question', buttons: ['确认，按这一版开工', '再看看'], defaultId: 1, cancelId: 1, noLink: true, message,
        detail: detail + '\n\n这个项目在“这个项目 7 天内”的批准范围里，确认后直接开工。',
      });
      return answer.response === 0 ? covering : null;
    }
    return askScope(folder, request, message, detail);
  }, version));

  // ---- the work (docs/desktop-planning-design.md steps 5-6; super_agent/local_work.py) ----------------------------------------
  async function reportDiff(folder, request, part, index, revision, offset) {
    if (!Number.isSafeInteger(index) || index < 0 || !folder) throw new Error('找不到这份汇报');
    if (part === 'round') {
      const state = building.research.get(request);
      const round = state?.folder === folder && state.rounds.find(r => r.n === index);
      if (!round?.professional) throw new Error('这个项目里找不到这轮汇报');
      return nextDiff(building.research.workspaceFor(request), { base: round.professionalBase, commits: [round.change.commit] }, revision, offset);
    }
    if (part !== 'module') throw new Error('找不到这份汇报');
    const state = await callIn(folder, 'work.state', { request });
    return nextDiff(worker.workspace(request), state?.modules[index]?.professional, revision, offset);
  }
  handle('professional:diff', (request, part, index, revision, offset) => reportDiff(projectInfo()?.folder, request, part, index, revision, offset));
  handle('work:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    await worker.recover(request, projectInfo()?.folder || null);
    const live = worker.current(request);
    const state = await backendCall('work.state', { request });
    if (!state) return null;
    const folder = projectInfo()?.folder;
    if (folder) scorecard?.cells.observe(folder, request, trackRecord.withReactions(state), costs.classify);
    for (const m of state.modules) {   // where each accepted module is in your library, and whether it was shared
      const saved = localLibrary.find(request, m.index);
      m.library = saved ? { id: saved.id, shared: saved.meta.shared && { ...saved.meta.shared, state: publicShares.stateOf(saved.meta.shared.url) } } : null;
    }
    const project = projectInfo();
    const permit = project ? permits.covering(project.folder, request) : null;
    const ws = worker.workspace(request);
    let previewOpener = null;
    const gh = project ? await githubOf(project.folder, request) : null;
    await attachReports(state, ws, gh);
    if ((!state.applied || (gh && gh.pr && gh.pr.state === 'open')) && ws.exists() && fs.existsSync(ws.files)) {
      const plan = launch.detect(ws.files, []);
      if (plan.kind !== 'none') {
        previewOpener = { kind: plan.kind, words: plan.words, how: plan.how, running: previewLaunches ? previewLaunches.view(request) : null };
      }
    }
    const backupDir = path.join(app.getPath('userData'), 'backups', workKey(request));
    return { ...state, live, others: worker.current().filter(a => a.request !== request).length,
      notesVault: project ? settings.notesVault(project.folder) : null,
      permit: permit && { id: permit.id, kind: permit.kind, until: permit.until },
      quotaStart: quotaStarts.data[request] ? quotaStarts.data[request].readings : {},
      opener: state.applied && project ? openerOf(project.folder, request, state.applied_files) : null,
      previewOpener,
      artifacts: artifacts ? artifacts.viewFor(request) : {},
      backups: Workspace.listBackups(backupDir),
      arenas: arenaStore ? arenaStore.read(request) : {},
      attachments: attachments ? attachments.list(request) : [],
      github: gh };
  });

  // Going on with an approved request. decide({ folder, message, detail }) is asked only when no approval covers it.
  async function startWith(request, decide, folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const outline = await callIn(project.folder, 'outline.state', { request });
    if (!outline.approval) throw new Error('请先确认大纲');
    const state = await callIn(project.folder, 'work.state', { request });
    const approved = outline.latest;   // the approved version is the latest (frozen)
    checkDispatch(approved.outline);
    if (worker.busy(request)) throw new Error('这条需求正在做');
    if (state && state.grant.active) {   // still approved (it paused to wait for you): just go on
      goAhead(request);
      worker.begin(project.folder, request);
      return { started: true };
    }
    let permit = permits.covering(project.folder, request);
    if (permit) {
      permits.note({ category: 'start', folder: project.folder, request, decision: 'auto', words: '继续做（在“' + PERMIT_KINDS[permit.kind] + '”范围内，不再问）' });
      permits.save();
    } else {
      const done = state ? state.modules.filter(m => m.done).length : 0;
      permit = await decide({ folder: project.folder,
        message: state ? '继续做这条需求？（已完成 ' + done + ' / ' + state.modules.length + ' 个模块）' : '按确认的大纲开工？',
        detail: dispatchWords(approved.outline, request) + '\n\n' + START_RULES });
      if (!permit) return { started: false };
    }
    await begin(project.folder, request, permit);
    return { started: true };
  }

  handle('work:start', async request => startWith(request, ({ folder, message, detail }) => askScope(folder, request, message, detail)));

  // What the phone's confirm sheet says before a start: the same words as the dialogs above, and whether an approval already covers it.
  async function startWords(request, folder) {
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const outline = await callIn(project.folder, 'outline.state', { request });
    if (!outline.latest) throw new Error('还没有大纲');
    const covering = permits.covering(project.folder, request);
    if (!outline.approval) {
      return { title: '按第 ' + outline.latest.version + ' 版大纲开工？', covered: Boolean(covering), requestWords: REQUEST_SCOPE_WORDS,
        detail: '确认后这一版大纲就定下来了，之后的开发和验收都按它来。\n\n' + dispatchWords(outline.latest.outline, request) + '\n\n' + START_RULES };
    }
    const state = await callIn(project.folder, 'work.state', { request });
    const done = state ? state.modules.filter(m => m.done).length : 0;
    return { title: state ? '继续做这条需求？（已完成 ' + done + ' / ' + state.modules.length + ' 个模块）' : '按确认的大纲开工？',
      covered: Boolean(covering) || Boolean(state && state.grant.active), requestWords: REQUEST_SCOPE_WORDS,
      detail: dispatchWords(outline.latest.outline, request) + '\n\n' + START_RULES };
  }

  // The phone's start: the scope the person picked on the phone after reading the same words (or the approval that covers it).
  const phoneDecides = (request, scope) => async ({ folder, covering }) => {
    if (covering) return covering;
    if (!scope || !SCOPE_KINDS.includes(scope)) throw new Error('请先选一个批准范围');
    return permits.grant(scope, folder, request);
  };

  // A decision made on the bulletin board belongs to the building on the card,
  // even when another project is open on the computer.
  const decisionId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
  async function researchPivot(input, folder) {
    if (!decisionId(input?.request) || !decisionId(input?.pivot) || typeof input.approve !== 'boolean')
      throw new Error('请求格式不对');
    return building.researchPivot(folder, input);
  }
  async function reviewChoice(input, folder) {
    if (!decisionId(input?.request) || !decisionId(input?.item) || !['planner', 'critic'].includes(input.side))
      throw new Error('请求格式不对');
    if (building.floors.floorOf(folder, input.request)?.template === 'research') return building.pivotReviewChoice(folder, input);
    const { request, item, side } = input;
    const result = await callIn(folder, 'outline.review_choice', { request, item, side });
    send('phone:changed', { kind: 'outline', request });
    tellPhone('requests', request);
    return result;
  }
  function desktopDecision(action, input) {
    const folder = input?.project === undefined ? projectInfo()?.folder : phoneActions.folderFor(input.project);
    if (!folder) throw new Error('找不到这个项目');
    return action(input, folder);
  }
  for(const [channel,name] of Object.entries({'research:joint':'research-joint','research:stop-joint':'stop-joint','research:redo-synthesis':'redo-synthesis','floor:ticket-decide':'ticket-decide','floor:field-verdict':'field-verdict','floor:paper-left':'paper-left','machines:power':'machine-power','models:fetch':'fetch-model'}))
    handle(channel,input=>desktopDecision((body,folder)=>building.actions[name](folder,body),input));
  handle('research:pivot', input => desktopDecision(researchPivot, input));
  handle('outline:review-choice', input => desktopDecision(reviewChoice, input));

  // ---- the phone link (phone.js, docs/mobile.md): the same actions as the page above, with the phone's own confirm in place of the
  // native dialogs. Off until the user first asks for a QR code; then on at every start while a phone is paired.
  const saveDistrictName = name => {
    const saved = settings.setDistrictName(name);
    send('district:name-changed', saved);
    return saved;
  };
  handle('district:name', () => settings.districtName);
  handle('district:set-name', name => {
    const saved = saveDistrictName(name);
    tellPhone('district');
    return saved;
  });
  // 「看过了」from the computer's list or board, or a phone's board: one record on this computer for both (attention.js).
  async function attentionSeen(ids) {
    if (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string' || id.length > 200)) throw new Error('refused');
    const raw = await phoneActions.listProjects({ allRooms: true });
    markSeen(ids, districtView(raw, { ...questionsNow(), seen: {} }).ids);
    return districtView(raw, questionsNow());
  }
  const phoneActions = {
    attentionSeen,
    // 对话框里的权限请求 (chat-ask.js): the phone sees the same cards; red lines stay for the computer
    asks: () => chatAsk.list(),
    answerAsk: (id, index, picked, always) => chatAsk.answer(id, index, 'phone', picked, always),
    machineViews:()=>building.machineViews(),
    officeAction:(name,body,folder)=>building.actions[name](folder,body),
    researchPivot,
    reviewChoice,
    confirmPaperEvidence: (folder, request, identity) => building.confirmPaperEvidence(folder, request, identity),
    decideExpertDraft: (draftId, keep) => building.decideExpertDraft(draftId, keep),
    stopResearch: (folder, request) => building.stopResearch(folder, request),
    districtInputs,
    districtName: () => settings.districtName,
    setDistrictName: saveDistrictName,
    ideaCount: () => ideas.openCount(),
    ideas: (action,scope,ref,options) => ideaAction(action,scope,ref,options),
    guideIdea: input => ideas.turn(input),
    districtInquiry: (projects,text,folder) => districtInquiry(building.floors,projects,text,folder,building.reopen),
    // 「额度还够吗」「哪个需求花得最多」: the river picture, with one sentence of what it says
    quotaReport: async () => {
      const map = await quotaPlan.view();
      return { reply: quotaMap.words(map), links: [], choices: [], blocks: [{ type: 'quota', map }] };
    },
    districtReport: (named,projects) => districtReport(projects, districtInputs(), budget.spendingByProject(), named),
    appState: activityState,
    // every project folder chosen before, the one open on the computer first; the phone looks into any of them without switching
    // the computer's own page
    listProjects: async ({ withItems = true, allRooms = false } = {}) => {
      const open = projectInfo();
      const folders = withItems ? settings.projects : settings.projects.filter(directoryExists);
      return Promise.all(folders.map(async folder => {
        const p = { folder, name: path.basename(folder) || folder, current: open?.folder === folder, archived: Boolean(ideas.archived(projectId(folder))) };
        if (!withItems) return p;
        if (!directoryExists(folder)) return { ...p, items: [], brief: { ...projectBrief(folder, [], true), dim: true, folderMissing: true } };
        try {
          const items = await phoneActions.listRequests(folder);
          const brief = projectBrief(folder,items);
          return { ...p, items, brief: allRooms ? brief : districtBrief(brief) };
        } catch {
          return { ...p, items: [], brief: projectBrief(folder, [], true) };
        }
      }));
    },
    shelf: (text, picked) => shelf.say(text, picked),   // 「把某项目移除」「放回来」
    folderFor: id => {
      const folder = settings.projects.find(f => projectId(f) === id);
      return folder && directoryExists(folder) ? folder : null;
    },
    listRequests: async (folder, office = false) => {
      const at = folder || projectInfo()?.folder;
      // modules: one line per module in the floor's steps, and what /model 模块2 can name (floor-steps.js parts)
      const items = at ? await requireBackend().request('request.list', { folder: at, all: true, waiting_modules: true, office, modules: true }) : [];
      return items.filter(item => !building?.floors.data.projects[at]?.retired?.includes(item.id)).map(item => ({ ...item,
        text: item.text + projectStore.supplementContext(at, item.id), pr: prState(item.id) }));
    },
    submitRequest: async (text, folder) => {
      const project = folder ? { folder } : projectInfo();
      if (!project) throw new Error('电脑上还没有选项目文件夹，请先在电脑上选一个');
      offerProfessional(project.folder, null, text);
      const item = await submitRequest(project.folder, text, null);
      send('phone:changed', { kind: 'requests', request: item.id });
      return item;
    },
    // The phone's input box is the same as the computer's: a plain new request is written down, a question or a setting is
    // answered by the project coordinator.
    sendCoordinator: async (text, folder, floor = null, ref = null, files = null) => {
      const project = folder ? { folder, name: path.basename(folder) || folder } : projectInfo();
      if (!project) throw new Error('电脑上还没有选项目文件夹，请先在电脑上选一个');
      if (floor) {
        const ids = floor === 'f-default' ? (await phoneActions.listRequests(project.folder)).map(item => item.id) : [];
        if (!building.floors.list(project.folder, ids).some(f => f.id === floor && f.ready && f.state !== 'done')) throw new Error('这层楼已经变化，请重新打开');
      }
      const res = await coordinatorTurn(project, text, files, floor, ref);
      if (res.created) send('phone:changed', { kind: 'requests', request: res.created.id });
      const desktopAuto = res.action && (res.action.auto || res.action.confirm || res.action.choose) && ['settings', 'helpers', 'experts', 'team', 'replay', 'inventory', 'building', 'topic', 'hands', 'add-floor'].includes(res.action.do);
      const replyText = res.reply ? String(res.reply.text || '') : '';
      // which floor the coordinator put it on (floor-actions placed()), so the 小区总管 can say where it went
      const landed = res.created && building ? building.floors.floorOf(project.folder, res.created.id) : null;
      return { created: res.created || null, reply: desktopAuto ? (replyText + '（此操作需在电脑端确认或打开面板）') : replyText,
        ...(!desktopAuto && res.reply?.body ? { body: answerParts.pinned(res.reply.body, id => { try { return building?.seriesOf(id) || null; } catch { return null; } }), guessed: res.reply.guessed } : {}),
        ...(!desktopAuto && res.reply?.choice?.options ? { ways: res.reply.choice.options.map(o => o.say) } : {}),
        ...(res.reply?.across ? { across: res.reply.across } : {}),
        ...(landed?.name ? { floorName: (landed.level ? landed.level + ' 楼 · ' : '') + landed.name } : {}) };
    },
    briefFor: (folder, items, office) => folder ? projectBrief(folder, items, false, office) : null,
    backstageFor: folder => folder && building ? building.backstage(folder) : [],   // 幕后, for the phone's chat room
    // 手机白板（2026-12-18）：一个项目的楼层（带步骤、递单），和电脑 floors:list 喂白板的是同一类数据；名字和决定账本给蛛网中心
    boardFor: async folder => {
      if (!folder || !building) return { floors: [] };
      const items = await phoneActions.listRequests(folder, true);
      const brief = projectBrief(folder, items, false, true);
      const raw = new Map(building.floors.list(folder, items.map(i => i.id)).map(f => [f.id, f]));
      return { name: path.basename(folder) || folder, asked: decisionLog.list(folder),
        floors: brief.floors.map(f => ({ ...f, tickets: building.tickets.view(folder, f), asks: building.asks.view(folder, f), ...(raw.get(f.id)?.pendingReopen ? { pendingReopen: true } : {}) })) };
    },
    ownsRequest: async (folder, request) => Boolean(await callIn(folder, 'request.get', { request }).catch(() => null)),
    researchRoom: (folder, request) => {
      const state = building.research.get(request);
      if (!state || state.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      const card = experimentCard(state, state.machine && building.research.machineStore.get(state.machine), budget);
      Object.assign(card,building.manager.roomState(state),{machines:building.machineViews()});
      if (state.roadmap?.professional) card.reports = state.rounds.filter(r => r.professional).map(r => ({ round: r.n, report: r.professional }));
      return card;
    },
    experiment: (folder, request) => {   // 手机看一层实验的曲线和图
      const state = building.research.get(request);
      if (!state || state.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      return require('./research-figures').experiment(state);
    },
    experimentImage: (folder, request, id) => {
      if (building.research.get(request)?.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      return building.research.figureImage(request, id);
    },
    answerResearch: (folder, request, ...rest) => { goAhead(request); return answerExperiment(building.research, folder, request, ...rest); },
    outlineState: async (request, folder) => {
      folder ||= projectInfo()?.folder;
      const state = await outlineFor(folder, request);
      const progress = planningProgress.snapshot(folder, request);
      return { ...state, running: Boolean(progress), progress };
    },
    startWords,
    approveOutline: async (request, { version, scope }, folder) => {
      const result = await approveWith(request, phoneDecides(request, scope), version, folder);
      send('phone:changed', { kind: 'outline', request });
      return result;
    },
    reportDiff: (request, part, index, revision, offset, folder) => reportDiff(folder || projectInfo()?.folder, request, part, index, revision, offset),
    workState: async (request, folder) => {
      folder ||= projectInfo()?.folder;
      const live = worker.current(request);
      const state = await callIn(folder, 'work.state', { request });
      // the office building's gatekeeper is the project assistant: the AI that answers for this project now
      const p = folder && projectStore ? projectStore.get(folder) : null;
      const job = coordinatorJobFor(folder);
      const gh = folder ? await githubOf(folder, request) : null;
      await attachReports(state, worker.workspace(request), gh);
      return state && { ...state, live, assistant: job ? job.provider : null, github: gh };
    },
    startWork: async (request, { scope }, folder) => {
      const result = await startWith(request, phoneDecides(request, scope), folder);
      send('phone:changed', { kind: 'work', request });
      return result;
    },
    stopWork: (request, folder) => stopPressed(request, folder || projectInfo()?.folder),
    decide: async (request, module, criterion, passed, reason, folder) => {
      folder ||= projectInfo()?.folder;
      await callIn(folder, 'work.decide', { request, module, criterion, passed, reason });
      const state = await goOn(request, folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    answer: async (request, card, choice, reason, folder) => {
      const state = await answerCard(request, card, choice, reason, folder || projectInfo()?.folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    troubleFix: (folder, request, module) => troubles.fix(folder || projectInfo()?.folder, request, module),
    retry: async (request, module, note, folder) => {
      folder ||= projectInfo()?.folder;
      await callIn(folder, 'work.retry', { request, module, note: note && note.trim() ? note : null });
      const state = await goOn(request, folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    // the project coordinator's conversation (what the phone input box asked, and its answers), the one 托管 switch, the
    // pictures the trial run took, and 免打扰 (no notifications on the phone either)
    listMessages: async folder => {
      const at = folder || projectInfo()?.folder;
      if (at) sayHeldReports(at);   // the phone opened the conversation: what was kept while away is said now, as one summary
      return at && projectStore ? projectMessages(at) : [];
    },
    roomPage: (folder, options) => {
      const at = folder || projectInfo()?.folder;
      if (!at) throw new Error('请先选择一个项目');
      return roomPageView(at, options);
    },
    routeChoice: (folder, message, choice) => routeChoice(folder || projectInfo()?.folder, message, choice),
    rememberOffer: (folder, message) => {
      const f = folder || projectInfo()?.folder;
      const kept = f ? projectStore.keepOffer(f, message) : null;
      if (f) send('coordinator:changed', { folder: f });
      return { kept };
    },
    launchSuggestions: async (folder, messageId, indices) => {
      const created = await launchSuggestions(folder, messageId, indices);
      if (created.length) send('phone:changed', { kind: 'requests', request: created[0].id });
      return created.length;
    },
    setHandsOff: async level => {
      if (!HANDS_OFF.includes(level)) throw new Error('refused');
      settings.setHandsOff(level);
      send('phone:changed', { kind: 'settings', request: null });
    },
    setSwarm: (folder, request, n) => setRequestSwarm(folder || projectInfo()?.folder, request, n),
    pointFeedback: (request, module, step, at, points, allowFinished, folder) =>
      pointFeedback(request, module, step, at, points, folder, allowFinished),
    works: () => works.list(),
    workShot: id => works.shot(id),
    workSite: id => works.forPhone(id),
    workSay: (id, text) => works.say(id, text),
    shots: async request => (artifacts ? artifacts.readAll(request) : {}),
    shot: async (request, module, which) => (artifacts ? artifacts.image(request, module, which) : null),
    muted: folder => Boolean(projectStore && folder && projectStore.get(folder).pacing.notifyMode === 'quiet'),

    // Cached clients may still send a seed. It builds the project and hands the idea to its coordinator;
    // only that coordinator's confirmed project card becomes the first planning request.
    // repo: the user said yes to 「在 GitHub 上建个私有仓库放代码」, with this name (null: no). A repository that could not be made does
    // not stop the project; it says why, and 「放到 GitHub」 on the project page tries again.
    foundProject: async (seed, { repo = null, topic = null } = {}) => {
      const directions = topic && (topic.directions || building.offices.previews?.get(seed.core)?.directions);
      const research = topic ? { ...require('./paper').options(topic),
        ...(directions ? { directions: require('./research-rooms').directions(directions) } : {}) } : null;
      const card = ideas.legacy(seed, research);
      return ideaAction('confirm', null, {id:card.id,version:card.status === 'grown' ? ideas.cards[card.id].accepted : card.version}, {repo});
    },
    githubView: async () => ({ ...(await github.view()), repoDefault: settings.githubRepo }),
    mergePr: async request => mergeWith(request, async () => true),
    reviseOutline: async (request, note, folder) => {
      send('phone:changed', { kind: 'outline', request });
      try {
        goAhead(request);
        return await runOutline(request, 'revise', note, null, folder);
      } finally {
        send('phone:changed', { kind: 'outline', request });
      }
    },
  };
  phone = new PhoneLink({ dataDir: app.getPath('userData'), actions: phoneActions, onPaired: name => send('phone:paired', String(name)) });
  tailnet = new Tailnet({
    dir: path.join(app.getPath('userData'), 'tailnet'),
    onChange: st => {
      phone.setPublic(st.state === 'public' ? st.url : null);
      send('phone:remote', st);
    },
  });

  async function phoneOn() {
    if (!phone.running()) {
      await phone.start(settings.phonePort || PHONE_PORT);
      if (phone.address().port !== settings.phonePort) settings.setPhonePort(phone.address().port);
    }
    if (settings.remote) tailnet.start(phone.address().port);
  }
  async function phoneOff() {   // no phone left: no port open, nothing public
    tailnet.stop();
    await phone.stop();
  }
  if (phone.devices().length) phoneOn().catch(() => {});

  const phoneView = () => ({ on: phone.running(), devices: phone.devices(), remote: { wanted: settings.remote, chosen: settings.remoteChosen, ...tailnet.state() } });
  const folderForIdea = id => phoneActions.folderFor(id);
  const ideas = ideaInbox = new IdeaInbox(path.join(app.getPath('userData'),'ideas.json'), {
    experts:building.experts, folderFor:folderForIdea,
    mergeReferences:(previous,latest)=>{ attachments.attachFrom(latest,previous); return previous; },
    chooseVault:async()=>{ const d=await dialog.showOpenDialog(window,{title:'选一个放笔记的文件夹',message:NOTES_FOLDER_WORDS,...notesStart(),properties:['openDirectory','createDirectory']}); return d.canceled ? null : d.filePaths[0]; },
    projects:async () => settings.projects
      .map(folder => ({id:projectId(folder),name:path.basename(folder),brief:{goal:projectStore.get(folder).brief?.goal},
        recent:projectStore.get(folder).messages.filter(m=>m.role==='user').slice(-3).map(m=>m.text.slice(0,300)),
        floors:building.floors.list(folder).map(f=>({id:f.id,name:f.name,template:f.template,state:f.state,ready:f.ready,queued:Boolean(f.seed && f.state==='shell' && !f.dispatched)}))})),
    vault:scope => (scope && settings.notesVault(folderForIdea(scope))) || building.experts.vault(),
    allowNotes:async (scope,roots,card) => {
      const folder = scope && folderForIdea(scope);
      const inside = folder && fs.realpathSync(folder);
      if (inside && roots.every(root => root === inside || root.startsWith(inside + path.sep))) return true;
      return confirmExternal('允许这一次将卡片和总管笔记写入 Obsidian？',
        (card.status === 'archived' ? '把原卡移入归档：' : '同步：') + card.title + '\n' + roots.join('\n'));
    },
    parseDiagnostic: meta => diagnosticsLog.record('idea_parse_retry', { meta }),
    model:async (prompt,scope,readable = () => true,{light = false, escalate = false, text = '', turns = 0, attachmentKey = null, priorAttachmentKey = null} = {}) => {
      const folder = scope && folderForIdea(scope);
      const turnText = text || (/本轮用户原话\s+"([\s\S]*?)"(?:\n|$)/.exec(prompt)?.[1] || '');
      const turnRoute = coordinator.classifyCoordinatorTurn(turnText, { hasImages: [attachmentKey,priorAttachmentKey].some(key => key && attachments.hasImages(key)), turns: turns || (light ? 1 : 0) });
      const routeOpts = { tier: turnRoute.tier, preferFast: turnRoute.tier !== 'deep', vision: turnRoute.vision };
      const job = coordinatorJobFor(folder, [], routeOpts);
      if (!job) return null;
      // Fast Q&A by default; automatically escalates to a strong model on corrections, complex trade-offs, or multi-floor asks.
      // Follow-ups still need AI interpretation. Short context can use the same provider's light model on the fast tier,
      // unless the person picked this project's coordinator model themselves.
      const chosen = folder && projectStore.get(folder)?.coordinatorModel;
      const modelOf = j => (!escalate && light && turnRoute.tier === 'fast' && !chosen ? providers.modelFor(j.provider,'light') || j.model : j.model);
      let timedOut = false, sawOutput = false;
      const ask = async j => {
        try {
          const { tail } = await runAI(j.provider, prompt, { folder, ...chatReferenceOptions(attachmentKey, j.provider, priorAttachmentKey),
            model: modelOf(j), ...(j.effort ? { effort: j.effort } : {}), secret: secretOf(j.provider), timeout: turnRoute.tier === 'deep' ? 90000 : 60000,
            purpose: scope ? '项目总管讨论想法' : '小区总管讨论想法' });
          if (tail) sawOutput = true;
          return tail && readable(tail) ? tail : null;
        } catch (error) {
          if (/timeout|timed out|超时|太久/i.test(error?.message)) timedOut = true;
          coordinator.noteRefusal(j, error);   // a model its program turned down (one it has retired, or one too new for it) is not asked for again
          throw error;
        }
      };
      const got = await replyWithRelay(job, failed => coordinatorJobFor(folder, [failed], routeOpts), ask);
      if (!got && timedOut && !sawOutput) throw new Error('模型超时');
      return got ? {output:got.value,by:providers.provider(got.job.provider).name} : null;
    },
    plant:ideaActions.planter({building,backend:requireBackend,folderFor:folderForIdea,home:()=>path.join(app.getPath('documents'),'Super Agent 项目'),
      settings,projectStore,attachReferences:(source,request)=>attachments?.attachFrom(source,request),log:(folder,m)=>projectStore.appendMessage(folder,m),notify:(folder,request)=>{ send('floors:changed',{folder,request});tellPhone('requests',request); },
      receive:(card,folder,scope)=>ideas.receive(card,folder,scope),
      publish:async (folder,name,description)=>(await github.publish(folder,{name,description,readme:'# ' + path.basename(folder) + '\n\n' + description + '\n'})).link}),
    transfer:ideaActions.transfer({building,backend:requireBackend,folderFor:folderForIdea,settings,
      receive:(card,folder,scope)=>ideas.receive(card,folder,scope)}),
    projectCard:(card,userText)=>{
      const folder=folderForIdea(card.scope);
      if (!folder) return;
      if (userText) projectStore.appendMessage(folder,{role:'user',text:userText});
      projectStore.appendMessage(folder,{role:'coordinator',kind:'project-card',projectCard:card.id,text:card.reply || '项目卡已更新。'});
      send('coordinator:changed',{folder,card:true});tellPhone('requests');
    },
  });
  // Private copies of chat attachments (attachments.js) are cleaned up without asking: whatever a request, a chat message, an
  // idea card or a research topic still names stays; the rest goes after 14 quiet days, oldest first while over 1 GiB.
  async function sweepAttachments() {
    if (!attachments) return;
    const keep = new Set();
    let complete = true;
    for (const folder of settings.everyProject) {   // one off the list can be put back: its files stay
      try { for (const item of await callIn(folder, 'request.list', { all: true })) keep.add(item.id); }
      catch { complete = false; }   // a request we cannot see might still use its files: only chat captures may go
    }
    attachmentsMod.idsIn(projectStore?.projects, keep);
    attachmentsMod.idsIn(ideas.cards, keep);
    attachmentsMod.idsIn(building?.floors?.data, keep);
    const done = attachments.sweep({ keep, complete });
    if (done.removed) diagnosticsLog.record('attachments_swept', { meta: done });
  }
  setTimeout(() => sweepAttachments().catch(() => {}), 5 * 60000).unref();
  setInterval(() => sweepAttachments().catch(() => {}), 12 * 3600 * 1000).unref();
  async function ideaAction(action,scope,ref,options) {
    const left = action === 'transfer' && settings.removed.some(r => projectId(r.folder) === scope);   // the same tap again, after it was handed over
    if (scope != null && (typeof scope !== 'string' || !folderForIdea(scope) && !left)) throw new Error('项目暂未连接');
    if (!['list','read','archive','sync','confirm','prepare','transfer','stay'].includes(action)) throw new Error('不支持的操作');
    if (action === 'prepare') return ideas.prepare(scope,ref);
    const from = action === 'transfer' && !left ? folderForIdea(scope) : null;
    const result=await ideas.act(action,scope || null,ref,options);
    if (from && from !== result.folder) await shelf.remove(from, { stop: true, why: 'moved' }).catch(error => diagnosticsLog.record('shelf', { error }));   // the empty one it was handed over from
    if ((action === 'confirm' || action === 'transfer') && result.intake) {
      const card=ideas.cards[result.intake.id];
      await ideas.prepare(result.project,{id:card.id,version:card.version});
    }
    return result;
  }
  function projectMessages(folder, messages = projectStore.get(folder).messages) {
    const last=new Map(messages.filter(m=>m.projectCard).map(m=>[m.projectCard,m.id]));
    const scope=projectId(folder);
    return messages.map(m=>{
      if (!m.projectCard) return m;
      const c=ideas.cards[m.projectCard];
      const {projectCard,...rest}=m;
      return last.get(projectCard)===m.id && c?.scope===scope
        ? {...rest,projectCard:require('./idea-inbox').view(c)} : rest;
    });
  }
  function roomPageView(folder, options = {}) {
    const page = projectStore.roomLog.page(folder, options);
    const messages = new Map(projectMessages(folder, page.entries.filter(m => m.to === null)).map(m => [m.id, m]));
    return { ...page, entries: page.entries.map(m => messages.get(m.id) || m) };
  }
  handle('ideas:card',ideaAction);

  // ---- 卡片点一下就办 (card-actions.js): the options of the cards on the first page and in the capsule, done in the project the card belongs to ----
  const DELEGATE = '还缺的你按最合适的替我定，定好直接往下走，不用再问我。';
  require('./card-actions').register({
    handle, touched: chatAsk.touched, asks: chatAsk.list, say: (words, tone) => send('ai:notice', { words, tone }),
    changed: request => send('work:event', { kind: 'changed', request }),   // its page may be the one that is open
    folderFor: id => phoneActions.folderFor(id), owns: (folder, request) => phoneActions.ownsRequest(folder, request),
    run: {
      start: async (folder, { request, act }) => { await phoneActions.approveOutline(request, { version: act.version, scope: act.scope }, folder); },
      answer: async (folder, { request, act, reason }) => { await phoneActions.answer(request, act.card, act.choice, reason, folder); },
      apply: async (folder, { request }) => {
        if (github.link(folder)) { await deliverToGitHub(folder, request); return { words: '在 GitHub 上开好合并请求了' }; }
        const r = await applyWork(request, { folder, id: projectId(folder), name: path.basename(folder) || folder });
        return r.applied ? { words: '放进「' + (path.basename(folder) || folder) + '」了，' + r.files.length + ' 个文件' } : {};
      },
      merge: async (_folder, { request }) => ((await mergeAsked(request)).merged ? { words: '合并好了' } : {}),
      rent: async (folder, { request, act }) => {
        if (building.research.peek(request)?.folder !== folder) throw new Error('这个项目里找不到这轮实验');
        if (act.end === true) { await building.research.end(request); return; }
        building.research.approveRun(request, String(act.version), null);
        goAhead(request); building.research.resume(request);
      },
      road: async (folder, { request }) => {
        if (building.research.peek(request)?.folder !== folder) throw new Error('这个项目里找不到这轮实验');
        goAhead(request); building.research.confirm(request, {}); building.research.resume(request);
      },
      ethics: async (folder, { request, act }) => {
        if (building.research.peek(request)?.folder !== folder) throw new Error('这个项目里找不到这轮实验');
        const how = typeof act.how === 'string' ? act.how : null;
        building.answerEthics(request, { at: act.at, ...(how ? { how } : { pick: act.pick }) });
        return { words: how === 'none' ? '记下了，不用批件' : how === 'wait' ? '好，先停着等批件' : how === 'public' ? '好，AI 按公开数据重拟路线图' : how ? '' : '好，AI 看一下要不要伦理批件' };
      },
      proof: async (folder, { request, act }) => { await building.confirmPaperEvidence(folder, request, String(act.identity)); },
      fetch: async (folder, { request, act }) => {
        const left = (building.floors.data.projects[folder]?.models || []).filter(r => !r.path && (act.machine ? r.machine === act.machine : r.request === request));
        if (!left.length) throw new Error('没有要取的模型了');
        for (const r of left) await building.actions['fetch-model'](folder, { request: r.request, round: r.round });
        return { words: '取回来了，' + left.length + ' 份模型' };
      },
      pay: async (_folder, { act }) => { budget.answer(act.id, act.allow === true, act.version); },
      limit: async (_folder, { act }) => { budget.setLimit(act.amount); },
      idea: async (folder, { project, act }) => {
        const ref = { id: act.id, version: act.version };
        if (act.action === 'delegate') { await phoneActions.sendCoordinator(DELEGATE, folder, null, ref); return; }
        const made = await ideaAction(act.action, project, ref);
        if (act.action === 'confirm' && made?.request) cardConfirmed(made.folder || folder, made.request);
      },
      say: async (folder, { act }) => {   // the option's own words, read here: the page cannot put others in the person's mouth
        const m = projectStore.get(folder).messages.find(x => x.id === act.message && x.role === 'coordinator' && x.choice && !Number.isInteger(x.choiceAnswered));
        if (!m?.choice.options[act.index]) throw new Error('这个问题已经答过了');
        await phoneActions.sendCoordinator(m.choice.options[act.index].say, folder);
      },
    },
  });

  // ---- 从列表移除、放回来 (project-shelf.js) ----------------------------------------------------------------------------------------
  // Everything a project has going, by request: its modules, its experiments, its reports, its outlines.
  async function requestsAt(folder) {
    const items = await callIn(folder, 'request.list', { all: true }).catch(() => []);
    const words = new Map(items.map(i => [i.id, String(i.text || '').trim().split('\n')[0]]));
    for (const f of building.floors.data.projects[folder]?.floors || []) for (const id of f.requests) if (!words.has(id)) words.set(id, f.name);
    return words;
  }
  const planningIn = (folder, id) => [...planning].filter(([k, c]) => (c.folder ? c.folder === folder : true) && (k === id || k.startsWith(id + '\u0000'))).map(([, c]) => c);
  shelf = require('./project-shelf').make({
    settings, projectId, exists: directoryExists, log: error => diagnosticsLog.record('shelf', { error }),
    running: async folder => {
      if (!directoryExists(folder)) return [];
      const words = await requestsAt(folder), office = new Set([...activeOfficeSteps].filter(s => s.folder === folder).map(s => s.request));
      const mine = new Set(worker.current().filter(w => w.folder === folder).map(w => w.request));
      for (const id of [...mine, ...office]) if (id && !words.has(id)) words.set(id, '一件正在做的事');
      return [...words].filter(([id]) => mine.has(id) || office.has(id) || planningIn(folder, id).length || building.research.running(id) || building.documents.running(id))
        .map(([, text]) => '「' + (Array.from(text).length > 18 ? Array.from(text).slice(0, 17).join('') + '…' : text) + '」');
    },
    stop: async folder => {
      coordinatorStops.get(folder)?.abort();
      for (const id of (await requestsAt(folder)).keys()) {
        for (const c of planningIn(folder, id)) c.abort();
        building.documents.stop(id);
        if (building.floors.floorOf(folder, id)?.template === 'research' && building.research.peek(id)?.folder === folder) building.stopResearch(folder, id);
        troubles?.cancel(id);   // a retry arranged for later
      }
      await Promise.all(worker.current().filter(w => w.folder === folder).map(w => worker.stop(w.request, 'stopped', folder)));
    },
    told: what => {
      if (what.kind === 'restored') building.wakeProject(what.folder);
      send('project:shelf', what);
      tellPhone('district');
      tellPhone('requests');
    },
  });
  handle('project:remove', (folder, stop) => {
    if (typeof folder !== 'string') throw new Error('refused');
    return shelf.remove(folder, { stop: stop === true });
  });
  handle('project:restore', folder => {
    if (typeof folder !== 'string') throw new Error('refused');
    return shelf.restore(folder);
  });
  if (!settings.archivedSwept) {   // the empty projects handed over to older ones before they left the list by themselves
    for (const folder of settings.projects) if (ideas.archived(projectId(folder))) settings.removeProject(folder, directoryExists);
    settings.sweptArchived();
  }
  // The project assistant above the projects list: the same answer as the phone's first page (phone.js askAssistant), with each
  // link carrying the folder so the page can go straight there. folder: the project picked after "放进哪个项目？".
  // While it works, 「assistant:doing」 tells the page what the 小区总管 is doing now (doing.js).
  function chatReferenceOptions(key, provider, prior = null) {
    const keys = [...new Set([prior,key].filter(Boolean))];
    return keys.length ? { mode: 'plan', stageRefs: dir => attachments.stageInto(keys,dir) } : { mode: lightMode(provider) };
  }
  // where: { folder } from the computer, { project } (its short id) from a phone; neither: the 小区总管 itself
  async function askWithFiles(text, where, history, ref, attachmentKey) {
    const actions = attachmentKey ? { ...phoneActions,
      sendCoordinator: (text, folder, floor, ref) => phoneActions.sendCoordinator(text,folder,floor,ref,attachments.list(attachmentKey)),
    } : phoneActions;
    // An attachment question must reach an AI, even when the ordinary text-only router can answer locally.
    const result = attachmentKey && !where.folder && !where.project
      ? await ideas.turn({ text, ref, classify: true, attachmentKey, history })
      : await askAssistant(actions, { text, ...where, history: Array.isArray(history) ? history : [], ref });
    if (attachmentKey) {
      result.attachmentKey = attachmentKey;
      result.choices = await Promise.all((result.choices || []).map(async c => ({...c,folder:c.folder || await phoneActions.folderFor?.(c.project)})));
    }
    return result;
  }
  handle('assistant:ask', async (text, folder, history, ref, files = null) => {
    const attachmentKey = attachments.capture(files);
    return doing.track(now => send('assistant:doing', now),
      () => askWithFiles(String(text || ''), { folder: typeof folder === 'string' ? folder : null }, history, ref, attachmentKey));
  });
  phoneActions.askWithFiles = (text, project, history, ref, files) => askWithFiles(text, { project }, history, ref, attachments.capture(files));
  handle('assistant:found', async (seed, repo, topic) => foundProject({
    ...phoneActions, foundProject: (seed, options) => phoneActions.foundProject(seed,{...options,topic}),
  },seed,{repo:typeof repo==='string'?repo:null}));
  handle('phone:pair', async () => {
    // the first time: 在外面也能用 comes on by itself, so the first QR code can already carry the address that works everywhere
    if (!settings.remoteChosen && tailnet.state().state !== 'missing') settings.setRemote(true);
    await phoneOn();
    return { ...phone.pairing(), ...phoneView() };
  });
  handle('phone:devices', async () => phoneView());
  handle('phone:forget', async id => {
    if (typeof id !== 'string') throw new Error('refused');
    phone.forget(id);
    if (!phone.devices().length) await phoneOff();
    return phoneView();
  });
  // 在外面也能用: on starts the app's own Tailscale node (sign in once in the browser); off stops it at once
  handle('phone:remote', async yes => {
    if (typeof yes !== 'boolean') throw new Error('refused');
    settings.setRemote(yes);
    if (yes) await phoneOn();
    else tailnet.stop();
    return phoneView();
  });
  // Tailscale's own pages, and only those: signing in, and allowing Funnel on the tailnet
  handle('phone:remote-open', async () => {
    const st = tailnet.state();
    const url = (st.state === 'login' || st.state === 'no-funnel') && st.url.startsWith(TAILSCALE_LOGIN) ? st.url : null;
    if (!url) throw new Error('refused');
    await shell.openExternal(url);
    return true;
  });

  handle('work:stop', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return stopPressed(request, projectInfo()?.folder);
  });

  handle('work:stop-all', async () => {
    await worker.stopAll('stopped');
    return true;
  });

  // The user's own acceptance, and "try again": the work goes on by itself while the request is approved.
  async function goOn(request, folder) {
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await callIn(project.folder, 'work.state', { request });
    if (worker.busy(request)) worker.wake();   // its loop may be resting on a question about a proposed module
    if (!state || !project || worker.busy(request) || state.finished) return state;
    if (heldWork.has(request)) return state;   // the person said to stop: only 「继续」 or a button starts it again
    if (state.grant.active) worker.begin(project.folder, request);
    else {
      const permit = permits.covering(project.folder, request);
      if (permit) await begin(project.folder, request, permit);
    }
    return state;
  }

  // Another connected AI able to work now, never one that costs extra money (the person was told so).
  const standIn = ({ avoid = [], exclude = [], level = 'normal' }) => agents().map(a => a.id)
    .filter(p => !avoid.includes(p) && !exclude.includes(p) && !coolingDown(p) && costs.billingOf(p) !== 'metered')
    .map(provider => ({ provider, model: providers.modelFor(provider, level) })).find(job => feasibleJob(job)) || null;
  mender = new (require('./mender').Mender)({
    name: id => providers.provider(id).name, pick: standIn, clean: text => require('./redaction').scrubText(text)?.text || '',
    ask: async (prompt, folder, nth) => {   // the first look is a light one; when that did not help, a stronger AI looks
      const job = nth > 1 ? standIn({}) : null;
      return job ? (await runAI(job.provider, prompt, { mode: lightMode(job.provider), folder, purpose: '诊断报错', model: job.model, level: 'normal', secret: secretOf(job.provider), timeout: 120000 })).tail
        : quickAnswer(prompt, { folder, purpose: '诊断报错', timeout: 60000 });
    },
  });
  haltNotes = new (require('./halt-notes').HaltNotes)({
    file: path.join(app.getPath('userData'), 'halt-notes.json'),
    name: id => { try { return providers.provider(id).name.replace(/（.*）$/, ''); } catch { return 'AI'; } },
    clean: text => require('./redaction').scrubText(text)?.text || '',
    put: (folder, request, text, halt) => {
      if (!settings.everyProject.includes(folder)) return null;
      const floor = realFloor(folder, building.floors.floorOf(folder, request)?.id);
      const said = floor ? building.floors.say(folder, floor.id, { role: 'floor', text, request, halt })
        : projectStore.appendMessage(folder, { role: 'coordinator', kind: 'halt', text, requestId: request, halt });
      send(floor ? 'floors:changed' : 'coordinator:changed', { folder });
      return said?.id || null;
    },
    change: (folder, id, patch) => {
      const m = projectStore.roomLog.update(folder, id, patch);
      if (m) send(m.to ? 'floors:changed' : 'coordinator:changed', { folder });
    },
    toast: (text, folder, request) => send('trouble:news', { text, request, folder }),
  });
  troubles = require('./trouble-actions').register({
    halts: haltNotes, mender, handle, dir: app.getPath('userData'), send, tellPhone, projectInfo, goOn, runOutline, held: id => heldWork.has(id), goAhead,
    providers: () => providers.PROVIDERS, connected: connectedAgents, quotas: () => Object.fromEntries(quota.LIVE.map(id => [id, liveQuota.reading(id)])),
    building: () => building, call: callIn, permitted: (folder, request) => Boolean(permits.covering(folder, request)),
    planning: request => planning.has(request), projects: () => settings.projects.filter(directoryExists),
    openStorage: () => (process.platform === 'win32' ? shell.openExternal('ms-settings:storagesense')
      : process.platform === 'darwin' ? shell.openExternal('x-apple.systempreferences:com.apple.settings.Storage') : shell.openPath(app.getPath('home'))),
  });

  setTimeout(() => troubles.start(() => phoneActions.listProjects({ allRooms: true })).catch(() => {}).then(() => haltNotes.start(key => troubles.desk.list(key.split('|')[0]).length > 0)), 20e3).unref?.();   // what was arranged before the app closed goes on

  // 总管主动对齐 (align.js): one part of the project changed, the rest of the work going on is brought in line with it.
  aligner = new (require('./align').Aligner)({
    file: path.join(app.getPath('userData'), 'align-notes.json'),
    targets: async folder => {
      const items = await callIn(folder, 'request.list', { modules: true });
      const out = items.map(item => {
        const floor = building.floors.floorOf(folder, item.id);
        const base = { id: item.id, title: item.text, modules: (item.modules || []).map(m => ({ ...m, done: m.state === 'done' })) };
        if (item.work) {
          if (item.work.applied && github.pr(item.id)?.state !== 'open') return null;
          return { ...base, code: true, kind: item.work.finished || item.work.applied ? 'done' : 'work', plain: worker.busy(item.id) ? '正在做' : '做到一半' };
        }
        if (floor && floor.template !== 'build') return floor.state === 'active' ? { ...base, kind: 'floor', plain: '正在做（' + floor.name + '）' } : null;
        return item.outline?.versions || planning.has(item.id) ? { ...base, kind: 'later', plain: '大纲已有，还没开工' } : null;
      }).filter(Boolean);
      const order = { work: 0, floor: 1, done: 2, later: 3 };
      return out.sort((a, b) => order[a.kind] - order[b.kind]);
    },
    takeProject: (folder, request, change) => worker.takeProject(folder, request, change),
    note: async (folder, request, notes) => {
      await callIn(folder, 'work.align', { request, notes });
      worker.refreshBoards(request).catch(() => {});   // a module working now finds it in its inbox at once
      send('work:event', { kind: 'changed', request });
      tellPhone('work', request);
    },
    mail: (folder, request, text) => require('./floor-mail').tell(building.floors, folder, request, text),
    ask: (folder, prompt) => quickAnswer(prompt, { folder, purpose: path.basename(folder) + ' · 对齐各条需求', timeout: 60000, fallback: coordinatorJobFor(folder) }),
    goOn: async (folder, request, last) => {
      if (last) await worker.wait(request);   // its loop is ending with the clash sent back: begin it again
      if (!worker.busy(request)) await goOn(request, folder);
      send('work:event', { kind: 'changed', request });
      tellPhone('work', request);
      return worker.busy(request);
    },
    say: (folder, text, request) => {
      if (!projectStore?.appendMessage(folder, { role: 'coordinator', kind: 'align', text, ...(request ? { requestId: request } : {}) })) return;
      send('coordinator:changed', { folder });
    },
  });
  projectStore.onDecision = (folder, text) => { aligner.changed(folder, { request: null, what: '新决定', title: text, detail: text }); };

  // 派活旋钮: 省钱 / 均衡 / 质量优先 (costs.js)
  // The ranking page (renderer/leaderboard.js): every model at every thinking level, per job and kind of task, by the public score
  // and the user's own changes together (model-choices.js leaderboard; only on this computer).
  quotaPlan = new QuotaPlan({
    read: () => Promise.all(quota.LIVE.filter(id => settings.available.includes(id)).map(id => liveQuota.read(id).catch(() => null))),
    runs: () => usage.runs, usage: () => quotaUsage, budget: () => (budget.error ? null : budget.totals()),
    rounds: () => { const list = scorecard.samples.slice(-60); return list.length ? list.reduce((n, s) => n + (s.rounds || 1), 0) / list.length : 1; },
    ais: () => {
      const model = role => (id => level => { try { return providers.modelFor(id, providers.levelForTask(role, level)); } catch { return null; } });
      const connected = connectedAgents().map(a => a.id), week = Date.now() - 7 * 24 * 3600 * 1000;
      const gone = new Set(usage.runs.filter(r => r.at >= week && !connected.includes(r.provider)).map(r => r.provider));
      return [...connected, ...gone].filter(id => providers.PROVIDERS.some(p => p.id === id)).map(id => ({ id, name: providers.provider(id).name, reading: liveQuota.reading(id),
        writes: model('write')(id), checks: model('review')(id),
        canTake: connected.includes(id) && !coolingDown(id) && feasibleJob({ provider: id, model: model('write')(id)('normal') }) }));
    },
    requests: async () => requestsOf(await phoneActions.listProjects({ allRooms: true }), {
      stateOf: (folder, request) => requireBackend().request('work.state', { folder, request }),
      fixedOf: (request, index, role) => {
        const said = requestTuning.overrideFor(tuningOf(request), role === 'write' ? 'code' : 'check', 'module:' + index + (role === 'write' ? '' : ':check'));
        return said.provider ? said : settings.pinnedRoles[role] ? {} : null;
      },
      parallelOf: request => swarmFor(request) || 1, running: request => worker.busy(request),
    }),
    nameOf: id => providers.provider(id).name,
    ask: async ({ message, detail, buttons }) => (await askDialog.showMessageBox(window, { type: 'question', message, detail, buttons, defaultId: 0, cancelId: 1 })).response,
    say: words => send('ai:notice', { words, open: 'quota' }),
    release: p => tuningStore.set(p.request, { model: { provider: p.to, model: p.model }, part: 'module:' + p.module + (p.role === 'write' ? '' : ':check') }),
  });
  // 「额度和花费」的河流图 (quota-map.js, renderer/quota-river.js)
  handle('quota:map', () => quotaPlan?.view() ?? null);
  handle('models:leaderboard', async () => (modelChoices
    ? { ...modelChoices.leaderboard({ names: providerNames(), available: settings.available || [] }), results: trackRecord.results(scorecard?.cells) } : null));

  handle('settings:dispatch-mode', async mode => {
    if (!costs.MODES.includes(mode)) throw new Error('refused');
    settings.setDispatchMode(mode);
    return appState();
  });

  handle('settings:hands-off', async level => {
    if (!HANDS_OFF.includes(level)) throw new Error('refused');
    settings.setHandsOff(level);
    tellPhone('settings', null);
    return appState();
  });

  async function rememberFeedback(folder, request, words) {
    if (!expertTastes.preference(words) && !expertTastes.KEEP_LAST.test(words)) return;
    const item = await callIn(folder, 'request.get', { request });
    await building.manager.prepareTaste(folder, item, building.floors.floorOf(folder, request), words, true);
  }
  handle('work:decide', async (request, module, criterion, passed, reason) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(criterion) || typeof passed !== 'boolean') throw new Error('refused');
    await backendCall('work.decide', { request, module, criterion, passed, reason: typeof reason === 'string' ? reason : null });
    if (!passed && typeof reason === 'string') {
      await rememberFeedback(projectInfo().folder, request, reason);
      habitStore.note(reason, 'reject', request);
    }
    return goOn(request);
  });

  // Several criteria of one version at once: each 不通过 with its own reason, all sent back to the AI in one round.
  handle('work:feedback', async (request, module, reviewStep, decisions) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(reviewStep) || !Array.isArray(decisions)) throw new Error('refused');
    await backendCall('work.feedback', { request, module, review_step: reviewStep, decisions });
    for (const d of decisions) if (d?.passed === false && typeof d.reason === 'string') {
      await rememberFeedback(projectInfo().folder, request, d.reason);
      habitStore.note(d.reason, 'reject', request);
    }
    return goOn(request);
  });

  async function pointFeedback(request, module, step, at, points, folder = projectInfo()?.folder, allowFinished = true) {
    if (!folder) throw new Error('请先选择项目');
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(step)) throw new Error('请求格式不对');
    const state = await callIn(folder, 'work.state', { request });
    const m = state?.modules?.find(item => item.index === module);
    const shot = artifacts.readAll(request)[module];
    const finished = m?.state === 'done' && state.finished;
    if (finished && !allowFinished) throw new Error('交付后的修改请在电脑上确认');
    if (!m || (!finished && m.state !== 'accepting') || !shot?.commit || !m.commit?.startsWith(shot.commit)
        || m.steps?.at(-1)?.step_no !== step) throw new Error('验收版本已经更新，请查看本轮结果');
    const decisions = require('./preview-points').decisions(artifacts, require('electron').nativeImage, request, module, at, points);
    if (finished) {
      await callIn(folder,'work.point_revision',{request,module,review_step:step,commit:m.commit,text:decisions.map(d=>d.reason).join('\n')});
    } else await callIn(folder, 'work.feedback', { request, module, review_step: step, decisions });
    send('phone:changed', { kind: 'work', request });
    return goOn(request, folder);
  }
  handle('preview:feedback', (request, module, step, at, points) => pointFeedback(request, module, step, at, points));

  handle('work:decide-all', async (request, module) => {
    if (typeof request !== 'string' || (module !== null && !Number.isInteger(module))) throw new Error('refused');
    await backendCall('work.decide_all', { request, module });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  // 决定卡片: the person's answer to one card (choice 0 is 通过; 1 sends the module back with their words), or 「都按推荐」.
  async function answerCard(request, card, choice, reason, folder = projectInfo()?.folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const answer = decisionCards.cleanAnswer(card, choice, reason);
    await callIn(folder, 'work.answer', { request, ...answer });
    if (answer.reason) {
      await rememberFeedback(folder, request, answer.reason);
      habitStore.note(answer.reason, 'reject', request);
    }
    const state = await goOn(request, folder);
    tellPhone('work', request);
    return state;
  }
  handle('work:answer', (request, card, choice, reason) => answerCard(request, card, choice, reason));
  handle('work:answer-recommended', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    await backendCall('work.answer_recommended', { request });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  handle('work:defer-person', async (request, enabled, promote) => {
    if (typeof request !== 'string' || typeof enabled !== 'boolean' || typeof promote !== 'boolean') throw new Error('refused');
    await backendCall('work.defer_person', { request, enabled, promote });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  handle('work:retry', async (request, module, note, handoff) => {
    if (typeof request !== 'string' || !Number.isInteger(module)) throw new Error('refused');
    let cleanHandoff = null;
    if (handoff !== undefined && handoff !== null) {
      if (typeof handoff !== 'object' || typeof handoff.provider !== 'string') throw new Error('refused');
      providers.provider(handoff.provider);
      if (!settings.available.includes(handoff.provider) || !ready(handoff.provider)) {
        throw new Error(providers.provider(handoff.provider).name + ' 现在没连上，请先在「AI 助手」里连上它');
      }
      cleanHandoff = {
        provider: handoff.provider,
        model: handoff.model === undefined || handoff.model === null ? null : String(handoff.model),
      };
    }
    await backendCall('work.retry', {
      request, module,
      note: typeof note === 'string' && note.trim() ? note : null,
      ...(cleanHandoff ? { handoff: cleanHandoff } : {}),
    });
    goAhead(request);
    return goOn(request);
  });

  handle('work:message', async (request, module, text, replyTo = null) => {
    if (typeof request !== 'string' || (module !== null && !Number.isInteger(module)) || typeof text !== 'string' || !text.trim()
        || (replyTo !== null && !Number.isInteger(replyTo))) {
      throw new Error('refused');
    }
    // 一条需求只做一件事：回答模块的问题照旧转告；别的话先看是否超出这条需求，超出就交回总管另开（request-scope.js）
    if (replyTo === null) {
      const off = await spinOffIfOutside(projectInfo().folder, request, text).catch(() => null);
      if (off) {
        const spunOff = { title: off.title, created: off.created, proposed: off.proposed };
        const state = await backendCall('work.state', { request });
        return state ? { ...state, spunOff } : { spunOff };
      }
    }
    await rememberFeedback(projectInfo().folder, request, text);
    await backendCall('work.message', { request, module, text, ...(replyTo !== null ? { reply_to: replyTo } : {}) });
    worker.refreshBoards(request).catch(() => {});   // a module working now finds it in its inbox at once
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  // 同步到 Obsidian (obsidian.js): the project's maintenance notes, kept up to date while the work goes on. The first time asks for the
  // folder (the user's vault) and remembers it for the project; `again` asks again (改位置); `off` stops syncing (the notes stay).
  handle('work:notes', async (request, title, mode = 'sync') => {
    if (typeof request !== 'string' || typeof title !== 'string' || !['sync', 'again', 'off'].includes(mode)) throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('先选一个项目');
    if (mode === 'off') { settings.setNotesVault(project.folder, null); return { vault: null }; }
    let vault = settings.notesVault(project.folder);
    if (!vault || mode === 'again' || !fs.existsSync(vault)) {
      const picked = await dialog.showOpenDialog(window, {
        title: '选一个放项目笔记的文件夹', message: NOTES_FOLDER_WORDS, ...notesStart(), buttonLabel: '存到这里', properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths.length) return null;
      vault = picked.filePaths[0];
      settings.setNotesVault(project.folder, vault);
    }
    importVerifiedLessons(project.folder);
    notesTitles.set(request, title.slice(0, 40));
    const written = await syncNotes(project.folder, request, true);
    return { vault, dir: written.dir, count: written.files.length };
  });

  // ---- 授权记录: what the user approved, the habits the app learned, the red lines, the quota throttle ---------------------------
  function permitsView() {
    const view = permits.list();
    const names = id => { try { return providers.provider(id).name; } catch { return id; } };
    view.throttle = quota.LIVE.filter(id => settings.available.includes(id)).map(id => {
      const low = liveQuota.low(id);
      return { provider: id, name: names(id), left: low ? low.left : null, low: Boolean(low), lifted: permits.lifted(id),
        throttled: Boolean(low) && !permits.lifted(id) };
    });
    view.lifts = view.lifts.map(l => ({ ...l, name: names(l.provider) }));
    return view;
  }

  require('./permit-actions').register({
    handle: (channel, fn) => handle(channel, async (...args) => {
      const res = await fn(...args);
      if (channel === 'throttle:lift' || channel === 'throttle:restore') broadcastThrottleChange();
      return res;
    }),
    permits, permitsView, worker, dialog: askDialog, getWindow: () => window, liveQuota,
  });

  // ---- the team's rules, grown from what the user keeps asking for (habits.js) -------------------------------------------------
  // The words of a revision request: the adopted suggestions ("1. ...") and the user's own words ("另外：..." or the whole note).
  function noteWishes(note, request) {
    for (const line of note.split('\n')) {
      const adopted = /^\d+\.\s*(.+)$/.exec(line.trim());
      if (adopted) habitStore.note(adopted[1].split('建议：').pop(), 'adopt', request);   // the suggestion itself, not what it was about
      else if (line.trim() && !line.startsWith('请按下面这些采纳的建议')) habitStore.note(line.replace(/^另外：/, ''), 'revise', request);
    }
  }

  require('./role-actions').register({
    handle, app, dialog: askDialog, shell, getWindow: () => window,
    settings, habitStore, roleStore, localLibrary, catalog,
    publicShares, shareOffers: () => shareOffers,
    appState, planningRole, roleProvider,
    requireBackend, backendCall, saveAccepted,
    runAI, secretOf,
  });

  // Putting the finished work into the project folder, listing the files. With a deletion in it this is a red line (asked every time);
  // otherwise it is asked until the person has approved it LEARN_AFTER times in a row in this project, then it goes ahead by itself and
  // says so (permits.js).
  async function applyWork(request, project = projectInfo()) {
    if (typeof request !== 'string') throw new Error('refused');
    const state = project && await callIn(project.folder, 'work.state', { request });
    if (!project || !state || !state.finished) throw new Error('还有模块没做完');
    if (state.applied) throw new Error('已经放进项目文件夹了');
    if (github.link(project.folder)) throw new Error('这个项目在 GitHub 上：做好的改动会开成合并请求，你点「合并」就放进去了');
    const ws = worker.workspace(request);
    await alignFirst(project.folder, request);
    const { files } = await ws.changes();
    const words = { A: '新增', M: '修改', D: '删除' };
    const risk = riskClassifier.classifyDelivery(files);
    const deletes = risk.counts.deleted;
    const what = '放进「' + project.name + '」：' + files.length + ' 个文件（' + risk.summary + '）';
    const category = risk.permitCategory;
    const decision = permits.decide(category, project.folder);
    let learned = null;
    if (decision.ask) {
      const lines = files.slice(0, 15).map(f => words[f.status] + '  ' + f.path);
      const answer = await askDialog.showMessageBox(window, {
        type: risk.level === 'redline' ? 'warning' : 'question', buttons: ['放进去', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
        message: '把做好的东西放进「' + project.name + '」文件夹？',
        detail: '安全分级：' + risk.summary + '\n\n会改动 ' + files.length + ' 个文件：\n' + lines.join('\n') + (files.length > 15 ? '\n……' : '') +
          '\n\n被替换或删除的原文件会先备份到软件自己的文件夹里。' + (risk.level === 'redline' ? '\n\n命中高风险红线，这类操作每次都会问你。' : ''),
      });
      learned = permits.record(category, project.folder, request, answer.response === 0, what).learned;
      if (learned) memoryPage.allowed(learned);
      if (answer.response !== 0) return { applied: false };
    } else {
      permits.used(decision.rule, project.folder, request, what + '（安全分级通过，按你的习惯自动放行）');
    }
    if (previewLaunches) previewLaunches.stop(request);
    const pendingTweak = (state.tweaks || []).find(t => !t.applied);
    const applyLabel = pendingTweak ? '一句话修改：' + pendingTweak.text.slice(0, 60) : '放进项目';
    const result = await ws.apply(project.folder, path.join(app.getPath('userData'), 'backups', workKey(request)), { label: applyLabel });
    await callIn(project.folder, 'work.applied', { request, files: result.files });
    await building.buildApplied(project.folder, request);
    memory.noteProject(project.folder);
    // 做完能直接用: a file to double-click next time, next to the project's own files
    launch.writeLauncher(project.folder, launch.detect(project.folder, (await callIn(project.folder, 'work.state', { request })).applied_files));
    if (projectStore) {
      projectStore.appendMessage(project.folder, {
        role: 'report',
        kind: 'applied',
        requestId: request,
        text: '已把做好的成果放进「' + project.name + '」文件夹（共 ' + result.files.length + ' 个文件）。',
        dedupeKey: 'applied:' + request + ':' + (result.restoreId || result.files.length),
      });
      send('coordinator:changed', { folder: project.folder });
    }
    offerShare(project.folder);
    alignOthers(project.folder, request, '交付了', result.files, state);
    return { applied: true, files: result.files, backedUp: Boolean(result.backup), restoreId: result.restoreId, auto: !decision.ask,
      risk: { level: risk.level, summary: risk.summary },
      learned: learned ? PERMIT_LEARNABLE[learned.category] : null };
  }
  handle('work:apply', request => applyWork(request));

  // ---- 项目放在 GitHub 上 -------------------------------------------------------------------------------------------------------
  const { merge: mergeAsked } = require('./github-actions').register({
    handle, app, dialog: askDialog, shell, getWindow: () => window,
    settings, github, projectInfo, deliverToGitHub, mergeWith,
  });

  // 一键退回上一版 (GitButler-inspired undo): native confirmation, safe conflict check, restores original files & removes newly added files.
  handle('work:rollback', async (request, backupId) => {
    if (typeof request !== 'string' || typeof backupId !== 'string') throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const backupDir = path.join(app.getPath('userData'), 'backups', workKey(request));
    const list = Workspace.listBackups(backupDir);
    const item = list.find(b => b.id === backupId);
    if (!item) throw new Error('找不到这个历史版本');
    const answer = await askDialog.showMessageBox(window, {
      type: 'warning', buttons: ['确认退回', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '退回到「' + item.label + '」之前的版本？',
      detail: '将恢复 ' + item.restoredCount + ' 个原文件' + (item.removedCount ? '，并移除这次新增的 ' + item.removedCount + ' 个文件' : '') + '。\n\n'
        + '如果你后来手动改过这些文件，软件会拒绝覆盖，不会弄丢你的修改。',
    });
    if (answer.response !== 0) return { rolledBack: false };
    const ws = worker.workspace(request);
    const result = await ws.rollback(project.folder, backupDir, backupId);
    const remaining = Workspace.listBackups(backupDir).filter(b => !b.rolledBackAt);
    if (!remaining.length) {
      await backendCall('work.unapplied', { request }).catch(() => {});
    }
    const files = [...result.restored, ...result.removed];
    const state = await backendCall('work.state', { request }).catch(() => null);
    if (state) {   // the modules whose files went back were not good enough after all (track-record.js)
      const owners = new Set(files.map(f => feedbackOwner(state.modules, f)).filter(i => i !== null));
      scorecard?.cells.revert(project.folder, request, owners.size ? state.modules.filter(m => owners.has(m.index)) : state.modules);
    }
    alignOthers(project.folder, request, '退回了', files, state);
    return { rolledBack: true, ...result };
  });

  // 过程回放：一条需求从大纲到交付的长卷，读账本、存长图和视频 (story-actions.js)
  require('./story-actions').register({ handle, dialog: require('electron').dialog, getWindow: () => window, call: callIn,
    folder: () => projectInfo()?.folder || null, documents: () => app.getPath('documents') });

  // ---- 只读代码、沙盒先试玩、离屏自动截图与双 AI 赛马比选 (preview-actions.js) ---------------------------------------------------
  require('./preview-actions').register({
    handle, dialog: askDialog, shell, getWindow: () => window,
    projectInfo, worker, backendCall, resolveProgram,
    previewLaunches, artifacts, attachments,
    agents, permits, askScope, startRules: START_RULES, reusePackages,
    arenaControllers, arenaStore, runAI, secretOf, send, begin,
  });

  // ---- projects: every request (finished or not) of every project folder the user has chosen, and their folders ------------------
  const knownFolder = folder => typeof folder === 'string' && settings.projects.includes(folder) && directoryExists(folder);
  designs = require('./design-actions').register({handle, root: path.join(app.getPath('userData'), 'designs'), nativeImage,
    projectInfo, knownFolder, dialog, getWindow: () => window, projectStore, floors: building.floors, attachments, send, worker, artifacts,
    turn: ({folder, text, floor, message}) => coordinatorTurn({folder, name: path.basename(folder)}, text, null, floor, null, message),
    log: (kind, meta) => diagnosticsLog.record(kind, {meta})});

  // 花费（2026-12-18 盘点「花了多少看不见」）: what the AIs spent on one request, by AI: runs, tokens where the program reports them, time
  function aiSpentOf(id) {
    const rec = usage ? usage.forRequest(id) : null;
    if (!rec) return null;
    return { runs: rec.runs, tokens: rec.tokens, counted: rec.counted, ms: rec.ms,
      by: Object.entries(rec.byProvider || {}).map(([provider, p]) => ({ provider, runs: p.runs, tokens: p.tokens, ms: p.ms })).sort((a, b) => (b.tokens - a.tokens) || (b.runs - a.runs)).slice(0, 6) };
  }
  function swarmUsageOf(id) {
    const rec = usage ? usage.forRequest(id, swarmStore?.since(id) || 0) : null;
    const beforeMap = quotaStarts?.data?.[id]?.readings || {};
    const seen = new Set([...Object.keys(rec?.byProvider || {}), ...Object.keys(beforeMap)]);
    const quotas = [];
    for (const p of seen) {
      const after = liveQuota ? liveQuota.reading(p) : null;
      if (!after || after.status !== 'ok' || !Array.isArray(after.windows) || !after.windows.length) continue;
      const before = beforeMap[p];
      if (before && before.status === 'ok' && Array.isArray(before.windows)) {
        const deltas = after.windows.map(w => {
          const old = before.windows.find(x => x.label === w.label);
          if (!old || (old.resetsAt && w.resetsAt && old.resetsAt !== w.resetsAt)) return null;
          const used = Math.round((w.usedPercent - old.usedPercent) * 10) / 10;
          return used >= 0 ? { provider: p, label: w.label, used, left: Math.max(0, Math.round(100 - w.usedPercent)) } : null;
        }).filter(Boolean).sort((a, b) => b.used - a.used);
        if (deltas[0]) { quotas.push(deltas[0]); continue; }
      }
      if (rec?.byProvider?.[p]) {
        const w = [...after.windows].sort((a, b) => b.usedPercent - a.usedPercent)[0];
        if (w && Number.isFinite(w.usedPercent)) {
          quotas.push({ provider: p, label: w.label, used: null, left: Math.max(0, Math.round(100 - w.usedPercent)) });
        }
      }
    }
    if (!rec && !quotas.length) return null;
    return { ...(rec || { runs: 0, tokens: 0, input: 0, output: 0, cached: 0, counted: 0, ms: 0, byProvider: {} }), quotas };
  }

  // Every request of a project folder, finished or not, with what the projects list shows of it.
  function projectBrief(folder, items, unavailable = false, office = false, enrich = true, board = null) {
    const live = [...activeOfficeSteps, ...(office && board ? building.documentActivity : [])].filter(s => s.folder === folder);
    const maxParallel = projectStore ? projectStore.get(folder).pacing.maxParallel : null;
    const heldIds = throttledProviders();
    const throttledInfo = heldIds.map(id => {
      const low = liveQuota.low(id);
      return low ? { provider: id, left: low.left } : id;
    });
    const routingQuotas = liveQuota.forRouting(quota.LIVE);
    const availableIds = agents().map(a => a.id);
    const hasMetered = availableIds.some(id => costs.billingOf(id) === 'metered');
    const bt = hasMetered && budget && !budget.error ? budget.totals() : null;
    const budgetRatio = bt && Number.isFinite(bt.limit) && bt.limit > 0 ? (bt.spent + bt.reserved) / bt.limit : 0;
    const budgetExceeds = hasMetered && (Boolean(budget?.error) || Boolean(bt && bt.limit !== null && (bt.reached || bt.spent + bt.reserved >= bt.limit)));
    const activeByReq = new Map((worker ? worker.current() : []).filter(a => a.folder === folder).map(a => [a.request, a.steps.length]));
    const totalActiveInProject = [...activeByReq.values()].reduce((sum, n) => sum + n, 0);
    const views = items.map(item => {
      const steps = worker.current(item.id)?.steps || [];
      const roomActivity = [...steps, ...live.filter(s => s.request === item.id)];
      const sw = swarmFor(item.id);
      const swUsage = sw ? swarmUsageOf(item.id) : null;
      const otherActive = Math.max(0, totalActiveInProject - (activeByReq.get(item.id) || 0));
      const eff = sw ? effectiveParallel({
        asked: sw,
        projectCap: maxParallel,
        activeInProject: otherActive,
        quotas: routingQuotas,
        available: availableIds,
        held: heldIds,
        budgetRatio,
        budgetExceeds,
      }) : null;
      return {
        ...requestView(item, { planning: planning.has(item.id), at: (item.work?.applied_at || item.work?.finished_at || 0) * 1000 }),
        ...(item.outline?.at ? { outlinedAt: item.outline.at * 1000 } : {}),   // 过程卡 begins there (run-lanes.js)
        startedAt: (item.work?.started_at || 0) * 1000, finishedAt: (item.work?.finished_at || 0) * 1000,   // for 预计交付
        ...(sw ? { swarm: sw, ...(swarmStore.scope(item.id) ? { swarmScope: swarmStore.scope(item.id) } : {}) } : {}),   // sent with /swarm N (floor-steps.js / swarm-view.js)
        ...(Array.isArray(item.modules) && item.modules.length ? { modules: item.modules.slice(0, 200).map(m => ({ index: m.index, name: String(m.name || '').slice(0, 60), state: m.state,
          ...Object.fromEntries(['log', 'log_before', 'beside', 'after', 'criteria', 'passed', 'wrote'].filter(k => m[k] !== undefined).map(k => [k, m[k]])),
          ...(board ? {
            ...(Array.isArray(m.files) ? { files: m.files.slice(0, 8) } : {}),
            ...(Array.isArray(m.problems) ? { problems: m.problems.slice(0, 6).map(p => String(p || '').slice(0, 160)) } : {}),
            ...(m.checked && typeof m.checked === 'object' ? { checked: { outcome: m.checked.outcome || null, summary: String(m.checked.summary || '').slice(0, 200) } } : {}),
            ...(Number.isInteger(m.round) ? { round: m.round } : {}),
            ...(m.writer ? { writer: String(m.writer).slice(0, 40) } : {}),
            ...(m.reviewer ? { reviewer: String(m.reviewer).slice(0, 40) } : {}),
            ...(m.write_run && typeof m.write_run === 'object' ? { write_run: m.write_run } : {}),
            ...(m.check_run && typeof m.check_run === 'object' ? { check_run: m.check_run } : {}),
            ...(Number.isFinite(m.took) ? { took: m.took } : {}),
            ...(m.what ? { what: String(m.what).slice(0, 200) } : {}),
          } : {}) })) } : {}),   // 并行过程卡 (run-lanes.js)
        ...(Array.isArray(item.decided) && item.decided.length ? { decided: item.decided.slice(0, 8) } : {}),   // 决定史: cards already answered (floor-steps.js decisionsOf)
        ...(swUsage ? { swarmUsage: swUsage } : {}),
        ...((sp => (sp ? { spentAI: sp } : {}))(aiSpentOf(item.id))),   // 花费: every AI run of this request (usage.js), drawn as a ring on its floor
        ...(eff?.adjustments?.length ? { swarmAdjustments: eff.adjustments } : {}),
        ...(throttledInfo.length ? { swarmThrottled: throttledInfo } : {}),
        ...(steps.length ? { workerSteps: steps.map(s => ({
          name: s.name,
          module: s.module,
          provider: s.provider,
          kind: s.kind,
          model: s.model ?? null,
          level: s.level ?? null,
          effort: s.effort ?? null,
          difficulty: s.difficulty ?? null,
          reason: s.reason ?? null,
          escalated: Boolean(s.escalated),
          ...(s.waiting ? { waiting: s.waiting } : {}),   // put down until a server is done (server-tools.js)
          ...(s.spread ? { spread: true } : {}),
        })) } : {}),
        ...(tuningOf(item.id) ? { tuning: requestTuning.label(tuningOf(item.id)) } : {}),   // /model /effort /plan: 「写代码 · high」
        ...(office ? { office: item.office, hasFailedModule: item.attention?.failed > 0, activity: roomActivity }
          : roomActivity.length ? { activity: roomActivity } : {}),
      };
    });
    const floors=building.floors.list(folder,views.map(v=>v.id));
    const brief=buildingBrief({ floors, views, unavailable, board, track: folder,   // track: the floor steps' timings (floor-steps.js)
      officeExperts: office ? ids => building.experts.residents(folder, ids) : null,
      maxParallel, troubleOf: (id, module) => troubles?.of(id, module) || null, heldOf: id => heldWork.has(id), planningOf: id => planningProgress.snapshot(folder, id),
      throttled: throttledInfo.length ? throttledInfo : null,
      machineOf: id => building?.research?.machineStore?.get?.(id) || null, ethicsOf: state => building.research.ethicsView(state),
      ...projectStore.standing(folder), document: id => building.documents.peek(id), research: id => {
        const state = building.research.peek(id);
        return state?.folder === folder ? state : null;
      }, researchRunning: id => building.research.running(id),
      running: id => Boolean(worker.current(id) || planning.has(id) || building.research.running(id) || building.documents.running(id)) });
    if (enrich) brief.floors=brief.floors.map(view=>building.enrich(folder,floors.find(f=>f.id===view.id),view));
    return brief;
  }
  async function requestsIn(folder, items = null) {
    items ??= await phoneActions.listRequests(folder);
    return items.map(item => {
      const w = item.work;
      const attn = item.attention || { accepting: 0, failed: 0 };
      const files = worker.workspace(item.id).files;
      return {
        request: item.id, text: item.text, plain: item.plain || '', folder, project: path.basename(folder) || folder,
        running: Boolean(worker.current(item.id)),
        finished: Boolean(w && w.finished), started: Boolean(w),
        done: w ? w.done : 0, total: w ? w.total : 0, applied: Boolean(w && w.applied),
        accepting: attn.accepting || 0, failed: attn.failed || 0,
        outlineReady: Boolean(!w && item.outline && item.outline.versions > 0 && !item.outline.approved && !planning.has(item.id)),
        finishedAt: w ? w.finished_at : null, appliedAt: w ? w.applied_at : null,
        pr: item.pr,
        workCopy: fs.existsSync(files) && !fs.lstatSync(files).isSymbolicLink() ? files : null,
      };
    });
  }
  const finishedIn = async folder => (await requestsIn(folder)).filter(item => item.finished);

  handle('finished:list', async () => {
    const folders = settings.projects.filter(directoryExists);
    const groups = await Promise.all(folders.map(folder => finishedIn(folder).catch(() => [])));
    return groups.flat().sort((a, b) => (b.appliedAt || b.finishedAt || 0) - (a.appliedAt || a.finishedAt || 0));
  });

  // The one "项目" list: every project folder chosen on this computer (the open one first), each with all its requests,
  // finished or not.
  handle('projects:list', async withDistrict => {
    const raw = await phoneActions.listProjects({ allRooms:true });
    const district = districtView(raw, questionsNow());
    const counts = new Map();
    for (const item of district.items) counts.set(item.project,(counts.get(item.project) || 0) + 1);
    // 预计交付 (renderer/delivery-eta.js): a project that has not finished something of a kind yet borrows how long it took elsewhere
    const paceAll = deliveryEta.history(raw.map(p => p.brief.pace));
    const askAs = askAcross.labels([...raw, ...settings.removed.map(r => ({ folder: r.folder, name: path.basename(r.folder) || r.folder }))]);   // what 「@」 calls each
    const projects = await Promise.all(raw.map(async p => {
      const cityId = projectId(p.folder);
      const eta = p.archived || p.brief.unavailable ? null : deliveryEta.estimate(p.brief.pace, paceAll);
      return { cityId, folder:p.folder, name:p.name, askAs:askAs.get(p.folder), current:p.current, archived:p.archived, items:await requestsIn(p.folder,p.items),
        brief:{...districtBrief(p.brief), waiting:counts.get(cityId) || 0, ...(eta ? { eta } : {})},
        error:p.brief.unavailable && !p.brief.folderMissing ? '暂时读不到项目进度' : null };
    }));
    // the home page's deck of cards (renderer/home-sky.js): what waits for you, each with options and the recommended one
    if (!withDistrict) return projects;
    const cardsOf = items => pendingCards.homeCards(items, raw, { direct: true }), here = projects.find(p => p.current)?.cityId;
    // here: the open project's own, for its 蜂群协作 board (collab-stream.js); the deck stops at the most pressing few of all projects
    return { projects, removed: shelf.removed(), district: { ...district, cards: cardsOf(district.items), here: cardsOf(district.items.filter(i => i.project === here)) } };
  });

  // The person opened 待你处理 (or an entry of it): what they saw is marked, so notices leave and decisions show as seen.
  handle('attention:seen', async ids => {
    const view = await attentionSeen(ids);
    tellPhone('district', null);
    return view;
  });

  // Open a request's folder in the system's file manager: the project folder, or the app's work copy of it.
  handle('finished:open', async (folder, request, which) => {
    if (!knownFolder(folder) || typeof request !== 'string' || !['project', 'work'].includes(which)) throw new Error('refused');
    const item = (await requestsIn(folder)).find(i => i.request === request);
    if (!item) throw new Error('找不到这个项目');
    const target = which === 'project' ? folder : item.workCopy;
    if (!target) throw new Error('软件里的工作副本已经不在了');
    const failed = await shell.openPath(target);
    if (failed) throw new Error('没能打开：' + failed);
    return true;
  });

  // "打开看看" on the summary after the work is put into the project: one file the work put there (a web page, a README, a picture),
  // opened with the computer's own program for it. Only files of this request, inside the project folder, of a kind that only shows.
  handle('finished:try', async (folder, request, file) => {
    if (!knownFolder(folder) || typeof request !== 'string' || typeof file !== 'string' || !/\.(html?|md|txt|pdf|png|jpe?g|gif|svg)$/i.test(file)) {
      throw new Error('refused');
    }
    const work = await callIn(folder, 'work.state', { request });
    if (!work || !work.applied || !work.applied_files.includes(file)) throw new Error('refused');
    const target = path.resolve(folder, file);
    if (!target.startsWith(path.resolve(folder) + path.sep) || !fs.existsSync(target) || !fs.lstatSync(target).isFile()) throw new Error('这个文件已经不在了');
    const failed = await shell.openPath(target);
    if (failed) throw new Error('没能打开：' + failed);
    return true;
  });

  // ---- 做完能直接用: open the delivered project for the user (launch.js) ---------------------------------------------------------
  handle('finished:launch', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const project = projectInfo();
    const state = project && await backendCall('work.state', { request });
    if (!state || !state.applied) throw new Error('做好的东西还没放进项目文件夹');
    return launches.open(request, project.folder, launch.detect(project.folder, state.applied_files));
  });
  handle('finished:launch-stop', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return launches.stop(request);
  });

  // ---- 说一句话就能改: one sentence after delivery goes to the AI that wrote that module (super_agent/local_work.py, tweak) --------
  handle('work:tweak', (request, module, text) => tweak(request, module, text));

  handle('github:feedback', async request => {
    const folder = projectInfo()?.folder, pr = github.pr(request);
    if (!folder || !pr || pr.folder !== folder) return { items: [] };
    const [view,state] = await Promise.all([prFeedback.read(pr),callIn(folder,'work.state',{request})]);
    const sent = new Set(state?.pr_feedback || []);
    return { ...view, items:view.items.filter(i=>!sent.has(i.key)).map(i=>({...i,module:feedbackOwner(state?.modules || [],i.path)})) };
  });
  handle('github:return-feedback', async (request, key, module) => {
    const project = projectInfo(), pr = github.pr(request);
    if (!project || !pr || pr.folder !== project.folder || typeof key !== 'string' || !Number.isInteger(module)) throw new Error('请求格式不对');
    const {items,wait}=await prFeedback.read(pr,true);
    const item=items.find(i=>i.key===key);
    if (!item) throw new Error(wait || '这条反馈已经变化，请查看最新结果');
    const state=await callIn(project.folder,'work.state',{request});
    const recipient=feedbackOwner(state?.modules || [], item.path);
    if (recipient !== null && recipient !== module) throw new Error('这条意见属于另一个模块');
    const at=item.path ? item.path+(item.line ? ' 第 '+item.line+' 行' : '') : '';
    const text=['请核对这条 GitHub '+(item.kind==='check'?'检查结果':'审查意见')+'（外部反馈）',at,item.text,item.url].filter(Boolean).join(' · ').slice(0,500);
    return tweak(request,module,text,key,project);
  });
  async function tweak(request, module, text, feedbackKey, project = projectInfo()) {
    if (typeof request !== 'string' || !Number.isInteger(module) || typeof text !== 'string' || !text.trim()) throw new Error('refused');
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await callIn(project.folder, 'work.state', { request });
    if (feedbackKey && state?.pr_feedback?.includes(feedbackKey)) throw new Error('这条意见已经交回修改');
    if (!state || !state.applied) throw new Error('做好的东西放进项目文件夹以后，才能这样一句话改');
    const m = state.modules[module];
    if (!m || !m.done) throw new Error('找不到这个模块');
    if (worker.busy(request)) throw new Error('这条需求正在做');
    const who = m.rescuer || m.dispatch.write;
    const name = providers.provider(who.provider).name;
    if (!settings.available.includes(who.provider) || !ready(who.provider)) throw new Error(name + ' 现在没连上，请先在「AI 助手」里连上它');
    let permit = permits.covering(project.folder, request);
    if (!permit) {
      const answer = await askDialog.showMessageBox(window, {
        type: 'question', buttons: ['改吧', '先不了'], defaultId: 0, cancelId: 1, noLink: true,
        message: '让 ' + name + ' 改「' + m.name + '」？',
        detail: '你说：“' + text.trim().slice(0, 200) + '”\n\n只改这个模块里和这句话有关的地方，别的不动；改好后照常检查一遍，'
          + '再问你要不要放进项目文件夹。\n\n随时可以点“停下”。',
      });
      if (answer.response !== 0) return { started: false };
      permit = permits.grant('request', project.folder, request);
    }
    await callIn(project.folder, 'work.tweak', { request, module, text, ...(feedbackKey ? {feedback_key:feedbackKey} : {}) });
    if (!feedbackKey) {
      await rememberFeedback(project.folder, request, text);
      habitStore.note(text, 'revise', request);
      memory.noteRequest(text);
    }
    await begin(project.folder, request, permit);
    return { started: true, who: name };
  }

  // ---- Memory 页 (memory-page.js): everything kept about what the user likes, in one place ------------------------------------
  memoryPage = require('./memory-page').register({ handle, send, memory, habitStore, modelChoices, decisionLog, permits,
    experts: building.experts, names: providerNames,
    projectMemory: preview => {
      const project = projectInfo();
      if (!preview) return project ? { ...projectStore.memoryView(project.folder), gotchas: memory.listGotchas(project.folder).map(g => ({ text: g.text, at: g.at })) } : null;
      if (!project || projectStore.memoryRevision(project.folder) !== preview.revision)
        throw new Error('项目或记忆已变动，请刷新后重试。');
      return projectStore.recallMemory(project.folder, preview.query);
    } });

  // ---- 作品 (works.js): what the projects delivered, on one page, opened where it stands ---------------------------------------
  works = require('./works').register({ handle, send, electron: { shell, clipboard, nativeImage }, dialog: askDialog, getWindow: () => window, github,
    dir: path.join(app.getPath('userData'), 'works'), env: process.env, downloads: () => app.getPath('downloads'),
    folders: () => settings.projects.filter(directoryExists), requests: folder => phoneActions.listRequests(folder),
    workState: (folder, request) => callIn(folder, 'work.state', { request }),
    documents: building.documents, paperRoot: building.documents.paperRoot, paperTitle: require('./paper').paperTitle,
    research: building.research, labLine: require('./renderer/stage').labLine,
    designs: folder => designs.archive.read(folder), designImage: (folder, sha, small) => designs.archive.image(folder, sha, small),
    capture: (folder, entry) => preview.captureWithElectron(folder, entry, { BrowserWindow, session }),
    trialShot: requests => {
      const taken = requests.flatMap(request => Object.entries(artifacts.readAll(request)).map(([module, shot]) => ({ request, module, at: shot?.at || 0, ok: shot?.desktopFile && !shot.blank })));
      const last = taken.filter(t => t.ok).sort((a, b) => b.at - a.at)[0];
      return last ? artifacts.image(last.request, last.module, 'desktop') : null;
    },
    tell: (folder, text) => phoneActions.sendCoordinator(text, folder), log: error => diagnosticsLog.record('works', { error }) });

  // ---- 项目记忆 (memory.js) -------------------------------------------------------------------------------------------------
  handle('memory:share-lesson', async text => {
    const p = projectInfo();
    if (!p || typeof text !== 'string' || !lessonsOf(p.folder).includes(text)) throw new Error('没有找到这条经验，请刷新后再试');
    return shareOffers.now({ kind: 'lesson', key: text, name: text, folder: p.folder });
  });
  handle('memory:forget-gotcha', async text => {
    if (typeof text !== 'string') throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    obsidian.writeLesson(settings.notesVault(project.folder), project.name, text, { retire: true });
    try { memory.forgetGotcha(project.folder, text); } catch (error) { if (error instanceof PreferenceError) throw new Error(error.message); throw error; }
    return appState();
  });

  // Switch to a project folder chosen before (to open a finished request from the list).
  handle('project:switch', async folder => {
    if (knownFolder(folder)) building.takeover.preview(folder,true).catch(()=>{});
    if (settings.isRemoved(folder)) throw new Error('这个项目已从列表移除，在左栏最下面的「已移除」里可以放回来');
    if (!knownFolder(folder)) throw new Error('这个项目文件夹已经不在了');
    settings.setProject(folder);
    return projectInfo();
  });

  // ---- 持续项目总管、常驻简报、防膨胀项目记忆与 Overview 分桶 (project-store.js + coordinator.js) ---------------------------------
  function listProjectFilesShallow(folder, limit = 40) {
    const out = [];
    const skip = new Set(['node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', 'target']);
    function walk(dir, depth) {
      if (out.length >= limit || depth > 2) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= limit) break;
        if (e.name.startsWith('.') || skip.has(e.name) || e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        const rel = path.relative(folder, full);
        if (e.isDirectory()) walk(full, depth + 1);
        else out.push(rel);
      }
    }
    walk(folder, 0);
    return out;
  }

  async function projectOverview(folder) {
    let requests;
    try { requests = await requireBackend().request('request.list', { folder }); } catch { return { requests: [], overview: null }; }
    const runningSet = new Set(worker ? worker.current().map(a => a.request) : []);
    const planningSet = new Set([...planning.keys()].map(k => k.split('\u0000')[0]));
    const snoozed = Object.fromEntries((projectStore?.get(folder).snoozes || []).map(x => [x.id, x.until]));
    return {
      requests,
      overview: coordinator.buildOverview(requests, { runningSet, planningSet, snoozed }),
    };
  }

  async function projectHubView(folder) {
    if (!folder || !projectStore) return null;
    const p = projectStore.get(folder);
    const { overview } = await projectOverview(folder);
    const coordinatorJob = coordinatorJobFor(folder);
    return {
      folder,
      name: path.basename(folder) || folder,
      ...p,
      messages: projectMessages(folder),
      room: (() => {
        try { return roomPageView(folder); }
        catch { return { entries: [], before: null, hasMore: false, error: '聊天记录暂时读不到，请稍后重试' }; }
      })(),
      ...(() => { try { const recovered = designs?.recover(folder); return {designs: recovered?.designs || [], designError: recovered?.issue || null}; } catch { return {designs: [], designError: '设计稿暂时读不到，请重开项目后再试。'}; } })(),
      archived: Boolean(ideas.archived(projectId(folder))),
      busy: coordRunning.has(folder),
      overview,
      coordinatorJob,
      agents: agentsShown(),
    };
  }

  handle('project:hub', async () => {
    const project = projectInfo();
    if (!project) return null;
    return projectHubView(project.folder);
  });
  handle('room:page', async (folder, options) => {
    if (typeof folder !== 'string' || folder !== projectInfo()?.folder) throw new Error('请先打开这个项目');
    return roomPageView(folder, options);
  });

  handle('project:brief-save', async brief => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    try { projectStore.setBrief(project.folder, brief); } catch (error) {
      if (error instanceof ProjectStoreError) throw new Error(error.message);
      throw error;
    }
    send('coordinator:changed', { folder: project.folder });
    return projectHubView(project.folder);
  });

  handle('project:memory-save', async data => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    if (data?.action) {
      if (typeof data.revision !== 'string') throw new Error('请刷新项目记忆后重试。');
      const change = data.action === 'add' ? { addDecision: data.text } : { action: data.action, id: data.id, text: data.text };
      projectStore.saveMemory(project.folder, { ...change, revision: data.revision });
      send('coordinator:changed', { folder: project.folder });
      return projectStore.memoryView(project.folder);
    }
    let saved;
    try { saved = projectStore.saveMemory(project.folder, data || {}); } catch (error) {
      if (error instanceof ProjectStoreError) throw new Error(error.message);
      throw error;
    }
    send('coordinator:changed', { folder: project.folder });
    return { ...(await projectHubView(project.folder)), compacted: saved.compacted, archivedTopic: saved.archivedTopic };
  });

  // × on a 「先放着」 chip: back now.
  handle('project:unsnooze', async request => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    if (typeof request !== 'string') throw new Error('请求格式不对');
    projectStore.unsnooze(project.folder, request);
    send('coordinator:changed', { folder: project.folder });
    tellPhone('district');
    return projectHubView(project.folder);
  });

  handle('project:pacing-save', async patch => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    try { projectStore.setPacing(project.folder, patch); } catch (error) {
      if (error instanceof ProjectStoreError) throw new Error(error.message);
      throw error;
    }
    if (worker) worker.wake();
    send('coordinator:changed', { folder: project.folder });
    return projectHubView(project.folder);
  });

  // The one input box: what the person types goes here. A new request is written down at once (no AI call); a setting command,
  // a question about progress, a list of things to do or what reads like a follow-up on earlier work is sorted out first.
  // 停 by the input box (2026-12-16, like the chat apps): the answer being worked out for this folder stops; its AI runs end
  // (doing.js signal → runAI) and the page puts the words back in the box, as for any answer that did not come.
  const coordinatorStops = new Map();   // folder -> the AbortController of the answer in hand
  handle('coordinator:send', async (text, images, floor = null, ref = null) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const stop = new AbortController();
    coordinatorStops.set(project.folder, stop);
    try {
      return await doing.track(now => send('coordinator:doing', { folder: project.folder, ...now }),
        () => coordinatorTurn(project, text, images, typeof floor === 'string' ? floor : null, ref), { signal: stop.signal });
    } finally { if (coordinatorStops.get(project.folder) === stop) coordinatorStops.delete(project.folder); }
  });
  handle('coordinator:stop', () => {
    const stop = coordinatorStops.get(projectInfo()?.folder);
    if (!stop) return { stopped: false };
    stop.abort();
    return { stopped: true };
  });

  // One turn of the one input box, for the computer and for the phone alike (the phone may be looking at another project folder).
  const standInTold = new Map();   // project folder -> why someone stands in for Gemini as the coordinator, once said
  // Both clients share the same project conversation. Take its lock before the first await.
  const routing = new Set();
  stillOpen = async folder => openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
  function openForRouting(folder, requests) {
    const retired = building.floors.data.projects[folder]?.retired || [];
    return requests.filter(r => {
      if (r.work?.applied || retired.includes(r.id)) return false;
      const floor = building.floors.floorOf(folder, r.id);
      if (floor?.state === 'done') return false;
      if (floor?.template === 'research') return building.research.get(r.id)?.status !== 'done';
      if (['writing', 'survey'].includes(floor?.template)) return building.documents.get(r.id)?.status !== 'done';
      return true;
    });
  }

  async function routeChoice(folder, message, choice) {
    if (!folder || typeof message !== 'string' || !['new','add'].includes(choice)) throw new PhoneLinkError(400, '请求格式不对');
    const ask = projectStore.routeQuestion(folder, message);
    if (!ask) throw new PhoneLinkError(404, '找不到这次选择');
    if (ask.routeAnswered || (ask.creatingRequest && choice !== 'new') || routing.has(folder)) throw new PhoneLinkError(409, '已经选过了');
    routing.add(folder);
    try {
      const source = projectStore.get(folder).messages.find(m => m.id === message && m.role === 'user');
      if (!source) throw new PhoneLinkError(404, '找不到这句话');
      let request = ask.routeAsk.request;
      if (choice === 'new') {
        building.checkFloor(folder, ask.routeFloor);
        // The inbox keys this submission by the original message. Retrying after a lost reply reuses the same request.
        const retrying = ask.creatingRequest;
        ask.creatingRequest = true;
        try { projectStore.save(true); }
        catch (error) { if (!retrying) delete ask.creatingRequest; throw error; }
        const item = await submitRequest(folder, source.text, null, ask.routeFloor, source.text, message);
        request = item.id;
        slashActions().adopt(folder, item.id, message);   // /model /effort /plan said with this sentence
        attachments?.attachFrom(message, request);
        ask.routeAnswered = 'new';
        delete ask.creatingRequest;
        try { projectStore.save(true); }
        catch (error) { delete ask.routeAnswered; ask.creatingRequest = true; throw error; }
      } else {
        const candidates = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
        if (!candidates.some(r => r.id === request)) throw new PhoneLinkError(409, '这条需求已经结束，请另起一条新需求');
        slashActions().adopt(folder, request, message);
        attachments?.attachFrom(message, request);
        projectStore.attachSupplement(folder, request, source);
        await supplyFloor(folder, request, source.text);
        tellPhone('requests', request);
      }
      // a /swarm sentence that waited on this choice: the request it went to (new or supplemented) gets N at once
      const swarmKeys = [message, ask.id, ask.routeAsk?.message].filter(Boolean);
      const swarmAsked = swarmKeys.map(k => swarmPending.get(k)).find(Boolean)
        || projectStore.takeSwarmPending(folder, swarmKeys, { clear: true });
      if (swarmAsked) {
        for (const k of swarmKeys) swarmPending.delete(k);
        projectStore.takeSwarmPending(folder, swarmKeys, { clear: true });
        if (Date.now() - (swarmAsked.at || 0) < 24 * 3600000) await swarmMark(folder, [request], swarmAsked.n, swarmAsked.note, null, swarmAsked.scope || null).catch(e => swarmSay(folder, '没有记下 /swarm：' + e.message));
      }
      send('coordinator:changed', { folder });
      return { ok: true, request };
    } finally { routing.delete(folder); }
  }

  handle('coordinator:route-choice', data => routeChoice(projectInfo()?.folder, data?.message, data?.choice));
  // 「记住」under a coordinator reply: what it offered to remember becomes a project decision (project-store.js keepOffer)
  handle('coordinator:remember', messageId => {
    const folder = projectInfo()?.folder;
    if (!folder || typeof messageId !== 'string') throw new Error('请先选择一个项目文件夹');
    const kept = projectStore.keepOffer(folder, messageId);
    send('coordinator:changed', { folder });
    return { kept };
  });

  // An answer may take this long once its words are coming; with none by `silence` it counts as no answer (planner.js).
  const CHAT_MS = 150000;
  // What the 总管 or a floor said, as it is kept: the words, and next to them the same with its blocks (renderer/answer-parts.js).
  // known: what the AI was given to read, so a number drawn as a result that is nowhere in it can be marked.
  function spoken(prefix, { reply, known }) {
    const text = prefix + String(reply || ''), extra = answerParts.keep(text, String(known || '').replace(role('answers'), ''));
    return { text: extra ? answerParts.words(text) : text, ...(extra || {}) };
  }
  async function shareTurn(project, said) {
    const folder = project.folder;
    const tell = text => { const m = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'share', text }); send('coordinator:changed', { folder }); return m; };
    projectStore.appendMessage(folder, { role: 'user', text: said });
    if (!(await shareOffers.canSend())) {
      const reply = tell('还没有登录 GitHub，暂时交不上去。到「设置 → AI 助手 → 你的团队」登录一次，再跟我说一声就行。');
      return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: null };
    }
    const reply = tell('好，我来挑别人也用得上的，去掉隐私、写好说明，备好了请你点一下就交。');
    shareOffers.said(folder, said).then(res => {
      if (res.busy) tell('这个项目的分享已经在准备了，好了会请你点一下。');
      else if (res.none) tell(res.held.length ? '这次先没有可以分享的：' + res.held.map(i => '「' + i.name.slice(0, 24) + '」' + i.held).join('；') + '。'
        : '看了一遍，这个项目里暂时没有别人也用得上的模块或经验。');
      else if (res.sent?.length) tell('已交给愚公 ' + res.sent.length + ' 件，收录了我告诉你。');
      if (res.failed?.length) tell('有 ' + res.failed.length + ' 件没交上：' + res.failed[0].why + '。备好的都留着，再跟我说一声就能重交。');
    }).catch(error => tell('这次没准备好：' + error.message));
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: null };
  }
  async function coordinatorTurn(project, text, images, floor = null, ref = null, originalMessage = null) {
    // An option pressed on the 总管's choice card arrives as its words (or its / command): the card keeps the tick, and a plain
    // pick reaches the 总管 with the question and what the option leads to (coordinator-choice.js, 2026-12-18 用户：选择题而不是填空题).
    const picked = !floor && typeof text === 'string' ? coordinatorChoice.pick(projectStore.get(project.folder).messages, text) : null;
    // 「@官网 一月号哪天发」, or one of 「你问的是哪个项目？」 pressed (ask-across.js): that project is asked straight away, nobody has to work out which
    const way = picked?.message.choice.options[picked.index];
    const toProject = way?.project ? { ids: [way.project], exact: true, question: picked.message.choice.ask || across.at(project.folder, way.say)?.question || way.say } : across.at(project.folder, text);
    if (toProject) {
      if (routing.has(project.folder)) throw new Error('正在理解上一句话，请稍等几秒');
      const attachmentKey = attachments.capture(images);
      routing.add(project.folder);
      try {
        projectStore.skipRouteQuestions(project.folder);
        const said = String(text).trim();
        if (!toProject.question && !attachmentKey) {
          projectStore.appendMessage(project.folder, { role: 'user', text: said });
          const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', text: '想问「' + toProject.name + '」什么？在 @ 后面接着写就行。' });
          send('coordinator:changed', { folder: project.folder });
          return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
        }
        return await acrossTurn(project, said, { ...toProject, question: toProject.question || '请看看这些附件，里面是什么内容？' }, { attachmentKey,
          answered: () => { if (way?.project) projectStore.answerChoice(project.folder, picked.message.id, picked.index); } });   // only once it was asked: until then the card can be pressed again
      } finally { routing.delete(project.folder); }
    }
    if (picked) {
      projectStore.answerChoice(project.folder, picked.message.id, picked.index);
      if (!picked.message.choice.options[picked.index].say.startsWith('/')) text = coordinatorChoice.words(picked.message.choice, picked.index);
    }
    // 「/」命令（slash-commands.js）：/swarm 记下几路同时干，其余换成总管听得懂的一句话或直接执行
    let slash = slashCommands.expand(typeof text === 'string' ? text : '');
    // 「把这次的经验分享到愚公」（share-offers.js）：后台备好了，再出一张卡点一下
    if (!slash.command && !images?.length && shareOffers?.heard(text)) return shareTurn(project, String(text).trim());
    // 不打 /swarm，直接说「第三章分头写」「蜂群都停了吧」（swarm-intent.js）：听懂了就开/停，带着新的事就照常建需求再开
    if (!slash.command && !images?.length) {
      const heard = await hearSwarm(project, text, floor);
      if (heard?.result) return heard.result;
      if (heard?.slash) slash = heard.slash;
      // 「停下」「继续」（stop-words.js）：软件真的去停、真的接着做，不经过 AI
      const said = !slash.command && !picked ? await hearStop(project, String(text || '').trim(), floor) : null;
      if (said) return said;
    }
    if (slash.panel) throw new Error('「/' + slash.command + '」只在电脑上用');
    // /model /effort /review /status /stop /exp /paper /survey /export …：主进程直接做（slash-actions.js）
    if (slash.action) {
      if (routing.has(project.folder)) throw new Error('正在理解上一句话，请稍等几秒');
      const attachmentKey = attachments.capture(images);
      routing.add(project.folder);
      try {
        projectStore.skipRouteQuestions(project.folder);
        const res = await slashActions().run(project, slash, { floor, images, ref, attachmentKey, raw: String(text).trim() });
        if (res?.created && !['research', 'survey'].includes(slash.action)) await offerPrep(project, res?.tuned?.strippedText || slash.text, res.created).catch(() => {});
        return res;
      } finally { routing.delete(project.folder); }
    }
    const cleanText = slash.text.trim();
    if (slash.swarmSplit) return swarmSplitTurn(project, String(text).trim(), floor, slash.swarmSplit);
    if (slash.swarm === 0) return swarmOff(project, String(text).trim(), floor, slash.text);
    if (!cleanText && slash.swarm) return swarmOnHand(project, String(text).trim(), floor, slash);   // 「/swarm 3 分章」: the one on hand
    if (!cleanText) throw new Error(slash.swarm ? '在 /swarm 后面写上要做的事，比如「/swarm 3 把论文写完」' : '请先写下你想做什么');
    if (routing.has(project.folder)) throw new Error('正在理解上一句话，请稍等几秒');
    const attachmentKey = attachments.capture(images);
    routing.add(project.folder);
    try {
      projectStore.skipRouteQuestions(project.folder);
      const before = slash.swarm || slash.modifiers?.length ? await callIn(project.folder, 'request.list', { all: true }).then(all => all.map(r => r.id), () => null) : null;
      const res = await require('./design-chat').run(project.folder, originalMessage,
        () => processTurn(project, cleanText, images, floor, ref, attachmentKey, Boolean(picked)));
      // 「/plan /model opus 写实验方案」: the modifiers said in front go on the requests this sentence made
      if (slash.modifiers?.length && before) {
        const parsedMods = slashActions().parseModifiers(slash.modifiers);
        if (!parsedMods.error && parsedMods.patches.length) {
          const after = await callIn(project.folder, 'request.list', { all: true }).catch(() => []);
          const had = new Set(before);
          const created = after.map(r => r.id).filter(id => !had.has(id));
          if (res?.created?.id && !created.includes(res.created.id)) created.push(res.created.id);
          if (created.length) slashActions().applyPatches(project.folder, created, parsedMods.patches);
        }
      }
      if (slash.swarm) await markSwarm(project.folder, slash.swarm, slash.swarmNote, before, floor, res, slash.swarmScope || null)
        .catch(e => swarmSay(project.folder, '没有记下 /swarm：' + (e?.message || e)));
      if (res?.created) await offerPrep(project, cleanText, res.created).catch(() => {});
      return res;
    } finally { routing.delete(project.folder); }
  }
  // ---- 「停下」「继续」 (stop-work.js) ----
  const planningOf = (folder, request) => [...planning].filter(([k, c]) => c.folder === folder && (k === request || k.startsWith(request + '\u0000'))).map(([, c]) => c);
  function realFloor(folder, floor) { return (floor && building.floors.data.projects[folder]?.floors.find(f => f.id === floor)) || null; }   // not the placeholder ground floor
  const tellFloor = (folder, floor, text) => {
    if (realFloor(folder, floor)) { building.floors.say(folder, floor, { role: 'floor', text, request: null }); send('floors:changed', { folder }); tellPhone('requests', null); }
    else { projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text }); send('coordinator:changed', { folder }); }
  };
  const stopWork = require('./stop-work').make({
    held: heldWork, requests: folder => stillOpen(folder), floorFor: (folder, id) => floorFor(folder, id), template: (folder, id) => floorTemplate(folder, id),
    building: () => building, worker, troubles: () => troubles, ask: options => askDialog.showMessageBox(window, options), tell: tellFloor,
    keep: (folder, id, text) => projectStore.attachSupplement(folder, id, { id: require('node:crypto').randomUUID(), text }),
    planning: { of: planningOf, run: (folder, request, a) => { runOutline(request, a.kind, a.note, a.who, folder, a.decisions, a.userWords).catch(() => {}); } },   // failing is reported by the planner (troubles)
    office: { of: (folder, id) => [...requestRuns].filter(r => r.request === id), halt: (folder, id) => { for (const r of requestRuns) if (r.request === id) r.controller.abort(); } },
    goOnBuild: async (folder, request) => {
      const outline = await callIn(folder, 'outline.state', { request });
      if (!outline.approval) return true;   // only a second opinion was being asked for
      const state = await callIn(folder, 'work.state', { request });
      const scope = ({ folder, message, detail }) => askScope(folder, request, message, detail);
      if (state?.grant.active || permits.covering(folder, request)) { await startWith(request, scope, folder); return true; }
      startWith(request, scope, folder).catch(error => tellFloor(folder, null, '没能接着做：' + error.message));
      return false;
    },
    changed: folder => { send('floors:changed', { folder }); send('coordinator:changed', { folder }); tellPhone('work', null); },
  });
  // 停着的活为什么停、缺什么，给总管和各层的 AI 看
  // ---- 项目之间互相问 (ask-across.js) ----
  // Everything here only reads the other project. What it costs is counted for the project the person asked from.
  const across = askAcross.make({
    projects: () => settings.projects, removed: () => settings.removed.map(r => r.folder), exists: directoryExists, idOf: projectId, say: words => doing.say(words),
    profile: folder => { const p = projectStore.get(folder); return { goal: p.brief?.goal || '', recent: p.messages.filter(m => m.role === 'user').slice(-3).map(m => m.text) }; },
    facts: async (folder, question) => {
      const { requests, overview } = await projectOverview(folder);
      if (!overview) return null;
      let view = [];
      try { view = projectBrief(folder, requests, false, false, false)?.floors || []; } catch { view = []; }
      const kept = building.floors.data.projects[folder]?.floors || [];
      const floors = await Promise.all(kept.map(async (f, i) => {
        const deliveries = { ...f.deliveries };
        for (const id of (f.requests || []).slice(-3)) if (!deliveries[id]) { const text = await building.published(folder, f.id, id); if (text) deliveries[id] = { text }; }
        return { id: f.id, level: view.find(v => v.id === f.id)?.level || i + 1, name: f.name, goal: f.goal, handoff: f.handoff, package: f.package, deliveries };
      }));
      return { floors,
        context: projectStore.buildRollingContext(folder, { query: question, overview, projectFiles: listProjectFilesShallow(folder), gotchas: memory.matchGotchas(folder, question, { limit: 4 }), floors: view }),
        standing: '软件查到的实情：' + await stopWork.standing(folder), stopped: await stopReasons.text(folder).catch(() => '') };
    },
    account: async (folder, question) => {
      const { requests } = await projectOverview(folder);
      return require('./neighborhood').briefAnswer([{ id: projectId(folder), folder, name: path.basename(folder), brief: projectBrief(folder, requests) }], true, question).reply;
    },
    ask: async (folder, prompt, { current, attachmentKey, read }) => {
      const opts = { tier: 'fast', preferFast: true, vision: Boolean(attachmentKey && attachments.hasImages(attachmentKey)) };
      const job = coordinatorJobFor(folder, [], opts);
      if (!job) return null;
      const got = await replyWithRelay(job, failed => coordinatorJobFor(folder, [failed], opts), async j => {
        const result = await runAI(j.provider, prompt, { folder: current, purpose: path.basename(current) + ' · 问「' + path.basename(folder) + '」的总管',
          ...chatReferenceOptions(attachmentKey, j.provider), model: j.model, ...(j.effort ? { effort: j.effort } : {}), secret: secretOf(j.provider), timeout: CHAT_MS, silence: 60000 })
          .catch(error => { coordinator.noteRefusal(j, error); throw error; });
        return read(result.tail);
      });
      return got && { value: got.value, by: providers.provider(got.job.provider).name };
    },
  });
  // The answer (or the question which project is meant) goes into this project's conversation. said: the person's words are already in it.
  async function acrossTurn(project, text, ask, { said = false, attachmentKey = null, tuned = [], answered = () => {} } = {}) {
    const got = await across.turn(project.folder, { attachmentKey, ...ask });
    if (doing.signal()?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true });
    if (!said) projectStore.appendMessage(project.folder, { role: 'user', text, attachmentKey });
    const words = got.choice ? { text: got.text, body: got.body, choice: got.choice } : spoken('', { reply: got.text, known: got.text });
    const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', ...words, ...(got.across ? { across: got.across } : {}), ...(tuned.length ? { tuningApplied: tuned } : {}) });
    answered();
    calmNotify(project.folder, 'coordinator_reply', '项目总管回复了你', reply.text.slice(0, 90));
    send('coordinator:changed', { folder: project.folder });
    return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
  }
  const stopReasons = require('./stop-reasons').make({
    requests: async folder => openForRouting(folder, await callIn(folder, 'request.list', { all: true })), live: stopWork.live, held: id => heldWork.has(id),
    floorOf: (folder, id) => { const at = floorFor(folder, id); return realFloor(folder, at) || { id: at, name: '', template: 'build' }; },
    documentOf: id => building.documents.peek(id), researchOf: id => building.research.peek(id), troubleOf: id => troubles?.of(id) || null,
    ticketsOf: (folder, id) => building.tickets.all(folder).filter(t => t.source === id),
    workOf: (folder, request) => callIn(folder, 'work.state', { request }),
    reachOf: require('./machine-reach').make({ list: () => building.machineStore.list(), exec: (...a) => building.machineRunner.exec(...a), sshArgs: require('./machine').sshArgs, wordsOf: require('./machine').sshWords }),
    clean: text => require('./redaction').scrubText(require('./stop-reasons').hidePaths(text))?.text || '',
  });
  // 并行过程卡上的「停下」「接着做」：和说一句是同一件事
  const oneRequest = async (request, act, folder = projectInfo()?.folder) => {
    if (!folder) throw new Error('请先选择一个项目文件夹');
    if (!(await stillOpen(folder)).some(r => r.id === request)) throw new Error('这件事已经不在做了');
    return act(folder, { request });
  };
  handle('work:halt', request => oneRequest(request, (folder, where) => stopWork.stop(folder, where)));
  handle('work:go-on', (request, folder = null) => {   // folder: from the island, for a project that is not the open one
    if (folder !== null && !knownFolder(folder)) throw new Error('refused');
    return oneRequest(request, (at, where) => stopWork.resume(at, where), folder ?? undefined);
  });
  Object.assign(phoneActions, {   // the same card in the phone's chat
    haltRequest: (request, folder) => oneRequest(request, (at, where) => stopWork.stop(at, where), folder),
    goOnRequest: (request, folder) => oneRequest(request, (at, where) => stopWork.resume(at, where), folder),
    dropLane: (request, lane, folder) => building.dropLane(folder, request, lane),
  });
  // The 停下 button of a request, here and on the phone: the same stop as saying it, for that request only
  async function stopPressed(request, folder) {
    if (!folder) throw new Error('请先选择一个项目文件夹');
    return stopWork.stop(folder, { request });
  }
  // what was said and what the app did about it, in the floor's conversation or the 总管's
  async function stopReply(project, said, floor, text) {
    const folder = project.folder, f = realFloor(folder, floor);
    if (f) {
      building.floors.say(folder, floor, { role: 'user', text: said });
      const floorReply = building.floors.say(folder, floor, { role: 'floor', text, request: null });
      send('floors:changed', { folder }); tellPhone('requests', null);
      return { created: null, hub: await projectHubView(folder), reply: null, floorReply, state: appState() };
    }
    projectStore.appendMessage(folder, { role: 'user', text: said });
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text });
    send('coordinator:changed', { folder });
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: null };
  }
  async function hearStop(project, said, floor) {
    const folder = project.folder, at = realFloor(folder, floor)?.template;
    if (at === 'ops') return null;   // a routine floor has its own 暂停 / 恢复
    const heard = stopWords.hear(said) || (stopWords.onlyStop(said) ? { do: 'stop', kind: stopWords.kindIn(said) } : null);
    if (!heard) {
      // 「恢复调研……同意按新角度继续」: the kind of floor it names is the one it is for, whichever box it was typed in
      const on = stopWords.goesOn(said);
      if (!on) return null;
      const res = await stopWork.resume(folder, { floor: on.kind && at !== on.kind ? null : floor, kind: on.kind, angle: on.angle, note: said });
      return res.did ? stopReply(project, said, floor, res.text) : null;
    }
    if (heard.after && !heldWork.list(folder).length) return null;
    const where = { floor, kind: floor ? null : heard.kind, training: heard.training };
    if (heard.do === 'resume') {
      const res = await stopWork.resume(folder, where);
      return res.did ? stopReply(project, said, floor, res.text) : null;   // nothing was stopped: 「继续」 is about something else
    }
    doing.say('正在停下');
    return stopReply(project, said, floor, (await stopWork.stop(folder, where)).text);
  }
  // What the AI answering decided about stopping, done by the app; and an answer that only says it stopped is never left standing.
  // why: stop-reasons.js 的那一段，有停着的活才有。问的是「为什么停了」时，AI 照它答的话留着，不换成一句「现在没有活在跑」。
  async function stopDecision(folder, said, decision, floor, open, why = '') {
    if (!decision || decision.stopped) return decision;
    const target = open.some(r => r.id === decision.targetRequestId) ? decision.targetRequestId : null, where = { floor, request: target };
    const done = text => ({ ...decision, action: 'answer', reply: text, choice: null, stopped: true });
    if (decision.action === 'stop' && stopWords.mentionsStop(said) && !stopWords.asksStopped(said)) return done((await stopWork.stop(folder, where)).text);
    if (decision.action === 'resume' && /继续|恢复|接着|重新|开始|go on|resume/i.test(said)) return done((await stopWork.resume(folder, { ...where, angle: stopWords.goesOn(said)?.angle, note: stopWords.hear(said) ? null : said })).text);
    const asks = coordinator.mayBeAsking(said) && !stopWords.asksStopped(said) && !coordinator.isPoliteRequest(said);   // 「停了吗」 is told what is so, below
    // 「你想办法解决吧」: no word for going on in it, and the AI that read why it stopped decided to
    if (decision.action === 'resume' && why && target && !asks && !heldWork.has(target)) return done((await stopWork.resume(folder, where)).text);
    if (why && asks && decision.reply && ['answer', 'stop', 'resume'].includes(decision.action) && !(await stopWork.going(folder, floor)))
      return { ...decision, action: 'answer', stopped: true, ...(decision.action === 'resume' ? { reply: decision.reply + '\n（还没有接着做。要我动手，说一声「继续」。）' } : {}) };
    if (['stop', 'resume'].includes(decision.action)) return done(await stopWork.standing(folder, floor));   // a question, not an order
    if (decision.action === 'route_existing' && stopWords.mentionsStop(said) && !stopWords.asksStopped(said) && stopWords.onlyStop(decision.instruction)) return done((await stopWork.stop(folder, where)).text);   // 「用户要求暂停」 is not something to add to it
    if (decision.action !== 'answer' || !stopWords.mentionsStop(said) || !stopWords.claimsStopped(decision.reply)) return decision;
    if (stopWords.asksStopped(said) || coordinator.isQuestion(said)) return done(await stopWork.standing(folder, floor));
    const res = await stopWork.stop(folder, where);
    if (res.did) return done(res.text);
    return decision;
  }
  let slashActs = null;
  const slashActions = () => slashActs || (slashActs = require('./slash-actions').make({
    projectStore, send, hubView: folder => projectHubView(folder), appState, callIn, openForRouting,
    floorFor: (folder, id) => floorFor(folder, id), building, worker, submitRequest, processTurn: (...a) => processTurn(...a),
    tunings: tuningStore, available: () => settings.available || [], runAI, secretOf,
    settings, habitStore, usage, liveQuota, swarmStore, prState, modelChoices,
    openArtifact: file => shell.openPath(file),
    stopWork, goAhead,
    snoozeTurn: (...a) => snoozeTurn(...a),
    // 预计交付: the same estimate as the project bar (projects:list)
    etaOf: async folder => {
      const raw = await phoneActions.listProjects({ allRooms: true });
      const mine = raw.find(p => p.folder === folder);
      return mine && !mine.archived && !mine.brief.unavailable ? deliveryEta.estimate(mine.brief.pace, deliveryEta.history(raw.map(p => p.brief.pace))) : null;
    },
  }));
  // The requests a /swarm sentence is about get N at once (swarm.js pick): the ones it made, the one it was added to, or, said to a
  // floor, that floor's only open one. One that waits on 「新开还是补充」 gets it when the answer comes (routeChoice, keyed by that
  // sentence). The assistant always says what happened (swarmSay), so /swarm is never silently lost.
  const swarmPending = new Map();   // the /swarm sentence's message id -> { n, note, at, scope }
  // kept in the project too (projectStore.setSwarmPending), so a /swarm waiting on 「新开还是补充」 survives a restart
  function rememberPendingSwarm(folder, messageId, n, note, scope = null) {
    if (!messageId) return;
    const entry = { n, note, at: Date.now(), scope };
    swarmPending.set(messageId, entry);
    try { projectStore?.setSwarmPending?.(folder, messageId, entry); } catch { /* best-effort */ }
  }
  function swarmSay(folder, text) {
    const said = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'swarm', text });
    send('coordinator:changed', { folder });
    return said;
  }
  async function swarmMark(folder, ids, n, note, why = null, scope = null, { part = null, heard = false } = {}) {
    for (const id of new Set(ids)) { swarmStore.set(id, n, Date.now(), scope); noteQuotaStart(id); }   // 额度消耗从这里算起 (swarmUsageOf)
    if (ids.length) {
      if (worker) worker.wake();
      send('floors:changed', { folder, request: ids[0] });
    }
    const all = ids.length ? await callIn(folder, 'request.list', { all: true }).catch(() => []) : [];
    // (9th CartPole run) cut at a clause end, never inside a quote
    const titles = ids.map(id => require('./text-cut').clause(String(all.find(r => r.id === id)?.text || '这件事').split('\n')[0], 30));
    const kinds = ids.map(id => floorTemplate(folder, id));
    // 「第三章分头写」: that chapter (by its real title when the outline has it) is split finer (swarm-tree.js), on top of N at once
    const finer = part && ids.length === 1 ? swarmPartTitle(folder, ids[0], part) : null;
    if (finer) swarmStore.split(ids[0], finer, 'more');
    const said = swarmSay(folder, swarmPlan.words({ titles, n, note, cap: projectStore.get(folder).pacing.maxParallel, why, scope, floors: kinds, part: finer, heard }));
    for (const id of ids) tellPhone('requests', id);
    return said;
  }
  async function markSwarm(folder, n, note, before, floor, res, scope = null) {
    const all = await callIn(folder, 'request.list', { all: true });
    // what existed before the sentence could not be read: only the request the turn says it made (never every request of the project)
    const had = before ? new Set(before) : null;
    const created = had ? [...new Set([...all.map(r => r.id), ...(res?.created?.id ? [res.created.id] : [])])].filter(id => !had.has(id))
      : res?.created?.id ? [res.created.id] : [];
    if (!created.length && res?.reply?.kind === 'propose' && res.reply.id) {
      rememberPendingSwarm(folder, res.reply.id, n, note, scope);
      if (res && typeof res === 'object') res.swarm = { n, pending: true, requests: 0 };
      return;
    }
    const floorOpen = floor ? openForRouting(folder, all).filter(r => floorFor(folder, r.id) === floor).map(r => r.id) : null;
    const plan = swarmPlan.pick({ created, reply: res?.reply, floorOpen });
    if (plan.pending) { rememberPendingSwarm(folder, plan.pending, n, note, scope); return; }
    await swarmMark(folder, plan.ids, n, note, plan.why, scope);
    if (res && typeof res === 'object') res.swarm = { n, requests: plan.ids.length };
  }
  // 「第3章」→ the chapter's own title in this request's paper outline (so the split finds it), else the words as said
  function swarmPartTitle(folder, id, part) {
    const ch = swarmIntent.partIn(part);
    const titles = ch?.kind === 'chapter' ? building.documents?.get?.(id)?.paper?.chapters : null;
    const title = Array.isArray(titles) && typeof titles[ch.index] === 'string' ? titles[ch.index].trim() : '';
    return (title || String(part)).slice(0, 40);
  }
  // The open requests as the plain-words swarm sees them (swarm-intent.js prompt / target), numbered in this order.
  async function swarmOpen(folder) {
    const all = await callIn(folder, 'request.list', { all: true });
    return openForRouting(folder, all).slice(-12).reverse().map(r => {
      let f = null;
      try { f = building.floors.floorOf(folder, r.id); } catch { /* not on a floor */ }
      return { id: r.id, title: String(r.text || r.id).split('\n')[0].replace(/\s+/g, ' ').trim(), template: f?.template || 'build',
        floorId: floorFor(folder, r.id), floor: f && !f.virtual ? (f.level ? f.level + 'F ' : '') + f.name : '', swarm: swarmStore.get(r.id) };
    });
  }
  // 跟总管直接说要分头做（2026-12-18 用户：「我直接给项目总管说哪一步要用蜂群可以实现吗」）。Only a sentence with swarm words
  // (swarm-intent.js gate) is looked at: the assistant's light AI says what it means, the keywords guess when no AI answers.
  // → null (an ordinary sentence), { result } (done here: on, off, or a card), or { slash } (a new piece of work said with it:
  // the usual turn makes it, and /swarm's own path gives it N at once).
  async function hearSwarm(project, text, floor) {
    const said = String(text || '').trim();
    if (!swarmIntent.gate(said) || coordinator.parseTuning(said).pureCommand) return null;
    const folder = project.folder;
    if (routing.has(folder)) throw new Error('正在理解上一句话，请稍等几秒');
    routing.add(folder);
    try {
      const open = await swarmOpen(folder).catch(() => []);
      doing.say('正在听是不是要分头做');
      let heard;
      try {
        const answer = await quickAnswer(swarmIntent.prompt(said, { requests: open, here: floor }),
          { folder, purpose: project.name + ' · 听是不是要分头做', fallback: coordinatorJobFor(folder), timeout: 30000 });
        heard = answer === null ? undefined : swarmIntent.parseAnswer(answer, open.length, said);
      } catch (error) {
        if (error?.aborted || doing.signal()?.aborted) throw error;
        heard = undefined;
      }
      if (heard === undefined) heard = swarmIntent.fallback(said);
      if (!heard) return null;
      if (heard.do === 'off') {
        const named = heard.request && open[heard.request - 1] ? open[heard.request - 1].title : heard.which;
        return { result: await swarmOff(project, said, floor, named || '') };
      }
      if (heard.task) return { slash: { text: said, swarm: heard.n || slashCommands.SWARM_DEFAULT, panel: null, command: 'swarm', action: null,
        ...(heard.note ? { swarmNote: heard.note } : {}), ...(heard.scope ? { swarmScope: heard.scope } : {}) } };
      return { result: await swarmHeardOn(project, said, floor, heard, open) };
    } finally { routing.delete(folder); }
  }
  async function swarmHeardOn(project, said, floor, heard, open) {
    const folder = project.folder;
    const last = projectStore.get(folder).messages.filter(m => m.role === 'coordinator' && m.kind !== 'note').at(-1);
    const t = swarmIntent.target(heard, open, { here: floor, card: swarmIntent.cardOf(last) });
    projectStore.appendMessage(folder, { role: 'user', text: said });
    let reply, on = false;
    if (t.why) reply = swarmSay(folder, t.why);
    else if (t.ask || !heard.n) {
      const c = swarmIntent.choices(heard, { ...t, title: open.find(r => r.id === t.id)?.title }, { cap: projectStore.get(folder).pacing.maxParallel, here: Boolean(floor) });
      reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'swarm', text: c.text, action: c.action });
      send('coordinator:changed', { folder });
    } else {
      if (t.card) projectStore.markAction(folder, t.card, '按你后来说的，分 ' + heard.n + ' 路');
      reply = await swarmMark(folder, [t.id], heard.n, heard.note, null, t.scope || null, { part: t.part, heard: true });
      on = true;
    }
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: reply?.action || null,
      ...(on ? { swarm: { n: heard.n, requests: 1 } } : {}) };
  }
  const floorTemplate = (folder, id) => { try { return building.floors.floorOf(folder, id)?.template || 'build'; } catch { return 'build'; } };
  // 「/swarm 3 分章」 with nothing to do written: the newest open request on this floor (or in the project), as /model does.
  async function swarmOnHand(project, said, floor, slash) {
    const folder = project.folder;
    const open = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
    const r = open.find(x => !floor || floorFor(folder, x.id) === floor) || null;
    projectStore.appendMessage(folder, { role: 'user', text: said });
    if (r && slash.modifiers?.length) {   // 「/model opus /swarm 3」: the modifiers go on the same request
      const parsedMods = slashActions().parseModifiers(slash.modifiers);
      if (!parsedMods.error) slashActions().applyPatches(folder, [r.id], parsedMods.patches);
    }
    const reply = r ? await swarmMark(folder, [r.id], slash.swarm, slash.swarmNote, null, slash.swarmScope || null)
      : swarmSay(folder, '没有记下 /swarm：' + (floor ? '这一层' : '项目里') + '现在没有在做的需求。请用「/swarm N 要做的事」写上要做什么');
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), swarm: r ? { n: slash.swarm, requests: 1 } : null };
  }
  // 「/swarm 细分 温度」「/swarm 不细分 温度」（swarm-tree.js）: the swarms going on this floor (or in the project) hear it; the next
  // split (the next chapter, the next research round) follows it. Said where nothing swarms: say so.
  async function swarmSplitTurn(project, said, floor, split) {
    const folder = project.folder;
    const open = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
    const ids = swarmPlan.offTargets(swarmStore, open.map(r => r.id), floor ? open.filter(r => floorFor(folder, r.id) === floor).map(r => r.id) : null);
    for (const id of ids) swarmStore.split(id, split.word, split.mode);
    projectStore.appendMessage(folder, { role: 'user', text: said });
    const reply = swarmSay(folder, swarmPlan.splitWords(split, ids.length));
    for (const id of ids) send('floors:changed', { folder, request: id });
    return { created: null, hub: await projectHubView(folder), reply, state: appState() };
  }
  // 「/swarm off」: back to one thing at a time. Each request sent with /swarm is one swarm (one 实验方向 or piece of work, with its own
  // 协调者). Said to a floor: that floor's swarms; in the project's room: every one. With one swarm it stops; with several, the words
  // after off say which (a number, a name, 「全部」), and without them the assistant lists them and stops none (swarm.js offPick).
  async function swarmOff(project, said, floor, words = '') {
    const folder = project.folder;
    const open = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
    const ids = swarmPlan.offTargets(swarmStore, open.map(r => r.id), floor ? open.filter(r => floorFor(folder, r.id) === floor).map(r => r.id) : null);
    const floorName = id => { const f = building.floors.floorOf(folder, id); return f && !f.virtual ? (f.level ? f.level + 'F ' : '') + f.name : ''; };
    const swarms = ids.map(id => { const r = open.find(x => x.id === id); return { id, title: String(r?.text || id).split('\n')[0].replace(/\s+/g, ' ').trim(), floor: floor ? '' : floorName(id), n: swarmStore.get(id) }; });
    const chosen = swarmPlan.offPick(swarms, words);
    for (const id of chosen.ids) { swarmStore.forget(id); tellPhone('requests', id); }
    if (!chosen.ids.length) tellPhone('requests', null);
    send('floors:changed', { folder });
    projectStore.appendMessage(folder, { role: 'user', text: said });
    const stopped = chosen.ids.map(id => swarms.find(x => x.id === id));
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'swarm',
      text: chosen.ask || (stopped.length
        ? '好，' + (stopped.length === 1 ? '「' + stopped[0].title.slice(0, 30) + '」' : stopped.length + ' 个蜂群') + '改回一件一件做，正在同时做的那一步做完就不再分路'
          + (swarms.length > stopped.length ? '；其余 ' + (swarms.length - stopped.length) + ' 个照常分路' : '')
        : '现在没有分路同时做的事，本来就是一件一件做') });
    send('coordinator:changed', { folder });
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), swarm: { n: 0, requests: chosen.ids.length } };
  }
  // Unified direct swarm control (desktop UI / IPC swarm:set / phone /api/swarm): 0 or 'off' turns swarm off, 2..6 sets concurrency.
  async function setRequestSwarm(folder, request, n) {
    if (!folder) throw new Error('请先选择一个项目文件夹');
    if (typeof request !== 'string' || !request || request.length > 200) throw new Error('请求格式不对');
    const owns = (await phoneActions.ownsRequest(folder, request)) || Boolean(building?.floors?.floorOf(folder, request));
    if (!owns) throw new Error('这个项目里找不到这条需求');
    const off = n === 0 || n === 'off' || n === false || n === null;
    if (!off && (!Number.isInteger(n) || n < 2 || n > swarmPlan.MAX)) {
      throw new Error('并行路数请选 2 到 ' + swarmPlan.MAX + ' 路，或 0 关闭并行');
    }
    if (off) {
      swarmStore.forget(request);
    } else {
      swarmStore.set(request, n, Date.now(), swarmStore.scope(request));
      noteQuotaStart(request);
    }
    if (worker) worker.wake();
    send('floors:changed', { folder, request });
    tellPhone('requests', request);
    return { request, n: off ? 0 : n };
  }
  handle('swarm:set', async (request, n) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const level = n === 'off' || n === 0 || n === false || n === null ? 0 : Number(n);
    return setRequestSwarm(project.folder, request, level);
  });


  // 「这条先放 3 天」/「取消先放」(request-snooze.js): said to the project assistant, answered without any AI.
  async function snoozeTurn(project, cleanText, aside, floor) {
    const folder = project.folder;
    projectStore.appendMessage(folder, { role: 'user', text: cleanText });
    const all = await callIn(folder, 'request.list', { all: true });
    const open = openForRouting(folder, all).filter(r => !floor || floorFor(folder, r.id) === floor);
    const p = projectStore.get(folder);
    // 「取消先放」 with no title: the one set aside, when there is only one
    const asideNow = open.filter(r => p.snoozes.some(x => x.id === r.id));
    const target = snooze.pickTarget(aside, aside.cancel && !aside.id && !aside.title && asideNow.length ? asideNow : open, p.messages);
    let text, requestId = null;
    if (target.ask) text = target.ask;
    else {
      const r = target.request, title = snooze.shortTitle(r.text, 24);
      requestId = r.id;
      if (aside.cancel) {
        text = projectStore.unsnooze(folder, r.id) ? '好，「' + title + '」不放了，有要你处理的会照常出现在待你处理里。' : '「' + title + '」没有在先放着。';
      } else {
        const saved = projectStore.snooze(folder, r.id, { until: snooze.untilFor(aside.days), days: aside.days, title: r.text });
        const busy = (worker && worker.busy(r.id)) || [...planning.keys()].some(k => k.split('\u0000')[0] === r.id);
        text = '好，「' + title + '」先放 ' + aside.days + ' 天，' + snooze.dayLabel(saved.until) + '上午 9 点在这里和手机上提醒你。这期间它不出现在待你处理里'
          + (busy ? '；它手上的活还会做完，做完也不打扰你' : '') + '。想提前拿回来，点上面「先放着」旁边的 ×，或者说「取消先放」。';
      }
    }
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'snooze', text, ...(requestId ? { requestId } : {}) });
    send('coordinator:changed', { folder });
    tellPhone('district');
    return { hub: await projectHubView(folder), reply, created: null, state: appState() };
  }

  // What waits for the person in this project: the same entries as 待你处理 (attention.js), each turned into a card with options and
  // the recommended one (pending-cards.js).
  async function pendingOf(folder) {
    const items = await phoneActions.listRequests(folder);
    const view = districtView([{ folder, name: path.basename(folder) || folder, items, brief: projectBrief(folder, items) }], districtInputs());
    return { items, mine: view.items.filter(i => i.project === projectId(folder)) };
  }
  // `scope`: the floor the person named (「研究层在等我决定什么」) — only what waits on that floor, not the whole project.
  async function pendingCardsOf(folder, scope = null) {
    const { items, mine: all } = await pendingOf(folder);
    const mine = pendingCards.onFloor(all, scope);
    return { cards: await withWhy(folder, pendingCards.cardsFor(mine, items)), total: mine.length };
  }
  // 「路线图等你确认」 alone does not say what to look at: the card opens to what its floor has on the ledger (stop-reasons.js).
  async function withWhy(folder, cards) {
    if (!cards.some(pendingCards.wantsWhy)) return cards;
    const told = await stopReasons.told(folder).catch(() => new Map());
    return cards.map(c => (pendingCards.wantsWhy(c) && told.get(c.request) ? { ...c, detail: told.get(c.request) } : c));
  }
  // The floor these words name, if any: { floor } found, { missing } named but not in this building, {} no floor named.
  async function pendingScopeOf(folder, text, here = null) {
    const floors = await intentFloors(folder).catch(() => []);
    const mark = f => ({ floor: { id: f.id, label: f.level + ' 楼「' + f.name + '」' } });
    if (here && /这一?层|当前(?:这)?层|这层楼/.test(text)) { const f = floors.find(x => x.id === here); if (f) return mark(f); }
    const sc = floorScope(text, floors);
    return sc.asked ? (sc.floor ? mark(sc.floor) : { missing: true }) : {};
  }
  // said: the person's words are in the conversation already (the AI that was to answer could not).
  async function pendingTurn(project, cleanText, { said = false } = {}) {
    const folder = project.folder;
    if (!said) projectStore.appendMessage(folder, { role: 'user', text: cleanText });
    const scope = await pendingScopeOf(folder, cleanText);
    if (scope.missing) {
      const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text: '这栋楼里还没有你说的那一层，所以没有它在等你的事。要看整个项目的，问我「有什么要我处理的」。' });
      send('coordinator:changed', { folder });
      return { hub: await projectHubView(folder), reply, created: null, state: appState() };
    }
    const { cards, total } = await pendingCardsOf(folder, scope.floor);
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'needs', needs: cards,
      text: [pendingCards.replyFor(cards, total, '', scope.floor?.label || ''), await stopReasons.plain(folder, { floor: scope.floor?.id || null }).catch(() => '')].filter(Boolean).join('\n') });
    send('coordinator:changed', { folder });
    return { hub: await projectHubView(folder), reply, created: null, state: appState() };
  }

  // 待你处理一有就发 (2026-12-04): each new entry of a project's 待你处理 is said at once as its own card in the project conversation,
  // instead of waiting to be listed with everything else when the person asks (card-push.js keeps which were already sent).
  cardPushCheck = async () => {
    if (!projectStore) return;
    for (const folder of settings.projects.filter(directoryExists)) {
      let now;
      try { now = await pendingOf(folder); } catch { continue; }   // could not read it now: nothing is forgotten
      const { items, mine } = now;
      const { cards, record } = cardPush.fresh(mine, items, projectStore.cardsPushed(folder));
      projectStore.setCardsPushed(folder, record);
      // the project card is itself a message of this conversation: it is not said a second time
      const said = await withWhy(folder, cards.filter(c => c.kind !== 'project-card'));
      if (!said.length) continue;
      for (const card of said) projectStore.appendMessage(folder, { role: 'coordinator', kind: 'needs', text: cardPush.textFor(card), needs: [card] });
      send('coordinator:changed', { folder });
    }
  };

  // 手机灵动岛 (pushward.js): each task's stage, read from the same briefs the phone gets, pushed to the PushWard app when it changes
  pushward = require('./pushward').register({ handle, settings, secrets, file: path.join(app.getPath('userData'), 'pushward.json'),
    projects: () => phoneActions.listProjects({ allRooms: true }), fetch: updateFetch });

  // ---- the project assistant doing what buttons used to do ---------------------------------------------------------------
  // Words → assistant-intents.parse → done here (adding a floor, lowering 托管), offered with a button when it cannot be taken back
  // (拆楼, raising 托管), or handed to the page (opening a floor, the experts, the take-over form) as `action.auto`.
  async function intentFloors(folder) {
    const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
    return building.floors.list(folder, ids);
  }
  async function assistantIntent(project, cleanText, here) {
    const folder = project.folder;
    const floors = await intentFloors(folder);
    const a = intents.parse(cleanText, { floors, here, hands: settings.handsOff });
    if (!a) return null;
    const name = id => { const f = floors.find(x => x.id === id); return f ? f.level + ' 楼「' + f.name + '」' : '这一层'; };
    let text = '', action = null;
    if (a.do === 'add-floor') {
      if (!a.template) {
        text = '加哪一种？我先列出来，点一个就加上；也可以直接说「加一层写作层」。';
        action = { do: 'choose', choices: Object.keys(intents.FLOOR_WORD).map(t => ({ do: 'add-floor', template: t, goal: a.goal, label: intents.FLOOR_WORD[t] })) };
      } else if (a.template === 'ops' && !a.goal) {
        text = '运营层要知道定期做什么、多久一次。说一句就行，比如「加一层运营层：每周五更新实验对比表」。';
      } else {
        const done = await assistantAct(folder, { do: 'add-floor', template: a.template, goal: a.goal });
        text = done + (a.goal ? '' : '它现在是毛坯，轮到它时再细化；想先定目标，就说「去' + intents.FLOOR_WORD[a.template] + '」跟它说。') + '不想要了说「拆掉' + intents.FLOOR_WORD[a.template] + '」。';
      }
    } else if (a.do === 'remove-floor') {
      const f = floors.find(x => x.id === a.floor);
      const can = floors.filter(intents.removable);
      if (!f) {
        text = can.length ? '拆哪一层？还没开工的有：' + can.map(x => name(x.id)).join('、') + '。' : '现在没有能拆的楼层：只有还没开工的毛坯层能拆。';
        if (can.length) action = { do: 'choose', choices: can.map(x => ({ do: 'remove-floor', floor: x.id, label: '拆掉' + x.name, confirm: true })) };
      } else if (!intents.removable(f)) {
        text = name(f.id) + (f.virtual ? '是这栋楼的底层，不能拆。' : '已经开工了，拆掉会丢掉做过的东西，所以不能拆。想停下这一层的活，可以去这一层说「先停一下」。');
      } else {
        text = '要拆掉' + name(f.id) + '吗？它还没开工，拆掉后能再加回来。点下面的按钮确认。';
        action = { do: 'remove-floor', floor: f.id, label: '拆掉' + f.name, confirm: true };
      }
    } else if (a.do === 'hands') {
      const now = settings.handsOff || 'watch';
      if (now === a.level) text = '现在就是「' + intents.HANDS_NAME[now] + '」，不用改。';
      else if (intents.raises(now, a.level)) {
        text = '改成「' + intents.HANDS_NAME[a.level] + '」后，' + (a.level === 'full' ? '打磨好的大纲在 7 天授权内会直接开工，' : 'AI 会自己打磨大纲、自己验收，做完停一次给你看，') + '删文件、花钱、碰密钥这些仍然每次问你。点下面的按钮确认。';
        action = { do: 'hands', level: a.level, label: '改成「' + intents.HANDS_NAME[a.level] + '」', confirm: true };
      } else text = await assistantAct(folder, { do: 'hands', level: a.level });
    } else {
      const words = {
        floor: a.floor ? '好，接下来你说的话直接交给' + name(a.floor) + '。说「回到项目助手」就回来。' : '回来了，接下来跟项目助手说。',
        building: a.show ? '白板打开了，每一层做到哪、谁在做都在上面。' : '白板收起来了。',
        inventory: '我先把项目里已有的进度盘点一遍，结果在下面，你看对不对。',
        experts: '专家席打开了：可以看谁在席、调整或请新专家。',
        office: a.floor ? '白板打开了，' + name(a.floor) + '每一步是谁在做都画着。' : '哪一层的办公室？说「看看研究层办公室」。',
        topic: '研究课题会一键盖调研、研究、写作三层，确认后从调研开工。' + (a.goal ? '' : '先说一句课题目标。'),
        'export-brief': '正在导出研究进展页。',
        settings: '设置打开了：派活和花钱、笔记和论文、手机、浏览器都在里面。',
        helpers: '这是连接各家 AI 的地方。',
        team: '团队展开了：谁在哪一层做什么都在上面。',
        replay: '长卷铺开了：拖着看，或者点播放从头走一遍，右上角能存成长图和视频。',
      };
      if (a.do === 'office' && !a.floor) text = words.office;
      else { text = words[a.do]; action = { ...a, auto: true }; }
    }
    projectStore.appendMessage(folder, { role: 'user', text: cleanText });
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text, ...(action ? { action } : {}) });
    send('coordinator:changed', { folder });
    return { hub: await projectHubView(folder), reply, created: null, state: appState(), action: reply?.action || null };
  }
  // The yes behind an offer button (and the steps that need none). Says in words what was done.
  async function assistantAct(folder, a) {
    if (a.do === 'add-floor') {
      await building.takeover.preview(folder, true).catch(() => {});
      const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
      const [made] = building.floors.add(folder, [{ template: a.template, goal: a.goal || '' }], { requestIds: ids });
      send('floors:changed', { folder });
      const f = building.floors.list(folder, ids).find(x => x.id === made);
      return '加好了：' + (f ? f.level + ' 楼「' + f.name + '」' : intents.FLOOR_WORD[a.template]) + '。';
    }
    if (a.do === 'remove-floor') {
      const f = (await intentFloors(folder)).find(x => x.id === a.floor);
      if (!intents.removable(f)) throw new Error('这一层已经开工或不在了，不能拆');
      building.floors.remove(folder, f.id);
      send('floors:changed', { folder });
      return '已拆掉「' + f.name + '」。';
    }
    if (a.do === 'hands') {
      if (!HANDS_OFF.includes(a.level)) throw new Error('refused');
      settings.setHandsOff(a.level);
      tellPhone('settings', null);
      return '已改成「' + intents.HANDS_NAME[a.level] + '」。删文件、花钱、碰密钥这些哪一档都会先问你。';
    }
    // a swarm card (swarm-intent.js choices): that request, N at once, from now on, as /swarm would
    if (a.do === 'swarm') {
      if (!Number.isInteger(a.n) || a.n < 2 || a.n > swarmPlan.MAX) throw new Error('refused');
      const open = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
      if (!open.some(r => r.id === a.request)) throw new Error('这件事已经做完或不在了，蜂群没开');
      await swarmMark(folder, [a.request], a.n, null, null, a.scope || null, { part: a.part || null, heard: true });
      return '分 ' + a.n + ' 路同时做';
    }
    throw new Error('refused');
  }
  // The first request of a project brings one card with every choice the start needs, guessed and filled in (assistant-intents.prepFor).
  async function offerPrep(project, cleanText, created = null) {
    const folder = project.folder;
    const earlier = projectStore.get(folder).messages.filter(m => m.prep);
    const all = await callIn(folder, 'request.list', { all: true }).catch(() => []);
    const floorsNow = await intentFloors(folder);
    // the project's first request; or a research ask in a building with no 写作层 that was never asked whether it ends in a paper
    const research = created?.place?.template === 'research' && !floorsNow.some(f => f.template === 'writing') && !earlier.some(m => m.prep.paper);
    if (!research && (earlier.length || all.length > 1)) return;
    const link = await github.detect(folder).catch(() => null);
    const prep = intents.prepFor(cleanText, { floors: floorsNow, hands: settings.handsOff, dispatch: settings.dispatchMode,
      budget: budget.view().limit, githubLinked: Boolean(link) });
    projectStore.appendMessage(folder, { role: 'coordinator', kind: 'prep', prep,
      text: (prep.paper ? '这是一项研究。做完以后要不要写成论文？要的话我加一层写作层，用研究层的实验证据按章节写。' : '')
        + '开工前，这几件事一次选好就不再零散地问你。我按你说的先猜好了，不对的改一下再点「就这样」。' });
    send('coordinator:changed', { folder });
  }
  handle('assistant:prep', async (messageId, pick) => {
    const project = projectInfo();
    if (!project || typeof messageId !== 'string' || !pick || typeof pick !== 'object') throw new Error('refused');
    const folder = project.folder;
    const msg = projectStore.get(folder).messages.find(m => m.id === messageId && m.prep);
    if (!msg || msg.prep.done) throw new Error('这张卡已经选过了');
    const offered = new Set(msg.prep.floors.map(f => f.template));
    const floorsWanted = (Array.isArray(pick.floors) ? pick.floors : []).filter(t => offered.has(t));
    const done = [];
    if (HANDS_OFF.includes(pick.hands) && pick.hands !== settings.handsOff) { settings.setHandsOff(pick.hands); tellPhone('settings', null); done.push('托管：' + intents.HANDS_NAME[pick.hands]); }
    if (['save', 'balanced', 'quality'].includes(pick.dispatch) && pick.dispatch !== settings.dispatchMode) { settings.setDispatchMode(pick.dispatch); done.push('派活：' + { save: '省钱', balanced: '均衡', quality: '质量优先' }[pick.dispatch]); }
    if (pick.budget === null || (Number.isFinite(pick.budget) && pick.budget >= 0)) {
      if (pick.budget !== budget.view().limit) { budget.setLimit(pick.budget); done.push(pick.budget === null ? '不设花钱上限' : '每月最多花 ' + pick.budget + ' 元'); }
    }
    if (floorsWanted.length) {
      await building.takeover.preview(folder, true).catch(() => {});
      const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
      const made = building.floors.add(folder, floorsWanted.map(t => ({ template: t, goal: '' })), { requestIds: ids });
      // a 调研层 goes under the research it feeds (调研层 → 研究层 → 写作层), even when the research floor is already at work
      const p = building.floors.data.projects[folder], survey = p?.floors.find(f => made.includes(f.id) && f.template === 'survey');
      const research = survey && p.floors.findIndex(f => f.template === 'research');
      if (survey && research >= 0 && p.floors.indexOf(survey) > research) {
        p.floors.splice(p.floors.indexOf(survey), 1);
        p.floors.splice(research, 0, survey);
        building.floors.save();
      }
      send('floors:changed', { folder });
      done.push('加了' + floorsWanted.map(t => intents.FLOOR_WORD[t]).join('、'));
    }
    if (msg.prep.paper) {
      const format = intents.PAPER_FORMATS.includes(pick.paper) ? pick.paper : 'none';
      if (format === 'none') done.push('先不写论文，以后想写就说「加一层写作层」');
      else {
        await building.takeover.preview(folder, true).catch(() => {});
        const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
        const [made] = building.floors.add(folder, [{ template: 'writing', goal: '把研究结果写成论文' }], { requestIds: ids });
        building.floors.floor(folder, made).paper = require('./paper').options({ format });
        building.floors.save();
        send('floors:changed', { folder });
        done.push('加了写作层：研究做完后，按章节写成论文，每句话都对上研究层的实验证据');
      }
    }
    if (pick.github === true && msg.prep.github === false) {
      const made = await github.publish(folder, { name: require('./github').repoName(path.basename(folder)), readme: '# ' + project.name + '\n\n由 Super Agent 放到 GitHub 上。\n' });
      settings.setGithubRepo(true);
      done.push('建好了私有仓库' + (made?.left?.length ? '（' + made.left.length + ' 个像密钥的文件留在电脑上）' : ''));
    }
    const words = done.length ? '准备好了：' + done.join('；') + '。' : '准备好了，都按原来的设置。';
    projectStore.markPrep(folder, messageId, words);
    send('coordinator:changed', { folder });
    return { done: words, state: appState() };
  });
  handle('assistant:act', async (messageId, pick = null) => {
    const project = projectInfo();
    if (!project || typeof messageId !== 'string') throw new Error('refused');
    const msg = projectStore.get(project.folder).messages.find(m => m.id === messageId && m.action);
    if (!msg || msg.action.done) throw new Error('这一步已经办过了');
    const a = msg.action.do === 'choose' ? msg.action.choices?.[Number(pick)] : msg.action;
    if (!a || !['add-floor', 'remove-floor', 'hands', 'swarm'].includes(a.do)) throw new Error('refused');
    const done = await assistantAct(project.folder, a);
    projectStore.markAction(project.folder, messageId, done);
    send('coordinator:changed', { folder: project.folder });
    return { done, state: appState() };
  });

  async function processTurn(project, cleanText, images, floor, ref, attachmentKey, picked = false) {
    // another project is named: no shortcut answers for it before someone has read the sentence (ask-across.js)
    const elsewhere = picked ? [] : across.names(project.folder, cleanText);
    let waiting = null;   // { cards, total }: the person asks what waits for them, and the AI answers with these cards under it
    // 停 pressed: a step that swallowed the stopped run's error (a quick judgment, a guess by keywords) must not act on its own
    const stopIfAsked = () => { if (doing.signal()?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true }); };
    doing.say('正在理解你的意思');
    projectStore.upgrade(project.folder);
    // What used to be buttons on the project page is said to the assistant now (2026-12-02, the user cut ~80% of the buttons).
    if (!images?.length || /^研究课题[:：]/.test(String(cleanText || '').trim())) {
      const acted = await assistantIntent(project, cleanText, floor);
      if (acted) return acted;
      stopIfAsked();
    }
    if (!images?.length) {
      const aside = snooze.parse(cleanText);
      if (aside) return snoozeTurn(project, cleanText, aside, floor);
      // 「有什么要我处理的？」: the 待你处理 of this project, one card each with a recommendation, no AI needed (pending-cards.js)
      // Something has stopped there: the cards alone cannot say what it waits for, so the 总管 is asked, shown the ledger, and they hang under its answer.
      if (!floor && !elsewhere.length && pendingCards.isPendingAsk(cleanText)) {
        const at = await pendingScopeOf(project.folder, cleanText);
        if (at.missing || ideas.pending(projectId(project.folder)) || !(await stopReasons.text(project.folder, { floor: at.floor?.id || null }).catch(() => ''))) return pendingTurn(project, cleanText);
        waiting = await pendingCardsOf(project.folder, at.floor || null);
      }
      // 「你好」「谢谢」「好的」: answered at once, no AI (coordinator.smallTalk; an 「好的」 to a question still goes to the AI)
      const lastSaid = projectStore.get(project.folder).messages.filter(m => m.role === 'coordinator' && m.kind !== 'note').at(-1);
      // 总管上一句问过「要我记住这条吗」，回一句「好」「记住吧」就记下，和按「记住」一样（2026-12-11）
      if (!floor && lastSaid?.memoryOffer && !lastSaid.memoryKept && coordinator.yesToRemember(cleanText)) {
        projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
        const kept = projectStore.keepOffer(project.folder, lastSaid.id);
        const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', text: '记下了：' + kept + '。以后都按这个来。' });
        send('coordinator:changed', { folder: project.folder });
        return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
      }
      const small = floor || ideas.pending(projectId(project.folder)) ? null : coordinator.smallTalk(cleanText, lastSaid);
      if (small) {
        projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
        const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', text: small });
        send('coordinator:changed', { folder: project.folder });
        return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
      }
    }
    // 「放到 GitHub 上」 is said to the project assistant, not a button on the page (user, 2026-12-01). Creating the repository is
    // still the user's own yes: the reply carries the button that does it (github:publish), with the name it will use.
    if (!images?.length && coordinator.githubAsk(cleanText)) {
      projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const link = await github.detect(project.folder).catch(() => null);
      const name = require('./github').repoName(path.basename(project.folder));
      const me = await github.view().catch(() => ({ login: null }));
      const reply = projectStore.appendMessage(project.folder, link
        ? { role: 'coordinator', kind: 'answer', text: '这个项目已经在 GitHub 上了：' + link.owner + '/' + link.repo + '。做好的改动会开成合并请求，你点「合并」才放进去。' }
        : { role: 'coordinator', kind: 'github-offer', githubOffer: { name },
          text: '可以。我会在你的 GitHub 上建一个私有仓库「' + (me.login ? me.login + '/' : '') + name + '」，把这个项目放上去'
            + (me.login ? '' : '（要先登录 GitHub）') + '；像密钥的文件会留在电脑上不上传。在电脑上点下面的按钮确认就开始。' });
      send('coordinator:changed', { folder: project.folder });
      return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
    }
    if (!attachmentKey && projectStore.projects[project.folder]?.professional.pending && /^(?:不要|不用|不开|先不|打开|开启)(?:专业模式)?[。！!\s]*$/.test(cleanText)) {
      const enabled = /^打|^开/.test(cleanText);
      projectStore.setProfessional(project.folder, enabled);
      projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', text: enabled ? '这个项目已打开专业模式。' : '这个项目保持原来的方式。' });
      send('coordinator:changed', { folder: project.folder });
      return { reply };
    }
    const lastTaste = building.experts.data.lastTaste?.[require('./experts').hash(project.folder)];
    if (!attachmentKey && lastTaste && expertTastes.KEEP_LAST.test(cleanText)) {
      await rememberFeedback(project.folder, lastTaste.request, cleanText);
      projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', text: '记住了，这个项目以后也按这个口味做。' });
      send('coordinator:changed', { folder: project.folder });
      return { reply };
    }
    const targetFloor=floor && building.floors.data.projects[project.folder]?.floors.find(f=>f.id===floor);
    if(targetFloor?.template==='research'){
      const add=cleanText.match(/^(?:请|帮我)?(?:再加|新加|新增|增加)(?:一[个间])?\s*[「“]?([^「」“”\n]{1,24}?)[」”]?(?:的)?(?:研究)?方向[。！!]?$/);
      if(add){
        const original=projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const direction=require('./research-rooms').words(add[1],12);
        const created=await submitRequest(project.folder,cleanText,images,floor,cleanText,original.id);
        (targetFloor.roomMeta??={})[created.id]={...targetFloor.roomMeta?.[created.id],direction,shared:targetFloor.roomMeta?.[created.id]?.shared || [],affects:targetFloor.roomMeta?.[created.id]?.affects || []};
        building.floors.save();const reply=projectStore.appendMessage(project.folder,{role:'coordinator',text:'已经加了「'+direction+'」办公室。'});
        send('coordinator:changed',{folder:project.folder});return {created,reply};
      }
    }
    if(!attachmentKey && targetFloor?.template==='research' && /一起|联合|共同/.test(cleanText) && /方案|实验|计划/.test(cleanText)){
      const ids=targetFloor.requests.filter(id=>targetFloor.roomMeta?.[id]?.direction && cleanText.includes(targetFloor.roomMeta[id].direction));
      if(ids.length>=2){
        await building.offices.propose(project.folder,targetFloor,ids,cleanText);
        projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const reply=projectStore.appendMessage(project.folder,{role:'coordinator',text:'联合方案已放到公告栏，等你确认后再训练。'});
        send('coordinator:changed',{folder:project.folder});return {reply};
      }
    }
    offerProfessional(project.folder, floor, cleanText);
    const withImages = Array.isArray(images) && images.length > 0;
    const quickTuning = attachmentKey ? { pureCommand: false, patch: {}, rules: [], memoryDecisions: [], descriptions: [] } : coordinator.parseTuning(cleanText);
    const intake = !floor && ideas.pending(projectId(project.folder));
    if (intake && elsewhere.length && !withImages && coordinator.mayBeAsking(cleanText)) {   // the project card's own AI cannot ask over there
      const heard = askAcross.parseRecognised(await quickAnswer(askAcross.recognisePrompt(across.others(project.folder), cleanText),
        { folder: project.folder, purpose: project.name + ' · 听是不是在问别的项目', fallback: coordinatorJobFor(project.folder) }).catch(error => { if (error?.aborted) throw error; return null; }));
      stopIfAsked();
      if (heard) return acrossTurn(project, cleanText, { ids: heard.ids, all: heard.all, question: heard.question || cleanText }, { attachmentKey });
    }
    if (intake && !quickTuning.pureCommand && !coordinator.statusQueryScope(cleanText)) {
      const selected=ref?.id ? ideas.card(ref.id,intake.scope,ref.version) : intake;
      const history = projectStore.get(project.folder).messages.filter(m => ['user','coordinator'].includes(m.role))
        .slice(-30).map(m => ({role:m.role === 'user' ? 'me' : 'ai',text:m.text}));
      const result=await ideas.turn({text:cleanText,scope:intake.scope,ref:{id:selected.id,version:selected.version},attachmentKey,history});
      if (result) {
        // A card update logs both sides through projectCard. A plain answer (chat, a new topic, a remembered habit)
        // has no card, so it is written here; otherwise the person's message would vanish from the conversation.
        if (!result.card) {
          projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
          if (result.reply) projectStore.appendMessage(project.folder,{role:'coordinator',kind:'answer',text:String(result.reply)});
        }
        send('coordinator:changed',{folder:project.folder});
        return {hub:await projectHubView(project.folder),reply:result,created:null,state:appState()};
      }
    }
    // With a floor picked the user talks to that floor itself, not through the project 总管 (floor-talk.js). A short setting
    // command is still the project's and is handled below without any AI.
    if (targetFloor && !quickTuning.pureCommand) return floorTurn(project, targetFloor, cleanText, withImages ? images : null, quickTuning, attachmentKey);
    if (!withImages && !waiting && !quickTuning.pureCommand && !coordinator.statusQueryScope(cleanText)) {
      const rooms = (settings.projects || []).map(folder=>({folder,name:path.basename(folder)}));
      doing.say('正在看这句话该谁来接');
      // a question that only uses such words is read by the 总管 below, and so is one about a project whose name two of them have
      const wants = handover(cleanText), twice = elsewhere.some((p,i)=>elsewhere.findIndex(x=>x.name===p.name)!==i);
      const relayed = !wants || twice || (wants === 'maybe' && coordinator.mayBeAsking(cleanText)) ? null
        : await districtInquiry(building.floors,rooms,cleanText,project.folder,building.reopen,async ({source}) => {
          if (source.folder === project.folder) return null;
          const got = await across.turn(project.folder,{ids:[projectId(source.folder)],exact:true,question:cleanText}).catch(error=>{ if (error?.aborted) throw error; return null; });
          return got?.across ? '我也当场问了一句。' + got.text : got?.text || null;
        });
      // 灵感箱只归小区总管：和项目助手说的话不存成灵感卡（2026-11-29 用户定），照常当需求、补充或问题处理
      const result = relayed ? {reply:relayed} : null;
      if (result) {
        projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const reply = projectStore.appendMessage(project.folder,{role:'coordinator',kind:result.card ? 'idea' : 'answer',text:result.reply,
          ...(result.card ? {ideaRef:{id:result.card.id,version:result.card.version}} : {})});
        send('coordinator:changed',{folder:project.folder});
        return {hub:await projectHubView(project.folder),reply,created:null,state:appState()};
      }
    }
    const before = await callIn(project.folder, 'request.list', { all: true });
    // A message typed inside a floor office is already addressed to that floor.
    const open = openForRouting(project.folder, before).filter(r => !floor || floorFor(project.folder, r.id) === floor);
    const pBefore = projectStore.get(project.folder);
    // A pinned opinion discusses an existing design. Let the usual AI decide its meaning instead of the no-AI new-ticket shortcut.
    // An option picked answers the 总管's own question: the 总管 hears it, nobody asks 「补充还是新需求」 about it.
    // A sentence that may be a question goes to the 总管 too, and so does one the quick look below takes for talk (route 'talk').
    let route = null, splitEarly = null;
    if (!picked && !waiting && !elsewhere.length && !require('./design-chat').feedback(project.folder) && ((withImages && !coordinator.mayBeAsking(cleanText)) || (!pBefore.pacing.proposeFirst && coordinator.explicitTaskRoute(cleanText, open, quickTuning)))) {
      doing.say('正在判断这是补充还是新需求');
      // When the AI has to say whether this adds to an open request, how many things the sentence holds is asked at the same time
      // (two short runs side by side, not one after the other); its answer is only used if the sentence turns out to be new.
      route = await coordinator.routeRequest(cleanText, open, pBefore.messages, async prompt => {
        if (!withImages && !floor) splitEarly = splitWords(project.folder, cleanText);
        const fallback = coordinatorJobFor(project.folder, [], { tier: 'fast', preferFast: true });
        const answer = await quickAnswer(prompt, { folder: project.folder, purpose: project.name + ' · 判断补充还是新需求', fallback });
        return answer === null ? 'unsure' : answer;
      }, id => floorTemplate(project.folder, id));
      stopIfAsked();
    }
    if (route && route.choice !== 'talk') {
      if (route.choice === 'new') {
        // 一句话里可能有几件事、各属不同的层（request-split.js）：先让轻量 AI 看一眼。几件事就出勾选卡片，一件事照旧直接建，
        // 放到 AI 说的那类层；AI 不在或读不出来，按关键词放（和以前一样）。
        const split = withImages || floor ? null : await (splitEarly || splitWords(project.folder, cleanText));
        stopIfAsked();
        if (split && split.length >= 2) {
          const ask = requestSplit.proposal(split);
          projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
          const reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'propose', text: ask.reply, suggestions: ask.suggestions });
          send('coordinator:changed', { folder: project.folder });
          return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
        }
        const item = await submitRequest(project.folder, cleanText, withImages ? images : null, floor, cleanText, null, 'auto', split?.[0]?.floor || null);
        send('coordinator:changed', { folder: project.folder });
        return { created: item, hub: await projectHubView(project.folder), reply: null, state: appState() };
      }
      const source = projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const target = open.find(r => r.id === route.request);
      let reply;
      // 只凭「接着改」这类字眼猜成补充的，先看是否超出那条需求；超出就另开，不塞进去（request-scope.js）
      if (route.choice === 'add' && route.by === 'followup' && !withImages
          && await outsideRequest(project.folder, target.id, cleanText, target.text).catch(() => false)) {
        const off = await spinOff(project.folder, target.id, target.text, cleanText);
        return { created: off.item || null, hub: await projectHubView(project.folder), reply: off.message, state: appState() };
      }
      if (route.choice === 'add') {
        if (withImages) attachments?.save(target.id, images);
        projectStore.attachSupplement(project.folder, target.id, source);
        await supplyFloor(project.folder, target.id, cleanText);
        reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'supplement', requestId: target.id,
          text: '好，这句补进「' + coordinator.quoteTitle(target.text) + '」了，那边会接着改。',
          route: { ...landedAt(project.folder, target), landed: true, instruction: cleanText } });
        tellPhone('requests', target.id);
      } else {
        if (withImages) attachments?.save(source.id, images);
        reply = projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'route-ask', routeFloor: floor,
          text: '这句是接着「' + route.title + '」改，还是另起一件新事？',
          routeAsk: { message: source.id, request: target.id, title: route.title } });
      }
      send('coordinator:changed', { folder: project.folder });
      return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
    }
    const source = projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });

    // 1. Instant natural-language orchestration tuning (zero AI latency).
    // A setting changes only when the whole message is a short setting command. A sentence that is mostly a task
    // ("做个页面，最多同时显示 3 个商品") goes to the coordinator as it is and changes nothing.
    const parsed = quickTuning;
    const tuning = parsed.pureCommand
      ? parsed
      : {
          ...parsed,
          patch: {},
          descriptions: parsed.memoryDecisions.length || parsed.rules.length
            ? [
                ...parsed.memoryDecisions.map(d => '已记住项目决策：' + d),
                ...parsed.rules.map(r => '已记住团队规矩：' + r),
              ]
            : [],
        };
    if (Object.keys(tuning.patch).length) {
      projectStore.setPacing(project.folder, tuning.patch);
      if (worker) worker.wake();
    }
    for (const dec of tuning.memoryDecisions) projectStore.saveMemory(project.folder, { addDecision: dec, source: 'chat' });
    for (const rule of tuning.rules) {
      try { habitStore.keep(rule, null); } catch { /* duplicate or max rules reached */ }
    }
    if (tuning.pureCommand) {
      const replyMsg = projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'tuning',
        text: '好，' + tuning.descriptions.join('；') + '。',
        tuningApplied: tuning.descriptions,
      });
      send('coordinator:changed', { folder: project.folder });
      return { hub: await projectHubView(project.folder), reply: replyMsg, state: appState() };
    }

    // 2. Smart 3-way routing: fast local status / decoupled Coordinator AI triage / safe heuristic fallback.
    doing.say('我先看看项目现在到哪了');
    const { requests, overview } = await projectOverview(project.folder);
    if (!overview) throw new Error('暂时读不到这个项目的任务记录，请稍后重试');
    const pState = projectStore.get(project.folder);
    const avail = agents();
    const turnRoute = coordinator.classifyCoordinatorTurn(cleanText, { hasImages: Boolean(attachmentKey && attachments.hasImages(attachmentKey)), turns: pState.messages.length });
    const routeOpts = { tier: turnRoute.tier, preferFast: turnRoute.tier !== 'deep', vision: turnRoute.vision };
    // something has stopped: 「卡在哪了」 is answered by the AI that is shown why, not by counting requests
    const stopped = await stopReasons.text(project.folder).catch(() => '');
    // 「进度怎么样」 too: the AI that answers decides what to show (2026-12-25); without one, heuristicTriage counts what the records say
    const job = coordinatorJobFor(project.folder, [], routeOpts);
    // Standing in for Gemini (not connected, or its quota nearly used up): said once per project and reason while the app runs.
    if (job && job.switched && standInTold.get(project.folder) !== job.switched) {
      standInTold.set(project.folder, job.switched);
      projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'note',
        text: job.switched + '，这次先由 ' + (providers.PROVIDERS.find(x => x.id === job.provider) || { name: job.provider }).name + ' 担任总管。' });
    }

    let decision = null;
    if (job) {
      coordRunning.add(project.folder);
      send('coordinator:changed', { folder: project.folder, busy: true });
      try {
        let floors = [];
        try { floors = projectBrief(project.folder, requests, false, false, false)?.floors || []; } catch { floors = []; }
        const rollingContext = projectStore.buildRollingContext(project.folder, {
          query: cleanText,
          overview,
          rules: teamRules(),
          projectFiles: listProjectFilesShallow(project.folder),
          gotchas: memory.matchGotchas(project.folder, cleanText, { limit: 4 }),
          floors,
        });
        const expert = guideExperts.guidance(building.experts,guideExperts.PROJECT,building.experts.projectLabel(project.folder));
        const shared = guideExperts.guidance(building.experts,guideExperts.DISTRICT,null,true).tastes;
        const prompt = coordinator.coordinatorPrompt({
          projectName: project.name,
          rollingContext,
          userMessage: cleanText,
          proposeFirst: pState.pacing.proposeFirst,
          others: across.directory(project.folder, cleanText),
        }) + '\n软件查到的实情：' + await stopWork.standing(project.folder) + (stopped ? '\n' + stopped : '') + (waiting ? '\n' + pendingCards.askNote(waiting) : '') + '\n项目总管的工作笔记：' + JSON.stringify({expert,shared});
        // One run per message. When this AI cannot answer, the next coordinator answers the same message (replyWithRelay), and the person is told who did.
        doing.say('在想怎么回你');
        const got = await replyWithRelay(job, failed => coordinatorJobFor(project.folder, [failed], routeOpts), async j => {
          const result = await runAI(j.provider,prompt,{folder:project.folder,purpose:project.name + ' · 项目总管回复',...chatReferenceOptions(attachmentKey,j.provider),
            model:j.model,...(j.effort ? {effort:j.effort} : {}),secret:secretOf(j.provider),timeout:CHAT_MS,silence:turnRoute.tier === 'deep' ? 90000 : 60000})
            .catch(error => { coordinator.noteRefusal(j, error); throw error; });
          doing.say('马上好');
          const said = coordinator.parseCoordinatorOutput(result.tail);
          return said && { ...said, known: prompt };
        });
        decision = got ? got.value : null;
        if (got?.from) projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'note',
          text: standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答。' });
      } finally {
        coordRunning.delete(project.folder);
      }
    }
    stopIfAsked();
    if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
    if (!decision && waiting) return pendingTurn(project, cleanText, { said: true });
    // no AI to read it, but it asks and names another project: that project's own books answer
    if (!decision && elsewhere.length && coordinator.mayBeAsking(cleanText)) return acrossTurn(project, cleanText,
      { ids: elsewhere.map(p => p.id), all: new Set(elsewhere.map(p => p.name)).size > 1, question: cleanText, noAI: true }, { said: true, tuned: tuning.descriptions });
    if (!decision) {
      decision = coordinator.heuristicTriage({ text: cleanText, overview, proposeFirst: pState.pacing.proposeFirst });
      if (stopped && decision.action === 'answer') decision.reply += '\n停着的：\n' + await stopReasons.plain(project.folder);
    }
    if (decision.action === 'ask_project') {
      const { ids, all, question } = decision.across;
      return acrossTurn(project, cleanText, { ids, all, question: question || cleanText, attachmentKey }, { said: true, tuned: tuning.descriptions });
    }
    decision = await stopDecision(project.folder, cleanText, decision, floor, requests, stopped);
    // A pure question or a bare 「继续」 is answered, never written down as a new task; polite requests ("能不能帮我把按钮改成蓝色？")
    // are allowed through when the coordinator AI decides create_request.
    if (decision.action === 'create_request' && coordinator.onlyAsks(cleanText)) {
      decision = /已(?:经)?(?:记下|记进|新建|新开|创建|加进|另起)/.test(decision.reply || '')
        ? { ...decision, action: 'answer', reply: '这句我先当成问题来答，没有新开任务。要我动手的话，直接说一声就行。' }
        : { ...decision, action: 'answer' };
    }
    // What the AI thinks is worth remembering goes into every later prompt of this project, so it is never saved on its own:
    // the person sees it under the reply and keeps it with one press (「记住」, coordinator:remember), never by typing a command.
    // A choice for the person (coordinator-choice.js): a decision card under the reply, one press answers it.
    const offers = { ...(decision.memoryNote ? { memoryOffer: decision.memoryNote } : {}), ...(decision.choice ? { choice: decision.choice } : {}) };

    // 3. Execute the routed action cleanly.
    const tuningPrefix = tuning.descriptions.length ? '（已同步调整习惯：' + tuning.descriptions.join('；') + '）\n' : '';
    let replyMsg = null;
    if (decision.action === 'route_existing' && decision.targetRequestId) {
      const target = requests.find(r => r.id === decision.targetRequestId);
      if (target) {
        if (images?.length) attachments.save(target.id,images);
        // Still being done: the words go into it, as they do from its floor. Before 2026-12-24 only the reply said so and nothing was kept.
        const still = openForRouting(project.folder, requests).some(r => r.id === target.id);
        if (still && !(coordinator.isQuestion(cleanText) && !coordinator.isPoliteRequest(cleanText)) && !coordinator.bareGoOn(cleanText)) {
          projectStore.attachSupplement(project.folder, target.id, { id: source.id, text: decision.instruction || cleanText });
          await supplyFloor(project.folder, target.id, decision.instruction || cleanText);
          tellPhone('requests', target.id);
        }
        replyMsg = projectStore.appendMessage(project.folder, {
          role: 'coordinator',
          kind: 'route',
          requestId: target.id,
          ...spoken(tuningPrefix, decision),
          ...offers,
          route: { requestId: target.id, title: target.text.slice(0, 60), instruction: decision.instruction || cleanText },
          tuningApplied: tuning.descriptions,
        });
      }
    }
    if (!replyMsg && decision.action === 'propose' && decision.suggestions && decision.suggestions.length) {
      replyMsg = projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'propose',
        ...spoken(tuningPrefix, decision),
        ...offers,
        suggestions: decision.suggestions,
        tuningApplied: tuning.descriptions,
      });
    }
    let created = null;
    if (!replyMsg && decision.action === 'create_request') {
      const reqText = decision.requestText || cleanText;
      const item = await submitRequest(project.folder, reqText, images, floor, cleanText, null, decision.mode === 'fast' ? 'fast' : 'plan', decision.floor || null);
      created = item;
      replyMsg = projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'created',
        requestId: item.id,
        ...spoken(tuningPrefix, decision),
        ...offers,
        route: { requestId: item.id, title: item.text.slice(0, 60), mode: item.lane === 'fast' ? 'fast' : 'plan' },
        tuningApplied: tuning.descriptions,
      });
    }
    if (!replyMsg) {
      // A progress question, or an answer that says something waits for the person: what waits hangs under it as cards with a
      // recommendation each (the AI only writes words; 2026-12-03 the person saw a plain list and nothing to press).
      const pending = waiting || (coordinator.statusQueryScope(cleanText) === 'project' || pendingCards.mentionsPending(decision.reply)
        ? await pendingScopeOf(project.folder, cleanText, floor || null)
          .then(sc => sc.missing ? null : pendingCardsOf(project.folder, sc.floor)).catch(() => null) : null);
      replyMsg = projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'answer',
        ...spoken(tuningPrefix, decision),
        ...offers,
        tuningApplied: tuning.descriptions,
        ...(pending?.cards.length ? { needs: pending.cards } : {}),
      });
    }

    if (attachmentKey && replyMsg?.kind === 'propose') attachments.attachFrom(attachmentKey,replyMsg.id);
    calmNotify(project.folder, 'coordinator_reply', '项目总管回复了你', replyMsg.text.slice(0, 90));
    send('coordinator:changed', { folder: project.folder });
    return { created, hub: await projectHubView(project.folder), reply: replyMsg, state: appState() };
  }

  // One sentence said to a floor, answered by whoever suits it (floor-talk.js askFloor). promptOf(mayHandUp) -> the prompt;
  // `label`: what the run is called in the usage list.
  function floorAnswer(project, f, { text, attachmentKey, open, label, promptOf }) {
    const lead = exclude => { try { return building.offices.job(floorTalk.leadKind(f.template), exclude, 'talk'); } catch { return null; } };
    return floorTalk.askFloor({ text, attached: Boolean(attachmentKey), server: serverless(text), quick: quickFloorJob, lead,
      ask: async (j, { mayHandUp, handedUp }) => {
        doing.say(handedUp ? '这句要多想一想，转给 ' + providers.provider(j.provider).name : '正在请这一层的 AI 回你');
        const prompt = promptOf(mayHandUp);
        const result = await runAI(j.provider, prompt, { folder: project.folder, purpose: project.name + ' · ' + f.name + ' · ' + label, serverTalk: text,
          ...chatReferenceOptions(attachmentKey, j.provider), model: j.model, ...(mayHandUp ? { level: 'light' } : {}),
          secret: secretOf(j.provider), timeout: CHAT_MS, silence: mayHandUp ? 60000 : 90000 });
        const said = floorTalk.parseFloorOutput(result.tail, open, f, { mayHandUp });
        return said && (said.handUp ? said : { ...said, known: prompt });
      } });
  }

  // One turn said straight to a floor: a plain new task with nothing open here is written down at once; anything else is one run
  // of the AI with the say on this floor, which answers, adds to an open request of this floor or writes a new one here.
  async function floorTurn(project, f, cleanText, images, quickTuning, attachmentKey) {
    const folder = project.folder;
    const before = await callIn(folder, 'request.list', { all: true });
    const open = openForRouting(folder, before).filter(r => floorFor(folder, r.id) === f.id);
    const changed = () => { send('floors:changed', { folder }); tellPhone('requests', null); };
    if (f.template === 'ops') {
      const mine = building.floors.say(folder, f.id, { role: 'user', text: cleanText, attachmentKey });
      let reply = '', known = null;
      if (!attachmentKey && /^(?:请)?(?:帮我)?(?:现在|立即|马上)?(?:检查|巡检|跑一次|更新简报)(?:一下|一次)?[吧。！!]?$/u.test(cleanText.trim())) {
        building.recurring.run(folder, f, 'once').catch(() => {});
        reply = '已开始按这一层的规则立刻巡检，稍等片刻就能在下面看到新简报。';
      } else if (!attachmentKey && f.routine?.schedule?.action === 'work' && /^(?:请)?(?:我)?(?:批准|授权|同意)(?:这条|一下)?(?:例行|定时)?(?:任务|开工|授权)?(?:吧|了)?[。！!]?$/u.test(cleanText.trim())) {
        // 例行授权: only the native dialog grants it; these words just open it
        try {
          reply = await routineWork.authorize(folder, f)
            ? '已批准。到点会自动新建需求并开工，做完只开合并请求；超出范围会停下来告诉你。想收回，去「授权记录」里撤销。'
            : '好，先不批准。到点不会自动开工，只会提醒你。';
        } catch (error) { reply = error.message; }
      } else if (!attachmentKey && f.routine && /^(?:请)?(?:先)?(?:暂停|停一下|停下|停止|先别查了?)(?:巡检|检查|例行)?(?:吧|一下)?[。！!]?$/u.test(cleanText.trim())) {
        // (2026-12-02) 暂停 / 恢复 were buttons under the floor; said here they are done, not just answered
        f.routine.enabled = false; building.recurring.cancel(folder, f); f.routine.status = 'paused'; building.floors.save();
        reply = '已暂停定期检查。想接着查，说「恢复」。';
      } else if (!attachmentKey && f.routine && /^(?:请)?(?:恢复|重新开始|继续|接着查|开启)(?:巡检|检查|例行)?(?:吧|一下)?[。！!]?$/u.test(cleanText.trim())) {
        f.routine.enabled = true; f.routine.status = 'scheduled'; building.floors.save();
        reply = '已恢复定期检查，按原来的时间接着查。';
      } else {
        const isQuestion = /[？?]$/.test(cleanText) || /^(?:怎么|为什么|最近|上次|什么|多少|看下|汇报|状态)/.test(cleanText);
        // 「好的」「谢谢」这类应答不是新的关注点，不要拿它替换掉用户之前说的重点
        const ack = /^(?:好|好的|嗯|嗯嗯|收到|谢谢|多谢|ok|okay|行|可以|知道了|明白)[。！!~～]*$/iu.test(cleanText.trim());
        // 「暂停巡检」「改成每天 9 点」是在改开关和时间，不是关注点：不记成重点，由这一层的 AI 回答怎么改
        const setting = /暂停|停止|停一下|别再|恢复巡检|重新开始|开启巡检|关闭巡检|改成每|改到.{0,6}点|几点/.test(cleanText);
        if (!attachmentKey && !isQuestion && !ack && !setting && f.routine) {
          const noteText = require('./floor-materials').cleanNoteText(cleanText, 600);
          if (noteText) {
            f.routine.note = noteText;
            building.floors.save();
          }
        }
        const got = await floorAnswer(project, f, { text: cleanText, attachmentKey, open: [], label: '例行对话',
          promptOf: mayHandUp => floorTalk.floorPrompt({ projectName: project.name, floor: f, level: floorLevel(folder, f), view: null, open: [], userMessage: cleanText, roomLog: projectStore.roomLog, folder, mayHandUp }) });
        const decision = got ? got.value : null;
        if (got?.from && decision?.reply) decision.reply += '\n（' + standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答）';
        known = decision?.known;
        if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
        const last = f.routine?.reports?.at(-1);
        reply = decision?.reply || (!isQuestion && !ack && !setting && f.routine?.note
          ? '记住了，之后的例行巡检简报会重点关注：' + f.routine.note
          : last ? [last.body, last.note].filter(Boolean).join('\n').slice(0, 600) : '这一层正在按计划值守，还没有新的变化简报。说「现在检查」可立刻跑一次。');
      }
      const floorReply = building.floors.say(folder, f.id, { role: 'floor', ...spoken('', { reply, known }), request: null });
      changed();
      return { created: null, reply: null, floorReply, state: appState(), fromMessage: mine };
    }
    if (!require('./design-chat').feedback(folder) && !open.length && coordinator.explicitTaskRoute(cleanText, [], quickTuning)) {
      const item = await submitRequest(folder, cleanText, images, f.id, cleanText, null, 'auto');
      changed();
      return { created: item, reply: null, floorReply: null, state: appState() };
    }
    doing.say('正在看这一层的进度');
    const view = projectBrief(folder, before.map(item => ({ ...item, pr: prState(item.id) }))).floors.find(x => x.id === f.id) || null;
    const stopped = await stopReasons.text(folder, { floor: f.id }).catch(() => '');
    const standing = '软件查到的实情：' + await stopWork.standing(folder, f.id);
    const got = await floorAnswer(project, f, { text: cleanText, attachmentKey, open, label: '层内对话',
      promptOf: mayHandUp => floorTalk.floorPrompt({ projectName: project.name, floor: f, level: floorLevel(folder, f), view, open, standing, stopped, userMessage: cleanText, roomLog: projectStore.roomLog, folder, mayHandUp }) });
    let decision = got ? got.value : null;
    if (got?.from && decision?.reply) decision.reply += '\n（' + standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答）';
    if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
    const who = got ? providers.provider(got.job.provider).name : '';
    const mine = building.floors.say(folder, f.id, { role: 'user', text: cleanText, attachmentKey });
    decision = await stopDecision(folder, cleanText, decision, f.id, open, stopped);
    // A pure question or a bare 「继续」 said on a floor is only answered; polite actionable requests are allowed through.
    if (decision && (decision.action === 'create_request' || decision.action === 'route_existing')
        && coordinator.onlyAsks(cleanText)) {
      const claims = /已(?:经)?(?:补进|补充|记下|记进|新建|新开|创建|加进|另起)/.test(decision.reply || '');
      decision = { ...decision, action: 'answer', reply: decision.reply && !claims ? decision.reply : floorTalk.plainStatus(view) };
    }
    let created = null, request = null, landed = null, reply = decision ? decision.reply : floorTalk.plainStatus(view) + (stopped ? '\n' + await stopReasons.plain(folder, { floor: f.id }) : '');
    if (decision?.action === 'create_request') {
      created = await submitRequest(folder, decision.requestText || cleanText, images, f.id, cleanText, null, decision.mode === 'fast' ? 'fast' : 'plan');
      request = created.id;
    } else if (decision?.action === 'route_existing') {
      const target = open.find(r => r.id === decision.targetRequestId);
      const supplementText = decision.instruction || cleanText;
      if (images) attachments?.save(target.id, images);
      projectStore.attachSupplement(folder, target.id, { id: mine.id, text: supplementText });
      await supplyFloor(folder, target.id, supplementText);
      request = target.id;
      landed = landedAt(folder, target);
      reply = reply || '已补进「' + coordinator.quoteTitle(target.text) + '」。';
    }
    const replyRequest = request || view?.steps?.request || null;
    const floorReply = building.floors.say(folder, f.id, { role: 'floor', ...spoken('', { reply, known: decision?.known }), who, ...(landed ? { landed } : {}), request: replyRequest });
    changed();
    return { created, reply: null, floorReply, state: appState() };
  }

  // A supplement added to a request of a research, survey or writing floor reaches that floor's run at once (a stuck one starts
  // again with it); a supplement said in the project chat or picked on a route-ask card is handed over the same way as one said on
  // the floor itself (2026-12-01: only the floor's own talk did this, the other two only wrote it down).
  // where a sentence that was added to a request landed: written under the reply, whatever the AI said itself (halt-line.css .landed)
  function landedAt(folder, target) {
    const f = realFloor(folder, building.floors.floorOf(folder, target.id)?.id), level = f && floorLevel(folder, f);
    return { requestId: target.id, title: target.text.slice(0, 60), floor: f ? (level ? level + 'F ' : '') + f.name : '' };
  }

  async function supplyFloor(folder, request, note) {
    const f = building.floors.floorOf(folder, request);
    if (!f) return;
    if (f.template === 'research') {
      const rs = building.research.get(request);
      if (rs && !building.research.running(request)) {
        if (rs.ask?.kind === 'stuck' || !rs.roadmap || rs.pivotTransfer?.error) {
          await building.research.retry(request, { note });
          building.research.resume(request);
        } else {
          building.research.supply(request, { note });
          if (!rs.ask && rs.status !== 'done') building.research.resume(request);
        }
      }
    } else if (f.template === 'survey' || f.template === 'writing') {
      const ds = building.documents.get(request);
      if (ds && !building.documents.running(request) && ds.status !== 'done' && !ds.waitingForTicket) {
        building.documents.supply(folder, request, { note });
      }
    }
  }

  // 这句话里有几件事、各该放哪类层：问总管用的轻量 AI 一次（request-split.js）。一眼就是一处小改动、或短短一句开发上的事不问；没有 AI、超时或读不出来
  // 返回 null，调用方按以前的关键词规则放。
  async function splitWords(folder, text) {
    if (coordinator.smallChange(text) || !requestSplit.worthAsking(text)) return null;
    try {
      doing.say('正在看这句话里有几件事');
      const answer = await quickAnswer(requestSplit.splitPrompt(text, building.floors.data.projects[folder]?.floors || []),
        { folder, purpose: path.basename(folder) + ' · 看这句话里有几件事', fallback: coordinatorJobFor(folder), timeout: 45000 });
      return answer === null ? null : requestSplit.parseSplit(answer);
    } catch { return null; }
  }

  // 这句话还是不是这条需求自己的事（request-scope.js）：先用大纲的目标和模块名快判，拿不准再问总管用的轻量 AI；出错当作是。
  async function outsideRequest(folder, request, text, title) {
    const state = await callIn(folder, 'work.state', { request }).catch(() => null);
    const info = { title, goal: state?.goal || '', modules: Array.isArray(state?.modules) ? state.modules : [] };
    return (await requestScope.checkScope(text, info, async prompt => {
      const answer = await quickAnswer(prompt, { folder, purpose: path.basename(folder) + ' · 判断是否超出这条需求', fallback: coordinatorJobFor(folder) });
      return answer === null ? 'unsure' : answer;
    })) === 'out';
  }

  // 超出范围的一句话交回项目总管：另开一条新需求（放在同一层），总管对话里说一句；人定了「先列建议」就出一张勾选卡片。
  // 返回 { request, title, created, proposed, message, item }，原需求一个字都不加。
  async function spinOff(folder, request, title, text) {
    const short = coordinator.quoteTitle(title);
    const floor = building.floors.floorOf(folder, request)?.id || null;
    const newText = requestScope.spinOffText(text, title);
    if (projectStore.get(folder).pacing.proposeFirst) {
      const message = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'propose', requestId: request,
        text: '这句和「' + short + '」不是一件事，没有补进去。按你定的「先列建议」，勾上就另开一条：',
        suggestions: [{ title: Array.from(text.trim()).slice(0, 24).join(''), text: newText, mode: 'plan', reason: '从「' + short + '」里提出', ...(floor ? { floorId: floor } : {}) }] });
      send('coordinator:changed', { folder });
      return { request, title: short, created: null, proposed: true, message };
    }
    const item = await submitRequest(folder, newText, null, floor, text, null, 'auto');
    const message = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'created', requestId: item.id,
      text: '这句和「' + short + '」不是一件事，没有补进去，已另开一条新需求。',
      route: { requestId: item.id, title: item.text.slice(0, 60), mode: item.lane === 'fast' ? 'fast' : 'plan' } });
    send('coordinator:changed', { folder });
    return { request, title: short, created: { id: item.id, title: coordinator.quoteTitle(item.text) }, proposed: false, message, item };
  }

  async function spinOffIfOutside(folder, request, text) {
    if (!folder) return null;
    const item = await callIn(folder, 'request.get', { request }).catch(() => null);
    if (!item?.text) return null;
    if (!(await outsideRequest(folder, request, text, item.text))) return null;
    return spinOff(folder, request, item.text, text);
  }

  async function launchSuggestions(folder, messageId, indices, fast = false) {
    const p = projectStore.get(folder);
    const msg = p.messages.find(m => m.id === messageId);
    if (!msg || !Array.isArray(msg.suggestions) || !msg.suggestions.length) throw new Error('找不到这组建议任务');
    if (!Array.isArray(indices) || !indices.length) throw new Error('请先勾选至少一条建议任务');
    if (indices.some(i => !Number.isInteger(i) || i < 0 || i >= msg.suggestions.length)) throw new Error('建议任务的选择有误');
    const chosenIndices = [...new Set(indices)];
    const pending = chosenIndices.filter(i => !(msg.suggestions[i].launched && msg.suggestions[i].requestId));
    if (!pending.length) return [];
    const items = await requireBackend().request('request.submit_suggestions', {
      folder, message_id: messageId,
      suggestions: pending.map(index => ({ index, text: msg.suggestions[index].text })),
    });
    const created = projectStore.markSuggestionsLaunched(folder, messageId, items.map((item, position) => {
      const index = pending[position];
      return { ...item, index, mode: fast ? 'fast' : msg.suggestions[index].mode };
    }));
    if (created.length) {
      const swarmAsked = swarmPending.get(messageId) || projectStore.takeSwarmPending(folder, messageId, { clear: false });
      const inheritSwarm = swarmAsked && (Date.now() - (swarmAsked.at || 0) < 24 * 3600000);
      if (inheritSwarm) {
        for (const item of created) {
          swarmStore.set(item.id, swarmAsked.n, Date.now(), swarmAsked.scope || null);
          noteQuotaStart(item.id);
        }
      }
      // 每条落到自己那一层：卡片上记了层的（总管拆出来的 floor，或从某层另开的 floorId）照它放，楼里没有就加一层；没记的按关键词。
      const grown = [];
      for (const item of created) {
        attachments?.attachFrom(messageId,item.id);
        const s = msg.suggestions[item.index] || {};
        const where = (building.floors.data.projects[folder]?.floors || []).some(f => f.id === s.floorId && f.state !== 'done') ? s.floorId : null;
        try {
          item.place = await building.placed(folder, item, where, item.text, where ? null : (s.floor || null));
        } catch { item.place = { floor: null, template: 'build', auto: false }; }
        if (item.place?.added) grown.push(item.place.added.name);
        memory.noteRequest(item.text);
        tellPhone('requests', item.id);
      }
      const label = c => c.place?.template && c.place.template !== 'build' ? (requestSplit.LABEL[c.place.template] || '') : '开发层';
      projectStore.appendMessage(folder, {
        role: 'report',
        kind: 'batch_launched',
        requestId: created[0].id,
        text: '已根据你的勾选创建 ' + created.length + ' 条任务：' + created.map(c => '「' + c.text.slice(0, 22) + '」→ ' + label(c)).join('、') + '。'
          + (grown.length ? '楼里原来没有' + [...new Set(grown)].join('、') + '，已经加上。' : ''),
      });
      if (inheritSwarm) {
        const latestMsg = projectStore.get(folder).messages.find(m => m.id === messageId);
        if (!latestMsg || latestMsg.suggestions.every(s => s.launched && s.requestId)) {
          swarmPending.delete(messageId);
          projectStore.takeSwarmPending(folder, messageId, { clear: true });
        }
        await swarmMark(folder, created.map(c => c.id), swarmAsked.n, swarmAsked.note || null, null, swarmAsked.scope || null)
          .catch(e => swarmSay(folder, '没有记下 /swarm：' + e.message));
      }
    }
    send('coordinator:changed', { folder });
    return created;
  }

  handle('coordinator:launch-suggestions', async (messageId, indices, fast = false) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const created = await launchSuggestions(project.folder, messageId, indices, fast);
    return { created, hub: await projectHubView(project.folder) };
  });
}

// Calm native notification: never interrupts while the user is already focused on the window or in quiet mode.
function calmNotify(folder, eventKind, title, body) {
  try {
    const notifyMode = projectStore && folder ? projectStore.get(folder).pacing.notifyMode : 'action_only';
    const focused = Boolean(window && !window.isDestroyed() && window.isFocused());
    if (!coordinator.shouldNotify({ eventKind, notifyMode, windowFocused: focused })) return false;
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title, body: String(body || '').slice(0, 140), silent: false });
    n.on('click', () => {
      if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.focus();
      }
    });
    n.show();
    return true;
  } catch {
    return false;
  }
}

// A request's pause or error, said in the project coordinator's conversation (never raw step logs): which request, which module and
// what the person is asked to decide (report-digest.js). While the person is away from the window, reports are kept and become one
// summary when they are back (the window gets focus again, or the phone opens the conversation).
const REPORT_ACTIONS = new Set(['finished', 'wait_person', 'blocked']);
let awaySince = null;   // when the window last lost focus; null while the person is looking at it
function personAway() {
  return !window || window.isDestroyed() || !window.isFocused();
}

async function recordWorkerSummary(folder, kind, payload) {
  if (!projectStore || !folder) return;
  const reqId = payload && payload.request;
  const action = kind === 'error' ? 'error' : kind === 'paused' && REPORT_ACTIONS.has(payload.action) ? payload.action : null;
  if (!action || (action === 'error' && !payload.message)) return;
  const [item, state] = await Promise.all([
    reqId ? requireBackend().request('request.get', { folder, request: reqId }).catch(() => null) : null,
    reqId && action !== 'error' ? requireBackend().request('work.state', { folder, request: reqId }).catch(() => null) : null,
  ]);
  const said = reportDigest.describe({ action, request: reqId || '', title: item?.text || '', state,
    reason: payload.reason, message: payload.message });
  if (!said) return;
  const entry = { role: 'report', kind: said.kind, requestId: reqId, text: said.text, dedupeKey: said.key,
    label: said.label, links: reqId ? [{ requestId: reqId, label: said.label }] : [] };
  if (personAway()) {
    if (awaySince === null) awaySince = Date.now();
    projectStore.holdReport(folder, entry);
    return;
  }
  if (projectStore.appendMessage(folder, entry)) send('coordinator:changed', { folder });
}

// The person is back: what was kept for a project becomes one message (a single report is said as it is).
function sayHeldReports(folder) {
  if (!projectStore || !folder) return false;
  const held = projectStore.takeHeld(folder);
  const summary = reportDigest.summarize(held, { since: awaySince });
  if (!summary) return false;
  const covers = held.map(h => h.dedupeKey).filter(Boolean);
  const msg = projectStore.appendMessage(folder, { role: 'report', kind: summary.kind, text: summary.text, links: summary.links,
    ...(summary.links.length === 1 ? { requestId: summary.links[0].requestId } : {}), covers });
  if (msg) send('coordinator:changed', { folder });
  return Boolean(msg);
}

function welcomeBack() {
  if (!projectStore) return;
  for (const folder of projectStore.heldFolders()) sayHeldReports(folder);
  awaySince = null;
}

// 难度分判得不准: suggested on a card at most once at a time; nothing changes until the user agrees.
let askingLimits = false;
async function suggestLimits() {
  const change = !askingLimits && scorecard?.cells.available && difficulty.suggest([...scorecard.cells.rows.values()], settings.difficultyLimits);
  if (!change) return;
  askingLimits = true;
  try {
    const { response } = await askDialog.showMessageBox(window, { type: 'question', message: change.message, detail: change.detail + '\n只影响以后的新大纲。',
      buttons: ['按建议改', '先不改'], defaultId: 0, cancelId: 1, noLink: true });
    settings.setDifficultyLimits(response === 0 ? { ...change.to, since: Date.now() } : { ...settings.difficultyLimits, asked: Date.now() });
  } finally { askingLimits = false; }
}

// 「听你的，差很多时提醒一次」: a habit of the person's that does much worse here than the AI the records point to is asked about, once.
const leftHabit = (role, kind, provider) => track.left(role, kind, provider, modelChoices.lastChange(role, kind));
let askingHabit = false;
async function askHabit(habits) {
  if (askingHabit) return;
  const found = habits.map(h => {
    const of = job => trackRecord.standing(scorecard.cells, { kind: h.kind, difficulty: h.difficulty, role: h.role }, job);
    return { ...h, was: of(h.habit), now: of(h.better) };
  }).find(h => !track.asked(h.role, h.kind, h.habit.provider) && trackRecord.muchWorse(h.was, h.now));
  if (!found) return;
  askingHabit = true;
  try {
    const names = providerNames(), habit = names[found.habit.provider], better = names[found.better.provider];
    const work = '「' + costs.KIND_NAME[found.kind] + '」类的' + (found.role === 'write' ? '活' : '检查');
    const said = (name, r) => name + ' 做过 ' + r.n + ' 次，做好 ' + r.good + ' 次';
    const { response } = await askDialog.showMessageBox(window, { type: 'question', message: work + '，以后改派给 ' + better + ' 吗？',
      detail: '你习惯派给 ' + habit + '，但在你这里：\n' + said(habit, found.was) + '；\n' + said(better, found.now) + '。\n只影响以后的新大纲。选不换，就不再提。',
      buttons: ['换成 ' + better, '不换'], defaultId: 0, cancelId: 1, noLink: true });
    track.answer(found.role, found.kind, found.habit.provider, response === 0 ? 'switch' : 'keep');
  } finally { askingHabit = false; }
}

// Every accepted module goes into your library (this computer only), once: the files that module added or changed, from the
// version before it to its last version. A failure here never stops the work.
async function saveAccepted(request, folder) {
  try {
    if (!folder) return;
    const state = await requireBackend().request('work.state', { folder, request });
    if (!state) return;
    scorecard?.cells.observe(folder, request, trackRecord.withReactions(state), costs.classify);
    if (state.finished) suggestLimits().catch(() => {});
    const outline = (await requireBackend().request('outline.state', { folder, request })).latest.outline;
    const ws = worker.workspace(request);
    if (!ws.exists()) return;
    for (const m of state.modules) {
      if (!m.done || !m.commit || localLibrary.find(request, m.index)) continue;
      // a module with its own folder: its files from the copy of the project to its last version (only its folder is kept); an older
      // module without one: what changed since the module before it (modules were done one after another then)
      const planned = outline.modules[m.index] || m;   // a module added during the work (outline-gaps.js) is only in the work state
      const from = planned.folder || m.index === 0 ? (ws.base().first || ws.base().commit) : state.modules[m.index - 1].commit;
      if (!from) continue;
      try {
        localLibrary.save(await library.packageFromModule(ws, from, m.commit, planned), { request, module: m.index });
      } catch { /* a module with no files of its own is simply not kept */ }
    }
  } catch { /* the library is a convenience: never let it stop the work */ }
}

// Closing while a step runs: that step finishes first, then the app quits (the page says so). Closing again asks whether to stop now,
// which throws away the unfinished step's changes.
// Quitting while an AI program is being updated cuts it off half way, and a half-downloaded program cannot start (that is how an
// update can leave Claude or Codex broken). So the app asks first: wait for the update and then close by itself, or close now.
let updatesAsking = false;
let quitAfterUpdates = null;    // a timer: closes the app once the updates have ended
function holdUpdates(event) {
  if (quittingMidUpdate || !updateQueue || !updateQueue.busy()) return false;
  event.preventDefault();
  if (updatesAsking || quitAfterUpdates) return true;
  updatesAsking = true;
  const names = updateQueue.list().filter(u => u.status === 'queued' || u.status === 'running')
    .map(u => { try { return providers.provider(u.id).name; } catch { return u.id; } });
  dialog.showMessageBox(window && !window.isDestroyed() ? window : undefined, {
    type: 'warning', buttons: ['更新完自动关闭', '现在就关'], defaultId: 0, cancelId: 0, noLink: true,
    message: '还在更新 ' + names.join('、') + '，先别关',
    detail: '现在关掉的话，程序可能只下载了一半，之后就打不开了（下次打开软件会再检查一遍，可以一键重装）。\n选“更新完自动关闭”，装好后软件会自己关掉。',
  }).then(answer => {
    updatesAsking = false;
    if (answer.response === 1) { quittingMidUpdate = true; app.quit(); return; }
    quitAfterUpdates = setInterval(() => {
      if (updateQueue.busy()) return;
      clearInterval(quitAfterUpdates);
      app.quit();
    }, 1000);
  });
  return true;
}

// Updates the app was in the middle of when it last closed: those programs are looked at again, and if one can no longer start, the
// person is asked once whether to put it back now.
const interruptedUpdates = new Set();   // provider ids whose update was cut off last time (shown in the AI 助手 drawer)
async function checkCutOffUpdates() {
  const ids = updatesPending.takeLeftover().filter(id => settings.available.includes(id));
  if (!ids.length) return;
  const found = await Promise.all(ids.map(id => providers.detect(id, { latest: false }).catch(() => null)));
  noteDetected(found.filter(Boolean));
  const broken = found.filter(d => d && d.broken).map(d => d.id);
  for (const id of broken) interruptedUpdates.add(id);
  if (!broken.length || !window || window.isDestroyed()) return;
  const names = broken.map(id => providers.provider(id).name).join('、');
  const answer = await dialog.showMessageBox(window, {
    type: 'warning', buttons: ['现在重装', '以后再说'], defaultId: 0, cancelId: 1, noLink: true,
    message: '上次更新 ' + names + ' 时被打断了',
    detail: '程序没装完整，现在打不开。重装大约要几分钟，账号和设置都不会丢。重装时请别关软件。',
  });
  if (answer.response !== 0) return;
  updateQueue.add(broken);
  send('helpers:open', {});
}

function holdClose(event) {
  if (closeNow || !worker || !worker.busy()) return false;
  event.preventDefault();
  if (!closing) {
    closing = true;
    budget?.cancelWaiting();
    // what was running under a "until finished" or project approval goes on by itself the next time the app opens
    permits.resumeLater(worker.current().filter(a => !a.stopping && permits.covering(a.folder, a.request))
      .map(a => ({ folder: a.folder, request: a.request })));
    serverTools?.leaving();
    worker.stopAll('closed').catch(() => {});
    send('work:closing', {});
    worker.wait().then(() => { closeNow = true; app.quit(); });
  } else {
    dialog.showMessageBox(window, {
      type: 'warning', buttons: ['等它做完这一步', '现在就关'], defaultId: 0, cancelId: 0, noLink: true, message: '现在就关闭吗？',
      detail: '正在做的步骤还没做完。现在关闭的话，这些步骤的改动不会保留（之前做好的都在），下次打开可以接着做。',
    }).then(answer => { if (answer.response === 1) worker.killAll('closed').catch(() => {}); });
  }
  return true;
}

// The person picks a new scope when an approval ran out mid-work (registerActions' askScope, reached through this hook).
let askAgainScope = async () => null;

// 自己补漏掉的模块 (outline-gaps.js): what to do with a module an AI found missing in the outline while working. Something that is really
// another piece of work goes on the 范围外 card; one that costs clearly more or changes the goal is asked about; the rest is added
// with the recommended models and said in the project chat.
async function missingModule({ request, folder, proposal }) {
  const { module, why, planned, goal, by } = proposal;
  const item = await requireBackend().request('request.get', { folder, request }).catch(() => null);
  const title = String(item?.text || '这条需求').split(/\r?\n/)[0];
  const say = text => {
    if (projectStore?.appendMessage(folder, { role: 'coordinator', kind: 'module-added', requestId: request, text })) send('coordinator:changed', { folder });
    tellPhone('work', request);
  };
  const scope = await requestScope.checkScope(module.name + '：' + module.what + '（' + why + '）', { title, goal, modules: planned }, async prompt => {
    const answer = await quickAnswer(prompt, { folder, purpose: path.basename(folder) + ' · 判断漏掉的模块是不是这条需求的事', timeout: 60000 });
    return answer === null ? 'unsure' : answer;
  });
  if (scope === 'out') {
    return { accept: false, reason: '它是另一件事，已经列给用户另外决定',
      told: () => worker.onOutOfScope({ request, folder, name: by?.name || '', items: [module.name + '：' + module.what] }) };
  }
  const level = outlineGaps.levelOf(proposal.points, settings.difficultyLimits);
  const pinned = Object.fromEntries(['write', 'review'].filter(r => settings.pinnedRoles[r]).map(r => [r, settings.roles[r]]));
  const habitsKept = modelChoices && { steer: (role, sort, ...rest) => {   // not a habit the person agreed to leave (track-record.js)
    const want = modelChoices.steer(role, sort, ...rest);
    return want && leftHabit(role, sort, want.provider) ? null : want;
  } };
  const { kind, ...dispatch } = outlineGaps.assign(module, { agents: agents(pinnedOn('write', 'review')), level, tiers: writerTiers(), modelFor: providers.modelFor,
    feasible: job => feasibleJob(job), ranking: providers.RANKING, roles: pinned, cells: scorecard?.cells, mode: settings.dispatchMode,
    quotas: liveQuota.forRouting(quota.LIVE), choices: habitsKept, fallback: by?.dispatch || planned[0].dispatch });
  // the AI the person turned the whole stage to on the outline page goes on with this one too (outline-dials.js follow)
  require('./outline-dials').follow(dispatch, module, tuningOf(request),
    connectedAgents().flatMap(a => a.models.map(m => ({ provider: a.id, model: m.model ?? null }))).filter(job => feasibleJob(job)));
  const words = { title, module, why, who: whoWords(dispatch.write) + ' 写，' + whoWords(dispatch.review) + ' 检查' };
  const yes = asked => ({ accept: true, dispatch: { write: dispatch.write, review: dispatch.review }, difficulty: level, kind, told: () => say(outlineGaps.addedText({ ...words, asked })) });
  const more = outlineGaps.costly({ planned, level, dispatch });
  if (!more && !proposal.changes_goal) return yes(false);
  return { ask: async () => {
    const { response } = await askDialog.showMessageBox(window, { type: 'question', defaultId: 0, cancelId: 1, noLink: true,
      ...outlineGaps.askCard({ ...words, changesGoal: proposal.changes_goal, costs: more }) });
    if (response === 0) return yes(true);
    return !window || window.isDestroyed() ? null : { accept: false, reason: '用户决定不加' };
  } };
}

// Requests that were running under a "until finished" or project approval when the app was closed go on by themselves.
function resumeWork() {
  for (const { folder, request } of permits.takeResume()) {
    const permit = permits.covering(folder, request);
    if (!permit || !fs.existsSync(folder) || worker.busy(request) || heldWork.has(request)) continue;
    requireBackend().request('work.start', { folder, request, ...PermitStore.ledger(permit) })
      .then(() => worker.begin(folder, request))
      .catch(() => {});
  }
}

const PHONE_PORT = 47613;   // the phone link's usual port (another free one when it is taken; remembered in settings)

function tellPhone(kind, request) {
  if (phone) phone.notify(kind, request);
  if (kind === 'requests' || kind === 'outline' || kind === 'work' || kind === 'district') { cardPushSoon(); pushward?.soon(); }   // what the phone hears of may be new 待你处理
}

// 「先放几天」 whose day has come (request-snooze.js): said once in the project chat and on the phone, then it is back in 待你处理.
// One finished or dropped in the meantime is let go without a word. A computer that slept through the day says it on waking.
async function remindSnoozed() {
  if (!projectStore) return;
  for (const due of projectStore.takeDueSnoozes()) {
    let item = null;
    try { item = (await requireBackend().request('request.list', { folder: due.folder, all: true })).find(r => r.id === due.id); } catch { /* folder gone */ }
    if (!item || item.work?.applied || settings.isRemoved(due.folder)) continue;
    const title = snooze.shortTitle(item.text || due.title, 24);
    projectStore.appendMessage(due.folder, { role: 'coordinator', kind: 'snooze-due', requestId: due.id,
      text: '「' + title + '」' + (due.days ? '放了 ' + due.days + ' 天，' : '') + '到日子了，提醒你一下。它已回到待你处理里，点开就能接着做；还想再放，就说「这条再放 3 天」。' });
    send('coordinator:changed', { folder: due.folder });
    tellPhone('district');
    if (phone) phone.remind({ title: '到日子了：' + title, body: path.basename(due.folder) + ' · 先放着的需求回来了',
      url: '/#open=' + projectId(due.folder) + ':' + due.id, tag: 'snooze' + due.id }).catch(() => {});
  }
}

// While any request is being worked on, the computer is kept from sleeping (the screen may still turn off); released when all stop.
function stayAwake() {
  const busy = Boolean((worker && worker.busy()) || (building && building.busy()));
  if (busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!busy && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

// ---- 项目放在 GitHub 上 (github.js, docs/desktop-github.md) -----------------------------------------------------------------------
const delivering = new Set();    // requests whose change is being put on GitHub right now
const { PrFeedback, owner: feedbackOwner } = require('./github-feedback');
const prFeedback = new PrFeedback(args => github.api(args, {rateHeaders:true}));
const prChecked = new Map();     // request -> when its pull request was last read from GitHub
const firstLine = text => String(text || '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
const prState = request => {
  const pr = github ? github.pr(request) : null;
  return pr ? { state: pr.state, number: pr.number || null, error: pr.error || null } : null;
};

// What the page shows of a project on GitHub for one request: the repository, its pull request (read again at most every 30 s).
// A pull request merged on GitHub's own page is finished here the same way as the app's own 「合并」.
async function githubOf(folder, request) {
  const link = await github.detect(folder).catch(() => null);
  if (!link) return null;
  let pr = github.pr(request);
  if (pr && pr.state === 'open' && Date.now() - (prChecked.get(request) || 0) > 30000) {
    prChecked.set(request, Date.now());
    pr = await github.refresh(request).catch(() => pr);
    if (pr && pr.state === 'merged') pr = (await afterMerge(request).catch(() => null)) || github.pr(request);
  }
  return { link, pr, delivering: delivering.has(request) };
}

// Put a finished request on GitHub: its own branch and a pull request (or more on the one still open for it). Done by itself when
// the work finishes; 「再试一次」 calls it again.
async function deliverToGitHub(folder, request) {
  if (delivering.has(request)) return github.pr(request);
  delivering.add(request);
  send('work:event', { kind: 'changed', request });
  const call = (method, params) => requireBackend().request(method, { ...params, folder });
  try {
    await worker.wait(request);   // called as its work ends: the work copy is at rest from here on
    // its pull request may have been merged on GitHub's own page since: then this change opens a new one, on top of what was merged
    const known = await github.refresh(request).catch(() => null);
    if (known?.state === 'merged' && !known.after) await afterMerge(request);
    await alignFirst(folder, request);
    const state = await call('work.state', { request });
    if (!state || !state.finished) throw new Error('还有模块没做完');
    const ws = worker.workspace(request);
    const d = await ws.deliverable();
    const items = await call('request.list', {}).catch(() => []);
    const item = items.find(i => i.id === request);
    const said = firstLine((item && (item.plain || item.text)) || state.goal);
    const tweak = (state.tweaks || []).find(t => !t.applied);
    const title = ((tweak ? '一句话修改：' + tweak.text : said) || 'Super Agent 做的改动').slice(0, 80);
    const words = { A: '新增', M: '修改', D: '删除' };
    const body = ['由 Super Agent 自动开的合并请求。', '', '**需求**：' + String((item && item.text) || state.goal || '').slice(0, 2000),
      ...(tweak ? ['', '**这次的修改**：' + tweak.text] : []),
      '', '**做了哪些模块**', ...state.modules.map(m => '- ' + m.name + (m.what ? '：' + m.what : '')),
      ...((state.weak || []).length ? ['', '**还弱的、没能核实的**', ...state.weak.map(w => '- ' + w)] : []),
      '', '**改动的文件**（' + d.files.length + ' 个）', ...d.files.slice(0, 60).map(f => '- ' + words[f.status] + ' `' + f.path + '`'),
      ...(d.files.length > 60 ? ['- ……'] : []),
      '', '看过没问题，在 Super Agent 里点「合并」就好，也可以直接在这里合并。'].join('\n');
    const pr = await github.deliver(folder, request, { changes: d.files, base: d.base, title, body });
    github._setPr(request, { ...pr, work: d.head });
    await call('work.applied', { request, files: (pr.files || []).map(f => f.path) });
    await building.buildApplied(folder,request);
    if (projectStore && pr.state === 'open') {
      projectStore.appendMessage(folder, {
        role: 'report', kind: 'applied', requestId: request,
        text: '已在 GitHub 上开好合并请求（#' + pr.number + '），看一眼没问题就点「合并」。',
        dedupeKey: 'pr:' + request + ':' + pr.head,
      });
      send('coordinator:changed', { folder });
    }
    return github.pr(request);
  } catch (error) {
    github.notePrError(request, folder, error.message || String(error));
    throw error;
  } finally {
    delivering.delete(request);
    send('work:event', { kind: 'changed', request });
    tellPhone('work', request);
  }
}

// 「合并」: confirm(pr) is the computer's dialog, or the phone's own confirm card (it already asked).
async function mergeWith(request, confirm) {
  const pr = await github.refresh(request).catch(() => github.pr(request));
  if (pr && pr.state === 'merged') return { merged: true, ...(await afterMerge(request)) };
  if (!pr || pr.state !== 'open') throw new Error('没有等你合并的改动');
  if (!(await confirm(pr, github.link(pr.folder)))) return { merged: false };
  await github.merge(request);
  return { merged: true, ...(await afterMerge(request)) };
}

// After a merge (here or on GitHub's page): the folder brought down from GitHub, later changes of this request start from it.
async function afterMerge(request) {
  const { pr, synced } = await github.merge(request);   // already merged: only brings the folder up to date
  const ws = worker.workspace(request);
  const from = ws.exists() ? ws.base().projectHead || null : null;
  if (ws.exists() && pr.work) await ws.markDelivered(pr.folder, pr.work, pr.mergedSha || (synced.updated ? await github.head(pr.folder) : null)).catch(() => {});
  if (!pr.after) {
    github._setPr(request, { ...pr, after: Date.now(), synced: synced.updated, syncWords: synced.words || null });
    memory.noteProject(pr.folder);
    if (synced.updated) {
      const st = await requireBackend().request('work.state', { folder: pr.folder, request }).catch(() => null);
      if (st) launch.writeLauncher(pr.folder, launch.detect(pr.folder, st.applied_files || []));
    }
    if (projectStore) {
      projectStore.appendMessage(pr.folder, {
        role: 'report', kind: 'applied', requestId: request,
        text: '已合并进 GitHub 上的「' + ((github.link(pr.folder) || {}).branch || 'main') + '」' +
          (synced.updated ? '，电脑上的项目文件夹也更新好了。' : '。' + (synced.words || '')),
        dedupeKey: 'merged:' + request + ':' + pr.number,
      });
      send('coordinator:changed', { folder: pr.folder });
    }
    send('work:event', { kind: 'changed', request });
    tellPhone('work', request);
    offerShare(pr.folder);
    // what others had merged meanwhile is now under this request too, and this change is under theirs
    if (synced.updated && ws.exists() && from) await worker.takeProject(pr.folder, request, { since: from, what: 'GitHub 上已合并的改动' }).catch(() => null);
    alignOthers(pr.folder, request, '合并了', (pr.files || []).map(f => f.path), await requireBackend().request('work.state', { folder: pr.folder, request }).catch(() => null));
  }
  return { synced: synced.updated, words: synced.words || null };
}

// 总管主动对齐 (align.js): this request changed the project; whoever else is working on it hears of it, in the background.
function alignOthers(folder, request, what, files, state) {
  if (!aligner) return;
  requireBackend().request('request.get', { folder, request }).catch(() => null).then(item => aligner.changed(folder, {
    request, what, files, title: firstLine(item?.text || state?.goal || '') || '一条需求',
    detail: [state?.goal, ...(state?.modules || []).map(m => m.name + '：' + (firstLine((m.steps || []).findLast(s => s.kind === 'write' && s.summary)?.summary || '') || m.what || ''))].filter(Boolean).join('\n'),
  })).catch(() => {});
}

// Just before a request goes into the project: what the project got meanwhile is taken in, so nothing of it is overwritten.
async function alignFirst(folder, request) {
  const result = await worker.catchUp(folder, request);
  if (result?.state === 'conflict') throw new Error('项目里刚放进来的改动和这条需求改到了同一处，已让「' + result.module.name + '」把两边合好，做完再放进去');
}

// Pull requests merged on GitHub's own page are noticed without anyone opening that request; one that GitHub can no longer merge,
// because its default branch moved on, takes the new version in and is sent again (or its clash is resolved first).
let watchingPrs = false;
async function watchPrs() {
  if (watchingPrs || process.env.SUPER_AGENT_OFFLINE === '1') return;
  watchingPrs = true;
  try {
    for (const { folder, request } of github.openPrs().slice(0, 20)) {
      if (!fs.existsSync(folder) || settings.isRemoved(folder) || worker.busy(request) || delivering.has(request)) continue;
      const pr = (await githubOf(folder, request).catch(() => null))?.pr;
      if (pr?.state !== 'open' || pr.mergeable !== false || !worker.workspace(request).exists()) continue;
      await github.sync(folder).catch(() => null);
      const ws = worker.workspace(request);
      if (await ws.projectHead(folder) === ws.base().projectHead) continue;   // nothing new came down
      const taken = await worker.takeProject(folder, request, { what: 'GitHub 上的新改动' }).catch(() => null);
      if (taken?.state === 'clean') await deliverToGitHub(folder, request).catch(() => {});
    }
  } finally { watchingPrs = false; }
}

function requireBackend() {
  if (!backend) throw new Error('没有找到 Python 3.10 或更新版本，请先安装 Python');
  return backend;
}

function harden() {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  const browserSession = session.fromPartition(BROWSER_PARTITION);
  app.on('web-contents-created', (_event, contents) => {
    // The 浏览器小窗's website (browser-pane.js) may go anywhere on the web; it has no preload and its own permission rules.
    if (contents.session === browserSession) { contents.on('will-attach-webview', event => event.preventDefault()); return; }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!preview.allowsNavigation(contents, event.url || url)) event.preventDefault();
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    // The app's own page holds two kinds of frame: the sketch an AI drew (renderer/sketch.html), and a work the person opened on the
    // 作品 page (works.js), served from this computer. Neither goes anywhere else.
    contents.on('will-frame-navigate', event => {
      if (!event.isMainFrame && contents.getURL().startsWith(PAGE_URL) && event.url !== SKETCH_URL && !works?.allows(event.url)) event.preventDefault();
    });
  });
}

// ---- 浏览器小窗 (browser-pane.js, chrome-pane.js, browser-bridge.js, browser-agent.js) ---------------------------------------
let browser = null, chromeBrowser = null, activeBrowserPane = null, browserBridge = null, browserRun = null;
function browserPane() {
  if (browser) return browser;
  browser = new BrowserPane({
    electron: { BaseWindow, WebContentsView, session, dialog: askDialog, app },
    barPage: path.join(__dirname, 'renderer', 'browser-bar.html'), barPreload: path.join(__dirname, 'browser-bar-preload.js'),
    downloads: path.join(app.getPath('downloads'), 'Super Agent'),
    onStop: stopBrowserRun,
    // The person met Google's robot page by hand: stop adding automatic Scholar searches to it (until they turn it back on).
    onGoogleBlock: () => { if (!browserRun?.scholar) scholarGuard().blocked(); },
  });
  return browser;
}
function chromePane() {
  if (chromeBrowser) return chromeBrowser;
  chromeBrowser = new ChromePane({
    profileDir: path.join(app.getPath('userData'), 'browser', 'chrome-profile'),
    downloads: path.join(app.getPath('downloads'), 'Super Agent'),
    electron: { dialog: askDialog },
  });
  return chromeBrowser;
}
function ensureBrowserBridge() {
  browserBridge ||= new BrowserBridge({
    act: (tool, args) => (activeBrowserPane || browserPane()).act(tool, args),
    dir: path.join(app.getPath('userData'), 'browser'),
  });
  return browserBridge;
}
function fromBrowserBar(event) {
  return Boolean(browser && browser.bar && !browser.bar.webContents.isDestroyed() && event.sender === browser.bar.webContents);
}
function barHandle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromBrowserBar(event)) throw new Error('refused');
    return fn(...args);
  });
}
// A task typed on the bar: the AI chain in browser-agent.js drives the window; downloads and any file it writes go to one folder.
async function browserTask(text) {
  const task = String(text || '').trim().slice(0, 2000);
  if (!task || browserRun) return false;
  const pane = browserPane();
  activeBrowserPane = pane;
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const folder = path.join(app.getPath('downloads'), 'Super Agent', '浏览器 ' + stamp);
  pane.downloads = folder;
  ensureBrowserBridge();
  const controller = new AbortController();
  browserRun = { controller, folder };
  try {
    const spec = await browserBridge.start();
    controller.signal.throwIfAborted();
    pane.begin(task);
    const { report } = await browserAgent.runTask({
      task, folder, browser: spec, signal: controller.signal, secretOf,
      usable: id => agents().some(a => a.id === id) && !coolingDown(id),
      run: (id, prompt, options) => runAI(id, prompt, options),
      getState: () => ({ url: pane.view?.webContents?.getURL?.() || '', title: pane.view?.webContents?.getTitle?.() || '' }),
      onSwitch: ({ from, to }) => pane.set({ doing: providers.provider(from.provider).name + ' 没做成，换 ' + providers.provider(to.provider).name + ' 接着做' }),
    });
    pane.end(report);
    try {   // hand the result to the project assistant; a failure here must not turn a finished task into 「没做成」
      const activeProject = projectInfo();
      if (activeProject && report) {
        projectStore.appendMessage(activeProject.folder, {
          role: 'report',
          kind: 'browser-task',
          text: '【浏览器小窗结果】' + task.slice(0, 80) + '：' + report.slice(0, 500),
        });
        send('coordinator:changed', { folder: activeProject.folder });
      }
    } catch { /* the pane already shows the result */ }
  } catch (error) {
    pane.end(controller.signal.aborted ? '已停止。' : '没做成：' + String(error && error.message || error).slice(0, 300));
  } finally {
    browserRun = null;
  }
  return true;
}
// Google Scholar for the 调研层's paper search (field-papers.js): it has no API, so its result pages are opened in the 浏览器小窗
// and read there. scholar-guard.js keeps it slow (a page at most every ~25–45 s, at most 3 pages a 调研 run and a few an hour) and,
// once a Scholar page fails (robot check, cookie page, will not load), stops automatic Scholar search for good — the person's own
// browsing is not blocked too — until the person turns it back on in 设置. A skipped or failed Scholar never ends the search:
// field-papers.js goes on with the other libraries.
let scholarGuardOne = null;
function scholarGuard() {
  scholarGuardOne ||= new ScholarGuard({ file: path.join(app.getPath('userData'), 'browser', 'scholar-guard.json') });
  return scholarGuardOne;
}
function skipScholar(message) { return Object.assign(new Error(message), { stopIndex: true }); }
async function waitAbortable(ms, signals) {
  if (ms <= 0) return;
  await new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); for (const s of signals) s?.removeEventListener?.('abort', done); resolve(); }
    for (const s of signals) s?.addEventListener?.('abort', done, { once: true });
  });
}
async function searchScholar(query, n, from, signal, stopFloor) {
  signal?.throwIfAborted();
  const guard = scholarGuard();
  const allowed = guard.check();
  if (!allowed.ok) throw skipScholar(allowed.reason);
  if (browserRun) throw new Error('浏览器小窗正在做别的事');
  const fp = require('./field-papers');
  const pane = browserPane();
  const controller = new AbortController();
  // Opened only for this background search: a Scholar page that fails must not leave an error window in front of the person
  // mid-survey (fifth CartPole run). The floor's mail already says it switched to the other libraries.
  const openedHere = !pane.isOpen();
  browserRun = { controller, scholar: true, stopFloor };
  try {
    await pane.show({ focus: false });
    const wait = guard.waitMs();
    if (wait > 0) {
      pane.set({ doing: '等 ' + Math.ceil(wait / 1000) + ' 秒再查 Google Scholar（查太快会被谷歌拦）' });
      await waitAbortable(wait, [signal, controller.signal]);
    }
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw skipScholar('已跳过 Google Scholar 检索');
    pane.set({ doing: '在 Google Scholar 搜论文：' + String(query).slice(0, 40) });
    guard.opened();
    // Any failure from here on stops automatic Scholar search until the person turns it back on in 设置.
    const failed = (why, shown) => {
      guard.stop(why);
      pane.set({ result: shown + '调研层已改用 OpenAlex、Semantic Scholar、arXiv 等其他论文库，不再自动查 Scholar；要恢复请到设置「调研层读论文」里重新勾选。' });
      return skipScholar(why + '，已停用自动查 Google Scholar，改用其他论文库');
    };
    let page;
    try {
      await pane.load('https://scholar.google.com/scholar?hl=en&as_ylo=' + from + '&q=' + encodeURIComponent(query));
      await pane.settle(2000 + Math.floor(Math.random() * 2000));
      signal?.throwIfAborted();
      if (controller.signal.aborted) throw skipScholar('已跳过 Google Scholar 检索');
      page = await pane.run(fp.scholarPage);
    } catch (error) {
      if (signal?.aborted || error?.stopIndex) throw error;
      throw failed('Google Scholar 页面打不开', 'Google Scholar 页面打不开。');
    }
    if (page?.blocked) {
      // Never leave the person looking at Google's robot page, and never read it as results.
      pane.view?.webContents.loadURL('about:blank').catch(() => {});
      throw failed('Google Scholar 把这台电脑当成自动访问拦了', 'Google Scholar 把这台电脑的网络当成自动访问拦了。');
    }
    if (!page) throw failed('Google Scholar 页面读不出结果', 'Google Scholar 页面读不出结果。');
    if (page.consent) throw failed('Google Scholar 要先在浏览器小窗里同意 Cookie 条款', 'Google Scholar 要先在浏览器小窗里同意 Cookie 条款。');
    // A page with no result list at all is not 「0 papers」: Scholar did not show its results (blank or half-loaded page).
    if (!page.items?.length && !page.empty) throw failed('Google Scholar 页面是空白的', 'Google Scholar 页面是空白的。');
    return fp.fromScholar(page.items || [], from).slice(0, n);
  } finally {
    pane.set({ doing: '' });
    // (6th CartPole run) a blank Scholar page read as 「0 results」 and the window stayed in front: a window this search opened is
    // always closed when it ends, found or not; the person's own browsing window is left alone.
    if (openedHere && pane.isOpen() && !pane.state.busy) try { pane.win.close(); } catch { /* already closing */ }
    browserRun = null;
  }
}

// 深度研究 for the 调研层 (deep-research.js): Gemini Deep Research uses the user's real Chrome with an isolated profile when
// installed (so Google Sign-In never blocks with "This browser or app may not be secure"), falling back to Electron BrowserPane
// or Antigravity searching the web. onStage(by): which way is being tried now.
async function researchInDepth(question, signal, onStage = () => {}, owner = {}) {
  const engine = settings.surveyEngine === 'gemini-browser' ? 'gemini' : settings.surveyEngine;
  const usable = id => agents().some(a => a.id === id) && !coolingDown(id);
  const browse = browserAgent.chainFor(usable).length ? async q => {
    if (browserRun) throw new Error('浏览器小窗正在做别的事');
    const useRealChrome = engine === 'gemini' && Boolean(findSystemChrome());
    const pane = useRealChrome ? chromePane() : browserPane();
    activeBrowserPane = pane;
    const root = path.join(app.getPath('userData'), 'browser', 'deep-research');
    const sessionFile = deepResearch.sessionPath(root, owner.folder, owner.request, engine);
    const folder = sessionFile ? path.dirname(sessionFile) : root;
    pane.downloads = folder;
    ensureBrowserBridge();
    const controller = new AbortController();
    const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    browserRun = { controller, folder, stopFloor: owner.stop };
    try {
      const spec = await browserBridge.start();
      runSignal.throwIfAborted();
      await pane.show({ focus: false });
      runSignal.throwIfAborted();
      pane.begin('深度研究：' + q.split('\n')[0].slice(0, 60));
      pane.trust({ host: deepResearch.ENGINES[engine].host, words: /发送|send|提交|submit|开始研究|start research|开始|start|确认|confirm|研究|research|继续|continue/i });
      const out = await deepResearch.viaGemini({
        question: q, signal: runSignal, sessionFile, engine, decompose: true,
        resumeUrl: url => pane.load(url),
        drive: (prompt, sig) => browserAgent.runTask({ task: '深度研究', prompt, folder, browser: spec, signal: sig, secretOf, usable,
          run: (id, text, options) => runAI(id, text, options),
          onSwitch: ({ from, to }) => pane.set({ doing: providers.provider(from.provider).name + ' 没做成，换 ' + providers.provider(to.provider).name + ' 接着做' }) }),
        read: () => pane.report(), take: () => pane.report(), say: words => pane.set({ doing: words }),
      });
      runSignal.throwIfAborted();
      pane.end('Deep Research 写完了，报告已经交给调研层。');
      return out;
    } catch (error) {
      // Floor itself was stopped: abort the whole survey; browser-only stop/close skips Deep Research so the floor falls back gracefully.
      if (signal?.aborted) {
        pane.end('已停止。');
        signal.throwIfAborted();
      }
      if (controller.signal.aborted) {
        pane.end('已跳过浏览器 Deep Research，调研层改用别的办法。');
        throw new Error('用户已停止浏览器小窗的 Deep Research');
      }
      const reason = String(error?.message || error).slice(0, 200).replace(/[。．.\s]+$/, '');
      pane.end('Deep Research 没做成：' + reason + '。调研层改用别的办法。');
      throw error;
    } finally {
      pane.trust(null);
      activeBrowserPane = browser;
      browserRun = null;
    }
  } : null;
  // Gathering information is light work (2026-11-29): Antigravity's fast model.
  const agy = usable('antigravity') ? (q, sig) => deepResearch.viaAgy({ question: q, signal: sig,
    run: (prompt, s) => runAI('antigravity', prompt, { mode: 'plan', level: 'light', model: providers.modelFor('antigravity', 'light'), signal: s,
      secret: secretOf('antigravity'), timeout: 15 * 60 * 1000, purpose: '调研层 · 联网调研' }) }) : null;
  return deepResearch.research({ question, [engine]: browse, agy, signal, onStage });
}
// AI 联网检索 for the 调研层 (ai-web-search.js): the installed AI programs that carry their own web search each take
// an angle of the question (or all of it), at the same time, on their light models. No 浏览器小窗, no search request from the person's own address.
function searchWithAIs({ goal, queries, signal, check, gradeEvidence, onEngine, folder, request, cutoff, sites = [], angles = null, dropOf } = {}) {
  const usable = id => agents().some(a => a.id === id) && !coolingDown(id);
  // Standing in for libraries that could not be reached takes one AI, not all of them.
  const engines = aiWebSearch.enginesFor(usable).slice(0, sites.length ? 1 : undefined).map(id => ({ id,
    run: (prompt, s) => runAI(id, prompt, { mode: 'search', level: 'light', model: providers.modelFor(id, 'light'), signal: s, folder, request,
      secret: secretOf(id), timeout: aiWebSearch.TIMEOUT, purpose: '调研层 · ' + aiWebSearch.NAMES[id] }) }));
  return aiWebSearch.search({ goal, queries, engines, signal, check, gradeEvidence, onEngine, cutoff, sites, angles, dropOf });
}
function stopBrowserRun() {
  const run = browserRun;
  run?.controller.abort();
  return true;
}
async function launchChromeGoogleLogin(url = 'https://gemini.google.com/app') {
  // Starting the sign-in Chrome closes the automated one, so never do it while Deep Research is driving it.
  if (browserRun && activeBrowserPane === chromeBrowser && chromeBrowser) return { ok: false, error: '深度研究正在用 Chrome，等它做完再登录' };
  if (!findSystemChrome()) return { ok: false, error: '电脑上没找到 Google Chrome 或 Microsoft Edge，请先安装 Chrome' };
  const res = await chromePane().launchCleanSignIn(url);
  return { ok: true, browserName: res.browserName };
}
function registerBrowser() {
  handle('browser:open', async () => { await browserPane().show(); return true; });
  handle('browser:chrome-login', async (url) => launchChromeGoogleLogin(typeof url === 'string' && url ? url : 'https://gemini.google.com/app'));
  barHandle('browserbar:go', text => browserPane().go(text));
  barHandle('browserbar:back', () => browserPane().back());
  barHandle('browserbar:forward', () => browserPane().forward());
  barHandle('browserbar:task', text => { browserTask(text); return true; });
  barHandle('browserbar:stop', stopBrowserRun);
  barHandle('browserbar:hold', on => { browserPane().hold(on); return true; });
  barHandle('browserbar:reply', text => { browserPane().reply(text); return true; });
  barHandle('browserbar:folder', () => {
    const folder = browserPane().downloads;
    if (fs.existsSync(folder)) shell.openPath(folder);
    return true;
  });
  barHandle('browserbar:snapshot', async () => {
    const pane = browserPane();
    const proj = settings.project && fs.existsSync(settings.project) ? { root: settings.project, parts: ['资料室'] } : pane.downloads;
    const saved = await pane.saveSnapshot(proj);
    pane.set({ result: '已存资料笔记：' + path.basename(saved.file) });
    return { ok: true, file: path.basename(saved.file), title: saved.title, chars: saved.chars };
  });
  // Google blocked this window: open the same page in the person's own browser (their usual sign-ins usually get through).
  barHandle('browserbar:open-outside', async () => {
    const url = browserPane().view?.webContents.getURL() || '';
    if (!/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });
  barHandle('browserbar:chrome-login', async () => {
    const res = await launchChromeGoogleLogin('https://gemini.google.com/app');
    const pane = browserPane();
    pane.set({
      result: res.ok
        ? '已打开纯净版 ' + res.browserName + '（独立资料夹，不碰你日常浏览器）。请在里面登录 Google 看到 Gemini 后关闭它，之后深度研究会自动复用这个登录状态。'
        : res.error,
    });
    return res;
  });
}

function createWindow() {
  const linux = process.platform === 'linux';
  // what shows before the page has painted: the page's own --bg (tokens.css), so a dark start is black and never flashes
  const backgroundColor = require('electron').nativeTheme.shouldUseDarkColors ? '#000000' : linux ? '#f7f5f0' : '#f7f7f5';
  window = new BrowserWindow({
    width: 1120, height: 760, minWidth: 820, minHeight: 560, title: 'Super Agent', show: false, backgroundColor,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false,
    },
  });
  let shown = false;
  const showMain = () => {
    if (shown) return;
    shown = true;
    window.show();
    budget?.update();
  };
  // On Linux the hidden compositor can delay ready-to-show after the home page already accepts input.
  if (linux) window.webContents.once('dom-ready', showMain);
  window.once('ready-to-show', showMain);
  window.on('close', event => holdUpdates(event) || holdClose(event));
  // a real click, tap or key in the page: the only thing that lets a card in the chat box be answered (chat-ask.js)
  window.webContents.on('input-event', (_event, input) => { if (require('./chat-ask').REAL_INPUT.test(input?.type || '')) chatAsk.input(); });
  window.webContents.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) chatAsk.ready(null); });
  window.on('closed', () => chatAsk.cancelAll());
  deskIsle?.watch(window);
  window.on('blur', () => { if (awaySince === null) awaySince = Date.now(); });
  window.on('focus', () => welcomeBack());
  window.loadFile(PAGE);
}

// macOS: an app opened from the Finder lacks the terminal's PATH, so the AI programs the user installed look missing (shell-env.js).
// Read once from the login shell before anything looks for a program. Tests and development keep the PATH they were started with.
const loginEnv = app.isPackaged || process.env.SUPER_AGENT_LOGIN_ENV === '1'
  ? adoptLoginEnv().catch(() => null) : Promise.resolve(null);
// The window does not wait for that shell (a slow one kept it away for seconds, 2026-12-23): it opens and draws the projects first.
// Whatever starts a program waits (handle, runAI, resumeWork); until then the page says the AIs are being checked.
let loginRead = false;
let settingsLoaded;
const settingsReady = new Promise(resolve => { settingsLoaded = resolve; });
const aiKnown = app.whenReady().then(() => loginEnv).then(() => settingsReady).then(() => syncCliLogins()).catch(() => {})
  .then(() => { loginRead = true; send('providers:broken', {}); });

app.whenReady().then(async () => {
  if (process.platform !== 'win32' && !loginRead) addUsualFolders();   // Python for the project list, before the login shell has answered
  harden();
  registerBrowser();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu', label: '编辑' },
  ]));
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
  settingsLoaded();
  planner.rememberModelsIn(path.join(app.getPath('userData'), 'models-turned-down.json'));
  secrets = new Secrets(path.join(app.getPath('userData'), 'keys.json'), safeStorage);
  let python = findPython();
  if (!python) { await loginEnv; python = findPython(); }   // only the login shell knows where it is
  aiKnown.then(() => { python = findPython() || python; });   // the project's own checks run with the Python its terminal has
  backend = python ? new Backend({ python, repository: bundled ? bundled.backend : repositoryRoot(),
    dataDir: path.join(app.getPath('userData'), 'data') }) : null;
  const pty = require('node-pty');
  terminals = new Terminals(pty, {
    onData: (id, data) => { const f = followed.get(id); if (f) f.feed(data); else send('terminal:data', { id, data }); },
    onExit: (id, code) => {
      let providerId = null;
      for (const [p, t] of terminalOf) if (t === id) { providerId = p; terminalOf.delete(p); }
      stopWatching(id);
      const f = followed.get(id);
      if (f) { followed.delete(id); f.exit(code); return; }
      if (providerId === 'claude' || providerId === 'codex') {
        syncCliLogins({ onlyProvider: providerId, allowOffline: true }).catch(() => {}).finally(() => send('terminal:exit', { id, code }));
        return;
      }
      send('terminal:exit', { id, code });
    },
  });
  const call = (method, params) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    return requireBackend().request(method, { folder: project.folder, ...params });
  };
  boardHistory = new (require('./board-history').History)(path.join(app.getPath('userData'), 'board-history.json'));
  modelSamples = new (require('./model-samples').Samples)(path.join(app.getPath('userData'), 'model-samples.json'));
  usage = new Usage(path.join(app.getPath('userData'), 'usage.json'));
  { const { QuotaUsage, ShadowLog } = require('./quota-value');
    quotaUsage = new QuotaUsage(path.join(app.getPath('userData'), 'quota-usage.json'));
    costs.useQuotaUsage(quotaUsage);   // dispatch counts a model that eats a lot of quota as dearer (costs.quotaBurn)
    shadowLog = new ShadowLog(path.join(app.getPath('userData'), 'dispatch-shadow.jsonl')); }
  budget = new MonthlyBudget(path.join(app.getPath('userData'), 'budget.json'), {
    runs: () => usage.runs,
    changed: () => { send('budget:changed', budget.view()); tellPhone('settings', null); },
    warn: words => { send('budget:warning', words); calmNotify(null, 'wait_person', '本月预算提醒', words); },
  });
  let lastBudget = budget.totals();
  setInterval(() => {
    const totals = budget.totals();
    if (totals.month !== lastBudget.month || totals.spent !== lastBudget.spent || totals.reserved !== lastBudget.reserved) budget.update();
    lastBudget = totals;
  }, 30000).unref();
  scorecard = new costs.Scorecard(path.join(app.getPath('userData'), 'scorecard.json'));
  track = new trackRecord.TrackRecord(path.join(app.getPath('userData'), 'track-record.json'));
  modelChoices = new (require('./model-choices').ModelChoices)(path.join(app.getPath('userData'), 'model-choices.json'));
  localLibrary = new library.LocalLibrary(path.join(app.getPath('userData'), 'modules'));
  roleStore = new customRoles.RoleStore(path.join(app.getPath('userData'), 'custom-roles.json'));
  habitStore = new habits.HabitStore(path.join(app.getPath('userData'), 'habits.json'));
  memory = new Memory(path.join(app.getPath('userData'), 'memory.json'));
  projectStore = new ProjectStore(path.join(app.getPath('userData'), 'projects-coord.json'));
  heldWork = new HeldWork(path.join(app.getPath('userData'), 'held-work.json'), { changed: (folder, request) => send('floors:changed', { folder, request }) });
  swarmStore = new SwarmStore(path.join(app.getPath('userData'), 'swarm.json'));
  tuningStore = new requestTuning.TuningStore(path.join(app.getPath('userData'), 'request-tuning.json'));
  for (const folder of settings.projects) { try { importVerifiedLessons(folder); } catch { /* a vault can be offline */ } }
  github = new GitHub({ toolsDir: path.join(app.getPath('userData'), 'tools'), store: path.join(app.getPath('userData'), 'github.json'),
    resolve: resolveProgram,
    download: async url => {
      const res = await net.fetch(url);
      if (!res.ok) throw new Error('下载没有成功');
      return Buffer.from(await res.arrayBuffer());
    } });
  // a private GitHub repository named as reading material opens through the account signed in to here (github-source.js)
  require('./github-source').useAccount(args => github.api(args));
  quotaStarts = { file: path.join(app.getPath('userData'), 'quota-start.json'), data: {} };
  try { quotaStarts.data = JSON.parse(fs.readFileSync(quotaStarts.file, 'utf8')) || {}; } catch { quotaStarts.data = {}; }
  launches = new launch.Launches({
    openUrl: url => shell.openExternal(url), openFile: file => shell.openPath(file),
    onChange: (request, view) => send('launch:changed', { request, view }),
  });
  previewLaunches = new launch.Launches({
    openUrl: url => shell.openExternal(url), openFile: file => shell.openPath(file),
    onChange: (key, view) => send('preview:changed', { key, view }),
  });
  artifacts = new preview.ArtifactStore(path.join(app.getPath('userData'), 'artifacts'), {
    electron: { BrowserWindow, session },
  });
  attachments = new attachmentsMod.AttachmentStore(path.join(app.getPath('userData'), 'attachments'));
  arenaStore = new arena.ArenaStore(path.join(app.getPath('userData'), 'arenas'));
  // SUPER_AGENT_OFFLINE=1 (tests): the public library is never downloaded; only what is already cached is used.
  const offline = process.env.SUPER_AGENT_OFFLINE === '1' ? { fetch: async () => { throw new Error('offline'); } } : {};
  catalog = new library.PublicCatalog(path.join(app.getPath('userData'), 'catalog'), offline);
  libraryTexts = new LibraryTexts({ dir: path.join(app.getPath('userData'), 'catalog', 'texts'), catalog, localLibrary, team: () => (roleStore ? roleStore.list() : []) });
  libraryTexts.sync();   // in the background, so the first step already finds it
  publicShares = new (require('./public-shares').PublicShares)(path.join(app.getPath('userData'), 'public-shares.json'), {
    runAi: async prompt => {
      const answer = await quickAnswer(prompt, { purpose: '填写公共分享说明', timeout: 60000 });
      if (answer === null) throw new Error('请先连接一家 AI，自动填写分享说明');
      return answer;
    },
    transport: {
      upload: (type, content, submission, via) => ({ module: share.upload, role: share.uploadRole, lesson: share.uploadLesson })[type](content,
        { resolve: resolveProgram, submission, inbox: yugongInbox(), via }),
      inspect: receipt => share.inspect(receipt, { resolve: resolveProgram, publicRead: publicGitHub }),
      resubmit: (receipt, submission) => share.resubmit(receipt, submission, { resolve: resolveProgram, publicRead: publicGitHub, inbox: yugongInbox() }),
    },
    confirm: async (message, detail) => (await askDialog.showMessageBox(window, { type: 'question', message, detail,
      buttons: ['确认公开', '先不了'], defaultId: 1, cancelId: 1, noLink: true })).response === 0,
    autoFix: async words => {
      const held = await checkPublic(words);
      if (held === require('./share-offers').UNCHECKED) throw new Error(held);   // no AI to look right now: the next round tries again
      return held;
    },
    tell: tellShares,
  });
  shareOffers = createShareOffers();
  const followShares = () => { if (publicShares.open && process.env.SUPER_AGENT_OFFLINE !== '1') publicShares.refresh().catch(() => {}); };
  setTimeout(followShares, 90 * 1000).unref();
  setInterval(followShares, 30 * 60 * 1000).unref();
  permits = new PermitStore(path.join(app.getPath('userData'), 'permits.json'));
  notifier = new Notifier({
    Notification,
    isFocused: () => Boolean(window && !window.isDestroyed() && window.isFocused()),
    onOpen: ({ folder, request }) => {
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      send('notify:open', { folder, request });
    },
  });
  worker = new Worker({
    call: (method, params) => {
      if (params && params.folder) return requireBackend().request(method, params);
      return call(method, params);
    },
    run: runAI, floorManager: () => building?.manager, workRoot: path.join(app.getPath('userData'), 'work'), secretOf, reuse: reusePackages,
    held: throttledProviders,
    helpers: rescueHelpers,
    helperOrders: list => costs.helperOrders(list, scorecard?.cells, settings.dispatchMode, { quotas: liveQuota.forRouting(quota.LIVE) }),
    escalateModel: step => costs.escalateWrite(step, {
      modelFor: providers.modelFor,
      raiseEffort: providers.raiseEffort,
      feasible: job => feasibleJob(job, 'write'),
      mode: settings.dispatchMode,
    }),
    workEffort: workEffortFor,
    // the AI the person named for this module's step (the outline's drums after the start, /model 模块2): known before the step begins,
    // so the work is recorded under the AI that really did it and its checker is another one
    named: ({ request, module, action }) => {
      const want = requestTuning.overrideFor(tuningOf(request), action === 'review' ? 'check' : 'code', 'module:' + module + (action === 'review' ? ':check' : ''));
      if (!want.provider) return null;
      const id = providers.canonical(want.provider);
      if (!(settings.available || []).includes(id) || coolingDown(id)) return null;
      return { provider: id, model: want.model ?? (providers.MODELS[id] ? providers.modelFor(id, 'normal') : null) };
    },
    extraRunningProviders: () => swarmRouter.activeProviders(),
    // Every module step: the model and thinking level from its difficulty and task type (providers.levelForTask / effortForTask).
    // Only a /swarm request is also spread over other AIs when the planned one is busy or low (2026-12-16, the user).
    pickJob: ({ step, active = null, exclude = [] }) => {
      if (!step || step.role || step.fixed_dispatch || step.fixedDispatch || step.pinned) return null;
      if (step.action !== 'write' && step.action !== 'review') return null;
      const available = agents([step.provider]).map(a => a.id);
      if (!available.length) return null;
      const role = step.action === 'review' ? 'review' : 'write';
      const level = providers.levelForTask(role, step.level);
      const held = new Set(throttledProviders());
      const cool = new Set(available.filter(id => coolingDown(id)));
      // the quota will not last to the end of this request: the later steps go to the AI quota-plan.js set aside for them
      const swap = active?.request ? quotaPlan?.swapFor(active.request, step.module, role, providers.canonical(step.provider || ''), exclude) : null;
      const picked = swarmRouter.pick({
        role,
        level,
        stage: role,
        exclude: [...(Array.isArray(exclude) ? exclude : []), ...(role === 'write' ? serverless(step.prompt, exclude) : [])],   // a server is needed: one that can use it
        preferred: swap?.to || step.provider || null,
        mode: settings.dispatchMode,
        quotas: liveQuota.forRouting(quota.LIVE),
        available,
        coolingDown: cool,
        held,
        modelFor: (id, lvl) => providers.modelFor(id, lvl),
        feasible: job => feasibleJob(job, role),
        spread: Boolean(active?.request && swarmFor(active.request)),
      });
      if (!picked) return null;
      if (swap && picked.provider === swap.to) {
        quotaPlan.tell(swap);
        return { ...picked, reason: providers.provider(swap.from).name + ' 的额度不够做完，提前换过来' };
      }
      const keepPlannedModel = !picked.spreadFrom && step.provider && picked.provider === providers.canonical(step.provider) && step.model;
      return keepPlannedModel ? { ...picked, model: step.model } : picked;
    },
    preflight: ({ request, module, cwd, files, commit, folder, trials }) => preflight.run({
      cwd, files, python, gatesFrom: folder, trials,
      webCheck: (folder, touched) => artifacts.capture(request, module, folder, touched, { commit, trials }),
    }),
    stageRefs: (request, cwd, prompt, module) => attachments.stageInto(request, cwd) + require('./preview-points').stage(artifacts, request, module, cwd, prompt),
    // Local files the project lists in .worktreeinclude are copied into the AI's work copy. Keys and passwords never are.
    syncIncludes: (ws, folder, targetDir) => ws.syncLocalIncludes(folder, targetDir),
    placeReviewPreview: (request, module, snapshotDir) => artifacts.placeForReview(request, module, snapshotDir),
    gotchasFor: folder => memory.matchGotchas(folder, '', { limit: 5 }).map(g => g.text),
    lessonsFor: ids => libraryShelf.lessonsText(ids, publicLesson),
    briefFor: (folder, query) => projectStore ? projectStore.workerBrief(folder, query) : '',
    layeredContextFor: ({ folder, query, moduleQuery, targetPaths }) => {
      const repoFacts = contextRules.readRepoFacts(folder);
      const pathRules = contextRules.matchPathRules(contextRules.readPathRules(folder), targetPaths);
      const task = [moduleQuery, query].filter(Boolean).join(' ');
      const projectBrief = projectStore ? projectStore.workerBrief(folder, task) : '';
      const gotchas = memory
        ? memory.matchGotchas(folder, task, { moduleName: moduleQuery || '', limit: 5, recordHit: true }).map(g => g.text)
        : [];
      const base = contextRules.composeLayeredContext({ repoFacts, matchedRules: pathRules, projectBrief, gotchas });
      const guild = neighborhoodGuild.collectGuildContext({
        currentFolder: folder,
        query: moduleQuery || query,
        projects: settings ? settings.projects : [],
        lessonsFor: f => guildLessons(f),
        localLibrary,
      });
      return base + guild;
    },
    serverHolds: { held: o => serverTools?.held(serverTools.scopeOf(o)) || null, hold: (o, commit) => { const s = serverTools?.scopeOf(o); if (s && (commit || serverTools.held(s))) serverTools.hold(s, commit); } },
    selfLook: true,   // 界面做完自己看一眼截图再改 (2026-12-23, the user)
    finalCheck: true,   // 成品检查: a fresh AI looks at the whole finished product (2026-12-22, the user)
    maxParallelFor: folder => (projectStore ? projectStore.get(folder).pacing.maxParallel : null),
    swarmFor,   // /swarm N: N modules of one request at once; without it one at a time
    // 写代码的 AI 发现的别的事（request-scope.js）：不塞进这条需求，合成总管对话里的一张勾选卡片，人勾了才另开
    onOutOfScope: async ({ request, folder, name, items }) => {
      if (!folder || !projectStore) return;
      const item = await requireBackend().request('request.get', { folder, request }).catch(() => null);
      const title = String(item?.text || name || '这条需求').split(/\r?\n/)[0];
      const card = projectStore.addScopeSuggestions(folder, request, title, items.map(x => requestScope.suggestion(x, name)),
        { maxCard: requestScope.MAX_CARD, cardText: requestScope.cardText });
      if (card) send('coordinator:changed', { folder });
    },
    onNewModule: missingModule,   // 大纲漏了的模块：自己补上，说一声；明显多花或改变目标时先问（outline-gaps.js）
    onModuleVerified: async ({ request, folder, module: idx }) => {
      if (!folder) return;
      const st = await requireBackend().request('work.state', { folder, request }).catch(() => null);
      const m = st && st.modules && st.modules[idx];
      if (!m || !m.steps || !['accepting', 'done'].includes(m.state)) return;
      await designs?.captureModule({folder, request, module: idx, model: m}).catch(error => {
        projectStore.appendMessage(folder, {role: 'coordinator', kind: 'note', text: '这次设计稿还没存好，请在版本墙点「加一版」重试。'});
        send('coordinator:changed', {folder});
      });
      if (scorecard) scorecard.record(costs.sampleOf(request, m));   // 成绩单: who wrote it, how it went
      if (!memory) return;
      const distilled = require('./experience').extractFromModuleSteps(m);
      for (const lesson of distilled) {
        if (!memory.noteGotcha(folder, lesson, lesson.source || 'verified')) continue;
        for (const expert of building.experts.match(folder, request, 'build', m.name)) building.experts.learn(expert.id, lesson.text);
        obsidian.writeLesson(settings.notesVault(folder), path.basename(folder), lesson.text);
      }
    },
    onEvent: (kind, payload) => {
      if (kind !== 'progress') scheduleNotes(payload.request);
      if (kind === 'progress') {
        sendProgress('work:event', 'work:' + payload.request, { kind, ...payload });
        return;
      }
      clearProgress('work:' + payload.request);
      const active = worker.current(payload.request);
      const folder = active ? active.folder : projectInfo()?.folder;
      if (kind === 'changed' || kind === 'paused') { saveAccepted(payload.request, folder); quotaPlan?.soon(); }
      // Finished: the user looks once and puts it into the project folder with one click (also with 省心托管), never by itself.
      if (kind === 'paused' && payload.action === 'finished') permits.finished(payload.request);
      // a project on GitHub: the finished change goes on its own branch as a pull request by itself; 合并 is the user's
      if (kind === 'paused' && payload.action === 'finished' && folder && github.link(folder)) {
        deliverToGitHub(folder, payload.request).catch(() => {});
      }
      const muted = projectStore && folder && projectStore.get(folder).pacing.notifyMode === 'quiet';   // 「免打扰」 in the project coordinator
      const tell = () => {
        if (muted) return;
        notifier.tell(kind, { folder, request: payload.request, action: payload.action, reason: payload.reason || payload.message,
          ...(payload.decisions ? { decisions: payload.decisions } : {}) });
      };
      // a module that stopped on something the app can mend by itself is told only when that did not work (trouble-actions.js)
      const mending = troubles?.work(folder, payload.request) || Promise.resolve(false);
      mending.catch(() => false).then(quiet => {
        if (quiet && !(kind === 'paused' && payload.action !== 'blocked')) return;
        if (kind === 'paused' || kind === 'error') tell();
        if (payload.action === 'blocked' && troubles.of(payload.request)) return;   // its card, with the picture, says it in the conversation (card-push.js)
        return recordWorkerSummary(folder, kind, payload);   // the project coordinator's log only; the notifier above already told the person
      }).catch(() => {});
      send('work:event', { kind, ...payload });
      tellPhone('work', payload.request);
      stayAwake();
    },
    // The approval ran out (2 hours, or the project's 7 days): go on by itself when another approval still covers it, else ask.
    askAgain: async (request, folder) => {
      let permit = permits.covering(folder, request);
      if (!permit) {
        permit = await askAgainScope(folder, request);
        if (!permit) return false;
      }
      await requireBackend().request('work.start', { folder, request, ...PermitStore.ledger(permit) });
      return true;
    },
  });
  worker.sessions = new AiSessions(path.join(app.getPath('userData'), 'ai-sessions.json'));   // the same AI goes on in its own session
  registerActions();
  patrol = new Patrol(path.join(app.getPath('userData'), 'patrol.json'), {
    read: async () => {
      const projects = [], disks = new Map();
      const working = worker.current();
      for (const folder of settings.projects) {
        const steps = working.filter(w => w.folder === folder && !w.stopping).flatMap(w => w.steps.map(s => ({ ...s, request: w.request })));
        steps.push(...[...activeOfficeSteps].filter(s => s.folder === folder));
        const training = [];
        for (const f of building.floors.list(folder)) for (const request of f.requests) {
          if (f.template !== 'research' || !building.research.running(request)) continue;
          const r = building.research.get(request)?.rounds.at(-1);
          if (r?.step === 'run' && r.run?.job && !r.run.job.ended) training.push({ request, name: r.run.machine, job: r.run.job.token,
            lastSeen: r.run.checkedAt || r.run.startedAt });
        }
        const checks = [...worker.gateFingerprints.values()].filter(c => c.folder === folder)
          .map(c => ({ ...c, signature: c.fp }));
        projects.push({ folder, steps, training, checks });
        try {
          const [stat, volume] = await Promise.all([fs.promises.stat(folder), fs.promises.statfs(folder)]);
          if (!disks.has(stat.dev)) disks.set(stat.dev, { device: stat.dev, folder, total: volume.blocks * volume.bsize, free: volume.bavail * volume.bsize });
        } catch { /* an offline volume supplies no evidence */ }
      }
      const quotas = liveQuota.lowReadings()
        .filter(q => settings.available.includes(q.id))
        .map(q => ({ ...q, name: providers.provider(q.id).name }));
      return { projects, disks: [...disks.values()], quotas };
    },
    report: i => calmNotify(i.folder, 'wait_person', '巡查发现需要你看一下', i.text),
    changed: (items,revised) => { send('patrol:changed', {items,at:patrol.at,revised}); if (revised) tellPhone('settings', null); },
  });
  const check = () => patrol.check().catch(() => {});
  setInterval(check, 60000).unref();
  const clean = () => cleaner.tick().catch(() => {});
  setInterval(clean, 60000).unref();
  setInterval(()=>building?.maintain?.().catch(()=>{}),60000).unref();
  setInterval(() => remindSnoozed().catch(() => {}), 60000).unref();
  setInterval(() => watchPrs().catch(() => {}), 2 * 60000).unref();
  setInterval(cardPushSoon, 60000).unref();   // what no event announces (a floor's verdict written by itself) is still sent within a minute
  setInterval(() => pushward?.soon(), 60000).unref();   // 灵动岛: what no event announces still reaches the phone within a minute or two
  clean(); check(); remindSnoozed().catch(() => {}); cardPushSoon();
  const appUpdateMod = require('./app-update');
  const appUpdater = new appUpdateMod.AppUpdater({
    currentVersion: app.getVersion(),
    cacheFile: path.join(app.getPath('userData'), 'app-update.json'),
    fetcher: updateFetch,
  });
  appUpdateMod.register({
    updater: appUpdater,
    handle,
    send,
    shell,
    downloadsDir: () => app.getPath('downloads'),
  });
  deskIsle = require('./desk-isle').register({ handle, send, getWindow: () => window, settings, asks: chatAsk, electron: { BrowserWindow, ipcMain, screen } });
  createWindow();
  budget.update();
  aiKnown.then(resumeWork);
  window.once('ready-to-show', () => {
    appUpdater.check({ force: false }).then(v => { if (v.hasUpdate) send('app-update:changed', v); }).catch(() => {});
    aiKnown.then(checkCutOffUpdates).catch(() => {}).finally(() => {
      // every chosen AI is started once with --version, so work is never handed to one that cannot start
      Promise.all(settings.available.map(id => providers.detect(id, { latest: false }).catch(() => null)))
        .then(found => { noteDetected(found.filter(Boolean)); if (brokenAI.size) send('providers:broken', {}); });
    });
  });
});

app.on('window-all-closed', () => app.quit());
// macOS, a click on the Dock icon: the system brings a minimized window back only when no other window shows, and the capsule on the
// desktop (desk-isle.js) is one
app.on('activate', () => { if (window && !window.isDestroyed() && window.isMinimized()) window.restore(); });
app.on('before-quit', event => {
  if (holdUpdates(event)) return;
  budget?.cancelWaiting();
  if (holdClose(event)) return;
  cleaner?.stop();
  building?.recurring?.stop();
  building?.horizon?.stop();
  building?.member?.close().catch(() => {});
  for (const key of [...progressPending.keys()]) clearProgress(key);
  for (const controller of planning.values()) controller.abort();
  for (const controller of arenaControllers.values()) controller.abort();
  browserRun?.controller.abort();
  serverTools?.close();
  browserBridge?.stop();
  chromeBrowser?.close().catch(() => {});
  if (terminals) terminals.closeAll();
  if (launches) launches.stopAll();
  if (previewLaunches) previewLaunches.stopAll();
  if (works) works.stopAll();
  if (tailnet) tailnet.stop();
  if (phone) phone.stop().catch(() => {});
  if (backend) backend.stop();
});
