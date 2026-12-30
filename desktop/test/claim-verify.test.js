'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewPlan } = require('../src/claim-links');
const proof = require('../src/paper-proof');
const paper = require('../src/paper');
const work = require('../src/paper-work');
const mock = require('../src/paper-mock-review');
const checklist = require('../src/checklist-engine');
const { manuscript, temp, build } = require('./paper-export-fixture');

function evidence(value) {
  return { sources: [], facts: { F1: '距离为 ' + value + 'm', F2: '时间为 12s' },
    values: { F1: value + 'm', F2: '12s' },
    factInfo: { F1: { request: 'r', round: 1, key: 'd', type: 'measurement', unit: 'm' } },
    experiments: [{ request: 'r', thresholds: [{ key: 'd', target: 10 }], rounds: [{ n: 1, metrics: { d: value } }] }] };
}
function ready() {
  const previous = evidence(7);
  const sections = ['方法','实验'].map((title,i) => {
    const c = { title, body: '{{F' + (i+1) + '}}', author: 'a', reviewer: 'b', review: '通过', sourceChecks: [] };
    c.proof = proof.assess(c,previous);
    c.proofIdentity = c.proof.identity;
    return c;
  });
  return { previous, p: { sections, evidence: evidence(8) } };
}
test('reverse dependencies agree with full pass, any uncertain dependency or missed difference expands to all', () => {
  const { previous, p } = ready();
  const plan = reviewPlan(p,previous);
  assert.deepEqual(plan.review,[0]);
  assert.deepEqual(plan.gates,p.sections.map(c => proof.assess(c,p.evidence)));
  for (const mutate of [
    p => p.sections[1].body += '增加 8%',
    p => p.sections[1].body += '所有方法',
    p => p.sections[1].body += '与上一章相反',
    p => p.evidence = evidence(11),
    p => p.evidence.registers = [{ rows: [{ status: 'below' }] }],
    p => p.evidence.facts.F3 = '新反例',
    p => p.sections[1].body += '没有依据',
    p => p.sections[1].proof.results[0].text = '先前漏掉的错误',
  ]) {
    const copy = structuredClone(p);
    mutate(copy);
    assert.deepEqual(reviewPlan(copy,previous).review,[0,1]);
  }
});
test('L1 rejects altered measurements, intervals, units, absent sources and wrong locations even with a positive review', () => {
  const quote = '第 2 页 表 3 实测距离 3–5 mm';
  const data = { sources: ['原文'], texts: { S1: quote }, facts: {} };
  const check = text => proof.assess({ body: text + '[[S1]]', sourceChecks: [{ id:'S1', evidence:quote, supported:true }] },data);
  assert.equal(check(quote).decision,'ALLOW');
  for (const altered of ['3–6 mm','5–3 mm','3–5 cm','表 2','第 3 页','图 3']) assert.equal(check(altered).decision,'BLOCK',altered);
  data.sources = [];
  assert.equal(check(quote).decision,'BLOCK');
  const raw = evidence(8);
  raw.facts.F1 = '距离为 9m';
  raw.values.F1 = '9m';
  assert.equal(proof.assess({body:'{{F1}}',factStyle:'value'},raw).decision,'BLOCK');
});
test('blind seats see only one claim and excerpt, reject a real but irrelevant page, fail closed on duplicate models', async () => {
  const seen = [], claim = { text:'训练能降低死亡率', excerpts:['第 3 页记录了训练总时长'] };
  const engine = {
    relay: () => ({ candidates:['author','a','b'], allow:()=>true }),
    async runAI(by,prompt) {
      seen.push([by, JSON.parse(prompt.split('\n').at(-1))]);
      return JSON.stringify({ verdict: by === 'a' ? 'supported' : 'unsupported' });
    },
  };
  assert.equal((await mock.judgeClaim(claim,['author'],engine)).verdict,'unsupported');
  assert.deepEqual(seen,[['a',claim],['b',claim]]);
  engine.runAI = async () => ({ actualModel:'same', output:'{"verdict":"supported"}' });
  assert.equal((await mock.judgeClaim(claim,[],engine)).verdict,'uncertain');
  engine.runAI = async () => 'unreadable';
  assert.equal((await mock.judgeClaim(claim,[],engine)).verdict,'uncertain');
});
test('all yellow and key items plus rounded-up 10% of passes, human decisions and error rates', () => {
  const rows = Array.from({length:23},(_,i) => ({ id:String(i), key:i===0, verdict:i===1?'unsupported':'supported' }));
  const selected = checklist.claimSample(rows);
  assert.equal(selected.length,5);
  assert.ok(selected.includes(rows[0]) && selected.includes(rows[1]));
  rows[0].human = { status:'rejected', at:1 };
  rows[1].human = { status:'done', at:2 };
  const report = checklist.evaluateChecklist({paper:{finalEval:{rows}}},'claims');
  assert.equal(report.falsePositiveRate,1);
  assert.equal(report.falseNegativeRate,1);
  assert.equal(report.complete,false);
});
test('pending, rejected, missing or altered seals block publication and old exports, full rescans still run', async t => {
  const root = temp(t), s = manuscript(root,false);
  await assert.rejects(paper.build(root,s), /封存/);
  await assert.rejects(work.sealFinal({},s), /抽检|逐项/);
  s.status = 'waiting';
  const audit = s.paper.finalEval;
  assert.throws(() => work.confirmEvidence(s,{sample:audit.pending,identity:'stale',supported:true}));
  work.confirmEvidence(s,{sample:audit.pending,identity:audit.identity,supported:false});
  await assert.rejects(work.sealFinal({},s), /修订/);
  const done = await build(root);
  const record = done.paper.finalEval.rows[0];
  assert.ok(record.human.at && record.human.sectionRef === record.id);
  for (const mutate of [p=>delete p.finalEval, p=>delete p.finalEval.seal, p=>delete p.finalEval.rows[0].human,
    p=>p.evidence.texts.S1 += '补充', p=>p.sections[0].body += '\u202e']) {
    const copy = structuredClone(done);
    mutate(copy.paper);
    assert.throws(()=>paper.exportZip(root,copy),/封存|PROMPT_INJECTION/);
  }
});

for (const miss of [false,true]) test(miss
  ? 'one dissent on a skipped chapter revokes all reuse immediately'
  : 'one changed cell reopens only its chapter and both chapters face blind final review', async t => {
  const { previous, p } = ready(), root = temp(t);
  const local = [], blind = [];
  const next = p.evidence;
  next.customFigures = previous.customFigures = [];
  const s = { request:'paper', folder:root, goal:'距离研究', status:'running',
    paper: { ...p, index:2, evidence:previous, format:'markdown', chapters:['方法','实验'] } };
  for (const c of p.sections) {
    c.proof = proof.assess(c,previous,{heading:s.goal});
    c.proofIdentity = c.proof.identity;
  }
  const engine = { paperRoot:root, paperEvidence:async()=>next, manager:{context:()=>''},
    save(){}, publish:async()=>{}, who:()=>({checker:'b'}),
    relay:()=>({candidates:['j1','j2'],allow:()=>true}),
    runAI:async (by,prompt,opts)=>{
      if (opts.purpose.startsWith('论断支持')) {
        blind.push(JSON.parse(prompt.split('\n').at(-1)).text);
        if (miss && blind.at(-1).includes('12s')) return '{"verdict":"unsupported"}';
        return '{"verdict":"supported"}';
      }
      local.push(opts.activity.step);
      return {output:'<<<CHAPTER_JSON\n{"pass":true,"note":"核对通过","sourceChecks":[]}\nCHAPTER_JSON>>>'};
    },
  };
  await assert.rejects(work.advance(engine,s,new AbortController().signal), /逐项/);
  if (miss) {
    assert.deepEqual(local,['0-review','0-review','1-review']);
    assert.equal(s.paper.incremental.reason,'miss');
    assert.equal(s.paper.finalEval.rows[1].verdict,'unsupported');
    assert.equal(s.paper.finalEval.seal,undefined);
    return;
  }
  assert.deepEqual(local,['0-review']);
  assert.deepEqual(blind,['距离为 8m','距离为 8m','时间为 12s','时间为 12s']);
  assert.equal(s.paper.incremental.checked,2);
  assert.equal(s.paper.finalEval.seal,undefined);
  const run = structuredClone(s.paper.run);
  const audit = s.paper.finalEval;
  s.status = 'waiting';
  while (audit.pending) work.confirmEvidence(s, { sample:audit.pending, identity:audit.identity, supported:true });
  s.status = 'running';
  await work.advance(engine,s,new AbortController().signal);
  assert.equal(s.status,'done');
  assert.deepEqual(s.paper.run,run);
  assert.deepEqual(local,['0-review']);
  assert.ok(audit.seal);
});
