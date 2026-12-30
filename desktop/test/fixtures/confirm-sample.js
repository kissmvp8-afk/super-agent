'use strict';

// Only the synthetic papers in the window tests have a known positive answer.
module.exports = async function confirmSample(page, id, view) {
  const audit = view?.paper?.finalEval;
  if (view?.status !== 'waiting' || !audit?.pending) return false;
  const row = audit.rows.find(r => r.id === audit.pending && r.index === view.paper.index);
  if (!row || row.human) return false;
  await page.evaluate(([request, sample, identity]) =>
    window.superAgent.floorDocument(request, 'confirm-evidence', { sample, identity, supported: true }),
  [id, row.id, audit.identity]);
  return true;
};
