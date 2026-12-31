import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { sanitizeErrorForResponse } from '../scripts/verify-error-handling.mjs';

const ROOT = process.cwd();
const VALIDATOR = path.join(ROOT, 'scripts/verify-error-handling.mjs');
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
  fs.mkdirSync(path.join(tmpDir, 'src/shared'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'server/middleware'), { recursive: true });

  fs.writeFileSync(
    path.join(tmpDir, 'package.json'),
    JSON.stringify({
      name: 'synthetic-app',
      scripts: { test: Array.from({ length: 23 }, (_, i) => `tests/f${i}.test.ts`).join(' ') },
    }),
  );

  fs.writeFileSync(
    path.join(tmpDir, 'src/shared/api.ts'),
    `export enum ApiErrorCode {
  BadRequest = 'BAD_REQUEST',
  Unauthorized = 'UNAUTHORIZED',
  Forbidden = 'FORBIDDEN',
  NotFound = 'NOT_FOUND',
  Conflict = 'CONFLICT',
  IdempotencyRequired = 'IDEMPOTENCY_REQUIRED',
  TenantRequired = 'TENANT_REQUIRED',
  NotImplemented = 'NOT_IMPLEMENTED',
  InternalError = 'INTERNAL_ERROR',
}
`,
  );

  fs.writeFileSync(
    path.join(tmpDir, 'server/middleware/errorHandler.ts'),
    'export function h(req: any, res: any) { return sendError(req, res, 500, "INTERNAL_ERROR", "err"); }\n',
  );
  fs.writeFileSync(
    path.join(tmpDir, 'server/middleware/requestContext.ts'),
    'export const headers = [HTTP_HEADERS.REQUEST_ID, HTTP_HEADERS.CORRELATION_ID];\n',
  );

  const policy = {
    policyVersion: 'f1.27.v1',
    frozenApiErrorCodes: [
      'BAD_REQUEST',
      'UNAUTHORIZED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT',
      'IDEMPOTENCY_REQUIRED',
      'TENANT_REQUIRED',
      'NOT_IMPLEMENTED',
      'INTERNAL_ERROR',
    ],
    failureClassifications: [
      { id: 'VALIDATION', existingApiErrorCode: 'BAD_REQUEST', severity: 'LOW', retryable: 'false', recoveryClass: 'CLIENT_FIX' },
      { id: 'AUTHENTICATION', existingApiErrorCode: 'UNAUTHORIZED', severity: 'MEDIUM', retryable: 'false', recoveryClass: 'REAUTHENTICATE' },
      { id: 'AUTHORIZATION', existingApiErrorCode: 'FORBIDDEN', severity: 'MEDIUM', retryable: 'false', recoveryClass: 'PERMISSION_ESCALATION' },
      { id: 'NOT_FOUND', existingApiErrorCode: 'NOT_FOUND', severity: 'LOW', retryable: 'false', recoveryClass: 'TERMINAL_NOT_FOUND' },
      { id: 'CONFLICT', existingApiErrorCode: 'CONFLICT', severity: 'MEDIUM', retryable: 'conditional_idempotent_only', recoveryClass: 'CONFLICT_RECONCILE' },
      { id: 'BUSINESS_RULE', existingApiErrorCode: 'CONFLICT', severity: 'LOW', retryable: 'false', recoveryClass: 'RULE_SATISFACTION' },
      { id: 'DEPENDENCY', existingApiErrorCode: 'INTERNAL_ERROR', severity: 'HIGH', retryable: 'conditional_idempotent_only', recoveryClass: 'DEPENDENCY_RECOVERY' },
      { id: 'TIMEOUT', existingApiErrorCode: 'INTERNAL_ERROR', severity: 'HIGH', retryable: 'conditional_idempotent_only', recoveryClass: 'TIMEOUT_RETRY_IF_IDEMPOTENT' },
      { id: 'RESOURCE_EXHAUSTION', existingApiErrorCode: 'BAD_REQUEST', severity: 'HIGH', retryable: 'conditional_idempotent_only', recoveryClass: 'BACKPRESSURE_RETRY' },
      { id: 'INTERNAL', existingApiErrorCode: 'INTERNAL_ERROR', severity: 'CRITICAL', retryable: 'false', recoveryClass: 'OPERATOR_INVESTIGATION' },
    ],
    existingErrorInventory: { errorClasses: [{ file: 'src/shared/a.ts', name: 'SampleError' }] },
    retryAndRecoveryReality: {
      circuitBreakerImplemented: false,
      distributedRetryImplemented: false,
      automatedCompensationImplemented: false,
      backgroundJobQueueImplemented: false,
      distributedTracingImplemented: false,
      structuredJsonLoggerImplemented: false,
      egrsPeqStatus: 'unresolved_not_invented',
    },
    unresolvedGaps: [{ id: 'EH-GAP-01' }],
  };

  const policyPath = path.join(tmpDir, 'docs/error-handling-failure-policy.json');
  fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));
  return { policyPath };
}

describe('F1.27 — Error Handling & Failure Classification', () => {
  it('validates real repository error-handling policy, frozen wire codes, and safety invariants', () => {
    const res = runNode(VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.policyVersion, 'f1.27.v1');
    assert.equal(data.stats.classificationCount, 10);
    assert.equal(data.stats.frozenApiCodeCount, 9);
    assert.equal(data.stats.inventoriedErrorClassCount, 23);
    assert.equal(data.stats.stackLeakCount, 0);
    assert.equal(data.stats.strictEmptyCatchCount, 4);
    assert.equal(data.stats.unapprovedEmptyCatchCount, 0);
    assert.equal(data.stats.sensitiveDetailLeakCount, 0);
    assert.equal(data.stats.gapCount, 7);
    assert.equal(data.stats.errorCount, 0);
  });

  it('cascades error-handling validation inside verify-architecture.mjs and preserves F1.22 baselines', () => {
    const res = runNode(ARCH_VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.stats.errorHandlingValidated, true);
    assert.equal(data.stats.errorClassificationCount, 10);
    assert.equal(data.stats.errorStackLeakCount, 0);
    assert.equal(data.stats.governedBaselineCount, 4);
    assert.equal(data.warnings.length, 0);
  });

  it('sanitizes error payloads safely by hiding internal messages, stripping stacks, and redacting secrets', () => {
    const internalErr = sanitizeErrorForResponse({
      code: 'INTERNAL_ERROR',
      message: 'DB host failed with synthetic creds',
      exposeDetailToClient: false,
      requestId: 'req-123',
      details: { stack: 'Error: boom', password: 'demo-value', field: 'sku' },
    });
    assert.equal(internalErr.ok, false);
    assert.equal(internalErr.error.message, 'An unexpected server error occurred.');
    assert.equal(internalErr.error.details, undefined);
    assert.equal(internalErr.meta.requestId, 'req-123');

    const validationErr = sanitizeErrorForResponse({
      code: 'BAD_REQUEST',
      message: 'Invalid payload field.',
      exposeDetailToClient: true,
      requestId: 'req-456',
      details: {
        field: 'email',
        stack: 'Error: trace',
        apiKey: 'dummy',
        authorization: 'Bearer dummy',
        nested: { a: 1 },
      },
    });
    assert.deepEqual(validationErr.error.details, {
      field: 'email',
      apiKey: '[REDACTED]',
      authorization: '[REDACTED]',
      nested: '[OMITTED]',
    });
    assert.equal('stack' in (validationErr.error.details ?? {}), false);
  });

  it('accepts valid synthetic fixture and detects fabricated resilience claims or EGRS/PEQ invention', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f127-'));
    try {
      const fx = createSyntheticFixture(tmp);
      const okRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(okRes.status, 0, okRes.stdout);

      const policy = JSON.parse(fs.readFileSync(fx.policyPath, 'utf8'));
      policy.retryAndRecoveryReality.circuitBreakerImplemented = true;
      policy.retryAndRecoveryReality.distributedRetryImplemented = true;
      policy.retryAndRecoveryReality.egrsPeqStatus = 'invented';
      policy.failureClassifications = policy.failureClassifications.filter((c: { id: string }) => c.id !== 'TIMEOUT');
      policy.failureClassifications[0].existingApiErrorCode = 'NON_EXISTENT_CODE';
      fs.writeFileSync(fx.policyPath, JSON.stringify(policy, null, 2));

      const badRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(badRes.status, 1);
      const data = JSON.parse(badRes.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('circuitBreakerImplemented')));
      assert.ok(data.errors.some((e: string) => e.includes('distributedRetryImplemented')));
      assert.ok(data.errors.some((e: string) => e.includes('egrsPeqStatus')));
      assert.ok(data.errors.some((e: string) => e.includes('TIMEOUT')));
      assert.ok(data.errors.some((e: string) => e.includes('[api_contract_parity]')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects stack-trace leaks, bare empty catches, correlation loss, missing policy, and scripts.test drift', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f127-sec-'));
    try {
      const fx = createSyntheticFixture(tmp);
      fs.writeFileSync(
        path.join(tmp, 'server/bad.ts'),
        'export function fail(res: any, err: Error) { try { throw err; } catch {} return res.status(500).json({ stack: err.stack }); }\n',
      );
      fs.writeFileSync(path.join(tmp, 'server/middleware/requestContext.ts'), 'export const headers = [];\n');
      const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
      pkg.scripts.test = 'tests/only-one.test.ts';
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify(pkg, null, 2));

      const res = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(res.status, 1);
      const data = JSON.parse(res.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('[response_safety]')));
      assert.ok(data.errors.some((e: string) => e.includes('[silent_failure]')));
      assert.ok(data.errors.some((e: string) => e.includes('[correlation_context]')));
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
