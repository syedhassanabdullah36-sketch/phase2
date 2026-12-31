import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const INT_VALIDATOR = path.join(ROOT, 'scripts/verify-integration-testing.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string;
  stats: Record<string, number | boolean>;
  errors: string[];
  warnings: string[];
  integrationTestingWarnings?: string[];
  newViolations?: Array<{ ruleId: string; message: string }>;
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

function makeCleanIntegrationFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f119-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/shared'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'docs/architecture-boundary-policy.json'),
    JSON.stringify({
      policyVersion: 'fixture.v1',
      expectedSharedBarrelExports: [],
      approvedExceptions: [],
      baselineViolations: [],
    }),
  );
  fs.writeFileSync(path.join(dir, 'src/shared/index.ts'), 'export const OK = true;\n');
  fs.writeFileSync(path.join(dir, 'docs/fixture-contract.json'), '{}');

  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture',
        type: 'module',
        scripts: {
          test: `tsx --test ${legacyTests}`,
          'test:all': 'npm run build && node scripts/run-all-tests.mjs',
        },
        dependencies: {},
        devDependencies: {},
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(dir, 'tests/startup.test.ts'),
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'const host = "127.0.0.1";',
      'const signal = "SIGTERM";',
      'const expected = "not_connected_unverified";',
      'test("startup", () => { assert.ok(host && signal && expected); });',
      '',
    ].join('\n'),
  );

  fs.writeFileSync(
    path.join(dir, 'docs/integration-testing-policy.json'),
    JSON.stringify(
      {
        policyVersion: 'f1.19.fixture',
        classifications: [
          { id: 'MODULE_TO_MODULE' },
          { id: 'SERVICE_BOUNDARY' },
          { id: 'PERSISTENCE_BOUNDARY' },
          { id: 'CONFIG_AND_INFRASTRUCTURE' },
        ],
        boundaryFidelityLevels: [
          { id: 'REAL_RUNTIME_VERIFIED' },
          { id: 'IN_PROCESS_REAL_MODULE' },
          { id: 'CONTROLLED_TEST_DOUBLE' },
          { id: 'UNAVAILABLE_FAIL_CLOSED' },
        ],
        infrastructureReality: {
          postgresInstalled: false,
          sqliteDriverInstalled: false,
          redisInstalled: false,
        },
        realDatabaseIntegrationTests: [],
        contractTraceability: [{ standard: 'F1.06', file: 'docs/fixture-contract.json' }],
        setupTeardownAndIsolationPolicy: {
          forbidProductionServiceCalls: true,
          allowedLocalHosts: ['127.0.0.1', 'localhost', 'example.com', 'example.invalid'],
          legacyScriptsTestFileCount: 23,
        },
        failureAndResilienceScenarios: [
          { id: 'FAILURE_PROPAGATION' },
          { id: 'TIMEOUT_HANDLING' },
          { id: 'DUPLICATE_REQUEST_IDEMPOTENCY' },
          { id: 'TENANT_ISOLATION' },
        ],
        registeredSuites: [
          {
            file: 'tests/startup.test.ts',
            classification: 'CONFIG_AND_INFRASTRUCTURE',
            fidelity: 'REAL_RUNTIME_VERIFIED',
          },
        ],
        unresolvedGaps: [],
      },
      null,
      2,
    ),
  );
  return dir;
}

test('F1.19: real repository passes verify-integration-testing.mjs with exact expected stats', () => {
  const res = runJson(INT_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.19.v1');
  assert.equal(res.json.stats.classificationCount, 4);
  assert.equal(res.json.stats.registeredSuiteCount, 23);
  assert.equal(res.json.stats.moduleToModuleCount, 12);
  assert.equal(res.json.stats.serviceBoundaryCount, 8);
  assert.equal(res.json.stats.configInfraCount, 3);
  assert.equal(res.json.stats.realRuntimeVerifiedCount, 1);
  assert.equal(res.json.stats.realDatabaseTestCount, 0);
  assert.equal(res.json.stats.contractRefCount, 7);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
  assert.deepEqual(res.json.errors, []);
});

test('F1.19: verify-architecture.mjs integrates INTEGRATION_TESTING without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.integrationTestingValidated, true);
  assert.equal(res.json.stats.integrationSuiteCount, 23);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.integrationTestingWarnings), true);
  assert.equal(res.json.integrationTestingWarnings?.length, 2);
});

test('F1.19: package.json registers verify:integration-testing and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(pkg.scripts['verify:integration-testing'], 'node scripts/verify-integration-testing.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.19: synthetic clean fixture passes integrated validator and fails with INTEGRATION_TESTING on false DB claim', () => {
  const dir = makeCleanIntegrationFixture();
  try {
    const clean = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(clean.status, 0, clean.stdout);
    assert.equal(clean.json.ok, true);
    assert.equal(clean.json.stats.integrationTestingValidated, true);

    const policyPath = path.join(dir, 'docs/integration-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      infrastructureReality: { postgresInstalled: boolean; redisInstalled: boolean };
      realDatabaseIntegrationTests: string[];
      registeredSuites: Array<{ file: string; classification: string; fidelity: string }>;
    };
    policy.infrastructureReality.postgresInstalled = true;
    policy.infrastructureReality.redisInstalled = true;
    policy.realDatabaseIntegrationTests = ['tests/fakePg.test.ts'];
    policy.registeredSuites[0].fidelity = 'REAL_DATABASE_INTEGRATION';
    fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));

    const bad = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.ok, false);
    const violations = (bad.json.newViolations ?? []).filter((v) => v.ruleId === 'INTEGRATION_TESTING');
    assert.ok(violations.some((v) => v.message.includes('postgresInstalled')));
    assert.ok(violations.some((v) => v.message.includes('redisInstalled')));
    assert.ok(violations.some((v) => v.message.includes('realDatabaseIntegrationTests')));
    assert.ok(violations.some((v) => v.message.includes('REAL_DATABASE_INTEGRATION')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.19: rejects missing contract traceability file, duplicate suite, and missing suite file', () => {
  const dir = makeCleanIntegrationFixture();
  try {
    const policyPath = path.join(dir, 'docs/integration-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      contractTraceability: Array<{ standard: string; file: string }>;
      registeredSuites: Array<{ file: string; classification: string; fidelity: string }>;
    };
    policy.contractTraceability.push({ standard: 'F1.12', file: 'docs/missing-contract.json' });
    policy.registeredSuites.push({
      file: 'tests/startup.test.ts',
      classification: 'CONFIG_AND_INFRASTRUCTURE',
      fidelity: 'REAL_RUNTIME_VERIFIED',
    });
    policy.registeredSuites.push({
      file: 'tests/doesNotExist.test.ts',
      classification: 'MODULE_TO_MODULE',
      fidelity: 'IN_PROCESS_REAL_MODULE',
    });
    fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));

    const res = runJson(INT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('missing-contract.json')));
    assert.ok(res.json.errors.some((e) => e.includes('Duplicate registered suite')));
    assert.ok(res.json.errors.some((e) => e.includes('doesNotExist.test.ts')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.19: rejects external production host URL and weakened startup.test.ts teardown/honesty check', () => {
  const dir = makeCleanIntegrationFixture();
  try {
    const extUrl = ['https://', 'prod.external-api.example-blocked.org', '/v1'].join('');
    fs.writeFileSync(
      path.join(dir, 'tests/startup.test.ts'),
      `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("weak", () => { assert.ok("${extUrl}"); });\n`,
    );

    const res = runJson(INT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('prod.external-api.example-blocked.org')));
    assert.ok(res.json.errors.some((e) => e.includes('SIGTERM')));
    assert.ok(res.json.errors.some((e) => e.includes('not_connected_unverified')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.19: rejects scripts.test drift, missing PERSISTENCE_BOUNDARY classification, and forbidProductionServiceCalls=false', () => {
  const dir = makeCleanIntegrationFixture();
  try {
    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts.test = 'tsx --test tests/only-one.test.ts';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const policyPath = path.join(dir, 'docs/integration-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      classifications: Array<{ id: string }>;
      setupTeardownAndIsolationPolicy: { forbidProductionServiceCalls: boolean };
    };
    policy.classifications = policy.classifications.filter((c) => c.id !== 'PERSISTENCE_BOUNDARY');
    policy.setupTeardownAndIsolationPolicy.forbidProductionServiceCalls = false;
    fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));

    const res = runJson(INT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('OBS-P3713-02')));
    assert.ok(res.json.errors.some((e) => e.includes('PERSISTENCE_BOUNDARY')));
    assert.ok(res.json.errors.some((e) => e.includes('forbidProductionServiceCalls')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
