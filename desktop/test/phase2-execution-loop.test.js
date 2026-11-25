'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const contextRules = require('../src/context-rules');
const { ContextVault, VaultError, VAULT_DIR } = require('../src/context-vault');
const riskClassifier = require('../src/risk-classifier');
const researchPass = require('../src/research-pass');
const { Workspace, parseWorktreeInclude } = require('../src/workspace');
const launch = require('../src/launch');
const preflight = require('../src/preflight');
const { Worker } = require('../src/worker');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sa-p2-'));
}

test('context-rules separates Repo Facts (CLAUDE.md), matches path-scoped .claude/rules/*.md globs, and composes 3 layers', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Repo Facts\nUse strict ESM and zero runtime dependencies.\n');
  fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'rules', 'frontend.md'), [
    '---',
    'paths:',
    '  - "modules/ui/**"',
    '  - "**/*.css"',
    '---',
    '按钮文字不少于 14px，支持键盘聚焦。',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, '.claude', 'rules', 'backend.md'), [
    '---',
    'paths: ["modules/api/**"]',
    '---',
    '所有接口返回 JSON 错误码。',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, '.claude', 'rules', 'global.md'), '始终写中文注释。');

  const facts = contextRules.readRepoFacts(dir);
  assert.equal(facts.source, 'CLAUDE.md');
  assert.ok(facts.text.includes('ESM'));

  const rules = contextRules.readPathRules(dir);
  assert.equal(rules.length, 3);

  const uiMatched = contextRules.matchPathRules(rules, ['modules/ui']);
  assert.deepEqual(uiMatched.map(r => r.name).sort(), ['frontend', 'global']);

  const apiMatched = contextRules.matchPathRules(rules, ['modules/api/orders.js']);
  assert.deepEqual(apiMatched.map(r => r.name).sort(), ['backend', 'global']);

  const block = contextRules.composeLayeredContext({
    repoFacts: facts,
    matchedRules: uiMatched,
    projectBrief: '项目目标：首屏秒开',
    gotchas: ['别漏掉空状态提示'],
  });
  assert.ok(block.includes('层 1 · 仓库代码事实'));
  assert.ok(block.includes('层 2 · 当前目录按需加载规则'));
  assert.ok(block.includes('按钮文字不少于 14px'));
  assert.ok(!block.includes('JSON 错误码'), 'unmatched backend rule must not waste tokens');
  assert.ok(block.includes('层 3 · 本项目简报与决策记忆'));
  assert.ok(block.includes('别漏掉空状态提示'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('ContextVault persists shared project docs/images, stages pinned items read-only, and records delivery artifacts', () => {
  const dir = tmpDir();
  const vault = new ContextVault(path.join(dir, 'vault'));
  const proj = '/tmp/vault-proj';
  const sandbox = path.join(dir, 'sandbox');
  fs.mkdirSync(sandbox);

  // Add doc + PNG image
  const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
  vault.addUpload(proj, { name: 'api-spec.md', text: 'GET /health -> 200 OK', note: '核心接口约定', pinned: true });
  vault.addUpload(proj, { name: 'mock.png', dataUrl: png1x1, pinned: false });

  const listed = vault.list(proj);
  assert.equal(listed.uploads.length, 2);

  // Only pinned items are staged read-only into .super-agent-context/
  const promptAdd = vault.stageInto(proj, sandbox);
  assert.ok(promptAdd.includes('api-spec.md'));
  assert.ok(!promptAdd.includes('mock.png'));
  assert.ok(fs.existsSync(path.join(sandbox, VAULT_DIR, '01-api-spec.md')));

  // Toggle pin and re-stage
  const imgItem = listed.uploads.find(u => u.kind === 'image');
  vault.togglePin(proj, imgItem.id, true);
  const promptAdd2 = vault.stageInto(proj, sandbox);
  assert.ok(promptAdd2.includes('mock.png'));

  // Record agent artifact
  const art = vault.recordArtifact(proj, { title: '交付报告', summary: '共交付 3 个文件', kind: 'delivery' });
  assert.ok(art && art.id.startsWith('art-'));
  assert.equal(vault.list(proj).artifacts.length, 1);

  // Reject invalid upload
  assert.throws(() => vault.addUpload(proj, { name: 'bad.bin', text: '' }), VaultError);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('workspace .worktreeinclude copies local files safely (no symlink, excluded from git) and guards sensitive .env files', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  const workRoot = path.join(dir, 'work');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'index.js'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(project, 'local.config.json'), '{"port":3000}\n');
  fs.writeFileSync(path.join(project, '.env.local'), 'API_SECRET=topsecret\n');
  fs.writeFileSync(path.join(project, '.worktreeinclude'), '# local runtime files\nlocal.config.json\n.env.local\n');

  assert.deepEqual(parseWorktreeInclude(project), ['local.config.json', '.env.local']);

  const ws = Workspace.for(workRoot, 'req-inc-1');
  await ws.create(project);
  const lane = await ws.lane(0);
  // Remove local files from lane first to simulate gitignored local-only files not in tracked commit
  fs.rmSync(path.join(lane, 'local.config.json'), { force: true });
  fs.rmSync(path.join(lane, '.env.local'), { force: true });

  // Without sensitive approval: copies local.config.json, skips .env.local!
  const res1 = ws.syncLocalIncludes(project, lane, { allowSensitive: [] });
  assert.deepEqual(res1.copied, ['local.config.json']);
  assert.deepEqual(res1.skippedSensitive, ['.env.local']);
  assert.equal(fs.lstatSync(path.join(lane, 'local.config.json')).isSymbolicLink(), false, 'must be a copy, never a symlink');
  assert.equal(fs.existsSync(path.join(lane, '.env.local')), false);

  // With explicit sensitive approval: copies .env.local AND excludes it from git
  const res2 = ws.syncLocalIncludes(project, lane, { allowSensitive: ['.env.local'] });
  assert.deepEqual(res2.copied, ['.env.local']);
  assert.deepEqual(res2.skippedSensitive, []);
  const excludeText = fs.readFileSync(path.join(ws.gitDir, 'info', 'exclude'), 'utf8');
  assert.ok(excludeText.includes('/.env.local'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('risk-classifier classifies safe, caution, and redline deliveries accurately without weakening permits redlines', () => {
  const safe = riskClassifier.classifyDelivery([
    { status: 'A', path: 'modules/ui/card.js' },
    { status: 'M', path: 'index.html' },
  ]);
  assert.equal(safe.level, 'safe');
  assert.equal(safe.permitCategory, 'apply');

  const caution = riskClassifier.classifyDelivery([
    { status: 'M', path: 'package.json' },
  ]);
  assert.equal(caution.level, 'caution');
  assert.equal(caution.permitCategory, 'apply');

  const redDelete = riskClassifier.classifyDelivery([
    { status: 'D', path: 'old.js' },
  ]);
  assert.equal(redDelete.level, 'redline');
  assert.equal(redDelete.permitCategory, 'delete');

  const redSecret = riskClassifier.classifyDelivery([
    { status: 'M', path: '.env.production' },
  ]);
  assert.equal(redSecret.level, 'redline');
  assert.equal(redSecret.permitCategory, 'secrets');

  const redCi = riskClassifier.classifyDelivery([
    { status: 'M', path: '.github/workflows/deploy.yml' },
  ]);
  assert.equal(redCi.level, 'redline');
  assert.equal(redCi.permitCategory, 'irreversible');
});

test('launch.readLaunchRecipe parses whitelisted .claude/launch.json recipes and refuses unsafe escapes', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' } }));
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'launch.json'), JSON.stringify({
    configurations: [{ name: 'Web App', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 4173, healthPath: '/health' }],
  }));

  const detected = launch.detect(dir, []);
  assert.equal(detected.kind, 'node');
  assert.equal(detected.script, 'dev');
  assert.equal(detected.recipe.port, 4173);
  assert.equal(detected.recipe.healthPath, '/health');

  // Unsafe script name or traversal is refused (returns null from readLaunchRecipe)
  fs.writeFileSync(path.join(dir, '.claude', 'launch.json'), JSON.stringify({
    configurations: [{ name: 'Bad', runtimeExecutable: 'python3', runtimeArgs: ['../../etc/passwd.py'], port: 4173 }],
  }));
  assert.equal(launch.readLaunchRecipe(dir), null);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('preflight enforces .super-agent/gates.json block vs warn hard gates cleanly', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.super-agent'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.super-agent', 'gates.json'), JSON.stringify({
    forbid_patterns: [
      { pattern: 'TODO_BROKEN', message: '不允许提交未完成的 TODO_BROKEN 占位符', severity: 'block', glob: '**/*.js' },
      { pattern: 'console\\.debug', message: '建议移除 debug 日志', severity: 'warn', glob: '**/*.js' },
    ],
    require_files: [
      { path: 'README.md', message: '项目必须包含 README.md', severity: 'block' },
    ],
  }));
  fs.writeFileSync(path.join(dir, 'app.js'), 'const x = "TODO_BROKEN"; console.debug(x);\n');

  const failRes = await preflight.run({ cwd: dir, files: ['app.js'], runTests: false });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.problems.some(p => p.includes('TODO_BROKEN')));
  assert.ok(failRes.problems.some(p => p.includes('README.md')));
  assert.ok(failRes.evidence.some(e => e.includes('建议移除 debug 日志')));

  // Fix block violations; warn remains non-blocking evidence
  fs.writeFileSync(path.join(dir, 'README.md'), '# OK\n');
  fs.writeFileSync(path.join(dir, 'app.js'), 'const x = "done"; console.debug(x);\n');
  const passRes = await preflight.run({ cwd: dir, files: ['app.js'], runTests: false });
  assert.equal(passRes.ok, true);
  assert.ok(passRes.evidence.some(e => e.includes('建议移除 debug 日志')));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('research-pass triggers only on >= 25 files round 1 and hard-caps parsed brief to 1500 chars', () => {
  assert.equal(researchPass.shouldRunResearch({ projectFileCount: 5, round: 1 }), false);
  assert.equal(researchPass.shouldRunResearch({ projectFileCount: 30, round: 2 }), false);
  assert.equal(researchPass.shouldRunResearch({ projectFileCount: 30, round: 1 }), true);

  const huge = 'noise\n<<<RESEARCH_BRIEF\n' + '要'.repeat(2500) + '\nRESEARCH_BRIEF>>>\ntrail';
  const parsed = researchPass.parseResearchBrief(huge);
  assert.equal(parsed.length, researchPass.MAX_RESEARCH_BRIEF_CHARS);
});

test('Worker executes isolated researchPass on round 1 and escalates identical repeated gate failures after 2 rounds (#21, #25)', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  const workRoot = path.join(dir, 'work');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'main.js'), 'module.exports = 1;\n');

  let researchCalls = 0;
  let seenPrompts = [];
  let reportedGateProblems = [];
  let round = 1;
  let inFlight = false;

  const worker = new Worker({
    workRoot,
    secretOf: () => null,
    researchPass: async ({ snapshotDir }) => {
      researchCalls += 1;
      assert.ok(fs.existsSync(path.join(snapshotDir, 'main.js')));
      return '关键约定：main.js 导出数字常量。';
    },
    preflight: async () => ({ ok: false, problems: ['自动测试失败：expected 2 got 1'], evidence: [], summary: '' }),
    call: async (method, params) => {
      if (method === 'work.abandon') return { abandoned: 0 };
      if (method === 'work.next') {
        if (inFlight) return { action: 'wait_person' };   // real ledger waits while running.size > 0
        if (round === 1) {
          inFlight = true;
          return { action: 'write', step: 1, module: 0, name: '核心模块', round: 1, provider: 'claude', model: 'sonnet', prompt: '写核心模块', reuse: [] };
        }
        if (round === 2) {
          inFlight = true;
          return { action: 'write', step: 2, module: 0, name: '核心模块', round: 2, provider: 'claude', model: 'sonnet', prompt: '修核心模块', reuse: [] };
        }
        return { action: 'finished' };
      }
      if (method === 'work.finish') {
        inFlight = false;
        round += 1;
        if (params.gate_problems) reportedGateProblems.push(params.gate_problems);
        return { outcome: 'changes' };
      }
      return {};
    },
    run: async (_provider, prompt, opts) => {
      seenPrompts.push(prompt);
      fs.writeFileSync(path.join(opts.cwd, 'main.js'), 'module.exports = ' + seenPrompts.length + ';\n');
      return { output: 'ok', tail: 'ok' };
    },
  });

  await worker.begin(project, 'req-p2-loop');
  assert.equal(researchCalls, 1, 'researchPass runs only on round 1');
  assert.ok(seenPrompts[0].includes('只读隔离调研简报'));
  assert.ok(!seenPrompts[1].includes('只读隔离调研简报'));
  assert.equal(reportedGateProblems.length, 2);
  assert.equal(reportedGateProblems[0].length, 1);
  assert.ok(reportedGateProblems[1].some(p => p.includes('相同体检报错已连续出现 2 轮')), 'round 2 same-fingerprint error escalates cleanly');

  fs.rmSync(dir, { recursive: true, force: true });
});
