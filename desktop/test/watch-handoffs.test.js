'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { History } = require('../src/board-history');
const { HeldWork } = require('../src/held-work');
const { DiagnosticLog } = require('../src/diagnostics');
const { McpConfig } = require('../src/core/mcp-config');
const records = require('../src/research-records');
const attention = require('../src/attention');
const watch = require('../scripts/watch-handoffs');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'watch-handoffs.js');
const FOLDER = path.join(path.sep, 'work', 'brake-study'), OTHER = path.join(path.sep, 'work', 'other');
const NOW = Date.now(), MIN = 60 * 1000;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-handoffs-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// 一份走完三层的 userData：派工、暂停、诊断和外部 MCP 由软件自己的模块写，格式一变这里就会先红。
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, 'data-'));
  const put = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  };
  const thresholds = [{ key: 'brake', label: '刹车距离', op: '<=', target: 0.5 }];
  const { record, data } = records.build({ text: 'id,brake\na,0.4\nb,0.42\nc,0.44\n', thresholds, round: 1, request: 'r-lab' });
  const survey = { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '甲', reason: '够用', discarded: [], sources: ['Paper A https://example.org/a'] };
  const lab = { request: 'r-lab', folder: FOLDER, goal: '缩短刹车距离', stairs: '下面几层交上来的：推荐「甲」', confirmed: true, status: 'done', ask: null,
    roadmap: { goal: '缩短刹车距离', thresholds, collection: 'manual' }, rounds: [{ n: 1, title: '基线', step: 'decided', record, data }],
    handoff: { best: { n: 1 } }, updatedAt: NOW - 5 * MIN };
  const paper = { request: 'r-paper', folder: FOLDER, template: 'writing', status: 'done', step: 'publish', handoff: '成稿', updatedAt: NOW - MIN,
    paper: { sections: [{ title: '结果', body: '刹车距离为 {{F1}}。' }],
      evidence: { facts: { F1: '实测' }, factInfo: { F1: { type: 'measurement', request: 'r-lab', round: 1, record: record.id, origin: 'manual' } } } } };
  const floors = [
    { id: 'f-survey', name: '调研', template: 'survey', state: 'done', requests: ['r-survey'], handoff: '推荐「甲」', package: survey, doneAt: NOW - 20 * MIN },
    { id: 'f-lab', name: '实验', template: 'research', state: 'done', requests: ['r-lab'], handoff: '第 1 轮达标', doneAt: NOW - 5 * MIN,
      package: { best: { n: 1, title: '基线', metrics: { brake: 0.42 }, conclusion: '达标' }, deadEnds: [] } },
    { id: 'f-paper', name: '写作', template: 'writing', state: 'done', requests: ['r-paper'], handoff: '成稿', package: { title: '论文', chapters: ['chapters/1.md'], sources: ['Paper A'] }, doneAt: NOW - MIN },
  ];
  const data_ = { dir, put, record: record.id, floors, lab, paper,
    saveFloors: () => put('floors.json', { projects: { [FOLDER]: { floors, topic: { id: 't1' } }, [OTHER]: { floors: [] } } }),
    saveLab: () => put('research/r-lab.json', lab), savePaper: () => put('documents/r-paper.json', paper) };
  data_.saveFloors(); data_.saveLab(); data_.savePaper();
  put('documents/r-survey.json', { request: 'r-survey', folder: FOLDER, template: 'survey', status: 'done', step: 'publish', draft: survey, handoff: '推荐「甲」', updatedAt: NOW - 20 * MIN });
  put('documents/r-survey-调研快照.json', { any: 'side file' });
  put('ideas.json', { cards: { i1: { id: 'i1', title: '刹车', status: 'grown', result: { project: attention.projectId(FOLDER), name: 'brake' } } } });
  let at = NOW - 30 * MIN;
  const history = new History(path.join(dir, 'board-history.json'), () => at);
  data_.call = (request, status, { when = NOW - 10 * MIN, ms = 1000, effort = 'high', provider = 'claude', folder = FOLDER, ...more } = {}) => {
    at = when;
    const entry = history.begin({ folder, root: request, request, provider, model: 'opus', effort, step: 'draft', ...more });
    entry.start();
    at += ms;
    if (status) entry.finish(status);
    else history.save();
  };
  data_.call('r-survey', 'returned', { when: NOW - 25 * MIN });
  data_.hold = (request, when) => new HeldWork(path.join(dir, 'held-work.json'), { now: () => when }).hold(request, { folder: FOLDER });
  data_.log = (when = NOW) => new DiagnosticLog(path.join(dir, 'logs'), { now: () => new Date(when) });
  data_.log().record('shelf', { message: '整理了一次' });
  const mcp = new McpConfig({ mcpServers: { zotero: { command: 'node', env: { KEY: 'private-literal' } } } });
  mcp.setEnabled(FOLDER, 'zotero', true);
  mcp.save(path.join(dir, 'external-mcp.json'));
  return data_;
}
const look = (f, options = {}) => {
  const snap = watch.takeSnapshot(f.dir, { now: NOW, ...options });
  return { snap, alerts: watch.findAlerts(snap, options) };
};
const types = alerts => alerts.map(a => a.type);
const one = (alerts, type) => {
  assert.deepEqual(types(alerts), [type], JSON.stringify(alerts, null, 1));
  return alerts[0];
};

test('正常流转：七关全过、没有异常，格式和软件自己写的一致', () => {
  const f = fixture(), { snap, alerts } = look(f);
  assert.deepEqual(alerts, []);
  assert.deepEqual(snap.unreadable, []);
  assert.equal(snap.tasks.size, 3, '旁边的调研快照不是任务');
  assert.equal(snap.unowned, 0, '派工记录的哈希认得出是谁的');
  assert.deepEqual(watch.gatesOf(FOLDER, snap, alerts).map(g => g.state), Array(7).fill('pass'));
  const report = watch.renderReport(snap, alerts);
  assert.match(report, /结论：通过/);
  assert.match(report, new RegExp('引用了 ' + f.record));
  assert.equal(watch.projectId(FOLDER), attention.projectId(FOLDER));
});

test('HOLD_VIOLATION：暂停 10 秒内派出的不算，之后的算，恢复后就没有了', () => {
  const f = fixture(), held = NOW - 5 * MIN;
  f.hold('r-paper', held);
  f.call('r-paper', 'returned', { when: held + 9000, ms: 500 });
  f.call('r-lab', 'returned', { when: held + MIN });   // 没暂停的需求照常
  assert.deepEqual(look(f).alerts, []);
  f.call('r-paper', 'returned', { when: held + 11000 });
  f.call('r-paper', 'cancelled', { when: held + 20000, step: 'check' });
  const a = one(look(f).alerts, 'HOLD_VIOLATION');
  assert.equal(a.request, 'r-paper');
  assert.equal(a.count, 2);
  assert.match(a.message, /暂停 11 秒后仍派出「起草」/);
  new HeldWork(path.join(f.dir, 'held-work.json')).release('r-paper');
  assert.deepEqual(look(f).alerts, []);
});

test('DIAG_ERROR：认出报错、超时和占用，同一句合并计数，普通记录不报', () => {
  const f = fixture(), log = f.log();
  for (const [kind, message] of [['uncaughtException', 'boom'], ['ipc_error', 'bad'], ['works', '请求超时'], ['works', 'write EPIPE'], ['works', 'SQLITE_BUSY: database is locked']])
    log.record(kind, { message });
  log.record('works', { message: 'write EPIPE' });
  log.record('attachments_swept', { meta: { removed: 2 } });
  fs.appendFileSync(path.join(f.dir, 'logs', 'diagnostics.jsonl'), '{"at":"正写到一半');
  const { alerts, snap } = look(f);
  assert.deepEqual(types(alerts), Array(5).fill('DIAG_ERROR'));
  assert.equal(alerts.find(a => /EPIPE/.test(a.message)).count, 2);
  assert.deepEqual(snap.unreadable, []);
  assert.deepEqual(look(f, { since: NOW + 1 }).alerts, []);
});

test('HANDOFF_GAP：实验缺上游来源、缺设计边界，写作缺实测编号或编了一个', () => {
  const f = fixture();
  f.lab.stairs = '';
  f.saveLab();
  const gap = one(look(f).alerts, 'HANDOFF_GAP');
  assert.match(gap.message, /上游来源是空的/);
  assert.deepEqual(watch.gatesOf(FOLDER, look(f).snap, [gap]).map(g => g.state), ['pass', 'pass', 'fail', 'pass', 'pass', 'pass', 'pass']);
  f.lab.stairs = '有';
  f.lab.roadmap.thresholds = [];
  f.saveLab();
  assert.match(one(look(f).alerts, 'HANDOFF_GAP').message, /设计边界/);
  Object.assign(f.lab, { roadmap: null, rounds: [], confirmed: false, status: 'running', updatedAt: NOW });
  f.floors[1].state = 'active'; f.floors[2].state = 'shell';
  f.paper.status = 'idle'; f.paper.step = 'draft';
  f.saveLab(); f.savePaper(); f.saveFloors();
  assert.deepEqual(look(f).alerts, [], '路线图还在写，不算缺');

  const g = fixture(), info = g.paper.paper.evidence.factInfo;
  info.F2 = { ...info.F1 };
  info.F1 = { type: 'threshold', request: 'r-lab' };   // 证据表里有编号，正文没引用到
  g.savePaper();
  assert.match(one(look(g).alerts, 'HANDOFF_GAP').message, new RegExp('应有 ' + g.record));
  info.F1 = { ...info.F2, record: 'M-00000000' };
  g.savePaper();
  assert.match(look(g).alerts.map(a => a.message).join(), /查不到的实测编号 M-00000000/);
});

test('HANDOFF_GAP：训练机实测没有 M- 编号，追溯到轮次就算数，两样都没有才报', () => {
  const f = fixture(), fact = f.paper.paper.evidence.factInfo.F1;
  delete f.lab.rounds[0].record;
  delete fact.record;
  f.saveLab(); f.savePaper();
  assert.deepEqual(look(f).alerts, []);
  f.paper.paper.evidence.factInfo = {};
  f.savePaper();
  assert.match(one(look(f).alerts, 'HANDOFF_GAP').message, /既没有 M- 实测编号，也追溯不到/);
});

test('HOLLOW_DONE：标了完成却没有产出；只有走不通的结论也算有产出', () => {
  const f = fixture();
  f.floors[1].package = { best: null, deadEnds: [{ n: 1, title: '基线', why: '不行' }] };
  f.saveFloors();
  assert.deepEqual(look(f).alerts, []);
  f.floors[0].package = null;
  f.floors[1].package = { best: null, deadEnds: [] };
  f.floors[2].package = { title: '论文', document: ' ', sources: [] };
  f.paper.handoff = '';
  f.saveFloors(); f.savePaper();
  const hollow = look(f).alerts.filter(a => a.type === 'HOLLOW_DONE');
  assert.deepEqual(hollow.map(a => a.key), ['f-survey', 'f-lab', 'f-paper', 'r-paper']);
});

test('ROUTING_ANOMALY：缺 effort，同一步连着失败三次；不分强度的那几家只提醒', () => {
  const f = fixture();
  f.call('r-lab', 'failed', { attempt: 1 });
  f.call('r-lab', 'returned', { attempt: 2, when: NOW - 9 * MIN });
  f.call('r-lab', 'failed', { attempt: 3, when: NOW - 8 * MIN });
  f.call('r-lab', 'failed', { attempt: 4, when: NOW - 7 * MIN });
  assert.deepEqual(look(f).alerts, [], '中间做成过一次，不算连着');
  f.call('r-lab', 'failed', { attempt: 5, when: NOW - 6 * MIN, provider: 'codex' });
  const a = one(look(f).alerts, 'ROUTING_ANOMALY');
  assert.equal(a.count, 3);
  assert.match(a.message, /连续失败 3 次（claude、codex）/);
  const g = fixture();
  g.call('r-lab', 'returned', { effort: null });
  g.call('r-lab', 'returned', { effort: null, provider: 'kimi' });
  assert.deepEqual(look(g).alerts.map(a => [a.type, a.level]), [['ROUTING_ANOMALY', 'error'], ['ROUTING_ANOMALY', 'warn']]);
});

test('STALL：在跑却没有落盘才报；等你拿主意、已暂停、刚落过盘都不报', () => {
  const f = fixture();
  Object.assign(f.lab, { status: 'running', updatedAt: NOW - 121 * 1000 });
  f.floors[1].state = 'active'; f.floors[2].state = 'shell'; f.floors[2].requests = [];
  f.saveFloors();
  const save = (touched = NOW - 121 * 1000) => {
    f.saveLab();
    fs.utimesSync(path.join(f.dir, 'research', 'r-lab.json'), touched / 1000, touched / 1000);
  };
  save();
  f.call('r-lab', null, { when: NOW - 125 * 1000 });
  const a = one(look(f).alerts, 'STALL');
  assert.equal(a.request, 'r-lab');
  assert.match(a.message, /121 秒.*1 次 AI 调用没返回/);
  assert.deepEqual(look(f, { stallMs: 180 * 1000 }).alerts, []);
  f.lab.ask = { kind: 'roadmap' }; save();
  assert.deepEqual(look(f).alerts, []);
  f.lab.ask = null; save(NOW - 1000);
  assert.deepEqual(look(f).alerts, []);
  save();
  f.hold('r-lab', NOW - 1000);
  assert.deepEqual(look(f).alerts, []);
});

const tree = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => {
  const file = path.join(e.parentPath, e.name), st = fs.statSync(file);
  return [path.relative(dir, file), st.mtimeMs, e.isFile() ? fs.readFileSync(file, 'utf8') : null];
}).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 30000 });

test('--once --report：写出 Markdown 和事件日志，退出码说结果，被监控的目录一个字节都没变', () => {
  const f = fixture(), out = fs.mkdtempSync(path.join(root, 'out-'));
  const report = path.join(out, 'sub', '报告.md'), events = path.join(out, 'events.jsonl');
  const ok = cli('--dir', f.dir, '--once', '--report', report);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(fs.readFileSync(report, 'utf8'), /^# 7 关交接验收报告/);

  f.hold('r-paper', NOW - 5 * MIN);
  f.call('r-paper', 'returned', { when: NOW - MIN });
  f.log().record('uncaughtException', { message: 'boom' });
  f.lab.stairs = '';
  f.saveLab();
  const before = tree(f.dir);
  const bad = cli('--dir', f.dir, '--once', '--report', report, '--out', events);
  assert.equal(bad.status, 1, bad.stderr);
  assert.deepEqual(tree(f.dir), before);
  const text = fs.readFileSync(report, 'utf8');
  assert.match(text, /结论：未通过，3 项异常/);
  assert.match(text, /## brake-study\n\n\| 关 \| 内容 \| 结果 \| 依据 \|\n/);
  assert.equal(text.match(/^\| [1-7] \| /gm).length, 7 * 2);
  const rows = fs.readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r => r.kind).sort(), ['DIAG_ERROR', 'HANDOFF_GAP', 'HOLD_VIOLATION']);
  assert.doesNotMatch(text + bad.stdout, /private-literal/, '外部 MCP 的密钥不进报告');
  assert.equal(cli('--dir', f.dir, '--once', '--project', 'OTHER').status, 1, '诊断不分项目');
  assert.doesNotMatch(cli('--dir', f.dir, '--once', '--project', 'OTHER').stdout, /brake-study/);
});

test('输出落在被监控目录里会被拒绝，绕软链接也不行；参数和目录不对退出码是 2', t => {
  const f = fixture(), before = tree(f.dir);
  for (const flag of ['--out', '--report']) {
    const r = cli('--dir', f.dir, '--once', flag, path.join(f.dir, 'logs', '..', 'new', 'x.md'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /不能写进被监控的目录/);
  }
  assert.equal(cli('--dir', path.join(f.dir, 'none'), '--once').status, 2);
  assert.equal(cli('--dir', f.dir, '--once', '--stall', 'abc').status, 2);
  assert.deepEqual(tree(f.dir), before);
  assert.doesNotThrow(() => watch.assertOutside(f.dir, f.dir + '-beside.md'));
  const link = path.join(root, 'link-' + path.basename(f.dir));
  try { fs.symlinkSync(f.dir, link, 'junction'); } catch { return t.skip('这台机器不让建链接'); }
  assert.throws(() => watch.assertOutside(f.dir, path.join(link, 'x.md')), /不能写进/);
});

test('实时监控：报进展和新异常，旧诊断不翻出来，一闪而过的缺口不报，恢复了会说', () => {
  const f = fixture(), seen = [];
  f.log(NOW - MIN).record('uncaughtException', { message: 'old' });
  let now = NOW;
  const w = watch.createWatcher({ dir: f.dir, emit: e => seen.push(e), now: () => now });
  const step = change => { seen.length = 0; now += 3000; change(); w.tick(); return seen.map(e => e.kind); };
  w.tick();
  assert.deepEqual(seen, []);
  assert.deepEqual(step(() => { f.lab.stairs = ''; f.saveLab(); }), [], '第一次先记着');
  assert.deepEqual(step(() => { f.lab.stairs = '补上了'; f.saveLab(); }), []);
  step(() => { f.lab.stairs = ''; f.saveLab(); });
  assert.deepEqual(step(() => {}), ['HANDOFF_GAP']);
  assert.deepEqual(step(() => {}), [], '同一件事只说一次');
  assert.deepEqual(step(() => { f.lab.stairs = '补上了'; f.saveLab(); }), ['RESOLVED']);
  assert.deepEqual(step(() => f.log(now).record('ipc_error', { message: 'new' })), ['DIAG_ERROR']);
  assert.deepEqual(step(() => f.log(now).record('ipc_error', { message: 'new' })), ['DIAG_ERROR'], '又来一次要再说');
  assert.deepEqual(step(() => { f.hold('r-paper', now); f.call('r-lab', 'returned', { when: now }); }).sort(), ['CALL', 'CALL', 'HOLD']);
  assert.deepEqual(step(() => f.put('traces/2027-01-02.jsonl', { version: 1, taskId: 'r-lab' })), ['TRACE']);
  const before = fs.readFileSync(path.join(f.dir, 'floors.json'), 'utf8');
  assert.deepEqual(step(() => fs.writeFileSync(path.join(f.dir, 'floors.json'), '{"projects":')), [], '读坏的一次沿用上一份');
  assert.deepEqual(w.snapshot.unreadable, [{ file: 'floors.json', why: 'JSON 无效' }]);
  fs.writeFileSync(path.join(f.dir, 'floors.json'), before);
  const report = watch.renderReport(w.tick(), w.alerts, { startedAt: w.startedAt });
  assert.match(report, /监控时段/);
  assert.match(report, /已恢复/);
});

test('命令行实时跑着，收到中断就写报告退出', { skip: process.platform === 'win32' && 'Windows 上发不出 SIGINT' }, async () => {
  const f = fixture(), report = path.join(root, 'live.md');
  const child = spawn(process.execPath, [SCRIPT, '--dir', f.dir, '--interval', '100', '--report', report], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(child.stdout, 'data');
    child.kill('SIGINT');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
    assert.match(fs.readFileSync(report, 'utf8'), /监控时段/);
  } finally { child.kill('SIGKILL'); }
});

test('自动找目录：环境变量优先，否则取两个默认目录里最近动过的那个', () => {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  const env = {}, find = platform => watch.findUserData({ env, platform, home });
  for (const [platform, base] of [['darwin', ['Library', 'Application Support']], ['linux', ['.config']], ['win32', ['AppData', 'Roaming']]]) {
    assert.equal(find(platform), null);
    const [a, b] = ['super-agent-desktop', 'Super Agent'].map(name => path.join(home, ...base, name));
    fs.mkdirSync(path.join(b, 'logs'), { recursive: true });
    fs.mkdirSync(a);
    fs.writeFileSync(path.join(a, 'floors.json'), '{}');
    fs.writeFileSync(path.join(b, 'logs', 'diagnostics.jsonl'), '');
    fs.utimesSync(path.join(a, 'floors.json'), 1000, 1000);
    assert.equal(find(platform), b);
    fs.utimesSync(path.join(b, 'logs', 'diagnostics.jsonl'), 500, 500);
    assert.equal(find(platform), a);
  }
  env.SUPER_AGENT_USER_DATA = path.join(home, 'portable');
  assert.equal(find('linux'), env.SUPER_AGENT_USER_DATA);
});
