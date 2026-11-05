import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, parseClick, submitClick } from './channel.ts';

const base = { id: 42, version: 1, ref: 'om_test', kind: 'ask', state: 'open',
  title: '规划细节', text: '请说明交付范围', options: ['方案一', '方案二'],
  recommend: null, choice: null, answer: null, result: null, link: null };
const line = (changes = {}) => JSON.stringify({ operator_id: 'ou_test', message_id: 'om_test',
  action_name: 'ask_reply_submit_42', form_value: JSON.stringify({ reply: '只做 Windows\n保留 Linux 接口' }), ...changes });

test('open ask preserves option buttons and adds separate text form', () => {
  const card = render(base);
  const elements = card.body.elements;
  assert.equal(elements.filter(x => x.tag === 'interactive_container').length, 2);
  const form = elements.find(x => x.name === 'ask_reply');
  assert.equal(form.elements[1].name, 'ask_reply_submit_42');
  assert.equal(form.elements[0].max_length, 4000);
});
test('closed and decided asks do not show active inputs', () => {
  for (const state of ['decided', 'done', 'closed']) {
    assert.ok(!render({ ...base, state, choice: 0 }).body.elements.some(x => x.tag === 'form'));
  }
});
test('notice keeps existing handling form and never gains ask reply', () => {
  const elements = render({ ...base, kind: 'notice', options: ['已处理'] }).body.elements;
  assert.ok(elements.some(x => x.name === 'handling_note'));
  assert.ok(!elements.some(x => x.name === 'ask_reply'));
});
test('free text is preserved byte for byte and has no choice', () => {
  const text = '  条件是：先验证\n再决定。🙂  ';
  const parsed = parseClick(line({ form_value: JSON.stringify({ reply: text }) }));
  assert.deepEqual(parsed, { card: 42, body: { by: 'ou_test', ref: 'om_test', text } });
  assert.ok(!Object.hasOwn(parsed.body, 'choice'));
});
test('legacy option callback remains compatible', () => {
  assert.deepEqual(parseClick(line({ action_name: '', form_value: '', action_value: '{"card":42,"choice":1}' })),
    { card: 42, body: { by: 'ou_test', ref: 'om_test', choice: 1 } });
});
test('notice form keeps optional empty note and choice zero', () => {
  for (const note of ['', '已处理']) {
    assert.deepEqual(parseClick(line({ action_name: 'handling_note_submit_42', form_value: JSON.stringify({ note }) })),
      { card: 42, body: { by: 'ou_test', ref: 'om_test', choice: 0, text: note } });
  }
});
test('rejects empty, whitespace, non-string and overlong ask text', () => {
  for (const reply of ['', ' \n\t', null, 1, {}, [], '字'.repeat(4001)]) {
    assert.equal(parseClick(line({ form_value: JSON.stringify({ reply }) })), null);
  }
  assert.ok(parseClick(line({ form_value: JSON.stringify({ reply: '🙂'.repeat(4000) }) })));
});
test('rejects malformed callbacks, invalid identity and unsafe card ids', () => {
  for (const input of ['bad', 'null', '[]', '{}', line({ operator_id: '' }), line({ message_id: '' }),
      line({ action_name: 'ask_reply_submit_0' }), line({ action_name: 'ask_reply_submit_9007199254740992' }),
      line({ form_value: 'bad' }), line({ form_value: '[]' })]) assert.equal(parseClick(input), null);
});
test('conflicting card or mixed text and choice is not forwarded', () => {
  for (const action_value of ['{"card":99}', '{"card":42,"choice":0}']) {
    assert.equal(parseClick(line({ action_value })), null);
  }
});
test('passes only normalized answer to hub', async () => {
  const calls = [];
  const hub = { answer: async (...args) => { calls.push(args); return { changed: true }; } };
  assert.deepEqual(await submitClick(line(), hub), { card: 42, changed: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 42);
  assert.ok(!Object.hasOwn(calls[0][1], 'choice'));
});
test('invalid callback has no hub side effect', async () => {
  await submitClick(line({ form_value: '{"reply":""}' }), { answer: async () => assert.fail('must not call') });
});
test('hub wrong-card/ref rejection propagates without retry or mutation', async () => {
  let calls = 0;
  const hub = { answer: async () => { calls++; throw new Error('ref does not match card'); } };
  await assert.rejects(submitClick(line({ message_id: 'wrong_ref' }), hub), /ref does not match/);
  assert.equal(calls, 1);
  assert.equal(base.state, 'open');
});
test('timeout before commit causes no optimistic settlement or retry', async () => {
  let calls = 0;
  const hub = { answer: async () => { calls++; throw new DOMException('timeout', 'TimeoutError'); } };
  await assert.rejects(submitClick(line(), hub), { name: 'TimeoutError' });
  assert.equal(calls, 1);
  assert.equal(base.state, 'open');
});
test('lost response after hub commit remains unknown; no false rollback', async () => {
  let committed = false, calls = 0;
  const hub = { answer: async () => { calls++; committed = true; throw new Error('response lost'); } };
  await assert.rejects(submitClick(line(), hub), /response lost/);
  assert.equal(committed, true);
  assert.equal(calls, 1);
});
test('concurrent replay remains hub-owned first-answer-wins', async () => {
  let settled = false;
  const hub = { answer: async () => { const changed = !settled; settled = true; return { changed }; } };
  const results = await Promise.all([submitClick(line(), hub), submitClick(line(), hub)]);
  assert.equal(results.filter(x => x.changed).length, 1);
});

test('malformed or wrongly typed action/form fields cannot become missing values', () => {
  for (const bad of ['{bad', 'null', '[]', '42', 'true', '"text"', '   ', {}, [], 0, false]) {
    for (const field of ['action_value', 'form_value']) {
      assert.equal(parseClick(line({ [field]: bad })), null);
    }
  }
});
test('official missing, null and empty action values are compatible with named forms', () => {
  for (const empty of [undefined, null, '']) {
    assert.ok(parseClick(line({ action_value: empty })));
    assert.ok(parseClick(line({ action_name: 'handling_note_submit_42',
      form_value: '{"note":"done"}', action_value: empty })));
    assert.ok(parseClick(line({ action_name: '', form_value: empty,
      action_value: '{"card":42,"choice":0}' })));
  }
});
