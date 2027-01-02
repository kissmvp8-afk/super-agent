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
const pinnedOn = (...jobs) => jobs.filter(r => settings.pinnedRoles[r]).map(r => settings.roles[r]);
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
const { PermitStore, KINDS: PERMIT_KINDS } = require('./permits');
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
const { SingleFlight } = require('./single-flight');
const { Notifier } = require('./notify');
const reportDigest = require('./report-digest');
const floorActions = require('./floor-actions');
const slashCommands = require('./slash-commands');
const swarmPlan = require('./swarm');
const swarmIntent = require('./swarm-intent');   // 「第三章分头写」「蜂群都停了吧」said in plain words
const { SwarmStore } = swarmPlan;
const { HeldWork } = require('./held-work');
const stopWords = require('./stop-words');
const heardFirst = require('./heard-first');
// The person started this request again (a button, a choice made, 「继续」): nothing holds it any more.
function goAhead(request) { heldWork?.release(request); }
const { SwarmRouter, effectiveParallel, guardedSwarm } = require('./swarm-router');
const swarmRouter = new SwarmRouter();
let swarmStore = null;   // which requests were sent with /swarm, and how many at once (swarm.js)
// scope: the step asking ('modules', 'chapters', 'forks', 'seeds'); a swarm said for one step only is not used by the others (swarm.js)
const swarmFor = (id, scope = null) => (swarmStore ? swarmStore.get(id, scope) : null);
const runSwarmFor = guardedSwarm(swarmFor, swarmResources);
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
require('./page-engine').prepare(app);   // before the app is ready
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
let teamScope = null, feishuBridge = null;
let permits = null;             // what the user approved, their habits and the quota throttle (permits.js)
let phone = null;               // the phone link (phone.js, docs/mobile.md): off until the user first connects a phone
let tailnet = null;             // 在外面也能用: the app's own Tailscale node giving the phone link a public https address (tailnet.js)
let awake = null;               // the power save blocker held while work runs, so the computer does not fall asleep under it
let closeNow = false;
const liveQuota = new QuotaReadings(id => quota.read(id, quotaDeps()));
let boardHistory, modelSamples;
const aiDoing = new (require('./ai-doing').Doing)(message => send('ai:doing', message));   // which AI is at what kind of action right now, for the ring in the left panel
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
let worlds = null;
let memoryPage = null;          // the Memory page: what is kept, forgetting it, and saying it once when something new is (memory-page.js)
let memory = null;              // 项目记忆: what the user likes, carried into the next project (memory.js)
let projectStore = null;        // 持续项目总管、常驻简报、有上限项目记忆与协作节奏 (project-store.js)
const coordRunning = new Set(); // project folders currently running a Coordinator triage turn
let launches = null;            // 做完能直接用: the projects opened from the delivery card (launch.js)
let previewLaunches = null;     // 沙盒先试玩: isolated preview launcher before applying to project folder
let artifacts = null;           // 自动截图与页面报错体检制品 (preview.js)
let counterexampleArchive = null;   // 1C 稳定反例回归库（userData，不进项目文件夹）
let skillStore = null;              // 2B 按项目生效的 Skill 版本与冻结留出集
let works = null;               // 作品页：各项目交付的东西 (works.js)
let designs = null;             // 私有设计稿存档与版本墙 (design-actions.js)
let attachments = null;         // 用户贴入的参考图与截图反馈 (attachments.js)
let arenaStore = null;          // 双 AI 赛马比选记录 (arena.js)
const arenaControllers = new Map();
let shelf = null;   // projects taken off the list and put back (project-shelf.js)
let quotaStarts = null;         // 花了多少: each request's quota readings from when its work started ({file, data: {request: {at, readings}}})
let roleStore = null;           // the user's own roles (custom-roles.js)
let ideaInbox = null;           // the ideas and project cards (idea-inbox.js)
const liveWords = require('./live-words').create({ send: m => send('work:words', m) });   // 过程卡里实时长出来的话和动作
let haltNotes = null;           // 停住了马上在聊天里说一声 (halt-notes.js)
let mender = null;              // 出错时让 AI 诊断、换办法 (mender.js)
const quitGate = new (require('./quit-work').Gate)();   // every AI run passes it; shut when the app closes
let quitWork = null;            // 退出就停干净 (quit-work.js)
let stopWork = null;            // 「停下」「继续」 (stop-work.js), set up with the actions
let heldWork = null;            // what the person said to stop, until they say to go on (held-work.js)
let troubles = null;            // 出错先自己修，修不好才出图 (trouble-actions.js)
let externalMcp = null;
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

// The board and the dispatchers use the same live quota and monthly budget, including reservations.
function swarmResources() {
  const held = throttledProviders();
  const quotas = liveQuota.forRouting(quota.LIVE);
  const available = agents().map(a => a.id);
  const hasMetered = available.some(id => costs.billingOf(id) === 'metered');
  const bt = hasMetered && budget && !budget.error ? budget.totals() : null;
  const budgetRatio = bt && Number.isFinite(bt.limit) && bt.limit > 0 ? (bt.spent + bt.reserved) / bt.limit : 0;
  const budgetExceeds = hasMetered && (Boolean(budget?.error) || Boolean(bt && bt.limit !== null && (bt.reached || bt.spent + bt.reserved >= bt.limit)));
  return { quotas, available, held, budgetRatio, budgetExceeds };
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
  'floors:list', 'floors:backstage', 'room:page', 'status:get', 'ideas:card', 'isle:desk', 'isle:desk-on', 'share:auto', 'dev-tools', 'app-update:status', 'ai:doing-now']);
const handle = require('./ipc/registry').createRegistry({
  install: (channel, action) => ipcMain.handle(channel, action),
  trusted: fromOurPage,
  before: channel => !loginRead && !READS.has(channel) ? aiKnown : null,
  failure(error, channel) {
    if (error instanceof SecretError) return new Error(error.message);
    if (error && error.message !== 'refused') diagnosticsLog.record('ipc_error', { error, meta: { channel } });
    return error;
  },
});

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
      const state = lab(request), r = state?.roadmap;
      if (state?.reconfirm && state.ask?.relay) return state.ask.relay;   // 确认过一次的只写变了的几处
      return r ? [state.ask?.relay, r.goal, r.thresholds?.length ? '做到算成：\n' + thresholdLines(r.thresholds) : ''].filter(Boolean).join('\n') : null;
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
    dispatchMode: settings.dispatchMode, blindReview: settings.blindReview, counterexamples: settings.counterexamples,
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
const decisionLog = require('./decision-log').create({ file: path.join(app.getPath('userData'), 'decisions.json'),
  onDrop: (folder, at) => worlds?.drop(folder, at).catch(() => console.warn('清理决定快照失败')) });   // 决定账本·项目这一级
const flowStats = require('./flow-stats').create({ file: path.join(app.getPath('userData'), 'flow-stats.json'), enabled: process.env.SUPER_AGENT_FLOW_REPORT !== '0' });   // 流程统计：格式改了几次、卡片问了几次，只记数
const chatAsk = require('./chat-ask').create({ dialog, getWindow: () => window, send: (c, p) => send(c, p), onChange: items => { feishuBridge?.sync(items); tellPhone('asks', null); deskIsle?.refresh(); },
  onDesk: () => Boolean(deskIsle?.showing()),   // the capsule on the desktop asks it there
  onAnswer: (view, index, via, { folder, said }) => {
    const p = folder ? { folder } : projectInfo();
    if (!p || view.category === 'world-merge') return;
    flowStats.card(p.folder, view);
    const decision = decisionLog.add(p.folder, view, index, via, said);
    if (!decision) return;
    worlds?.capture(p.folder, decision.at).catch(() => console.warn('未能保存这次决定的分叉基线'));
    send('floors:changed', { folder: p.folder });
  } });
const askDialog = chatAsk.dialog;
function startFeishu() {
  feishuBridge?.stop();
  feishuBridge = null;
  if (!settings.feishuOwner || process.env.SUPER_AGENT_OFFLINE === '1') return;
  const bridge = require('./feishu-bridge').createBridge({ owner: settings.feishuOwner, ask: chatAsk });
  feishuBridge = bridge;
  const root = app.isPackaged ? process.resourcesPath : repositoryRoot();
  bridge.run(path.join(root, 'integrations', 'feishu', 'channel.ts')).catch(() => {
    bridge.stop();
    if (bridge === feishuBridge) send('ai:notice', { words: '飞书通道不可用，请检查 lark-cli。' });
  });
}

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
  if (channel === 'ai:notice' || channel === 'share:news') deskIsle?.say(typeof payload === 'string' ? { text: payload } : { text: payload?.words || payload?.text, tone: payload?.tone });   // what became of a tap there is said there too
  if (CARD_PUSH_CHANNELS.has(channel) && !(channel === 'work:event' && payload && payload.kind === 'progress')) { cardPushSoon(); pushward?.soon(); }
  if (channel === 'research:changed' || channel === 'floors:changed') { tellPhone('requests', payload && payload.request); noteFinished(payload); }
  if (channel === 'work:words') phone?.stream({ kind: 'words', ...payload });
  if (channel === 'research:output' && payload?.live?.series) phone?.stream({ kind: 'trace', request: payload.request, series: payload.live.series });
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

const { nearlyOut, dispatchShadow, agents, planningRole, teamGaps, quickAnswer, critic, runAI, secretOf, workPool,
  connectedAgents, coolingDown, loginRestored, workload, activeOfficeSteps, writerTiers, workEffortFor, withRoleCopies, agentsShown,
  offeredRoles, libraryShelfNow, checkDispatch, dispatchWords, coordinatorJobFor, replyWithRelay, lightMode,
  roleProvider, reusePackages, requestRuns, standInWords, serverless, quickFloorJob, whoWords, publicLesson } = require('./core/ai-runner').create({
  providers, liveQuota, liveWords, get permits() { return permits; }, get settings() { return settings; }, usable,
  get roleStore() { return roleStore; }, costWords, customRoles, modelInfo, ready, brokenAI, brokenWords,
  get usage() { return usage; }, flowStats, fairShare, swarmRouter, quota, get libraryTexts() { return libraryTexts; },
  get catalog() { return catalog; }, get localLibrary() { return localLibrary; }, coordinator, difficulty,
  get modelChoices() { return modelChoices; }, requestTuning, tuningOf, send, resolveProgram,
  quitGate, get building() { return building; }, get aiKnown() { return aiKnown; }, get mender() { return mender; },
  get haltNotes() { return haltNotes; }, get serverTools() { return serverTools; }, serverBridge, feasibleJob,
  libraryShelf, swarmFor, swarmResources, swarmScope: id => swarmStore?.scope(id),
  localReplicas: process.env.SUPER_AGENT_LOCAL_REPLICAS, planner, get secrets() { return secrets; }, keySlot, fetcher: (url, init) => net.fetch(url, init), doing,
  get quotaUsage() { return quotaUsage; }, get boardHistory() { return boardHistory; },
  get budget() { return budget; }, get shadowLog() { return shadowLog; }, costs, throttledProviders,
  get projectStore() { return projectStore; }, aiDoing
});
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
  function collaborationView() {
    const project = projectInfo(), folder = project?.folder, team = settings.teamFor(folder);
    const entries = team ? teamScope.list(folder) : [];
    const candidates = [];
    if (team) {
      const { entry } = require('./team-scope');
      for (const source of [...memory.teamLessons(folder), ...building.experts.teamProfiles()]) {
        try {
          const item = entry(source);
          const id = require('node:crypto').createHash('sha256').update(JSON.stringify(item)).digest('hex');
          if (!entries.some(saved => saved.id === id)) candidates.push({ ...item, id });
        } catch { /* never offer an item that failed sanitisation */ }
      }
    }
    return { project: project?.id || '', name: project?.name || '', team, owner: settings.feishuOwner, entries, candidates };
  }
  handle('collaboration:view', collaborationView);
  handle('collaboration:save', ({ project, team, owner }) => {
    if (!chatAsk.touched() || project !== (projectInfo()?.id || '')) throw new Error('请重新打开设置并确认项目');
    const changed = owner !== settings.feishuOwner;
    settings.setCollaboration(projectInfo()?.folder, team, owner);
    if (changed) startFeishu();
    return collaborationView();
  });
  handle('collaboration:append', ({ project, team, id }) => {
    const view = collaborationView();
    const item = view.candidates.find(candidate => candidate.id === id);
    if (!chatAsk.touched() || !item || project !== view.project || team !== view.team) throw new Error('请重新确认团队与条目');
    teamScope.append(projectInfo().folder, item);
    return collaborationView();
  });
  handle('ask:ready', async () => {
    setTimeout(() => shareOffers?.resume().catch(() => {}), 4000).unref?.();   // a share card nobody answered before the app closed
    return chatAsk.ready(window && !window.isDestroyed() ? window.webContents.id : null);
  });
  handle('ask:answer', async (id, index, picked, always, said) => chatAsk.answer(id, index, 'page', picked, always, said));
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
    permitCategory: 'outside', type: 'question', message, detail, buttons: ['确认', '取消'], defaultId: 1, cancelId: 1, noLink: true,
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
      adopt: (permit, request) => permits.adopt(permit.id, request),
      approve: (request, permit) => approveWith(request, async () => permit, undefined, folder),
    }, f, { findings, signal }),
  };
  building = floorActions.register({
    heldWork,
    worldsFor: folder => {
      const scrub = require('./collaboration').scrubber([folder]);
      try { return worlds.brief(folder).map(w => ({ ...w, title: scrub(w.title, 40), decision: { at: w.decision.at, q: scrub(w.decision.q, 80) } })); } catch { return []; }
    },
    trouble: { research: state => troubles?.research(state), document: state => troubles?.document(state) },
    // the project's new files clash with a finished module of this request: it is on its way back to its writer (align.js)
    onOutside: async ({ state, ...clash }) => {
      if (state !== 'conflict') return;
      const item = await requireBackend().request('request.get', { folder: clash.folder, request: clash.request }).catch(() => null);
      await aligner?.clashed({ ...clash, title: item?.text || '这条需求' });
    },
    maxParallelFor: folder => (projectStore ? projectStore.get(folder).pacing.maxParallel : null),   // the project's cap on work at once
    swarmFor: runSwarmFor,   // /swarm N on a request: chapters / seeds side by side (paper-work.js, research-seed-batch.js)
    swarmRouter,
    quickJob: quickFloorJob,   // who answers a question one floor asks another first (floor-ask.js)
    held: throttledProviders,
    coolingDown,
    feasibleJob,
    budgetTotals: () => (budget && !budget.error ? budget.totals() : null),
    swarmSplits: id => (swarmStore ? swarmStore.splits(id) : null),   // 「/swarm 细分 温度」: what the user wants split finer or not (swarm-tree.js)
    tokensOf: (id, since) => usage?.forRequest(id, since)?.tokens || 0,   // 并行过程卡：这次调研用了多少
    flowStats, usageNow: () => usage,   // 调研、实验、写作交付时留一行运行轨迹
    planOnlyFor: id => Boolean(tuningOf(id)?.planOnly),   // /plan on a request: pause at roadmap/framing/setup before auto-running
    projectArchived: folder => Boolean(ideas.archived(projectId(folder))),
    projectRemoved: folder => settings.isRemoved(folder),   // off the list (project-shelf.js): nothing there goes on by itself
    githubToken: () => (github ? github.token() : null),   // 调研层查 GitHub 时没填钥匙就用已登录的账号，免得匿名限流
    routineWork, reviewAvailable, researchInDepth, searchScholar, scholarGuard, searchWithAIs, memberClipboard: clipboard,
    memberExtensionFolder: app.isPackaged ? path.join(process.resourcesPath, 'gemini-extension') : path.join(__dirname, '..', 'gemini-extension'),
    pairedBrowser: new (require('./paired-browser').PairedBrowser)(),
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
    stopEarlyTraining: (folder, request) => stopWork.offerStop(folder, request),
    floorDone: (folder, floor, request, text, checked) => {
      if (floor && floor.template !== 'build') aligner?.changed(folder, { request, checked, what: '交了结论', title: floor.name, detail: text });
    },
    projectMemoryFor: (folder, query) => projectStore.memoryContext(folder, query, { chars: 1000, recent: 0 })
      + (skillStore ? skillStore.promptFor(folder, query) : ''),
    briefFor: (folder, f) => [projectStore.get(folder).brief?.goal, ...(f?.requests || []).map(id => {
      const r = building?.research.get(id); return r?.ask?.words || r?.rounds?.at(-1)?.conclusion?.text;
    })].filter(Boolean).join('\n'),
    notify: (folder, title, body) => calmNotify(folder, 'wait_person', title, body), onBusy: () => stayAwake(),
  });
  // 让各层自己用你的服务器（server-tools.js）：工具、确认、后台任务；加服务器时输一次密码（ssh-setup.js）
  const askServer = async q => (await askDialog.showMessageBox(window, { type: q.red ? 'warning' : 'question', buttons: [q.yes, q.no], defaultId: 1, cancelId: 1, noLink: true,
    message: q.message, detail: q.detail, folder: q.folder, signal: q.signal })).response === 0;
  const serverSetup = new (require('./ssh-setup').SshSetup)({ dir: path.join(app.getPath('userData'), 'ssh'), exec: (...a) => building.machineRunner.exec(...a), pty: require('node-pty'),
    confirm: (message, detail) => askServer({ red: true, message, detail, yes: '是它，继续', no: '先不连' }) });
  require('./machine').useKey(serverSetup.key);
  externalMcp = new (require('./core/mcp-runtime').McpRuntime)({ userData: app.getPath('userData'), secrets,
    isProject: folder => settings.projects.includes(folder) });
  handle('external-mcp', async (action, payload) => {
    const project = projectInfo();
    // Testing stdio can execute a local command. Only accept edits from a recent real interaction.
    if (action !== 'status' && !chatAsk.touched()) return { error: '请在设置里直接点击操作。' };
    if (action === 'toggle' && (!project || project.id !== payload?.project)) return { error: '项目已切换，请重新确认。' };
    const result = await externalMcp.handle(action, payload, project?.folder);
    return action === 'status' ? { ...result, project: project?.id || null, projectName: project?.name || null } : result;
  });
  serverTools = new ServerTools({
    externalMcp,
    file: path.join(app.getPath('userData'), 'servers.json'), dir: path.join(app.getPath('userData'), 'server-bridge'),
    machines: building.machineRunner, store: building.machineStore, ask: askServer, budget, secretOf, projectId,
    pick: require('./chat-ask').picker(options => askDialog.showMessageBox(window, options)),   // 写代码的 AI 带选项问一句 (lead-tools.js)
    operator: () => {   // 「尽量用 ds 在服务器上执行命令，因为他比较便宜」
      if (!agents().some(a => a.id === 'deepseek') || coolingDown('deepseek')) return null;
      const job = { provider: 'deepseek', model: providers.modelFor('deepseek', 'normal') };
      return feasibleJob(job) ? job : null;
    },
    notify: (folder, title, body) => calmNotify(folder, 'wait_person', title, body),
    onChange: job => { send('servers:changed', {}); if (job) send('floors:changed', { folder: job.folder, request: job.request }); },
  });
  handle('dev-tools', async on => { if (typeof on === 'boolean') settings.setDevTools(on); return settings.devTools; });   // 开发插件 (lead-tools.js)
  require('./server-actions').register({ handle, tools: serverTools, store: building.machineStore, machines: building.machineRunner, setup: serverSetup, removeMachine: building.removeMachine,
    confirm: (message, detail) => askServer({ red: true, message, detail, yes: '移除', no: '先不移除' }) });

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

  require('./ipc/providers-ipc').register({
    providers, get settings() { return settings; }, recommendNow, appState, handle, syncCliLogins, updateFetch,
    noteDetected, refillDefaultRoles, get interruptedUpdates() { return interruptedUpdates; }, askDialog,
    get window() { return window; }, execFile, fs, configOf, get secrets() { return secrets; }, keySlot, QUOTA,
    IN_SESSION, resolveProgram, quota, liveQuota, get scorecard() { return scorecard; },
    get boardHistory() { return boardHistory; }, get modelSamples() { return modelSamples; }, dialog, writeStateJson,
    yugongInbox, terminalOf, get terminals() { return terminals; }, get github() { return github; }, app,
    projectInfo, progress, send, watchDownloads, updates, updatesPending, get updateQueue() { return updateQueue; },
    set updateQueue(value) { updateQueue = value; }, followed, get quittingMidUpdate() { return quittingMidUpdate; },
    stopWatching
  });
  const { callIn, submitRequest, runOutline, outlineFor, approveWith, researchPivot, reviewChoice,
    startWords, phoneDecides, reportDiff, startWith, goOn, answerCard, pointFeedback, backendCall, askScope,
    START_RULES, begin, rememberFeedback, floorFor, teamRules } = require('./ipc/work-outline-ipc').register({
    handle, projectInfo, requireBackend, get building() { return building; },
    get projectStore() { return projectStore; }, planning, get prState() { return prState; },
    get habitStore() { return habitStore; }, expertTastes, send, appState, tuningOf, coordinator, agents,
    listProjectFilesShallow, attachmentsMod, get attachments() { return attachments; },
    get memory() { return memory; }, tellPhone, planningReview, connectedAgents, get settings() { return settings; },
    writerTiers, workEffortFor, get modelChoices() { return modelChoices; }, providers, withRoleCopies,
    get tuningStore() { return tuningStore; }, planningProgress, critic, agentsShown, get track() { return track; },
    reviewRunner, runAI, secretOf, planningRole, offeredRoles, noteWishes, libraryShelfNow, libraryShelf,
    dispatchPolicy, ideaActions, get libraryTexts() { return libraryTexts; }, path, feasibleJob, liveQuota, quota,
    costs, get scorecard() { return scorecard; }, get leftHabit() { return leftHabit; }, fairShare, workload,
    coolingDown, dispatchShadow, askHabit, get notifier() { return notifier; }, get troubles() { return troubles; },
    goAhead, askDialog, get window() { return window; }, get permits() { return permits; },
    get askAgainScope() { return askAgainScope; }, set askAgainScope(value) { askAgainScope = value; }, PermitStore,
    get github() { return github; }, get worker() { return worker; }, get aligner() { return aligner; },
    noteQuotaStart, get quotaPlan() { return quotaPlan; }, stayAwake, checkDispatch, dispatchWords, nextDiff,
    trackRecord, get localLibrary() { return localLibrary; }, get publicShares() { return publicShares; }, githubOf,
    attachReports, fs, launch, get previewLaunches() { return previewLaunches; }, app, workKey,
    get quotaStarts() { return quotaStarts; }, openerOf, get artifacts() { return artifacts; }, Workspace,
    get arenaStore() { return arenaStore; }, get counterexampleArchive() { return counterexampleArchive; }, PERMIT_KINDS, get phoneActions() { return phoneActions; }, stopPressed,
    get heldWork() { return heldWork; }, decisionCards, ready, get spinOffIfOutside() { return spinOffIfOutside; },
    dialog, NOTES_FOLDER_WORDS, notesStart, importVerifiedLessons, notesTitles, syncNotes, flowStats
  });
  const { phoneActions, folderForIdea, attentionSeen } = require('./ipc/phone-ipc').register({
    mergeWith, cardAct: input => cardActions.act(input, { phone: true }),
    get settings() { return settings; }, send, handle, tellPhone, markSeen, districtView, questionsNow, chatAsk,
    get building() { return building; }, researchPivot, reviewChoice, districtInputs, get ideas() { return ideas; },
    ideaAction, districtInquiry, get quotaPlan() { return quotaPlan; }, quotaMap, districtReport,
    get budget() { return budget; }, activityState, projectInfo, directoryExists, path, projectId, projectBrief,
    districtBrief, get shelf() { return shelf; }, requireBackend, get projectStore() { return projectStore; },
    get prState() { return prState; }, submitRequest, coordinatorTurn, answerParts, decisionLog,
    callIn, experimentCard, goAhead, answerExperiment, outlineFor, planningProgress, startWords, approveWith,
    phoneDecides, reportDiff, get worker() { return worker; }, coordinatorJobFor, githubOf, attachReports, startWith,
    stopPressed, goOn, answerCard, get troubles() { return troubles; }, sayHeldReports, projectMessages,
    roomPageView, routeChoice, get launchSuggestions() { return launchSuggestions; }, HANDS_OFF, setRequestSwarm,
    pointFeedback, get works() { return works; }, get artifacts() { return artifacts; },
    get github() { return github; }, runOutline, get phone() { return phone; },
    set phone(value) { phone = value; }, PhoneLink, app, get tailnet() { return tailnet; },
    set tailnet(value) { tailnet = value; }, Tailnet, get PHONE_PORT() { return PHONE_PORT; }, TAILSCALE_LOGIN,
    shell
  });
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
  const cardActions = require('./card-actions').register({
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
        goAhead(request); building.research.confirm(request, building.research.startDefaults(request)); building.research.resume(request);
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
      'member-skip': async (folder, { request }) => { await building.documentAction({ folder, name: path.basename(folder) }, request, 'member-skip', null); return { words: '跳过了，接着查论文' }; },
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
    told: async what => {
      if (what.kind === 'removed') await externalMcp.stopProject(what.folder);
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
    halts: haltNotes, mender, loginRestored, handle, dir: app.getPath('userData'), send, tellPhone, projectInfo, goOn, runOutline, held: id => heldWork.has(id), goAhead,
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

  handle('settings:blind-review', policy => {
    settings.setBlindReview(policy);
    return settings.blindReview;
  });

  handle('settings:counterexamples', on => {
    if (typeof on === 'boolean') settings.setCounterexamples(on);
    return settings.counterexamples;
  });
  handle('counterexample:revoke', (request, module, id) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || typeof id !== 'string') throw new Error('refused');
    if (!counterexampleArchive) throw new Error('refused');
    return counterexampleArchive.revoke(request, module, id);
  });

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

  // The work page and both card surfaces share one question and one ledger update per request.
  const deliveries = new SingleFlight();
  function applyWork(request, project = projectInfo()) {
    if (typeof request !== 'string' || !project) throw new Error('refused');
    return deliveries.run(JSON.stringify([project.folder, request]), () => applyOnce(request, project));
  }

  async function applyOnce(request, project) {
    const readState = () => callIn(project.folder, 'work.state', { request });
    const state = await readState();
    if (!state?.finished) throw new Error('还有模块没做完');
    if (state.applied) throw new Error('已经放进项目文件夹了');
    if (github.link(project.folder)) throw new Error('这个项目在 GitHub 上：做好的改动会开成合并请求，你点「合并」就放进去了');
    const ws = worker.workspace(request);
    await alignFirst(project.folder, request);
    const proposal = await ws.propose(project.folder, async () => {
      const current = await readState();
      if (!current?.finished || current.applied || current.running || github.link(project.folder))
        throw new Error('交付提案已失效，请重新查看项目状态');
      if (decisionCards.openCards(current).length) throw new Error('还有决定没确认，请先确认后再放进项目文件夹');
      const { outline_version, modules, finals, weak, decisions, tweaks } = current;
      return { request, outline_version, modules, finals, weak, decisions, tweaks };
    });
    const { files } = proposal;
    const words = { A: '新增', M: '修改', D: '删除' };
    const describe = items => items.slice(0, 15).map(f => words[f.status] + '  ' + f.path).join('\n') + (items.length > 15 ? '\n……' : '');
    const risk = riskClassifier.classifyDelivery(files);
    const what = '放进「' + project.name + '」：' + files.length + ' 个文件（' + risk.summary + '）';
    const category = risk.permitCategory;
    const answer = await askDialog.showMessageBox(window, {
      proposal, redline: true, permitCategory: category, fileCount: files.length, type: risk.level === 'redline' ? 'warning' : 'question',
      buttons: ['放进去', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: (state.degraded_review ? '【同厂商降级盲审】' : '') + '把做好的东西放进「' + project.name + '」文件夹？',
      detail: '安全分级：' + risk.summary + '\n版本：' + proposal.headCommit.slice(0, 12) +
        '\n\n会改动 ' + files.length + ' 个文件：\n' + describe(files) +
        '\n\n被替换或删除的原文件会先备份到软件自己的文件夹里。每次写回都需确认，15 分钟内有效。',
    });
    if (answer.expired) throw new Error('交付提案已失效，请重新查看差异并确认');
    permits.record(category, project.folder, request, answer.response === 0, what, answer.via, { once: true });
    if (answer.response !== 0) return { applied: false };
    if (previewLaunches) previewLaunches.stop(request);
    const pendingTweak = (state.tweaks || []).find(t => !t.applied);
    const label = pendingTweak ? '一句话修改：' + pendingTweak.text.slice(0, 60) : '放进项目';
    let result;
    try {
      result = await ws.apply(project.folder, path.join(app.getPath('userData'), 'backups', workKey(request)), { label, proposal });
    } catch (error) {
      if (error.code === 'STALE_PROPOSAL') {
        const current = await ws.changes().catch(() => null);
        if (current) error.message += '。当前版本 ' + current.head.slice(0, 12) + ' 的差异：\n' + describe(current.files);
      }
      throw error;
    }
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
    send('work:event', { kind: 'changed', request });
    tellPhone('work', request);
    return { applied: true, files: result.files, backedUp: Boolean(result.backup), restoreId: result.restoreId,
      risk: { level: risk.level, summary: risk.summary }, auto: false, learned: null };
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
    folder: () => projectInfo()?.folder || null, documents: () => app.getPath('documents'), stats: flowStats, usage });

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
    const resources = swarmResources();
    const throttledInfo = resources.held.map(id => {
      const low = liveQuota.low(id);
      return low ? { provider: id, left: low.left } : id;
    });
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
        ...resources,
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
      maxParallel, troubleOf: (id, module) => troubles?.of(id, module) || null, saidOf: id => liveWords.of(id), heldOf: id => heldWork.has(id), planningOf: id => planningProgress.snapshot(folder, id),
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
  handle('ai:doing-now', () => aiDoing.all());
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
    const text = require('./github-feedback').feedbackText(item);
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
  worlds = new (require('./parallel-worlds').Worlds)({
    root: path.join(app.getPath('userData'), 'worlds'), decisions: decisionLog,
    layers: folder => ({
      designs: designs.archive.read(folder).designs,
      requests: building.floors.list(folder).flatMap(f => f.requests.map(id => ({
        id, document: building.documents.get(id), study: building.research.get(id), arena: arenaStore.read(id),
      }))),
    }),
  });
  handle('memory:world', async ({ action, folder, at, id, draft, notes, selection }) => {
    if (!folder || folder !== projectInfo()?.folder) throw Error('请先切换到这次决定所在的项目');
    if (action === 'list') return worlds.list(folder, at);
    if (action === 'fork') { const made = await worlds.fork(folder, at); send('floors:changed', { folder }); return made; }
    const state = worlds.state(folder, id);
    if (state.decision.at !== at) throw Error('分支和决定不对应');
    if (action === 'open') {
      const files = worlds.code(folder, id).files;
      if (!fs.lstatSync(files).isDirectory()) throw Error('找不到分支代码目录');
      const reason = await shell.openPath(files);
      if (reason) throw Error(reason);
      return;
    }
    if (action === 'save') return worlds.save(folder, id, draft, notes);
    if (action === 'changes') return worlds.changes(folder, id);
    if (action === 'cancel') { const kept = worlds.cancel(folder, id); send('floors:changed', { folder }); return kept; }
    if (action === 'merge') return worlds.merge(folder, id, selection, (proposal, diff) =>
      askDialog.showMessageBox(window, {
        folder, category: 'world-merge', proposal, redline: true, fileCount: proposal.files.length,
        message: '重新验收「' + state.title + '」并写回「' + path.basename(folder) + '」？',
        detail: '仅合回以下改动，原文件会备份。请核对差异，15 分钟内有效。\n' +
          proposal.files.map(f => f.status + ' ' + f.path).join('\n').slice(0, 600) + '\n' + diff,
        buttons: ['验收通过并合回', '先不了'], cancelId: 1, defaultId: 1,
      }));
    throw Error('无效的分支操作');
  });
  memoryPage = require('./memory-page').register({ handle, send, memory, habitStore, modelChoices, decisionLog, permits,
    experts: building.experts, names: providerNames,
    activeWorlds: () => {
      const folder = projectInfo()?.folder;
      return folder ? [...new Set(worlds.active(folder).map(s => s.decision.at))].map(at => ({ folder, at })) : [];
    },
    projectMemory: preview => {
      const project = projectInfo();
      if (!preview) return project ? { ...projectStore.memoryView(project.folder), gotchas: memory.listGotchas(project.folder).map(g => ({ text: g.text, at: g.at })), skill: skillStore ? skillStore.view(project.folder) : null } : null;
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
  // 导出项目归档 (project-export.js): 决定、证据、作品和记忆打成一个断网也能看的 zip
  require('./project-export').register({ handle, dialog: require('electron').dialog, getWindow: () => window, documents: () => app.getPath('documents'),
    known: knownFolder, delivered: folder => works.delivered(folder), appVersion: app.getVersion(),
    sourceOf: async folder => ({ folder, requests: await callIn(folder, 'request.list', { all: true }), building, projectStore, decisionLog, stopReasons, callIn }) });

  // ---- 项目记忆 (memory.js) -------------------------------------------------------------------------------------------------
  handle('memory:share-lesson', async text => {
    const p = projectInfo();
    if (!p || typeof text !== 'string' || !lessonsOf(p.folder).includes(text)) throw new Error('没有找到这条经验，请刷新后再试');
    return shareOffers.now({ kind: 'lesson', key: text, name: text, folder: p.folder });
  });
  require('./skill-eval-actions').register({
    handle, store: skillStore, folderOf: () => projectInfo()?.folder,
    confirmPaid: async () => (await askDialog.showMessageBox(window, {
      type: 'question', buttons: ['开始对照', '先不跑'], defaultId: 1, cancelId: 1, noLink: true,
      message: '这次对照会调用计费模型。确认后才跑原版、候选和去提示三组。',
    })).response === 0,
    shareOffers, ask: checkPublic,
    shelfServices: () => ({ localLibrary, catalog, team: roleStore ? roleStore.list() : [] }),
    archiveOf: () => counterexampleArchive,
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
    const { allowed, BUILT } = require('./project-files');
    function walk(dir, depth) {
      if (out.length >= limit || depth > 2) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= limit) break;
        if (e.name.startsWith('.') || BUILT.has(e.name) || e.isSymbolicLink() || !allowed(e.name)) continue;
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
    if (!settings.projects.includes(folder)) throw new Error('请先打开这个项目');
    // 页面问出这一句时还开着它，话到这里已经切走：不算出错，也不去读，页面自己丢掉这一页
    if (folder !== projectInfo()?.folder) return { stale: true, entries: [], before: null, hasMore: false };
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
  handle('coordinator:send', async (text, images, floor = null, ref = null, answers = null) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const stop = new AbortController();
    coordinatorStops.set(project.folder, stop);
    try {
      return await doing.track(now => send('coordinator:doing', { folder: project.folder, ...now }),
        () => coordinatorTurn(project, text, images, typeof floor === 'string' ? floor : null, ref, null, typeof answers === 'string' ? answers : null), { signal: stop.signal });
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
  async function coordinatorTurn(project, text, images, floor = null, ref = null, originalMessage = null, answers = null) {
    // An option pressed on the 总管's choice card arrives as its words (or its / command): the card keeps the tick, and a plain
    // pick reaches the 总管 with the question and what the option leads to (coordinator-choice.js, 2026-12-18 用户：选择题而不是填空题).
    // answers: the message whose choices these words turned down (own-words.js). They are an answer to that question, whatever words are in
    // them (「先试十个客户，下周再看」 sets nothing aside): the AI that asked reads them, no keyword guesses at them.
    const answering = Boolean(answers) && typeof text === 'string' && !/^\s*[\/／]/.test(text);
    const picked = !floor && !answering && typeof text === 'string' ? coordinatorChoice.pick(projectStore.get(project.folder).messages, text) : null;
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
    // 「对，就这么办」 / 「不是，别动」 on the card that came because no AI could read the sentence (heard-first.js)
    const ordered = typeof way?.order === 'string';
    if (ordered) {
      projectStore.answerChoice(project.folder, picked.message.id, picked.index);
      if (!way.order) return stopReply(project, String(text).trim(), null, '好，什么都没动。');
      text = way.order;
    } else if (picked) {
      projectStore.answerChoice(project.folder, picked.message.id, picked.index);
      if (!picked.message.choice.options[picked.index].say.startsWith('/')) text = coordinatorChoice.words(picked.message.choice, picked.index);
    }
    if (answering && !floor) text = coordinatorChoice.ownWords(projectStore.get(project.folder).messages, answers, text.trim());
    // 「/」命令（slash-commands.js）：/swarm 记下几路同时干，其余换成总管听得懂的一句话或直接执行
    let slash = slashCommands.expand(typeof text === 'string' ? text : '');
    // 「把这次的经验分享到愚公」（share-offers.js）：后台备好了，再出一张卡点一下
    if (!slash.command && !answering && !images?.length && shareOffers?.heard(text)) {
      const what = '把这个项目做出来的东西和经验分享到愚公公共库', yes = ordered || await meant(project, text, what, floor);
      if (yes === null) return unsureTurn(project, String(text).trim(), what, floor);
      if (yes) return shareTurn(project, String(text).trim());
    }
    // 不打 /swarm，直接说「第三章分头写」「蜂群都停了吧」（swarm-intent.js）：听懂了就开/停，带着新的事就照常建需求再开
    if (!slash.command && !answering && !images?.length) {
      const heard = ordered ? null : await hearSwarm(project, text, floor);
      if (heard?.result) return heard.result;
      if (heard?.slash) slash = heard.slash;
      // 「停下」「继续」（stop-words.js）：软件真的去停、真的接着做，不经过 AI
      const said = !slash.command && (!picked || ordered) ? await hearStop(project, String(text || '').trim(), floor, ordered) : null;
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
        () => processTurn(project, cleanText, images, floor, ref, attachmentKey, { picked: Boolean(picked) || answering, ordered, answering }));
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
  stopWork = require('./stop-work').make({
    stopUnknown: (folder, id) => Boolean(serverTools?.stopUnknown(folder, id)),
    held: heldWork, requests: folder => stillOpen(folder), floorFor: (folder, id) => floorFor(folder, id), template: (folder, id) => floorTemplate(folder, id),
    building: () => building, worker, troubles: () => troubles, ask: options => askDialog.showMessageBox(window, options), tell: tellFloor,
    keep: (folder, id, text) => projectStore.attachSupplement(folder, id, { id: require('node:crypto').randomUUID(), text }),
    planning: { of: planningOf, run: (folder, request, a) => { runOutline(request, a.kind, a.note, a.who, folder, a.userWords).catch(() => {}); } },   // failing is reported by the planner (troubles)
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
  async function stopReply(project, said, floor, text, choice = null) {
    const folder = project.folder, f = realFloor(folder, floor);
    if (f) {
      building.floors.say(folder, floor, { role: 'user', text: said });
      const floorReply = building.floors.say(folder, floor, { role: 'floor', text, request: null });
      send('floors:changed', { folder }); tellPhone('requests', null);
      return { created: null, hub: await projectHubView(folder), reply: null, floorReply, state: appState() };
    }
    projectStore.appendMessage(folder, { role: 'user', text: said });
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text, ...(choice ? { choice } : {}) });
    send('coordinator:changed', { folder });
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: null };
  }
  // ---- 先听懂再动手 (heard-first.js) ----
  // what: the thing the keywords guess the app is told to do → true, false, or null when no AI could read the sentence
  async function meant(project, text, what, floor = null) {
    const folder = project.folder, at = realFloor(folder, floor);
    doing.say('正在听你的意思');
    const yes = await heardFirst.judge({ project: project.name, what, text, messages: at ? projectStore.roomLog.recent(folder, { to: 'floor:' + floor, limit: 8 }) : projectStore.get(folder).messages,
      ask: prompt => quickAnswer(prompt, { folder, purpose: project.name + ' · 听是不是要软件这么办', fallback: coordinatorJobFor(folder) }) });
    if (doing.signal()?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true });
    return yes;
  }
  async function unsureTurn(project, said, what, floor = null) {
    const folder = project.folder;
    if (realFloor(folder, floor)) return stopReply(project, said, floor, heardFirst.OFFLINE + '过一会儿再说一次就行。');
    projectStore.appendMessage(folder, { role: 'user', text: said });
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', ...heardFirst.unsure(what, said) });
    send('coordinator:changed', { folder });
    return { created: null, hub: await projectHubView(folder), reply, state: appState(), action: null };
  }
  // ---- 「停下」停哪一层 (stop-words.js scope) ----
  // Something that would go on by itself: told to stop, it is stopped too (stop-work.js pending reads the same records)
  function goesOnAlone(folder, id) {
    if ((troubles?.desk.list(id) || []).some(t => t.at || t.running)) return true;
    const kind = floorTemplate(folder, id);
    if (kind === 'research') { const s = building.research.get(id); return Boolean(s && (s.waitingSlot || (s.status === 'waiting' && !s.ask))); }
    if (!['writing', 'survey'].includes(kind)) return false;
    const d = building.documents.get(id);
    return Boolean(d && (d.waitingForTicket || (d.deep?.status === 'waiting' && d.deep.memberState === 'running')));
  }
  async function floorsGoing(folder) {
    const open = await stillOpen(folder);
    const going = id => !heldWork.has(id) && (stopWork.live(folder, id) || Boolean(building.research.training?.(id)) || goesOnAlone(folder, id));
    return building.floors.list(folder, open.map(r => r.id)).map(f => {
      const requests = open.map(r => r.id).filter(id => f.requests.includes(id));
      // at: what stop-work.js calls this floor; work never put on a floor shows on the 开发层 but is kept apart there
      return { id: f.id, at: [...new Set([f.id, ...requests.map(id => floorFor(folder, id))])], level: f.level, name: f.name, template: f.template, requests, active: requests.some(going) };
    });
  }
  // The last thing said and what the 总管 answered, when it was just now: what 「停掉吧」 is about
  const justSaid = (folder, said) => {
    const all = projectStore.get(folder).messages, before = all.at(-1)?.role === 'user' && all.at(-1).text === said ? all.slice(0, -1) : all;   // these words may be in it already
    const near = before.filter(m => Date.now() - m.at < 30 * 60000 && (m.role === 'user' || (m.role === 'coordinator' && (!m.kind || m.kind === 'answer'))));
    return [near.findLast(m => m.role === 'user'), near.findLast(m => m.role === 'coordinator')].filter(Boolean).map(m => ({ text: m.text, request: m.requestId || null }));
  };
  // → { text, choice, did }. Only the floor that was meant is stopped; when it can't be told which, the person is asked and nothing is.
  async function stopMeant(folder, said, { floor = null, training = false } = {}) {
    const floors = await floorsGoing(folder), named = stopWords.named(said);
    // said in a floor's own conversation it is that floor, unless another one is named by its number
    const meant = floor && !named.levels.length ? { floors: floors.filter(f => f.id === floor) } : stopWords.scope(said, floors, justSaid(folder, said));
    if (meant.ask) return stopWords.stopChoice(meant.ask);
    if (meant.none) return { text: '现在没有' + meant.none + '在跑，什么都没停。' };
    if (meant.all || !meant.floors.length) return stopWork.stop(folder, { floor, training });
    const results = await Promise.all(meant.floors.flatMap(f => f.at).map(at => stopWork.stop(folder, { floor: at, training })));
    const names = meant.floors.map(stopWords.floorTitle).join('、'), stopped = results.filter(r => r.did);
    const others = floors.some(f => f.active && !meant.floors.includes(f));
    if (!stopped.length) return { text: names + '：' + results[0].text + (others ? '\n其他层没动，还在继续。' : '') };
    const only = others ? '\n只' + (stopped.every(r => r.status === 'cancelled') ? '停了 ' : '叫停了 ') + names + '（其他层继续）。' : '';
    return { did: true, text: stopped.map(r => r.text).join('\n') + only };
  }
  async function hearStop(project, said, floor, ordered = false) {
    const folder = project.folder, at = realFloor(folder, floor)?.template;
    if (at === 'ops') return null;   // a routine floor has its own 暂停 / 恢复
    const heard = stopWords.hear(said) || (stopWords.onlyStop(said) ? { do: 'stop', training: /训练/.test(said) } : null);
    if (!heard) {
      // 「恢复调研……同意按新角度继续」: the kind of floor it names is the one it is for, whichever box it was typed in
      const on = stopWords.goesOn(said);
      if (!on) return null;
      // words inside a longer sentence: 「等数据来了再恢复调研」 holds them too, so someone reads it first
      const what = '让停着的' + ({ survey: '调研', research: '实验', writing: '写作', build: '开发' }[on.kind] || '活') + '现在接着做' + (on.angle ? '，按新的角度' : '');
      const yes = ordered || await meant(project, said, what, floor);
      if (yes === null) return unsureTurn(project, said, what, floor);
      if (!yes) return null;
      const res = await stopWork.resume(folder, { floor: on.kind && at !== on.kind ? null : floor, kind: on.kind, angle: on.angle, note: said });
      return res.did ? stopReply(project, said, floor, res.text) : null;
    }
    if (heard.after && !heldWork.list(folder).length) return null;
    const where = { floor, kind: floor ? null : heard.kind, training: heard.training };
    if (heard.do === 'resume') {
      if (!floor && heard.levels.length) {
        const at = building.floors.list(folder).filter(f => heard.levels.includes(f.level));
        if (at.length !== heard.levels.length) return stopReply(project, said, floor, '没有这一层，什么都没动。');
        const all = [];
        for (const f of at) all.push(await stopWork.resume(folder, { floor: f.id }));
        return all.some(r => r.did) ? stopReply(project, said, floor, all.map(r => r.text).join('\n')) : null;
      }
      const res = await stopWork.resume(folder, where);
      return res.did ? stopReply(project, said, floor, res.text) : null;   // nothing was stopped: 「继续」 is about something else
    }
    doing.say('正在停下');
    const res = await stopMeant(folder, said, { floor, training: heard.training });
    return stopReply(project, said, floor, res.text, res.choice);
  }
  // What the AI answering decided about stopping, done by the app; and an answer that only says it stopped is never left standing.
  // why: stop-reasons.js 的那一段，有停着的活才有。问的是「为什么停了」时，AI 照它答的话留着，不换成一句「现在没有活在跑」。
  async function stopDecision(folder, said, decision, floor, open, why = '') {
    if (!decision || decision.stopped) return decision;
    const target = open.some(r => r.id === decision.targetRequestId) ? decision.targetRequestId : null, where = { floor, request: target };
    // no request named by the AI: the floor is worked out the same way as for a plain 「停下」, never the whole project by default
    const halt = async () => { if (target) return done((await stopWork.stop(folder, where)).text); const res = await stopMeant(folder, said, { floor }); return { ...done(res.text), choice: res.choice || null }; };
    const done = text => ({ ...decision, action: 'answer', reply: text, choice: null, stopped: true });
    if (decision.action === 'stop' && stopWords.mentionsStop(said) && !stopWords.asksStopped(said)) return halt();
    if (decision.action === 'resume' && /继续|恢复|接着|重新|开始|go on|resume/i.test(said)) return done((await stopWork.resume(folder, { ...where, angle: stopWords.goesOn(said)?.angle, note: stopWords.hear(said) ? null : said })).text);
    const asks = coordinator.mayBeAsking(said) && !stopWords.asksStopped(said) && !coordinator.isPoliteRequest(said);   // 「停了吗」 is told what is so, below
    // 「你想办法解决吧」: no word for going on in it, and the AI that read why it stopped decided to
    if (decision.action === 'resume' && why && target && !asks && !heldWork.has(target)) return done((await stopWork.resume(folder, where)).text);
    if (why && asks && decision.reply && ['answer', 'stop', 'resume'].includes(decision.action) && !(await stopWork.going(folder, floor)))
      return { ...decision, action: 'answer', stopped: true, ...(decision.action === 'resume' ? { reply: decision.reply + '\n（还没有接着做。要我动手，说一声「继续」。）' } : {}) };
    if (['stop', 'resume'].includes(decision.action)) return done(await stopWork.standing(folder, floor));   // a question, not an order
    if (decision.action === 'route_existing' && stopWords.mentionsStop(said) && !stopWords.asksStopped(said) && stopWords.onlyStop(decision.instruction)) return halt();   // 「用户要求暂停」 is not something to add to it
    if (decision.action !== 'answer' || !stopWords.mentionsStop(said) || !stopWords.claimsStopped(decision.reply)) return decision;
    if (stopWords.asksStopped(said) || coordinator.isQuestion(said)) return done(await stopWork.standing(folder, floor));
    const res = target ? await stopWork.stop(folder, where) : await stopMeant(folder, said, { floor });
    return res.did || res.choice ? { ...done(res.text), choice: res.choice || null } : decision;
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
    for (const id of new Set(ids)) { swarmStore.set(id, n, Date.now(), scope); noteQuotaStart(id); }
    swarmRouter.channels.drain();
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
    swarmRouter.channels.drain();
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

  const { launchSuggestions, spinOffIfOutside, supplyFloor, offerPrep, processTurn, intentFloors, assistantAct } = require('./core/engine').create({
    callIn, get building() { return building; }, intents, get settings() { return settings; },
    get projectStore() { return projectStore; }, send, projectHubView, appState, HANDS_OFF, tellPhone, swarmPlan,
    openForRouting, swarmMark, get github() { return github; }, get budget() { return budget; }, across, doing,
    snooze, snoozeTurn, pendingCards, pendingScopeOf, ideas, projectId, stopReasons, pendingTurn, pendingCardsOf,
    coordinator, path, expertTastes, rememberFeedback, submitRequest, askAcross, quickAnswer,
    coordinatorJobFor, acrossTurn, handover, districtInquiry, floorFor, requestSplit,
    get attachments() { return attachments; }, get worker() { return worker; },
    get habitStore() { return habitStore; }, projectOverview, agents, standInTold, providers, coordRunning,
    projectBrief, teamRules, listProjectFilesShallow, decisionLog, get memory() { return memory; }, guideExperts, stopWork,
    replyWithRelay, runAI, chatReferenceOptions, secretOf, CHAT_MS, standInWords, stopDecision, spoken, calmNotify,
    floorTalk, serverless, quickFloorJob, routineWork, floorLevel, get prState() { return prState; }, realFloor,
    requestScope, requireBackend, swarmPending, get swarmStore() { return swarmStore; }, noteQuotaStart, swarmSay, goAhead, meant, unsureTurn
  });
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

// Closing with work in hand: asked first, then everything really ends before the app does (quit-work.js).
function holdClose(event) {
  if (closeNow || !quitWork?.hold()) return false;
  event.preventDefault();
  return true;
}
// What is in hand now, over all projects.
function workInHand() {
  const items = [];
  const busy = id => [...requestRuns].some(r => r.request === id);
  for (const [folder, project] of Object.entries(building.floors.data.projects)) for (const id of project.floors.flatMap(f => f.requests)) {
    if (!building.research.running(id) && !building.documents.running(id)) continue;
    const kinds = building.research.running(id) ? building.research.liveTrainings(id).map(t => t.machine?.kind) : [];
    const local = kinds.includes('local'), server = kinds.some(k => k !== 'local');
    items.push({ folder, request: id, kind: 'floor', local, server, resting: server && !local && !busy(id) });
  }
  for (const { folder, request, stopping } of worker.current()) if (!stopping) items.push({ folder, request, kind: 'build' });
  for (const [key, c] of planning) {
    const plan = ['draft', 'revise', 'refine'].includes(c.args?.kind) ? c.args : null;
    items.push({ folder: c.folder, request: key.split('\u0000')[0], kind: 'plan', ...(plan ? { plan } : {}) });
  }
  for (const { folder, request } of requestRuns) if (!items.some(i => i.request === request)) items.push({ folder, request, kind: 'other' });
  return items;
}
function makeQuitWork() {
  return require('./quit-work').make({
    file: path.join(app.getPath('userData'), 'quit-work.json'), gate: quitGate, work: workInHand,
    title: async ({ folder, request }) => (await requireBackend().request('request.get', { folder, request }).catch(() => null))?.text || path.basename(folder || ''),
    ask: options => askDialog.showMessageBox(window, options),
    closing: () => { serverTools?.leaving(); send('work:closing', {}); },
    finishBuild: () => worker.stopAll('closed'), buildDone: () => worker.wait(), killBuild: () => worker.killAll('closed'),
    endTrainings: items => { building.machineRunner.leave(); return Promise.all(items.filter(i => i.local).map(i => building.research.leaveTrainings(i.request))); },
    endPrograms: () => { serverTools?.leaving(); budget?.cancelWaiting(); return Promise.all([planner.leave(), require('./preflight').leave(), externalMcp.stopAll()]); },
    idle: () => !planner.running() && !worker.busy() && !externalMcp.active, quit: () => { closeNow = true; app.quit(); },
  });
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

// What the closing of the app cut off goes on by itself, unless the person said to stop it. Building asks again when its approval is over.
async function resumeWork() {
  const items = quitWork.pickUp(heldWork);
  if (!items.length) return;
  await building.restored;
  for (const { folder, request, kind, plan } of items) {
    if (heldWork.has(request) || settings.isRemoved(folder) || !fs.existsSync(folder)) continue;
    if (kind !== 'build') { if (kind !== 'other' && (kind === 'floor' || plan)) stopWork.again(folder, request, plan); continue; }
    const permit = permits.continuing(folder, request);
    if (!permit || worker.busy(request)) continue;
    requireBackend().request('work.start', { folder, request, ...PermitStore.ledger(permit), ...(permit.kind === 'hours' ? { seconds: PermitStore.seconds(permit) } : {}) })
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
  if (pr && pr.state === 'open' && (!pr.targetDigest || Date.now() - (prChecked.get(request) || 0) > 30000)) {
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
    const body = ['由 Super Agent 自动开的合并请求。', ...(state.degraded_review ? ['**同厂商降级盲审**'] : []), '', '**需求**：' + String((item && item.text) || state.goal || '').slice(0, 2000),
      ...(tweak ? ['', '**这次的修改**：' + tweak.text] : []),
      '', '**做了哪些模块**', ...state.modules.map(m => '- ' + m.name + (m.what ? '：' + m.what : '')),
      ...((state.weak || []).length ? ['', '**还弱的、没能核实的**', ...state.weak.map(w => '- ' + w)] : []),
      '', '**改动的文件**（' + d.files.length + ' 个）', ...d.files.slice(0, 60).map(f => '- ' + words[f.status] + ' `' + f.path + '`'),
      ...(d.files.length > 60 ? ['- ……'] : []),
      '', '看过没问题，在 Super Agent 里点「合并」就好，也可以直接在这里合并。'].join('\n');
    const pr = await github.deliver(folder, request, { changes: d.files, base: d.base, title, body });
    github._setPr(request, { ...pr, work: d.head, degradedReview: state.degraded_review });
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

const merges = new SingleFlight();
async function mergeWith(request, confirm) {
  const pr = await github.refresh(request);
  if (pr && pr.state === 'merged') return { merged: true, ...(await afterMerge(request)) };
  if (!pr || pr.state !== 'open') throw new Error('没有等你合并的改动');
  if (!pr.targetDigest) throw new Error('无法核对合并请求的版本，请刷新后重新查看');
  if (!(await confirm(pr, github.link(pr.folder)))) return { merged: false };
  return merges.run(JSON.stringify([request, pr.number, pr.targetDigest]), async () => {
    const merged = await github.merge(request, pr);
    return { merged: true, ...(await afterMerge(request, merged)) };
  });
}

// After a merge (here or on GitHub's page): the folder brought down from GitHub, later changes of this request start from it.
async function afterMerge(request, merged) {
  const { pr, synced } = merged || await github.merge(request);   // already merged: only brings the folder up to date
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
    run: (prompt, s, name) => runAI(id, prompt, { mode: 'search', lane: 'ai:' + name, level: 'light', model: providers.modelFor(id, 'light'), signal: s, folder, request,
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
  usage = new Usage(path.join(app.getPath('userData'), 'usage.json'), { flowReport: flowStats.enabled });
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
  counterexampleArchive = new (require('./counterexample').Archive)(path.join(app.getPath('userData'), 'counterexamples'));
  skillStore = new (require('./skill-eval').SkillStore)(path.join(app.getPath('userData'), 'skill-eval'));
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
    confirm: async (message, detail) => (await askDialog.showMessageBox(window, { permitCategory: 'irreversible', type: 'question', message, detail,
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
  teamScope = new (require('./team-scope').TeamScope)(app.getPath('userData'), folder => settings.teamFor(folder));
  startFeishu();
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
    run: (id, prompt, options) => runAI(id, prompt, { ...options, ends: true }), floorManager: () => building?.manager, workRoot: path.join(app.getPath('userData'), 'work'), secretOf, reuse: reusePackages,
    held: throttledProviders,
    helpers: rescueHelpers,
    reviewContext: (folder, preferred, author) => {
      const available = [], reserve = [];
      for (const { id } of agents([preferred])) {
        if (coolingDown(id)) continue;
        const metered = costs.billingOf(id) === 'metered';
        if (metered && id !== preferred && id !== author) continue;
        if (feasibleJob({ provider: id, model: providers.modelFor(id, 'hard') }, 'review')) available.push(id);
        else if (!metered && liveQuota.low(id)?.left > 0) reserve.push(id);
      }
      return { ...settings.blindReview, externalAction: Boolean(github.link(folder)), available, reserve,
        quotas: liveQuota.forRouting(quota.LIVE), work: workload() };
    },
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
    pickJob: ({ step, active = null, exclude = [], lease }) => {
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
        lease: swap ? null : lease,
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
    preflight: ({ request, module, cwd, files, commit, folder, trials, draft }) => {
      const done = flowStats.timer(request, 'verify');
      const regressions = !draft && settings.counterexamples && counterexampleArchive
        ? counterexampleArchive.regressions(request, module) : [];
      const allTrials = [...(trials || []), ...regressions];
      const check = preflight.run({
        cwd, files, python, gatesFrom: folder, trials, regressions,
        webCheck: draft ? null : (folder, touched) => artifacts.capture(request, module, folder, touched, { commit, trials: allTrials }),
      });
      return done ? check.finally(done) : check;
    },
    counterexamples: ({ request, module, cwd, files, commit, folder, trials }) => require('./counterexample').hunt({
      cwd, files, trials, enabled: settings.counterexamples, archive: counterexampleArchive, request, module,
      playTrials: async (copy, list) => {
        const cap = await artifacts.capture(request, module, copy, files, { commit, trials: list, tag: 'cx', simulateExternal: true });
        return cap?.trials || [];
      },
    }),
    stageRefs: (request, cwd, prompt, module) => attachments.stageInto(request, cwd) + require('./preview-points').stage(artifacts, request, module, cwd, prompt),
    // Local files the project lists in .worktreeinclude are copied into the AI's work copy. Keys and passwords never are.
    syncIncludes: (ws, folder, targetDir) => ws.syncLocalIncludes(folder, targetDir),
    placeReviewPreview: (request, module, snapshotDir) => artifacts.placeForReview(request, module, snapshotDir),
    gotchasFor: folder => memory.matchGotchas(folder, '', { limit: 5 }).map(g => g.text),
    lessonsFor: (ids, folder) => libraryShelf.lessonsText(ids, id => publicLesson(id, folder)),
    briefFor: (folder, query) => projectStore ? projectStore.workerBrief(folder, query) : '',
    layeredContextFor: ({ folder, query, moduleQuery, targetPaths }) => {
      const repoFacts = contextRules.readRepoFacts(folder);
      const pathRules = contextRules.matchPathRules(contextRules.readPathRules(folder), targetPaths);
      const task = [moduleQuery, query].filter(Boolean).join(' ');
      const projectBrief = projectStore ? projectStore.workerBrief(folder, task) : '';
      const gotchas = memory
        ? memory.matchGotchas(folder, task, { moduleName: moduleQuery || '', recordHit: true }).map(g => g.text)
        : [];
      const base = contextRules.composeLayeredContext({ repoFacts, matchedRules: pathRules, projectBrief, gotchas });
      const guild = neighborhoodGuild.collectGuildContext({
        currentFolder: folder,
        query: moduleQuery || query,
        projects: settings ? settings.projects : [],
        lessonsFor: f => guildLessons(f), team: teamScope,
        localLibrary,
      });
      return base + guild + (skillStore ? skillStore.promptFor(folder, task) : '');
    },
    serverHolds: { held: o => serverTools?.held(serverTools.scopeOf(o)) || null, hold: (o, commit) => { const s = serverTools?.scopeOf(o); if (s && (commit || serverTools.held(s))) serverTools.hold(s, commit); } },
    selfLook: true,   // 界面做完自己看一眼截图再改 (2026-12-23, the user)
    finalCheck: true,   // 成品检查: a fresh AI looks at the whole finished product (2026-12-22, the user)
    maxParallelFor: folder => (projectStore ? projectStore.get(folder).pacing.maxParallel : null),
    swarmFor: runSwarmFor,   // /swarm N: N modules of one request at once; without it one at a time
    // 写代码的 AI 发现的别的事（request-scope.js）：不塞进这条需求，合成总管对话里的一张勾选卡片，人勾了才另开
    onOutOfScope: async ({ request, folder, name, items }) => {
      if (!folder || !projectStore) return;
      const item = await requireBackend().request('request.get', { folder, request }).catch(() => null);
      const title = String(item?.text || name || '这条需求').split(/\r?\n/)[0];
      const card = projectStore.addScopeSuggestions(folder, request, title, items.map(x => requestScope.suggestion(x, name)),
        { maxCard: requestScope.MAX_CARD, cardText: requestScope.cardText });
      if (card) send('coordinator:changed', { folder });
    },
    onRepair: (request, stage, fixed) => flowStats.repaired(request, stage, fixed),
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
  worker.leadTiers = () => require('./difficulty').modelTiers(agents(), providers.modelFor, settings.dispatchMode);
  worker.flowStats = flowStats;
  worker.leadTools = new (require('./lead-tools').LeadTools)({ on: () => settings.devTools, handsOff: () => settings.handsOff !== 'watch',
    allowed: step => projectStore.leadPilot(step.folder, step.request) === true,
    shelf: () => libraryTexts.shelf(), text: (kind, entry) => libraryTexts.read(kind, entry),
    role: (id, project) => catalog.getRole(id, project), log: decisionLog });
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
  quitWork = makeQuitWork();
  aiKnown.then(resumeWork).catch(() => {});
  window.once('ready-to-show', () => {
    appUpdater.check({ force: false }).then(v => { if (v.hasUpdate) send('app-update:changed', v); }).catch(() => {});
    aiKnown.then(checkCutOffUpdates).catch(() => {}).finally(() => {
      // every chosen AI is started once with --version, so work is never handed to one that cannot start
      Promise.all(settings.available.map(id => providers.detect(id, { latest: false }).catch(() => null)))
        .then(found => { noteDetected(found.filter(Boolean)); if (brokenAI.size) send('providers:broken', {}); });
    });
  });
});

app.on('will-quit', () => feishuBridge?.stop());
app.on('window-all-closed', () => app.quit());
// macOS, a click on the Dock icon: the system brings a minimized window back only when no other window shows, and the capsule on the
// desktop (desk-isle.js) is one
app.on('activate', () => { if (window && !window.isDestroyed() && window.isMinimized()) window.restore(); });
app.on('before-quit', event => {
  if (holdUpdates(event)) return;
  if (holdClose(event)) return;
  budget?.cancelWaiting();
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
