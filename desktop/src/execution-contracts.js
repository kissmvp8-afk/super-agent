'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { TextDecoder } = require('node:util');

/*
 * Execution canonical format, version 1:
 *
 * null       n
 * false      f
 * true       t
 * integer    i<shortest signed decimal>;
 * string     s<UTF-8 byte count>:<UTF-8 bytes>
 * array      a<element count>:<concatenated encoded elements>
 * object     o<member count>:<concatenated encoded key/value pairs>
 *
 * Collections have no brackets, terminators or inter-entry separators.
 * Counts have no leading zero except zero itself.
 * Integers are safe-range integers, excluding negative zero.
 * Keys are nonempty printable ASCII U+0021–U+007E, excluding the three
 * forbidden names below, and are sorted by ASCII bytes.
 * Strings are not normalized; unpaired surrogates are rejected.
 *
 * Digest input:
 *   ASCII("super-agent/execution-boundary/v1") || NUL
 *   || ASCII(domain) || NUL || canonicalExecutionBytes(value)
 *
 * executionDigest(domain, value) requires both arguments.
 * Wire JSON must pass parseExecutionJSON before ordinary JSON parsing can
 * erase duplicate keys or numeric token spelling.
 */

const PREFIX = 'super-agent/execution-boundary/v1\0';
const DOMAINS = Object.freeze([
  'action', 'profile', 'policy', 'message', 'evidence',
  'capability', 'grant', 'denial', 'result', 'challenge'
]);
const LIMITS = Object.freeze({
  depth: 32,
  nodes: 10000,
  stringBytes: 1048576,
  documentBytes: 2097152
});
const KEY = /^[\u0021-\u007e]+$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const CAPABILITY = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class ExecutionDenied extends Error {
  constructor(code = 'EXECUTION_DENIED') {
    super(code);
    this.name = 'ExecutionDenied';
    this.code = code;
  }
}

function deny(code) {
  throw new ExecutionDenied(code);
}

function validString(value, maximum = LIMITS.stringBytes) {
  if (typeof value !== 'string') deny('INVALID_STRING');
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) deny('INVALID_UNICODE');
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      deny('INVALID_UNICODE');
    }
  }
  if (Buffer.byteLength(value, 'utf8') > maximum) deny('STRING_TOO_LARGE');
  return value;
}

function nonemptyString(value) {
  validString(value);
  if (!value.length) deny('INVALID_STRING');
  return value;
}

function validKey(key) {
  validString(key);
  if (!KEY.test(key) || FORBIDDEN_KEYS.has(key)) deny('INVALID_KEY');
}

function ownRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    deny('INVALID_OBJECT');
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) deny('INVALID_OBJECT');
  if (Object.getOwnPropertySymbols(value).length) deny('INVALID_OBJECT');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Object.keys(descriptors)) {
    validKey(key);
    const descriptor = descriptors[key];
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      deny('INVALID_OBJECT');
    }
  }
  return Object.keys(descriptors);
}

function exactKeys(value, keys) {
  const actual = ownRecord(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length ||
      actual.some((key, i) => key !== expected[i])) deny('INVALID_FIELDS');
}

function canonicalExecutionBytes(value) {
  const parts = [];
  const ancestors = new Set();
  let nodes = 0;
  let bytes = 0;

  function push(value) {
    const part = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    bytes += part.length;
    if (bytes > LIMITS.documentBytes) deny('DOCUMENT_TOO_LARGE');
    parts.push(part);
  }

  function encode(item, depth) {
    if (depth > LIMITS.depth || ++nodes > LIMITS.nodes) deny('TOO_COMPLEX');
    if (item === null) return push('n');
    if (item === false) return push('f');
    if (item === true) return push('t');
    if (typeof item === 'number') {
      if (!Number.isSafeInteger(item) || Object.is(item, -0)) {
        deny('INVALID_INTEGER');
      }
      return push(`i${item};`);
    }
    if (typeof item === 'string') {
      validString(item);
      const encoded = Buffer.from(item, 'utf8');
      push(`s${encoded.length}:`);
      return push(encoded);
    }
    if (!item || typeof item !== 'object') deny('INVALID_TYPE');
    if (ancestors.has(item)) deny('CYCLIC_VALUE');
    ancestors.add(item);
    if (Array.isArray(item)) {
      if (Object.getPrototypeOf(item) !== Array.prototype ||
          Object.getOwnPropertySymbols(item).length) deny('INVALID_ARRAY');
      const descriptors = Object.getOwnPropertyDescriptors(item);
      const keys = Object.keys(descriptors).filter(key => key !== 'length');
      if (keys.length !== item.length) deny('INVALID_ARRAY');
      for (let i = 0; i < item.length; i++) {
        const descriptor = descriptors[String(i)];
        if (!descriptor || !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')) deny('INVALID_ARRAY');
      }
      push(`a${item.length}:`);
      for (let i = 0; i < item.length; i++) {
        encode(descriptors[String(i)].value, depth + 1);
      }
    } else {
      const keys = ownRecord(item).sort();
      const descriptors = Object.getOwnPropertyDescriptors(item);
      push(`o${keys.length}:`);
      for (const key of keys) {
        encode(key, depth + 1);
        encode(descriptors[key].value, depth + 1);
      }
    }
    ancestors.delete(item);
  }

  encode(value, 0);
  return Buffer.concat(parts, bytes);
}

function executionDigest(domain, value) {
  if (arguments.length !== 2 || !DOMAINS.includes(domain)) {
    deny('INVALID_DIGEST_DOMAIN');
  }
  return crypto.createHash('sha256')
    .update(Buffer.from(`${PREFIX}${domain}\0`, 'ascii'))
    .update(canonicalExecutionBytes(value))
    .digest('hex');
}

function parseExecutionJSON(input) {
  let text;
  if (!Buffer.isBuffer(input) && typeof input !== 'string') deny('INVALID_JSON');
  if ((Buffer.isBuffer(input) ? input.length : Buffer.byteLength(input, 'utf8')) >
      LIMITS.documentBytes) deny('DOCUMENT_TOO_LARGE');
  try {
    text = Buffer.isBuffer(input) ?
      new TextDecoder('utf-8', { fatal: true }).decode(input) :
      validString(input, LIMITS.documentBytes);
  } catch {
    deny('INVALID_JSON');
  }
  let at = 0;
  let nodes = 0;

  function whitespace() {
    while (at < text.length && /[ \t\r\n]/.test(text[at])) at++;
  }

  function string() {
    const start = at++;
    let escaped = false;
    while (at < text.length) {
      const c = text[at++];
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        try {
          return validString(JSON.parse(text.slice(start, at)));
        } catch {
          deny('INVALID_JSON');
        }
      }
    }
    deny('INVALID_JSON');
  }

  function value(depth) {
    whitespace();
    if (depth > LIMITS.depth || ++nodes > LIMITS.nodes) deny('TOO_COMPLEX');
    const c = text[at];
    if (c === '"') return string();
    if (c === '{') {
      at++;
      whitespace();
      const result = Object.create(null);
      const seen = new Set();
      if (text[at] === '}') {
        at++;
        return result;
      }
      while (true) {
        whitespace();
        if (text[at] !== '"') deny('INVALID_JSON');
        const key = string();
        validKey(key);
        if (seen.has(key)) deny('DUPLICATE_KEY');
        seen.add(key);
        whitespace();
        if (text[at++] !== ':') deny('INVALID_JSON');
        result[key] = value(depth + 1);
        whitespace();
        const separator = text[at++];
        if (separator === '}') return result;
        if (separator !== ',') deny('INVALID_JSON');
      }
    }
    if (c === '[') {
      at++;
      whitespace();
      const result = [];
      if (text[at] === ']') {
        at++;
        return result;
      }
      while (true) {
        result.push(value(depth + 1));
        whitespace();
        const separator = text[at++];
        if (separator === ']') return result;
        if (separator !== ',') deny('INVALID_JSON');
      }
    }
    for (const [literal, result] of [
      ['null', null], ['true', true], ['false', false]
    ]) {
      if (text.startsWith(literal, at)) {
        at += literal.length;
        return result;
      }
    }
    const match = /^-?(?:0|[1-9][0-9]*)/.exec(text.slice(at));
    if (!match) deny('INVALID_JSON');
    at += match[0].length;
    if (/[.eE0-9]/.test(text[at] || ' ')) deny('INVALID_INTEGER');
    const result = Number(match[0]);
    if (!Number.isSafeInteger(result) || Object.is(result, -0)) {
      deny('INVALID_INTEGER');
    }
    return result;
  }

  const result = value(0);
  whitespace();
  if (at !== text.length) deny('INVALID_JSON');
  canonicalExecutionBytes(result);
  return result;
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function frozenCopy(value) {
  canonicalExecutionBytes(value);
  return freeze(parseExecutionJSON(JSON.stringify(value)));
}

function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) deny('INVALID_IDENTIFIER');
  return value;
}

function sha256(value) {
  if (typeof value !== 'string' || !SHA256.test(value)) deny('INVALID_DIGEST');
  return value;
}

function integer(value, minimum, maximum) {
  if (!Number.isSafeInteger(value) || Object.is(value, -0) ||
      value < minimum || value > maximum) deny('INVALID_INTEGER');
  return value;
}

function sortedStrings(value, pattern = CAPABILITY) {
  if (!Array.isArray(value)) deny('INVALID_ARRAY');
  canonicalExecutionBytes(value);
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string' || !pattern.test(value[i]) ||
        (i && value[i - 1] >= value[i])) deny('INVALID_SORTED_SET');
  }
  return value;
}

function boundedText(value, maximum = 256) {
  validString(value);
  if (!value.length || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    deny('INVALID_TEXT');
  }
  return value;
}

const ACTION_FIELDS = Object.freeze([
  'schema_version', 'action_id', 'request_id', 'requester_ref', 'approval_ref',
  'outline_version', 'outline_digest', 'workspace_id',
  'workspace_baseline_digest', 'task_id', 'attempt_id', 'step_id', 'kind',
  'provider', 'model', 'profile_id', 'profile_digest', 'argv_template_id',
  'input_artifact_digest', 'requested_capabilities', 'expected_output_class',
  'credential_ref'
]);

function validateActionSpec(value) {
  canonicalExecutionBytes(value);
  exactKeys(value, ACTION_FIELDS);
  if (value.schema_version !== 1) deny('UNSUPPORTED_SCHEMA');
  for (const key of [
    'action_id', 'request_id', 'workspace_id', 'task_id', 'attempt_id',
    'step_id', 'argv_template_id'
  ]) identifier(value[key]);
  for (const key of ['requester_ref', 'provider', 'model', 'profile_id']) {
    nonemptyString(value[key]);
  }
  if (!['plan', 'write', 'review', 'text', 'diagnostic'].includes(value.kind)) {
    deny('INVALID_KIND');
  }
  if (value.approval_ref === null) {
    if (value.kind !== 'diagnostic') deny('MISSING_APPROVAL_REFERENCE');
  } else {
    nonemptyString(value.approval_ref);
  }
  integer(value.outline_version, 1, Number.MAX_SAFE_INTEGER);
  for (const key of [
    'outline_digest', 'profile_digest', 'input_artifact_digest',
    'workspace_baseline_digest'
  ]) sha256(value[key]);
  sortedStrings(value.requested_capabilities);
  if (!['text', 'report', 'workspace-change', 'patch'].includes(value.expected_output_class)) {
    deny('INVALID_OUTPUT_CLASS');
  }
  if (value.credential_ref !== null &&
      (typeof value.credential_ref !== 'string' ||
       !/^credential:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.credential_ref))) {
    deny('INVALID_CREDENTIAL_REFERENCE');
  }
  // References are associations only. Diagnostic/outline authority is checked
  // by protected policy, not inferred from the existence of these references.
  return frozenCopy(value);
}

const PROFILE_FIELDS = Object.freeze([
  'schema_version', 'profile_id', 'enabled', 'provider', 'model',
  'executable_path', 'executable_sha256', 'declared_version', 'verified_version',
  'verification_expires_at_ms', 'platform', 'argv_template_id', 'argv',
  'environment_names', 'environment_policy', 'cwd_rule', 'timeout_ms',
  'output_limit_bytes', 'retry_limit', 'stop_policy', 'capabilities'
]);

function validateExecutorProfile(value) {
  canonicalExecutionBytes(value);
  exactKeys(value, PROFILE_FIELDS);
  if (value.schema_version !== 1) deny('UNSUPPORTED_SCHEMA');
  if (typeof value.enabled !== 'boolean') deny('INVALID_PROFILE');
  for (const key of ['profile_id', 'provider', 'argv_template_id']) identifier(value[key]);
  if (value.model !== null &&
      (typeof value.model !== 'string' || !MODEL.test(value.model))) deny('INVALID_MODEL');
  boundedText(value.executable_path, 4096);
  if (!path.posix.isAbsolute(value.executable_path) &&
      !path.win32.isAbsolute(value.executable_path)) deny('INVALID_EXECUTABLE_PATH');
  sha256(value.executable_sha256);
  for (const key of ['declared_version', 'verified_version']) {
    if (value[key] !== null) boundedText(value[key], 128);
  }
  integer(value.verification_expires_at_ms, 0, Number.MAX_SAFE_INTEGER);
  if (!['linux', 'darwin', 'win32'].includes(value.platform)) deny('INVALID_PLATFORM');
  if (!Array.isArray(value.argv) || value.argv.length > 64) deny('INVALID_ARGV');
  for (const argument of value.argv) boundedText(argument, 4096);
  sortedStrings(value.environment_names, /^[A-Z][A-Z0-9_]{0,79}$/);
  if (value.environment_policy !== 'minimal-v1' ||
      value.cwd_rule !== 'bound-workspace' ||
      value.retry_limit !== 0 ||
      value.stop_policy !== 'process-group-best-effort') deny('INVALID_PROFILE');
  integer(value.timeout_ms, 1, Number.MAX_SAFE_INTEGER);
  integer(value.output_limit_bytes, 1, 2 * 1024 * 1024);
  if (!Array.isArray(value.capabilities)) deny('INVALID_CAPABILITIES');
  let previous = null;
  for (const capability of value.capabilities) {
    exactKeys(capability, [
      'name', 'status', 'evidence_digest', 'expires_at_ms', 'platform'
    ]);
    nonemptyString(capability.name);
    const nameBytes = Buffer.from(capability.name, 'utf8');
    if (previous !== null && Buffer.compare(previous, nameBytes) >= 0) {
      deny('INVALID_CAPABILITIES');
    }
    previous = nameBytes;
    if (!['enforced', 'observational', 'unsupported'].includes(capability.status)) {
      deny('INVALID_CAPABILITIES');
    }
    sha256(capability.evidence_digest);
    integer(capability.expires_at_ms, 0, Number.MAX_SAFE_INTEGER);
    nonemptyString(capability.platform);
  }
  if (value.enabled &&
      (!value.declared_version || !value.verified_version ||
       !value.verification_expires_at_ms ||
       value.executable_sha256 === '0'.repeat(64))) deny('UNVERIFIED_PROFILE');
  return frozenCopy(value);
}

module.exports = {
  ExecutionDenied,
  LIMITS,
  PREFIX,
  canonicalExecutionBytes,
  executionDigest,
  parseExecutionJSON,
  validateActionSpec,
  validateExecutorProfile,
  exactKeys,
  frozenCopy,
  identifier,
  sha256,
  integer
};
