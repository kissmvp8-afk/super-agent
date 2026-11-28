'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fixture = require('../../tests/fixtures/execution-boundary-v1.json');
const {
  ExecutionDenied,
  LIMITS,
  PREFIX,
  canonicalExecutionBytes,
  executionDigest,
  parseExecutionJSON,
  validateActionSpec,
  validateExecutorProfile
} = require('../src/execution-contracts');

function denied(fn, code) {
  assert.throws(fn, error => {
    assert.ok(error instanceof ExecutionDenied);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

// Import inside an actual test: module-load regressions cannot silently result
// in a successfully loaded test file with zero executed vector tests.
test('execution-profiles imports successfully without launching anything', () => {
  const profiles = require('../src/execution-profiles');
  assert.deepEqual(Object.keys(profiles.RECIPES).sort(), [
    'codex.read-only.v1', 'codex.workspace-write.v1'
  ]);
  for (const recipe of Object.values(profiles.RECIPES)) {
    assert.equal(recipe.shell, false);
    assert.ok(Object.isFrozen(recipe.argv));
  }
  assert.ok(profiles.createProfileRegistry().list().every(p => p.enabled === false));
});

test('fixture contains exactly the five existing positive vectors', () => {
  assert.equal(fixture.schema_version, 1);
  assert.deepEqual(fixture.positive.map(vector => vector.name), [
    'null', 'booleans-and-integers', 'empty-collections',
    'utf8-byte-length-and-no-normalization', 'ordered-array'
  ]);
  assert.equal(
    Buffer.from(PREFIX, 'ascii').toString('hex'),
    '73757065722d6167656e742f657865637574696f6e2d626f756e646172792f763100'
  );
});

for (const vector of fixture.positive) {
  test(`shared literal canonical bytes and digest: ${vector.name}`, () => {
    const value = parseExecutionJSON(vector.json);
    const canonical = canonicalExecutionBytes(value);
    assert.match(vector.canonical_hex, /^(?:[a-f0-9]{2})+$/);
    assert.equal(canonical.toString('hex'), vector.canonical_hex);
    assert.equal(canonical.toString('utf8'), vector.canonical_utf8);
    assert.equal(vector.digest.algorithm, 'sha256');
    assert.equal(vector.digest.domain, vector.domain);
    assert.equal(
      vector.digest.prefix_utf8,
      `super-agent/execution-boundary/v1\0${vector.domain}\0`
    );
    assert.equal(vector.digest.canonical_utf8, vector.canonical_utf8);

    // Deliberately fail until the verifier has filled independently checked
    // literals. Never skip placeholders or use a runtime hash as the expectation.
    assert.match(vector.digest_hex, /^[a-f0-9]{64}$/);
    assert.equal(executionDigest(vector.domain, value), vector.digest_hex);
    assert.equal(
      crypto.createHash('sha256')
        .update(Buffer.from(vector.digest.prefix_utf8, 'utf8'))
        .update(Buffer.from(vector.canonical_hex, 'hex'))
        .digest('hex'),
      vector.digest_hex
    );
    assert.deepEqual(
      canonicalExecutionBytes(parseExecutionJSON(Buffer.from(vector.json))),
      canonical
    );
  });
}

test('negative JSON fixture and malformed UTF-8 are rejected', () => {
  assert.ok(fixture.negative_json.length > 0);
  for (const vector of fixture.negative_json) {
    assert.throws(() => parseExecutionJSON(vector.json), ExecutionDenied, vector.name);
  }
  for (const bytes of [[0xff], [0xc0, 0xaf]]) {
    denied(() => parseExecutionJSON(Buffer.from(bytes)), 'INVALID_JSON');
  }
  for (const text of ['', '{', '[', '{"a":}', '{"a":1,}', '"\\q"', 'true false']) {
    denied(() => parseExecutionJSON(text));
  }
});

test('negative zero and fractional/exponent spellings reject at every depth', () => {
  for (const token of ['-0', '-0.0', '-0e0', '0.0', '1e0']) {
    for (const json of [token, `[${token}]`, `{"a":[{"b":${token}}]}`]) {
      denied(() => parseExecutionJSON(json));
    }
  }
  assert.equal(parseExecutionJSON('"-0"'), '-0');
  assert.equal(parseExecutionJSON('{"a":["-0"]}').a[0], '-0');
  assert.equal(parseExecutionJSON('0'), 0);
});

test('printable ASCII keys are distinct from exact schema fields', () => {
  const parsed = parseExecutionJSON(' \n{"outer":{"value":1},"items":[true,null]}\t');
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(Object.getPrototypeOf(parsed.outer), null);
  assert.deepEqual(parsed.items, [true, null]);

  for (let c = 0x21; c <= 0x7e; c++) {
    const key = String.fromCharCode(c);
    const record = { [key]: 1 };
    assert.equal(parseExecutionJSON(JSON.stringify(record))[key], 1);
    canonicalExecutionBytes(record);
  }
  for (const key of ['bad-key', '0', 'codex.read-only.v1', 'codex.workspace-write.v1']) {
    canonicalExecutionBytes({ [key]: 1 });
  }
  for (const key of ['__proto__', 'constructor', 'prototype', '', ' ', 'é', '\x7f']) {
    denied(() => parseExecutionJSON(JSON.stringify({ [key]: 1 })), 'INVALID_KEY');
    denied(() => canonicalExecutionBytes({ [key]: 1 }), 'INVALID_KEY');
  }
  denied(
    () => validateActionSpec({ ...fixture.action, 'printable-but-unknown': true }),
    'INVALID_FIELDS'
  );
});

test('canonical order, bracketless collections and Unicode spelling are preserved', () => {
  assert.equal(canonicalExecutionBytes([true, null]).toString(), 'a2:tn');
  assert.equal(canonicalExecutionBytes([]).toString(), 'a0:');
  assert.equal(canonicalExecutionBytes({}).toString(), 'o0:');
  assert.equal(
    canonicalExecutionBytes({ b: 2, a: 1 }).toString(),
    'o2:s1:ai1;s1:bi2;'
  );
  assert.equal(
    canonicalExecutionBytes({ a: 1, Z: 2, A: 3, _: 4 }).toString(),
    'o4:s1:Ai3;s1:Zi2;s1:_i4;s1:ai1;'
  );
  assert.notDeepEqual(canonicalExecutionBytes(['a', 'b']), canonicalExecutionBytes(['b', 'a']));
  assert.notDeepEqual(canonicalExecutionBytes('é'), canonicalExecutionBytes('e\u0301'));
  assert.equal(canonicalExecutionBytes('😀').toString(), 's4:😀');
  const shared = { value: 1 };
  assert.deepEqual(
    canonicalExecutionBytes([shared, shared]),
    canonicalExecutionBytes([{ value: 1 }, { value: 1 }])
  );
});

test('non-JSON types, unsafe integers and lone surrogates reject', () => {
  for (const value of [
    undefined, NaN, Infinity, -Infinity, -0, 1.5,
    Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1,
    1n, Symbol('x'), new Date(), new String('x'), () => {}, '\ud800', '\udc00'
  ]) denied(() => canonicalExecutionBytes(value));
  assert.equal(canonicalExecutionBytes(Number.MIN_SAFE_INTEGER).toString(), 'i-9007199254740991;');
  assert.equal(canonicalExecutionBytes(Number.MAX_SAFE_INTEGER).toString(), 'i9007199254740991;');
});

test('accessors, hidden fields, symbols, cycles and exotic containers reject', () => {
  let reads = 0;
  const accessor = {};
  Object.defineProperty(accessor, 'a', {
    enumerable: true,
    get() { reads++; return 1; }
  });
  denied(() => canonicalExecutionBytes(accessor), 'INVALID_OBJECT');
  const hidden = {};
  Object.defineProperty(hidden, 'a', { value: 1 });
  for (const value of [
    hidden, { [Symbol('secret')]: 1 }, Object.create({ inherited: 1 })
  ]) denied(() => canonicalExecutionBytes(value), 'INVALID_OBJECT');
  const cyclic = {};
  cyclic.a = cyclic;
  denied(() => canonicalExecutionBytes(cyclic), 'CYCLIC_VALUE');
  const extra = [];
  extra.other = 1;
  const symbolArray = [];
  symbolArray[Symbol('secret')] = 1;
  const accessorArray = [1];
  Object.defineProperty(accessorArray, '0', {
    enumerable: true,
    get() { reads++; return 1; }
  });
  const exoticArray = [];
  Object.setPrototypeOf(exoticArray, null);
  for (const value of [new Array(1), extra, symbolArray, accessorArray, exoticArray]) {
    denied(() => canonicalExecutionBytes(value), 'INVALID_ARRAY');
  }
  assert.equal(reads, 0);
});

test('structural limits remain fail-closed', () => {
  let nested = null;
  for (let i = 0; i < LIMITS.depth; i++) nested = [nested];
  canonicalExecutionBytes(nested);
  parseExecutionJSON(JSON.stringify(nested));
  denied(() => canonicalExecutionBytes([nested]), 'TOO_COMPLEX');
  denied(() => parseExecutionJSON(JSON.stringify([nested])), 'TOO_COMPLEX');
  const tooMany = new Array(LIMITS.nodes).fill(null);
  denied(() => canonicalExecutionBytes(tooMany), 'TOO_COMPLEX');
  denied(() => parseExecutionJSON(JSON.stringify(tooMany)), 'TOO_COMPLEX');
});

test('inclusive string, key, JSON and canonical byte limits', () => {
  assert.equal(LIMITS.stringBytes, 1048576);
  assert.equal(LIMITS.documentBytes, 2097152);
  const maximum = 'x'.repeat(LIMITS.stringBytes);
  canonicalExecutionBytes(maximum);
  canonicalExecutionBytes({ [maximum]: null });
  denied(() => canonicalExecutionBytes(`${maximum}x`), 'STRING_TOO_LARGE');
  denied(() => canonicalExecutionBytes({ [`${maximum}x`]: null }), 'STRING_TOO_LARGE');
  for (const encode of [text => text, text => Buffer.from(text)]) {
    assert.equal(parseExecutionJSON(encode(JSON.stringify(maximum))), maximum);
    denied(() => parseExecutionJSON(encode(JSON.stringify(`${maximum}x`))));
    const exactJSON = 'null' + ' '.repeat(LIMITS.documentBytes - 4);
    assert.equal(parseExecutionJSON(encode(exactJSON)), null);
    denied(() => parseExecutionJSON(encode(exactJSON + ' ')), 'DOCUMENT_TOO_LARGE');
  }
  const unicodeMaximum = 'é'.repeat(LIMITS.stringBytes / 2);
  canonicalExecutionBytes(unicodeMaximum);
  denied(() => canonicalExecutionBytes(unicodeMaximum + 'x'), 'STRING_TOO_LARGE');

  // a2: + s1048576: + first + s1048555: + second = exactly 2097152.
  const exact = [maximum, 'y'.repeat(LIMITS.stringBytes - 21)];
  assert.equal(canonicalExecutionBytes(exact).length, LIMITS.documentBytes);
  denied(
    () => canonicalExecutionBytes([maximum, exact[1] + 'y']),
    'DOCUMENT_TOO_LARGE'
  );
  // Short integer JSON spellings can expand beyond the canonical byte bound.
  const integers = new Array(1000).fill(1000000000000000);
  const base = JSON.stringify([maximum, integers, '']);
  const baseCanonical = canonicalExecutionBytes([maximum, integers, '']).length;
  const padding = LIMITS.documentBytes - baseCanonical - 6;
  // A second long string makes canonical size exceed the bound while JSON fits.
  const expanding = JSON.stringify([maximum, integers, 'z'.repeat(padding + 1)]);
  assert.ok(Buffer.byteLength(base) < LIMITS.documentBytes);
  assert.ok(Buffer.byteLength(expanding) <= LIMITS.documentBytes);
  denied(() => parseExecutionJSON(expanding), 'DOCUMENT_TOO_LARGE');
});

test('actions are detached, deeply frozen and exact-schema', () => {
  const source = {
    ...fixture.action,
    requested_capabilities: [...fixture.action.requested_capabilities]
  };
  const action = validateActionSpec(source);
  source.requested_capabilities[0] = 'changed';
  source.step_id = 'changed';
  assert.ok(Object.isFrozen(action));
  assert.ok(Object.isFrozen(action.requested_capabilities));
  assert.equal(action.step_id, fixture.action.step_id);
  assert.deepEqual(action.requested_capabilities, fixture.action.requested_capabilities);
  assert.throws(() => { action.step_id = 'changed'; }, TypeError);
  assert.ok(fixture.negative_action_patches.length > 0);
  for (const vector of fixture.negative_action_patches) {
    assert.throws(
      () => validateActionSpec({ ...fixture.action, ...vector.patch }),
      ExecutionDenied,
      vector.name
    );
  }
  for (const key of Object.keys(fixture.action)) {
    const missing = { ...fixture.action };
    delete missing[key];
    denied(() => validateActionSpec(missing), 'INVALID_FIELDS');
  }
  for (const key of [
    'workspace_baseline', 'executor_profile_digest', 'expected_outputs'
  ]) {
    denied(() => validateActionSpec({ ...fixture.action, [key]: 'obsolete' }), 'INVALID_FIELDS');
  }
});

test('frozen action requirements and existing shared constraints', () => {
  for (const patch of [
    { action_id: '' }, { request_id: 'contains spaces' }, { outline_version: 0 },
    { workspace_baseline_digest: 'a'.repeat(40) },
    { workspace_baseline_digest: 'A'.repeat(64) },
    { requester_ref: '' }, { requester_ref: null },
    { approval_ref: '' }, { approval_ref: null },
    { provider: '' }, { model: null }, { model: '' }, { profile_id: '' },
    { kind: 'shell' }, { requested_capabilities: ['Filesystem.read'] },
    { expected_output_class: 'executable' }, { credential_ref: 'credential:' }
  ]) denied(() => validateActionSpec({ ...fixture.action, ...patch }));
  validateActionSpec({
    ...fixture.action,
    requester_ref: 'opaque association / requester',
    approval_ref: 'opaque association / approval',
    workspace_baseline_digest: 'a'.repeat(64),
    model: 'opaque nonempty model',
    credential_ref: 'credential:synthetic-reference'
  });
  validateActionSpec({ ...fixture.action, kind: 'diagnostic', approval_ref: null });
  for (const argv_template_id of ['codex.read-only.v1', 'codex.workspace-write.v1']) {
    validateActionSpec({ ...fixture.action, argv_template_id });
  }
});

test('binding fields and every frozen digest purpose affect the digest', () => {
  const original = executionDigest('action', fixture.action);
  for (const patch of [
    { action_id: 'action-2' }, { request_id: 'request-2' },
    { requester_ref: 'requester-2' }, { approval_ref: 'approval-2' },
    { outline_version: 2 }, { outline_digest: '1'.repeat(64) },
    { input_artifact_digest: '2'.repeat(64) }, { profile_digest: '3'.repeat(64) },
    { workspace_baseline_digest: '4'.repeat(64) }, { workspace_id: 'workspace-2' },
    { task_id: 'task-2' }, { attempt_id: 'attempt-2' }, { step_id: 'step-2' },
    { model: 'another-model' }, { provider: 'another-provider' },
    { expected_output_class: 'text' }
  ]) assert.notEqual(executionDigest('action', { ...fixture.action, ...patch }), original);
  const domains = [
    'action', 'profile', 'policy', 'message', 'evidence',
    'capability', 'grant', 'denial', 'result', 'challenge'
  ];
  assert.equal(new Set(domains.map(domain => executionDigest(domain, null))).size, domains.length);
  for (const domain of ['payload', 'unknown', 'Action', '', null, undefined]) {
    denied(() => executionDigest(domain, null), 'INVALID_DIGEST_DOMAIN');
  }
  denied(() => executionDigest(fixture.action), 'INVALID_DIGEST_DOMAIN');
  denied(() => executionDigest('action'), 'INVALID_DIGEST_DOMAIN');
  denied(() => executionDigest(fixture.action, 'action'), 'INVALID_DIGEST_DOMAIN');
  denied(() => executionDigest('action', null, 'extra'), 'INVALID_DIGEST_DOMAIN');
});

test('checked-in profiles and provider dispositions remain disabled', () => {
  const {
    DISPOSITIONS, unverifiedCodex, createProfileRegistry
  } = require('../src/execution-profiles');
  for (const platform of ['linux', 'darwin', 'win32']) {
    const profile = unverifiedCodex(platform);
    assert.equal(profile.platform, platform);
    assert.equal(profile.enabled, false);
    assert.equal(profile.executable_sha256, '0'.repeat(64));
    assert.equal(profile.verified_version, null);
    assert.equal(profile.verification_expires_at_ms, 0);
    assert.equal(profile.retry_limit, 0);
    assert.ok(Object.isFrozen(profile.capabilities));
    for (const evidence of profile.capabilities) {
      assert.deepEqual(Object.keys(evidence).sort(), [
        'evidence_digest', 'expires_at_ms', 'name', 'platform', 'status'
      ]);
      assert.equal(evidence.platform, platform);
      assert.equal(evidence.expires_at_ms, 0);
      assert.notEqual(evidence.status, 'enforced');
      assert.match(evidence.evidence_digest, /^[a-f0-9]{64}$/);
    }
    const registry = createProfileRegistry({ profiles: [profile], platform });
    denied(() => registry.check({
      ...fixture.action,
      profile_id: profile.profile_id,
      profile_digest: executionDigest('profile', profile)
    }), 'PROFILE_DISABLED');
    assert.ok(Object.isFrozen(registry.list()));
  }
  assert.equal(createProfileRegistry().list()[0].enabled, false);
  assert.equal(DISPOSITIONS.codex.disposition, 'disabled-pending-verification');
  for (const provider of [
    'claude', 'antigravity', 'kimi', 'grok', 'deepseek', 'glm', 'github'
  ]) assert.equal(DISPOSITIONS[provider].disposition, 'disabled');
  assert.equal(DISPOSITIONS.research.disposition, 'outside-pilot');
});

function evidence(name, patch = {}) {
  return {
    name,
    status: 'unsupported',
    evidence_digest: 'b'.repeat(64),
    expires_at_ms: 0,
    platform: 'linux',
    ...patch
  };
}

test('profile schema, milliseconds and exact non-null evidence structure', () => {
  const { unverifiedCodex, createProfileRegistry } = require('../src/execution-profiles');
  const profile = unverifiedCodex('linux');
  for (const patch of [
    { extra: true }, { enabled: true }, { executable_path: 'relative/codex' },
    { executable_sha256: null }, { verification_expires_at_ms: null },
    { verification_expires_at_ms: -1 }, { retry_limit: 1 },
    { environment_policy: 'inherit' }, { environment_names: ['Z', 'A'] },
    { cwd_rule: 'arbitrary' }, { stop_policy: 'none' }, { timeout_ms: 0 },
    { timeout_ms: Number.MAX_SAFE_INTEGER + 1 },
    { output_limit_bytes: 2097153 }, { argv: [''] }
  ]) denied(() => validateExecutorProfile({ ...profile, ...patch }));
  for (const key of Object.keys(profile)) {
    const missing = { ...profile };
    delete missing[key];
    denied(() => validateExecutorProfile(missing), 'INVALID_FIELDS');
  }
  for (const key of [
    'mode', 'executable_digest', 'working_directory_policy',
    'timeout_seconds', 'evidence_expires_at'
  ]) denied(() => validateExecutorProfile({ ...profile, [key]: 'obsolete' }), 'INVALID_FIELDS');
  validateExecutorProfile({
    ...profile,
    timeout_ms: Number.MAX_SAFE_INTEGER,
    verification_expires_at_ms: Number.MAX_SAFE_INTEGER,
    capabilities: [evidence('opaque capability name')]
  });
  for (const patch of [
    { name: '' }, { status: 'unknown' }, { evidence_digest: null },
    { expires_at_ms: null }, { expires_at_ms: -1 }, { platform: '' },
    { platform: null }, { disposition: 'unsupported' }, { expires_at: 0 }
  ]) denied(() => validateExecutorProfile({
    ...profile, capabilities: [evidence('filesystem.read', patch)]
  }));
  for (const key of Object.keys(evidence('x'))) {
    const item = evidence('x');
    delete item[key];
    denied(() => validateExecutorProfile({ ...profile, capabilities: [item] }));
  }
  for (const status of ['enforced', 'observational', 'unsupported']) {
    validateExecutorProfile({ ...profile, capabilities: [evidence('x', { status })] });
  }
  denied(() => createProfileRegistry({ profiles: [profile, profile] }), 'DUPLICATE_PROFILE');
  denied(() => createProfileRegistry({
    profiles: [{ ...profile, provider: 'claude' }]
  }), 'PROVIDER_DISABLED');
  denied(() => createProfileRegistry({
    profiles: [{ ...profile, argv: ['--arbitrary'] }]
  }), 'UNSUPPORTED_RECIPE');
});

test('capability names sort by UTF-8 bytes, with duplicates rejected', () => {
  const { unverifiedCodex } = require('../src/execution-profiles');
  const profile = unverifiedCodex('linux');
  // UTF-16 order is the reverse of UTF-8 order for these two characters.
  const names = ['a', '\ue000', '\u{10000}'];
  validateExecutorProfile({ ...profile, capabilities: names.map(name => evidence(name)) });
  for (const invalid of [
    ['b', 'a'], ['a', 'a'], ['\u{10000}', '\ue000']
  ]) denied(() => validateExecutorProfile({
    ...profile, capabilities: invalid.map(name => evidence(name))
  }), 'INVALID_CAPABILITIES');
});

test('model-unbound recipes cannot bypass frozen action model binding', () => {
  const { unverifiedCodex, createProfileRegistry } = require('../src/execution-profiles');
  const now = 1000000;
  const profile = validateExecutorProfile({
    ...unverifiedCodex('linux'),
    profile_id: 'codex.test.v1',
    enabled: true,
    executable_path: '/trusted-test/codex',
    executable_sha256: 'a'.repeat(64),
    declared_version: 'test-version',
    verified_version: 'test-version',
    verification_expires_at_ms: now + 10000,
    capabilities: [evidence('filesystem.read', {
      status: 'enforced', expires_at_ms: now + 5000
    })]
  });
  const action = {
    ...fixture.action,
    profile_id: profile.profile_id,
    profile_digest: executionDigest('profile', profile),
    requested_capabilities: ['filesystem.read']
  };
  let time = now;
  let inspections = 0;
  const registry = createProfileRegistry({
    profiles: [profile],
    platform: 'linux',
    clock: () => time,
    inspectExecutable() { inspections++; return profile.executable_sha256; }
  });
  denied(() => registry.check(action), 'PROFILE_BINDING_MISMATCH');
  assert.equal(inspections, 0);
  denied(() => registry.check({ ...action, model: null }));
  denied(() => createProfileRegistry({
    profiles: [{ ...profile, model: action.model }]
  }), 'UNSUPPORTED_RECIPE');
  time--;
  denied(() => registry.check(action), 'CLOCK_ANOMALY');
  const make = (p, platform) => createProfileRegistry({
    profiles: [p], platform, clock: () => now,
    inspectExecutable: () => assert.fail('must not inspect')
  });
  denied(() => make(profile, 'darwin').check(action), 'PROFILE_PLATFORM_MISMATCH');
  const expired = { ...profile, verification_expires_at_ms: now };
  denied(() => make(expired, 'linux').check(action), 'PROFILE_EVIDENCE_EXPIRED');
  const windows = {
    ...profile, platform: 'win32', executable_path: 'C:\\trusted-test\\codex.exe'
  };
  denied(() => make(windows, 'win32').check(action), 'WINDOWS_ISOLATION_UNVERIFIED');
});
