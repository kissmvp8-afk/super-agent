// Real pinned upstream reducer/store/cardView, synthetic in-memory data only.
// No network, credentials, production database or copied projection shapes.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { empty } from './fixtures/agent_autoloop_22312e1/kernel/evolve.ts';
import { decide } from './fixtures/agent_autoloop_22312e1/kernel/decide.ts';
import { commit } from './fixtures/agent_autoloop_22312e1/kernel/store.ts';
import { cardView } from './fixtures/agent_autoloop_22312e1/kernel/query.ts';

const input = JSON.parse(readFileSync(0, 'utf8'));
const db = new DatabaseSync(process.argv[2] ?? ':memory:');
const now = Date.parse('2026-11-07T12:00:00Z');
const env = { secret: 'synthetic-local-fixture', publicUrl: '' };
let view = empty(db);
function dispatch(type, args) {
  const result = decide(view, { type, args }, now, env);
  view = commit(db, view, () => result.facts);
  return result.value;
}
try {
  dispatch('rules', [{ timezone: 'UTC', sources: {}, agents: {},
    channels: { athena: { name: 'Synthetic fixture' } }, rules: [], askFirst: [], elsewhere: [] }]);
  const created = dispatch('createCard', [{ ...input.ask, kind: 'ask', rule: 'planner',
    source: 'lab', lane: input.task, run: 1 }]);
  function snapshot() {
    const raw = view.get('cards', created.card);
    return { raw, canonical: cardView(raw, env),
      deliveries: view.select('deliveries', { card_id: created.card }) };
  }
  const fresh = snapshot();
  if (process.argv[3] !== '--fresh') {
    dispatch('nextCard', ['athena']); // Demonstrate null ref does not prove no attempt.
  }
  console.log(JSON.stringify({ fresh, attempted: snapshot() }));
} finally {
  db.close();
}
