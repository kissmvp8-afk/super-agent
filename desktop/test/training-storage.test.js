'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { text } = require('node:stream/consumers');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { MachineStore, Machines } = require('../src/machine');
const slots = require('../src/training-slots');
const { MachinePlatform } = require('../src/machine-platform');
const { ModelFiles, detectFolders, manifest } = require('../src/model-files');
const { DriveVerification } = require('../src/model-drive');
const { rentalQuote } = require('../src/research');
function root(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('detected GPU and MIG inventory is a suggestion until confirmed; split memory and FIFO reservations survive restart', (t) => {
  const dir = root(t),
    file = path.join(dir, 'machines.json'),
    store = new MachineStore(file),
    m = store.put({ kind: 'local', name: '单卡', folder: dir, paid: true, price: 2.4, maxHours: 1 });
  const gpus = slots.inventory('name, memory.total [MiB]\nTest Card, 24000 MiB');
  store.discovered = new Map([[m.id, gpus]]);
  assert.equal(store.get(m.id).slots[0].gpu, null);
  const machine = store.setSlots(m.id, [
    { gpu: 0, mem: 12000 },
    { gpu: 0, mem: 12000 },
  ]);
  assert.throws(() =>
    slots.configure(gpus, [
      { gpu: 0, mem: 18000 },
      { gpu: 0, mem: 18000 },
    ]),
  );
  assert.equal(slots.environment(machine.slots[1], gpus).SUPER_AGENT_GPU_MEM_FRACTION, '0.5');
  assert.equal(slots.environment(machine.slots[1], gpus).CUDA_VISIBLE_DEVICES, '0');
  let now = 100;
  store.ledger.now = () => now;
  const ledger = store.ledger;
  for (const request of ['a', 'b']) {
    ledger.claim(machine, request, request);
    ledger.begin(machine, request);
  }
  assert.equal(ledger.claim(machine, 'c', 'C'), null);
  assert.equal(new MachineStore(file).get(m.id).queue[0].request, 'c');
  const state = { request: 'c', rounds: [{ n: 3 }], roadmap: {} };
  assert.match(rentalQuote(state, store.get(m.id)).words, /a、b.*¥0.80/);
  now += 3600000;
  assert.equal(ledger.release(machine, 'a', 3600000), 1800000);
  assert.ok(ledger.claim(machine, 'c', 'C'));
  assert.equal(ledger.release(machine, 'b', 3600000), 1800000);
  assert.equal(ledger.spent(machine, 'a', 0), 1.2);
  assert.equal(ledger.spent(machine, 'b', 0), 1.2);
  const multi = slots.inventory(
    'A100, 80000 MiB\nH100, 80000 MiB',
    'GPU 0: A100\n MIG 3g Device 0: (UUID: MIG-12345678)\nGPU 1: H100',
  );
  const configured = slots.configure(multi, [{ gpu: 0, mig: 'MIG-12345678' }, { gpu: 1 }]);
  assert.deepEqual(
    configured.map((s) => slots.environment(s, multi).CUDA_VISIBLE_DEVICES),
    ['MIG-12345678', '1'],
  );
  assert.throws(() => slots.configure(multi, [{ gpu: 1, mig: 'MIG-12345678' }]));
});
test(
  'two real local processes use private configs, output and logs; an allocation failure stays in its own slot',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = root(t),
      machines = new Machines();
    const gpus = [{ index: 0, memMB: 1000 }],
      m = { kind: 'local', folder: dir, os: 'unix', gpus, assigned: { id: 's', gpu: 0, mem: 500, mig: null } };
    const ws = {
      files: dir,
      git: async () => '100644 blob object\tconfig.txt\0',
      blob: async (rev) => Buffer.from(rev),
    };
    const [a, b] = await Promise.all(['token-a', 'token-b'].map((token) => machines.isolate(m, ws, token, token)));
    assert.notEqual(a.folder, b.folder);
    assert.equal(fs.readFileSync(path.join(a.folder, 'config.txt'), 'utf8'), 'token-a');
    const jobs = await Promise.all(
      [a, b].map((m, i) =>
        machines.start(m, {
          token: 'job-000' + i,
          commands: [
            {
              name: 'train',
              command: i
                ? 'echo "$CUDA_VISIBLE_DEVICES $SUPER_AGENT_GPU_MEM_FRACTION $PYTORCH_CUDA_ALLOC_CONF"; sleep 0.1'
                : 'echo "CUDA out of memory"; exit 1',
            },
            { name: 'eval', command: 'echo ok' },
          ],
        }),
      ),
    );
    async function wait(m, job) {
      for (let i = 0; i < 100; i++) {
        const s = await machines.status(m, job);
        if (s.done) return s;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw Error('后台任务未收尾');
    }
    const [failed, ok] = await Promise.all([wait(a, jobs[0]), wait(b, jobs[1])]);
    assert.equal(failed.exits.train, 1);
    assert.match(failed.tail, /CUDA out of memory/);
    assert.equal(ok.exits.eval, 0);
    const swallowed = await machines.start(a, {
      token: 'job-oom-zero',
      commands: [
        { name: 'train', command: 'echo "CUDA out of memory"' },
        { name: 'eval', command: 'echo unexpected' },
      ],
    });
    const ended = await wait(a, swallowed);
    assert.equal(ended.oom, 'train');
    assert.equal(ended.exits.train, 0);
    assert.equal(ended.exits.eval, undefined);
    assert.match(
      fs.readFileSync(path.join(jobs[1].folder, jobs[1].dir, 'train.log'), 'utf8'),
      /0 0.5 max_split_size_mb:/,
    );
  },
);
test('a withdrawn slot cannot power on a rented machine after its turn in the queue or a slow status check', async t => {
  const store = new MachineStore(path.join(root(t), 'machines.json'));
  const machine = store.put({name:'训练机', kind:'ssh', host:'lab', folder:'/lab', paid:true, price:2.4, platform:'autodl', instance:'pro-test1234'});
  const platform = new MachinePlatform({store, machines:{check:async () => ({ok:false})}});
  const calls = [];
  const queued = new AbortController();
  const hold = Promise.withResolvers();
  const lock = platform.serial(machine.id, () => hold.promise);
  platform.api = async (_, action) => { calls.push(action); return 'shutdown'; };
  const start = platform.start(machine, queued.signal);
  queued.abort();
  hold.resolve();
  await lock;
  await assert.rejects(start, {name:'AbortError'});
  assert.deepEqual(calls, []);

  const checking = new AbortController();
  platform.api = async (_, action) => { calls.push(action); checking.abort(); return 'shutdown'; };
  await assert.rejects(platform.start(machine, checking.signal), {name:'AbortError'});
  assert.deepEqual(calls, ['status']);
  assert.ok(!store.ledger.data(machine).intent);
});

test('a cancelled AutoDL boot is reconciled after restart and waits for idle time and model retrieval before shutdown', async t => {
  const file = path.join(root(t), 'machines.json');
  const store = new MachineStore(file);
  const machine = store.put({name:'训练机', kind:'ssh', host:'lab', folder:'/lab', paid:true, price:2.4, platform:'autodl', instance:'pro-test1234'});
  let now = 1000, running = false, retrieved = false;
  store.ledger.now = () => now;
  const calls = [], abort = new AbortController();
  const platformFor = store => {
    const platform = new MachinePlatform({store, now:() => now, protectedModels:async () => retrieved});
    platform.api = async (_, action) => {
      calls.push(action);
      if (action === 'status') return running ? 'running' : 'shutdown';
      if (action === 'power_on') { running = true; abort.abort(); }
      if (action === 'power_off') running = false;
    };
    return platform;
  };
  store.ledger.claim(machine, 'round', '方向');
  await assert.rejects(platformFor(store).start(machine, abort.signal), {name:'AbortError'});
  store.ledger.release(machine, 'round');
  const reopened = new MachineStore(file);
  const maintenance = platformFor(reopened);
  await maintenance.tick();
  assert.equal(reopened.get(machine.id).power, 'on');
  assert.ok(running);
  now += 600000;
  await maintenance.tick();
  assert.ok(running);
  retrieved = true;
  await maintenance.tick();
  assert.equal(reopened.get(machine.id).power, 'off');
  assert.deepEqual(calls, ['status', 'power_on', 'status', 'power_off']);
});

test('AutoDL adapter boots an approved instance and only shuts down after the last slot, quiet period and verified pull', async (t) => {
  const dir = root(t),
    store = new MachineStore(path.join(dir, 'machines.json')),
    machine = store.put({
      name: '测试',
      kind: 'ssh',
      host: 'root@old',
      folder: '/project',
      paid: true,
      price: 2.4,
      platform: 'autodl',
      instance: 'pro-test1234',
    });
  let now = 1,
    protectedCopy = false,
    power = false;
  const log = [];
  let redirect = false;
  const server = http.createServer(async (req, res) => {
    const action = req.url.split('/').at(-1);
    log.push({ method: req.method, path: req.url, headers: req.headers, body: await text(req) });
    if (redirect) {
      res.writeHead(302, { Location: '/unexpected' }).end();
      return;
    }
    if (action === 'power_on') power = true;
    if (action === 'power_off') power = false;
    let data = null;
    if (action === 'status') data = power ? 'running' : 'shutdown';
    if (action === 'snapshot') data = { proxy_host: 'new.example.autodl.com', ssh_port: 2202, root_password: 'never-store-this' };
    res.end(JSON.stringify({ code: 'Success', data }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let offline = false;
  const platform = new MachinePlatform({
    store,
    machines: { check: async (m) => ({ ok: m.host === 'root@new.example.autodl.com' }) },
    keys: { get: () => 'fixture-key' },
    notify() {},
    now: () => now,
    wait: async () => {},
    protectedModels: async () => protectedCopy,
    offline: () => offline,
    request: (url, options, cb) => {
      assert.equal(url.origin, 'https://api.autodl.com');
      return http.request(new URL(url.pathname + url.search, origin), options, cb);
    },
  });
  await platform.start(machine);
  assert.equal(store.get(machine.id).port, 2202);
  store.ledger.data(machine).idleSince = now;
  now += 599999;
  await platform.tick();
  assert.ok(power);
  now++;
  await platform.tick();
  assert.ok(power);
  protectedCopy = true;
  await platform.tick();
  assert.equal(power, false);
  const base = '/api/v1/dev/instance/pro/';
  assert.deepEqual(log.map(({ method, path }) => [method, path]), [
    ['GET', base + 'status'], ['POST', base + 'power_on'], ['GET', base + 'status'],
    ['GET', base + 'snapshot'], ['POST', base + 'power_off'],
  ]);
  for (const { path, headers, body } of log) {
    assert.equal(headers.authorization, 'fixture-key');
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(Number(headers['content-length']), Buffer.byteLength(body));
    const expected = { instance_uuid: machine.instance };
    if (path === base + 'power_on') expected.payload = 'gpu';
    assert.deepEqual(JSON.parse(body), expected);
  }
  redirect = true;
  await assert.rejects(platform.api(machine, 'status'), /接口不可用/);
  assert.equal(log.length, 6);
  offline = true;
  await assert.rejects(platform.api(machine, 'status'), /离线/);
  assert.equal(log.length, 6);
  assert.doesNotMatch(fs.readFileSync(store.file, 'utf8'), /fixture-key|never-store-this/);
});
test('model copy verifies bytes before publishing, archives superseded versions, preserves notes and waits for Drive confirmation', async (t) => {
  const dir = root(t),
    folder = path.join(dir, 'project'),
    sync = path.join(dir, 'Drive'),
    source = path.join(dir, 'remote');
  for (const d of [folder, sync, source]) fs.mkdirSync(d);
  const store = new MachineStore(path.join(dir, 'machines.json')),
    m = store.put({ kind: 'local', folder: source, name: '我的 GPU' });
  const machines = new Machines({ store }),
    floors = { data: { projects: { [folder]: {} } }, save() {} };
  let confirmed = false;
  const tables = [];
  const models = new ModelFiles({
    floors,
    machines,
    settings: { modelStore: { folder: sync } },
    changed() {},
    confirmWrite: async () => true,
    writeManifest: async (_, table) => tables.push(table),
    drive: { verify: async () => ({ confirmed }) },
  });
  const s = { request: 'req', folder, roadmap: { direction: 'Actor' }, machine: m.id };
  async function add(n, best, body) {
    const file = n + '.pt';
    fs.writeFileSync(path.join(source, file), body);
    models.record(
      s,
      {
        n,
        checkpoint: file,
        run: { ok: true, job: { token: 'token0' + n, folder: source } },
        data: { metrics: { score: n } },
        change: { commit: 'abcd' },
        endedAt: n + 1,
      },
      best,
    );
    return models.fetch(folder, 'req', n);
  }
  const first = await add(0, 0, 'original');
  assert.equal(first.status, 'uploading');
  assert.ok(fs.existsSync(path.join(sync, first.path)));
  confirmed = true;
  const second = await add(1, 1, 'better');
  assert.equal(second.status, 'saved');
  const old = models.rows(folder)[0];
  assert.match(old.path, /旧版本/);
  assert.equal(fs.readFileSync(path.join(sync, old.path), 'utf8'), 'original');
  assert.equal(fs.readFileSync(path.join(sync, second.path), 'utf8'), 'better');
  assert.equal(fs.readdirSync(folder).length, 0);
  assert.match(tables.at(-1), /SHA-256/);
  assert.match(manifest(models.rows(folder)), /abcd/);
  const target = models.rows(folder)[1];
  models.onlineOnly = async () => true;
  await models.verify(folder, target);
  assert.equal(target.status, 'online-only');
  assert.ok(fs.existsSync(path.join(sync, second.path)));
  machines.inspectModel = async () => ({ size: 2, sha256: '0'.repeat(64) });
  assert.equal((await add(2, 2, 'bad')).status, 'failed');
  assert.equal(models.rows(folder)[2].path, undefined);
  machines.inspectModel = async () => ({ size: Number.MAX_SAFE_INTEGER, sha256: '0'.repeat(64) });
  assert.match((await add(3, 3, 'large')).error, /空间/);
  const badPath = models.record(
    s,
    {
      n: 4,
      checkpoint: '../outside/model.pt',
      data: { metrics: {} },
      run: { ok: true, job: { token: 'token04', folder: source } },
    },
    4,
  );
  assert.equal(badPath.status, 'failed');
  assert.match((await models.fetch(folder, 'req', 4)).error, /模型位置/);
  assert.equal(badPath.path, undefined);
});
test('mirror mode reports its client action once and leaves the two synchronized files present', async (t) => {
  const folder = root(t);
  const { Settings } = require('../src/settings');
  const settings = new Settings(path.join(folder, 'settings.json'));
  settings.setModelStore(folder, false, 'mirror');
  const notices = [];
  const models = new ModelFiles({
    settings,
    floors: { save() {} },
    changed() {},
    notify: (_p, line) => notices.push(line),
    drive: { verify: async () => ({ confirmed: true }) },
    onlineOnly: async () => false,
  });
  for (const name of ['a.pt', 'b.pt']) {
    fs.writeFileSync(path.join(folder, name), 'synced');
    const row = { path: name, status: 'uploading', error: null };
    await models.verify(folder, row);
    assert.equal(row.status, 'saved');
    assert.equal(fs.readFileSync(path.join(folder, name), 'utf8'), 'synced');
  }
  assert.equal(notices.length, 1);
  assert.equal(new Settings(settings.file).noteMirror(), false);
});
test('Drive volume discovery and verification require the selected account, exact parents, size and md5', async () => {
  const fake = {
    readdirSync: () => ['GoogleDrive-example@test.test'],
    statSync: (p) => ({ isDirectory: () => p.endsWith('My Drive') && !p.startsWith('A:') }),
  };
  assert.deepEqual(detectFolders({ platform: 'darwin', home: '/home/x', fsImpl: fake }), [
    '/home/x/Library/CloudStorage/GoogleDrive-example@test.test/My Drive',
  ]);
  const win = { ...fake, statSync: (p) => ({ isDirectory: () => p === 'G:\\我的云端硬盘' }) };
  assert.deepEqual(detectFolders({ platform: 'win32', fsImpl: win }), ['G:\\我的云端硬盘']);
  let checksum = 'beef',
    count = 0;
  const adapter = new DriveVerification({
    keys: { has: () => true, get: () => 'test' },
    client: 'client',
    fetcher: async (address) => {
      const u = new URL(address);
      if (u.hostname.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 'fake' }) };
      if (u.pathname.endsWith('about')) return { ok: true, json: async () => ({ user: { permissionId: 'account' } }) };
      const q = u.searchParams.get('q');
      count++;
      const row = q.includes('mimeType=') ? { id: 'folder-1' } : { id: 'file', size: '20', md5Checksum: checksum };
      if (!q.includes('mimeType=')) assert.match(q, /'folder-1' in parents/);
      return { ok: true, json: async () => ({ files: [row] }) };
    },
  });
  adapter.binding = { folder: 'G', account: 'account' };
  adapter.folder = () => 'G';
  assert.equal((await adapter.verify('Super Agent/model.pt', { size: 20, md5: 'ffff' })).confirmed, false);
  checksum = 'ffff';
  assert.equal((await adapter.verify('Super Agent/model.pt', { size: 20, md5: 'ffff' })).confirmed, true);
  assert.equal(count, 4);
});

test('this computer without a checked graphics card trains on half its cores at once; other machines keep one slot', () => {
  const { SlotLedger, cpuSlots } = require('../src/training-slots');
  const store = { runtime: {}, save() {} };
  const ledger = new SlotLedger(store, () => 1, () => 4);
  const local = { id: 'here', kind: 'local' };
  assert.deepEqual(ledger.view(local).slots.map(s => s.id), ['default', 'cpu-2'], '4 cores: two CPU slots');
  assert.ok(ledger.claim(local, 'a-r1c0'));
  assert.ok(ledger.claim(local, 'a-r1c1'), 'a second plan trains alongside the first');
  assert.equal(ledger.claim(local, 'a-r1c2'), null, 'the third waits for a free slot');
  assert.equal(ledger.view({ id: 'ssh', kind: 'ssh' }).slots.length, 1);
  assert.equal(ledger.view({ ...local, id: 'gpu', gpus: [{ index: 0 }] }).slots.length, 1, 'a checked graphics card: one run unless split into slots');
  assert.deepEqual([1, 2, 3, 8, 64].map(cpuSlots), [1, 1, 1, 4, 6]);
});
