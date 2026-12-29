'use strict';
const { writeStateJson } = require('./state-json');
// The app's own small settings file (in the app's user-data folder, never in a project): the project folder (and the ones used
// before, for the list of finished projects), which AI services the
// user has, which ones they said they signed in to, who does the planning, and which of the user's own roles (custom-roles.js) the
// planning follows. Never a credential (keys live in secrets.js).
// Who does each module, with which model, is written in the outline by the planning AI (docs/desktop-planning-design.md).

const fs = require('node:fs');
const path = require('node:path');

const PROVIDER_IDS = new Set(['claude', 'codex', 'antigravity', 'kimi', 'grok', 'deepseek', 'glm', 'openai-compat']);
// Gemini CLI no longer serves personal Google accounts; a saved 'gemini' now means Google's Antigravity CLI.
const RENAMED = Object.freeze({ gemini: 'antigravity' });
const renamed = id => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(RENAMED, id) ? RENAMED[id] : id);
const ROLE_IDS = ['plan', 'write', 'review', 'ui'];
const HANDS_OFF = ['watch', 'easy', 'full'];
const DISPATCH_MODES = ['save', 'balanced', 'quality'];   // 派活旋钮 (costs.js): 省钱 / 均衡 / 质量优先
const { ENGINES, DEPTH_TIERS } = require('./deep-research');
const difficulty = require('./difficulty');
function surveyEngineId(id) {
  if (typeof id !== 'string') return null;
  if (id === 'gemini') return 'gemini-browser'; // saved before the member extension: keep the same browser profile
  return ['gemini-member', 'gemini-browser', 'papers-only'].includes(id) || Object.hasOwn(ENGINES, id) ? id : null;
}
const SURVEY_PAPERS = [12, 30, 45, 50, 100];   // 调研开工前读多少篇论文 (field-papers.js)
const CLEANING_FREQUENCIES = ['daily','weekly','monthly','off'];
const CUSTOM_ROLE_ID = /^r-[0-9a-f]{16}$/;
const cleanDistrictName = name => Array.from(name.trim()).slice(0, 20).join('').trimEnd();
class Settings {
  constructor(file) {
    this.file = file;
    this.value = load(file);
    // A model id fixed when the file was read (a bare "astra" becomes gpt-6.3-astra, and so does the old default gpt-6.2-astra) is written back, so the file says what is used.
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (['research', 'runner'].some(k => raw?.roles?.[k]?.model && this.value.roles[k] && raw.roles[k].model !== this.value.roles[k].model)) this._save();
    } catch { /* no file yet */ }
  }

  get districtName() { return this.value.districtName || '我的小区'; }
  setDistrictName(name) {
    if (typeof name !== 'string') throw new Error('请求格式不对');
    this.value.districtName = cleanDistrictName(name);
    this._save();
    return this.districtName;
  }

  get project() { return this.value.project; }
  get feishuOwner() { return this.value.feishuOwner || ''; }
  teamFor(folder) {
    return folder && this.value.projects.includes(folder) ? this.value.projectTeams[require('./attention').projectId(folder)] || '' : '';
  }
  setCollaboration(folder, team, owner) {
    if (owner !== '' && !require('./feishu-bridge').validOwner(owner)) throw new Error('请填写飞书 Open ID');
    if (team !== '' && (!require('./team-scope').validTeam(team) || !this.value.projects.includes(folder))) throw new Error('请打开项目，团队名只用文字、数字、下划线或短横线');
    const projectTeams = { ...this.value.projectTeams };
    if (folder) {
      const key = require('./attention').projectId(folder);
      if (team) projectTeams[key] = team;
      else delete projectTeams[key];
    }
    this._save({ ...this.value, projectTeams, feishuOwner: owner });
  }

  setProject(folder) {
    this.value.project = folder;
    this.value.projects = [folder, ...this.value.projects.filter(f => f !== folder)];
    this.value.removed = this.value.removed.filter(r => r.folder !== folder);   // chosen again: it is back on the list
    this._save();
  }

  // Taken off the list (project-shelf.js), the latest first: { folder, at }. Nothing of the project itself is touched.
  get removed() { return this.value.removed.map(r => ({ ...r })); }
  isRemoved(folder) { return this.value.removed.some(r => r.folder === folder); }
  // Every folder the app still keeps something for, on the list or off it.
  get everyProject() { return [...this.value.projects, ...this.value.removed.map(r => r.folder)]; }
  // exists(folder): which of the others may be the open one afterwards
  removeProject(folder, exists = () => true) {
    if (!this.value.projects.includes(folder)) return;
    this.value.projects = this.value.projects.filter(f => f !== folder);
    this.value.removed = [{ folder, at: Date.now() }, ...this.value.removed.filter(r => r.folder !== folder)];
    if (this.value.project === folder) this.value.project = this.value.projects.find(f => exists(f)) || null;
    this._save();
  }
  restoreProject(folder) {
    if (!this.isRemoved(folder)) return;
    const open = this.value.project;
    this.value.removed = this.value.removed.filter(r => r.folder !== folder);
    this.value.projects = [...(open ? [open] : []), folder, ...this.value.projects.filter(f => f !== folder && f !== open)];
    this._save();
  }
  // Projects archived before a handed-over one left the list by itself: swept once, so that one put back stays.
  get archivedSwept() { return this.value.archivedSwept === true; }
  sweptArchived() { this.value.archivedSwept = true; this._save(); }

  // Every project folder the user has chosen, the newest first (the current one included).
  get projects() { return [...this.value.projects]; }

  get directApi() { return this.value.directApi || null; }
  setDirectApi(input) {
    const directApi = require('./transports/http-transport').configOf(input);
    this._save({ ...this.value, directApi });
  }

  get available() { return [...this.value.available]; }

  setAvailable(ids) {
    if (!Array.isArray(ids) || ids.some(id => !PROVIDER_IDS.has(id))) throw new Error('unknown provider');
    this.value.available = [...PROVIDER_IDS].filter(id => ids.includes(id));
    const pins = new Set(this.value.pinnedRoles || []);
    for (const r of ROLE_IDS) {
      if (this.value.roles[r] && !this.value.available.includes(this.value.roles[r])) {
        this.value.roles[r] = null;
        pins.delete(r);
      }
    }
    this.value.pinnedRoles = [...pins];
    this._save();
  }

  connected(id) { return this.value.connected[id] === true; }

  setConnected(id, yes) {
    if (!PROVIDER_IDS.has(id)) throw new Error('unknown provider');
    this.value.connected[id] = yes === true;
    this._save();
  }

  get researchPinned() { return this.value.researchPinned === true; }   // the person picked the research lead themselves
  get personalRouting() { return this.value.personalRouting === true; }
  get roles() { return { ...this.value.roles }; }

  // Roles explicitly chosen by the user (via role:set); auto-filled defaults from providers:choose are not pinned,
  // so data-driven cost/quality recommendations (costs.recommend) remain active until the user locks a role.
  get pinnedRoles() {
    const out = {};
    for (const r of this.value.pinnedRoles || []) if (this.value.roles[r]) out[r] = true;
    return out;
  }

  setDriveClient(id){this.value.driveClientId=id;this._save();}
  setDriveBinding(binding){this.value.driveBinding=binding;this._save();}
  noteModelFolder(){if(this.value.modelFolderAsked)return false;this.value.modelFolderAsked=true;this._save();return true;}
  noteMirror(){if(this.value.mirrorNoted)return false;this.value.mirrorNoted=true;this._save();return true;}
  get modelStore() { return this.value.modelStore || {folder:null, detected:false}; }
  setModelStore(folder, detected = false, mode) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('请选择网盘同步文件夹');
    this.value.modelStore = {folder, detected: detected === true,...(['stream','mirror'].includes(mode)?{mode}:{})}; this._save();
  }
  noteSingleAI() {
    if (this.value.singleAISeen) return false;
    this.value.singleAISeen = true; this._save(); return true;
  }
  setRole(roleId, providerId, { pinned = true } = {}) {
    if (['research','runner'].includes(roleId)) {
      if (roleId === 'research' && providerId === null) {
        this.value.personalRouting = true;
        delete this.value.researchPinned;
        this._save();
        return;
      }
      if (providerId == null && roleId === 'runner') delete this.value.roles.runner;
      else {
        if (!PROVIDER_IDS.has(providerId?.provider) || !(providerId.model === null || typeof providerId.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(providerId.model))) throw new Error('请选择有效的 AI 和模型');
        const model = providerId.provider === 'codex' ? require('./research-roles').codexModel(providerId.model) : require('./providers').allowedModel(providerId.provider, providerId.model).model;
        this.value.roles[roleId] = {provider:providerId.provider, model};
        if (roleId === 'research') { delete this.value.personalRouting; this.value.researchPinned = true; }
      }
      this._save(); return;
    }
    if (!ROLE_IDS.includes(roleId)) throw new Error('unknown role');
    if (providerId !== null && !this.value.available.includes(providerId)) throw new Error('unknown provider');
    this.value.roles[roleId] = providerId;
    const pins = new Set(this.value.pinnedRoles || []);
    if (pinned && providerId !== null) pins.add(roleId);
    else pins.delete(roleId);
    this.value.pinnedRoles = [...pins];
    this._save();
  }

  get planRole() { return this.value.planRole; }

  setPlanRole(id) {
    if (id !== null && (typeof id !== 'string' || !CUSTOM_ROLE_ID.test(id))) throw new Error('unknown role');
    this.value.planRole = id;
    this._save();
  }

  // 规划室的点评席: the AIs asked for their opinion (挑毛病) each time an outline is written; [] = nobody
  get critics() { return this.value.critics; }

  setCritics(ids) {
    if (!Array.isArray(ids) || ids.length > 6 || ids.some(id => !this.value.available.includes(id))) throw new Error('unknown provider');
    this.value.critics = [...new Set(ids)];
    this._save();
  }

  // the phone link's port (phone.js): the same every time, so a phone's saved page keeps working
  get phonePort() { return this.value.phonePort; }

  setPhonePort(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('bad port');
    this.value.phonePort = port;
    this._save();
  }

  // 在外面也能用: the phone link also through the app's own Tailscale node (tailnet.js). Turned on by itself the first time the
  // person opens 「设置 → 手机」 (remoteChosen false), so the first QR code already works away from home; off once they turn it off.
  get remote() { return this.value.remote === true; }
  get remoteChosen() { return typeof this.value.remote === 'boolean'; }

  setRemote(yes) {
    this.value.remote = yes === true;
    this._save();
  }

  // How much the user hands over, one switch with three levels (HANDS_OFF):
  //   watch: the user confirms the outline and accepts what only a person can check;
  //   easy (省心托管): the AIs polish the outline, the reviewing AI also checks the screenshot/person criteria, nothing stops midway;
  //   full (全交给 AI): as easy, and the polished outline starts by itself when the project's 7-day approval covers it.
  // Every level stops once at the end for the user to look before anything goes into the project folder, and the red lines
  // (deleting files, writing outside the project, paid network use, accounts and keys) are always asked.
  get handsOff() { return HANDS_OFF.includes(this.value.handsOff) ? this.value.handsOff : 'watch'; }
  get autopilot() { return this.handsOff !== 'watch'; }

  setHandsOff(level) {
    if (!HANDS_OFF.includes(level)) throw new Error('refused');
    this.value.handsOff = level;
    delete this.value.autopilot;
    this._save();
  }

  setAutopilot(yes) { this.setHandsOff(yes === true ? 'easy' : 'watch'); }

  get blindReview() {
    return { strict: this.value.blindReview?.strict === true, alwaysTwo: this.value.blindReview?.alwaysTwo === true };
  }

  setBlindReview({ strict, alwaysTwo }) {
    if (typeof strict !== 'boolean' || typeof alwaysTwo !== 'boolean') throw new Error('refused');
    this._save({ ...this.value, blindReview: { strict, alwaysTwo } });
  }

  // 派活旋钮: how modules are handed out by cost (costs.js); 均衡 until the user turns it
  get dispatchMode() { return DISPATCH_MODES.includes(this.value.dispatchMode) ? this.value.dispatchMode : 'balanced'; }

  setDispatchMode(mode) {
    if (!DISPATCH_MODES.includes(mode)) throw new Error('refused');
    this._save({ ...this.value, dispatchMode: mode });
  }

  // 开发插件 (lead-tools.js): tools for the AIs that write code; off until the user turns it on
  get devTools() { return this.value.devTools === true; }
  setDevTools(on) { this._save({ ...this.value, devTools: on === true }); }

  // 1C 反例生成：默认开；关掉后独立盲审（0C）仍照常进行
  get counterexamples() { return this.value.counterexamples !== false; }
  setCounterexamples(on) {
    if (typeof on !== 'boolean') throw new Error('refused');
    this._save({ ...this.value, counterexamples: on });
  }

  // 难度分的两个门槛 (difficulty.js): changed only when the user agrees to a suggestion; asked: when one was last turned down
  get difficultyLimits() { return difficulty.clean(this.value.difficultyLimits); }
  setDifficultyLimits(value) { this._save({ ...this.value, difficultyLimits: difficulty.clean(value) }); }

  // 调研开工前读多少篇论文 (2026-11-30): the most recent related papers a survey floor reads before judging the direction.
  get surveyPapers() { return this.value.surveyPapers ?? DEPTH_TIERS[this.surveyDepth].paperLimit; }
  get surveyDepth() { return this.value.surveyDepth || 'standard'; }
  get surveyEngine() { return this.value.surveyEngine || 'gemini-member'; }
  setSurveyDepth(depth) {
    if (!Object.hasOwn(DEPTH_TIERS, depth)) throw new Error('调研深度不对');
    this._save({ ...this.value, surveyDepth: depth });
  }
  setSurveyEngine(engine) {
    const id = surveyEngineId(engine);
    if (!id) throw new Error('调研服务不对');
    this._save({ ...this.value, surveyEngine: id });
  }
  setSurveyPapers(n) {
    if (!SURVEY_PAPERS.includes(n)) throw new Error('refused');
    this._save({ ...this.value, surveyPapers: n });
  }

  // Google Scholar through the 浏览器小窗 (no API; 2026-11-30 the person chose on by default)
  get scholarSearch() { return this.value.scholarSearch !== false; }
  setScholarSearch(on) { this._save({ ...this.value, scholarSearch: on === true }); }

  // 灵动岛跟到桌面顶上 (desk-isle.js): on until the person turns it off
  get deskIsle() { return this.value.deskIsle !== false; }
  setDeskIsle(on) {
    this.value.deskIsle = on === true;
    this._save();
  }

  // 手机灵动岛推送 (pushward.js): off until the person pastes a PushWard key and turns it on
  get pushward() { return this.value.pushward === true; }
  setPushward(on) {
    this.value.pushward = on === true;
    this._save();
  }

  // 以后默认分享 (share-offers.js): off until the person turns it on
  get autoShare() { return this.value.autoShare === true; }
  setAutoShare(on) {
    this.value.autoShare = on === true;
    this._save();
  }

  get cleaningFrequency() { return this.value.cleaningFrequency || 'weekly'; }
  setCleaningFrequency(value) {
    if (!CLEANING_FREQUENCIES.includes(value)) throw new Error('请选择有效的清洁频率');
    this.value.cleaningFrequency = value;
    this._save();
  }

  // 同步到 Obsidian: the folder (the user's vault) a project's maintenance notes are kept in, picked once (obsidian.js); null: off.
  notesVault(folder) { return Object.prototype.hasOwnProperty.call(this.value.notesVaults, folder) ? this.value.notesVaults[folder] : null; }

  setNotesVault(folder, vault) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || (vault !== null && (typeof vault !== 'string' || !path.isAbsolute(vault)))) {
      throw new Error('refused');
    }
    if (vault === null) delete this.value.notesVaults[folder];
    else this.value.notesVaults[folder] = vault;
    this._save();
  }

  // 项目放在 GitHub 上: whether 「在 GitHub 上建个私有仓库放代码」 starts ticked on a new project's card (the user's last answer; yes at first)
  get githubRepo() { return this.value.githubRepo !== false; }

  setGithubRepo(yes) {
    this.value.githubRepo = yes === true;
    this._save();
  }

  _save(value = this.value) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, value, 2);
    this.value = value;
  }
}

function load(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { raw = {}; }
  const project = typeof raw.project === 'string' && path.isAbsolute(raw.project) ? raw.project : null;
  let directApi;
  if (raw.directApi) {
    try { directApi = require('./transports/http-transport').configOf(raw.directApi); }
    catch { /* invalid saved endpoints are never contacted */ }
  }
  const had = Array.isArray(raw.available) ? raw.available.map(renamed) : [];
  const available = [...PROVIDER_IDS].filter(id => had.includes(id));
  const connected = {};
  // A renamed provider is a different program: the user signs in to it again, so it is not carried over as connected.
  for (const id of PROVIDER_IDS) if (raw.connected && raw.connected[id] === true) connected[id] = true;
  const roles = {};
  for (const r of ROLE_IDS) {
    const chosen = renamed(raw.roles && raw.roles[r]);
    roles[r] = typeof chosen === 'string' && available.includes(chosen) ? chosen : null;
  }
  // A settings file from before pinnedRoles cannot tell a role the user chose from one filled in for them: keep every role it
  // names as the user's choice, so an upgrade never overrides a choice. Roles filled in from then on are not pinned.
  const pinnedRoles = (Array.isArray(raw.pinnedRoles) ? [...new Set(raw.pinnedRoles)] : ROLE_IDS)
    .filter(r => ROLE_IDS.includes(r) && roles[r]);
  roles.research = {...require('./research-roles').DEFAULT_RESEARCH};
  for (const key of ['research','runner']) {
    const job = raw.roles?.[key];
    if (PROVIDER_IDS.has(job?.provider) && (job.model === null || typeof job.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(job.model))) {
      // a saved bare family name ("astra", which Codex does not know) becomes the real model id
      // a model the user no longer allows (DeepSeek V4 Pro) becomes the allowed one (V4.1 Flash) and is written back
      roles[key] = { provider: job.provider, model: job.provider === 'codex' ? require('./research-roles').codexModel(job.model) : require('./providers').allowedModel(job.provider, job.model).model };
    }
  }
  const planRole = typeof raw.planRole === 'string' && CUSTOM_ROLE_ID.test(raw.planRole) ? raw.planRole : null;
  const projects = [...new Set([project, ...(Array.isArray(raw.projects) ? raw.projects : [])]
    .filter(f => typeof f === 'string' && path.isAbsolute(f)))];
  const removed = (Array.isArray(raw.removed) ? raw.removed : [])
    .filter((r, i, all) => typeof r?.folder === 'string' && path.isAbsolute(r.folder) && !projects.includes(r.folder) && all.findIndex(x => x?.folder === r.folder) === i)
    .map(r => ({ folder: r.folder, at: Number.isFinite(r.at) ? r.at : 0 }));
  const phonePort = Number.isInteger(raw.phonePort) && raw.phonePort >= 1024 && raw.phonePort <= 65535 ? raw.phonePort : null;
  const critics = Array.isArray(raw.critics) ? [...new Set(raw.critics.map(renamed))].filter(id => available.includes(id)).slice(0, 6) : [];
  // the earlier on/off 省心托管 switch is the middle level
  const handsOff = HANDS_OFF.includes(raw.handsOff) ? raw.handsOff : raw.autopilot === true ? 'easy' : 'watch';
  const notesVaults = {};
  for (const [f, v] of Object.entries(raw.notesVaults && typeof raw.notesVaults === 'object' ? raw.notesVaults : {}).slice(0, 100)) {
    if (path.isAbsolute(f) && typeof v === 'string' && path.isAbsolute(v)) notesVaults[f] = v;
  }
  return { ...(directApi ? { directApi } : {}), ...(typeof raw.driveClientId==='string' && /^[\w-]{6,180}\.apps\.googleusercontent\.com$/.test(raw.driveClientId)?{driveClientId:raw.driveClientId}:{}), modelFolderAsked:raw.modelFolderAsked===true, mirrorNoted:raw.mirrorNoted===true, ...(typeof raw.driveBinding?.account==='string' && raw.driveBinding.folder===raw.modelStore?.folder?{driveBinding:raw.driveBinding}:{}), singleAISeen: raw.singleAISeen === true,
    ...(typeof raw.modelStore?.folder === 'string' && path.isAbsolute(raw.modelStore.folder) ? {modelStore:{folder:raw.modelStore.folder, detected:raw.modelStore.detected===true,...(['stream','mirror'].includes(raw.modelStore.mode)?{mode:raw.modelStore.mode}:{})}} : {}),
    feishuOwner: require('./feishu-bridge').validOwner(raw.feishuOwner) ? raw.feishuOwner : '',
    projectTeams: Object.fromEntries(Object.entries(raw.projectTeams || {}).filter(([k, v]) =>
      /^[a-f0-9]{16}$/.test(k) && require('./team-scope').validTeam(v))),
    districtName: typeof raw.districtName === 'string' ? cleanDistrictName(raw.districtName) : '', project, available, connected, roles, pinnedRoles, planRole, critics, projects, removed, phonePort, remote: typeof raw.remote === 'boolean' ? raw.remote : null, handsOff, notesVaults,
    ...(CLEANING_FREQUENCIES.includes(raw.cleaningFrequency) ? {cleaningFrequency:raw.cleaningFrequency} : {}),
    ...(raw.autoShare === true ? { autoShare: true } : {}),
    ...(raw.archivedSwept === true ? { archivedSwept: true } : {}),
    ...(raw.deskIsle === false ? { deskIsle: false } : {}),
    ...(raw.pushward === true ? { pushward: true } : {}),
    ...(raw.devTools === true ? { devTools: true } : {}),
    ...(raw.counterexamples === false ? { counterexamples: false } : {}),
    ...(typeof raw.githubRepo === 'boolean' ? { githubRepo: raw.githubRepo } : {}),
    ...(raw.personalRouting === true ? { personalRouting: true } : {}),
    ...(raw.researchPinned === true ? { researchPinned: true } : {}),
    ...(raw.difficultyLimits ? { difficultyLimits: difficulty.clean(raw.difficultyLimits) } : {}),
    ...(raw.blindReview ? { blindReview: { strict: raw.blindReview.strict === true, alwaysTwo: raw.blindReview.alwaysTwo === true } } : {}),
    ...(DISPATCH_MODES.includes(raw.dispatchMode) ? { dispatchMode: raw.dispatchMode } : {}),
    ...(raw.surveyDepth == null || raw.surveyDepth === '' ? {} : {
      surveyDepth: typeof raw.surveyDepth === 'string' && Object.hasOwn(DEPTH_TIERS, raw.surveyDepth) ? raw.surveyDepth : 'quick',
    }),
    // Only a new, unset profile uses the new default. An explicit unrecognized choice never opts anyone into an external account.
    surveyEngine: raw.surveyEngine == null || raw.surveyEngine === '' ? 'gemini-member' : surveyEngineId(raw.surveyEngine) || 'papers-only',
    ...(SURVEY_PAPERS.includes(raw.surveyPapers) ? { surveyPapers: raw.surveyPapers } : {}),
    ...(typeof raw.scholarSearch === 'boolean' ? { scholarSearch: raw.scholarSearch } : {}) };
}

module.exports = { Settings, ROLE_IDS, HANDS_OFF, DISPATCH_MODES, SURVEY_PAPERS };
