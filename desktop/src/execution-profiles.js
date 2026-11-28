'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ExecutionDenied,
  executionDigest,
  validateActionSpec,
  validateExecutorProfile,
  frozenCopy,
  integer
} = require('./execution-contracts');

const RECIPES = frozenCopy({
  'codex.read-only.v1': {
    provider: 'codex',
    kinds: ['plan', 'review', 'text'],
    argv: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'],
    input: 'stdin',
    shell: false
  },
  'codex.workspace-write.v1': {
    provider: 'codex',
    kinds: ['write'],
    argv: ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-'],
    input: 'stdin',
    shell: false
  }
});

const DISPOSITIONS = frozenCopy({
  codex: {
    disposition: 'disabled-pending-verification',
    reason: 'Executable, version, platform isolation and evidence are unverified.'
  },
  claude: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  antigravity: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  kimi: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  grok: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  deepseek: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  glm: { disposition: 'disabled', reason: 'Outside the v1 pilot.' },
  github: { disposition: 'disabled', reason: 'All pilot GitHub mutations are disabled.' },
  research: { disposition: 'outside-pilot', reason: 'Unreachable from pilot execution.' }
});

function unverifiedCapability(name, platform, status = 'unsupported') {
  // This digest binds a local declaration of missing verification, not an
  // enforcement claim or a stored verification artifact. Expiry is already past.
  const declaration = {
    name,
    status,
    platform,
    reason: 'Checked-in unverified declaration; no enforcement verification.'
  };
  return {
    name,
    status,
    evidence_digest: executionDigest('evidence', declaration),
    expires_at_ms: 0,
    platform
  };
}

function unverifiedCodex(platform = process.platform) {
  const target = ['linux', 'darwin', 'win32'].includes(platform) ? platform : 'linux';
  return validateExecutorProfile({
    schema_version: 1,
    profile_id: 'codex.read-only.unverified.v1',
    enabled: false,
    provider: 'codex',
    model: null,
    executable_path: target === 'win32' ?
      'C:\\UNVERIFIED\\codex.exe' : '/UNVERIFIED/codex',
    // Explicit disabled-record sentinel, NOT a measured executable hash.
    // Enabled records reject it and require real byte verification.
    executable_sha256: '0'.repeat(64),
    declared_version: null,
    verified_version: null,
    verification_expires_at_ms: 0,
    platform: target,
    argv_template_id: 'codex.read-only.v1',
    argv: RECIPES['codex.read-only.v1'].argv,
    environment_names: [],
    environment_policy: 'minimal-v1',
    cwd_rule: 'bound-workspace',
    timeout_ms: 15 * 60 * 1000,
    output_limit_bytes: 2 * 1024 * 1024,
    retry_limit: 0,
    stop_policy: 'process-group-best-effort',
    capabilities: [
      unverifiedCapability('filesystem.read', target),
      unverifiedCapability('filesystem.write.workspace', target),
      unverifiedCapability('network.denied', target),
      unverifiedCapability('process.stop', target, 'observational')
    ]
  });
}

function refuse(code) {
  throw new ExecutionDenied(code);
}

function executableDigest(file) {
  let fd;
  try {
    if (typeof fs.constants.O_NOFOLLOW !== 'number' ||
        !path.isAbsolute(file) || path.resolve(file) !== file ||
        fs.realpathSync(file) !== file) refuse('EXECUTABLE_PATH_UNVERIFIED');
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 ||
        before.size > 128 * 1024 * 1024 ||
        (process.platform !== 'win32' &&
          ((before.mode & 0o022) !== 0 || (before.mode & 0o111) === 0))) {
      refuse('EXECUTABLE_UNSAFE');
    }
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (true) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
      if (!count) break;
      offset += count;
      if (offset > 128 * 1024 * 1024) refuse('EXECUTABLE_UNSAFE');
      hash.update(buffer.subarray(0, count));
    }
    const after = fs.fstatSync(fd);
    const named = fs.lstatSync(file);
    if (before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs || named.isSymbolicLink() ||
        named.dev !== after.dev || named.ino !== after.ino) {
      refuse('EXECUTABLE_CHANGED');
    }
    return hash.digest('hex');
  } catch (error) {
    if (error instanceof ExecutionDenied) throw error;
    refuse('EXECUTABLE_UNVERIFIED');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/*
 * Trusted-startup configuration only; never renderer data.
 * Default records are disabled. No version probes are executed.
 *
 * Existing recipes are model-unbound (profile.model === null). Frozen actions
 * require a nonempty model, so these recipes cannot currently pass model binding.
 * Do not silently drop that comparison or add an unreviewed model substitution.
 */
function createProfileRegistry({
  profiles = [unverifiedCodex()],
  platform = process.platform,
  clock = Date.now,
  inspectExecutable = executableDigest
} = {}) {
  if (!Array.isArray(profiles) || typeof clock !== 'function' ||
      typeof inspectExecutable !== 'function') refuse('INVALID_PROFILE_REGISTRY');
  const records = new Map();
  for (const source of profiles) {
    const profile = validateExecutorProfile(source);
    if (records.has(profile.profile_id)) refuse('DUPLICATE_PROFILE');
    if (profile.provider !== 'codex') refuse('PROVIDER_DISABLED');
    const recipe = RECIPES[profile.argv_template_id];
    if (!recipe || JSON.stringify(recipe.argv) !== JSON.stringify(profile.argv) ||
        profile.model !== null) refuse('UNSUPPORTED_RECIPE');
    records.set(profile.profile_id, profile);
  }
  let previousTime = 0;

  return Object.freeze({
    list() {
      return frozenCopy([...records.values()]);
    },

    check(source) {
      const action = validateActionSpec(source);
      const profile = records.get(action.profile_id);
      if (!profile || !profile.enabled) refuse('PROFILE_DISABLED');
      const now = clock();
      integer(now, 1, Number.MAX_SAFE_INTEGER);
      if (now < previousTime) refuse('CLOCK_ANOMALY');
      previousTime = now;
      if (profile.platform !== platform) refuse('PROFILE_PLATFORM_MISMATCH');
      if (profile.platform === 'win32') refuse('WINDOWS_ISOLATION_UNVERIFIED');
      if (profile.verification_expires_at_ms <= now) refuse('PROFILE_EVIDENCE_EXPIRED');
      if (executionDigest('profile', profile) !== action.profile_digest ||
          profile.provider !== action.provider ||
          profile.model !== action.model ||
          profile.argv_template_id !== action.argv_template_id) {
        refuse('PROFILE_BINDING_MISMATCH');
      }
      const recipe = RECIPES[profile.argv_template_id];
      if (!recipe.kinds.includes(action.kind)) refuse('UNSUPPORTED_RECIPE');
      if (action.credential_ref !== null) refuse('CREDENTIAL_ADAPTER_UNAVAILABLE');
      for (const requested of action.requested_capabilities) {
        const evidence = profile.capabilities.find(item => item.name === requested);
        if (!evidence || evidence.status !== 'enforced' ||
            !evidence.evidence_digest || evidence.expires_at_ms <= now ||
            evidence.platform !== platform) refuse('CAPABILITY_UNSUPPORTED');
      }
      let actual;
      try {
        actual = inspectExecutable(profile.executable_path);
      } catch {
        refuse('EXECUTABLE_UNVERIFIED');
      }
      if (actual !== profile.executable_sha256) refuse('EXECUTABLE_CHANGED');
      return profile;
    }
  });
}

module.exports = {
  RECIPES,
  DISPOSITIONS,
  unverifiedCodex,
  createProfileRegistry
};
