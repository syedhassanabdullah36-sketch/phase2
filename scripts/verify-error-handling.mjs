/**
 * DISTROVA F1.27 — Zero-Dependency Error Handling & Failure Classification Validator.
 *
 * Validates offline:
 *   1. Machine-readable failure taxonomy (10 required classes, severities, retryability, recovery classes).
 *   2. Wire contract parity with frozen ApiErrorCode enum in src/shared/api.ts (no silent contract changes).
 *   3. Runtime honesty (no fabricated circuit breakers, distributed retries, compensation, DLQ, tracing, or EGRS/PEQ specs).
 *   4. Static safety scan across src, server, and server.ts:
 *      - Zero stack-trace exposure in JSON HTTP responses.
 *      - Zero bare empty catch {} blocks.
 *      - Zero sendError details containing literal sensitive key names.
 *   5. Global error handler & correlation-ID middleware presence.
 *   6. Legacy scripts.test (23 files) preservation.
 *
 * Usage:
 *   node scripts/verify-error-handling.mjs
 *   node scripts/verify-error-handling.mjs --json
 *   node scripts/verify-error-handling.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_CLASSIFICATIONS = [
  'VALIDATION',
  'AUTHENTICATION',
  'AUTHORIZATION',
  'NOT_FOUND',
  'CONFLICT',
  'BUSINESS_RULE',
  'DEPENDENCY',
  'TIMEOUT',
  'RESOURCE_EXHAUSTION',
  'INTERNAL',
];

const VALID_SEVERITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const VALID_RETRYABLE = new Set(['false', 'conditional_idempotent_only']);
const CODE_EXT_RE = /\.(?:ts|tsx|js|mjs)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

const DEFAULT_SENSITIVE_KEYS = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'set-cookie',
  'privatekey',
  'private_key',
  'connectionstring',
  'databaseurl',
]);

/**
 * Pure helper to redact sensitive fields and strip stack traces before emitting an error payload.
 */
export function sanitizeErrorForResponse(input, sensitiveKeys = DEFAULT_SENSITIVE_KEYS) {
  const safeKeys = sensitiveKeys instanceof Set ? sensitiveKeys : new Set([...sensitiveKeys].map((k) => String(k).toLowerCase()));
  const code = typeof input?.code === 'string' && input.code.trim() ? input.code : 'INTERNAL_ERROR';
  const exposeDetail = input?.exposeDetailToClient === true;
  const message =
    exposeDetail && typeof input?.message === 'string' && input.message.trim()
      ? input.message
      : 'An unexpected server error occurred.';
  const requestId = typeof input?.requestId === 'string' && input.requestId.trim() ? input.requestId : 'unknown';

  const sanitizedDetails = {};
  if (exposeDetail && input?.details && typeof input.details === 'object' && !Array.isArray(input.details)) {
    for (const [k, v] of Object.entries(input.details)) {
      const lower = k.toLowerCase();
      if (lower === 'stack' || lower === 'stacktrace') continue;
      if (safeKeys.has(lower)) {
        sanitizedDetails[k] = '[REDACTED]';
      } else if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        sanitizedDetails[k] = v;
      } else {
        sanitizedDetails[k] = '[OMITTED]';
      }
    }
  }

  return {
    ok: false,
    error: {
      code,
      message,
      ...(Object.keys(sanitizedDetails).length > 0 ? { details: sanitizedDetails } : {}),
    },
    meta: {
      requestId,
    },
  };
}

function walkCodeFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkCodeFiles(path.join(dir, ent.name), rootDir, out);
    } else if (ent.isFile() && CODE_EXT_RE.test(ent.name)) {
      out.push(path.relative(rootDir, path.join(dir, ent.name)).replace(/\\/g, '/'));
    }
  }
  return out;
}

function extractApiErrorCodes(apiTsPath) {
  if (!fs.existsSync(apiTsPath)) return null;
  const text = fs.readFileSync(apiTsPath, 'utf8');
  const match = text.match(/export\s+enum\s+ApiErrorCode\s*\{([\s\S]*?)\}/);
  if (!match) return null;
  const codes = [];
  for (const m of match[1].matchAll(/=\s*'([A-Z0-9_]+)'/g)) {
    codes.push(m[1]);
  }
  return codes;
}

function stripCommentsPreserveLines(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --policy');
      policyPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, policyPath: policyPath ?? path.join(root, 'docs/error-handling-failure-policy.json'), json };
}

export function validateErrorHandling({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/error-handling-failure-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    classificationCount: 0,
    frozenApiCodeCount: 0,
    inventoriedErrorClassCount: 0,
    scannedFiles: 0,
    stackLeakCount: 0,
    strictEmptyCatchCount: 0,
    sensitiveDetailLeakCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. Policy schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[error_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[error_policy_schema] Invalid JSON in error-handling-failure-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[error_policy_schema] Missing non-empty policyVersion.');
  }

  const classifications = Array.isArray(policy.failureClassifications) ? policy.failureClassifications : [];
  stats.classificationCount = classifications.length;
  const classIds = new Set();

  // 2. Wire contract parity with src/shared/api.ts
  const apiTsPath = path.join(root, 'src/shared/api.ts');
  const liveCodes = extractApiErrorCodes(apiTsPath);
  const frozenCodes = Array.isArray(policy.frozenApiErrorCodes) ? policy.frozenApiErrorCodes : [];
  stats.frozenApiCodeCount = frozenCodes.length;
  const frozenCodeSet = new Set(frozenCodes);

  if (liveCodes) {
    const liveSorted = [...liveCodes].sort().join(',');
    const frozenSorted = [...frozenCodes].sort().join(',');
    if (liveSorted !== frozenSorted) {
      errors.push(`[api_contract_drift] src/shared/api.ts ApiErrorCode members (${liveSorted}) differ from frozen policy list (${frozenSorted}).`);
    }
  }

  for (const cls of classifications) {
    if (!cls || typeof cls.id !== 'string' || !cls.id.trim()) {
      errors.push('[error_policy_schema] Failure classification entry missing id.');
      continue;
    }
    if (classIds.has(cls.id)) {
      errors.push(`[error_policy_schema] Duplicate failure classification id: ${cls.id}`);
      continue;
    }
    classIds.add(cls.id);

    if (!VALID_SEVERITIES.has(cls.severity)) {
      errors.push(`[error_policy_schema] Classification ${cls.id} has invalid severity: ${String(cls.severity)}`);
    }
    if (!VALID_RETRYABLE.has(String(cls.retryable))) {
      errors.push(`[error_policy_schema] Classification ${cls.id} has invalid retryable value: ${String(cls.retryable)}`);
    }
    if (typeof cls.recoveryClass !== 'string' || !cls.recoveryClass.trim()) {
      errors.push(`[error_policy_schema] Classification ${cls.id} missing recoveryClass.`);
    }
    if (!frozenCodeSet.has(cls.existingApiErrorCode)) {
      errors.push(`[api_contract_parity] Classification ${cls.id} maps to unknown existingApiErrorCode: ${String(cls.existingApiErrorCode)}`);
    }
  }

  for (const reqId of REQUIRED_CLASSIFICATIONS) {
    if (!classIds.has(reqId)) {
      errors.push(`[error_policy_schema] Missing required failure classification: ${reqId}`);
    }
  }

  // 3. Runtime honesty checks (no fabricated resilience capabilities or invented EGRS/PEQ rules)
  const rr = policy.retryAndRecoveryReality || {};
  for (const flag of [
    'circuitBreakerImplemented',
    'distributedRetryImplemented',
    'automatedCompensationImplemented',
    'backgroundJobQueueImplemented',
    'distributedTracingImplemented',
    'structuredJsonLoggerImplemented',
  ]) {
    if (rr[flag] === true) {
      errors.push(`[runtime_honesty] ${flag} cannot be true without verified runtime implementation.`);
    }
  }
  if (rr.egrsPeqStatus !== 'unresolved_not_invented') {
    errors.push('[runtime_honesty] egrsPeqStatus must remain "unresolved_not_invented".');
  }

  const inventoried = Array.isArray(policy.existingErrorInventory?.errorClasses)
    ? policy.existingErrorInventory.errorClasses
    : [];
  stats.inventoriedErrorClassCount = inventoried.length;

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 4. Static safety scan over src/, server/, server.ts
  const files = [
    ...walkCodeFiles(path.join(root, 'src'), root),
    ...walkCodeFiles(path.join(root, 'server'), root),
    ...(fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : []),
  ].sort();
  stats.scannedFiles = files.length;

  const emptyCatchAllowlist = new Map();
  for (const item of policy.existingErrorInventory?.baselineEmptyCatchAllowlist || []) {
    if (item && typeof item.file === 'string' && Number.isInteger(item.maxCount)) {
      emptyCatchAllowlist.set(item.file, item.maxCount);
    }
  }
  stats.unapprovedEmptyCatchCount = 0;

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const clean = stripCommentsPreserveLines(raw);

    // Check stack trace exposure in res.json(...) or res.send(...)
    if (/res\.(?:status\([^)]*\)\.)?(?:json|send)\s*\([^;]*\b(?:err|error)\.stack\b/.test(clean)) {
      stats.stackLeakCount += 1;
      errors.push(`[response_safety] Potential stack-trace leak in HTTP response: ${rel}`);
    }

    // Check bare/comment-only empty catch {} blocks against strict F1.15 baseline ratchet
    const emptyCatchMatches = clean.match(/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g);
    if (emptyCatchMatches && emptyCatchMatches.length > 0) {
      stats.strictEmptyCatchCount += emptyCatchMatches.length;
      const allowedMax = emptyCatchAllowlist.get(rel) ?? 0;
      if (emptyCatchMatches.length > allowedMax) {
        stats.unapprovedEmptyCatchCount += emptyCatchMatches.length - allowedMax;
        errors.push(`[silent_failure] Unapproved empty catch block detected (${emptyCatchMatches.length} > allowed ${allowedMax}) in ${rel}.`);
      }
    }

    // Check sendError details literal leaks of sensitive field names
    const sendErrorDetailRe = /\bsendError\s*\([\s\S]*?\{[\s\S]*?\b(?:password|apiKey|privateKey|connectionString)\s*:/g;
    if (rel.startsWith('server/') && sendErrorDetailRe.test(clean)) {
      stats.sensitiveDetailLeakCount += 1;
      errors.push(`[response_safety] sendError call appears to include sensitive field key in ${rel}.`);
    }
  }

  // 5. Middleware safety checks
  const errorHandlerPath = path.join(root, 'server/middleware/errorHandler.ts');
  if (fs.existsSync(errorHandlerPath)) {
    const eh = stripCommentsPreserveLines(fs.readFileSync(errorHandlerPath, 'utf8'));
    if (!eh.includes('sendError(')) {
      errors.push('[middleware_safety] server/middleware/errorHandler.ts must delegate HTTP errors through sendError().');
    }
    if (/\b(?:err|error)\.stack\b/.test(eh)) {
      errors.push('[middleware_safety] server/middleware/errorHandler.ts must not access or emit error.stack.');
    }
  }

  const reqCtxPath = path.join(root, 'server/middleware/requestContext.ts');
  if (fs.existsSync(reqCtxPath)) {
    const rc = stripCommentsPreserveLines(fs.readFileSync(reqCtxPath, 'utf8'));
    if (!rc.includes('HTTP_HEADERS.REQUEST_ID') || !rc.includes('HTTP_HEADERS.CORRELATION_ID')) {
      errors.push('[correlation_context] server/middleware/requestContext.ts must propagate REQUEST_ID and CORRELATION_ID headers.');
    }
  }

  // 6. Legacy scripts.test preservation (OBS-P3713-02)
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const legacyFiles = (pkg.scripts?.test || '').split(/\s+/).filter((tok) => tok.endsWith('.test.ts'));
    if (legacyFiles.length !== 23) {
      errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
    }
  }

  warnings.push(
    `ERROR_HANDLING_STATUS: classifications=${stats.classificationCount} frozenApiCodes=${stats.frozenApiCodeCount} errorClasses=${stats.inventoriedErrorClassCount} stackLeaks=${stats.stackLeakCount} emptyCatches=${stats.strictEmptyCatchCount} circuitBreakers=0 egrsPeq=unresolved.`,
  );
  if (gaps.length > 0) {
    warnings.push(`ERROR_HANDLING_OPEN_GAPS: ${gaps.length} open error-handling gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    policyVersion: policy.policyVersion ?? null,
    stats,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateErrorHandling(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-error-handling] ok=${result.ok} classifications=${s.classificationCount} frozenApiCodes=${s.frozenApiCodeCount} errorClasses=${s.inventoriedErrorClassCount} scanned=${s.scannedFiles} stackLeaks=${s.stackLeakCount} emptyCatches=${s.strictEmptyCatchCount} gaps=${s.gapCount} errors=${s.errorCount}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
