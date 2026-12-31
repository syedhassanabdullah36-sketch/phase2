/**
 * DISTROVA F1.28 — Zero-Dependency Logging, Metrics & Distributed Tracing Validator.
 *
 * Exports pure testable governance helpers:
 *   - redactLogEntry(entry)
 *   - validateCorrelationId(token)
 *   - validateMetricDefinition(metric)
 *   - validateObservability({ root, policyPath })
 *
 * Never claims OpenTelemetry, Prometheus, Grafana, centralized logging, or alerting
 * are active without verified runtime installation.
 *
 * Usage:
 *   node scripts/verify-observability.mjs
 *   node scripts/verify-observability.mjs --json
 *   node scripts/verify-observability.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_SEVERITIES = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'];
const REQUIRED_LOG_FIELDS = [
  'timestamp',
  'severity',
  'service',
  'environment',
  'eventName',
  'correlationId',
  'errorClassification',
  'errorCode',
];
const REQUIRED_METRIC_CLASSES = [
  'OPERATION_COUNT',
  'LATENCY',
  'ERROR_RATE',
  'RESOURCE_UTILIZATION',
  'QUEUE_JOB_METRICS',
];

const CORRELATION_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const METRIC_NAME_RE = /^distrova_[a-z][a-z0-9_]*_(?:total|seconds|bytes|ratio|count|active)$/;
const ALLOWED_METRIC_UNITS = new Set(['count', 'seconds', 'bytes', 'ratio']);
const ALLOWED_METRIC_AGGS = new Set(['counter_sum', 'histogram_quantile', 'gauge_last', 'summary_rate']);
const MAX_LABELS_PER_METRIC = 5;
const MAX_ESTIMATED_CARDINALITY = 100;

const SENSITIVE_KEYS = new Set([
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
  'ssn',
  'cnic',
  'email',
  'phone',
  'cardnumber',
  'card_number',
]);

const PROHIBITED_PAYLOAD_KEYS = new Set([
  'reqbody',
  'req_body',
  'requestbody',
  'request_body',
  'reqheaders',
  'req_headers',
  'requestheaders',
  'request_headers',
  'databaserecord',
  'database_record',
  'dbrow',
  'env',
  'processenv',
  'stack',
  'stacktrace',
]);

const PROHIBITED_HIGH_CARDINALITY_LABELS = new Set([
  'userid',
  'user_id',
  'customerid',
  'customer_id',
  'tenantid',
  'tenant_id',
  'orderid',
  'order_id',
  'transactionid',
  'transaction_id',
  'invoiceid',
  'invoice_id',
  'requestid',
  'request_id',
  'correlationid',
  'correlation_id',
  'email',
  'ip',
  'sessionid',
  'session_id',
]);

const CODE_EXT_RE = /\.(?:ts|tsx|js|mjs)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

function redactValueRecursive(value, depth = 0) {
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactValueRecursive(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const lower = k.toLowerCase();
    if (PROHIBITED_PAYLOAD_KEYS.has(lower)) {
      out[k] = '[OMITTED_UNSAFE_PAYLOAD]';
    } else if (SENSITIVE_KEYS.has(lower)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactValueRecursive(v, depth + 1);
    }
  }
  return out;
}

/**
 * Pure helper to validate severity and recursively redact sensitive fields and unsafe payloads.
 */
export function redactLogEntry(entry) {
  const safeSeverity = REQUIRED_SEVERITIES.includes(entry?.severity) ? entry.severity : 'ERROR';
  const redacted = redactValueRecursive(entry && typeof entry === 'object' ? entry : {});
  redacted.severity = safeSeverity;
  if (typeof redacted.correlationId === 'string' && !validateCorrelationId(redacted.correlationId).ok) {
    redacted.correlationId = 'invalid_redacted';
  }
  return redacted;
}

/**
 * Pure helper validating correlation/request ID format against HTTP boundary rules.
 */
export function validateCorrelationId(token) {
  if (typeof token !== 'string' || !token.length) {
    return { ok: false, reason: 'empty_or_non_string' };
  }
  if (/[\r\n]/.test(token)) {
    return { ok: false, reason: 'crlf_rejected' };
  }
  if (!CORRELATION_ID_RE.test(token)) {
    return { ok: false, reason: 'invalid_pattern_or_length' };
  }
  return { ok: true, token };
}

/**
 * Pure helper validating metric name, unit, aggregation, label count, and high-cardinality rules.
 */
export function validateMetricDefinition(metric) {
  const errors = [];
  if (!metric || typeof metric !== 'object') {
    return { ok: false, errors: ['Metric definition must be an object.'] };
  }
  if (typeof metric.name !== 'string' || !METRIC_NAME_RE.test(metric.name)) {
    errors.push(`Invalid metric name "${String(metric.name)}" (must match ${METRIC_NAME_RE.source}).`);
  }
  if (!ALLOWED_METRIC_UNITS.has(metric.unit)) {
    errors.push(`Invalid metric unit "${String(metric.unit)}".`);
  }
  if (!ALLOWED_METRIC_AGGS.has(metric.aggregation)) {
    errors.push(`Invalid metric aggregation "${String(metric.aggregation)}".`);
  }
  const labels = Array.isArray(metric.labels) ? metric.labels : [];
  if (labels.length > MAX_LABELS_PER_METRIC) {
    errors.push(`Metric "${metric.name}" exceeds max label count (${labels.length} > ${MAX_LABELS_PER_METRIC}).`);
  }
  for (const label of labels) {
    if (PROHIBITED_HIGH_CARDINALITY_LABELS.has(String(label).toLowerCase())) {
      errors.push(`Metric "${metric.name}" uses prohibited high-cardinality label "${label}".`);
    }
  }
  if (typeof metric.estimatedCardinality === 'number' && metric.estimatedCardinality > MAX_ESTIMATED_CARDINALITY) {
    errors.push(`Metric "${metric.name}" exceeds max estimated cardinality (${metric.estimatedCardinality} > ${MAX_ESTIMATED_CARDINALITY}).`);
  }
  return { ok: errors.length === 0, errors };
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/observability-telemetry-policy.json'), json };
}

export function validateObservability({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/observability-telemetry-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    severityCount: 0,
    requiredLogFieldCount: 0,
    metricClassCount: 0,
    scannedFiles: 0,
    consoleCallCount: 0,
    unsafeLogHitCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. Policy schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[observability_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[observability_policy_schema] Invalid JSON in observability-telemetry-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[observability_policy_schema] Missing non-empty policyVersion.');
  }

  const severities = Array.isArray(policy.logSeverityLevels) ? policy.logSeverityLevels : [];
  stats.severityCount = severities.length;
  for (const s of REQUIRED_SEVERITIES) {
    if (!severities.includes(s)) errors.push(`[observability_policy_schema] Missing required log severity level: ${s}`);
  }

  const logFields = Array.isArray(policy.structuredLogSchema?.requiredFields)
    ? policy.structuredLogSchema.requiredFields
    : [];
  stats.requiredLogFieldCount = logFields.length;
  for (const f of REQUIRED_LOG_FIELDS) {
    if (!logFields.includes(f)) errors.push(`[observability_policy_schema] Missing required structured log field: ${f}`);
  }

  const metricClasses = Array.isArray(policy.metricGovernance?.classifications)
    ? policy.metricGovernance.classifications
    : [];
  stats.metricClassCount = metricClasses.length;
  const metricClassIds = new Set();
  for (const mc of metricClasses) {
    if (!mc || typeof mc.id !== 'string') continue;
    metricClassIds.add(mc.id);
    if (mc.implemented === true) {
      errors.push(`[instrumentation_honesty] Metric classification ${mc.id} cannot be marked implemented=true without verified instrumentation.`);
    }
    if (mc.exampleName) {
      const check = validateMetricDefinition({
        name: mc.exampleName,
        unit: mc.unit,
        aggregation: mc.aggregation,
        labels: [],
      });
      if (!check.ok) {
        errors.push(`[metric_governance] Invalid example metric for ${mc.id}: ${check.errors.join('; ')}`);
      }
    }
  }
  for (const req of REQUIRED_METRIC_CLASSES) {
    if (!metricClassIds.has(req)) errors.push(`[observability_policy_schema] Missing required metric classification: ${req}`);
  }

  // 2. Runtime honesty checks (no fabricated OTel/Prometheus/Grafana/alerting/readiness/EGRS-PEQ)
  const reality = policy.implementationReality || {};
  for (const flag of [
    'structuredLoggerMiddlewareImplemented',
    'openTelemetryActive',
    'prometheusExporterActive',
    'grafanaDashboardsConfigured',
    'centralizedLogStorageActive',
    'alertingRulesConfigured',
    'readinessProbeImplemented',
    'livenessProbeImplemented',
    'distributedTracingImplemented',
    'externalMonitoringActive',
  ]) {
    if (reality[flag] === true) {
      errors.push(`[instrumentation_honesty] ${flag} cannot be true without verified runtime implementation.`);
    }
  }
  if (reality.egrsPeqStatus !== 'unresolved_not_invented') {
    errors.push('[instrumentation_honesty] egrsPeqStatus must remain "unresolved_not_invented".');
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 3. Static safety scan over src/, server/, server.ts
  const files = [
    ...walkCodeFiles(path.join(root, 'src'), root),
    ...walkCodeFiles(path.join(root, 'server'), root),
    ...(fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : []),
  ].sort();
  stats.scannedFiles = files.length;

  for (const rel of files) {
    const clean = stripCommentsPreserveLines(fs.readFileSync(path.join(root, rel), 'utf8'));
    const consoleMatches = clean.match(/\bconsole\.(?:log|info|warn|error|debug)\s*\(/g);
    if (consoleMatches) stats.consoleCallCount += consoleMatches.length;

    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\([^)]*(?:req\.body|req\.headers|authorization|password|token)/i.test(clean)) {
      stats.unsafeLogHitCount += 1;
      errors.push(`[log_safety] Unsafe console.* logging of body/headers/secret detected in ${rel}.`);
    }
  }

  // 4. Verify correlation middleware and /health route remain intact
  const reqCtxPath = path.join(root, 'server/middleware/requestContext.ts');
  if (fs.existsSync(reqCtxPath)) {
    const rc = stripCommentsPreserveLines(fs.readFileSync(reqCtxPath, 'utf8'));
    if (!rc.includes('SAFE_ID_PATTERN') || !rc.includes('HTTP_HEADERS.REQUEST_ID') || !rc.includes('HTTP_HEADERS.CORRELATION_ID')) {
      errors.push('[correlation_context] server/middleware/requestContext.ts must validate SAFE_ID_PATTERN and propagate REQUEST_ID/CORRELATION_ID.');
    }
  }

  const healthPath = path.join(root, 'server/routes/health.ts');
  if (fs.existsSync(healthPath)) {
    const hp = stripCommentsPreserveLines(fs.readFileSync(healthPath, 'utf8'));
    if (!hp.includes("'/health'")) {
      errors.push('[health_probe] server/routes/health.ts must preserve GET /health route.');
    }
  }

  // 5. Verify package.json has no unclaimed monitoring drift and preserves scripts.test (23 files)
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const legacyFiles = (pkg.scripts?.test || '').split(/\s+/).filter((tok) => tok.endsWith('.test.ts'));
    if (legacyFiles.length !== 23) {
      errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
    }
  }

  warnings.push(
    `OBSERVABILITY_STATUS: severities=${stats.severityCount} logFields=${stats.requiredLogFieldCount} metricClasses=${stats.metricClassCount} consoleSites=${stats.consoleCallCount} unsafeLogs=${stats.unsafeLogHitCount} otel=false prometheus=false grafana=false tracing=false.`,
  );
  if (gaps.length > 0) {
    warnings.push(`OBSERVABILITY_OPEN_GAPS: ${gaps.length} open observability gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateObservability(args);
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
      `[verify-observability] ok=${result.ok} severities=${s.severityCount} logFields=${s.requiredLogFieldCount} metricClasses=${s.metricClassCount} scanned=${s.scannedFiles} consoleSites=${s.consoleCallCount} unsafeLogs=${s.unsafeLogHitCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
