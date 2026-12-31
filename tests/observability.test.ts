import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  redactLogEntry,
  validateCorrelationId,
  validateMetricDefinition,
} from '../scripts/verify-observability.mjs';

const ROOT = process.cwd();
const VALIDATOR = path.join(ROOT, 'scripts/verify-observability.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

function runNode(scriptPath: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function createSyntheticFixture(tmpDir: string): { policyPath: string } {
  fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'server/middleware'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'server/routes'), { recursive: true });

  fs.writeFileSync(
    path.join(tmpDir, 'package.json'),
    JSON.stringify({
      name: 'synthetic-app',
      scripts: { test: Array.from({ length: 23 }, (_, i) => `tests/f${i}.test.ts`).join(' ') },
    }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'server/middleware/requestContext.ts'),
    'const SAFE_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;\nexport const h = [HTTP_HEADERS.REQUEST_ID, HTTP_HEADERS.CORRELATION_ID, SAFE_ID_PATTERN];\n',
  );
  fs.writeFileSync(
    path.join(tmpDir, 'server/routes/health.ts'),
    "export const route = '/health';\n",
  );

  const policy = {
    policyVersion: 'f1.28.v1',
    logSeverityLevels: ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'],
    structuredLogSchema: {
      requiredFields: ['timestamp', 'severity', 'service', 'environment', 'eventName', 'correlationId', 'errorClassification', 'errorCode'],
    },
    metricGovernance: {
      classifications: [
        { id: 'OPERATION_COUNT', unit: 'count', aggregation: 'counter_sum', implemented: false, exampleName: 'distrova_http_requests_total' },
        { id: 'LATENCY', unit: 'seconds', aggregation: 'histogram_quantile', implemented: false, exampleName: 'distrova_http_request_duration_seconds' },
        { id: 'ERROR_RATE', unit: 'ratio', aggregation: 'summary_rate', implemented: false, exampleName: 'distrova_http_error_ratio' },
        { id: 'RESOURCE_UTILIZATION', unit: 'bytes', aggregation: 'gauge_last', implemented: false, exampleName: 'distrova_process_memory_bytes' },
        { id: 'QUEUE_JOB_METRICS', unit: 'count', aggregation: 'gauge_last', implemented: false, exampleName: 'distrova_job_queue_depth_active' },
      ],
    },
    implementationReality: {
      structuredLoggerMiddlewareImplemented: false,
      openTelemetryActive: false,
      prometheusExporterActive: false,
      grafanaDashboardsConfigured: false,
      centralizedLogStorageActive: false,
      alertingRulesConfigured: false,
      readinessProbeImplemented: false,
      livenessProbeImplemented: false,
      distributedTracingImplemented: false,
      externalMonitoringActive: false,
      egrsPeqStatus: 'unresolved_not_invented',
    },
    unresolvedGaps: [{ id: 'OB-GAP-01' }],
  };

  const policyPath = path.join(tmpDir, 'docs/observability-telemetry-policy.json');
  fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));
  return { policyPath };
}

describe('F1.28 — Logging, Metrics & Distributed Tracing', () => {
  it('validates real repository observability policy, health probe, and log safety', () => {
    const res = runNode(VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.policyVersion, 'f1.28.v1');
    assert.equal(data.stats.severityCount, 5);
    assert.equal(data.stats.requiredLogFieldCount, 8);
    assert.equal(data.stats.metricClassCount, 5);
    assert.equal(data.stats.consoleCallCount, 3);
    assert.equal(data.stats.unsafeLogHitCount, 0);
    assert.equal(data.stats.gapCount, 8);
    assert.equal(data.stats.errorCount, 0);
  });

  it('cascades observability validation inside verify-architecture.mjs and preserves F1.22 baselines', () => {
    const res = runNode(ARCH_VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.stats.observabilityValidated, true);
    assert.equal(data.stats.observabilityConsoleCount, 3);
    assert.equal(data.stats.observabilityUnsafeLogCount, 0);
    assert.equal(data.stats.governedBaselineCount, 4);
    assert.equal(data.warnings.length, 0);
  });

  it('recursively redacts sensitive log fields and omits unsafe request/stack payloads', () => {
    const entry = redactLogEntry({
      timestamp: '2026-12-30T00:00:00.000Z',
      severity: 'INFO',
      service: 'distrova-api',
      environment: 'test',
      eventName: 'request_completed',
      correlationId: 'req-abc-123',
      password: 'synthetic-password',
      nested: {
        authorization: 'Bearer synthetic',
        email: ['demo', '@', 'example.org'].join(''),
        apiKey: 'dummy',
        safeField: 'ok',
      },
      reqBody: { item: 'raw' },
      reqHeaders: { cookie: 'sess=1' },
      stack: 'Error: trace',
    });
    assert.equal(entry.severity, 'INFO');
    assert.equal(entry.password, '[REDACTED]');
    assert.equal((entry.nested as Record<string, unknown>).authorization, '[REDACTED]');
    assert.equal((entry.nested as Record<string, unknown>).email, '[REDACTED]');
    assert.equal((entry.nested as Record<string, unknown>).apiKey, '[REDACTED]');
    assert.equal((entry.nested as Record<string, unknown>).safeField, 'ok');
    assert.equal(entry.reqBody, '[OMITTED_UNSAFE_PAYLOAD]');
    assert.equal(entry.reqHeaders, '[OMITTED_UNSAFE_PAYLOAD]');
    assert.equal(entry.stack, '[OMITTED_UNSAFE_PAYLOAD]');

    const bad = redactLogEntry({ severity: 'INVALID_LEVEL', correlationId: 'bad id\r\nInject: 1' });
    assert.equal(bad.severity, 'ERROR');
    assert.equal(bad.correlationId, 'invalid_redacted');
  });

  it('validates correlation ID format and rejects CRLF, whitespace, empty, or overlong values', () => {
    assert.equal(validateCorrelationId('req-0192_ab.cd').ok, true);
    assert.equal(validateCorrelationId('550e8400-e29b-41d4-a716-446655440000').ok, true);
    assert.equal(validateCorrelationId('').ok, false);
    assert.equal(validateCorrelationId('abc\r\nX-Inject: true').ok, false);
    assert.equal(validateCorrelationId('has spaces').ok, false);
    assert.equal(validateCorrelationId('a'.repeat(129)).ok, false);
  });

  it('enforces metric naming, units, label limits, and prohibits high-cardinality labels', () => {
    const good = validateMetricDefinition({
      name: 'distrova_http_requests_total',
      unit: 'count',
      aggregation: 'counter_sum',
      labels: ['method', 'status_class'],
      estimatedCardinality: 20,
    });
    assert.equal(good.ok, true);

    const bad = validateMetricDefinition({
      name: 'BadMetricName',
      unit: 'lightyears',
      aggregation: 'magic',
      labels: ['userId', 'customerId', 'transactionId', 'orderId', 'requestId', 'extra'],
      estimatedCardinality: 500,
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e: string) => e.includes('Invalid metric name')));
    assert.ok(bad.errors.some((e: string) => e.includes('Invalid metric unit')));
    assert.ok(bad.errors.some((e: string) => e.includes('exceeds max label count')));
    assert.ok(bad.errors.some((e: string) => e.includes('prohibited high-cardinality label "userId"')));
    assert.ok(bad.errors.some((e: string) => e.includes('exceeds max estimated cardinality')));
  });

  it('accepts valid synthetic fixture and rejects fabricated monitoring claims, unsafe logs, and drift', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f128-'));
    try {
      const fx = createSyntheticFixture(tmp);
      const okRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(okRes.status, 0, okRes.stdout);

      const policy = JSON.parse(fs.readFileSync(fx.policyPath, 'utf8'));
      policy.implementationReality.openTelemetryActive = true;
      policy.implementationReality.prometheusExporterActive = true;
      policy.implementationReality.grafanaDashboardsConfigured = true;
      policy.implementationReality.egrsPeqStatus = 'invented';
      policy.metricGovernance.classifications[0].implemented = true;
      policy.logSeverityLevels = ['INFO'];
      fs.writeFileSync(fx.policyPath, JSON.stringify(policy, null, 2));

      fs.writeFileSync(
        path.join(tmp, 'server/unsafe.ts'),
        'export function logReq(req: any) { console.log(req.body); }\n',
      );
      fs.writeFileSync(path.join(tmp, 'server/middleware/requestContext.ts'), 'export const h = [];\n');
      fs.writeFileSync(path.join(tmp, 'server/routes/health.ts'), 'export const route = "/none";\n');

      const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
      pkg.scripts.test = 'tests/only-one.test.ts';
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify(pkg, null, 2));

      const res = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(res.status, 1);
      const data = JSON.parse(res.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('openTelemetryActive')));
      assert.ok(data.errors.some((e: string) => e.includes('prometheusExporterActive')));
      assert.ok(data.errors.some((e: string) => e.includes('grafanaDashboardsConfigured')));
      assert.ok(data.errors.some((e: string) => e.includes('egrsPeqStatus')));
      assert.ok(data.errors.some((e: string) => e.includes('cannot be marked implemented=true')));
      assert.ok(data.errors.some((e: string) => e.includes('FATAL')));
      assert.ok(data.errors.some((e: string) => e.includes('[log_safety]')));
      assert.ok(data.errors.some((e: string) => e.includes('[correlation_context]')));
      assert.ok(data.errors.some((e: string) => e.includes('[health_probe]')));
      assert.ok(data.errors.some((e: string) => e.includes('[legacy_preservation]')));

      fs.rmSync(fx.policyPath);
      const missingRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(missingRes.status, 1);
      assert.ok(JSON.parse(missingRes.stdout).errors.some((e: string) => e.includes('Missing policy file')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
