'use strict';
// End-to-end test of the real app window (Linux: run under xvfb-run). Fake `claude` and `codex` programs stand in for the vendors'
// CLIs, `agy` (Antigravity) is absent; no real account, credential or network is used. Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/e2e.js

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fakeCoordinator = require('./fake-coordinator');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { testKeychain } = require('./test-keychain');

function playwright() {
  return require('playwright');
}

const DESKTOP = path.resolve(__dirname, '..');
const library = require('../src/library');
const submission = type => ({ type, problem: '避免重复输入', reproduction: '输入两次相同内容，检查只有一条结果。' });
const customRoles = require('../src/custom-roles');

// A module already in the public library (cached; the test never goes online): the planning AI reuses it for module 1.
const PUBLIC_MODULE = (() => {
  const pkg = { format: 1, name: '记账表格', summary: '一张能增删改的记账表，按月份汇总', tags: ['记账'], criteria: ['能增删改'],
    files: { 'ledger-table.js': Buffer.from('// 现成的记账表格\n').toString('base64') } };
  return { ...pkg, id: library.idOf(pkg) };
})();
// Who does each module, as the planning AI writes it: the AIs the user connected (Claude with Sonnet / Opus, Codex with its default).
const SONNET = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const OPUS = { write: { provider: 'claude', model: 'opus' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const REUSE = [{ id: PUBLIC_MODULE.id, name: '记账表格', source: 'public', why: '表格现成，直接改' }];
// The user's own roles (written in the app below): one for writing pages, one for planning. Their ids come from their content.
const FRONT = { name: '前端设计师', summary: '做页面：无障碍、配色统一', steps: ['write'], prompt: '页面要符合无障碍标准（WCAG AA），按钮文字至少 16px。', ai: null };
const ARCHITECT = { name: '架构师', summary: '规划时固定技术栈', steps: ['plan'], prompt: '只用原生 JavaScript，不引入框架。', ai: null };
const FRONT_ID = customRoles.normalize(FRONT).id;
// A whole team of agent prompts the user pastes in; the planning AI (fake Claude) splits it: a programmer fits 写代码, a tester is a
// new job that acts (after the writer, before the checker).
const TEAM_TEXT = '# 程序员\n按需求写代码，函数要短。\n\n# 测试员\n写完代码后，给每条验收标准补一个自动测试。';
const TEAM = { roles: [
  { name: '程序员', summary: '按需求写代码', step: 'write', prompt: '按需求写代码，函数要短。', why: '它负责写代码' },
  { name: '测试员', summary: '写完代码后补自动测试', step: 'act', prompt: '给每条验收标准补一个自动测试。', why: '在写完代码后补测试，会改文件' },
] };
const TESTER_ID = customRoles.normalize({ name: '测试员', summary: '写完代码后补自动测试', steps: ['act'], prompt: '给每条验收标准补一个自动测试。', ai: null }).id;
// A role someone else shared, already in the cached public library (the test never goes online).
const PUBLIC_ROLE = library.roleFile({ name: '测试工程师', summary: '检查时补测试、看边界情况', steps: ['review'], prompt: '每条验收标准都要有自动测试。', ai: null });

const DRAFT = {
  goal: '一个记录每天花销的小工具，能按月份看总数。',
  modules: [
    { name: '记一笔账', folder: 'ledger-entry', what: '填日期、金额、用途，点保存就记下来。', criteria: [{ text: '填好后保存，关掉再打开还在', check: 'auto',
      trial: [{ op: 'fill', target: '用途', value: '午饭' }, { op: 'click', target: '保存' }, { op: 'reload' }, { op: 'see', text: '午饭' }] }],
      dispatch: SONNET, reuse: REUSE },
    { name: '按月看总数', folder: 'monthly-total', after: ['ledger-entry'], what: '选一个月，显示这个月一共花了多少。', dispatch: SONNET,
      criteria: [{ text: '选 11 月，总数和手算的一致', check: 'auto' }, { text: '页面要美观好用', check: 'screenshot' }] },
  ],
  questions: [{ text: '要不要在几台设备之间同步？', options: ['不用，只在这台电脑上', '要，手机和电脑同步'], icons: ['computer', 'sync'], answer: null }],
};
const REVISED = {
  goal: DRAFT.goal,
  modules: [
    { name: '记一笔账（含删除）', folder: 'ledger-entry', what: '填日期、金额、用途，点保存就记下来；记错了可以删掉。', dispatch: SONNET, reuse: REUSE,
      roles: { write: null, review: 'new:n1' },   // a role the planning AI made for this request
      criteria: [{ text: '填好后保存，关掉再打开还在', check: 'auto' }, { text: '删掉一笔后，总数跟着变', check: 'auto' }],
      tech: 'saveEntry({date, amount, use}) -> id；removeEntry(id)' },
    DRAFT.modules[1],
    { name: '导出 Excel', folder: 'excel-export', after: ['monthly-total'], what: '把一个月的账导出成 Excel 文件。', criteria: [{ text: '导出的文件用 Excel 能打开，金额和页面一致', check: 'person' }],
      judge: { reason: { yes: true, why: '表格格式要自己推算' }, risk: { yes: false, why: '' } }, dispatch: { ...OPUS, extra: { [TESTER_ID]: OPUS.review } }, parts: [{ name: 'exportMonth() 函数', what: '把一个月的账生成 Excel 文件' }],   // the tests are added by another AI than the one that wrote
      roles: { write: FRONT_ID, review: null, extra: [TESTER_ID] } },   // the planning AI gave module 3 the user's role and the new job
  ],
  questions: [{ text: '要不要在几台设备之间同步？', options: ['不用，只在这台电脑上', '要，手机和电脑同步'], icons: ['computer', 'sync'], answer: '不用，只在这台电脑上' }],
  technical: '单页网页，原生 JavaScript；数据存在浏览器 localStorage 的 entries 数组',
  // Big enough to suggest designing each area in more detail: an interface and stored data, in two areas.
  scale: { signals: ['ui', 'db'], areas: [{ name: '页面', folders: ['ledger-entry', 'monthly-total'] }, { name: '导出', folders: ['excel-export'] }] },
  new_roles: [{ key: 'n1', name: '账目核对员', summary: '检查时逐笔核对金额和合计', step: 'review', prompt: '每笔金额都要和合计对得上，小数点不能丢。' }],
};
// What the AI that writes an area answers when asked to design it in more detail (after the user agreed).
const REFINED = {
  页面: { modules: [
    { folder: 'ledger-entry', tech: 'saveEntry({date, amount, use}) -> id；removeEntry(id)；保存中按钮变灰，保存失败在按钮旁一句提示',
      parts: [{ name: 'EntryForm 组件', what: '填日期、金额、用途' }, { name: 'saveEntry() 接口', what: '存进 localStorage' }] },
    { folder: 'monthly-total', tech: 'monthTotal(yyyy-mm) -> number；没有记录时显示 0 和一句提示', parts: [{ name: 'MonthTotal 组件', what: '大号字显示本月总数' }] }] },
  导出: { modules: [{ folder: 'excel-export', tech: 'exportMonth(yyyy-mm) -> Blob（xlsx）；没有记录时按钮不可点',
    parts: [{ name: 'exportMonth() 函数', what: '把一个月的账生成 Excel 文件' }] }] },
};
const SUGGESTIONS = { suggestions: [{ about: '模块 2：按月看总数', problem: '“页面要美观好用”没法检查', suggestion: '改成“总数用大号字显示在最上面”' }] };
// 成品检查: a fresh AI looks at the whole product once everything is merged
const FINAL = { verdict: 'ok', problems: [], weak: ['导出很大的表没有试过'] };
const CLAUDE_SUGGESTIONS = { suggestions: [
  { about: '模块 1：记一笔账', problem: '金额填错了没有提示', suggestion: '金额不是数字时提示一下' },
  { about: '整体', problem: '没说数据存在哪里', suggestion: '写明只存在这台电脑上' }] };

// The first page's idea assistant: an idea becomes a seed; a change for a project points to it.
const IDEA_SEED = { kind:'idea',title:'吃药打卡',understanding:'老人拍药盒，让子女知道是不是忘了吃药',
  facts:{who:{value:'老人和子女',quote:'我家老人'},problem:{value:'忘了吃药能提醒子女',quote:'忘了吃药能提醒子女'}},accept:{mode:'delegate',fields:['first','success','skip'],quote:'你定吧'},guesses:{first:'到点没拍照，30 分钟后发微信给子女',success:['忘了吃药能提醒子女'],skip:'识别药名、多位老人'},reply: '明白了。我把它理成一个雏形，你看看方向对不对：', seed: { name: '吃药打卡', who: '老人每天拍药盒；子女收提醒',
  core: '到点没拍照，30 分钟后发微信给子女', skip: '识别药名、多位老人', size: '小项目，一个手机网页加一个提醒' }, project: null };
const MEDICINE_OUTLINE = {goal:'让子女知道老人是否漏服',modules:[{name:'漏服提醒',what:'老人忘记拍照时通知子女',
  criteria:[{text:'忘了吃药能提醒子女',check:'auto'}],dispatch:SONNET}],questions:[]};
const IDEA_FOR_PROJECT = { kind:'route',reason:'深色模式是记账工具的补充。',reply: '这是给「记账小工具」加的吧？点一下，我交给它的总管。', seed: null, project: '记账小工具' };

function marked(start, value, end) {
  // A planner may correct itself before finishing. The hearing and the saved outline must both use the final draft.
  const discarded = value === DRAFT ? `echo '${start} {"goal":"旧草稿","modules":[]} ${end}'\n` : '';
  return discarded + `echo '${start}'\ncat <<'JSON'\n${JSON.stringify(value)}\nJSON\necho '${end}'`;
}

function fakeCli(bin, name, version, log, work) {
  const file = path.join(bin, name);
  const argv = `{ printf '${name} argv:'; for a in "$@"; do printf ' [%s]' "$a"; done; echo; } >> '${log}'`;
  // Non-interactive modes: log the command line, where it ran and what arrived on stdin, then answer in the marked format.
  //   claude: planning (plan mode) or writing a module (acceptEdits: it writes moduleN.txt in its working folder, module 1 also a
  //           config.js with a password in it; it logs which reused modules it could read);
  //   codex: a second opinion on the outline, checking a module (the first check of module 1 asks for a change, once), the tester's
  //          extra job on module 3 (workspace-write: it adds a line to the module), or
  //          desensitizing a module before it is shared.
  const headless = name === 'claude'
    ? `case " $* " in *" -p "*) ${argv}; input=$(cat); { echo "claude cwd:$(pwd)"; printf '%s\n' "$input"; } >> '${log}'
  case "$input" in *SHARE_CHECK_JSON*) ${marked('<<<SHARE_CHECK_JSON', { ok: true, why: '' }, 'SHARE_CHECK_JSON>>>')}; exit 0 ;; esac
  case "$input" in *SUBMISSION_JSON*) case "$input" in *'type 必须是 role'*) ${marked('<<<SUBMISSION_JSON', { submission: submission('role'), explanation: '分享核对方法。' }, 'SUBMISSION_JSON>>>')} ;; *) ${marked('<<<SUBMISSION_JSON', { submission: submission('module'), explanation: '分享稳定编号。' }, 'SUBMISSION_JSON>>>')} ;; esac; exit 0 ;; esac
  ${panelFixture('ledger')}
  ${fakeCoordinator.shell(path.join(work, 'means.json'))}
  while [ -f '${work}/hold-planner' ]; do sleep 0.05; done
  case " $* " in
    *" acceptEdits "*) n=$(printf '%s\n' "$input" | sed -n 's/^这次只做模块 \\([0-9]*\\)：.*/\\1/p')
      d=$(printf '%s\n' "$input" | sed -n 's/^这个模块的文件夹：\\(modules\\/[a-z0-9-]*\\)\\/$/\\1/p'); mkdir -p "$d"
      if [ "$n" = "2" ]; then i=0; while [ ! -f '${work}/go-2' ] && [ $i -lt 150 ]; do sleep 0.1; i=$((i+1)); done; fi
      echo "模块 $n 做好了" > "$d/index.txt"
      case "$input" in *已经交付给用户用了*) echo "照用户的话改了一处" >> "$d/index.txt" ;; esac
      if [ "$n" = "1" ]; then printf 'const password = "hunter2hunter2";\\n' > "$d/config.js"; printf '<!doctype html><title>记账</title>\\n' > index.html; fi
      echo "claude reuse:$(ls .super-agent-reuse 2>/dev/null | tr '\\n' ',')" >> '${log}'
      case "$input" in *其他模块发来的消息*) echo "claude inbox:$n:$(printf '%s\n' "$input" | grep -c '^- #[0-9]* 来自「')" >> '${log}' ;; esac
      msgs=''   # modules talk through the work ledger: module 1 tells module 3 once, module 2 asks the finished module 1 once
      if [ "$n" = "1" ] && [ ! -f '${work}/told-1' ]; then : > '${work}/told-1'
        msgs=', "messages": [{"to": "excel-export", "text": "金额统一按“分”存成整数，比如 12.50 元存成 1250；导出时请除以 100 再写进表格"}]'; fi
      if [ "$n" = "2" ] && [ ! -f '${work}/told-2' ]; then : > '${work}/told-2'
        msgs=', "messages": [{"to": "ledger-entry", "text": "我要按用途分组算总数，请在 saveEntry 里把用途去掉首尾空格再存"}]'; fi
      printf '<<<RESULT_JSON\n{"summary": "做好了这个模块", "how_to_try": "打开页面看看", "parts": [{"name": "Module%sView 组件", "what": "演示用的组成部分", "file": "%s/index.txt", "start": 1, "end": 1}]%s}\nRESULT_JSON>>>\n' "$n" "$d" "$msgs" ;;
    *) if [ -f '${work}/fail-plan' ]; then echo "API Error: 429 rate limit reached for requests" >&2; exit 1; fi
       case "$input" in *FINAL_JSON*) ${marked('<<<FINAL_JSON', FINAL, 'FINAL_JSON>>>')} ;; *灵感助手*|*IDEA_JSON*) case "$input" in *吃药*) ${marked('<<<IDEA_JSON', IDEA_SEED, 'IDEA_JSON>>>')} ;; *) ${marked('<<<IDEA_JSON', IDEA_FOR_PROJECT, 'IDEA_JSON>>>')} ;; esac ;; *'已定背景（小区与项目总管交接）'*) ${marked('<<<OUTLINE_JSON', MEDICINE_OUTLINE, 'OUTLINE_JSON>>>')} ;; *「页面」这部分的负责人*) ${marked('<<<OUTLINE_JSON', REFINED['页面'], 'OUTLINE_JSON>>>')} ;; *「导出」这部分的负责人*) ${marked('<<<OUTLINE_JSON', REFINED['导出'], 'OUTLINE_JSON>>>')} ;; *认真的审查员*) ${marked('<<<SUGGESTIONS_JSON', CLAUDE_SUGGESTIONS, 'SUGGESTIONS_JSON>>>')} ;; *整理助手*) ${marked('<<<TEAM_JSON', TEAM, 'TEAM_JSON>>>')} ;; *做了修改*) ${marked('<<<OUTLINE_JSON', REVISED, 'OUTLINE_JSON>>>')} ;; *) ${marked('<<<OUTLINE_JSON', DRAFT, 'OUTLINE_JSON>>>')} ;; esac ;;
  esac
  exit 0 ;; esac`
    : `if [ "$1" = "exec" ]; then ${argv}; input=$(cat); { echo "codex cwd:$(pwd) files:$(ls | tr '\n' ',')"; printf '%s\n' "$input"; } >> '${log}'
  case "$input" in *SHARE_CHECK_JSON*) ${marked('<<<SHARE_CHECK_JSON', { ok: true, why: '' }, 'SHARE_CHECK_JSON>>>')}; exit 0 ;; esac
  case "$input" in *SUBMISSION_JSON*) case "$input" in *'type 必须是 role'*) ${marked('<<<SUBMISSION_JSON', { submission: submission('role'), explanation: '分享核对方法。' }, 'SUBMISSION_JSON>>>')} ;; *) ${marked('<<<SUBMISSION_JSON', { submission: submission('module'), explanation: '分享稳定编号。' }, 'SUBMISSION_JSON>>>')} ;; esac; exit 0 ;; esac
  ${panelFixture('ledger')}
  case "$input" in *"<<<用户输入
请问目前项目的进度怎么样"*) echo '没有按格式回答'; exit 0 ;; esac   # Claude answers this one instead (replyWithRelay)
  ${fakeCoordinator.shell(path.join(work, 'means.json'))}
  if [ -f '${work}/fail-plan' ]; then ${marked('<<<OUTLINE_JSON', {goal:'导出 PDF',modules:[{name:'导出 PDF',folder:'pdf-export',what:'手机用蓝色按钮保存 PDF',criteria:[{text:'打开导出的 PDF 能看到已记的账',check:'auto'}],dispatch:SONNET}],questions:[]}, 'OUTLINE_JSON>>>')}; exit 0; fi
  case " $* " in *" workspace-write "*)   # an extra job that changes the module (the tester adds its tests)
    d=$(printf '%s\n' "$input" | sed -n 's/^这个模块的文件夹：\\(modules\\/[a-z0-9-]*\\)\\/$/\\1/p'); mkdir -p "$d"; echo "测试" >> "$d/index.txt"
    printf '<<<RESULT_JSON\n{"summary": "补好了测试", "how_to_try": "运行测试", "parts": []}\nRESULT_JSON>>>\n'; exit 0 ;; esac
  case "$input" in
    *FINAL_JSON*) ${marked('<<<FINAL_JSON', FINAL, 'FINAL_JSON>>>')} ;;
    *灵感助手*|*IDEA_JSON*) case "$input" in *吃药*) ${marked('<<<IDEA_JSON', IDEA_SEED, 'IDEA_JSON>>>')} ;; *) ${marked('<<<IDEA_JSON', IDEA_FOR_PROJECT, 'IDEA_JSON>>>')} ;; esac ;;
    *'已定背景（小区与项目总管交接）'*) ${marked('<<<OUTLINE_JSON', MEDICINE_OUTLINE, 'OUTLINE_JSON>>>')} ;;
    *「页面」这部分的负责人*) ${marked('<<<OUTLINE_JSON', REFINED['页面'], 'OUTLINE_JSON>>>')} ;;   # either AI may be the one to do it (fair-share.js)
    *「导出」这部分的负责人*) ${marked('<<<OUTLINE_JSON', REFINED['导出'], 'OUTLINE_JSON>>>')} ;;
    *负责“脱敏”*一个“角色”*) ${marked('<<<REDACT_JSON', { replacements: [] }, 'REDACT_JSON>>>')} ;;
    *负责“脱敏”*) printf '<<<REDACT_JSON\n{"replacements": [{"file": "modules/ledger-entry/index.txt", "find": "做好了", "replace": "完成了", "why": "演示：AI 找出的业务用语"}]}\nREDACT_JSON>>>\n' ;;
    *代码检查员*) count=$(printf '%s\n' "$input" | grep -c '（检查方式：')
      n=$(printf '%s\n' "$input" | sed -n 's/^这次只做模块 \\([0-9]*\\)：.*/\\1/p')
      items=""; i=1
      while [ "$i" -le "$count" ]; do items="$items{\\"index\\": $i, \\"result\\": \\"pass\\", \\"evidence\\": \\"打开页面，最上面能看到本月总数\\"}"; [ "$i" -lt "$count" ] && items="$items, "; i=$((i+1)); done
      if [ "$n" = "1" ] && [ ! -f '${work}/changed-once' ]; then : > '${work}/changed-once'
        printf '<<<REVIEW_JSON\n{"verdict": "changes", "problems": ["保存以后没有任何提示"], "criteria": [%s]}\nREVIEW_JSON>>>\n' "$items"
      elif [ "$n" = "2" ] && [ ! -f '${work}/ambiguous-once' ]; then : > '${work}/ambiguous-once'
        printf '<<<REVIEW_JSON\n{"verdict": "ok", "problems": ["请核对月末最后一笔是否计入"], "criteria": [%s]}\nREVIEW_JSON>>>\n' "$items"
      else printf '<<<REVIEW_JSON\n{"verdict": "ok", "problems": [], "criteria": [%s]}\nREVIEW_JSON>>>\n' "$items"; fi ;;
    *) ${marked('<<<SUGGESTIONS_JSON', SUGGESTIONS, 'SUGGESTIONS_JSON>>>')} ;;
  esac
  exit 0; fi`;
  fs.writeFileSync(file, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi
${headless}
echo "欢迎使用 ${name}（测试用的假程序）"
printf "请在浏览器里完成登录，然后按回车："
read answer
echo "登录成功"
`, { mode: 0o755 });
}

function listFiles(root, prefix = '') {
  return fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(e => e.isDirectory()
    ? listFiles(root, path.posix.join(prefix, e.name)) : [path.posix.join(prefix, e.name)]).sort();
}

// Optional paired-device check. Hold the phone's actual HTTP answer until the desktop has consumed the same card.
async function raceDelivery(app, page, userData, apply) {
  const { chromium, devices } = playwright();
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const phone = await browser.newPage({ ...devices['iPhone 13'] });
    const url = new URL((await page.evaluate(() => window.superAgent.phonePair('owner'))).url);
    assert.equal(url.protocol, 'http:');
    url.hostname = '127.0.0.1';
    await phone.goto(url.href);
    await phone.locator('#link.on').waitFor();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.__original; });
    await apply.click();
    const desktop = page.locator('#ask-dock .ask-card'), mobile = phone.locator('#ask-dock');
    await Promise.all([desktop.waitFor(), mobile.waitFor()]);
    const id = await desktop.getAttribute('data-id');
    assert.match(id, /^[0-9a-f]{24}$/);
    assert.equal(await mobile.getAttribute('data-id'), id);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await phone.route('**/api/ask-answer', async route => { await held; await route.continue(); });
    const late = phone.waitForResponse('**/api/ask-answer');
    await phone.waitForTimeout(700);  // respect the mobile card's input guard
    await Promise.all([phone.waitForRequest('**/api/ask-answer'), mobile.getByText('放进去', { exact: true }).click()]);
    await desktop.getByText('放进去', { exact: true }).click();
    await desktop.waitFor({ state: 'hidden' });
    release();
    assert.equal((await late).status(), 409);
    await mobile.waitFor({ state: 'hidden' });
    await page.getByText('改好了，可以用了', { exact: true }).first().waitFor();
    const root = path.join(userData, 'backups');
    const receipts = listFiles(root).filter(f => f.endsWith('.super-agent-backup.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')));
    assert.equal(receipts.filter(r => r.proposalId === id).length, 1);
    console.log('delivery race: same card, late phone 409, both dismissed, one receipt');
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.__stub; });
    await browser.close();
  }
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-e2e-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  // Claude's own sign-in, as Claude Code keeps it on Linux: only its token is read, and only Anthropic's usage endpoint gets it.
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'oauth-e2e', subscriptionType: 'pro' } }));
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, '记账小工具'); fs.mkdirSync(project);
  IDEA_FOR_PROJECT.target = require('../src/attention').projectId(project);
  const userData = path.join(work, 'user-data');
  // A login shell rebuilds PATH from the system profile; like nvm or Homebrew, the test puts its fake programs first in ~/.profile, so a
  // real vendor CLI on this machine is never the one found or started.
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  // Codex's own settings name its model and how hard it thinks: the app shows them wherever it says who does a module.
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "gpt-test-codex"\nmodel_reasoning_effort = "xhigh"\n\n[tui]\nmodel = "not-this"\n');
  const plannerLog = path.join(work, 'planner.log');
  fakeCli(bin, 'claude', '9.9.9 (Claude Code, fake)', plannerLog, work);
  fakeCli(bin, 'codex', 'codex-cli 9.9.9 (fake)', plannerLog, work);
  // A fake VS Code: "用编辑器打开" goes to it, at the line of the part.
  fs.writeFileSync(path.join(bin, 'code'), `#!/bin/sh\n{ printf 'code argv:'; for a in "$@"; do printf ' [%s]' "$a"; done; echo; } >> '${plannerLog}'\n`, { mode: 0o755 });
  // A fake GitHub program for sharing: it logs its command lines and answers like the real one; nothing leaves this computer.
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
{ printf 'gh argv:'; for a in "$@"; do printf ' [%s]' "$a"; done; echo; } >> '${plannerLog}'
case "$1 $2" in
  "auth status") exit 0 ;;
  "api user") echo "alice" ;;
  "api -X") [ "$3 $4" = "POST repos/kissmvp8-afk/Yu-Gong/pulls" ] && echo "https://github.com/kissmvp8-afk/Yu-Gong/pull/7" ;;
  "api repos/kissmvp8-afk/Yu-Gong/pulls/7") echo '{"state":"closed","merged_at":"today","head":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","repo":{"full_name":"alice/Yu-Gong"},"ref":"module-test"}}' ;;
  "api repos/kissmvp8-afk/Yu-Gong/git/ref/heads/main") echo "${'a'.repeat(40)}" ;;
esac
exit 0
`, { mode: 0o755 });
  // The public library as already downloaded (cached index and module), so planning can offer it without going online.
  const cached = path.join(userData, 'catalog');
  fs.mkdirSync(path.join(cached, 'modules'), { recursive: true });
  // Work completed two weeks ago still informs dispatch even when this week's bill is empty.
  const { Cells } = require('../src/score-cells');
  const history = new Cells(path.join(userData, 'scorecard.json.cells'), () => Date.now() - 14 * 86400000);
  history.observe('上个项目', 'old-request', [{ index: 0, score_kind: 'docs', difficulty: 'hard',
    performance: [{ provider: 'claude', model: 'sonnet', role: 'write', first: 'success', accepted: 'pending', version: 1 }] }]);
  const offices = new (require('../src/research-offices').ResearchOffices)({ grades: () => history });
  offices.grade('tita', 'roadmap', 'research', { provider: 'codex', model: 'gpt-6.3-astra' }, 'success');
  offices.grade('tita', 'round-1', 'execution', { provider: 'deepseek', model: 'default' }, 'success');
  offices.grade('tita', 'round-1', 'result-review', { provider: 'antigravity', model: 'default' });
  const bytes = Buffer.from(JSON.stringify({ ...PUBLIC_MODULE, submission: submission('module') }));
  fs.writeFileSync(path.join(cached, 'modules', PUBLIC_MODULE.id + '.json'), bytes);
  const roleBytes = Buffer.from(library.canonical({ ...PUBLIC_ROLE, submission: submission('role') }));
  fs.mkdirSync(path.join(cached, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(cached, 'roles', PUBLIC_ROLE.id + '.json'), roleBytes);
  fs.writeFileSync(path.join(cached, 'index.json'), JSON.stringify({ format: 1, lessons: [], modules: [{ id: PUBLIC_MODULE.id, name: PUBLIC_MODULE.name,
    summary: PUBLIC_MODULE.summary, tags: PUBLIC_MODULE.tags, path: 'modules/' + PUBLIC_MODULE.id + '.json', sha256: library.sha256(bytes) }],
  roles: [{ id: PUBLIC_ROLE.id, name: PUBLIC_ROLE.name, summary: PUBLIC_ROLE.summary, steps: PUBLIC_ROLE.steps, path: 'roles/' + PUBLIC_ROLE.id + '.json',
    sha256: library.sha256(roleBytes) }] }));
  // A fake OpenCode that reports only whether (and how long) a DeepSeek key reached it, never the key itself.
  fs.writeFileSync(path.join(bin, 'opencode'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.19.6 (fake)"; exit 0; fi
echo "OpenCode（测试用的假程序）"
if [ -n "$DEEPSEEK_API_KEY" ]; then echo "收到 DeepSeek Key，长度 \${#DEEPSEEK_API_KEY}"; fi
if [ -n "$ZHIPU_API_KEY" ]; then echo "不该收到的 GLM Key"; fi
read answer
`, { mode: 0o755 });
  const npmDir = path.dirname(execFileSync('/bin/sh', ['-c', 'command -v npm']).toString().trim());
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const { _electron } = playwright();
  const app = await _electron.launch({
    executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')),
    args: ['--no-sandbox', DESKTOP],
    cwd: DESKTOP,
    ...(process.env.SUPER_AGENT_E2E_VIDEO ? { recordVideo: { dir: process.env.SUPER_AGENT_E2E_VIDEO, size: { width: 1120, height: 760 } } } : {}),
    env: {
      PATH: [bin, npmDir, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true',   // installed-CLI discovery also checks npm for updates; the fixture has no registry
      SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '', ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
    },
  });
  // What the 总管's AI takes a sentence of this walk to mean (fake-coordinator.js).
  const said = {
    '进度怎么样': { action: 'answer', reply: '眼下有一份大纲等你看。' },
    '加一个深色模式': { action: 'answer', reply: '可以加。夜里自动切换，还是只放一个开关？' },
    '- 订单页加一个导出按钮': { action: 'propose', reply: '我拆成了两条，勾上要做的。', suggestions: ['订单页加一个导出按钮', '首页加一个最近订单列表'].map(text => ({ title: text, text, mode: 'plan', floor: 'build' })) },
  };
  const means = more => fs.writeFileSync(path.join(work, 'means.json'), JSON.stringify(Object.assign(said, more)));
  means({});
  const consoleLines = [];
  // what the main process itself prints (a crash, a warning), shown only if the walk fails
  let mainOutput = '';
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on('data', chunk => { mainOutput = (mainOutput + chunk).slice(-8000); });
  let keyStored = false;
  try {
    // The vendors' usage endpoints, answered here: what was asked and with which sign-in is kept for the checks below.
    await testKeychain(app);   // macOS: no login keychain in the test's HOME (test-keychain.js)
    await app.evaluate(({ net }) => {
      globalThis.__quotaAsked = [];
      net.fetch = async (url, init) => {
        globalThis.__quotaAsked.push({ url: String(url), auth: init && init.headers && init.headers.Authorization });
        const body = { five_hour: { utilization: 25, resets_at: new Date(Date.now() + 3600e3).toISOString() }, seven_day: { utilization: 92 },
          limits: [{ kind: 'weekly_scoped', percent: 40, scope: { model: { display_name: 'A very long model pool name that does not fit in the row at all' } } }] };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    });
    const page = await app.firstWindow();
    // the quota throttle notice comes whenever the background quota read lands, which can be before the dialogs below are answered
    await app.evaluate(({ dialog }) => {
      globalThis.__original = dialog.showMessageBox;   // the module below is shared through the real card (chat-ask.js), not a stub
      const real = dialog.showMessageBox.bind(dialog);
      globalThis.__early = [];
      dialog.showMessageBox = (...args) => { globalThis.__early.push((args[1] || args[0] || {}).message); return real(...args); };
    });
    if (process.env.SUPER_AGENT_E2E_DARK) await page.emulateMedia({ colorScheme: 'dark' });   // the same walk-through in dark mode
    if (process.env.SUPER_AGENT_E2E_CALM) await page.emulateMedia({ reducedMotion: 'reduce' });   // and with the system asking for less motion
    page.on('console', message => consoleLines.push(message.type() + ': ' + message.text()));
    page.on('pageerror', error => consoleLines.push('pageerror: ' + error.message));
    const [width, height] = (process.env.SUPER_AGENT_E2E_SIZE || '1120x760').split('x').map(Number);   // a narrow window or a wide screen
    await page.setViewportSize({ width, height });
    const motion = process.env.SUPER_AGENT_E2E_MOTION ? require('./motion-probe') : null;
    if (motion) await motion.install(page);
    // Nothing on screen may be squeezed shorter than its own content (a card cut off and overlapping the next one).
    const notClipped = async where => {
      const clipped = await page.evaluate(() => [...document.querySelectorAll('.card, .hint, .message, .composer, .decision-link, .helper, .permit, .project-item, .branch, .step, .outline-bar, .work-status')]
        .filter(e => e.offsetParent !== null && !e.closest('[hidden]'))
        .filter(e => { const o = getComputedStyle(e).overflowY; return o !== 'auto' && o !== 'scroll' && e.scrollHeight > e.clientHeight + 2; })
        .map(e => (e.id ? '#' + e.id : '.' + [...e.classList].join('.')) + ' ' + e.clientHeight + '<' + e.scrollHeight));
      assert.deepEqual(clipped, [], 'squeezed shorter than its content at ' + where);
    };
    // Let what is moving finish (a fold opening, a card arriving) before measuring or taking a picture; loops never finish.
    // Asked again and again instead of awaiting `finished`: on a leaf that is folded away Chromium ends the animation without ever
    // keeping that promise, and the whole test then waited for good.
    const settled = () => page.waitForFunction(() => document.getAnimations().every(a => !a.effect || a.effect.getTiming().iterations === Infinity || a.playState !== 'running'));
    const shot = async name => { await settled(); await notClipped(name); if (shots) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, name) }); } };   // let the motion settle first

    // The app's own things (AI 助手 …) are at the foot of the left panel; in a narrow window the panel comes when asked.
    const fromSide = async target => { if (!(await target.isVisible())) await page.locator('#left-toggle').click(); await target.click(); };
    // AI 助手 sits in 设置 now (2026-12-02)
    const openHelpers = async () => { await fromSide(page.locator('#settings-button')); await page.locator('#helpers-button').click(); };
    // what used to be a button is said to the project assistant (2026-12-02)
    const say = async words => {
      await page.locator('#input').fill(words);
      await page.locator('#send').click();
      await page.waitForFunction(() => document.querySelector('#input').value === '' && !document.querySelector('#composer-doing:not([hidden])'));
    };

    // 1. First start (no projects yet): minimal neutral welcome guide; with no AI yet, one line says to connect one.
    await page.locator('#home .welcome-title', { hasText: '开始工作' }).waitFor();
    await page.locator('#home-nudge', { hasText: '先连上一个 AI' }).waitFor();
    assert.equal(await page.locator('#hands-wrap').isVisible(), false, 'nothing of a project on the welcome guide');
    assert.equal(await page.locator('#page-title').textContent(), '工作台');
    await shot('1-welcome.png');

    // 2. An existing folder made a project via ＋ in the left panel -> native project-new dialog -> 打开本地文件夹.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, project);
    if (!(await page.locator('#projects-choose').isVisible())) await page.locator('#left-toggle').click();
    await page.locator('#projects-choose').click();
    await page.locator('#project-new-dialog[open]').waitFor();
    await page.locator('#proj-dialog-open').click();
    await page.locator('#page-title', { hasText: '记账小工具' }).waitFor();
    await page.locator('#home').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#nav-home').getAttribute('aria-current'), 'page');

    // 3. A request in plain words is recorded, and only recorded: no AI is connected yet.
    const words = '做一个记录每天花销的小工具，能按月份看总数。';
    await page.locator('#input').fill(words);
    await page.locator('#send').click();
    // the list folds, but not over a request whose next step is a press in it
    // (2026-12-27) with no AI to read it, nothing is decided for the person: one press makes the sentence a request
    await page.getByRole('button', { name: '一键创建已选任务' }).click();
    await page.locator('.message .plan button', { hasText: '开始规划' }).waitFor();
    await page.locator('.message .text', { hasText: words }).waitFor();
    await page.getByText('还没有连接 AI 助手。').waitFor();
    await page.getByText('每条需求先规划：你确认大纲、同意开工后，AI 才会动手；随时可以停下。').waitFor();
    assert.equal(await page.locator('.message .state').first().textContent(), '已记下');
    // The team is one line until it is opened.
    await page.locator('#team-card.folded .note', { hasText: '规划 → 执行 → 复核' }).waitFor();
    await shot('2-request.png');
    // (2026-12-02) the team stays one quiet line, with no buttons on it
    assert.equal(await page.locator('#team-card button').count(), 0);
    // The first request brings one 开工前准备 card: floors, 托管, 派活, the spending cap and GitHub, guessed and filled in
    const prep = page.locator('.prep-card');
    await prep.waitFor();
    assert.equal(await prep.locator('.prep-floors').count(), 0, 'a software request on the build floor needs no new floor');
    assert.equal(await prep.locator('select').first().inputValue(), 'watch');
    await shot('2a-prep.png');
    await prep.getByRole('button', { name: '就这样' }).click();
    await page.locator('.route-done', { hasText: '准备好了' }).waitFor();
    await say('看看团队');   // (2026-12-02) no 看看 button: said to the assistant
    // No roles yet: the team card says what happens anyway and offers a few common roles to start from.
    const emptyTeam = page.locator('#team-card');
    await emptyTeam.getByText('团队会自动分工。你也可以给某个岗位加上自己的要求。').waitFor();
    // The team is a small pixel office: from the start a planning room, a room for writing and one for checking.
    assert.deepEqual(await emptyTeam.locator('.office-room').evaluateAll(rs => rs.map(r => r.dataset.step)), ['plan', 'write', 'review']);
    // (2026-12-26) common roles are picked in 设置 → 团队 only: the card leads there, also before any AI is connected
    await emptyTeam.getByRole('button', { name: '挑几个常用的' }).click();
    await page.locator('#starter-roles .public-role', { hasText: '界面设计师' }).waitFor();
    assert.equal(await page.locator('#starter-roles .public-role').count(), 6);
    assert.equal(await emptyTeam.locator('.starter-chip').count(), 0);
    await shot('2a-starters.png');
    await page.locator('#starter-roles').getByRole('button', { name: '收起' }).click();
    await page.locator('#settings-close').click();
    await page.locator('#settings').waitFor({ state: 'hidden' });

    // 4. ① Which AI services the user has: Claude, Codex, Antigravity and DeepSeek.
    // The existing three cover the usual default roles. Add DeepSeek during the first paint, before the opening IPC reply.
    // One step: once the reply is in, the saved choices fold away and there is no box left to tick.
    await page.evaluate(async () => {
      await window.superAgent.chooseProviders(['claude', 'codex', 'antigravity']);
      document.querySelector('#settings-button').click();
      document.querySelector('.choice[data-id="deepseek"] input').click();
      document.querySelector('#helpers-button').click();
    });
    await page.locator('.helper[data-id="codex"]').waitFor();   // the drawer has received the newer saved choices
    for (const id of ['claude', 'codex', 'antigravity', 'deepseek']) {
      assert.ok(await page.locator(`.choice[data-id="${id}"] input`).isChecked(), `kept the saved or just-checked ${id}`);
    }
    await page.getByRole('button', { name: '好了' }).click();

    // ② Connect: found in the user's own PATH; DeepSeek runs through OpenCode with a key.
    const row = id => page.locator(`.helper[data-id="${id}"]`);
    await row('claude').locator('.pill', { hasText: '待登录' }).waitFor();
    assert.equal(await row('claude').getAttribute('data-version'), '9.9.9 (Claude Code, fake)');
    await row('antigravity').locator('.pill', { hasText: '未安装' }).waitFor();
    await row('deepseek').locator('.pill', { hasText: '待填写 Key' }).waitFor();
    assert.equal(await row('deepseek').getAttribute('data-version'), '1.19.6 (fake)');

    // UI-1: planning defaults table, professional mode switches, manual papers/cleaner knobs, and tool-wheel are removed.
    assert.equal(await page.locator('#roles-step, #role-list, #models-step, #professional-settings, #papers-depth, #papers-engine, #papers-count, #cleaner-frequency, #tool-wheel').count(), 0);
    assert.equal(await page.locator('.bar #rank-open').count(), 0, '排行榜 moved out of top bar');
    assert.equal(await page.locator('#cost-step #rank-open').count(), 1, '排行榜 lives in 花销');
    await page.getByText('你有：Claude、ChatGPT（Codex）、Antigravity（Gemini）、DeepSeek').waitFor();   // ① collapses to one line once saved
    // 派活和花钱 is a part of its own on the 设置 page, not at the bottom of AI 助手
    assert.equal(await page.locator('#helpers #cost-step').count(), 0);
    await page.locator('#settings-close').click();
    await page.locator('#helpers').waitFor({ state: 'hidden' });
    await fromSide(page.locator('#settings-button'));
    await page.locator('#weekly-bill', { hasText: '近 7 天还没有派过活' }).waitFor();
    assert.equal(await page.locator('#dispatch-history').count(), 0, 'how the AIs did is on 排行榜 only');
    const dial = page.getByRole('radiogroup', { name: '派活偏好' });
    const balanced = dial.getByRole('radio', { name: '均衡' });
    assert.ok(await balanced.isChecked());
    await balanced.focus();
    await balanced.press('ArrowRight');
    await page.waitForFunction(async () => (await window.superAgent.state()).dispatchMode === 'quality');
    assert.ok(await dial.getByRole('radio', { name: '质量优先' }).evaluate(r => r.checked && document.activeElement === r));
    await page.locator('#dispatch-words', { hasText: '月度上限' }).waitFor();
    await dial.getByText('均衡', { exact: true }).click();
    await page.waitForFunction(async () => (await window.superAgent.state()).dispatchMode === 'balanced');
    assert.equal(await page.locator('#cost-step #review-strict, #cost-step #review-always, #cost-step #counterexamples-on').count(), 0, 'safety switches folded out of 花销');
    const adv = page.locator('.settings-advanced');
    await adv.locator('summary').click();
    assert.equal(await adv.locator('#dev-tools-on').count(), 1, 'dev-tools switch folded into 高级 → 安全与验证');
    for (const [selector, key] of [['#review-strict', 'strict'], ['#review-always', 'alwaysTwo']]) {
      const control = adv.locator(selector);
      assert.equal(await control.isChecked(), false);
      for (const checked of [true, false]) {
        await control.setChecked(checked);
        await page.waitForFunction(async ([key, checked]) => (await window.superAgent.state()).blindReview[key] === checked, [key, checked]);
      }
    }
    await adv.locator('summary').click();
    await page.locator('#budget-limit').fill('0');
    await page.locator('#budget-form button').click();
    await page.locator('#budget-total', { hasText: '已到上限' }).waitFor();
    assert.equal((await page.evaluate(() => window.superAgent.state())).budget.limit, 0);
    await page.locator('#budget-limit').fill('');
    await page.locator('#budget-form button').click();
    await page.waitForFunction(() => !document.querySelector('#budget-total').textContent.includes('已到上限'));
    await shot('3-helpers.png');
    await page.locator('#settings-close').click();
    await page.locator('#settings').waitFor({ state: 'hidden' });
    await openHelpers();

    // ④ Your team: single 专家公寓 entry replaces the 5 side-by-side role buttons; roles saved via API still render on the team flow.
    const station = step => page.locator('.station[data-step="' + step + '"]');
    await station('write').getByText('内置要求').waitFor();
    assert.equal(await page.locator('.station[data-step="act"]').count(), 0);   // the extra jobs show only once a role is there
    assert.equal(await page.locator('#custom-role-actions > button').count(), 1, 'team primary action is single 专家公寓 entry');
    await page.locator('#custom-role-actions > #expert-apartment').waitFor();
    assert.equal(await page.locator('#custom-role-actions details.team-more').getAttribute('open'), null, 'secondary team actions stay folded by default');
    assert.equal(await page.locator('#custom-role-actions details.team-more button').count(), 3, 'secondary team actions remain reachable inside details.team-more');
    await page.evaluate(role => window.superAgent.saveRole(role, null), FRONT);
    await page.evaluate(role => window.superAgent.saveRole(role, null), ARCHITECT);
    await page.locator('#settings-close').click();   // reopening the drawer shows the roles saved through the call
    await openHelpers();
    await station('write').locator('.role-chip[data-role="' + FRONT_ID + '"]').click();
    assert.equal(await page.locator('.custom-role[data-role="' + FRONT_ID + '"] .pill.role-step').textContent(), '执行');   // opened
    await station('plan').locator('.role-chip', { hasText: '架构师' }).locator('.chip-mark', { hasText: '在用' }).waitFor();
    await page.locator('#custom-roles-step').scrollIntoViewIfNeeded();
    await shot('3c-roles.png');



    // 5. Signing in to Claude in a real terminal inside the app.
    await row('claude').getByRole('button', { name: '连接' }).click();
    await page.locator('.xterm-rows', { hasText: '测试用的假程序' }).waitFor();
    await page.locator('.xterm-rows', { hasText: '请在浏览器里完成登录' }).waitFor();
    await shot('4-sign-in.png');
    await page.locator('.xterm-helper-textarea').press('Enter');
    await page.locator('.xterm-rows', { hasText: '登录成功' }).waitFor();
    await page.getByRole('button', { name: '我已登录好了' }).click();
    await row('claude').locator('.pill', { hasText: '已连接' }).waitFor();
    assert.ok((await page.evaluate(() => window.superAgent.state())).providers.find(p => p.id === 'claude').ready, 'the app itself counts it as connected, not only its card');

    // DeepSeek's key: kept only with a real system keychain. Without one (Linux under xvfb has none), saving is refused.
    const keychain = (await page.evaluate(() => window.superAgent.state())).keychain;
    if (keychain) {
      await row('deepseek').getByRole('button', { name: '填写 Key' }).click();
      await page.locator('#secret-card input[type="password"]').fill('sk-e2e-not-a-real-key-123');
      await page.locator('#secret-card [type=submit]').click();
      await row('deepseek').locator('.pill', { hasText: '已连接' }).waitFor();
      await row('deepseek').getByRole('button', { name: '打开' }).click();
      await page.locator('.xterm-rows', { hasText: '收到 DeepSeek Key，长度 25' }).waitFor();
      assert.equal(await page.locator('.xterm-rows', { hasText: '不该收到的 GLM Key' }).count(), 0);
      await page.getByRole('button', { name: '关闭这个窗口' }).click();
    } else {
      assert.equal(await row('deepseek').getByRole('button', { name: '填写 Key' }).isDisabled(), true);
      await row('deepseek').getByText('这台电脑没有可用的系统钥匙串，不能安全保存 Key。').waitFor();
    }
    keyStored = keychain;

    // A whole team of agent prompts, parsed through the backend IPC and saved: roles appear on the team flow.
    const parsedDirect = await page.evaluate(text => window.superAgent.importTeam(text), customRoles.format(customRoles.normalize({ ...ARCHITECT, name: '审查员', steps: ['review'] })));
    assert.deepEqual(parsedDirect.roles.map(r => r.steps), [['review']]);
    const parsedTeam = await page.evaluate(text => window.superAgent.importTeam(text), TEAM_TEXT);
    assert.deepEqual(parsedTeam.roles.map(r => r.steps), [['write'], ['act']]);
    for (const d of parsedTeam.roles) await page.evaluate(r => window.superAgent.saveRole({ name: r.name, summary: r.summary, prompt: r.prompt, steps: r.steps, ai: r.ai || null, parts: r.parts || null }, null), d);
    await page.locator('#settings-close').click();
    await openHelpers();
    await station('act').locator('.role-chip[data-role="' + TESTER_ID + '"]').waitFor();
    await station('write').locator('.role-chip', { hasText: '程序员' }).waitFor();
    await page.locator('#custom-roles-step').scrollIntoViewIfNeeded();
    await shot('3e-team-saved.png');
    assert.match(fs.readFileSync(plannerLog, 'utf8'), /给每条验收标准补一个自动测试/, 'the pasted prompts went to the planning AI through stdin');

    // 6. Planning: the request gets an outline written by the planning AI (fake Claude), in an empty temporary folder.
    await page.evaluate(() => window.superAgent.setConnected('codex', true));   // Codex signed in the same way (shown above for Claude)
    await page.locator('#settings-close').click();
    // The main conversation shows the team as a picture: each member's duty on its job.
    const teamCard = page.locator('#team-card');
    // A room per job: the experts sit at the planning room's table with the planning AI; each desk is one who does that job.
    const room = step => teamCard.locator('.office-room[data-step="' + step + '"]');
    await room('plan').locator('.office-fig', { hasText: '架构师' }).waitFor();
    await room('plan').locator('.office-walker .office-fig', { hasText: 'Claude' }).waitFor();
    assert.equal(await room('plan').locator('.office-walker.walking').count(), 0, 'still unless it is planning');
    await room('act').locator('.office-fig', { hasText: '测试员' }).waitFor();
    // The planning room's 点评席: empty until the user seats an AI there; the planning AI itself is never offered.
    await room('plan').locator('.office-bench.empty', { hasText: '空着' }).waitFor();
    assert.equal(await teamCard.locator('.critic-chip[data-id="claude"]').count(), 0, 'the planning AI does not review itself');
    await teamCard.locator('.critic-chip[data-id="codex"]').click();
    await room('plan').locator('.office-bench .office-fig', { hasText: 'ChatGPT' }).click();
    await teamCard.locator('.office-pop', { hasText: '每写完一版大纲，它马上看一遍' }).waitFor();
    assert.deepEqual((await page.evaluate(() => window.superAgent.state())).critics, ['codex']);
    await shot('2c-office-bench.png');
    await room('plan').locator('.office-bench .office-fig', { hasText: 'ChatGPT' }).click();
    // the extra job goes to another AI than the one that writes; a click on it says what it is good at
    await room('act').locator('.office-aisle .office-fig', { hasText: 'ChatGPT' }).click();
    await teamCard.locator('.office-pop', { hasText: '和写代码的不是同一家，换一双眼睛' }).locator('.office-pop-strengths', { hasText: '擅长：' }).waitFor();
    await shot('2a-office-act.png');
    await room('act').locator('.office-aisle .office-fig', { hasText: 'ChatGPT' }).click();
    await room('review').locator('.office-desk.empty', { hasText: '内置要求' }).waitFor();   // no expert: the built-in checks
    assert.equal(await room('review').locator('.office-aisle .office-fig').count(), 1, 'one figure for the checking AI');
    for (const which of ['write', 'act', 'review']) {   // each AI is drawn once in a room, however many experts it works for
      const names = await room(which).locator('.office-aisle .office-tag').allTextContents();
      assert.equal(new Set(names).size, names.length, which + ': no AI drawn twice');
    }
    await room('write').locator('.office-fig', { hasText: '前端设计师' }).click();   // a click says what it is for
    await teamCard.locator('.office-pop', { hasText: '负责：做页面：无障碍、配色统一' }).waitFor();
    await teamCard.locator('.office-legend', { hasText: 'Claude 拆分模块、定验收标准' }).waitFor();
    await shot('2b-team-card.png');
    await teamCard.getByRole('button', { name: '收拢' }).click();   // folds to one line (remembered)
    await teamCard.locator('.office').waitFor({ state: 'detached' });
    assert.equal(await teamCard.locator('button:not(.is-leaving *)').count(), 0);   // the copy that fades does not count
    await say('看看团队');
    await page.locator('.message .plan button', { hasText: '开始规划' }).click();   // one click: the outline page opens and planning starts
    await page.locator('.board-node[data-index="0"]', { hasText: '记一笔账' }).waitFor();
    await page.getByText('第 1 版 · 由 Claude 整理').waitFor();
    // ChatGPT sits on the 点评席: right after the outline is written it is asked for its opinion, without a click
    await page.locator('.critique .suggestion[data-provider="codex"]', { hasText: '“页面要美观好用”没法检查' }).waitFor();
    // Only the whiteboard shows at first; a click on a module opens its card under it (one at a time).
    assert.equal(await page.locator('.card.module').count(), 0);
    await page.locator('.board-node[data-index="1"] .board-flag').waitFor();   // module 2 has a vague criterion
    await shot('5a-folded.png');
    const pick = async i => {
      if (await page.locator(`.card.module[data-index="${i}"]`).count() === 0) await page.locator(`.board-node[data-index="${i}"]`).click();
      await page.locator(`.card.module[data-index="${i}"]`).waitFor();
    };
    await pick(0);
    await page.getByText('模块 1：记一笔账').waitFor();
    await pick(1);
    assert.equal(await page.locator('.card.module').count(), 1);
    await page.getByText('这条不好检查，建议写得更具体').waitFor();   // "美观好用" is flagged
    const asked = fs.readFileSync(plannerLog, 'utf8');
    assert.match(asked, /做一个记录每天花销的小工具/);   // the request went in through stdin
    assert.ok(!asked.match(/claude cwd:.*记账小工具/), 'the planner never runs in the project folder');
    assert.match(asked, /claude argv: \[--model\] \[opus\] \[--effort\] \[high\] \[-p\] \[--output-format\] \[stream-json\] \[--verbose\] \[--include-partial-messages\] \[--permission-mode\] \[plan\]/, 'planning uses the "难" model');
    // The planning AI was told which AIs it may hand modules to (only those connected), and which existing modules may fit.
    assert.match(asked, /- claude（Claude）：模型 sonnet = Sonnet（省额度）；opus = Opus（质量高）。/);
    assert.match(asked, /- codex（ChatGPT（Codex））：模型 gpt-6.2-sol = GPT-6.2 Sol（省额度）；gpt-6.3-astra = GPT-6.3 Astra（质量高）。/);
    assert.ok(!asked.match(/- antigravity（Antigravity（Gemini））/), 'an AI that is not connected is not offered');
    // the whole library is in its folder as library/ (library-shelf.js); the prompt lists the names and the AI picks itself
    assert.match(asked, new RegExp('- ' + PUBLIC_MODULE.id + ' 记账表格（source=public）'));
    assert.match(asked, /library\/README\.md/);
    // ... and which of the user's roles it may give modules, and it planned following the planning role.
    assert.match(asked, new RegExp('- ' + FRONT_ID + '「前端设计师」（可以用来：写代码）：做页面：无障碍、配色统一'));
    assert.match(asked, /这次规划按用户定的角色「架构师」来做/);
    assert.match(asked, /只用原生 JavaScript，不引入框架。/);
    await shot('5-outline.png');

    // You change it: rename a module and add a criterion; answer the question.
    await pick(0);
    await page.locator('.card.module[data-index="0"] .edit-link').click();
    await page.locator('.card.form input').first().fill('记一笔账（含删除）');
    await page.getByRole('button', { name: '＋ 加一条标准' }).click();
    await page.locator('.card.form .row input').last().fill('删掉一笔后，总数跟着变');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('第 2 版 · 你修改的').waitFor();
    await page.getByText('模块 1：记一笔账（含删除）').waitFor();
    await page.getByText('开工后怎么试玩').click();
    await page.getByText('在「用途」填入「午饭」 → 点「保存」 → 刷新页面 → 看到「午饭」').waitFor();
    await page.getByRole('button', { name: '不用，只在这台电脑上' }).click();
    await page.getByText('第 3 版 · 你修改的').waitFor();

    // Optional second opinions: by default every connected AI but the one that wrote the outline (here ChatGPT); "换几家" picks
    // several, asked at the same time, each listing its suggestions.
    // one button: it opens the picker with the default (ChatGPT) ticked
    // (2026-12-02) no 挑毛病 button: said in the outline's box, the one button under it reads what it will do
    await page.locator('#outline-bar').waitFor();
    await page.locator('#outline-note').fill('请 ChatGPT 和 Claude 挑毛病');
    await page.getByRole('button', { name: /^请 .*挑毛病$/ }).click();
    await page.locator('#outline-running').waitFor();
    await notClipped('second opinions running');
    // All opinions in one list, one line each, with a small tag for the AI that said it.
    const codexSays = page.locator('.critique .suggestion[data-provider="codex"]');
    const claudeSays = page.locator('.critique .suggestion[data-provider="claude"]');
    await codexSays.filter({ hasText: '“页面要美观好用”没法检查' }).waitFor();
    await claudeSays.filter({ hasText: '金额填错了没有提示' }).waitFor();
    assert.equal(await page.locator('.critique').count(), 1, 'one card for every AI');
    await page.locator('.critique', { hasText: '其他 AI 的意见 · 3 条' }).waitFor();
    // Adopt with one tap each, no copying; they go to the AI with the note.
    await codexSays.first().getByRole('button', { name: '采纳', exact: true }).click();
    for (let i = 0; i < 2; i++) await claudeSays.nth(i).getByRole('button', { name: '采纳', exact: true }).click();
    await page.getByRole('button', { name: '按采纳的 3 条建议重写' }).waitFor();
    await claudeSays.first().getByRole('button', { name: '已采纳', exact: true }).click();   // changed their mind about one
    await page.getByRole('button', { name: '按采纳的 2 条建议重写' }).waitFor();
    await page.locator('.critique').scrollIntoViewIfNeeded();
    await shot('5b-critique.png');

    // Let the AI tidy it up with the adopted suggestions and a note.
    await page.locator('#outline-note').fill('再加一个导出 Excel');
    await page.getByRole('button', { name: '按采纳的 2 条建议重写' }).click();
    await page.getByText('第 4 版 · 由 Claude 整理').waitFor();
    await page.locator('.board-node', { hasText: '导出 Excel' }).waitFor();
    const revised = fs.readFileSync(plannerLog, 'utf8');
    assert.match(revised, /请按下面这些采纳的建议修改大纲：\n1\. 「模块 2：按月看总数」“页面要美观好用”没法检查 建议：改成“总数用大号字显示在最上面”\n2\. 「整体」没说数据存在哪里/);
    assert.match(revised, /另外：再加一个导出 Excel/);
    assert.ok(!revised.includes('金额不是数字时提示一下'), 'the one taken back is not sent');
    assert.equal(await page.locator('.critique', { hasText: '金额填错了没有提示' }).count(), 0, 'a new version starts with no opinions (Codex may already be looking at it again)');
    // The planning AI made a role for this request: marked, with what it is for and where it works; it can be kept or not used.
    const grown = page.locator('.grown-role', { hasText: '账目核对员' });
    await grown.locator('.ai-made').waitFor();
    await grown.getByText('检查时逐笔核对金额和合计（用在模块 1）').waitFor();
    await grown.getByRole('button', { name: '留在团队' }).waitFor();
    await grown.getByRole('button', { name: '这次不用' }).waitFor();
    await grown.scrollIntoViewIfNeeded();
    await shot('5d-grown.png');
    // A big project (an interface and stored data, two areas): the outline suggests that each area be designed in more detail by
    // the AI that writes it. Only when the user agrees; each area is one more call, and a new version.
    const scaleCard = page.locator('.card.scale');
    await scaleCard.getByText('有界面 · 有数据库').waitFor();
    assert.deepEqual(await scaleCard.locator('.scale-area .name').allTextContents(), ['页面', '导出']);
    await scaleCard.scrollIntoViewIfNeeded();
    await shot('5e-big-project.png');
    await scaleCard.getByRole('button', { name: '同意，各自细化' }).click();
    await page.locator('.card.scale', { hasText: '各部分已经细化过设计' }).waitFor();
    await page.getByText(/第 6 版 · 由 (Claude|ChatGPT（Codex）) 整理/).waitFor();
    const refineAsked = fs.readFileSync(plannerLog, 'utf8');
    assert.match(refineAsked, /你是这个软件项目里「页面」这部分的负责人/);
    assert.match(refineAsked, /请只细化这几个模块的设计（folder）：ledger-entry、monthly-total。/);
    assert.match(refineAsked, /你是这个软件项目里「导出」这部分的负责人/);
    // The whiteboard: a card per module, a line from each module to the one that waits for it.
    await page.locator('.board-node').nth(2).waitFor();
    assert.equal(await page.locator('.board-node').count(), 3);
    assert.deepEqual(await page.locator('.board-line').evaluateAll(ls => ls.map(l => l.dataset.from + '>' + l.dataset.to)), ['0>1', '1>2']);
    const [n0, n1] = [await page.locator('.board-node').nth(0).boundingBox(), await page.locator('.board-node').nth(1).boundingBox()];
    assert.ok(n1.x > n0.x + n0.width, 'a module that waits stands to the right of the one it waits for');
    if (shots) {
      await page.locator('.board-card').scrollIntoViewIfNeeded();
      await page.waitForTimeout(1200);   // the cards float in, the lines draw themselves
      await shot('5c-whiteboard.png');
    }
    await page.locator('.board-node[data-index="2"]').click();
    await page.locator('.card.module[data-index="2"] .module-body').waitFor();   // opens that module's full card
    // Each module says who does it and what it reuses; the technical details are folded away.
    const whoDoes = async i => { await pick(i); return page.locator(`.card.module[data-index="${i}"] .who-does .mf-row`).getAttribute('aria-label'); };
    assert.match(await whoDoes(0), /^由谁来做：Claude（Sonnet · 思考强度 中） 写，ChatGPT（Codex）（GPT-6.2 Sol）（按角色「账目核对员」） 检查/);
    // 难度打分公式: the points on the card, where each comes from, and the level changed by hand and back (the model follows it)
    const figure = i => page.locator(`.card.module[data-index="${i}"] .mf`);
    await pick(2);
    await figure(2).locator('.mf-number', { hasText: '5' }).waitFor();
    assert.equal(await figure(2).locator('.mf-arc').count(), 3);   // the start, 要推理, 等别的模块
    await page.locator('.card.module[data-index="2"]').evaluate(e => e.scrollIntoView({ block: 'start' }));
    await figure(2).locator('.mf-point[data-id="reason"]').hover();
    await figure(2).locator('.mf-say', { hasText: '需要推理或设计算法：表格格式要自己推算' }).waitFor();
    await shot('6z-score.png');
    await figure(2).locator('.mf-dot[data-level="normal"]').click();
    await figure(2).locator('.mf-dot.is-mine[data-level="normal"]').waitFor();
    assert.match(await whoDoes(2), /Claude（Sonnet · 思考强度 中）/);
    await figure(2).locator('.mf-dot.is-mine').click();
    await figure(2).locator('.mf-level', { hasText: '难' }).waitFor();
    assert.match(await whoDoes(2), /^由谁来做：Claude（Opus · 思考强度 高）（按角色「前端设计师」） 写，ChatGPT（Codex）（GPT-6.2 Sol） 检查/);
    assert.match(await whoDoes(2), /＋「测试员」补充（ChatGPT（Codex）（GPT-6.2 Sol））/);
    await pick(0);
    await page.locator('.card.module[data-index="0"] .reuse', { hasText: '复用现成模块：记账表格（公共模块库）—— 表格现成，直接改' }).waitFor();
    assert.equal(await page.locator('#tech-body').isVisible(), false);
    await page.getByRole('button', { name: '查看技术细节（给 AI 看的，一般不用看）' }).click();
    await page.locator('#tech-body', { hasText: '单页网页，原生 JavaScript' }).waitFor();
    await page.locator('#tech-body', { hasText: 'saveEntry({date, amount, use})' }).waitFor();
    await page.getByRole('button', { name: '收起技术细节' }).click();
    // The user changes who writes module 2: Opus instead of Sonnet (a new version, like any other change).
    await pick(1);
    const lineOf = name => page.locator('.sd-line', { hasText: name });
    const drum = stage => page.locator(`.sd-drum[data-stage="${stage}"]`);
    const turnTo = async (stage, key) => {
      await drum(stage).focus();
      for (let i = 0; i < 12; i++) {
        const [at, to] = await drum(stage).locator('.sd-row').evaluateAll((rows, k) => [rows.findIndex(r => r.getAttribute('aria-selected') === 'true'), rows.findIndex(r => r.dataset.key === k)], key);
        if (at === to) return;
        await drum(stage).press(to > at ? 'ArrowDown' : 'ArrowUp');
      }
      throw new Error('the drum never reached ' + key);
    };
    await page.locator('.sd-scope', { hasText: '只改「按月看总数' }).waitFor();
    await turnTo('write', 'claude|opus');
    await page.getByText('第 9 版 · 你修改的').waitFor();
    assert.match(await whoDoes(1), /^由谁来做：Claude（Opus · 思考强度 中） 写/);
    // the pencil on the card is for whose requirements it follows only: no list of AIs a second time
    await page.locator('.card.module[data-index="1"] .who-change').click();
    await page.locator('.who-form').getByText('前端设计师').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('.who-form .model-pick option[value="claude|opus"]').count(), 0);
    await page.locator('.card.module[data-index="1"]').scrollIntoViewIfNeeded();
    await shot('6-dispatch.png');
    await page.locator('.who-form').getByRole('button', { name: '取消' }).click();
    // 转轮: every module has its own line under 写 and 查; a line picked, the drums are for that module only. Opus and back.
    await lineOf('记一笔账').locator('.sd-name').click();
    await page.locator('.sd-scope', { hasText: '只改「记一笔账（含删除）」' }).waitFor();
    assert.equal(await drum('plan').getAttribute('aria-disabled'), 'true');
    await turnTo('write', 'claude|opus');
    await lineOf('记一笔账').locator('.sd-chip.is-mine', { hasText: 'Opus' }).waitFor();
    await page.getByText('第 10 版 · 你修改的').waitFor();   // several steps on the way, one version
    await shot('6a-dials.png');
    await turnTo('write', 'claude|sonnet');
    await page.getByText('第 11 版 · 你修改的').waitFor();
    assert.equal(await lineOf('记一笔账').locator('.sd-chip.is-mine').count(), 0);
    await page.locator('.sd-scope').click();
    assert.equal(await page.locator('.sd-line').count(), 4);   // 全部 and the three modules

    // Approve: a native confirmation (answered here by the test), then the version is frozen.
    const dialogs = [];
    await app.evaluate(({ dialog }) => {
      globalThis.__asked = [];
      globalThis.__details = [];
      dialog.showMessageBox = async (_window, options) => {
        globalThis.__asked.push(options.message);
        globalThis.__details.push(options.detail);
        return { response: 0 };
      };
    });
    await page.getByRole('button', { name: '大纲没问题，开工' }).click();
    await page.locator('[data-fold="plan"] .leaf-spine .seal').waitFor();   // approved: the seal is on the spine, the book turns to 动工
    await page.locator('#work-lanes .lane[data-index="0"]').waitFor();
    const startDetail = (await app.evaluate(() => globalThis.__details))[0];
    assert.match(startDetail, /模块 1 记一笔账（含删除）：Claude（Sonnet · 思考强度 中） 写，ChatGPT（Codex）（GPT-6.2 Sol）（按角色「账目核对员」） 检查；复用 记账表格/);
    assert.match(startDetail, /模块 2 按月看总数：Claude（Opus · 思考强度 中） 写/);
    assert.match(startDetail, /模块 3 导出 Excel：Claude（Opus · 思考强度 高）（按角色「前端设计师」） 写，ChatGPT（Codex）（GPT-6.2 Sol） 检查/);
    assert.ok(!startDetail.includes('难') && !startDetail.includes('普通'), 'no difficulty any more');
    // 开工后还能换: a turn no longer touches the outline that was confirmed, it is said for that module (here what it had anyway)
    const turned = await page.evaluate(async () => {
      const id = (await window.superAgent.listRequests()).find(r => /记录每天花销/.test(r.text)).id;
      const before = await window.superAgent.outlineState(id);
      const last = before.dials.modules.at(-1);
      await window.superAgent.turnOutline(id, [{ kind: 'effort', stage: 'code', folder: last.folder, level: last.write.effort },
        { kind: 'jobs', jobs: [{ folder: last.folder, side: 'write', job: { provider: last.write.provider, model: last.write.model } }] }]);
      const after = await window.superAgent.outlineState(id);
      return { started: before.dials.started, versions: [before.versions, after.versions], same: JSON.stringify(after.dials.modules.at(-1)) === JSON.stringify(last) };
    });
    assert.deepEqual(turned, { started: true, versions: [11, 11], same: true });

    // 7. The work: module by module (each module waits for the one before it: `after` in the outline), in the app's own work copy. Module 1's first check asks for a change; module 2 has a
    // "screenshot" criterion and module 3 a "person" one, so each waits for the user.
    // the request's page is a folding book: what is on another leaf is reached by its spine
    const fold = async key => { const leaf = page.locator(`#request-book > [data-fold="${key}"]`); if (!/is-open/.test(await leaf.getAttribute('class'))) await leaf.locator('.leaf-spine').click(); await leaf.locator('.leaf-page').waitFor(); };
    const branch = i => page.locator(`#work-lanes .lane[data-index="${i}"]`);   // a click on a lane opens its module below
    assert.equal(await page.locator('#side-right, #right-toggle, #tree, #office-toggle, #office-slot').count(), 0, 'no progress tree and no office beside the lanes any more');
    // While module 2 is written (the fake Claude waits for the test), its lane is the one at work.
    await page.locator('#work-lanes .lane[data-index="1"][data-state="working"]').waitFor();
    assert.equal(await page.locator('#work-lanes .lane[data-state="working"]').count(), 1);
    await page.locator('#work-lanes .lane[data-index="0"][data-state="done"] .lane-end', { hasText: '好了' }).waitFor();
    await page.locator('#work-elapsed').waitFor();
    await shot('7a-birds.png');
    fs.writeFileSync(path.join(work, 'go-2'), '');
    // (2026-12-03) 决定卡片 (docs/desktop-decision-cards.md): module 2 (a "screenshot" criterion) and module 3 (a "person" one) are
    // checked and recommended to pass, so they go on as recommended and the work never stops for the user. Each leaves a card; with
    // cards still open the request is not finished, and nothing offers to put it into the project folder.
    await page.getByText('都做完了。有 2 个决定是按推荐先做的，确认后就能放进项目。').waitFor({ timeout: 60000 });
    await fold('work');
    for (const i of [0, 1, 2]) await page.locator(`#work-lanes .lane[data-index="${i}"][data-state="done"]`).waitFor();
    assert.equal(await page.getByRole('button', { name: '放进我的项目文件夹' }).count(), 0, 'no way into the project folder while cards are open');
    const decisions = page.locator('#decisions');
    await fold('check');   // the cards one at a time; the pips go back and forth
    const cardOf = name => decisions.locator('.decision-card.going', { hasText: '「' + name + '」做好了，要你看' });
    await cardOf('按月看总数').waitFor();
    await cardOf('按月看总数').getByRole('button', { name: /^通过\s*推荐/ }).waitFor();
    assert.equal(await decisions.locator('.decision-card.going').count(), 1);
    assert.equal(await decisions.locator('.check-pip').count(), 2);
    await decisions.locator('.check-pip').nth(1).click();
    await cardOf('导出 Excel').waitFor();
    assert.equal(await page.locator('#outline-bar').isVisible(), false);
    const detail = page.locator('#module-detail');
    await shot('7-tree.png');
    if (motion) {
      const report = await motion.bench(page, [['still (all done)', null], ['open 设置', '#settings-button'], ['close 设置', '#settings-close'],
        ['open 项目栏', '#left-toggle'], ['close 项目栏', width >= 1000 ? '#left-toggle' : '#left-close'],
        ['to the conversation', '#outline-back'], ['back to the request', '#messages .message:last-child .plan button']]);
      for (const [name, css] of Object.entries(JSON.parse(process.env.SUPER_AGENT_E2E_VARIANTS || '{}'))) {   // the same steps with one change
        await page.evaluate(([name, css]) => { const s = document.createElement('style'); s.id = 'variant'; s.textContent = css; document.head.append(s); }, [name, css]);
        report.push({ variant: name }, ...await motion.bench(page, [['still', null], ['open 设置', '#settings-button'], ['close 设置', '#settings-close'],
          ['open 项目栏', '#left-toggle'], ['close 项目栏', width >= 1000 ? '#left-toggle' : '#left-close']]));
        await page.evaluate(() => document.getElementById('variant').remove());
      }
      fs.writeFileSync(process.env.SUPER_AGENT_E2E_MOTION + '.bench.json', JSON.stringify(report, null, 1));
      await page.locator('#outline').waitFor();
    }
    await decisions.scrollIntoViewIfNeeded();
    await shot('7b-accept.png');
    await fold('work');
    await branch(0).click();   // module 1's progress: written, sent back once, written again, passed
    await detail.getByText('模块 1：记一笔账（含删除）').waitFor();
    await detail.getByText(/第 1 轮 · 检查（ChatGPT（Codex） · GPT-6.2 Sol）：发现问题，退回修改/).waitFor();
    await detail.getByText(/第 2 轮 · 写代码（Claude · Sonnet · 思考强度 中）：写好了/).waitFor();
    assert.equal(await detail.locator('.result.pass').count(), 2);
    await detail.locator('.steps').scrollIntoViewIfNeeded();
    await shot('8-module.png');
    // Development details: what module 1 consists of; a part opens its code at its lines, and what changed.
    await detail.getByText('功能组成（点开看代码）').waitFor();
    await detail.locator('.part', { hasText: 'Module1View 组件' }).click();
    await page.locator('#code-file', { hasText: 'modules/ledger-entry/index.txt · 第 1–1 行' }).waitFor();
    await page.locator('.code-line.marked').first().waitFor();   // the code is drawn after the file name: wait for it, then count
    assert.equal(await page.locator('.code-line.marked').count(), 1);
    assert.match(await page.locator('.code-line.marked').textContent(), /^1模块 1 做好了$/);
    await page.locator('#code-stats .stat-add', { hasText: '+1' }).waitFor();
    await page.locator('#code-files .code-file-btn', { hasText: 'config.js' }).click();
    await page.locator('#code-file', { hasText: 'modules/ledger-entry/config.js' }).waitFor();
    await page.locator('#code-files .code-file-btn', { hasText: 'index.txt' }).click();
    await page.locator('#code-file', { hasText: 'modules/ledger-entry/index.txt · 第 1–1 行' }).waitFor();
    await shot('8b-code.png');
    await page.getByRole('button', { name: '这次改了什么' }).click();
    await page.locator('.code-line.added', { hasText: '+模块 1 做好了' }).waitFor();
    await page.getByRole('button', { name: '用编辑器打开' }).click();
    await page.waitForFunction(() => true);
    for (let i = 0; i < 50 && !fs.readFileSync(plannerLog, 'utf8').includes('code argv:'); i++) await new Promise(r => setTimeout(r, 100));
    assert.match(fs.readFileSync(plannerLog, 'utf8'), /code argv: \[-g\] \[[^\]]*\/files\/modules\/ledger-entry\/index\.txt:1\]/, 'VS Code, at the line, in the work copy');
    await page.locator('#code-close').click();
    await page.locator('#code-view').waitFor({ state: 'hidden' });   // it fades out first
    await branch(2).click();
    await detail.getByText('模块 3：导出 Excel').waitFor();
    await detail.getByText('开工时分给：Claude（Opus · 思考强度 高）（按角色「前端设计师」） 写，ChatGPT（Codex）（GPT-6.2 Sol） 检查').waitFor();
    // The Excel card: 不通过 first asks one sentence of why; a second click sends the module back with it, then it is written and
    // checked again and a new card takes the old one's place.
    await fold('check');
    const excel = cardOf('导出 Excel');
    const reject = excel.getByRole('button', { name: /^不通过，退回重做/ });
    assert.equal(await excel.locator('input').count(), 0, 'the reason box opens only after 不通过');
    await reject.click();
    await excel.locator('input').waitFor();
    await excel.locator('input').fill('要写明数据只存在这台电脑上');
    await reject.click();   // back to writing with the user's reason, then checked again
    // The same wish came up twice (an adopted suggestion while planning, and now): the page offers to make it a team rule.
    const habit = page.locator('#habit-work');
    await habit.getByText('你已经 2 次提到类似的要求').waitFor();
    assert.equal(await habit.locator('input').inputValue(), '要写明数据只存在这台电脑上');
    await habit.scrollIntoViewIfNeeded();
    await shot('8c-habit.png');
    await habit.locator('input').fill('数据只存在这台电脑上，不上传');
    await habit.getByRole('button', { name: '记进团队规矩' }).click();
    await habit.waitFor({ state: 'hidden' });
    assert.deepEqual((await page.evaluate(() => window.superAgent.state())).rules, ['数据只存在这台电脑上，不上传']);
    await fold('work');
    await detail.getByText('模块 3：导出 Excel').waitFor();
    // Wait for the second write (the designer's role, only on module 3), then for its check to end in a new card.
    for (let i = 0; i < 600 && (fs.readFileSync(plannerLog, 'utf8').match(/角色「前端设计师」来做/g) || []).length < 2; i++) await new Promise(r => setTimeout(r, 100));
    await page.getByText('都做完了。有 2 个决定是按推荐先做的，确认后就能放进项目。').waitFor({ state: 'attached', timeout: 60000 });   // on 验收; this page may still be held on 动工, where the test turned it
    assert.equal(await page.getByRole('button', { name: '放进我的项目文件夹' }).count(), 0, 'still none: the new card is open');
    await fold('check');
    await decisions.locator('.check-pip').nth(1).click();
    await cardOf('导出 Excel').waitFor();
    // 都按推荐: every card answered; only now the request is finished and can go into the project folder.
    await page.locator('#work-status').getByRole('button', { name: '都按推荐', exact: true }).click();
    await page.getByText('✓ 全部 3 个模块都验收通过了。').waitFor();
    await page.locator('#work-status .delivery-weak li', { hasText: '导出很大的表没有试过' }).waitFor();   // said before anything is put into the project
    assert.match(fs.readFileSync(plannerLog, 'utf8'), /FINAL_JSON/);
    await shot('8z-weak.png');
    await decisions.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '放进我的项目文件夹' }).waitFor();
    await fold('work');
    const team = page.locator('#work-team');
    // a role the planning AI made for this request can be kept for later ones, where the outline names it
    await fold('plan');
    await page.locator('.card.grown .grown-role', { hasText: '账目核对员' }).getByRole('button', { name: '留在团队' }).click();
    await page.waitForFunction(async () => (await window.superAgent.state()).customRoles.some(r => r.name === '账目核对员'));
    await fold('work');
    const talk = team.locator('.talk');
    await talk.getByText('2 条 · 经中台转交，对方正在干活就马上收到').waitFor();
    await talk.locator('.talk-item', { hasText: '金额统一按“分”存成整数' }).getByText('已读').waitFor();
    await talk.locator('.talk-item', { hasText: '按用途分组算总数' }).getByText('已读 · 「记一笔账（含删除）」本来已经做好，为这条消息又改了一轮').waitFor();
    // a module's message can be answered: 回复 puts its number on the message being written, × takes it off again
    const answered = talk.locator('.talk-item', { hasText: '金额统一按“分”存成整数' });
    await answered.hover();
    await answered.getByRole('button', { name: '回复' }).click();
    const replyChip = team.locator('.talk-reply-chip');
    await replyChip.waitFor();
    assert.match(await replyChip.textContent(), /^回复 #\d+ ×$/);
    await team.locator('.talk-compose input').fill('收到，按分存');
    await talk.scrollIntoViewIfNeeded();
    await shot('9d-messages.png');
    await replyChip.click();
    await replyChip.waitFor({ state: 'detached' });
    await team.locator('.talk-compose input').fill('');
    // 同步到 Obsidian: the project's maintenance notes go into the folder the user picks once (the folder dialog is the operating
    // system's; the test answers it); what the user writes under 我的笔记 survives the next sync; 停止同步 leaves the notes there.
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-vault-'));
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, vault);
    await talk.getByRole('button', { name: '同步到 Obsidian' }).click();
    await page.getByText(/^已同步 \d+ 篇笔记到 .*之后每一步做完会自动更新$/).waitFor();
    await team.getByText('● 已同步到 Obsidian').waitFor();
    const projectNotes = path.join(vault, 'Super Agent', fs.readdirSync(path.join(vault, 'Super Agent'))[0]);
    assert.ok(fs.existsSync(path.join(projectNotes, '项目首页.md')));
    const notesDir = path.join(projectNotes, '需求', fs.readdirSync(path.join(projectNotes, '需求'))[0]);
    assert.ok(fs.existsSync(path.join(notesDir, '总览.md')) && fs.existsSync(path.join(notesDir, '项目地图.canvas')));
    assert.ok(fs.readdirSync(path.join(notesDir, '模块')).length >= 3);
    const overview = path.join(notesDir, '总览.md');
    fs.appendFileSync(overview, '我自己记的：月底要对账\n');
    await team.getByRole('button', { name: '改位置' }).click();   // the same folder again: a second sync
    await page.getByText(/^已同步 \d+ 篇笔记到 /).nth(0).waitFor();
    assert.match(fs.readFileSync(overview, 'utf8'), /## 接手指南[\s\S]*## 我的笔记\s+我自己记的：月底要对账/);
    await team.getByRole('button', { name: '停止同步' }).click();
    await talk.getByRole('button', { name: '同步到 Obsidian' }).waitFor();
    assert.ok(fs.existsSync(overview));
    fs.rmSync(vault, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(project), [], 'nothing is in the project folder before the user says so');
    await shot('9-finished.png');

    // 8. Every accepted module went into the user's own library; module 1 is shared: desensitized, reviewed, confirmed, a pull request.
    await branch(0).click();
    await detail.getByText('这个模块已经存进你的模块库（只在这台电脑上），以后的需求可以直接复用。').waitFor();
    // One click asks for it; the app desensitizes, writes the notes and checks once more; one real click on the card sends it.
    await app.evaluate(({ dialog }) => { globalThis.__stub = dialog.showMessageBox; dialog.showMessageBox = globalThis.__original; });
    await detail.getByRole('button', { name: '分享到愚公' }).click();
    const shareCard = page.locator('#isle-share');   // out of the island (share-isle.js)
    await shareCard.getByText('把这个模块分享给大家？').waitFor();
    assert.match(await shareCard.locator('.share-item small').innerText(), /^2 个文件，已隐藏 2 处隐私$/);
    await shareCard.getByRole('button', { name: '看看内容' }).click();
    assert.match(await shareCard.locator('.share-text').textContent(), /const password = "\[已隐藏\]";/);
    assert.ok(!(await shareCard.locator('.share-text').textContent()).includes('hunter2'));
    await shareCard.locator('.share-item input').uncheck();
    assert.equal(await shareCard.getByRole('button', { name: '分享', exact: true }).isDisabled(), true, 'nothing ticked, nothing sent');
    await shareCard.locator('.share-item input').check();
    await page.waitForTimeout(700);
    await shot('10-share.png');
    // a click beside it folds it into the capsule, which is no answer; its chip brings it back as it was
    await page.mouse.click(240, 27);   // the empty part of the title bar: a click on the page itself may open another module
    await page.locator('#isle-share-chip', { hasText: '分享 1 件' }).click();
    assert.equal(await shareCard.getByRole('switch').isChecked(), false, '以后默认分享 is off');
    await page.waitForTimeout(400);
    await shareCard.getByRole('button', { name: '分享', exact: true }).click();
    await detail.getByText('已交给愚公').first().waitFor();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.__stub; });
    const shared = fs.readFileSync(plannerLog, 'utf8');
    assert.match(shared, /gh argv: \[api\] \[-X\] \[POST\] \[repos\/kissmvp8-afk\/Yu-Gong\/pulls\] \[--input\] /);
    assert.ok(!shared.match(/gh argv:.*(hunter2|记一笔账)/), 'nothing the user or the AI wrote is on a command line');
    await fold('done');
    await page.getByRole('button', { name: '放进我的项目文件夹' }).waitFor();
    // the same as a tap on 「放进项目」 in the capsule (card-actions.js), after a real one here
    await page.keyboard.press('Shift');
    const put = await page.evaluate(async () => {
      const { projects, district } = await window.superAgent.listProjects(true), card = district.cards.find(c => c.kind === 'finished');
      return [card.options[card.recommended].label, await window.superAgent.cardAct({ project: card.project, request: card.request, act: card.options[card.recommended].act }), projects.length > 0];
    });
    assert.deepEqual(put, ['放进项目', { how: 'done', words: '放进「记账小工具」了，5 个文件' }, true]);
    await page.locator('[data-fold="done"] .leaf-stamp .seal').waitFor();
    await page.getByText(/全部完成，已经放进你的项目文件夹（5 个文件）/).waitFor();
    // The summary for someone who does not read code: what each module does, how many files, and how to try it (the writing AI's words).
    const delivered = page.locator('#delivery');
    await delivered.getByText('做好了，可以用了').waitFor();
    // Claude's 8% reading puts it outside automatic routing. Codex also wrote module 3's tests.
    await delivered.getByText(/同厂商降级盲审/).waitFor();
    await delivered.getByText('一个记录每天花销的小工具，能按月份看总数。').waitFor();
    // 做完能直接用: one button opens it; a file to double-click next time is in the project folder
    await delivered.getByRole('button', { name: '打开网页' }).waitFor();
    // the launcher for this system (launch.js): a .command that `open`s the page on macOS, a .sh with xdg-open elsewhere
    const launcher = process.platform === 'darwin' ? { file: '打开记账小工具.command', opens: /open "index\.html"/ } : { file: '打开记账小工具.sh', opens: /xdg-open "index\.html"/ };
    await delivered.getByText('以后不开这个软件，也可以双击项目文件夹里的「' + launcher.file + '」。').waitFor();
    // 花了多少: what each AI did for this request
    await delivered.locator('.cost-list li', { hasText: 'Claude' }).getByText(/^写了 \d+ 次/).waitFor();
    await delivered.locator('.cost-list li', { hasText: 'ChatGPT（Codex）' }).getByText(/检查了 \d+ 次/).waitFor();
    await delivered.scrollIntoViewIfNeeded();
    await shot('9-delivered.png');
    await delivered.locator('.delivery-more summary').click();
    assert.equal(await delivered.locator('.delivery-list li:not(.delivery-others)').count(), 3);
    await delivered.locator('.delivery-list li', { hasText: '记一笔账（含删除）' }).getByText('2 个文件').waitFor();
    await delivered.locator('.delivery-tries li', { hasText: '「记一笔账（含删除）」打开页面看看' }).waitFor();
    await delivered.locator('.delivery-more summary').click();
    dialogs.push(...await app.evaluate(() => globalThis.__asked));
    // The fake usage endpoint says Claude has 8% of its week left: below half, so it is throttled and the user is told once (when
    // depends on the background quota refresh, so it is checked apart from the order of the others).
    const early = (await app.evaluate(() => globalThis.__early)).filter(d => /^Claude 的额度只剩/.test(d));
    const throttled = [...early, ...dialogs.filter(d => /^Claude 的额度只剩 8%（本周），已改为一次只做/.test(d))];
    assert.equal(throttled.length, 1, 'the quota throttle is announced once');
    assert.deepEqual(dialogs.filter(d => !/^Claude 的额度只剩/.test(d)),
      ['按第 11 版大纲开工？', '【同厂商降级盲审】把做好的东西放进「记账小工具」文件夹？']);
    assert.deepEqual(listFiles(project).filter(f => !f.startsWith('打开')), ['index.html', 'modules/excel-export/index.txt', 'modules/ledger-entry/config.js', 'modules/ledger-entry/index.txt',
      'modules/monthly-total/index.txt'], 'each module in its own folder');
    const runs = fs.readFileSync(plannerLog, 'utf8');
    assert.ok(runs.includes('\n- 请核对月末最后一笔是否计入'), 'the reviewer received its unresolved finding on the automatic recheck');
    assert.match(runs, /claude argv: \[--model\] \[sonnet\] \[--effort\] \[(?:medium|high|xhigh)\] \[-p\] \[--output-format\] \[stream-json\] \[--verbose\] \[--include-partial-messages\] \[--permission-mode\] \[acceptEdits\]/, 'normal modules: Sonnet');
    assert.match(runs, /claude argv: \[--model\] \[opus\] \[--effort\] \[high\] \[-p\] \[--output-format\] \[stream-json\] \[--verbose\] \[--include-partial-messages\] \[--permission-mode\] \[acceptEdits\]/, 'modules 2 and 3: Opus, as dispatched');
    assert.equal((runs.match(/claude argv: \[--model\] \[sonnet\] \[--effort\] \[(?:medium|high|xhigh)\] \[-p\] \[--output-format\] \[stream-json\] \[--verbose\] \[--include-partial-messages\] \[--permission-mode\] \[acceptEdits\]/g) || []).length, 4,
      'Sonnet: module 1 (written twice, once more after seeing its own screenshots, then once more for module 2\'s message)');
    assert.equal((runs.match(/软件拍下了它现在的样子：\.super-agent-preview\/desktop\.png、\.super-agent-preview\/mobile\.png/g) || []).length, 1,
      'only the first round of the module with a page is shown its own pictures');
    assert.equal((runs.match(/codex argv: \[exec\] (?:\[--json\] )?(?:\[-m\] \[gpt-6.2-sol\] )?\[-c\] \[model_reasoning_effort="x?high"\] \[--skip-git-repo-check\] \[-s\] \[workspace-write\] \[-\]/g) || []).length, 2,
      'the tester on module 3 is another AI than the writer (twice: the user sent it back once)');
    // Modules talked through the work ledger: module 1 told module 3 (read in its first write), module 2 asked the finished module 1
    // (which went back to its writer once and read it there).
    assert.match(runs, /claude inbox:3:1/);
    assert.match(runs, /claude inbox:1:1/);
    assert.equal((runs.match(/你是这个开发团队里的「测试员」/g) || []).length, 2, 'the new job worked on module 3 after each write');
    assert.match(runs, /你是这个开发团队里的「测试员」[\s\S]*给每条验收标准补一个自动测试。/);
    assert.match(runs, /codex argv: \[exec\] (?:\[--json\] )?\[-m\] \[gpt-6.2-sol\] \[-c\] \[model_reasoning_effort="xhigh"\] \[--skip-git-repo-check\] \[-s\] \[read-only\] \[-\]/);   // checks think at xhigh
    assert.match(runs, new RegExp('claude reuse:library,' + PUBLIC_MODULE.id + ','), 'the reused module was there to read while module 1 was written');
    assert.match(runs, /你看了以后说不行：要写明数据只存在这台电脑上/, 'the user\'s reason (on the Excel card) went to the writer');
    assert.match(runs, /这一步按用户定的角色「前端设计师」来做[\s\S]*页面要符合无障碍标准（WCAG AA），按钮文字至少 16px。/,
      'module 3 was written with the role\'s requirements');
    assert.equal((runs.match(/角色「前端设计师」来做/g) || []).length, 2, 'only module 3 has the role, only for writing (written twice: the user sent it back once)');
    assert.ok(!runs.match(/claude cwd:.*记账小工具/), 'no AI ever ran in the project folder');
    assert.ok(!runs.match(/argv:.*记一笔账/), 'nothing from the outline is on a command line');
    assert.match(fs.readFileSync(path.join(project, launcher.file), 'utf8'), launcher.opens);

    // 8a. 说一句话就能改: one sentence after delivery; the app finds the module and the AI that wrote it, only that module is redone
    const tweakInput = delivered.locator('.tweak input');
    await tweakInput.fill('导出的表格再加一列备注');
    const pickModule = delivered.locator('.tweak-who select');
    await pickModule.waitFor();
    assert.equal(await pickModule.inputValue(), '2', 'the sentence is about 导出 Excel');
    await delivered.locator('.tweak-who', { hasText: '交给' }).getByText('Claude', { exact: true }).waitFor();
    await shot('9b-tweak.png');
    await delivered.getByRole('button', { name: '去改' }).click();
    await page.getByText('✓ 改好了：“导出的表格再加一列备注”').waitFor({ timeout: 60000 });
    await page.locator('#work-status .cost-list li').first().waitFor();
    await shot('9c-tweaked.png');
    const applyTweak = page.getByRole('button', { name: '放进我的项目文件夹' });
    if (process.env.SUPER_AGENT_E2E_DUAL_DELIVERY) await raceDelivery(app, page, userData, applyTweak);
    else await applyTweak.click();
    await delivered.getByText('改好了，可以用了').waitFor();
    assert.match(fs.readFileSync(path.join(project, 'modules', 'excel-export', 'index.txt'), 'utf8'), /照用户的话改了一处/);
    const tweakRuns = fs.readFileSync(plannerLog, 'utf8').split('已经交付给用户用了');
    assert.equal(tweakRuns.length, 2, 'one write for the sentence');
    assert.match(tweakRuns[1], /导出的表格再加一列备注/);
    assert.match(tweakRuns[1].split(/^(?:claude|codex) (?:argv|cwd):/m)[0], /这次只做模块 3：导出 Excel/, 'only module 3 was redone');
    await delivered.locator('.delivery-more summary', { hasText: '后来改过 1 次' }).waitFor();

    // 过程回放: the finished work carries one small scroll of how it was made; it opens over the window, is dragged, and keeps a picture
    const scroll = page.locator('#done-scroll .scroll-thumb');
    await scroll.scrollIntoViewIfNeeded();
    await shot('9d-scroll-thumb.png');
    const flowPath = path.join(shots || work, 'flow-report.json');
    await app.evaluate(({ dialog }, filePath) => { globalThis.__save = dialog.showSaveDialog; dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, flowPath);
    await page.getByRole('button', { name: '导出流程报告' }).click();
    await page.getByText('流程报告已存为 flow-report.json').waitFor();
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = globalThis.__save; });
    const flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
    assert.ok(flow.wallMs >= flow.modelMs && flow.modelMs > 0 && flow.tweaks === 1);
    assert.equal(flow.tokens, 'unknown');
    assert.equal(flow.equivalentCny, 'unknown'); // fake programs do not report token counts
    assert.equal(Object.values(flow.phaseMs).reduce((a, b) => a + b) + flow.unattributedMs, flow.wallMs);
    await scroll.click();
    const open = page.getByRole('dialog', { name: '过程回放' });
    await open.waitFor();
    const madeOf = await page.evaluate(() => { const p = window.RequestScroll.shown.test.plan; return { done: p.done, seals: p.marks.filter(m => m.seal).map(m => m.seal), again: p.marks.some(m => m.kind === 'name' && /再改一处$/.test(m.text)), names: p.marks.filter(m => m.kind === 'name').map(m => m.text) }; });
    assert.equal(madeOf.done, true);
    assert.equal(madeOf.seals.filter(s => s === 'cheng').length, 2, 'delivered, then delivered again after the sentence: ' + JSON.stringify(madeOf));
    assert.ok(madeOf.again && madeOf.names.includes('导出 Excel'), JSON.stringify(madeOf));
    const bar = open.getByRole('slider'), track = await bar.boundingBox();
    await page.mouse.move(track.x + track.width * .3, track.y + 20); await page.mouse.down(); await page.mouse.move(track.x + track.width * .5, track.y + 20, { steps: 4 }); await page.mouse.up();
    assert.ok(Math.abs(Number(await bar.getAttribute('aria-valuenow')) - 50) < 4);
    await page.waitForTimeout(500);
    await shot('9e-scroll-open.png');
    const picture = path.join(work, 'kept.png');
    await app.evaluate(({ dialog }, filePath) => { globalThis.__save = dialog.showSaveDialog; dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, picture);
    await open.getByRole('button', { name: '存长图' }).click();
    await page.waitForFunction(() => !document.querySelector('.juan-keep button').disabled);
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = globalThis.__save; });
    assert.equal(fs.readFileSync(picture).subarray(1, 4).toString(), 'PNG');
    await page.keyboard.press('Escape');
    await open.waitFor({ state: 'detached' });

    await page.getByRole('button', { name: '← 返回对话' }).click();
    await page.locator('.message .plan button', { hasText: '已完成，已放进项目 ✓' }).waitFor();

    // 8b. Projects: one list in the left panel (finished in green, unfinished in yellow), with the project folder and the app's
    //     work copy one click away.
    await app.evaluate(({ shell }) => {
      globalThis.__opened = [];
      shell.openPath = async target => { globalThis.__opened.push(target); return ''; };
    });
    const later = '再加一个导出 PDF 的功能，按钮用蓝色，手机上也要好用。';
    await page.locator('#input').fill(later);
    await page.getByRole('button', { name: '发送' }).click();
    await page.locator('.message .text', { hasText: later }).waitFor();
    // what the user likes is remembered for the next project, on the 记忆 page only (no second list under the box)
    await page.waitForFunction(async () => { const said = JSON.stringify(await window.superAgent.memoryPage()); return said.includes('蓝色系') && said.includes('手机上也要好用'); });
    assert.equal(await page.locator('#memory-line, .composer-aux .memory-chip').count(), 0);
    await shot('9d-memory.png');
    // The two-layer left sidebar (UI-1): 48px icon rail stays visible when the 220px list pane folds away on wide/middling windows.
    if (width >= 1000) {
      assert.equal(await page.locator('#left-close').isVisible(), false);
      if (await page.locator('#side-pane').isVisible()) {
        // Wide window (or no right stage): list pane starts open; toggle collapses to icon rail, then reopens.
        await page.locator('#left-toggle').click();
        await page.locator('#side-pane').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#side-left .side-rail').isVisible(), true, 'icon rail stays visible when list pane collapses');
        await page.locator('#left-toggle').click();
        await page.locator('#side-pane').waitFor();
      } else {
        // Middling window (1000–1279px) with right stage open (.slim): starts collapsed to icon rail; toggle pins open, collapses again, then reopens.
        assert.equal(await page.locator('#side-left .side-rail').isVisible(), true, 'icon rail stays visible in slim mode');
        await page.locator('#left-toggle').click();
        await page.locator('#side-pane').waitFor();
        await page.locator('#left-toggle').click();
        await page.locator('#side-pane').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#side-left .side-rail').isVisible(), true, 'icon rail stays visible after collapsing slim pane');
        await page.locator('#left-toggle').click();
        await page.locator('#side-pane').waitFor();
      }
    } else {
      assert.equal(await page.locator('#side-left').isVisible(), false, 'a narrow window keeps the page: the panel comes when asked');
      await page.locator('#left-toggle').click();
      await page.locator('#side-pane').waitFor();
    }
    const projectRow = page.locator('.project-row.on', { hasText: '记账小工具' });
    await projectRow.locator('.project-dot').waitFor({ state: 'attached' });
    assert.equal(await projectRow.locator('.project-open').getAttribute('aria-current'), 'page');
    await page.locator('#recents-list .recent-item', { hasText: '导出 PDF' }).waitFor();
    await page.locator('#side-left .side-rail .rail-foot').getByRole('button', { name: '设置' }).waitFor();
    assert.equal(await page.locator('#side-left #helpers-button').count(), 0, 'AI 助手 is inside 设置 now');
    assert.equal(await page.locator('#side-left #phone-button').count(), 0, '手机 sits in 设置 now');
    if (width < 1000) await page.keyboard.press('Escape');
    // What was made, from its request in the conversation: the project folder and the work copy.
    const finishedItem = page.locator('.message', { hasText: words });
    await finishedItem.locator('.plan button', { hasText: '已完成，已放进项目 ✓' }).waitFor();
    // Workbench UX: with only a few projects the panel has no search box; the quick switcher opens from the keyboard (Ctrl/Cmd+K)
    assert.equal(await page.locator('#projects-search').isVisible(), false, 'no search box for a few projects');
    assert.equal(await page.locator('#palette-button, #theme-button, #projects-filters').count(), 0, 'no extra buttons');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.locator('#palette').waitFor();
    await page.locator('#palette-input').fill('导出 PDF');
    await page.locator('#palette-list .palette-item', { hasText: '导出 PDF' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#palette').waitFor({ state: 'hidden' });
    // 要你管多少 (2026-12-02): said to the assistant. Raising it is an offer whose button is the yes; lowering it is done at once.
    assert.equal(await page.locator('#autopilot-button').evaluate(n => n.tagName), 'SPAN', 'the level is shown, not a menu');
    await say('省心托管');
    const handsOffer = page.locator('.hub-msg', { hasText: '删文件、花钱、碰密钥这些仍然每次问你' }).last();
    assert.equal((await page.evaluate(() => window.superAgent.state())).handsOff, 'watch', 'nothing changes before the tap');
    await shot('9c-hands-offer.png');
    await handsOffer.getByRole('button', { name: '改成「省心托管」' }).click();
    await page.locator('#hands-label', { hasText: '省心托管' }).waitFor();
    await handsOffer.locator('.route-done', { hasText: '已改成「省心托管」' }).waitFor();
    const handsState = await page.evaluate(() => window.superAgent.state());
    assert.deepEqual([handsState.handsOff, handsState.autopilot], ['easy', true]);
    await say('我盯着');   // back to 我盯着 (so step 8c tests the manual trouble card)
    await page.locator('#hands-label', { hasText: '我盯着' }).waitFor();
    assert.equal((await page.evaluate(() => window.superAgent.state())).handsOff, 'watch');
    await shot('9b-finished-projects.png');
    // UI-2: top-bar two-segment breadcrumb (project / task), keyboard nav, task switching, and #nav-home returning to the active project.
    await page.locator('#crumb-project', { hasText: '记账小工具' }).waitFor();
    await page.locator('#crumb-task').waitFor();
    const crumbTaskText = (await page.locator('#crumb-task').textContent()).trim();
    assert.ok(crumbTaskText.length > 0 && !['已记下', '已完成', '正在做'].includes(crumbTaskText), 'task breadcrumb shows task title, not status: ' + crumbTaskText);
    await page.locator('#crumb-task').click();
    await page.locator('#crumb-task-menu:not([hidden])').waitFor();
    assert.equal(await page.locator('#crumb-task').getAttribute('aria-expanded'), 'true');
    assert.ok(await page.locator('#crumb-task-menu [role="menuitem"]').count() >= 2, 'task dropdown lists tasks plus 新建任务');
    await page.keyboard.press('Escape');
    await page.locator('#crumb-task-menu').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#crumb-task').getAttribute('aria-expanded'), 'false');
    // Keyboard ArrowDown opens menu; selecting a task opens it, then #nav-home returns to project chat.
    await page.locator('#crumb-task').focus();
    await page.keyboard.press('ArrowDown');
    await page.locator('#crumb-task-menu:not([hidden])').waitFor();
    await page.locator('#crumb-task-menu [role="menuitem"]', { hasText: words }).click();
    await page.locator('#outline').waitFor();
    await page.locator('#crumb-task', { hasText: words }).waitFor();
    await page.locator('#nav-memory').click();
    await page.locator('#memory-page').waitFor();
    assert.equal(await page.locator('#page-title').textContent(), 'Memory');
    await page.locator('#nav-home').click();
    await page.locator('#memory-page').waitFor({ state: 'hidden' });
    await page.locator('#outline').waitFor({ state: 'hidden' });
    await page.locator('#crumb-project', { hasText: '记账小工具' }).waitFor();
    await page.locator('#home').waitFor({ state: 'hidden' });
    await shot('9e-breadcrumb.png');
    await finishedItem.getByRole('button', { name: '打开项目文件夹' }).click();
    await finishedItem.getByRole('button', { name: '打开做好的文件（工作副本）' }).click();
    let opened = [];
    for (let i = 0; i < 50 && opened.length < 2; i++) {
      opened = await app.evaluate(() => globalThis.__opened);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(opened.length, 2);
    assert.equal(opened[0], project);
    assert.match(opened[1], /[\\/]work[\\/][0-9a-f]{24}[\\/]files$/);
    await finishedItem.locator('.plan button', { hasText: '已完成，已放进项目 ✓' }).click();
    await page.getByText(/全部完成，已经放进你的项目文件夹（5 个文件）/).waitFor();
    await page.getByRole('button', { name: '← 返回对话' }).click();
    await page.locator('.message .plan button', { hasText: '已完成，已放进项目 ✓' }).waitFor();

    // 8c. A depleted planning seat hands off once. The user stays on the outline and can inspect who substituted.
    // Chosen by the person here, so the seat is not shared out to whoever has more quota (fair-share.js) before it can fail.
    await page.evaluate(() => window.superAgent.setRole('plan', 'claude'));
    fs.writeFileSync(path.join(work, 'fail-plan'), '');
    await page.locator('.message', { hasText: later }).getByRole('button', { name: '开始规划' }).click();
    await page.getByRole('button', {name:'大纲没问题，开工'}).waitFor();
    const fallback=await page.evaluate(async text=>{
      const {id}=(await window.superAgent.listRequests()).find(r=>r.text===text);
      return (await window.superAgent.outlineState(id)).latest.outline.review;
    },later);
    assert.equal(fallback.planner,'codex');
    assert.equal(fallback.substitution.expected,'claude');
    assert.match(fallback.substitution.reason,/额度|服务/);
    await notClipped('9c-substitute-planner');
    if (shots) await page.screenshot({ path:path.join(shots,'9c-substitute-planner.png') });
    fs.rmSync(path.join(work, 'fail-plan'));
    await page.getByRole('button', { name: '← 返回对话' }).click();

    // 9. Usage: the drawer says how much the app used each AI; "查看额度" opens Claude's own program where it shows the quota.
    await openHelpers();
    // Each card: its figure on the ring, one line of buttons (never squeezed into a column), the rest folded into 「详情」.
    const cards = await page.evaluate(() => [...document.querySelectorAll('#helper-list .helper')].map(li => ({
      face: Boolean(li.querySelector('.helper-dial > .helper-face')),
      tall: [...li.querySelectorAll('.actions button')].filter(b => b.getBoundingClientRect().height > 48).map(b => b.textContent) })));
    assert.ok(cards.length && cards.every(c => c.face && c.tall.length === 0), JSON.stringify(cards));
    assert.equal(await page.locator('#helpers .usage, #helpers .meters').count(), 0);
    await page.locator('[data-to="cost-step"]').click();
    const claudeCost = page.locator('#cost-providers [data-id="claude"]');
    await claudeCost.locator('.usage', { hasText: /软件用它：今天 \d+ 次 · 最近 7 天 \d+ 次/ }).waitFor();
    assert.match(await claudeCost.locator('.usage').textContent(), /opus \d+ 次/);
    await shot('11-usage.png');
    // What is left of the Claude subscription, read with Claude Code's own sign-in and shown as bars; the token never reaches the page.
    const fiveHours = claudeCost.locator('.meter', { hasText: '5 小时' });
    await fiveHours.locator('.meter-left', { hasText: /^剩 75%$/ }).waitFor();
    await fiveHours.locator('.meter-reset', { hasText: /^(今天|明天) \d\d:\d\d 恢复$/ }).waitFor();
    await claudeCost.locator('.meter.low', { hasText: '本周' }).locator('.meter-left', { hasText: '剩 8%' }).waitFor();
    // A long pool name is cut short inside its own row, never drawn over the numbers or the buttons.
    const fit = await claudeCost.evaluate(li => {
      const meter = [...li.querySelectorAll('.meter')].find(m => m.textContent.includes('A very long'));
      const label = meter.querySelector('.meter-label').getBoundingClientRect();
      const left = meter.querySelector('.meter-left').getBoundingClientRect();
      return { apart: label.right <= left.left, inside: meter.getBoundingClientRect().right <= li.getBoundingClientRect().right,
        noScroll: li.scrollWidth <= li.clientWidth };
    });
    assert.deepEqual(fit, { apart: true, inside: true, noScroll: true });
    await shot('11b-quota.png');
    let quotaAsked = await app.evaluate(() => globalThis.__quotaAsked);
    assert.ok(quotaAsked.length >= 1 && quotaAsked.every(a => a.url === 'https://api.anthropic.com/api/oauth/usage' && a.auth === 'Bearer oauth-e2e'));
    const before = quotaAsked.length;
    await claudeCost.getByRole('button', { name: '刷新额度' }).click();
    for (let i = 0; i < 50 && (await app.evaluate(() => globalThis.__quotaAsked.length)) === before; i++) await page.waitForTimeout(100);
    quotaAsked = await app.evaluate(() => globalThis.__quotaAsked);
    assert.equal(quotaAsked.length, before + 1, '“刷新额度” reads again');
    assert.ok(!(await page.content()).includes('oauth-e2e'));

    // 9a. A program that is there but cannot start (an update cut off half way leaves a half-downloaded program the system kills at
    // once): the card says so in plain words and offers one button to put it back; the line above the list offers it too.
    const codexFake = path.join(bin, 'codex');
    const codexKept = fs.readFileSync(codexFake);
    fs.writeFileSync(codexFake, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    await page.locator('#settings-close').click();
    await openHelpers();
    await row('codex').locator('.pill', { hasText: '打不开' }).waitFor();
    await row('codex').locator('.note', { hasText: '程序没装完整' }).waitFor();
    await row('codex').getByRole('button', { name: '重装' }).waitFor();
    assert.equal(await row('codex').getByRole('button', { name: '连接' }).count(), 0);   // nothing to sign in to until it starts
    await page.locator('#update-all', { hasText: '打不开了' }).getByRole('button', { name: '一键重装' }).waitFor();
    await shot('11c-broken.png');
    fs.writeFileSync(codexFake, codexKept, { mode: 0o755 });
    await page.locator('#settings-close').click();
    await openHelpers();
    await row('codex').locator('.pill', { hasText: '打不开' }).waitFor({ state: 'detached' });

    // 10. Roles and the public library: add starter/public roles via IPC (UI-1 merged team action buttons into 专家公寓); share your own.
    const starters = (await page.evaluate(() => window.superAgent.state())).starters;
    const secRole = starters.find(r => r.name === '安全员');
    const planRole = starters.find(r => r.name === '前端规划师');
    await page.evaluate(role => window.superAgent.saveRole({ name: role.name, summary: role.summary, prompt: role.prompt, steps: role.steps, ai: role.ai || null, parts: role.parts || null }, null), secRole);
    await page.evaluate(role => window.superAgent.saveRole({ name: role.name, summary: role.summary, prompt: role.prompt, steps: role.steps, ai: role.ai || null, parts: role.parts || null }, null), planRole);
    await page.locator('#settings-close').click();
    await openHelpers();
    await page.locator('.station[data-step="check"] .role-chip', { hasText: '安全员' }).waitFor();
    assert.ok(JSON.stringify(await page.evaluate(() => window.superAgent.memoryPage())).includes('数据只存在这台电脑上，不上传'), 'the rule kept earlier is on the 记忆 page');
    await page.locator('#custom-roles-step').scrollIntoViewIfNeeded();
    await shot('12a-team-grown.png');
    // A role split among several AIs: 前端规划师 (Claude designs, Gemini reviews, ChatGPT checks the interfaces). Each job shows its
    // own AI; one that is not connected says so and is left to the app for now.
    const planner = page.locator('.station[data-step="check"] .role-chip', { hasText: '前端规划师' });
    await planner.waitFor();
    if (await planner.getAttribute('aria-expanded') !== 'true') await planner.click();
    const plannerCard = page.locator('#role-detail .custom-role');
    assert.deepEqual(await plannerCard.locator('.role-part .part-task').allTextContents(), ['设计前端', '审核前端', '检查接口']);
    const who = await plannerCard.locator('.role-part .part-who').allTextContents();
    assert.match(who[0], /^Claude/);
    assert.match(who[1], /^Gemini|没连上/);
    await plannerCard.getByRole('button', { name: '改' }).click();
    assert.equal(await page.locator('#custom-role-form .part-row').count(), 3);
    assert.equal(await page.locator('#custom-role-form .part-row[data-step="review"] input').inputValue(), '审核前端');
    await page.locator('#custom-role-form').scrollIntoViewIfNeeded();
    await shot('12b-split-form.png');
    await page.locator('#custom-role-form').getByRole('button', { name: '取消' }).click();
    if (await planner.getAttribute('aria-expanded') !== 'true') await planner.click();
    await plannerCard.scrollIntoViewIfNeeded();
    await shot('12c-split-role.png');
    await planner.click();   // closed again
    const pubLib = await page.evaluate(() => window.superAgent.publicRoles());
    assert.ok(pubLib.roles.some(r => r.id === PUBLIC_ROLE.id && r.summary.includes('检查时补测试、看边界情况')));
    await page.evaluate(id => window.superAgent.adoptRole(id), PUBLIC_ROLE.id);
    await page.locator('#settings-close').click();
    await openHelpers();
    await page.locator('.station[data-step="review"] .role-chip[data-role="' + PUBLIC_ROLE.id + '"]', { hasText: '测试工程师' }).waitFor();
    const frontChip = page.locator('.role-chip[data-role="' + FRONT_ID + '"]');
    if (await frontChip.getAttribute('aria-expanded') !== 'true') await frontChip.click();   // its card opens under the picture
    const front = page.locator('.custom-role[data-role="' + FRONT_ID + '"]');
    await front.getByRole('button', { name: '分享' }).click();
    await front.getByText('已交给愚公').waitFor();
    await shot('12-roles-share.png');
    const roleShared = fs.readFileSync(plannerLog, 'utf8');
    const sharedId = customRoles.normalize({ ...FRONT, ai: null }).id;
    assert.match(roleShared, new RegExp('gh argv: .*\\[repos/[^/]+/Yu-Gong/contents/roles/' + sharedId + '\\.json\\]'));
    assert.ok(!roleShared.match(/gh argv:.*(前端设计师|无障碍)/), 'nothing the user wrote is on a command line');
    assert.equal((await app.evaluate(() => globalThis.__asked)).pop(), '把这个角色分享给大家？');
    await page.locator('#settings-close').click();
    // The main conversation's team card shows the split role on each of its jobs, with its own AI.
    if (!(await teamCard.locator('.office').count())) await say('看看团队');
    const split = teamCard.locator('.office-fig', { hasText: '前端规划师' });
    assert.equal(await split.count(), 3, 'at the planning table, in 检查代码 and in 再查一遍');
    await teamCard.locator('.office-room[data-step="review"] .office-fig', { hasText: '前端规划师' }).click();
    await teamCard.locator('.office-pop', { hasText: '负责：审核前端' }).getByText(/Gemini 还没连上，先由 .+ 做/).waitFor();
    await teamCard.locator('.office-room[data-step="check"] .office-fig', { hasText: '前端规划师' }).click();
    await teamCard.locator('.office-pop', { hasText: '负责：检查接口' }).getByText('由谁来做：ChatGPT 担任').waitFor();
    await teamCard.locator('.team-gap', { hasText: '「前端规划师」“审核前端”指定了 Antigravity' }).waitFor();
    await shot('2c-team-card-split.png');
    await teamCard.getByRole('button', { name: '收拢' }).click();

    // The rings under the message box: Claude's tightest window (this week, 8% left), the details on hover; a click opens the drawer.
    const ring = page.locator('#quota-rings .ring[data-id="claude"]');
    await ring.locator('.ring-text', { hasText: /^8%$/ }).waitFor();
    assert.match(await ring.getAttribute('class'), /\blow\b/);
    await ring.hover();
    const tip = ring.locator('.ring-tip');
    await tip.waitFor();
    const lines = await tip.locator('.tip-line').evaluateAll(ls => ls.map(l => [l.textContent, l.className]));
    assert.match(lines[0][0], /^5 小时：剩 75%，(?:今天|明天) \d\d:\d\d 恢复$/, '5 hours first');
    assert.match(lines[0][1], /\bok\b/);
    assert.match(lines[1][0], /^本周：剩 8%$/, 'then the week');
    assert.match(lines[1][1], /\blow\b/, 'in the colour of its own ring');
    await shot('11c-rings.png');
    await ring.click();
    // the ring opens 花销, led by the river picture of what is left and where it went (quota-river.js)
    const tank = page.locator('#quota-river .qr-ai[data-ai="claude"]');
    await tank.waitFor();
    assert.match(await tank.locator('.qr-left').textContent(), /^8%$/, 'the window with the least left');
    await tank.hover();
    await page.locator('#quota-river .qr-foot.is-saying .qr-say', { hasText: /^Claude 本周剩 8%/ }).waitFor();
    await shot('11d-river.png');
    const riverSaid = await page.evaluate(() => window.superAgent.askAssistant('额度还够吗？'));
    assert.deepEqual(riverSaid.blocks.map(b => b.type), ['quota']);
    assert.match(riverSaid.reply, /Claude.* 剩 8%/);
    await page.locator('#helper-list .helper').first().waitFor({ state: 'attached' });
    await page.locator('#settings-close').click();

    // 外部 MCP: the actual settings page, IPC and a one-shot local stdio handshake.
    await fromSide(page.locator('#settings-button'));
    await page.locator('.cr-nav [data-to="mcp-step"]').click();
    await page.locator('#mcp-step summary').first().click();
    const probe = `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (id) console.log(JSON.stringify({jsonrpc:'2.0',id,result:method === 'initialize'
        ? {protocolVersion:params.protocolVersion} : {tools:[{name:'read',inputSchema:{type:'object'}}]}}));
    });`;
    await page.fill('#mcp-json', JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: ['-e', probe], env: { FLAG: 'hidden-literal' } } } }));
    await page.click('#mcp-import');
    const toggle = page.locator('#mcp-list input');
    await toggle.waitFor();
    assert.equal(await page.inputValue('#mcp-json'), '');
    assert.equal(await toggle.isChecked(), false);
    await page.locator('#mcp-list').getByText('测试').click();
    await page.locator('#mcp-status', { hasText: '发现 1 个工具' }).waitFor();
    assert.equal(await toggle.isChecked(), false);
    await toggle.click();
    await page.waitForFunction(() => !document.querySelector('#mcp-step[aria-busy]'));
    const mcp = await page.evaluate(() => window.superAgent.externalMcp('status'));
    assert.equal(mcp.servers[0].enabledForCurrentProject, true);
    assert.doesNotMatch(JSON.stringify(mcp), /hidden-literal/);
    await shot('11e-mcp.png');
    await page.locator('#mcp-list').getByText('删除').click();
    await page.locator('#mcp-list').getByText('确认删除').click();
    await toggle.waitFor({ state: 'detached' });
    await page.locator('#settings-close').click();

    // 7. The page has no Node access and cannot open windows or navigate away.
    const locked = await page.evaluate(() => ({
      require: typeof require, process: typeof process, api: Object.keys(window.superAgent).sort(),
      opened: window.open('https://example.com') === null,
    }));
    assert.equal(locked.require, 'undefined');
    assert.equal(locked.process, 'undefined');
    assert.ok(locked.opened);
    assert.deepEqual(locked.api, [
      'academicKeyRemove', 'academicKeySet', 'academicKeyStatus', 'researchMockReview', 'researchDesignUpdate', 'researchPowerCalc', 'researchExportPrereg', 'researchFigureImage',
      'surveyFramingOptions', 'surveyFramingUpdate', 'surveyExportPrisma', 'surveyVerifySource',
      'activateFloor', 'addAttachments', 'addFloors', 'addServer', 'checkServer', 'listServers', 'serverLoad', 'onServersChanged', 'removeServer', 'revokeServer', 'stopServerJob', 'adoptRole', 'aiDoing', 'onAiDoing', 'answerBudget', 'answerDecision', 'answerRecommended', 'appUpdateStatus', 'backstage',
      'applyWork', 'approveOutline', 'askAnswer', 'askReady', 'arenaAdopt', 'arenaStart', 'askAssistant', 'assistantAct', 'assistantPrep', 'attentionSeen',
      'cardAct', 'collaborationView', 'saveCollaboration', 'appendTeam',
      'authorizeModelDrive', 'autoStartOutline', 'cancelPlanner', 'cancelUpdate', 'checkAppUpdate', 'checkMachine', 'checkQuota', 'chooseProject',
      ...(process.platform === 'darwin' ? ['checkEnvironment'] : []),   // the Mac check-up in 设置, takes no argument (preload.js)
      'chooseProviders', 'cleaning', 'clearUpdates', 'closeTerminal', 'continueWork', 'decide', 'decideAll', 'detectProviders', 'diagnosticsStatus',
      'designAdd', 'designAttachments', 'designChoose', 'designImage', 'designList', 'designPin', 'devTools', 'externalMcp',
      'dismissFloorRelay', 'dismissHabit', 'districtName', 'downloadAppUpdate', 'editOutline', 'expertOffice', 'exportDiagnostics', 'exportFlow', 'exportProject', 'exportRole',
      'fastStart', 'fetchModel', 'fieldVerdict', 'floorDocument', 'floorRoom', 'forgetGotcha', 'foundProject', 'githubDeliver',
      'githubFeedback', 'githubMerge', 'githubOpen', 'githubProject', 'githubPublish', 'githubRepos', 'githubReturnFeedback', 'githubTake',
      'githubView', 'dropLane', 'goOnRequest', 'haltRequest', 'ideaCard', 'importFloorMaterial', 'importTeam', 'input', 'isleActed', 'isleDesk', 'isleDeskOn', 'keepRule', 'launchFinished', 'launchSuggestions', 'liftThrottle',
      'listAttachments', 'listFinished', 'listFloors', 'listMachines', 'listProjects', 'listRequests', 'listUpdates', 'liveQuota', 'machinePower',
      'machineReleaseCheck', 'machineSlots', 'moveToFloor', 'onAiNotice', 'onAppUpdate', 'onAsks', 'onArenaChanged', 'onAssistantDoing', 'onBoardChanged', 'onBudgetChanged',
      'onBudgetWarning', 'onCleaningChanged', 'onCoordinatorChanged', 'onCoordinatorDoing', 'onDiagnosticsNotice', 'onDistrictName',
      'onFloorsChanged', 'onIsleAct', 'onLaunchChanged', 'onMemoryLearned', 'onNotifyOpen', 'onOpenHelpers', 'onPatrolChanged', 'onPermitsChanged', 'onPhoneChanged', 'onPhonePaired', 'onPhoneRemote',
      'onPlannerProgress', 'onPreviewChanged', 'onProjectShelf', 'onProvidersBroken', 'onResearchChanged', 'onResearchOutput', 'onTerminalData', 'onTerminalExit',
      'onTerminalProgress', 'onUpdates', 'onWorkClosing', 'onWorkEvent', 'openBrowser', 'openFinished', 'openInEditor', 'openLink', 'openPatrolDisk',
      'openReleasePage', 'openTerminal', 'outlineState', 'papers', 'paperLeft', 'permitsList', 'phoneDevices', 'phoneForget', 'phonePair', 'phoneRemote',
      'phoneRemoteOpen', 'memoryForget', 'memoryPage', 'memoryUndo', 'works', 'workShot', 'workOpen', 'workClose', 'workSay', 'workFolder', 'workPdf', 'workSave', 'workShare', 'workTakeBack', 'workCopy', 'onWorkState', 'onWorkWords', 'modelLeaderboard', 'modelSamples', 'pickModelFolder', 'pointFeedback', 'previewCapture', 'previewLaunch', 'previewStop', 'projectHub', 'publicRoles',
      'rateResearch', 'readFlow', 'readStory', 'redoSynthesis', 'rememberOffer', 'removeAttachment', 'removeFloor', 'removeKey', 'removeMachine', 'removeOldCopy', 'removeProject', 'removeRole', 'renameFloor',
      'reopenFloor', 'reportClientError', 'reportDiff', 'researchAblationStart', 'researchApproveRun', 'researchChoose', 'researchConfirm', 'researchEnd', 'researchEthics', 'researchJoint', 'researchRecord',
      'researchPivot', 'researchRetry', 'researchStart', 'researchStop', 'researchSupply', 'researchTopic', 'researchView', 'resize',
      'resolveFloorReopen', 'restoreProject', 'restoreThrottle', 'retryModule', 'reviewChoice', 'revokeCounterexample', 'revokePermit', 'revokeRule', 'rollbackWork', 'roomPage', 'routeChoice', 'routine',
      'runPlanner', 'saveKey', 'saveMachine', 'saveProjectBrief', 'saveProjectMemory', 'saveProjectPacing', 'saveRole', 'saveStory', 'sendCoordinator',
      'sendModuleMessage', 'setBlindReview', 'setBudget', 'setConnected', 'setCounterexamples', 'setCritics', 'setDeferPerson', 'setDispatchMode', 'setDistrictName', 'setHandsOff',
      'setMachineToken', 'setPlanRole', 'setProfessional', 'setRole', 'setSwarm', 'shareLesson', 'shareModule', 'shareRole', 'onShareNews', 'onTroubleNews', 'onTroubles', 'troubleCancel', 'troubleFix', 'troubleSolved', 'troubleStorage', 'shareAuto', 'onShareAuto',
      'quotaMap', 'publicLibrary', 'publicLesson', 'publicShares', 'pushwardDemo', 'pushwardOn', 'pushwardRemoveKey', 'pushwardSetKey', 'pushwardStatus', 'pushwardTest', 'retryShare', 'startUpdates', 'state', 'status', 'stopAllWork', 'stopCoordinator', 'stopJoint', 'stopLaunch', 'stopWork', 'submitFeedback', 'submitRequest',
      'switchProject', 'syncNotes', 'takeover', 'ticketDecide', 'tryFinished', 'turnOutline', 'tweak', 'unsnoozeRequest', 'viewCode', 'widenRule', 'workState', 'world', 'skillEval'].sort());
    // Memory (left panel, above 设置): the words sent back in this run are there, and one of them is forgotten for good.
    await page.click('#nav-memory');
    await page.waitForSelector('.mem-said li');
    assert.equal(await page.textContent('#page-title'), 'Memory');
    const kept = await page.locator('.mem-said li').count();
    await page.locator('.mem-said li .mem-x').last().click();
    await page.waitForFunction(n => document.querySelectorAll('.mem-said li').length === n - 1, kept);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#memory-page', { state: 'hidden' });
    // Module 1 was sent back once for 保存以后没有任何提示 and then passed: a one-off problem is not learned as a project gotcha
    // (only one that came back in two rounds is).
    assert.equal((await page.evaluate(() => window.superAgent.state())).gotchas.length, 0);
    // The one input box is also the project coordinator: a setting said in a sentence is applied (and shown with × to undo),
    // a question about progress is answered in the coordinator's conversation, and nothing new is written down for either.
    const requestsBefore = (await page.evaluate(() => window.superAgent.listRequests())).length;
    await page.locator('#input').fill('最多同时跑 2 个模块，只在卡住或完工时叫我');
    await page.getByRole('button', { name: '发送' }).click();
    await page.locator('#project-hub .hub-chip', { hasText: '最多同时做 2 个' }).waitFor();
    // Enter sends and Shift+Enter is a new line (2026-12-03, user); while an input method composes, Enter only commits the characters.
    await page.locator('#input').fill('现在进度');
    await page.locator('#input').press('Shift+Enter');
    assert.equal(await page.locator('#input').inputValue(), '现在进度\n', 'Shift+Enter starts a new line');
    await page.locator('#input').evaluate(ta => ta.dispatchEvent(new CompositionEvent('compositionstart')));
    await page.locator('#input').press('Enter');
    assert.notEqual(await page.locator('#input').inputValue(), '', 'Enter while composing does not send');
    await page.locator('#input').evaluate(ta => ta.dispatchEvent(new CompositionEvent('compositionend')));
    await page.locator('#input').fill('现在进度怎么样');
    await page.waitForTimeout(20);
    await page.locator('#input').press('Enter');
    await page.locator('#project-hub .hub-msg.coordinator', { hasText: '眼下有一份大纲等你看。' }).waitFor();
    // (2026-12-03) 「有什么要我处理的？」: what waits in 待你处理 comes back as cards under the words, each with what every option does
    // and the recommended one marked; asked of no AI.
    await page.locator('#input').fill('有什么要我处理的？');
    await page.getByRole('button', { name: '发送' }).click();
    const needsMsg = page.locator('#project-hub .hub-msg.coordinator', { hasText: /件事等你处理|现在没有要你处理的事/ }).last();
    await needsMsg.waitFor();
    const waitingHere = (await page.evaluate(async () => (await window.superAgent.listProjects(true)).district.items))
      .filter(it => it.projectName === '记账小工具').length;
    assert.equal(await needsMsg.locator('.needs-cards .decision-card').count(), Math.min(waitingHere, 8), 'one card per thing that waits');
    for (const c of await needsMsg.locator('.needs-cards .decision-card').all()) {
      assert.equal(await c.locator('.decision-option .consequence').count() > 0, true, 'every option says what it does');
      // (2026-12-11) one line per option; the recommended one says 「推荐」 and why, or the card says it is yours to judge
      assert.equal(await c.locator('.decision-option.recommended .decision-badge', { hasText: '推荐' }).count() + await c.getByText('我不替你推荐').count(), 1);
    }
    // Only for the picture: the hub may redraw while the bubble still unfolds, so scroll in one step instead of waiting for the same element to settle.
    await needsMsg.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
    await shot('9b-needs-cards.png');
    assert.equal((await page.evaluate(() => window.superAgent.listRequests())).length, requestsBefore, 'no request was made of either');
    // A list said in one message comes back as a card of suggestions to tick. A report that redraws the hub keeps what was unticked,
    // and two overlapping clicks never write the same suggestion down twice.
    await page.locator('#input').fill('- 订单页加一个导出按钮\n- 首页加一个最近订单列表');
    await page.getByRole('button', { name: '发送' }).click();
    const setupCard = page.locator('#project-hub .hub-msg').filter({ has: page.locator('.hub-suggest-item') }).first();
    await setupCard.waitFor();
    const setupChoices = setupCard.getByRole('checkbox');
    await setupChoices.nth(1).uncheck();
    const setupMessage = await setupCard.getAttribute('data-id');
    await assert.rejects(page.evaluate(id => window.superAgent.launchSuggestions(id, [null]), setupMessage), /选择有误/);
    const replies = await page.locator('#project-hub .hub-msg.coordinator').count();
    await page.locator('#input').fill('只在卡住或完工时叫我');
    await page.getByRole('button', { name: '发送' }).click();
    await page.locator('#project-hub .hub-msg.coordinator').nth(replies).waitFor();
    assert.equal(await setupChoices.nth(1).isChecked(), false, 'a coordinator update preserves the selection');
    await setupCard.getByRole('button', { name: '一键创建已选任务' }).click();
    // (2026-12-03) a created suggestion leaves the tick list and hangs under the coordinator's words as a thread link
    await setupCard.locator('.thread-list .thread-row', { hasText: '订单页加一个导出按钮' }).waitFor();
    await setupCard.getByRole('button', { name: '一键创建已选任务' }).waitFor();
    assert.equal(await setupChoices.count(), 1, 'only the unchecked suggestion is left to tick');
    assert.equal(await setupChoices.nth(0).isEnabled(), true, 'the unchecked suggestion is still available');
    const overlap = await page.evaluate(id => Promise.all([
      window.superAgent.launchSuggestions(id, [1]), window.superAgent.launchSuggestions(id, [0, 1]),
    ]), setupMessage);
    assert.deepEqual(overlap.map(r => r.created.length).sort(), [0, 1]);
    const hub = await page.evaluate(() => window.superAgent.projectHub());
    assert.equal(new Set(hub.messages.find(m => m.id === setupMessage).suggestions.map(s => s.requestId)).size, 2);
    // the app asks gh who is signed in on its own schedule; that is no model call (it landed in between on CI, 2026-12-22)
    const modelCalls = () => fs.readFileSync(plannerLog, 'utf8').split('\n').filter(l => !l.startsWith('gh argv:')).join('\n');
    // how it goes is answered by the AI: it decides what to say and whether to show the card (2026-12-25)
    const beforeAsking = modelCalls();
    const statusReply = await page.evaluate(() => window.superAgent.sendCoordinator('请问目前项目的进度怎么样？'));
    assert.equal(statusReply.reply.kind, 'answer');
    assert.equal(statusReply.reply.text, '眼下有一份大纲等你看。');
    assert.notEqual(modelCalls(), beforeAsking, 'the AI answers how it goes');
    const beforeStatus = modelCalls();
    // (2026-12-27) every sentence is read by the AI before anything is done with it, a plain new request too
    const send = text => page.evaluate(words => window.superAgent.sendCoordinator(words), text);
    const requestNow = async id => (await page.evaluate(() => window.superAgent.listRequests())).find(r => r.id === id);
    const statusFeature = '另外采集附近气温';
    const featureReply = await send(statusFeature);
    assert.ok(featureReply.created, 'a plain new request is written down');
    assert.notEqual(modelCalls(), beforeStatus, 'once the AI has read it');
    assert.equal((await page.evaluate(() => window.superAgent.listRequests())).filter(r => r.text === statusFeature).length, 1);
    const target = featureReply.created.id;
    means({ '附近温度也用颜色区分': { action: 'route_existing', target_request_id: target, instruction: '附近温度也用颜色区分' } });
    await send('附近温度也用颜色区分');
    assert.match((await requestNow(target)).text, /附近温度也用颜色区分/);
    // what started it: 「刚才」 in a sentence that only says what happened sent it to the newest request with nobody reading it
    means({ '网络刚才断了': { action: 'answer', reply: '网络断过一下，在做的活都还在。' } });
    const untouched = JSON.stringify(await page.evaluate(() => window.superAgent.listRequests().then(rows => rows.map(r => r.id + r.text))));
    assert.equal((await send('网络刚才断了')).reply.text, '网络断过一下，在做的活都还在。');
    assert.equal(JSON.stringify(await page.evaluate(() => window.superAgent.listRequests().then(rows => rows.map(r => r.id + r.text)))), untouched);
    const picked = { request: (await send('导出按周统计')).created.id };
    // (2026-12-24) a question with more said after it is answered: no 「补进还是另起」 card, nothing written down
    const listed = () => page.evaluate(() => window.superAgent.listRequests().then(rows => rows.map(r => r.id + r.text)));
    const beforeAsk = await listed();
    const onlyAnswer = await page.evaluate(() => window.superAgent.sendCoordinator('「导出按周统计」的标题写了什么字？只回答我，不要改计划，也不要新开任务。'));
    assert.equal(onlyAnswer.reply.kind, 'answer', JSON.stringify(onlyAnswer.reply));
    assert.deepEqual(await listed(), beforeAsk);
    // /swarm said with something that belongs to a request: the request the AI finds gets it, and the assistant says so
    means({ '导出也按月统计': { action: 'route_existing', target_request_id: picked.request, instruction: '导出也按月统计' } });
    await send('/swarm 9 导出也按月统计');
    const swarmSaid = (await page.evaluate(() => window.superAgent.projectHub())).messages.filter(m => m.kind === 'swarm').map(m => m.text);
    assert.equal(swarmSaid.length, 1, JSON.stringify(swarmSaid));
    assert.match(swarmSaid[0], /^好，「导出按周统计」分 \d 路同时做.*\/swarm off/);
    assert.match((await requestNow(picked.request)).text, /导出也按月统计/);
    const swarmOff = await page.evaluate(() => window.superAgent.sendCoordinator('/swarm off'));
    assert.match(swarmOff.reply.text, /「导出按周统计」改回一件一件做/);
    // (2026-12-18) said in plain words, no /swarm: several things going and no 路数 said → a card; its button starts it; 「蜂群都停了吧」 stops it
    const heardCard = await page.evaluate(() => window.superAgent.sendCoordinator('分头做吧'));
    const cardChoices = heardCard.reply.action?.choices || [];
    const pickIdx = cardChoices.findIndex(c => c.request === picked.request);
    assert.ok(heardCard.reply.action?.do === 'choose' && pickIdx >= 0, JSON.stringify(heardCard.reply));
    await page.evaluate(([id, i]) => window.superAgent.assistantAct(id, i), [heardCard.reply.id, pickIdx]);
    const heardSaid = (await page.evaluate(() => window.superAgent.projectHub())).messages.filter(m => m.kind === 'swarm').map(m => m.text).at(-1);
    assert.match(heardSaid, /^好，「导出按周统计」分 \d 路同时做.*蜂群停了吧/);
    const heardOff = await page.evaluate(() => window.superAgent.sendCoordinator('蜂群都停了吧'));
    assert.match(heardOff.reply.text, /「导出按周统计」改回一件一件做/);

    // the room is read again all the time while the menu is used: a press is never lost, and an open menu stays open (2026-12-22)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/index.html'));
      globalThis.readAgain = setInterval(() => w.webContents.send('coordinator:changed', {}), 120);
    });
    const word = () => page.evaluate(() => { const n = document.querySelector('#project-hub .hub-view summary'); n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    const menuIs = open => page.waitForFunction(o => document.querySelector('#project-hub .hub-view').open === o, open, { timeout: 3000 });
    for (let i = 0; i < 8; i++) {
      for (const open of [true, false]) {
        await page.mouse.click(...await word(), { delay: 130 });
        await menuIs(open);
        await page.waitForTimeout(140);
        await menuIs(open);
      }
    }
    await app.evaluate(() => clearInterval(globalThis.readAgain));
    await page.locator('#project-hub .hub-view summary').click();
    await page.locator('#project-hub .hub-tab[data-tab="brief"]').click();
    await page.locator('#project-hub .hub-meter', { hasText: /200 行/ }).waitFor();
    await shot('12-project-coordinator.png');
    // (2026-12-11) the room has no 收起 any more: 对话 brings the chat back
    await page.locator('#project-hub .hub-tab[data-tab="chat"]').click();
    // The actual submission route distinguishes a cosmetic change, a hard second task, and a named assignee.
    const lanes = await page.evaluate(async () => {
      const results = [];
      for (const words of ['把标题调大一点', '把标题调大，还要保证并发保存时不会丢账', '请 ChatGPT 把标题调大一点']) {
        results.push((await window.superAgent.submitRequest(words)).lane || 'plan');
      }
      return results;
    });
    assert.deepEqual(lanes, ['fast', 'plan', 'plan']);
    // UI-2: one-step create project via 项目 + -> native <dialog>, top-bar project breadcrumb switch, and reload auto-entering last project.
    if (!(await page.locator('#projects-choose').isVisible())) await page.locator('#left-toggle').click();
    await page.locator('#projects-choose').click();
    await page.locator('#project-new-dialog[open]').waitFor();
    await page.locator('#proj-create-name').fill('吃药打卡');
    await page.locator('#proj-create-core').fill('让我家老人每天拍一张药盒照片，忘了吃药能提醒子女');
    await shot('9f-create-dialog.png');
    await page.locator('#proj-create-submit').click();
    await page.locator('#project-new-dialog[open]').waitFor({ state: 'hidden' });
    await page.locator('#crumb-project', { hasText: '吃药打卡' }).waitFor();
    const founded = (await page.evaluate(() => window.superAgent.state())).project.folder;
    assert.match(founded, /[\\/]Super Agent 项目[\\/]吃药打卡$/);
    assert.ok(fs.statSync(founded).isDirectory());
    await page.locator('.project-row.on', { hasText: '吃药打卡' }).waitFor({ state: 'attached' });
    // Top-bar project breadcrumb dropdown switches directly between projects.
    await page.locator('#crumb-project').click();
    await page.locator('#crumb-project-menu:not([hidden])').waitFor();
    await page.locator('#crumb-project-menu [role="menuitem"]', { hasText: '记账小工具' }).click();
    await page.locator('#crumb-project', { hasText: '记账小工具' }).waitFor();
    await page.locator('#crumb-project').click();
    await page.locator('#crumb-project-menu [role="menuitem"]', { hasText: '吃药打卡' }).click();
    await page.locator('#crumb-project', { hasText: '吃药打卡' }).waitFor();
    // Reloading the desktop window lands directly on the last active project (never a district home).
    await page.reload();
    await page.locator('#crumb-project', { hasText: '吃药打卡' }).waitFor();
    await page.locator('#home').waitFor({ state: 'hidden' });
    await settled();
    // No call returns a key: the full state the page can see carries none.
    assert.ok(!JSON.stringify(await page.evaluate(() => window.superAgent.state())).includes('sk-e2e'));
    await page.evaluate(() => { location.href = 'https://example.com'; });
    const url = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/index.html')).webContents.executeJavaScript('location.href'));
    assert.ok(url.startsWith('file://') && url.endsWith('/renderer/index.html'), url);
    // After "我已登录好了" the terminal is gone from the screen.
    assert.equal(await page.locator('#terminal-box').isVisible(), false);
    if (motion) await motion.dump(page, process.env.SUPER_AGENT_E2E_MOTION);
  } catch (error) {
    // Say what failed first: on macOS a window stuck behind a native dialog can leave the calls below waiting for good, and the CI
    // job then only shows that it was cancelled.
    console.error(error);
    const page = app.windows()[0];
    const bounded = (work, fallback) => Promise.race([work.catch(() => fallback), new Promise(resolve => setTimeout(resolve, 10000, fallback))]);
    if (shots && page) await bounded(page.screenshot({ path: path.join(shots, 'failure.png') }), null);
    console.error('console:', consoleLines.join('\n'));
    if (page) console.error('page text:', await bounded(page.evaluate(() => document.body.innerText), '(no answer from the page)'));
    console.error('pages:', app.windows().map(w => w.url()));
    const windows = await bounded(app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ title: w.getTitle(),
      url: w.webContents.getURL(), visible: w.isVisible(), loading: w.webContents.isLoading(), crashed: w.webContents.isCrashed() }))), '(no answer from the main process)');
    console.error('windows:', windows);
    console.error('early dialogs:', await bounded(app.evaluate(() => globalThis.__early), null));
    console.error('main process output:\n' + mainOutput);
    try { console.error('AI programs, last calls:\n' + fs.readFileSync(plannerLog, 'utf8').slice(-6000)); } catch {}
    try { console.error('failed AI runs:', JSON.stringify(JSON.parse(fs.readFileSync(path.join(userData, 'usage.json'), 'utf8')).filter(r => !r.ok).slice(-5), null, 1).slice(0, 8000)); } catch {}
    try { const logs = path.join(userData, 'logs'); for (const f of fs.readdirSync(logs)) console.error('log ' + f + ':\n' + fs.readFileSync(path.join(logs, f), 'utf8').slice(-4000)); } catch {}
    // A main process that no longer answers: what its main thread is doing (macOS `sample`), so the CI log says where it is stuck.
    if (process.platform === 'darwin' && typeof windows === 'string') {
      try {
        const out = execFileSync('/usr/bin/sample', [String(app.process().pid), '1', '-mayDie'], { timeout: 120000, maxBuffer: 64 << 20 }).toString();
        console.error('main thread:\n' + out.split('\n').filter(l => !/^\s*$/.test(l)).slice(0, 220).join('\n'));
      } catch (e) { console.error('sample failed:', e.message, String(e.stdout || '').slice(0, 20000)); }
    }
    await bounded(app.close(), null);
    try { app.process().kill('SIGKILL'); } catch {}
    process.exit(1);
  } finally {
    await app.close();
  }

  // 8. What was stored: the request (pending in the server inbox: nothing was claimed there), the outline versions and approval, the
  // work ledger, the settings; no control document; in the project folder only what the user put there.
  const data = path.join(userData, 'data');
  assert.deepEqual(fs.readdirSync(data).sort(), ['command-inbox.sqlite', 'outlines.sqlite', 'work.sqlite']);   // no control document
  const worked = execFileSync('python3', ['-c', `import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);
print(json.dumps([d.execute("SELECT group_concat(state) FROM work_modules").fetchone()[0], d.execute("SELECT count(*) FROM work_grants").fetchone()[0],
  d.execute("SELECT applied_files IS NOT NULL FROM work_plans").fetchone()[0], d.execute("SELECT count(*) FROM work_checks WHERE decided_by='user'").fetchone()[0]]))`,
    path.join(data, 'work.sqlite')]).toString();
  assert.deepEqual(JSON.parse(worked), ['done,done,done', 2, 1, 2]);   // two grants: the work, then the one-sentence change
  const outlines = execFileSync('python3', ['-c', `import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);
print(json.dumps([d.execute("SELECT count(*) FROM outline_versions").fetchone()[0], d.execute("SELECT version FROM outline_approvals").fetchall()]))`,
    path.join(data, 'outlines.sqlite')]).toString();
  assert.deepEqual(JSON.parse(outlines), [12, [[11]]]);   // the substitute delivered the second request's first outline; only the original was approved
  const rows = execFileSync('python3', ['-c', `import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);
print(json.dumps(d.execute("SELECT state,count(*) FROM command_intents GROUP BY state").fetchall()))`,
    path.join(data, 'command-inbox.sqlite')]).toString();
  assert.deepEqual(JSON.parse(rows), [['pending', 9]]);   // the six conversation requests plus three dispatch route fixtures
  const settings = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  assert.match(settings.project, /[\\/]Super Agent 项目[\\/]吃药打卡$/);   // the project made from the seed is open
  assert.ok(settings.projects.includes(project));
  assert.deepEqual(settings.connected, { claude: true, codex: true });
  assert.deepEqual(settings.available, ['claude', 'codex', 'antigravity', 'deepseek']);
  assert.deepEqual(settings.roles, { plan: 'claude', write: 'claude', review: 'codex', ui: 'claude', research:{provider:'codex',model:'gpt-6.3-astra'} });   // Claude writes (2026-12-19 order); Antigravity is not installed here, so planning and screens pass it over
  const keysFile = path.join(userData, 'keys.json');
  if (keyStored) assert.ok(!fs.readFileSync(keysFile, 'utf8').includes('sk-e2e'), 'the key is stored encrypted only');
  else assert.equal(fs.existsSync(keysFile), false);
  assert.deepEqual(listFiles(project).filter(f => !f.startsWith("打开")), ["index.html", 'modules/excel-export/index.txt', 'modules/ledger-entry/config.js', 'modules/ledger-entry/index.txt',
      'modules/monthly-total/index.txt'], 'each module in its own folder');
  assert.equal(settings.models, undefined);
  const runs = JSON.parse(fs.readFileSync(path.join(userData, 'usage.json'), 'utf8'));
  assert.deepEqual([...new Set(runs.map(r => r.provider + ':' + r.mode))].sort(),
    // claude:text: the coordinator's answer from Codex could not be read, so Claude answered the same message (replyWithRelay)
    ['claude:plan', 'claude:text', 'claude:write', 'codex:plan', 'codex:review', 'codex:text', 'codex:write'], 'every AI run is counted, including short text judgments');
  for (const run of runs) {
    // a failed run also keeps what the program itself said (planner.rawDetail)
    assert.deepEqual(Object.keys(run).filter(k => !(k === 'detail' && run.ok === false && typeof run.detail === 'string') && k !== 'effort' && k !== 'request').sort(),   // effort: only when one was asked for (#133); request: the id a run belongs to (Usage.forRequest)
      ['at', 'kind', 'mode', 'model', 'ms', 'ok', 'promptChars', 'provider']);
    assert.ok(Number.isSafeInteger(run.promptChars) && run.promptChars >= 0);
    assert.ok(typeof run.kind === 'string' && run.kind.length > 0 && run.kind.length <= 40);
  }
  const kept = fs.readdirSync(path.join(userData, 'modules')).map(n => JSON.parse(fs.readFileSync(path.join(userData, 'modules', n), 'utf8')));
  assert.deepEqual(kept.map(r => r.meta.module).sort(), [0, 1, 2], 'every accepted module is in the user\'s own library');
  assert.equal(kept.filter(r => r.meta.shared).length, 1);
  const dispatched = execFileSync('python3', ['-c', `import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);
print(json.dumps(d.execute("SELECT write_model, review_model FROM work_modules ORDER BY idx").fetchall()))`, path.join(data, 'work.sqlite')]).toString();
  assert.deepEqual(JSON.parse(dispatched), [['sonnet', 'gpt-6.2-sol'], ['opus', 'gpt-6.2-sol'], ['opus', 'gpt-6.2-sol']]);
  assert.ok(!JSON.stringify(settings).match(/token|secret|sk-/i));
  fs.rmSync(work, { recursive: true, force: true });
  console.log('e2e: ok');
}

main().catch(error => { console.error(error); process.exit(1); });
