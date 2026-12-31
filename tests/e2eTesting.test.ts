import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { loadServerEnv } from '../server/config/env.ts';
import { createApiApp } from '../server/app.ts';

const ROOT = process.cwd();
const E2E_VALIDATOR = path.join(ROOT, 'scripts/verify-e2e-testing.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string | null;
  stats: Record<string, number | boolean | string>;
  errors: string[];
  warnings: string[];
  e2eTestingWarnings?: string[];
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

function makeCleanFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f121-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'tests/api.test.ts'),
    'import { createApiApp } from "../server/app.ts";\nexport async function run() { return fetch("http://127.0.0.1/api/health"); }\n',
  );
  fs.writeFileSync(
    path.join(dir, 'tests/ui.test.ts'),
    'export function render() { return "ok"; }\n',
  );
  fs.writeFileSync(
    path.join(dir, 'tests/sim.test.ts'),
    'export function simulate() { return true; }\n',
  );
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: `tsx --test ${legacyTests}` }, dependencies: {}, devDependencies: {} }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/module-ownership-registry.json'),
    JSON.stringify({ modules: [{ id: 'mod.a' }, { id: 'mod.b' }] }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/api-contract-governance.json'),
    JSON.stringify({ contractRegistry: [{ id: 'SC-01' }] }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/e2e-testing-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.21.fixture',
      classifications: [
        { id: 'UI_USER_JOURNEY' },
        { id: 'API_DRIVEN_WORKFLOW' },
        { id: 'CROSS_MODULE_BUSINESS_WORKFLOW' },
        { id: 'CRITICAL_FAILURE_RECOVERY_JOURNEY' },
      ],
      executionFidelityLevels: [
        { id: 'REAL_BUILT_SERVER_HTTP_E2E' },
        { id: 'REAL_EXPRESS_APP_HTTP_WORKFLOW' },
        { id: 'SSR_AND_CLIENT_HARNESS' },
        { id: 'IN_PROCESS_SIMULATED_WORKFLOW' },
        { id: 'BROWSER_E2E_UNAVAILABLE' },
      ],
      requiredScenarioTypes: ['SUCCESS', 'VALIDATION_ERROR', 'AUTHORIZATION_FAILURE', 'EMPTY_STATE', 'RECOVERY_BEHAVIOR'],
      toolingReality: {
        playwrightInstalled: false,
        cypressInstalled: false,
        puppeteerInstalled: false,
        seleniumInstalled: false,
        maestroInstalled: false,
        e2eConfigFilesPresent: false,
        browserE2ECount: 0,
        mobileE2ECount: 0,
      },
      isolationAndSafetyPolicy: {
        forbidProductionServices: true,
        forbidRealCustomerData: true,
        syntheticFixturesOnly: true,
        ephemeralLocalhostPortsOnly: true,
        requireCleanupInFinally: true,
        allowedLocalHosts: ['127.0.0.1', 'localhost'],
      },
      diagnosticEvidencePolicy: {
        screenshotsSupported: false,
        browserTracesSupported: false,
        videoCaptureSupported: false,
        secretRedactionRequired: true,
      },
      unimplementedOrUntestableWorkflows: [],
      workflowRegistry: [
        {
          id: 'WF-01',
          classification: 'API_DRIVEN_WORKFLOW',
          fidelity: 'REAL_EXPRESS_APP_HTTP_WORKFLOW',
          isBrowserE2E: false,
          isRealHttpE2E: true,
          ownerModuleId: 'mod.a',
          contractIds: ['SC-01'],
          scenarios: ['SUCCESS', 'AUTHORIZATION_FAILURE'],
          testFiles: ['tests/api.test.ts'],
        },
        {
          id: 'WF-02',
          classification: 'UI_USER_JOURNEY',
          fidelity: 'SSR_AND_CLIENT_HARNESS',
          isBrowserE2E: false,
          isRealHttpE2E: false,
          ownerModuleId: 'mod.b',
          contractIds: ['SC-01'],
          scenarios: ['SUCCESS', 'EMPTY_STATE'],
          testFiles: ['tests/ui.test.ts'],
        },
        {
          id: 'WF-03',
          classification: 'CROSS_MODULE_BUSINESS_WORKFLOW',
          fidelity: 'IN_PROCESS_SIMULATED_WORKFLOW',
          isBrowserE2E: false,
          isRealHttpE2E: false,
          ownerModuleId: 'mod.b',
          contractIds: ['SC-01'],
          scenarios: ['SUCCESS', 'RECOVERY_BEHAVIOR'],
          testFiles: ['tests/sim.test.ts'],
        },
      ],
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.21: real repository passes verify-e2e-testing.mjs with honest tooling and fidelity counts', () => {
  const res = runJson(E2E_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.21.v1');
  assert.equal(res.json.stats.workflowCount, 16);
  assert.equal(res.json.stats.builtServerHttpE2ECount, 1);
  assert.equal(res.json.stats.expressHttpWorkflowCount, 10);
  assert.equal(res.json.stats.ssrClientHarnessCount, 1);
  assert.equal(res.json.stats.simulatedWorkflowCount, 4);
  assert.equal(res.json.stats.browserE2ECount, 0);
  assert.equal(res.json.stats.mobileE2ECount, 0);
  assert.equal(res.json.stats.unimplementedWorkflowCount, 4);
  assert.equal(res.json.stats.gapCount, 7);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.21: verify-architecture.mjs integrates E2E_TESTING without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.e2eTestingValidated, true);
  assert.equal(res.json.stats.e2eWorkflowCount, 16);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.e2eTestingWarnings), true);
  assert.equal(res.json.e2eTestingWarnings?.length, 2);
});

test('F1.21: package.json registers verify:e2e and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['verify:e2e'], 'node scripts/verify-e2e-testing.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.21: live Express loopback journey validates health, fail-closed 401 boundaries, and sanitized 404 recovery', async () => {
  const env = loadServerEnv();
  const app = createApiApp(env);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean };
    assert.equal(healthJson.ok, true);

    for (const protectedPath of ['/api/catalogue/products', '/api/inventory/balances/prod-synthetic-001', '/api/warehouses']) {
      const res = await fetch(`${baseUrl}${protectedPath}`, {
        headers: { 'x-tenant-id': 'tenant-spoofed' },
      });
      assert.equal(res.status, 401, `Expected 401 fail-closed for ${protectedPath}`);
      const body = (await res.json()) as { ok: boolean; error?: { code?: string } };
      assert.equal(body.ok, false);
      assert.equal(typeof body.error?.code, 'string');
    }

    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist-f121`);
    assert.equal(notFoundRes.status, 404);
    const notFoundJson = (await notFoundRes.json()) as { ok: boolean; error?: { code?: string } };
    assert.equal(notFoundJson.ok, false);
    assert.equal(notFoundJson.error?.code, 'NOT_FOUND');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('F1.21: validator rejects false browser/mobile E2E, screenshot claims, mislabeled simulated tests, bad refs, and unsafe hosts', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(E2E_VALIDATOR, ['--root', dir]).status, 0);

    const policyPath = path.join(dir, 'docs/e2e-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      toolingReality: { playwrightInstalled: boolean; maestroInstalled: boolean; browserE2ECount: number; mobileE2ECount: number };
      diagnosticEvidencePolicy: { screenshotsSupported: boolean; secretRedactionRequired: boolean };
      isolationAndSafetyPolicy: { forbidProductionServices: boolean };
      workflowRegistry: Array<{ isBrowserE2E: boolean; isRealHttpE2E: boolean; ownerModuleId: string; contractIds: string[] }>;
    };
    policy.toolingReality.playwrightInstalled = true;
    policy.toolingReality.maestroInstalled = true;
    policy.toolingReality.browserE2ECount = 2;
    policy.toolingReality.mobileE2ECount = 1;
    policy.diagnosticEvidencePolicy.screenshotsSupported = true;
    policy.diagnosticEvidencePolicy.secretRedactionRequired = false;
    policy.isolationAndSafetyPolicy.forbidProductionServices = false;
    policy.workflowRegistry[1].isBrowserE2E = true;
    policy.workflowRegistry[2].isRealHttpE2E = true;
    policy.workflowRegistry[2].ownerModuleId = 'mod.unknown';
    policy.workflowRegistry[2].contractIds = ['SC-999'];
    fs.writeFileSync(policyPath, JSON.stringify(policy));
    const disallowedUrl = ['https://', 'prod.customer-service.org', '/api'].join('');
    fs.writeFileSync(path.join(dir, 'tests/sim.test.ts'), `export const url = "${disallowedUrl}";\n`);

    const bad = runJson(E2E_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.ok(bad.json.errors.some((e) => e.includes('playwrightInstalled')));
    assert.ok(bad.json.errors.some((e) => e.includes('maestroInstalled')));
    assert.ok(bad.json.errors.some((e) => e.includes('browserE2ECount=2')));
    assert.ok(bad.json.errors.some((e) => e.includes('mobileE2ECount=1')));
    assert.ok(bad.json.errors.some((e) => e.includes('screenshots/traces/video')));
    assert.ok(bad.json.errors.some((e) => e.includes('secretRedactionRequired')));
    assert.ok(bad.json.errors.some((e) => e.includes('forbidProductionServices')));
    assert.ok(bad.json.errors.some((e) => e.includes('SSR_AND_CLIENT_HARNESS workflow WF-02')));
    assert.ok(bad.json.errors.some((e) => e.includes('IN_PROCESS_SIMULATED_WORKFLOW WF-03')));
    assert.ok(bad.json.errors.some((e) => e.includes('mod.unknown')));
    assert.ok(bad.json.errors.some((e) => e.includes('SC-999')));
    assert.ok(bad.json.errors.some((e) => e.includes('prod.customer-service.org')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.21: validator rejects missing policy and scripts.test count drift', () => {
  const dir = makeCleanFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'tsx --test tests/only.test.ts' }, dependencies: {}, devDependencies: {} }),
    );
    const drift = runJson(E2E_VALIDATOR, ['--root', dir]);
    assert.equal(drift.status, 1);
    assert.ok(drift.json.errors.some((e) => e.includes('OBS-P3713-02')));

    const missing = runJson(E2E_VALIDATOR, ['--root', dir, '--policy', path.join(dir, 'docs/missing.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.errors.some((e) => e.includes('Missing policy file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
