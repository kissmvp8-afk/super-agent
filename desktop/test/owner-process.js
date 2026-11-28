'use strict';
// A real desktop worker and ledger, with an offline command taking the place of a model.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, PrivateOwner, configure } = require('../src/private-owner');
const { Worker } = require('../src/worker');
const { Backend, findPython, repositoryRoot } = require('../src/backend');

async function main() {
  const [profile, project, signals] = process.argv.slice(2);
  const owner = new PrivateOwner(profile);
  const python = findPython(), repository = repositoryRoot();
  configure(owner, python, path.join(repository, 'super_agent', 'desktop_ownership.py'));
  const backend = new Backend({ python, repository, dataDir: owner.data, desktopSession: owner.id });
  const call = (method, params) => backend.request(method, { folder: project, ...params });
  const { id: request } = await call('request.submit', { text: '记录一次验收' });
  const outline = { goal: '记录验收', questions: [], modules: [{ name: '记录', folder: 'entry',
    what: '保存记录', criteria: [{ text: '能查到记录', check: 'auto' }],
    dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } } }] };
  const version = await call('outline.edit', { request, outline });
  await call('outline.approve', { request, version: version.version, digest: version.digest });
  await call('work.start', { request });
  const worker = new Worker({ owner, workRoot: owner.work, call, secretOf: () => null,
    run: async (_id, _prompt, { cwd }) => {
      const mainFile = path.join(worker.workspace(request).files, 'unfinished.txt');
      const laneFile = path.join(cwd, 'unfinished.txt');
      fs.writeFileSync(mainFile, '主树未完成的工作');
      fs.writeFileSync(laneFile, '模块未完成的工作');
      const child = spawn(process.execPath, [__filename, 'start-child', signals], { cwd, stdio: 'ignore' });
      child.on('error', error => process.send({ error: error.message }));
      const { steps } = await call('work.interrupted', { request });
      process.send({ request, steps, mainFile, laneFile });
      return new Promise(() => {});
    } });
  worker.begin(project, request).catch(error => process.send({ error: error.message }));
  process.on('message', async () => process.send({ busy: worker.busy(request), ...(await call('work.interrupted', { request })) }));
}

if (process.argv[2] === 'start-child') {
  // Completely disconnected stdio and a new session: closing Electron or its
  // direct program is not evidence that this last writer has exited.
  require('node:child_process').spawn(process.execPath, [__filename, 'writer', process.argv[3]],
    { stdio: 'ignore', detached: true }).unref();
} else if (process.argv[2] === 'writer') {
  const signals = process.argv[3];
  fs.writeFileSync(path.join(signals, 'alive'), '1');
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(signals, 'finish'))) clearInterval(timer);
  }, 40);
} else {
  main().catch(error => { process.send({ error: error.message }); process.exitCode = 1; });
}
