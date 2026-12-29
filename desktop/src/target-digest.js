'use strict';

const { createHash } = require('node:crypto');

// Domain and field order are part of the signature. Hash bytes before combining them.
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = (...parts) => sha256(JSON.stringify(parts));

const codeTarget = (baseCommit, headCommit) => digest('code', baseCommit, headCommit);
const paperTarget = (doc, manifest) => digest('paper', sha256(doc), manifest ? sha256(manifest) : null);
const trainingTarget = (codeCommit, commandSpec, budgetCap, machineId) =>
  digest('training', codeCommit, digest(commandSpec), budgetCap, machineId);

module.exports = { digest, sha256, codeTarget, paperTarget, trainingTarget };
