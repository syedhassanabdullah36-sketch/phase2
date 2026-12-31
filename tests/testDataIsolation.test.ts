import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const TDI_VALIDATOR = path.join(ROOT, 'scripts/verify-test-data-isolation.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');
const RN_VALIDATOR = path.join(ROOT, 'scripts/verify-regression-testing.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string | null;
  stats: Record<string, number | boolean | string>;
  errors: string[];
  warnings: string[];
  testDataWarnings?: string[];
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f123-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'tests/sample.test.ts'),
    'import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n',
  );
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: `tsx --test ${legacyTests}` }, dependencies: {}, devDependencies: {} }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/test-data-isolation-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.23.fixture',
      dataClassifications: [
        { id: 'STATIC_FIXTURES', allowedInAutomatedTests: true, prohibitedInAutomatedTests: false },
        { id: 'GENERATED_TEST_DATA', allowedInAutomatedTests: true, prohibitedInAutomatedTests: false },
        { id: 'SYNTHETIC_BUSINESS_DATA', allowedInAutomatedTests: true, prohibitedInAutomatedTests: false },
        { id: 'EXTERNAL_SERVICE_TEST_DATA', allowedInAutomatedTests: true, prohibitedInAutomatedTests: false },
        { id: 'SENSITIVE_RESTRICTED_DATA', allowedInAutomatedTests: false, prohibitedInAutomatedTests: true },
      ],
      prohibitedDataPolicy: {
        forbidProductionCustomerData: true,
        forbidRealCredentials: true,
        forbidRealSensitiveRecords: true,
        maskingAloneMakesProdDataSafe: false,
      },
      fixtureGovernance: {
        dedicatedFixtureDirExists: false,
      },
      determinismPolicy: {
        forbidUncontrolledMathRandom: true,
        forbidSharedMutableCrossTestState: true,
        requireOrderIndependence: true,
      },
      isolationLevels: [
        { id: 'FILE', supported: true },
        { id: 'SUITE', supported: true },
        { id: 'PROCESS', supported: true },
        { id: 'TENANT', supported: true },
        { id: 'DATABASE', supported: false },
      ],
      cleanupAndParallelismPolicy: {
        requireCleanupForTempDirs: true,
        requireEphemeralPortZero: true,
        databaseTransactionCleanupAvailable: false,
        containerInfrastructureInstalled: false,
      },
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.23: real repository passes verify-test-data-isolation.mjs with zero secret, randomness, temp-leak, or port violations', () => {
  const res = runJson(TDI_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.23.v1');
  assert.equal(res.json.stats.dataClassCount, 5);
  assert.equal(res.json.stats.isolationLevelCount, 5);
  assert.ok((res.json.stats.scannedTestFiles as number) >= 240);
  assert.equal(res.json.stats.secretPatternHits, 0);
  assert.equal(res.json.stats.mathRandomHits, 0);
  assert.equal(res.json.stats.unpairedTempDirHits, 0);
  assert.equal(res.json.stats.hardcodedPortHits, 0);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.23: verify-architecture.mjs integrates TEST_DATA_ISOLATION without altering F1.03 warnings or F1.22 baselines', () => {
  const arch = runJson(ARCH_VALIDATOR);
  assert.equal(arch.status, 0, arch.stderr || arch.stdout);
  assert.equal(arch.json.ok, true);
  assert.equal(arch.json.stats.testDataIsolationValidated, true);
  assert.ok((arch.json.stats.testDataScannedFiles as number) >= 240);
  assert.deepEqual(arch.json.warnings, []);
  assert.equal(Array.isArray(arch.json.testDataWarnings), true);
  assert.equal(arch.json.testDataWarnings?.length, 2);

  const rn = runJson(RN_VALIDATOR);
  assert.equal(rn.status, 0, rn.stderr || rn.stdout);
  assert.equal(rn.json.ok, true);
});

test('F1.23: package.json registers verify:test-data and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['verify:test-data'], 'node scripts/verify-test-data-isolation.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.23: validator rejects secret patterns, Math.random(), unpaired mkdtemp, hardcoded ports, and false DB/masking claims', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(TDI_VALIDATOR, ['--root', dir]).status, 0);

    // Build synthetic violating tokens dynamically so this file stays clean
    const fakeAwsKey = ['AK', 'IA', '0123456789ABCDEF'].join('');
    const randExpr = ['Math', '.random()'].join('');
    const mkExpr = ['fs.mkdtemp', 'Sync("/tmp/x-")'].join('');
    const listenExpr = ['srv.', 'listen(3000)'].join('');
    fs.writeFileSync(
      path.join(dir, 'tests/bad.test.ts'),
      `const k = "${fakeAwsKey}"; const r = ${randExpr}; ${mkExpr}; ${listenExpr};\n`,
    );

    const policyPath = path.join(dir, 'docs/test-data-isolation-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      dataClassifications: Array<{ id: string; allowedInAutomatedTests: boolean; prohibitedInAutomatedTests: boolean }>;
      prohibitedDataPolicy: { forbidProductionCustomerData: boolean; maskingAloneMakesProdDataSafe: boolean };
      fixtureGovernance: { dedicatedFixtureDirExists: boolean };
      isolationLevels: Array<{ id: string; supported: boolean }>;
      cleanupAndParallelismPolicy: { databaseTransactionCleanupAvailable: boolean; containerInfrastructureInstalled: boolean };
    };
    const sens = policy.dataClassifications.find((c) => c.id === 'SENSITIVE_RESTRICTED_DATA');
    if (sens) sens.prohibitedInAutomatedTests = false;
    policy.prohibitedDataPolicy.forbidProductionCustomerData = false;
    policy.prohibitedDataPolicy.maskingAloneMakesProdDataSafe = true;
    policy.fixtureGovernance.dedicatedFixtureDirExists = true;
    const dbIso = policy.isolationLevels.find((l) => l.id === 'DATABASE');
    if (dbIso) dbIso.supported = true;
    policy.cleanupAndParallelismPolicy.databaseTransactionCleanupAvailable = true;
    policy.cleanupAndParallelismPolicy.containerInfrastructureInstalled = true;
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const bad = runJson(TDI_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.ok(bad.json.errors.some((e) => e.includes('AWS_ACCESS_KEY')));
    assert.ok(bad.json.errors.some((e) => e.includes('Math.random()')));
    assert.ok(bad.json.errors.some((e) => e.includes('mkdtemp* without rmSync')));
    assert.ok(bad.json.errors.some((e) => e.includes('non-ephemeral port "3000"')));
    assert.ok(bad.json.errors.some((e) => e.includes('SENSITIVE_RESTRICTED_DATA')));
    assert.ok(bad.json.errors.some((e) => e.includes('forbidProductionCustomerData')));
    assert.ok(bad.json.errors.some((e) => e.includes('maskingAloneMakesProdDataSafe')));
    assert.ok(bad.json.errors.some((e) => e.includes('dedicatedFixtureDirExists')));
    assert.ok(bad.json.errors.some((e) => e.includes('DATABASE isolation')));
    assert.ok(bad.json.errors.some((e) => e.includes('databaseTransactionCleanupAvailable')));
    assert.ok(bad.json.errors.some((e) => e.includes('containerInfrastructureInstalled')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.23: validator rejects missing policy and scripts.test count drift', () => {
  const dir = makeCleanFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'tsx --test tests/only.test.ts' }, dependencies: {}, devDependencies: {} }),
    );
    const drift = runJson(TDI_VALIDATOR, ['--root', dir]);
    assert.equal(drift.status, 1);
    assert.ok(drift.json.errors.some((e) => e.includes('OBS-P3713-02')));

    const missing = runJson(TDI_VALIDATOR, ['--root', dir, '--policy', path.join(dir, 'docs/missing.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.errors.some((e) => e.includes('Missing policy file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
