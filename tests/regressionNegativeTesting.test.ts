import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { loadServerEnv } from '../server/config/env.ts';
import { createApiApp } from '../server/app.ts';

const ROOT = process.cwd();
const RN_VALIDATOR = path.join(ROOT, 'scripts/verify-regression-testing.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string | null;
  stats: Record<string, number | boolean | string>;
  errors: string[];
  warnings: string[];
  regressionTestingWarnings?: string[];
}

function runJson(scriptPath: string, args: string[] = []): {
  status: number | null;
  stdout: string;
  stderr: string;
  json: ValidatorJson;
} {
  const proc = spawnSync(process.execPath, [scriptPath, ...args, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return {
    status: proc.status,
    stdout: proc.stdout,
    stderr: proc.stderr,
    json: JSON.parse(proc.stdout) as ValidatorJson,
  };
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeCleanFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f122-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'tests/r.test.ts'),
    'import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n',
  );
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: `tsx --test ${legacyTests}` }, dependencies: {}, devDependencies: {} }),
  );
  const blContent = JSON.stringify({ baselinePatternCeilings: { maxDoubleAssertions: 667 } });
  fs.writeFileSync(path.join(dir, 'docs/baseline.json'), blContent);
  fs.writeFileSync(
    path.join(dir, 'docs/api-contract-governance.json'),
    JSON.stringify({ contractRegistry: [{ id: 'SC-01' }] }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/e2e-testing-policy.json'),
    JSON.stringify({ workflowRegistry: [{ id: 'WF-01' }] }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/regression-negative-testing-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.22.fixture',
      regressionClassifications: [
        { id: 'UNIT_REGRESSION' },
        { id: 'INTEGRATION_REGRESSION' },
        { id: 'API_CONTRACT_REGRESSION' },
        { id: 'E2E_WORKFLOW_REGRESSION' },
        { id: 'ARCHITECTURE_GOVERNANCE_REGRESSION' },
      ],
      negativeTestClassifications: [
        { id: 'INVALID_MALFORMED_INPUT' },
        { id: 'BOUNDARY_MISSING_VALUE' },
        { id: 'UNAUTHORIZED_FORBIDDEN_OPERATION' },
        { id: 'DUPLICATE_REPEATED_OPERATION' },
        { id: 'INVALID_STATE_TRANSITION' },
        { id: 'FAILURE_TIMEOUT_PARTIAL_FAILURE' },
      ],
      honestyReality: {
        mutationTestingInstalled: false,
        defectDetectionRateClaimed: false,
        testQuantityTreatedAsQuality: false,
      },
      negativeTestQualityRules: [
        { id: 'ASSERT_EXACT_ERROR_CODE_OR_STATUS' },
        { id: 'NO_EMPTY_ASSERTIONS_OR_SWALLOWED_ERRORS' },
        { id: 'NO_WEAK_PASS_FOR_WRONG_REASON' },
        { id: 'FROZEN_BASELINE_NO_SILENT_UPDATE' },
        { id: 'DETERMINISTIC_CLEANUP_AND_NO_PROD_CALLS' },
      ],
      baselineUpdateGovernance: {
        allowSilentRegeneration: false,
        allowAutoWeakening: false,
        requiresExplicitApproval: true,
        requiresAuditReason: true,
        governedBaselines: [
          { id: 'BL-01', path: 'docs/baseline.json', sha256: sha256(blContent), maxDoubleAssertions: 667 },
        ],
      },
      regressionRegistry: [
        {
          id: 'RN-01',
          regressionClass: 'UNIT_REGRESSION',
          negativeClasses: ['INVALID_MALFORMED_INPUT', 'BOUNDARY_MISSING_VALUE'],
          acceptanceRefs: ['F1.18'],
          contractIds: ['SC-01'],
          workflowIds: ['WF-01'],
          testFiles: ['tests/r.test.ts'],
        },
        {
          id: 'RN-02',
          regressionClass: 'INTEGRATION_REGRESSION',
          negativeClasses: ['DUPLICATE_REPEATED_OPERATION'],
          acceptanceRefs: ['F1.19'],
          contractIds: ['SC-01'],
          workflowIds: ['WF-01'],
          testFiles: ['tests/r.test.ts'],
        },
        {
          id: 'RN-03',
          regressionClass: 'API_CONTRACT_REGRESSION',
          negativeClasses: ['UNAUTHORIZED_FORBIDDEN_OPERATION'],
          acceptanceRefs: ['F1.20'],
          contractIds: ['SC-01'],
          workflowIds: ['WF-01'],
          testFiles: ['tests/r.test.ts'],
        },
        {
          id: 'RN-04',
          regressionClass: 'E2E_WORKFLOW_REGRESSION',
          negativeClasses: ['INVALID_STATE_TRANSITION'],
          acceptanceRefs: ['F1.21'],
          contractIds: ['SC-01'],
          workflowIds: ['WF-01'],
          testFiles: ['tests/r.test.ts'],
        },
        {
          id: 'RN-05',
          regressionClass: 'ARCHITECTURE_GOVERNANCE_REGRESSION',
          negativeClasses: ['FAILURE_TIMEOUT_PARTIAL_FAILURE'],
          acceptanceRefs: ['F1.22'],
          contractIds: ['SC-01'],
          workflowIds: ['WF-01'],
          testFiles: ['tests/r.test.ts'],
        },
      ],
      verifiedProtections: ['ok'],
      documentedUntestedRisks: ['risk'],
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.22: real repository passes verify-regression-testing.mjs with pinned baselines and full coverage', () => {
  const res = runJson(RN_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.22.v1');
  assert.equal(res.json.stats.entryCount, 14);
  assert.equal(res.json.stats.coveredRegressionClassCount, 5);
  assert.equal(res.json.stats.coveredNegativeClassCount, 6);
  assert.equal(res.json.stats.governedBaselineCount, 4);
  assert.equal(res.json.stats.qualityRuleCount, 5);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.22: verify-architecture.mjs integrates REGRESSION_TESTING without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.regressionTestingValidated, true);
  assert.equal(res.json.stats.regressionEntryCount, 14);
  assert.equal(res.json.stats.governedBaselineCount, 4);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.regressionTestingWarnings), true);
  assert.equal(res.json.regressionTestingWarnings?.length, 2);
});

test('F1.22: package.json registers verify:regression and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['verify:regression'], 'node scripts/verify-regression-testing.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.22: Express negative/boundary/malformed/oversized/unauthorized/duplicate/501 regressions hold', async () => {
  const env = loadServerEnv();
  const app = createApiApp(env);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Malformed JSON -> exact sanitized 400 envelope (no stack trace)
    const badJsonRes = await fetch(`${baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{malformed-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonText = await badJsonRes.text();
    assert.equal(badJsonText.includes('node_modules'), false);
    const badJsonBody = JSON.parse(badJsonText) as { ok: boolean; error?: { code?: string } };
    assert.equal(badJsonBody.ok, false);
    assert.equal(typeof badJsonBody.error?.code, 'string');

    // 2. Oversized JSON (> 100kb limit) -> exact 413 envelope
    const oversizedRes = await fetch(`${baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(120 * 1024) }),
    });
    assert.equal(oversizedRes.status, 413);

    // 3. Unauthorized with spoofed tenant header -> exact 401 (never 404 masking)
    const unauthRes = await fetch(`${baseUrl}/api/catalogue/products`, {
      headers: { 'x-tenant-id': 'spoofed-tenant' },
    });
    assert.equal(unauthRes.status, 401);
    const unauthJson = (await unauthRes.json()) as { ok: boolean; error?: { code?: string } };
    assert.equal(unauthJson.ok, false);
    assert.equal(typeof unauthJson.error?.code, 'string');

    // 4. Unknown route -> exact 404 NOT_FOUND
    const notFoundRes = await fetch(`${baseUrl}/api/nonexistent-f122`);
    assert.equal(notFoundRes.status, 404);
    const notFoundJson = (await notFoundRes.json()) as { ok: boolean; error?: { code?: string } };
    assert.equal(notFoundJson.ok, false);
    assert.equal(notFoundJson.error?.code, 'NOT_FOUND');

    // 5. Unimplemented core-distribution boundary -> exact 501 (not 200 or 404)
    const boundaryRes = await fetch(`${baseUrl}/api/v1/core-distribution/orders`);
    assert.equal(boundaryRes.status, 501);

    // 6. Duplicate/repeated safe GET /api/health remains deterministic
    const h1 = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      ok: boolean;
      data: { precision: { quantityScale: number }; databases: Array<{ connectionStatus: string }> };
    };
    const h2 = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      ok: boolean;
      data: { precision: { quantityScale: number }; databases: Array<{ connectionStatus: string }> };
    };
    assert.equal(h1.ok, true);
    assert.equal(h2.ok, true);
    assert.equal(h1.data.precision.quantityScale, 1000);
    assert.equal(h2.data.precision.quantityScale, 1000);
    assert.deepEqual(h1.data.databases, h2.data.databases);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('F1.22: validator rejects silent baseline tampering, weakened governance/ratchets, and false mutation claims', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(RN_VALIDATOR, ['--root', dir]).status, 0);

    // Tamper pinned baseline and weaken ratchet ceiling
    fs.writeFileSync(path.join(dir, 'docs/baseline.json'), JSON.stringify({ baselinePatternCeilings: { maxDoubleAssertions: 999 } }));

    const policyPath = path.join(dir, 'docs/regression-negative-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      honestyReality: { mutationTestingInstalled: boolean; defectDetectionRateClaimed: boolean; testQuantityTreatedAsQuality: boolean };
      baselineUpdateGovernance: { allowSilentRegeneration: boolean; allowAutoWeakening: boolean };
      regressionRegistry: Array<{ contractIds: string[]; workflowIds: string[] }>;
    };
    policy.honestyReality.mutationTestingInstalled = true;
    policy.honestyReality.defectDetectionRateClaimed = true;
    policy.honestyReality.testQuantityTreatedAsQuality = true;
    policy.baselineUpdateGovernance.allowSilentRegeneration = true;
    policy.baselineUpdateGovernance.allowAutoWeakening = true;
    policy.regressionRegistry[0].contractIds = ['SC-999'];
    policy.regressionRegistry[0].workflowIds = ['WF-999'];
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const bad = runJson(RN_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.ok(bad.json.errors.some((e) => e.includes('Baseline hash mismatch')));
    assert.ok(bad.json.errors.some((e) => e.includes('maxDoubleAssertions weakened')));
    assert.ok(bad.json.errors.some((e) => e.includes('mutationTestingInstalled')));
    assert.ok(bad.json.errors.some((e) => e.includes('defectDetectionRateClaimed')));
    assert.ok(bad.json.errors.some((e) => e.includes('testQuantityTreatedAsQuality')));
    assert.ok(bad.json.errors.some((e) => e.includes('allowSilentRegeneration')));
    assert.ok(bad.json.errors.some((e) => e.includes('allowAutoWeakening')));
    assert.ok(bad.json.errors.some((e) => e.includes('SC-999')));
    assert.ok(bad.json.errors.some((e) => e.includes('WF-999')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.22: validator rejects missing policy and scripts.test count drift', () => {
  const dir = makeCleanFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'tsx --test tests/only.test.ts' }, dependencies: {}, devDependencies: {} }),
    );
    const drift = runJson(RN_VALIDATOR, ['--root', dir]);
    assert.equal(drift.status, 1);
    assert.ok(drift.json.errors.some((e) => e.includes('OBS-P3713-02')));

    const missing = runJson(RN_VALIDATOR, ['--root', dir, '--policy', path.join(dir, 'docs/missing.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.errors.some((e) => e.includes('Missing policy file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
