'use strict';

const crypto = require('node:crypto');
const {
  ExecutionDenied,
  canonicalExecutionBytes,
  executionDigest,
  parseExecutionJSON,
  validateActionSpec,
  exactKeys,
  frozenCopy,
  identifier,
  sha256,
  integer
} = require('./execution-contracts');

const REQUEST_PREFIX = Buffer.from('super-agent/execution-session/v1/request\0');
const RESPONSE_PREFIX = Buffer.from('super-agent/execution-session/v1/response\0');
const AUTHORITIES = new WeakMap();
const PRIVATE = new WeakMap();
const AUTHORITY_TOKEN = Object.freeze({});
const MAX_CONFIRMATION_MS = 120000;
const MAX_LAUNCH_MS = 15000;

function denied(code) {
  throw new ExecutionDenied(code);
}

function mac(key, prefix, value) {
  return crypto.createHmac('sha256', key)
    .update(prefix)
    .update(canonicalExecutionBytes(value))
    .digest('hex');
}

function equalHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' ||
      !/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/*
 * Trusted transport contract:
 *
 * - keyPipe is a dedicated inherited writable pipe to the protected backend.
 *   This module writes exactly 32 random bytes and closes its writing end.
 *   It is not stdin, argv, an environment variable, or the ordinary JSON pipe.
 * - transport.request(wireJSON) returns one complete response JSON string/Buffer.
 * - transport is an EventEmitter emitting "disconnect" or "error" on loss.
 * - transport.close() closes only this private backend session.
 *
 * Trusted startup owns construction and backend spawning. No renderer IPC
 * should expose this constructor or a generic transport.request proxy.
 */
class PrivateSession {
  constructor({ keyPipe, transport, requestTimeoutMs }) {
    if (!keyPipe || typeof keyPipe.end !== 'function' ||
        typeof keyPipe.once !== 'function' ||
        !transport || typeof transport.request !== 'function' ||
        typeof transport.on !== 'function' ||
        typeof transport.close !== 'function') denied('INVALID_PRIVATE_TRANSPORT');
    integer(requestTimeoutMs, 1, 60000);
    this.transport = transport;
    this.keyPipe = keyPipe;
    this.key = crypto.randomBytes(32);
    this.id = crypto.randomBytes(24).toString('hex');
    this.sequence = 0;
    this.closed = false;
    this.timeout = requestTimeoutMs;
    this.tail = Promise.resolve();

    transport.on('disconnect', () => this.close());
    transport.on('error', () => this.close());
    keyPipe.once('error', () => this.close());

    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
        reject(new ExecutionDenied('SESSION_UNAVAILABLE'));
      }, this.timeout);
      keyPipe.end(Buffer.from(this.key), error => {
        clearTimeout(timer);
        if (error || this.closed) {
          this.close();
          reject(new ExecutionDenied('SESSION_UNAVAILABLE'));
        } else {
          resolve();
        }
      });
    });
    this.ready.catch(() => {});
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.key.fill(0);
    try { this.keyPipe.destroy(); } catch {}
    try { this.transport.close(); } catch {}
  }

  call(operation, payload) {
    const run = () => this.exchange(operation, payload);
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => {});
    return result;
  }

  async exchange(operation, payload) {
    if (this.closed) denied('SESSION_UNAVAILABLE');
    await this.ready;
    if (this.closed) denied('SESSION_UNAVAILABLE');
    const safePayload = frozenCopy(payload);
    const body = {
      session_id: this.id,
      sequence: ++this.sequence,
      operation,
      payload_digest: executionDigest('message', safePayload),
      payload: safePayload
    };
    const request = { ...body, mac: mac(this.key, REQUEST_PREFIX, body) };
    let timer;
    try {
      const wire = await Promise.race([
        Promise.resolve().then(() => this.transport.request(JSON.stringify(request))),
        new Promise((resolve, reject) => {
          timer = setTimeout(
            () => reject(new ExecutionDenied('SESSION_UNAVAILABLE')),
            this.timeout
          );
        })
      ]);
      if (this.closed) denied('SESSION_UNAVAILABLE');
      const response = parseExecutionJSON(wire);
      exactKeys(response, [
        'session_id', 'sequence', 'operation', 'request_digest',
        'ok', 'code', 'payload', 'payload_digest', 'mac'
      ]);
      const responseBody = {
        session_id: response.session_id,
        sequence: response.sequence,
        operation: response.operation,
        request_digest: response.request_digest,
        ok: response.ok,
        code: response.code,
        payload: response.payload,
        payload_digest: response.payload_digest
      };
      if (response.session_id !== this.id ||
          response.sequence !== body.sequence ||
          response.operation !== operation ||
          response.request_digest !== body.payload_digest ||
          typeof response.ok !== 'boolean' ||
          typeof response.code !== 'string' ||
          !/^[A-Z][A-Z0-9_]{0,63}$/.test(response.code) ||
          !equalHex(response.payload_digest, executionDigest('message', response.payload)) ||
          !equalHex(response.mac, mac(this.key, RESPONSE_PREFIX, responseBody))) {
        denied('SESSION_PROTOCOL_ERROR');
      }
      if (!response.ok) denied('BACKEND_DENIED');
      if (response.code !== 'OK') denied('SESSION_PROTOCOL_ERROR');
      return frozenCopy(response.payload);
    } catch (error) {
      if (error instanceof ExecutionDenied && error.code === 'BACKEND_DENIED') {
        throw error;
      }
      this.close();
      denied('SESSION_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }
}

class LaunchAuthority {
  constructor(token, state) {
    if (token !== AUTHORITY_TOKEN) denied('INVALID_LAUNCH_AUTHORITY');
    AUTHORITIES.set(this, state);
    Object.freeze(this);
  }

  toJSON() {
    denied('NON_SERIALIZABLE_AUTHORITY');
  }
}

function stateOf(broker) {
  const state = PRIVATE.get(broker);
  if (!state) denied('INVALID_BROKER');
  return state;
}

function currentTime(state) {
  const now = state.clock();
  integer(now, 1, Number.MAX_SAFE_INTEGER);
  if (now < state.lastTime) {
    state.session.close();
    denied('CLOCK_ANOMALY');
  }
  state.lastTime = now;
  return now;
}

function requireEnabled(state) {
  if (state.codeGate !== true) denied('CODE_GATE_DISABLED');
  if (state.session.closed) denied('SESSION_UNAVAILABLE');
}

function requireWindow(expires, now, maximum) {
  integer(expires, 1, Number.MAX_SAFE_INTEGER);
  if (expires <= now || expires - now > maximum) denied('AUTHORITY_EXPIRED');
}

function requireAuthority(broker, authority) {
  const state = AUTHORITIES.get(authority);
  if (!state || state.owner !== broker) denied('INVALID_LAUNCH_AUTHORITY');
  return state;
}

class ExecutionBroker {
  constructor({
    keyPipe,
    transport,
    profiles,
    showConfirmation,
    checkWorkspace,
    codeGate = false,
    clock = Date.now,
    requestTimeoutMs = 10000
  } = {}) {
    if (!profiles || typeof profiles.check !== 'function' ||
        typeof showConfirmation !== 'function' ||
        typeof checkWorkspace !== 'function' ||
        typeof clock !== 'function' ||
        typeof codeGate !== 'boolean') denied('INVALID_BROKER_CONFIGURATION');
    const session = new PrivateSession({ keyPipe, transport, requestTimeoutMs });
    PRIVATE.set(this, {
      session, profiles, showConfirmation, checkWorkspace, codeGate, clock,
      lastTime: 0,
      claimedActions: new Set()
    });
    Object.freeze(this);
  }

  close() {
    stateOf(this).session.close();
  }

  async confirm(actionId) {
    const state = stateOf(this);
    requireEnabled(state);
    identifier(actionId);
    const challenge = await state.session.call('execution.prepare_confirmation', {
      action_id: actionId
    });
    exactKeys(challenge, [
      'challenge_id', 'action', 'action_digest',
      'policy_digest', 'scope', 'expires_at_ms'
    ]);
    identifier(challenge.challenge_id);
    sha256(challenge.action_digest);
    sha256(challenge.policy_digest);
    const action = validateActionSpec(challenge.action);
    if (action.action_id !== actionId ||
        executionDigest('action', action) !== challenge.action_digest ||
        challenge.scope !== 'one-action') denied('CHALLENGE_MISMATCH');
    requireWindow(challenge.expires_at_ms, currentTime(state), MAX_CONFIRMATION_MS);
    const profile = state.profiles.check(action);

    // Native trusted-main dialog only; no renderer/phone-provided answer.
    const details = frozenCopy({
      challenge,
      profile,
      warning: 'One action only. Revocation cannot undo an already started process.'
    });
    let approved;
    try {
      approved = await state.showConfirmation(details);
    } catch {
      denied('CONFIRMATION_UNAVAILABLE');
    }
    if (approved !== true && approved !== false) denied('INVALID_CONFIRMATION_RESULT');
    requireEnabled(state);
    requireWindow(challenge.expires_at_ms, currentTime(state), MAX_CONFIRMATION_MS);
    state.profiles.check(action);
    const issued = await state.session.call('execution.issue_grant', {
      challenge_id: challenge.challenge_id,
      action_digest: challenge.action_digest,
      policy_digest: challenge.policy_digest,
      approved
    });
    exactKeys(issued, ['issued', 'action_id', 'action_digest']);
    if (issued.issued !== approved ||
        issued.action_id !== actionId ||
        issued.action_digest !== challenge.action_digest) denied('ISSUANCE_MISMATCH');
    return frozenCopy({ issued: issued.issued, action_id: actionId });
  }

  async admit(actionId) {
    const state = stateOf(this);
    requireEnabled(state);
    identifier(actionId);
    const result = await state.session.call('execution.admit', { action_id: actionId });
    exactKeys(result, ['action_id', 'admitted']);
    if (result.action_id !== actionId || typeof result.admitted !== 'boolean') {
      denied('ADMISSION_MISMATCH');
    }
    // Admission deliberately returns no LaunchAuthority.
    return frozenCopy(result);
  }

  async claim(actionId) {
    const state = stateOf(this);
    requireEnabled(state);
    identifier(actionId);
    if (state.claimedActions.has(actionId)) denied('CLAIM_ALREADY_ATTEMPTED');
    // Never retry a possibly committed claim after an ambiguous response.
    state.claimedActions.add(actionId);
    const claim = await state.session.call('execution.claim', { action_id: actionId });
    exactKeys(claim, [
      'action', 'action_digest', 'policy_digest',
      'authorization_id', 'expires_at_ms'
    ]);
    const action = validateActionSpec(claim.action);
    identifier(claim.authorization_id);
    sha256(claim.action_digest);
    sha256(claim.policy_digest);
    if (action.action_id !== actionId ||
        executionDigest('action', action) !== claim.action_digest) {
      denied('CLAIM_MISMATCH');
    }
    requireWindow(claim.expires_at_ms, currentTime(state), MAX_LAUNCH_MS);
    state.profiles.check(action);
    return new LaunchAuthority(AUTHORITY_TOKEN, {
      owner: this,
      action,
      digest: claim.action_digest,
      policyDigest: claim.policy_digest,
      authorizationId: claim.authorization_id,
      expires: claim.expires_at_ms,
      used: false,
      launched: false,
      receiptAttempted: false
    });
  }

  async launch(authority, spawnAdapter) {
    const state = stateOf(this);
    const launch = requireAuthority(this, authority);
    if (launch.used) denied('LAUNCH_AUTHORITY_USED');
    launch.used = true;
    let adapterEntered = false;
    try {
      requireEnabled(state);
      if (typeof spawnAdapter !== 'function') denied('INVALID_LAUNCH_ADAPTER');
      requireWindow(launch.expires, currentTime(state), MAX_LAUNCH_MS);
      const check = await state.session.call('execution.launch_check', {
        authorization_id: launch.authorizationId,
        action_id: launch.action.action_id,
        action_digest: launch.digest
      });
      exactKeys(check, [
        'allowed', 'authorization_id', 'action_digest', 'policy_digest'
      ]);
      if (check.allowed !== true ||
          check.authorization_id !== launch.authorizationId ||
          check.action_digest !== launch.digest ||
          check.policy_digest !== launch.policyDigest) denied('LAUNCH_CHECK_DENIED');

      let workspaceOK;
      try {
        workspaceOK = await state.checkWorkspace(launch.action);
      } catch {
        denied('WORKSPACE_CHANGED');
      }
      if (workspaceOK !== true) denied('WORKSPACE_CHANGED');
      // Profile/executable verification follows asynchronous workspace checking.
      const profile = state.profiles.check(launch.action);
      requireEnabled(state);
      requireWindow(launch.expires, currentTime(state), MAX_LAUNCH_MS);
      adapterEntered = true;
      const result = spawnAdapter(frozenCopy({ action: launch.action, profile }));
      // Exactly one synchronous spawn, shell:false, pinned recipe; no deferral.
      if (result && typeof result.then === 'function') denied('ASYNC_LAUNCH_ADAPTER');
      launch.launched = true;
      return result;
    } catch {
      if (!adapterEntered && !state.session.closed) {
        try {
          await state.session.call('execution.receipt', {
            authorization_id: launch.authorizationId,
            action_id: launch.action.action_id,
            outcome: 'definitely-not-started',
            raw_artifact_digest: null,
            sanitized_artifact_digest: null,
            truncated: false
          });
        } catch {
          // Durable intent remains unresolved if the receipt is unavailable.
        }
      }
      denied(adapterEntered ? 'LAUNCH_OUTCOME_UNCERTAIN' : 'LAUNCH_DENIED');
    }
  }

  async receipt(authority, evidence) {
    const state = stateOf(this);
    const launch = requireAuthority(this, authority);
    requireEnabled(state);
    if (!launch.launched || launch.receiptAttempted) denied('INVALID_RECEIPT_STATE');
    exactKeys(evidence, [
      'outcome', 'raw_artifact_digest', 'sanitized_artifact_digest', 'truncated'
    ]);
    if (!['ok', 'failed', 'stopped', 'uncertain', 'truncated'].includes(evidence.outcome) ||
        typeof evidence.truncated !== 'boolean') denied('INVALID_RECEIPT');
    sha256(evidence.raw_artifact_digest);
    if (evidence.sanitized_artifact_digest !== null) {
      sha256(evidence.sanitized_artifact_digest);
    }
    if (evidence.outcome === 'ok' &&
        (evidence.truncated || evidence.sanitized_artifact_digest === null)) {
      denied('INVALID_SUCCESS_RECEIPT');
    }
    launch.receiptAttempted = true;
    const result = await state.session.call('execution.receipt', {
      authorization_id: launch.authorizationId,
      action_id: launch.action.action_id,
      ...frozenCopy(evidence)
    });
    exactKeys(result, ['recorded']);
    if (result.recorded !== true) denied('RECEIPT_NOT_RECORDED');
    return Object.freeze({ recorded: true });
  }

  async revoke(actionId) {
    const state = stateOf(this);
    requireEnabled(state);
    identifier(actionId);
    const result = await state.session.call('execution.revoke', { action_id: actionId });
    exactKeys(result, ['revoked']);
    if (typeof result.revoked !== 'boolean') denied('INVALID_REVOCATION_RESULT');
    return frozenCopy(result);
  }
}

module.exports = { ExecutionBroker, LaunchAuthority };
