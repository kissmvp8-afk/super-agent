'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dr = require('../src/deep-research');
const { checkedOptions } = require('./survey-fixture');
const QUOTE = '方法甲偏重速度，方法乙偏重稳定性';
const { floorSteps } = require('../src/floor-steps');

const noSleep = async () => {};

test('upgrading research preferences preserves the chosen service and never opts an unknown saved choice into a member account', t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Settings } = require('../src/settings');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  assert.equal(new Settings(file).surveyEngine, 'gemini-member');
  for (const [old, expected] of [
    ['gemini', 'gemini-browser'], ['gemini-browser', 'gemini-browser'], ['gemini-member', 'gemini-member'],
    ['chatgpt', 'chatgpt'], ['perplexity', 'perplexity'], ['papers-only', 'papers-only'],
    ['domestic', 'papers-only'], ['off', 'papers-only'], [false, 'papers-only'],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ surveyEngine: old, surveyDepth: 'quick', scholarSearch: false }));
    const settings = new Settings(file);
    assert.equal(settings.surveyEngine, expected);
    assert.equal(settings.surveyDepth, null, 'the old page choice no longer counts');
    assert.equal(settings.scholarSearch, false);
    settings.setScholarSearch(false);
    assert.equal(new Settings(file).surveyEngine, expected);
  }
  fs.writeFileSync(file, JSON.stringify({ surveyDepth: 'off' }));
  const legacy = new Settings(file);
  assert.equal(legacy.surveyEngine, 'papers-only', 'turned off stays off');
  assert.throws(() => legacy.setSurveyEngine('unknown'), /调研服务/);
  legacy.setSurveyEngine('papers-only');
  assert.equal(new Settings(file).surveyEngine, 'papers-only');
});

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
}

test('Gemini: starts once, waits without an AI until the page stops changing, then takes the report and its outside links', async () => {
  const clock = fakeClock();
  const prompts = [];
  const plan = '研究计划：1. 查现有方法';
  const report = plan + '\n' + '报告正文。'.repeat(400);
  const pages = [plan, plan + '\n正在研究…', report, report, report];
  let reads = 0;
  const out = await dr.viaGemini({
    question: '四足机器人奖励函数怎么设计',
    drive: async prompt => { prompts.push(prompt); return { report: '已开始' }; },
    read: async () => ({ url: 'https://gemini.google.com/app/abc', text: pages[Math.min(reads++, pages.length - 1)] }),
    take: async () => ({ text: report, url: 'https://gemini.google.com/app/abc',
      links: ['https://arxiv.org/abs/2401.00001', 'https://www.google.com/search?q=x', 'https://gemini.google.com/app', 'https://arxiv.org/abs/2401.00001'] }),
    now: clock.now, sleep: clock.sleep,
  });
  assert.equal(prompts.length, 1, 'one AI run only: starting the research');
  assert.match(prompts[0], /Deep Research/);
  assert.match(prompts[0], /四足机器人奖励函数怎么设计/);
  assert.equal(out.by, 'gemini');
  assert.deepEqual(out.links, ['https://arxiv.org/abs/2401.00001']);
  assert.equal(out.url, 'https://gemini.google.com/app/abc');
  assert.ok(clock.now() >= dr.FIRST_LOOK_MS);
});

test('Gemini: not started (used up for the day, no Deep Research) is an error with the reason', async () => {
  await assert.rejects(dr.viaGemini({ question: 'q', drive: async () => ({ report: '没开始：今天的 Deep Research 次数用完了' }),
    read: async () => ({ text: '' }), take: async () => ({}), sleep: noSleep }), /次数用完了/);
});

test('Gemini: a window that cannot be read three times in a row stops the wait', async () => {
  const clock = fakeClock();
  let n = 0;
  await assert.rejects(dr.viaGemini({ question: 'q', drive: async () => ({ report: '已开始' }),
    read: async () => { if (n++ === 0) return { url: 'https://gemini.google.com/app/abc', text: 'plan' }; throw new Error('浏览器小窗已关掉'); },
    take: async () => ({}), now: clock.now, sleep: clock.sleep }), /读不到/);
});

test('settled: same text three times, no "still researching" words, and a real report grown since the start', () => {
  const r = 'x'.repeat(3000);
  assert.equal(dr.settled([r, r, r], ''), true);
  assert.equal(dr.settled([r, r], ''), false);
  assert.equal(dr.settled([r, r, r + 'y'], ''), false);
  assert.equal(dr.settled(['a', 'a', 'a'], ''), false, 'too short to be a report');
  const busy = r + '正在研究';
  assert.equal(dr.settled([busy, busy, busy], ''), false);
  assert.equal(dr.settled([r, r, r], r.slice(0, 2000)), false, 'only the plan was added');
});

test('research: Gemini fails, Antigravity searches the web; both fail and the floor goes on without a report', async () => {
  const stages = [];
  const fallback = await dr.research({ question: 'q', onStage: by => stages.push(by),
    gemini: async () => { throw new Error('没登录'); },
    agy: (q, signal) => dr.viaAgy({ question: q, signal, run: async () => ({ output: '<<<BRIEF\n' + '要点 https://arxiv.org/abs/1 。\n'.repeat(30) + 'BRIEF>>>' }) }) });
  assert.deepEqual(stages, ['gemini', 'antigravity']);
  assert.equal(fallback.by, 'antigravity');
  assert.deepEqual(fallback.links, ['https://arxiv.org/abs/1']);
  assert.deepEqual(fallback.tried, [{ by: 'gemini', error: '没登录' }]);

  const none = await dr.research({ question: 'q', gemini: null, agy: async () => { throw new Error('超时'); } });
  assert.equal(none.by, null);
  assert.equal(none.text, '');
  assert.equal(none.tried.length, 1);
});

test('research: stopping the floor stops the research instead of falling back', async () => {
  const controller = new AbortController();
  let agyRan = false;
  await assert.rejects(dr.research({ question: 'q', signal: controller.signal,
    gemini: async () => { controller.abort(); throw new Error('已停止'); }, agy: async () => { agyRan = true; return { text: 'x' }; } }));
  assert.equal(agyRan, false);
});

test('the report goes into the prompt as material, cut to size, with how to treat it', () => {
  const text = dr.forPrompt({ by: 'gemini', text: '甲'.repeat(50000), links: ['https://a.example/1'] });
  assert.match(text, /Gemini Deep Research 的调研报告/);
  assert.match(text, /只引用其中你能确认的出处/);
  assert.ok(text.length < 31000);
  assert.equal(dr.forPrompt(null), '');
  const md = dr.asMarkdown('选哪种奖励', { by: 'antigravity', text: '正文', links: ['https://a.example/1'] }, 0);
  assert.match(md, /^# 深度研究：选哪种奖励/);
  assert.match(md, /Antigravity 联网搜索/);
  assert.match(md, /- https:\/\/a\.example\/1/);
});

test('the question carries what the floors below handed up, within a size', () => {
  const q = dr.questionFor('目标', '下层'.repeat(3000));
  assert.match(q, /^目标\n\n已知背景/);
  assert.ok(q.length <= 4000);
  assert.equal(dr.questionFor('目标', ''), '目标');
});

test('the floor checklist shows the deep research ahead of the comparison', () => {
  const steps = d => floorSteps({ template: 'survey', rooms: [{ id: 'r1', text: '调研', document: d, running: true }] }).steps;
  const running = steps({ status: 'running', step: 'draft', drafts: 0, deep: { status: 'running', by: 'gemini' } });
  assert.equal(running[0].state, 'doing');
  assert.match(running[0].name, /Gemini 在研究/);
  assert.equal(running[1].name, '比较方案');
  assert.equal(running[1].state, 'todo');
  const done = steps({ status: 'running', step: 'draft', drafts: 0, deep: { status: 'done', by: 'antigravity' } });
  assert.deepEqual(done.slice(0, 2).map(s => s.state), ['done', 'doing']);
  assert.match(done[0].name, /联网搜索/);
  const plain = steps({ status: 'running', step: 'draft', drafts: 0 });
  assert.equal(plain[0].name, '比较方案');
});

test('a survey floor reads the deep research once, before its first comparison, and a redraft reads the same report', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Documents } = require('../src/documents');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deep-'));
  try {
    const file = path.join(root, 'report.md');
    fs.writeFileSync(file, '# 深度研究\n报告说乙更稳 https://arxiv.org/abs/9');
    let researched = 0, reviews = 0;
    const prompts = [];
    const docs = new Documents({
      dir: path.join(root, 'docs'), surveyTexts: async () => ({ S1: QUOTE + '。' }),
      who: () => ({ maker: 'codex', checker: 'antigravity' }),
      relay: () => ({ candidates: [], allow: () => true }),
      context: () => '', manager: { context: () => '', deliver() {} }, changed() {}, publish: async () => {},
      deepResearch: async (s, signal, onStage) => { researched++; onStage('gemini'); return { by: 'gemini', text: 'x', links: [], file }; },
      runAI: async (pid, prompt) => {
        prompts.push({ pid, prompt });
        const obj = pid === 'codex'
          ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '乙', reason: '报告支持', sources: ['https://arxiv.org/abs/9'] }
          : { pass: ++reviews > 1, note: reviews > 1 ? '可以' : '再查一下反例', ...(reviews > 1 ? { checks: checkedOptions(['甲', '乙'], QUOTE) } : {}) };
        const out = '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>';
        return { output: out, tail: out };
      },
    });
    docs.create('/tmp/demo', 's1', 'survey', '选奖励函数');
    await docs.start('s1');
    const final = docs.get('s1');
    assert.equal(final.status, 'done');
    assert.equal(researched, 1);
    assert.equal(final.deep.status, 'done');
    assert.equal(final.deep.by, 'gemini');
    const drafts = prompts.filter(p => p.pid === 'codex');
    assert.equal(drafts.length, 2);
    for (const d of drafts) assert.match(d.prompt, /Gemini Deep Research 的调研报告[\s\S]*报告说乙更稳/);
    assert.doesNotMatch(prompts.find(p => p.pid === 'antigravity').prompt, /调研报告，供参考/, 'the reviewer checks the draft, not the report');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a survey goes on as before when no deep research could be done, and does not try again on the next run', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Documents } = require('../src/documents');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deep-'));
  try {
    let researched = 0;
    const docs = new Documents({
      dir: path.join(root, 'docs'), who: () => ({ maker: 'codex', checker: 'antigravity' }), relay: () => ({ candidates: [], allow: () => true }),
      context: () => '', manager: { context: () => '', deliver() {} }, changed() {}, publish: async () => {},
      deepResearch: async () => { researched++; throw new Error('没有能操作浏览器的 AI'); },
      runAI: async () => { throw new Error('掉线'); },
    });
    docs.create('/tmp/demo', 's2', 'survey', '选奖励函数');
    await docs.start('s2');
    let s = docs.get('s2');
    assert.equal(s.deep.status, 'none');
    assert.equal(s.status, 'waiting');
    await docs.start('s2');
    assert.equal(researched, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('taking a report is bound to one conversation, including the final read', async () => {
  const url='https://gemini.google.com/app/own', other='https://gemini.google.com/app/other';
  const report='研究资料'.repeat(600);
  for (const when of ['poll','take']) {
    let reads=0;
    await assert.rejects(dr.viaGemini({question:'q',drive:async()=>({report:'已开始'}),...fakeClock(),
      read:async()=> (++reads===1 ? {url,text:'正在研究'} : {url:when==='poll' ? other : url,text:report}),
      take:async()=>({url:other,text:report})}), /离开原来/);
  }
});

test('resuming after sleep checks the saved conversation before starting any new research', async t => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'survey-session-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=dr.sessionPath(root,'folderA','r','gemini'), url='https://gemini.google.com/app/known';
  assert.notEqual(file,dr.sessionPath(root,'folderB','r','gemini'));
  assert.notEqual(file,dr.sessionPath(root,'folderA','other','gemini'));
  dr.saveSession(file,{engine:'gemini',url,question:'q',began:0,startedText:'plan'});
  const report={url,text:'深度报告。'.repeat(400)};
  let opened=0, now=3*3600*1000;
  const out=await dr.viaGemini({question:'q',sessionFile:file,drive:()=>assert.fail('duplicate submission'),
    resumeUrl:async u=>{assert.equal(u,url);opened++;},read:async()=>report,take:async()=>report,
    now:()=>now,sleep:async ms=>{now+=ms;}});
  assert.equal(opened,1);assert.equal(out.text,report.text);
});

test('Perplexity Chinese percent-encoded URLs are accepted by conversation()', () => {
  const url = 'https://www.perplexity.ai/search/%E6%B7%B1%E5%BA%A6%E8%B0%83%E7%A0%94-abc123';
  assert.equal(dr.conversation('perplexity', url), url);
  assert.equal(dr.conversation('perplexity', 'https://www.perplexity.ai/search'), null);
});

test('viaGemini waits briefly for conversation URL redirect and tolerates ticking relative timestamps', async () => {
  const clock = fakeClock();
  const body = '完整深度研究报告正文。'.repeat(260);
  let reads = 0;
  const out = await dr.viaGemini({
    question: '研究多智能体协作',
    drive: async () => ({ report: '已开始' }),
    read: async () => {
      reads++;
      if (reads <= 2) return { url: 'https://gemini.google.com/app', text: '正在跳转' };
      if (reads === 3) return { url: 'https://gemini.google.com/app/conv9', text: '研究计划' };
      return { url: 'https://gemini.google.com/app/conv9', text: body + '\n更新于 ' + reads + ' 分钟前' };
    },
    take: async () => ({ url: 'https://gemini.google.com/app/conv9', text: body + '\n更新于 9 分钟前', links: ['https://github.com/org/repo'] }),
    now: clock.now, sleep: clock.sleep,
  });
  assert.equal(out.url, 'https://gemini.google.com/app/conv9');
  assert.deepEqual(out.links, ['https://github.com/org/repo']);
});

test('settled ignores "Researching" earlier in report prose and settles frozen completed reports', () => {
  const reportWithEarlyWord = 'Researching LLM agents is a key topic.\n' + '实验数据与对比分析。'.repeat(220);
  assert.equal(dr.settled([reportWithEarlyWord, reportWithEarlyWord, reportWithEarlyWord], ''), true);
  const tailWord = '实验数据与对比分析。'.repeat(220) + '正在研究下一步优化。';
  assert.equal(dr.settled([tailWord, tailWord, tailWord], ''), false);
  assert.equal(dr.settled([tailWord, tailWord, tailWord, tailWord, tailWord, tailWord], ''), true);
});

test('viaAgy accepts unclosed <<<BRIEF or structured markdown with URLs, while rejecting empty/short replies', async () => {
  const body = '## 1. 主流学术路线\n代表工作见 https://arxiv.org/abs/2501.00001 。\n' + '详细分析与开源实现对比。'.repeat(30);
  const unclosed = await dr.viaAgy({ question: 'q', run: async () => ({ output: '<<<BRIEF\n' + body }) });
  assert.equal(unclosed.by, 'antigravity');
  assert.deepEqual(unclosed.links, ['https://arxiv.org/abs/2501.00001']);

  const plain = await dr.viaAgy({ question: 'q', run: async () => ({ output: '```markdown\n' + body + '\n```' }) });
  assert.equal(plain.by, 'antigravity');
  assert.deepEqual(plain.links, ['https://arxiv.org/abs/2501.00001']);

  await assert.rejects(dr.viaAgy({ question: 'q', run: async () => ({ output: '暂时无法联网' }) }), /没有交回简报/);
});
