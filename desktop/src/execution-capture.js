'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const {
  ExecutionDenied,
  exactKeys,
  integer,
  sha256
} = require('./execution-contracts');

const MAX_BYTES = 2 * 1024 * 1024;

function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function refuse(code) {
  throw new ExecutionDenied(code);
}

function protectedRoot(root) {
  if (process.platform === 'win32') refuse('CAPTURE_ACL_UNVERIFIED');
  if (typeof root !== 'string' || !path.isAbsolute(root) ||
      path.resolve(root) !== root || fs.realpathSync(root) !== root) {
    refuse('INSECURE_CAPTURE_ROOT');
  }
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 ||
      (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    refuse('INSECURE_CAPTURE_ROOT');
  }
}

function writeAll(fd, buffer) {
  let at = 0;
  while (at < buffer.length) {
    const written = fs.writeSync(fd, buffer, at, buffer.length - at);
    if (written <= 0) refuse('CAPTURE_STORAGE_FAILED');
    at += written;
  }
}

function openNew(file) {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') refuse('CAPTURE_NOFOLLOW_UNAVAILABLE');
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600
  );
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
    fs.closeSync(fd);
    refuse('INSECURE_CAPTURE_FILE');
  }
  return fd;
}

function openRead(file) {
  return fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
}

function suppress(text, secrets) {
  // Longest first avoids exposing a suffix when synthetic secrets overlap.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

/*
 * Captures an already-created child. This module never spawns or retries.
 *
 * root, stop, scrubText and importEvidence are trusted-main dependencies.
 * root must not come from the renderer.
 *
 * importEvidence receives borrowed read-only file descriptors, not paths:
 * {
 *   raw: { fd, byte_length, sha256 },
 *   sanitized: { fd, byte_length, sha256 } | null,
 *   truncated, sanitization
 * }
 *
 * It must copy and verify both artifacts durably before resolving:
 * {
 *   stored: true,
 *   raw_artifact_digest: <raw sha256>,
 *   sanitized_artifact_digest: <sanitized sha256> | null
 * }
 *
 * Descriptors are valid only during that call. Its implementation must use the
 * privileged evidence path, not an ordinary renderer-accessible backend method.
 */
async function captureExecution(child, {
  root,
  maxBytes = MAX_BYTES,
  timeoutMs = 15 * 60 * 1000,
  stopGraceMs = 2000,
  stop,
  onProgress = () => {},
  scrubText,
  secrets = [],
  outputClass = 'text',
  importEvidence
} = {}) {
  let directory;
  let rawFD;
  let sanitizedFD;
  let rawReadFD;
  let sanitizedReadFD;
  try {
    integer(maxBytes, 1, MAX_BYTES);
    integer(timeoutMs, 1, 45 * 60 * 1000);
    integer(stopGraceMs, 1, 30000);
    if (!child || typeof child.once !== 'function' ||
        !child.stdout || !child.stderr ||
        typeof child.stdout.on !== 'function' ||
        typeof child.stderr.on !== 'function' ||
        typeof stop !== 'function' || typeof scrubText !== 'function' ||
        typeof importEvidence !== 'function' || typeof onProgress !== 'function' ||
        !Array.isArray(secrets) ||
        secrets.some(secret => typeof secret !== 'string' || !secret.length) ||
        !['text', 'report', 'workspace-change', 'patch'].includes(outputClass)) {
      refuse('INVALID_CAPTURE_CONFIGURATION');
    }
    protectedRoot(root);
    directory = fs.mkdtempSync(path.join(root, 'execution-'));
    fs.chmodSync(directory, 0o700);
    const rawPath = path.join(directory, 'raw');
    const sanitizedPath = path.join(directory, 'sanitized');
    rawFD = openNew(rawPath);

    let stored = 0;
    let truncated = false;
    let storageFailed = false;
    let stopped = false;
    let timedOut = false;
    let processError = false;
    let settled = false;
    let deadline;
    let grace;
    let finish;
    const chunks = [];

    function progress(phase) {
      try {
        onProgress(Object.freeze({
          phase,
          captured_bytes: stored,
          truncated
        }));
      } catch {
        // A UI observer is not allowed to interrupt evidence capture.
      }
    }

    function requestStop() {
      if (stopped) return;
      stopped = true;
      try { stop(); } catch { processError = true; }
      grace = setTimeout(() => finish(null, null, true), stopGraceMs);
    }

    function data(chunk) {
      if (settled) return;
      if (!Buffer.isBuffer(chunk) || storageFailed) {
        processError = true;
        requestStop();
        return;
      }
      const remaining = maxBytes - stored;
      const accepted = chunk.subarray(0, Math.max(0, remaining));
      if (accepted.length) {
        try {
          writeAll(rawFD, accepted);
          chunks.push(Buffer.from(accepted));
          stored += accepted.length;
        } catch {
          storageFailed = true;
          requestStop();
        }
      }
      if (chunk.length > accepted.length) {
        truncated = true;
        requestStop();
      }
      progress('capturing');
    }

    const completion = new Promise(resolve => {
      finish = (code, signal, uncertain = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(grace);
        resolve({ code, signal, uncertain });
      };
      child.stdout.on('data', data);
      child.stderr.on('data', data);
      child.stdout.on('error', streamError);
      child.stderr.on('error', streamError);
      child.once('error', childError);
      child.once('close', closed);
      deadline = setTimeout(() => {
        timedOut = true;
        requestStop();
      }, timeoutMs);
    });

    function streamError() {
      processError = true;
      requestStop();
    }

    function childError() {
      processError = true;
      requestStop();
    }

    function closed(code, signal) {
      finish(code, signal);
    }

    progress('capturing');
    const completionResult = await completion;
    child.stdout.removeListener('data', data);
    child.stderr.removeListener('data', data);
    // Keep harmless error handlers installed in case a stopped child emits late.
    child.removeListener('close', closed);
    if (storageFailed) refuse('CAPTURE_STORAGE_FAILED');

    fs.fsyncSync(rawFD);
    fs.closeSync(rawFD);
    rawFD = undefined;
    const raw = Buffer.concat(chunks, stored);
    const rawDigest = digest(raw);

    let sanitized = null;
    let sanitization = 'blocked';
    // Never silently rewrite a patch and present it as an executable patch.
    if (outputClass !== 'patch') {
      try {
        let text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        text = suppress(text, secrets);
        text = scrubText(text);
        if (typeof text !== 'string') refuse('INVALID_SANITIZER_RESULT');
        text = suppress(text, secrets);
        sanitized = Buffer.from(text, 'utf8');
        if (sanitized.length > maxBytes) refuse('SANITIZED_OUTPUT_TOO_LARGE');
        sanitization = 'sanitized';
      } catch {
        sanitized = null;
        sanitization = 'blocked';
      }
    }

    if (sanitized !== null) {
      sanitizedFD = openNew(sanitizedPath);
      writeAll(sanitizedFD, sanitized);
      fs.fsyncSync(sanitizedFD);
      fs.closeSync(sanitizedFD);
      sanitizedFD = undefined;
    }
    rawReadFD = openRead(rawPath);
    if (sanitized !== null) sanitizedReadFD = openRead(sanitizedPath);
    const sanitizedDigest = sanitized === null ? null : digest(sanitized);

    // Verify the spool has not changed before handing its descriptor off.
    if (fs.fstatSync(rawReadFD).size !== raw.length ||
        digest(fs.readFileSync(rawReadFD)) !== rawDigest) {
      refuse('CAPTURE_INTEGRITY_FAILED');
    }
    // readFileSync(fd) advances its offset. Importers read from explicit offset 0.
    let imported;
    try {
      imported = await importEvidence(Object.freeze({
        raw: Object.freeze({
          fd: rawReadFD,
          byte_length: raw.length,
          sha256: rawDigest
        }),
        sanitized: sanitized === null ? null : Object.freeze({
          fd: sanitizedReadFD,
          byte_length: sanitized.length,
          sha256: sanitizedDigest
        }),
        truncated,
        sanitization
      }));
    } catch {
      refuse('EVIDENCE_IMPORT_FAILED');
    }
    exactKeys(imported, [
      'stored', 'raw_artifact_digest', 'sanitized_artifact_digest'
    ]);
    sha256(imported.raw_artifact_digest);
    if (imported.sanitized_artifact_digest !== null) {
      sha256(imported.sanitized_artifact_digest);
    }
    if (imported.stored !== true ||
        imported.raw_artifact_digest !== rawDigest ||
        imported.sanitized_artifact_digest !== sanitizedDigest) {
      refuse('EVIDENCE_INTEGRITY_FAILED');
    }

    const exitCode = Number.isSafeInteger(completionResult.code) ?
      completionResult.code : null;
    let outcome = 'failed';
    if (completionResult.uncertain || processError) outcome = 'uncertain';
    else if (truncated) outcome = 'truncated';
    else if (timedOut) outcome = 'stopped';
    else if (exitCode === 0 && sanitized !== null && !completionResult.signal) outcome = 'ok';
    progress('captured');

    // No raw text, sanitized text, spool path, subprocess exception, or signal
    // string is returned. UI/export must fetch an allowlisted sanitized artifact.
    return Object.freeze({
      outcome,
      exit_code: exitCode,
      captured_bytes: stored,
      truncated,
      sanitization,
      raw_artifact_digest: rawDigest,
      sanitized_artifact_digest: sanitizedDigest
    });
  } catch (error) {
    if (error instanceof ExecutionDenied) throw error;
    throw new ExecutionDenied('CAPTURE_FAILED');
  } finally {
    for (const fd of [rawFD, sanitizedFD, rawReadFD, sanitizedReadFD]) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
      }
    }
    if (directory) {
      try { fs.rmSync(directory, { recursive: true, force: true }); } catch {
        // Any leftover remains in the protected root; never report its path.
      }
    }
  }
}

module.exports = { captureExecution };
