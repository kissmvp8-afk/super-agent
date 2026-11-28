'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const fixture = require('../../tests/fixtures/execution-boundary-v1.json');
const {
  ExecutionDenied,
  canonicalExecutionBytes,
  executionDigest
} = require('../src/execution-contracts');
const { ExecutionBroker, LaunchAuthority } = require('../src/execution-boundary');
const { captureExecution } = require('../src/execution-capture');

const REQUEST_PREFIX = 'super-agent/execution-session/v1/request\0';
const RESPONSE_PREFIX = 'super-agent/execution-session/v1/response\0';
const HASH = 'a'.repeat(64);

function sign(key, prefix, value) {
  return crypto.createHmac('sha256', key)
    .update(Buffer.from(prefix, 'utf8'))
    .update(canonicalExecutionBytes(value))
    .digest('hex');
}

async function rejectsCode(operation, code) {
  await assert.rejects(operation, error => {
    assert.ok(error instanceof ExecutionDenied);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  });
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

/*
 * In-memory protected-backend double. No child, IPC endpoint, account,
 * executable inspection or network. It checks request HMACs and constructs
 * authenticated responses; tests can corrupt either response bodies or wires.
 */
function harness(t, options = {}) {
  let now = 1000000;
  let key;
  let keyWrites = 0;
  let destroyed = false;
  let closeCount = 0;
  let sequence = 0;
  let sessionId;
  const requests = [];
  const dialogs = [];
  const profileChecks = [];
  const workspaceChecks = [];
  const action = JSON.parse(JSON.stringify(fixture.action));
  const actionDigest = executionDigest('action', action);
  const profile = Object.freeze({ profile_id: action.profile_id, enabled: false });
  const transport = new EventEmitter();
  const keyPipe = new EventEmitter();

  keyPipe.end = (bytes, callback) => {
    keyWrites++;
    assert.ok(Buffer.isBuffer(bytes));
    assert.equal(bytes.length, 32);
    key = Buffer.from(bytes);
    queueMicrotask(() => callback());
  };
  keyPipe.destroy = () => { destroyed = true; };
  transport.close = () => { closeCount++; };

  const h = {
    action, actionDigest, requests, dialogs, profileChecks, workspaceChecks,
    transport, keyPipe,
    respond: null,
    mutateResponse: null,
    wireResponse: null,
    profileCheck: null,
    workspaceCheck: null,
    confirmation: null,
    get now() { return now; },
    set now(value) { now = value; },
    get keyWrites() { return keyWrites; },
    get destroyed() { return destroyed; },
    get closeCount() { return closeCount; }
  };

  function payloadFor(request) {
    switch (request.operation) {
      case 'execution.prepare_confirmation':
        return {
          challenge_id: 'challenge-1', action, action_digest: actionDigest,
          policy_digest: HASH, scope: 'one-action', expires_at_ms: now + 120000
        };
      case 'execution.issue_grant':
        return {
          issued: request.payload.approved,
          action_id: action.action_id,
          action_digest: actionDigest
        };
      case 'execution.admit':
        return { action_id: action.action_id, admitted: true };
      case 'execution.claim':
        return {
          action, action_digest: actionDigest, policy_digest: HASH,
          authorization_id: 'authorization-1', expires_at_ms: now + 15000
        };
      case 'execution.launch_check':
        return {
          allowed: true, authorization_id: 'authorization-1',
          action_digest: actionDigest, policy_digest: HASH
        };
      case 'execution.receipt':
        return { recorded: true };
      case 'execution.revoke':
        return { revoked: true };
      default:
        assert.fail(`Unexpected operation: ${request.operation}`);
    }
  }

  transport.request = async wire => {
    assert.equal(typeof wire, 'string');
    const request = JSON.parse(wire);
    const { mac, ...body } = request;
    assert.deepEqual(Object.keys(body).sort(), [
      'operation', 'payload', 'payload_digest', 'sequence', 'session_id'
    ]);
    assert.match(request.session_id, /^[a-f0-9]{48}$/);
    if (sessionId === undefined) sessionId = request.session_id;
    assert.equal(request.session_id, sessionId);
    assert.equal(request.sequence, ++sequence);
    assert.equal(request.payload_digest, executionDigest('message', request.payload));
    // Independent framing check: neither the old slash nor "payload" is valid.
    assert.equal(
      request.payload_digest,
      crypto.createHash('sha256')
        .update(Buffer.from('super-agent/execution-boundary/v1\0message\0'))
        .update(canonicalExecutionBytes(request.payload))
        .digest('hex')
    );
    assert.equal(mac, sign(key, REQUEST_PREFIX, body));
    assert.equal(Object.hasOwn(request, 'key'), false);
    requests.push(request);
    const payload = h.respond ?
      await h.respond(request, payloadFor(request)) : payloadFor(request);
    const responseBody = {
      session_id: request.session_id,
      sequence: request.sequence,
      operation: request.operation,
      request_digest: request.payload_digest,
      ok: true,
      code: 'OK',
      payload,
      payload_digest: executionDigest('message', payload)
    };
    if (h.mutateResponse) h.mutateResponse(responseBody, request);
    const response = { ...responseBody, mac: sign(key, RESPONSE_PREFIX, responseBody) };
    return h.wireResponse ? h.wireResponse(response, request) : JSON.stringify(response);
  };

  h.broker = new ExecutionBroker({
    keyPipe,
    transport,
    codeGate: options.codeGate === undefined ? true : options.codeGate,
    requestTimeoutMs: options.requestTimeoutMs || 1000,
    clock: () => now,
    profiles: {
      check(checkedAction) {
        profileChecks.push(checkedAction);
        return h.profileCheck ? h.profileCheck(checkedAction) : profile;
      }
    },
    showConfirmation: async details => {
      dialogs.push(details);
      return h.confirmation ? h.confirmation(details) : true;
    },
    checkWorkspace: async checkedAction => {
      workspaceChecks.push(checkedAction);
      return h.workspaceCheck ? h.workspaceCheck(checkedAction) : true;
    }
  });
  t.after(() => h.broker.close());
  return h;
}

function successfulEvidence() {
  return {
    outcome: 'ok',
    raw_artifact_digest: HASH,
    sanitized_artifact_digest: 'b'.repeat(64),
    truncated: false
  };
}

test('broker construction validates dependencies and remains HOLD by default', async t => {
  assert.throws(() => new ExecutionBroker(), { code: 'INVALID_BROKER_CONFIGURATION' });
  assert.throws(() => new LaunchAuthority(), { code: 'INVALID_LAUNCH_AUTHORITY' });
  const h = harness(t, { codeGate: false });
  for (const method of ['confirm', 'admit', 'claim', 'revoke']) {
    await rejectsCode(() => h.broker[method]('action-1'), 'CODE_GATE_DISABLED');
  }
  assert.equal(h.requests.length, 0);
  assert.equal(h.keyWrites, 1);
  assert.ok(Object.isFrozen(h.broker));
  h.broker.close();
  h.broker.close();
  assert.equal(h.closeCount, 1);
  assert.equal(h.destroyed, true);
});

test('native confirmation receives frozen complete bindings and issues one decision', async t => {
  const h = harness(t);
  const result = await h.broker.confirm('action-1');
  assert.equal(result.issued, true);
  assert.equal(result.action_id, 'action-1');
  assert.ok(Object.isFrozen(result));
  assert.equal(h.dialogs.length, 1);
  const details = h.dialogs[0];
  assert.ok(Object.isFrozen(details));
  assert.ok(Object.isFrozen(details.challenge));
  assert.ok(Object.isFrozen(details.challenge.action.requested_capabilities));
  assert.equal(details.challenge.action.requester_ref, fixture.action.requester_ref);
  assert.equal(details.challenge.action.approval_ref, fixture.action.approval_ref);
  assert.equal(
    details.challenge.action.workspace_baseline_digest,
    fixture.action.workspace_baseline_digest
  );
  assert.equal(details.challenge.action_digest, h.actionDigest);
  assert.equal(details.challenge.policy_digest, HASH);
  assert.equal(details.challenge.scope, 'one-action');
  assert.match(details.warning, /Revocation cannot undo/);
  assert.equal(h.profileChecks.length, 2);
  assert.deepEqual(h.requests.map(r => r.operation), [
    'execution.prepare_confirmation', 'execution.issue_grant'
  ]);
  assert.deepEqual(h.requests[1].payload, {
    challenge_id: 'challenge-1',
    action_digest: h.actionDigest,
    policy_digest: HASH,
    approved: true
  });
});

test('negative confirmation is not converted to approval', async t => {
  const h = harness(t);
  h.confirmation = () => false;
  assert.equal((await h.broker.confirm('action-1')).issued, false);
  assert.equal(h.requests[1].payload.approved, false);
});

test('invalid, unavailable, expired and changed-profile confirmations issue no grant', async t => {
  for (const scenario of ['invalid', 'throw', 'expired', 'profile-changed']) {
    await t.test(scenario, async t => {
      const h = harness(t);
      let expected;
      if (scenario === 'invalid') {
        h.confirmation = () => 'yes';
        expected = 'INVALID_CONFIRMATION_RESULT';
      } else if (scenario === 'throw') {
        h.confirmation = () => { throw new Error('private dialog detail'); };
        expected = 'CONFIRMATION_UNAVAILABLE';
      } else if (scenario === 'expired') {
        h.confirmation = () => { h.now += 120000; return true; };
        expected = 'AUTHORITY_EXPIRED';
      } else {
        h.confirmation = () => {
          h.profileCheck = () => { throw new ExecutionDenied('PROFILE_DISABLED'); };
          return true;
        };
        expected = 'PROFILE_DISABLED';
      }
      await rejectsCode(() => h.broker.confirm('action-1'), expected);
      assert.deepEqual(h.requests.map(r => r.operation), ['execution.prepare_confirmation']);
    });
  }
});

test('challenge identity, scope, expiry and grant issuance are bound', async t => {
  for (const scenario of ['action-id', 'digest', 'scope', 'expired', 'too-long', 'issuance']) {
    await t.test(scenario, async t => {
      const h = harness(t);
      h.respond = (request, payload) => {
        if (request.operation === 'execution.prepare_confirmation') {
          if (scenario === 'action-id') {
            const changed = { ...payload.action, action_id: 'action-2' };
            return {
              ...payload, action: changed,
              action_digest: executionDigest('action', changed)
            };
          }
          if (scenario === 'digest') return { ...payload, action_digest: HASH };
          if (scenario === 'scope') return { ...payload, scope: 'all-actions' };
          if (scenario === 'expired') return { ...payload, expires_at_ms: h.now };
          if (scenario === 'too-long') return { ...payload, expires_at_ms: h.now + 120001 };
        }
        if (request.operation === 'execution.issue_grant' && scenario === 'issuance') {
          return { ...payload, issued: false };
        }
        return payload;
      };
      const expected = scenario === 'issuance' ? 'ISSUANCE_MISMATCH' :
        ['expired', 'too-long'].includes(scenario) ? 'AUTHORITY_EXPIRED' :
          'CHALLENGE_MISMATCH';
      await rejectsCode(() => h.broker.confirm('action-1'), expected);
      if (scenario !== 'issuance') assert.equal(h.dialogs.length, 0);
    });
  }
});

test('admission grants no authority; launch authority is opaque and owner-bound', async t => {
  const first = harness(t);
  const second = harness(t);
  const admission = await first.broker.admit('action-1');
  assert.equal(admission.admitted, true);
  assert.equal(admission instanceof LaunchAuthority, false);
  await rejectsCode(
    () => first.broker.launch(admission, () => assert.fail('must not launch')),
    'INVALID_LAUNCH_AUTHORITY'
  );
  const authority = await first.broker.claim('action-1');
  assert.ok(authority instanceof LaunchAuthority);
  assert.ok(Object.isFrozen(authority));
  assert.deepEqual(Object.keys(authority), []);
  assert.throws(() => JSON.stringify(authority), { code: 'NON_SERIALIZABLE_AUTHORITY' });
  await rejectsCode(
    () => second.broker.launch(authority, () => assert.fail('must not launch')),
    'INVALID_LAUNCH_AUTHORITY'
  );
  await rejectsCode(
    () => first.broker.launch(
      Object.create(LaunchAuthority.prototype), () => assert.fail('must not launch')
    ),
    'INVALID_LAUNCH_AUTHORITY'
  );
});

test('claim is single-attempt even after backend denial', async t => {
  const h = harness(t);
  h.mutateResponse = body => { body.ok = false; body.code = 'PRIVATE_BACKEND_REASON'; };
  await rejectsCode(() => h.broker.claim('action-1'), 'BACKEND_DENIED');
  h.mutateResponse = null;
  await rejectsCode(() => h.broker.claim('action-1'), 'CLAIM_ALREADY_ATTEMPTED');
  assert.equal(h.requests.length, 1);
  assert.equal(h.closeCount, 0);
});

test('concurrent duplicate claims cannot obtain two authorities', async t => {
  const h = harness(t);
  const pending = h.broker.claim('action-1');
  await rejectsCode(() => h.broker.claim('action-1'), 'CLAIM_ALREADY_ATTEMPTED');
  assert.ok(await pending instanceof LaunchAuthority);
  assert.equal(h.requests.length, 1);
});

test('claim rejects mismatched actions and invalid launch windows', async t => {
  for (const scenario of ['digest', 'expired', 'too-long']) {
    await t.test(scenario, async t => {
      const h = harness(t);
      h.respond = (request, payload) => {
        if (request.operation !== 'execution.claim') return payload;
        if (scenario === 'digest') return { ...payload, action_digest: HASH };
        return { ...payload, expires_at_ms: scenario === 'expired' ? h.now : h.now + 15001 };
      };
      await rejectsCode(
        () => h.broker.claim('action-1'),
        scenario === 'digest' ? 'CLAIM_MISMATCH' : 'AUTHORITY_EXPIRED'
      );
      await rejectsCode(() => h.broker.claim('action-1'), 'CLAIM_ALREADY_ATTEMPTED');
    });
  }
});

test('launch verifies backend, workspace and profile before one synchronous adapter', async t => {
  const h = harness(t);
  const events = [];
  h.profileCheck = () => { events.push('profile'); return { profile_id: h.action.profile_id }; };
  h.workspaceCheck = () => { events.push('workspace'); return true; };
  const authority = await h.broker.claim('action-1');
  events.length = 0;
  const child = { syntheticChild: true };
  let launches = 0;
  assert.equal(await h.broker.launch(authority, recipe => {
    launches++;
    events.push('spawn');
    assert.ok(Object.isFrozen(recipe));
    assert.ok(Object.isFrozen(recipe.action));
    assert.ok(Object.isFrozen(recipe.profile));
    assert.equal(recipe.action.action_id, 'action-1');
    return child;
  }), child);
  assert.equal(launches, 1);
  assert.deepEqual(events, ['workspace', 'profile', 'spawn']);
  assert.deepEqual(h.requests.map(r => r.operation), ['execution.claim', 'execution.launch_check']);
  assert.deepEqual(h.requests[1].payload, {
    authorization_id: 'authorization-1',
    action_id: 'action-1',
    action_digest: h.actionDigest
  });
  await rejectsCode(
    () => h.broker.launch(authority, () => { launches++; }), 'LAUNCH_AUTHORITY_USED'
  );
  assert.equal(launches, 1);
});

test('pre-adapter failures consume authority and report definitely-not-started', async t => {
  for (const scenario of [
    'backend-check', 'workspace', 'workspace-error', 'profile', 'expired', 'adapter'
  ]) {
    await t.test(scenario, async t => {
      const h = harness(t);
      const authority = await h.broker.claim('action-1');
      if (scenario === 'backend-check') {
        h.respond = (request, payload) => request.operation === 'execution.launch_check' ?
          { ...payload, allowed: false } : payload;
      }
      if (scenario === 'workspace') h.workspaceCheck = () => false;
      if (scenario === 'workspace-error') {
        h.workspaceCheck = () => { throw new Error('private workspace detail'); };
      }
      if (scenario === 'profile') {
        h.profileCheck = () => { throw new ExecutionDenied('EXECUTABLE_CHANGED'); };
      }
      if (scenario === 'expired') h.now += 15000;
      let launches = 0;
      const adapter = scenario === 'adapter' ? null : () => { launches++; };
      await rejectsCode(() => h.broker.launch(authority, adapter), 'LAUNCH_DENIED');
      assert.equal(launches, 0);
      const receipts = h.requests.filter(r => r.operation === 'execution.receipt');
      assert.equal(receipts.length, 1);
      assert.deepEqual(receipts[0].payload, {
        authorization_id: 'authorization-1', action_id: 'action-1',
        outcome: 'definitely-not-started', raw_artifact_digest: null,
        sanitized_artifact_digest: null, truncated: false
      });
      await rejectsCode(
        () => h.broker.launch(authority, () => assert.fail('must not retry')),
        'LAUNCH_AUTHORITY_USED'
      );
    });
  }
});

test('expiry is rechecked after asynchronous workspace verification', async t => {
  const h = harness(t);
  const authority = await h.broker.claim('action-1');
  h.workspaceCheck = async () => { h.now += 15000; return true; };
  await rejectsCode(
    () => h.broker.launch(authority, () => assert.fail('expired launch')), 'LAUNCH_DENIED'
  );
  assert.equal(h.requests.at(-1).payload.outcome, 'definitely-not-started');
});

test('throwing and deferred adapters leave uncertain outcomes without safe-failure receipts', async t => {
  for (const asynchronous of [false, true]) {
    await t.test(asynchronous ? 'promise adapter' : 'throwing adapter', async t => {
      const h = harness(t);
      const authority = await h.broker.claim('action-1');
      let calls = 0;
      await rejectsCode(() => h.broker.launch(authority, () => {
        calls++;
        if (asynchronous) return Promise.resolve({ syntheticChild: true });
        throw new Error('private spawn detail');
      }), 'LAUNCH_OUTCOME_UNCERTAIN');
      assert.equal(calls, 1);
      assert.equal(h.requests.filter(r => r.operation === 'execution.receipt').length, 0);
      await rejectsCode(
        () => h.broker.receipt(authority, successfulEvidence()), 'INVALID_RECEIPT_STATE'
      );
      await rejectsCode(
        () => h.broker.launch(authority, () => { calls++; }), 'LAUNCH_AUTHORITY_USED'
      );
      assert.equal(calls, 1);
    });
  }
});

test('receipts require launched authority and valid sanitized success evidence', async t => {
  const h = harness(t);
  const authority = await h.broker.claim('action-1');
  await rejectsCode(
    () => h.broker.receipt(authority, successfulEvidence()), 'INVALID_RECEIPT_STATE'
  );
  await h.broker.launch(authority, () => ({ syntheticChild: true }));
  for (const evidence of [
    { ...successfulEvidence(), outcome: 'unknown' },
    { ...successfulEvidence(), raw_artifact_digest: null },
    { ...successfulEvidence(), truncated: true },
    { ...successfulEvidence(), sanitized_artifact_digest: null },
    { ...successfulEvidence(), extra: true }
  ]) await assert.rejects(() => h.broker.receipt(authority, evidence), ExecutionDenied);
  const result = await h.broker.receipt(authority, successfulEvidence());
  assert.deepEqual(result, { recorded: true });
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(h.requests.at(-1).payload, {
    authorization_id: 'authorization-1', action_id: 'action-1', ...successfulEvidence()
  });
  await rejectsCode(
    () => h.broker.receipt(authority, successfulEvidence()), 'INVALID_RECEIPT_STATE'
  );
});

test('denied receipts are not retried; non-success may omit sanitized evidence', async t => {
  const h = harness(t);
  const authority = await h.broker.claim('action-1');
  await h.broker.launch(authority, () => ({}));
  h.mutateResponse = (body, request) => {
    if (request.operation === 'execution.receipt') {
      body.ok = false;
      body.code = 'DENIED';
    }
  };
  const evidence = {
    outcome: 'uncertain', raw_artifact_digest: HASH,
    sanitized_artifact_digest: null, truncated: false
  };
  await rejectsCode(() => h.broker.receipt(authority, evidence), 'BACKEND_DENIED');
  await rejectsCode(() => h.broker.receipt(authority, evidence), 'INVALID_RECEIPT_STATE');
  assert.equal(h.requests.filter(r => r.operation === 'execution.receipt').length, 1);
});

test('revocation validates the response without adapter entry', async t => {
  const h = harness(t);
  assert.equal((await h.broker.revoke('action-1')).revoked, true);
  assert.deepEqual(h.requests[0].payload, { action_id: 'action-1' });
  h.respond = () => ({ revoked: 'yes' });
  await rejectsCode(() => h.broker.revoke('action-1'), 'INVALID_REVOCATION_RESULT');
});

test('private requests are serialized and monotonically sequenced', async t => {
  const h = harness(t);
  const entered = deferred();
  const release = deferred();
  h.respond = async (request, payload) => {
    if (request.sequence === 1) { entered.resolve(); await release.promise; }
    return payload;
  };
  const first = h.broker.admit('action-1');
  const second = h.broker.revoke('action-1');
  await entered.promise;
  assert.equal(h.requests.length, 1);
  release.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(h.requests.map(r => r.sequence), [1, 2]);
  assert.equal(h.requests[0].session_id, h.requests[1].session_id);
});

test('authenticated response mismatches close the session', async t => {
  const mutations = {
    session: body => { body.session_id = '0'.repeat(48); },
    sequence: body => { body.sequence++; },
    operation: body => { body.operation = 'execution.revoke'; },
    requestDigest: body => { body.request_digest = HASH; },
    payloadDigest: body => { body.payload_digest = HASH; },
    okType: body => { body.ok = 'true'; },
    code: body => { body.code = 'NOT_OK'; },
    extraField: body => { body.extra = true; },
    legacyPayloadDomain: body => {
      body.payload_digest = crypto.createHash('sha256')
        .update(Buffer.from('super-agent/execution-boundary/v1\0payload\0'))
        .update(canonicalExecutionBytes(body.payload))
        .digest('hex');
    }
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, async t => {
      const h = harness(t);
      h.mutateResponse = mutate;
      await rejectsCode(() => h.broker.admit('action-1'), 'SESSION_UNAVAILABLE');
      assert.equal(h.closeCount, 1);
      await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
      assert.equal(h.requests.length, 1);
    });
  }
});

test('bad MACs, duplicate fields and malformed UTF-8 fail closed', async t => {
  for (const scenario of ['mac', 'duplicate', 'utf8', 'transport-error']) {
    await t.test(scenario, async t => {
      const h = harness(t);
      h.wireResponse = response => {
        if (scenario === 'mac') return JSON.stringify({ ...response, mac: '0'.repeat(64) });
        if (scenario === 'duplicate') {
          return JSON.stringify(response).replace('"ok":true', '"ok":true,"ok":true');
        }
        if (scenario === 'utf8') return Buffer.from([0xff]);
        throw new Error('synthetic transport secret');
      };
      await rejectsCode(() => h.broker.admit('action-1'), 'SESSION_UNAVAILABLE');
      assert.equal(h.closeCount, 1);
    });
  }
});

test('backend denial is sanitized without closing an authenticated session', async t => {
  const h = harness(t);
  h.mutateResponse = body => { body.ok = false; body.code = 'PRIVATE_BACKEND_REASON'; };
  await rejectsCode(() => h.broker.admit('action-1'), 'BACKEND_DENIED');
  assert.equal(h.closeCount, 0);
  h.mutateResponse = null;
  assert.equal((await h.broker.admit('action-1')).admitted, true);
});

test('timeout, disconnect, transport error and key-pipe error close sessions', async t => {
  for (const scenario of ['timeout', 'disconnect', 'transport-error', 'pipe-error']) {
    await t.test(scenario, async t => {
      const h = harness(t, { requestTimeoutMs: scenario === 'timeout' ? 30 : 1000 });
      if (scenario === 'timeout') h.respond = () => new Promise(() => {});
      else if (scenario === 'disconnect') h.transport.emit('disconnect');
      else if (scenario === 'transport-error') {
        h.transport.emit('error', new Error('private transport detail'));
      } else h.keyPipe.emit('error', new Error('private key-pipe detail'));
      await rejectsCode(() => h.broker.admit('action-1'), 'SESSION_UNAVAILABLE');
      assert.equal(h.closeCount, 1);
      assert.equal(h.destroyed, true);
    });
  }
});

test('clock rollback closes the session before adapter entry', async t => {
  const h = harness(t);
  const authority = await h.broker.claim('action-1');
  h.now--;
  await rejectsCode(
    () => h.broker.launch(authority, () => assert.fail('clock rollback launch')),
    'LAUNCH_DENIED'
  );
  assert.equal(h.closeCount, 1);
  assert.equal(h.requests.length, 1);
});

// Capture tests use only synthetic emitters, protected temporary directories
// and borrowed descriptors. No subprocesses are spawned.
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function readArtifact(artifact) {
  const bytes = Buffer.alloc(artifact.byte_length);
  let offset = 0;
  while (offset < bytes.length) {
    const count = fs.readSync(artifact.fd, bytes, offset, bytes.length - offset, offset);
    assert.ok(count > 0);
    offset += count;
  }
  assert.equal(
    crypto.createHash('sha256').update(bytes).digest('hex'), artifact.sha256
  );
  return bytes;
}

function captureHarness(t, overrides = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-capture-test-'))
  );
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const child = fakeChild();
  const imports = [];
  const progress = [];
  let stops = 0;
  const completion = captureExecution(child, {
    root,
    timeoutMs: 1000,
    stopGraceMs: 20,
    stop() {
      stops++;
      queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
    },
    scrubText: text => text,
    onProgress: event => { progress.push(event); },
    async importEvidence(evidence) {
      assert.ok(Object.isFrozen(evidence));
      assert.ok(Object.isFrozen(evidence.raw));
      const raw = readArtifact(evidence.raw);
      const sanitized = evidence.sanitized ? readArtifact(evidence.sanitized) : null;
      imports.push({ evidence, raw, sanitized });
      return {
        stored: true,
        raw_artifact_digest: evidence.raw.sha256,
        sanitized_artifact_digest: evidence.sanitized ? evidence.sanitized.sha256 : null
      };
    },
    ...overrides
  });
  completion.catch(() => {});
  return {
    root, child, imports, progress, completion,
    get stops() { return stops; }
  };
}

const captureOptions = { skip: process.platform === 'win32' };

test('capture imports artifacts without returning output or paths', captureOptions, async t => {
  const h = captureHarness(t, {
    secrets: ['synthetic-secret', 'synthetic-secret-long'],
    scrubText: text => `${text} synthetic-secret`
  });
  h.child.stdout.emit('data', Buffer.from('hello synthetic-'));
  h.child.stderr.emit('data', Buffer.from('secret-long\n'));
  h.child.emit('close', 0, null);
  const result = await h.completion;
  assert.equal(h.imports.length, 1);
  assert.equal(h.imports[0].raw.toString(), 'hello synthetic-secret-long\n');
  assert.equal(h.imports[0].sanitized.toString(), 'hello [REDACTED]\n [REDACTED]');
  assert.equal(result.outcome, 'ok');
  assert.equal(result.exit_code, 0);
  assert.equal(result.sanitization, 'sanitized');
  assert.equal(result.truncated, false);
  assert.equal(h.stops, 0);
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Object.keys(result).sort(), [
    'captured_bytes', 'exit_code', 'outcome', 'raw_artifact_digest',
    'sanitization', 'sanitized_artifact_digest', 'truncated'
  ]);
  assert.deepEqual(fs.readdirSync(h.root), []);
  assert.ok(h.progress.every(Object.isFrozen));
  assert.deepEqual(Object.keys(h.progress[0]).sort(), [
    'captured_bytes', 'phase', 'truncated'
  ]);
  assert.equal(h.progress.at(-1).phase, 'captured');
  for (const imported of h.imports) {
    assert.throws(() => fs.fstatSync(imported.evidence.raw.fd), { code: 'EBADF' });
  }
});

test('capture limits combined streams and stops once', captureOptions, async t => {
  const h = captureHarness(t, { maxBytes: 5 });
  h.child.stdout.emit('data', Buffer.from('abc'));
  h.child.stderr.emit('data', Buffer.from('defgh'));
  h.child.stdout.emit('data', Buffer.from('more'));
  const result = await h.completion;
  assert.equal(result.outcome, 'truncated');
  assert.equal(result.truncated, true);
  assert.equal(result.captured_bytes, 5);
  assert.equal(h.imports[0].raw.toString(), 'abcde');
  assert.equal(h.stops, 1);
  assert.deepEqual(fs.readdirSync(h.root), []);
});

test('invalid UTF-8, patches and sanitizer failures never become successful text',
  captureOptions, async t => {
    for (const scenario of ['utf8', 'patch', 'sanitizer']) {
      await t.test(scenario, async t => {
        let scrubCalls = 0;
        const h = captureHarness(t, {
          outputClass: scenario === 'patch' ? 'patch' : 'text',
          scrubText() {
            scrubCalls++;
            throw new Error('private sanitizer detail');
          }
        });
        h.child.stdout.emit(
          'data', scenario === 'utf8' ? Buffer.from([0xff]) : Buffer.from('output')
        );
        h.child.emit('close', 0, null);
        const result = await h.completion;
        assert.equal(result.outcome, 'failed');
        assert.equal(result.sanitization, 'blocked');
        assert.equal(result.sanitized_artifact_digest, null);
        assert.equal(h.imports[0].sanitized, null);
        assert.equal(scrubCalls, scenario === 'sanitizer' ? 1 : 0);
      });
    }
  });

test('capture reports nonzero exit and contains observer exceptions', captureOptions, async t => {
  const h = captureHarness(t, {
    onProgress() { throw new Error('observer failure'); }
  });
  h.child.stderr.emit('data', Buffer.from('synthetic diagnostic'));
  h.child.emit('close', 7, null);
  const result = await h.completion;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.exit_code, 7);
  assert.equal(h.imports.length, 1);
});

test('capture timeout and child error do not produce successful evidence',
  captureOptions, async t => {
    await t.test('timeout', async t => {
      const h = captureHarness(t, { timeoutMs: 20 });
      const result = await h.completion;
      assert.equal(result.outcome, 'stopped');
      assert.equal(h.stops, 1);
    });
    await t.test('child error', async t => {
      const h = captureHarness(t);
      h.child.emit('error', new Error('private subprocess detail'));
      const result = await h.completion;
      assert.equal(result.outcome, 'uncertain');
      assert.equal(h.stops, 1);
    });
  });

test('capture rejects unavailable or unverified imports and removes spools',
  captureOptions, async t => {
    for (const unavailable of [false, true]) {
      await t.test(unavailable ? 'unavailable' : 'digest mismatch', async t => {
        const h = captureHarness(t, {
          async importEvidence() {
            if (unavailable) throw new Error('private importer detail');
            return {
              stored: true, raw_artifact_digest: '0'.repeat(64),
              sanitized_artifact_digest: null
            };
          }
        });
        h.child.stdout.emit('data', Buffer.from('output'));
        h.child.emit('close', 0, null);
        await rejectsCode(
          () => h.completion,
          unavailable ? 'EVIDENCE_IMPORT_FAILED' : 'EVIDENCE_INTEGRITY_FAILED'
        );
        assert.deepEqual(fs.readdirSync(h.root), []);
      });
    }
  });

test('Windows capture refuses unverified ACL protection', {
  skip: process.platform !== 'win32'
}, async () => {
  await rejectsCode(() => captureExecution(fakeChild(), {
    root: os.tmpdir(), stop() {}, scrubText: text => text,
    importEvidence: async () => ({})
  }), 'CAPTURE_ACL_UNVERIFIED');
});

// C1 alignment envelope-interop tests (protocol ruling §2–§3; revoke only).
/*
 * Fixed vectors supplied precomputed and Node/Python cross-checked by the task author.
 * KEY: 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff
 * SESSION_ID: 0123456789abcdef0123456789abcdef0123456789abcdef
 * Operation: execution.revoke; sequence: 1; request payload: {action_id: 'action-1'}.
 * Canonical grammar is bracketless: ASCII-sorted object keys, o<count>:,
 * s<UTF-8-byte-count>:, i<decimal>;, and t/f for booleans.
 * Digest = SHA-256("super-agent/execution-boundary/v1\0message\0" + canonical(payload)).
 * Request MAC = HMAC-SHA256(KEY, "super-agent/execution-session/v1/request\0" + canonical(5-key body)).
 * Response MAC = HMAC-SHA256(KEY, "super-agent/execution-session/v1/response\0" + canonical(8-key body)).
 * A response's request_digest echoes the verified request payload_digest, not a whole-request digest.
 * A payload canonical utf8: o1:s9:action_ids8:action-1
 * A body canonical utf8: o5:s9:operations16:execution.revokes7:payloado1:s9:action_ids8:action-1s14:payload_digests64:6c9e32082be30693e6d9a53e6c5680df8386224d539320750d4d7cc728c1941es8:sequencei1;s10:session_ids48:0123456789abcdef0123456789abcdef0123456789abcdef
 * A payload_digest: 6c9e32082be30693e6d9a53e6c5680df8386224d539320750d4d7cc728c1941e
 * A request MAC: 6d7ea1381fd8a22f345d551e3771ecaa7dd8178b0c978b56969cf82adcd0f2c8
 * B payload: {revoked: true}; canonical utf8: o1:s7:revokedt
 * B body canonical utf8: o8:s4:codes2:OKs2:okts9:operations16:execution.revokes7:payloado1:s7:revokedts14:payload_digests64:981c7f39e6b3eb675a096c3c7e6f8933cdb3f40ff32e63324c98d5c372268056s14:request_digests64:6c9e32082be30693e6d9a53e6c5680df8386224d539320750d4d7cc728c1941es8:sequencei1;s10:session_ids48:0123456789abcdef0123456789abcdef0123456789abcdef
 * B payload_digest: 981c7f39e6b3eb675a096c3c7e6f8933cdb3f40ff32e63324c98d5c372268056
 * B response MAC: 4d4650ae83638507f8955d59f1ec868b619e4a2711a6538c57e06348fc61a0e0
 * C payload: {}; canonical utf8: o0:
 * C body canonical utf8: o8:s4:codes16:EXECUTION_DENIEDs2:okfs9:operations16:execution.revokes7:payloado0:s14:payload_digests64:27c25e53dfa5dc489af55496d8a64b23fe59ac42b807fb375d7453286db20723s14:request_digests64:6c9e32082be30693e6d9a53e6c5680df8386224d539320750d4d7cc728c1941es8:sequencei1;s10:session_ids48:0123456789abcdef0123456789abcdef0123456789abcdef
 * C payload_digest: 27c25e53dfa5dc489af55496d8a64b23fe59ac42b807fb375d7453286db20723
 * C denial MAC: f33c41966492a4a291f2aa15b01a2eac711f472e7f15fa42ae27167a2c748e46
 */
test('C1 literal request, success and denial vectors have independent crypto checks', () => {
  const key = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
  const sessionId = '0123456789abcdef0123456789abcdef0123456789abcdef';
  assert.equal(key.length, 32);
  assert.match(sessionId, /^[a-f0-9]{48}$/);
  const vectors = [
    {
      payload: Buffer.from('6f313a73393a616374696f6e5f696473383a616374696f6e2d31', 'hex'),
      body: Buffer.from('6f353a73393a6f7065726174696f6e7331363a657865637574696f6e2e7265766f6b6573373a7061796c6f61646f313a73393a616374696f6e5f696473383a616374696f6e2d317331343a7061796c6f61645f6469676573747336343a3663396533323038326265333036393365366439613533653663353638306466383338363232346435333933323037353064346437636337323863313934316573383a73657175656e636569313b7331303a73657373696f6e5f69647334383a303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566', 'hex'),
      digest: '6c9e32082be30693e6d9a53e6c5680df8386224d539320750d4d7cc728c1941e',
      prefix: 'super-agent/execution-session/v1/request\0',
      mac: '6d7ea1381fd8a22f345d551e3771ecaa7dd8178b0c978b56969cf82adcd0f2c8'
    },
    {
      payload: Buffer.from('6f313a73373a7265766f6b656474', 'hex'),
      body: Buffer.from('6f383a73343a636f646573323a4f4b73323a6f6b7473393a6f7065726174696f6e7331363a657865637574696f6e2e7265766f6b6573373a7061796c6f61646f313a73373a7265766f6b6564747331343a7061796c6f61645f6469676573747336343a393831633766333965366233656236373561303936633363376536663839333363646233663430666633326536333332346339386435633337323236383035367331343a726571756573745f6469676573747336343a3663396533323038326265333036393365366439613533653663353638306466383338363232346435333933323037353064346437636337323863313934316573383a73657175656e636569313b7331303a73657373696f6e5f69647334383a303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566', 'hex'),
      digest: '981c7f39e6b3eb675a096c3c7e6f8933cdb3f40ff32e63324c98d5c372268056',
      prefix: 'super-agent/execution-session/v1/response\0',
      mac: '4d4650ae83638507f8955d59f1ec868b619e4a2711a6538c57e06348fc61a0e0'
    },
    {
      payload: Buffer.from('6f303a', 'hex'),
      body: Buffer.from('6f383a73343a636f64657331363a455845435554494f4e5f44454e49454473323a6f6b6673393a6f7065726174696f6e7331363a657865637574696f6e2e7265766f6b6573373a7061796c6f61646f303a7331343a7061796c6f61645f6469676573747336343a323763323565353364666135646334383961663535343936643861363462323366653539616334326238303766623337356437343533323836646232303732337331343a726571756573745f6469676573747336343a3663396533323038326265333036393365366439613533653663353638306466383338363232346435333933323037353064346437636337323863313934316573383a73657175656e636569313b7331303a73657373696f6e5f69647334383a303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566', 'hex'),
      digest: '27c25e53dfa5dc489af55496d8a64b23fe59ac42b807fb375d7453286db20723',
      prefix: 'super-agent/execution-session/v1/response\0',
      mac: 'f33c41966492a4a291f2aa15b01a2eac711f472e7f15fa42ae27167a2c748e46'
    }
  ];
  for (const vector of vectors) {
    assert.equal(
      crypto.createHash('sha256')
        .update('super-agent/execution-boundary/v1\0message\0', 'utf8')
        .update(vector.payload)
        .digest('hex'),
      vector.digest
    );
    assert.equal(
      crypto.createHmac('sha256', key)
        .update(vector.prefix, 'utf8')
        .update(vector.body)
        .digest('hex'),
      vector.mac
    );
  }
});

test('C1 revoke constructs exactly the six-key authenticated request', async t => {
  const h = harness(t);
  await h.broker.revoke('action-1');
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  assert.deepEqual(Object.keys(request).sort(), [
    'mac', 'operation', 'payload', 'payload_digest', 'sequence', 'session_id'
  ]);
  assert.equal(request.sequence, 1);
  assert.match(request.session_id, /^[a-f0-9]{48}$/);
  assert.equal(request.operation, 'execution.revoke');
  assert.deepEqual(Object.keys(request.payload).sort(), ['action_id']);
  assert.deepEqual({ ...request.payload }, { action_id: 'action-1' });
  assert.equal(request.payload_digest, executionDigest('message', request.payload));
});

test('C1 revoke accepts exactly the nine-key authenticated success response', async t => {
  const h = harness(t);
  let wire;
  h.wireResponse = response => {
    wire = JSON.stringify(response);
    return wire;
  };
  const result = await h.broker.revoke('action-1');
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Object.keys(result).sort(), ['revoked']);
  assert.deepEqual({ ...result }, { revoked: true });
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  const response = JSON.parse(wire);
  assert.deepEqual(Object.keys(response).sort(), [
    'code', 'mac', 'ok', 'operation', 'payload', 'payload_digest',
    'request_digest', 'sequence', 'session_id'
  ]);
  assert.equal(response.ok, true);
  assert.equal(response.code, 'OK');
  assert.equal(response.request_digest, request.payload_digest);
  assert.equal(response.payload_digest, executionDigest('message', response.payload));
  assert.equal(response.session_id, request.session_id);
  assert.equal(response.sequence, request.sequence);
  assert.equal(response.operation, request.operation);
  assert.deepEqual(Object.keys(response.payload).sort(), ['revoked']);
  assert.deepEqual({ ...response.payload }, { revoked: true });
});

test('C1 revoke response MAC corruption closes the session and blocks follow-up', async t => {
  const h = harness(t);
  h.wireResponse = response => JSON.stringify({ ...response, mac: '0'.repeat(64) });
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.closeCount, 1);
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.requests.length, 1);
  assert.equal(h.closeCount, 1);
});

test('C1 revoke valid-MAC response with wrong session closes the session', async t => {
  const h = harness(t);
  h.mutateResponse = body => { body.session_id = '0'.repeat(48); };
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.closeCount, 1);
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.requests.length, 1);
  assert.equal(h.closeCount, 1);
});

test('C1 revoke valid-MAC response with wrong sequence closes the session', async t => {
  const h = harness(t);
  h.mutateResponse = body => { body.sequence++; };
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.closeCount, 1);
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.requests.length, 1);
  assert.equal(h.closeCount, 1);
});

test('C1 revoke valid-MAC response with wrong request digest closes the session', async t => {
  const h = harness(t);
  h.mutateResponse = body => { body.request_digest = HASH; };
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.closeCount, 1);
  await rejectsCode(() => h.broker.revoke('action-1'), 'SESSION_UNAVAILABLE');
  assert.equal(h.requests.length, 1);
  assert.equal(h.closeCount, 1);
});

test('C1 B-class revoke denial preserves the session and consumes its sequence', async t => {
  const h = harness(t);
  let denialWire;
  h.mutateResponse = (body, request) => {
    if (request.operation === 'execution.revoke' && request.sequence === 1) {
      body.ok = false;
      body.code = 'EXECUTION_DENIED';
      body.payload = {};
      body.payload_digest = executionDigest('message', {});
    }
  };
  h.wireResponse = response => {
    if (!response.ok) denialWire = JSON.stringify(response);
    return JSON.stringify(response);
  };
  await rejectsCode(() => h.broker.revoke('action-1'), 'BACKEND_DENIED');
  assert.equal(h.closeCount, 0);
  const denial = JSON.parse(denialWire);
  assert.deepEqual(Object.keys(denial).sort(), [
    'code', 'mac', 'ok', 'operation', 'payload', 'payload_digest',
    'request_digest', 'sequence', 'session_id'
  ]);
  assert.equal(denial.ok, false);
  assert.equal(denial.code, 'EXECUTION_DENIED');
  assert.deepEqual(Object.keys(denial.payload).sort(), []);
  assert.deepEqual({ ...denial.payload }, {});
  assert.equal(denial.payload_digest, executionDigest('message', denial.payload));
  const result = await h.broker.revoke('action-1');
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Object.keys(result).sort(), ['revoked']);
  assert.deepEqual({ ...result }, { revoked: true });
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.requests.map(request => request.sequence), [1, 2]);
  assert.equal(h.requests[1].session_id, h.requests[0].session_id);
  assert.equal(h.closeCount, 0);
});

test('C1 revoke success round trip returns a frozen payload with six/nine-key envelopes', async t => {
  const h = harness(t);
  let wire;
  h.wireResponse = response => {
    wire = JSON.stringify(response);
    return wire;
  };
  const result = await h.broker.revoke('action-1');
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Object.keys(result).sort(), ['revoked']);
  assert.deepEqual({ ...result }, { revoked: true });
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  assert.deepEqual(Object.keys(request).sort(), [
    'mac', 'operation', 'payload', 'payload_digest', 'sequence', 'session_id'
  ]);
  assert.deepEqual(Object.keys(request.payload).sort(), ['action_id']);
  assert.deepEqual({ ...request.payload }, { action_id: 'action-1' });
  assert.equal(request.operation, 'execution.revoke');
  const response = JSON.parse(wire);
  assert.deepEqual(Object.keys(response).sort(), [
    'code', 'mac', 'ok', 'operation', 'payload', 'payload_digest',
    'request_digest', 'sequence', 'session_id'
  ]);
  assert.equal(response.ok, true);
  assert.equal(response.code, 'OK');
});
