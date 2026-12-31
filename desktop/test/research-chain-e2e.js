'use strict';
const confirmSample = require('./fixtures/confirm-sample');
// Six research stages and one revision in the real Electron window. Only the model
// executables and public paper-library HTTP boundary are fixtures. No product
// state is fabricated: ledgers, approvals, experiment processes, evidence checks,
// handoffs, panel review and republishing are the normal application paths.
// Linux: xvfb-run -a node test/research-chain-e2e.js
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { performance } = require('node:perf_hooks');
const { SOURCE } = require('./fixtures/research-chain/answers');
const DESKTOP = path.resolve(__dirname, '..'),
  FIXTURES = path.join(__dirname, 'fixtures/research-chain');
const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
const SEATS = [
  '统计与方法学审稿人',
  '领域审稿人',
  '可复现性审稿人',
  '因果推断审稿人',
  '伦理与合规审稿人',
  '学术语言与写作审稿人',
];
const budget = 280_000;
async function main() {
  const started = performance.now(),
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-chain-'));
  const fakeHome = path.join(work, 'home'),
    bin = path.join(work, 'bin'),
    userData = path.join(work, 'user-data'),
    log = path.join(work, 'ai-calls.jsonl');
  for (const dir of [fakeHome, bin, userData]) fs.mkdirSync(dir);
  const projects = ['六环合成课题', '换角度支线', '线下采集支线'].map((name) => path.join(work, name));
  for (const folder of projects) {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, '制动周报.md'), SOURCE + '\n');
    fs.writeFileSync(path.join(folder, 'rewards.py'), 'BRAKE = 1.0\n');
    for (const name of ['train.py', 'evaluate.py']) fs.copyFileSync(path.join(FIXTURES, name), path.join(folder, name));
  }
  for (const name of ['claude', 'codex'])
    fs.writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\nSIM_SCENARIO=research-chain SIM_BIN=${quote(bin)} SIM_LOG=${quote(log)} exec ${quote(process.execPath)} ${quote(path.join(__dirname, 'fake-ai.js'))} ${name} "$@"\n`,
      { mode: 0o755 },
    );
  fs.writeFileSync(path.join(fakeHome, '.profile'), `export PATH=${quote(bin)}:"$PATH"\n`);
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({
      project: projects[0],
      projects,
      available: ['claude', 'codex'],
      connected: { claude: true, codex: true },
      scholarSearch: false,
      surveyEngine: 'papers',
      surveyDepthSaid: 'quick',
      roles: {
        plan: 'claude',
        research: { provider: 'claude', model: 'opus' },
        runner: { provider: 'claude', model: 'sonnet' },
      },
    }),
  );
  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', DESKTOP],
    cwd: DESKTOP,
    env: {
      PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter),
      HOME: fakeHome,
      SHELL: '/bin/sh',
      LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true',
      SUPER_AGENT_USER_DATA: userData,
      SUPER_AGENT_OFFLINE: '1',
      SUPER_AGENT_RESEARCH_POLL_MS: '25',
      DISPLAY: process.env.DISPLAY || '',
      XAUTHORITY: process.env.XAUTHORITY || '',
    },
  });
  const errors = [],
    observations = [];
  let phase = '启动',
    page;
  const timer = setTimeout(() => {
    console.error('科研六环总时限已到：' + phase);
    require('./close-app')(app);
  }, budget);
  const enter = (label) => {
    phase = label;
    console.log('[科研六环] ' + label);
  };
  async function state(read, id, predicate, limit = 45_000) {
    const deadline = performance.now() + limit;
    let value;
    do {
      value = await page.evaluate(read, id);
      observations.push({
        phase,
        status: value?.status,
        step: value?.step,
        round: value?.rounds?.at(-1)?.step,
        chapter: value?.paper?.index,
        ask: value?.ask,
        error: value?.error,
      });
      if (observations.length > 12) observations.shift();
      if (value && predicate(value)) return value;
      if (await confirmSample(page, id, value)) continue;
      if (value?.status === 'waiting' && value?.error) throw Error(phase + '：' + value.error);
      await new Promise((resolve) => setTimeout(resolve, 75));
    } while (performance.now() < deadline);
    throw Error(phase + '未到预期状态：' + JSON.stringify(value).slice(0, 5000));
  }
  try {
    await app.evaluate(({ net }, desktop) => {
      // Unknown remote reads are answered locally and recorded. No outgoing fetch.
      globalThis.chainNetwork = [];
      const answer = async (url) => {
        const address = String(url);
        globalThis.chainNetwork.push(address);
        if (address.startsWith('https://api.openalex.org/'))
          return new Response(
            JSON.stringify({
              results: [1, 2, 3].map((n) => ({
                display_name: 'Synthetic robot braking ' + n,
                publication_year: 2025,
                cited_by_count: 4,
                doi: 'https://doi.org/10.5555/synthetic-brake.' + n,
                abstract_inverted_index: {
                  Fixed: [0],
                  initial: [1],
                  speed: [2],
                  permits: [3],
                  comparison: [4],
                  of: [5],
                  synthetic: [6],
                  robot: [7],
                  braking: [8],
                },
                authorships: [],
                primary_location: {
                  source: { display_name: 'Synthetic fixtures' },
                },
              })),
            }),
            { status: 200 },
          );
        return new Response('{}', { status: 200 });
      };
      net.fetch = answer;
      globalThis.fetch = answer;
      delete process.env.SUPER_AGENT_OFFLINE;
      // Terminate one real, local process group immediately after start. All
      // subsequent status polls and the single recovery run use Machines itself.
      const load = process.getBuiltinModule('node:module').createRequire(desktop + '/package.json');
      const { Machines } = load(desktop + '/src/machine');
      const original = Machines.prototype.start;
      globalThis.chainKilled = [];
      Machines.prototype.start = async function (machine, options) {
        const killFirst = !globalThis.chainKilled.length && machine.kind === 'local';
        // The injected process waits for a signal, so a fast CPU cannot finish
        // the synthetic job before it disappears. Only this first attempt is
        // changed; recovery executes the approved train/evaluate commands.
        const launch = killFirst
          ? {
              ...options,
              commands: options.commands.map((command, index) =>
                index === 0 ? { ...command, command: 'python3 -c "import signal; signal.pause()"' } : command,
              ),
            }
          : options;
        const job = await original.call(this, machine, launch);
        if (killFirst) {
          process.kill(-job.pid, 'SIGKILL');
          globalThis.chainKilled.push(job.token);
        }
        return job;
      };
    }, DESKTOP);
    page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1120, height: 860 });
    await page.locator('#projects-list').waitFor({ state: 'attached' });
    async function topic(index, extra = '') {
      const item = page.locator('#projects-list').getByText(path.basename(projects[index]), { exact: true });
      await item.waitFor({ state: 'attached' });
      if ((await page.locator('#left-toggle').getAttribute('aria-expanded')) !== 'true')
        await page.locator('#left-toggle').click();
      await item.click();
      const plan = await page.evaluate(
        (goal) => window.superAgent.researchTopic('preview', { goal }),
        extra + ' 比较机器人制动的合成记录，并写成论文',
      );
      assert.equal((await page.evaluate(() => window.superAgent.listRequests())).length, 0, 'preview has no work');
      await page.evaluate(
        (plan) =>
          window.superAgent.researchTopic('confirm', {
            ...plan,
            paper: { format: 'markdown', chapters: ['方法', '实验', '讨论'] },
          }),
        plan,
      );
      return (await page.evaluate(() => window.superAgent.listFloors())).floors;
    }
    enter('① 潜力判断与独立复核');
    const floors = await topic(0);
    assert.deepEqual(
      floors.map((f) => f.template),
      ['survey', 'research', 'writing'],
    );
    const [survey, lab, writing] = floors;
    const surveyState = await state(
      (id) => window.superAgent.floorDocument(id),
      survey.seed,
      (v) => v.status === 'done',
    );
    assert.equal(surveyState.field.verdict, 'worth');
    assert.equal(surveyState.field.critic.agree, true);
    assert.notEqual(surveyState.field.by, surveyState.field.critic.by);
    assert.equal(surveyState.field.answer, undefined, 'worth continues without a choice');
    enter('② 检索计划、读原文与综合落盘');
    assert.equal(surveyState.field.read, 3);
    assert.equal(surveyState.field.status, 'done');
    assert.ok(surveyState.field.file);
    assert.match(fs.readFileSync(surveyState.field.file, 'utf8'), /固定初速度/);
    const calls = () =>
      fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    assert.ok(calls().some((c) => c.marker === 'SURVEY_PLAN_JSON' && c.ok));
    const batches = JSON.stringify(surveyState.prismaSearch);
    assert.match(batches, /robot braking/);
    assert.ok(!JSON.stringify(surveyState.field).includes('"fallback":true'));
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(userData, 'documents', survey.seed + '.json'), 'utf8')).draft.chosen,
      '控制初速度',
    );
    enter('③ 路线图等待用户开跑');
    const ready = await state(
      (id) => window.superAgent.researchView(id),
      lab.seed,
      (v) => v.ask?.kind === 'roadmap' && !v.running,
    );
    assert.equal(ready.confirmed, false);
    assert.equal(ready.rounds.length, 0);
    assert.equal((await app.evaluate(() => globalThis.chainKilled)).length, 0, 'no process starts before approval');
    assert.equal(ready.designAudit.mockReview.status, 'completed');
    assert.equal(ready.roadmap.ethicsScreen.by, 'ai');
    assert.equal(ready.roadmap.compliance.involvesHuman, false);
    assert.equal(ready.designAudit.power.status, 'skipped');
    assert.equal(ready.designAudit.power.source, 'ai');
    assert.notEqual(ready.mockReviews.at(-1).by, ready.roadmap.by);
    await page.locator('#attention-button').click();
    await page.locator('#attention-list .attention-item').filter({ hasText: '路线图' }).first().click();
    // the capsule asks it with the goal in sight; the page is its second way (2026-12-25)
    await page.locator('#isle-ask .isle-opt.rec', { hasText: '按这份路线开始' }).waitFor();
    await page.waitForFunction(() => !document.getElementById('isle-ask').getAnimations().length);   // pressed once the card stands
    await page.locator('#isle-ask .isle-opt', { hasText: '先看路线图' }).click();
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor();
    await page.locator('.rs-ask .material-supply textarea').fill('加一台训练机');
    await page.locator('.rs-ask .material-supply button', { hasText: '发送' }).click();
    await page.locator('.machine-form input[name=name]').fill('这台电脑');
    await page.locator('.machine-form select[name=kind]').selectOption('local');
    await page.locator('.machine-form button[type=submit]').click();
    await page.locator('.rs-machine.on', { hasText: '这台电脑' }).waitFor();
    await page.locator('.rs-ask button.primary', { hasText: '开跑' }).click();
    enter('④ 三种子、两种方法与进程丢失后重跑');
    const research = await state(
      (id) => window.superAgent.researchView(id),
      lab.seed,
      (v) => v.status === 'done',
      60_000,
    );
    assert.equal(research.confirmed, true);
    assert.ok(research.designAudit.preregistration.auto);
    assert.equal(research.rounds.length, 2);
    for (const round of research.rounds) {
      assert.deepEqual(
        round.data.seedRuns.map((x) => x.seed),
        [11, 22, 33],
      );
      assert.equal(round.statistics.n, 3);
    }
    assert.equal(research.rounds[0].lostRuns, 1);
    assert.equal(research.rounds[0].trace.attempts.length, 2);
    assert.equal((await app.evaluate(() => globalThis.chainKilled)).length, 1);
    const comparison = research.rounds[1].baselineComparison.brake_distance;
    assert.ok(comparison.ok);
    assert.deepEqual([comparison.nBaseline, comparison.nTreatment], [3, 3]);
    assert.equal(comparison.delta, -0.45);
    assert.ok(comparison.ci95[1] < 0, 'the interval excludes no improvement');
    assert.deepEqual(
      research.rounds[1].statistics.perSeed.map((run) => run.value),
      [0.44, 0.45, 0.46],
    );
    assert.equal(research.rounds[1].data.metrics.brake_distance, 0.45);
    assert.equal(
      fs.readFileSync(path.join(projects[0], 'rewards.py'), 'utf8'),
      'BRAKE = 1.0\n',
      'user files unchanged',
    );
    enter('⑤ 分章起草、复核与证据门禁');
    const paper = await state(
      (id) => window.superAgent.floorDocument(id),
      writing.seed,
      (v) => v.status === 'done',
      60_000,
    );
    assert.equal(paper.paper.sections.length, 3);
    for (const c of paper.paper.sections) {
      assert.notEqual(c.author, c.reviewer);
      assert.ok(c.author && c.reviewer);
      assert.equal(c.sourceChecks.length, [...c.body.matchAll(/\[\[S\d+\]\]/g)].length);
      assert.ok(c.proofIdentity);
      assert.equal(c.proof.decision, 'ALLOW');
      assert.equal(c.reviewPass, true);
      assert.ok(c.advice.length, 'expert checks reached the chapter');
      assert.deepEqual(c.expertProblems, []);
    }
    assert.equal(
      paper.paper.sections.find((c) => c.title === '实验').attempt,
      2,
      'unsupported number rejected before publish',
    );
    const [observed] = require('./compare-chapter-runs').compare(userData, [writing.seed]);
    assert.equal(observed.signed, 3);
    assert.equal(observed.redrafts, 1);
    assert.ok(observed.calls >= 7 && observed.activeMs > 0 && observed.activeMs <= observed.elapsedMs);
    assert.equal(observed.tokenCost, null, 'no prices from the offline model executables');
    assert.ok(fs.existsSync(path.join(work, 'bad-claim-written')));
    assert.match(paper.paper.sections.find((c) => c.title === '实验').feedback, /99/);
    const paperDir = path.join(userData, 'papers', writing.seed);
    enter('⑥ 专家团、责任编辑与自动返修');
    const revised = await state(
      (id) => window.superAgent.floorDocument(id),
      writing.seed,
      (v) =>
        v.status === 'done' &&
        v.paper?.mockReview?.status === 'completed' &&
        v.paper?.rebuttal?.items?.some((q) => q.autoReply?.status === 'drafted'),
      60_000,
    );
    const review = revised.paper.mockReview;
    assert.deepEqual(
      review.panel.map((s) => s.name),
      SEATS,
    );
    assert.ok(review.editor);
    assert.equal(review.decision, 'minor');
    assert.ok(review.rulings.length);
    const originalRevision = fs.readdirSync(paperDir).find((revision) => {
      const file = path.join(paperDir, revision, 'paper.md');
      return fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('结论仅适用于合成场景');
    });
    assert.ok(originalRevision, 'the first delivered manuscript remains archived');
    assert.notEqual(revised.paper.bundle.revision, originalRevision, 'revision produces a new delivery');
    const discussion = revised.paper.sections.find((c) => c.title === '讨论');
    assert.match(discussion.body, /结论仅适用于合成场景/);
    assert.ok(discussion.reviewer && discussion.proofIdentity);
    assert.equal(
      discussion.aiCalls.filter((call) => call.step === 'review').length,
      2,
      'the revised chapter was signed off again',
    );
    assert.equal(discussion.reviewPass, true);
    assert.equal(discussion.proof.decision, 'ALLOW');
    assert.match(revised.paper.rebuttal.letter.text, /修订前[\s\S]*修订后/);
    assert.equal(
      calls().filter((c) => c.marker === 'SEAT_REVIEW_JSON' && c.ok).length,
      SEATS.length,
      'each seat reviews exactly once',
    );
    assert.equal(
      calls().filter((c) => c.marker === 'PAPER_REVIEW_JSON' && c.ok).length,
      1,
      'one automatic editor pass',
    );
    const markdown = fs.readFileSync(
      path.join(userData, 'papers', writing.seed, revised.paper.bundle.revision, 'paper.md'),
      'utf8',
    );
    assert.doesNotMatch(markdown, /99 米/);
    assert.match(markdown, /0\.45|0\.9/);
    // the method chapter is written against the code that ran, and carries a flow chart another AI checked against it
    const method = revised.paper.sections.find((c) => /方法/.test(c.title));
    assert.ok(method?.codeCheck?.files > 0, 'the method chapter was checked against the code');
    assert.equal(revised.paper.methodFigure?.status, 'done', JSON.stringify(revised.paper.methodFigure));
    assert.notEqual(revised.paper.methodFigure.by, revised.paper.methodFigure.checker);
    assert.match(markdown, /figures\/method\.svg/);
    enter('① 支线：换角度卡片');
    const pivot = await topic(1, '换角度支线');
    const asking = await state(
      (id) => window.superAgent.floorDocument(id),
      pivot[0].seed,
      (v) => v.field?.status === 'asked',
    );
    assert.equal(asking.field.verdict, 'pivot');
    assert.notEqual((await page.evaluate((id) => window.superAgent.floorDocument(id), pivot[0].seed)).status, 'done');
    await page.locator('#attention-button').click();
    const entry = page.locator('#attention-list li').filter({ hasText: '换个角度' });
    await entry.getByRole('button', { name: '按新角度继续' }).click();
    const continued = await state(
      (id) => window.superAgent.floorDocument(id),
      pivot[0].seed,
      (v) => v.status === 'done',
    );
    assert.equal(continued.field.answer, 'go');
    await page.locator('#attention-button').click();
    enter('④ 支线：线下采集等待与录入');
    const manual = await topic(2, '线下采集支线');
    const manualReady = await state(
      (id) => window.superAgent.researchView(id),
      manual[1].seed,
      (v) => v.ask?.kind === 'roadmap' && !v.running,
    );
    assert.equal(manualReady.roadmap.collection, 'manual');
    await page.evaluate((id) => window.superAgent.researchConfirm(id, {}), manual[1].seed);
    const collecting = await state(
      (id) => window.superAgent.researchView(id),
      manual[1].seed,
      (v) => v.ask?.kind === 'collect' && !v.running,
    );
    assert.equal(collecting.rounds[0].data, undefined);
    assert.equal(collecting.machine, null);
    const text = 'id,brake_distance,reward\na,0.4,202\nb,0.42,202\nc,0.44,202\n';
    await page.evaluate(
      ({ id, text }) =>
        window.superAgent.researchRecord(id, {
          text,
          kind: 'manual',
          note: '合成独立样本',
        }),
      { id: manual[1].seed, text },
    );
    const recorded = await state(
      (id) => window.superAgent.researchView(id),
      manual[1].seed,
      (v) => v.status === 'done',
    );
    assert.match(recorded.rounds[0].record.id, /^M-[a-f0-9]{8}$/);
    assert.equal(fs.readFileSync(path.join(userData, 'research', recorded.rounds[0].record.path), 'utf8'), text);
    assert.equal(recorded.rounds[0].statistics.n, 3);
    assert.equal(recorded.rounds[0].data.metrics.brake_distance, 0.42);
    assert.deepEqual(errors, []);
    assert.ok(
      calls().every((c) => c.ok),
      'no silently failed model calls',
    );
    console.log('research chain e2e: ok (' + ((performance.now() - started) / 1000).toFixed(2) + 's)');
  } catch (error) {
    console.error(JSON.stringify({ phase, work, observations, errors }, null, 2));
    if (page)
      console.error(
        (
          await page
            .locator('body')
            .innerText()
            .catch(() => '')
        ).slice(-5000),
      );
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').split('\n').slice(-10).join('\n'));
    throw error;
  } finally {
    clearTimeout(timer);
    await require('./close-app')(app);
    if (!process.env.SUPER_AGENT_E2E_KEEP) fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
