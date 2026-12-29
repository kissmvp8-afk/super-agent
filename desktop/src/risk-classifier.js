'use strict';
// Background Risk Classifier (#22):
// Deterministically classifies file-change deliveries and local include paths into three tiers
// (`safe` | `caution` | `redline`) and maps them to permits.js categories without ever weakening red lines.

const SENSITIVE_PATTERNS = [
  /(?:^|\/)\.env(?:\.|$)/i,
  /(?:^|\/)(?:secrets?|credentials?)(?:\.|\/|$)/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i,
  /(?:^|\/)id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$/i,
  /(?:^|\/)\.npmrc$/i,
  /(?:^|\/)\.pypirc$/i,
  /(?:^|\/)\.netrc$/i,
];

const INFRA_REDLINE_PATTERNS = [
  /^\.github\/workflows\//i,
  /^\.git\//i,
];

const CAUTION_PATTERNS = [
  /(?:^|\/)package(?:-lock)?\.json$/i,
  /(?:^|\/)(?:pnpm-lock\.yaml|yarn\.lock)$/i,
  /(?:^|\/)(?:requirements\.txt|pyproject\.toml|poetry\.lock)$/i,
  /(?:^|\/)(?:Dockerfile|docker-compose\.ya?ml)$/i,
  /(?:^|\/)\.super-agent\/gates\.json$/i,
];

const LARGE_BLAST_RADIUS = 25;

function norm(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isSensitivePath(rel) {
  const p = norm(rel);
  if (!p) return false;
  return SENSITIVE_PATTERNS.some(rx => rx.test(p));
}

function isInfraRedline(rel) {
  const p = norm(rel);
  if (!p) return false;
  return INFRA_REDLINE_PATTERNS.some(rx => rx.test(p));
}

function isCautionPath(rel) {
  const p = norm(rel);
  if (!p) return false;
  return CAUTION_PATTERNS.some(rx => rx.test(p));
}

// Classify a workspace delivery file list (`[{ status: 'A'|'M'|'D', path }]`).
// Returns { level: 'safe'|'caution'|'redline', permitCategory: 'delete'|'secrets'|'apply', reasons, summary, counts }.
function classifyDelivery(files = []) {
  const list = Array.isArray(files) ? files : [];
  const deleted = [];
  const sensitive = [];
  const infra = [];
  const caution = [];

  for (const f of list) {
    const p = norm(f && f.path);
    if (!p) continue;
    if (f.status === 'D') deleted.push(p);
    if (isSensitivePath(p)) sensitive.push(p);
    if (isInfraRedline(p)) infra.push(p);
    if (isCautionPath(p)) caution.push(p);
  }

  const reasons = [];
  let level = 'safe';
  let permitCategory = 'apply';

  if (sensitive.length) {
    level = 'redline';
    permitCategory = 'secrets';
    reasons.push('触及敏感配置或密钥文件：' + sensitive.slice(0, 3).join('、'));
  }
  if (deleted.length) {
    level = 'redline';
    permitCategory = 'delete';
    reasons.push('包含删除 ' + deleted.length + ' 个文件：' + deleted.slice(0, 3).join('、'));
  }
  if (infra.length) {
    level = 'redline';
    if (permitCategory === 'apply') permitCategory = 'irreversible';
    reasons.push('修改了 CI / 仓库关键配置：' + infra.slice(0, 3).join('、'));
  }

  if (level !== 'redline') {
    if (caution.length) {
      level = 'caution';
      reasons.push('改动了依赖或构建配置：' + caution.slice(0, 3).join('、'));
    }
    if (list.length > LARGE_BLAST_RADIUS) {
      level = 'caution';
      reasons.push('本次改动范围较大（共 ' + list.length + ' 个文件）');
    }
  }

  const summary = level === 'redline'
    ? '高风险红线（必须人工确认）：' + reasons.join('；')
    : level === 'caution'
      ? '需留意变更：' + reasons.join('；')
      : '常规安全变更（无删除、无敏感文件，共 ' + list.length + ' 个文件）';

  return {
    level,
    permitCategory,
    reasons,
    summary,
    counts: { total: list.length, deleted: deleted.length, sensitive: sensitive.length, caution: caution.length },
  };
}

// Review risk is stricter than the permission to copy a file. Keep the latter's three existing tiers unchanged.
const REVIEW_SENSITIVE = [
  /security|auth|login|session|secret|token|password|crypto|credential|permission|permit|privilege|policy|sso|oauth|access[-_]?control|budget|billing|payment|paywall|stripe|paypal|checkout|pricing|costs?|deliver|write[-_]?back|workspace|github|publish|release|deploy|config|settings|安全|鉴权|权限|预算|支付|交付|写回|配置|脚本/i,
  /(?:^|\/)(?:\.|ci(?:[./_-]|$)|scripts?(?:[./_-]|$)|pay(?:[./_-]|$)|acl\b|rbac\b|makefile|jenkinsfile|procfile|dockerfile|requirements|package\.json|gemfile|cargo\.|go\.(?:sum|mod)|pom\.xml|build\.gradle|composer\.|pipfile|setup\.py|deps\.|pip-compile|environment\.|dependenc(?:y|ies))/i,
  /\.(?:lock|sh|bash|zsh|ps1|bat|cmd|ya?ml|toml|ini|cfg|conf|env|json5?|properties)$/i,
];

// All five facts come from the app. Missing tests, binary diffs and unknown operations cannot grant an exception.
function classifyReview({ files, changedLines, externalAction, preflight, alwaysTwo = false } = {}) {
  const file = Array.isArray(files) && files.length === 1 ? files[0] : null;
  const path = norm(file?.path);
  const micro = !alwaysTwo && file?.status === 'M' && !!path && !file.oldPath &&
    Number.isSafeInteger(changedLines) && changedLines > 0 && changedLines <= 40 &&
    classifyDelivery(files).level === 'safe' && !REVIEW_SENSITIVE.some(rx => rx.test(path)) &&
    externalAction === false && preflight?.ok === true && preflight.testsPassed === true;
  return { micro, requireIndependent: !micro };
}

module.exports = {
  isSensitivePath,
  isInfraRedline,
  isCautionPath,
  classifyDelivery,
  classifyReview,
  LARGE_BLAST_RADIUS,
};
