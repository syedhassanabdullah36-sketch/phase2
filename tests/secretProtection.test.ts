import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const SP_VALIDATOR = path.join(ROOT, 'scripts/verify-secret-protection.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');
const RN_VALIDATOR = path.join(ROOT, 'scripts/verify-regression-testing.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string | null;
  stats: Record<string, number | boolean | string>;
  findingsByRule?: Record<string, number>;
  errors: string[];
  warnings: string[];
  secretProtectionWarnings?: string[];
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f124-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/clean.ts'), 'export const value = "synthetic";\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\ndist/\n*.log\n.env*\n!.env.example\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'GEMINI_API_KEY=\nSESSION_SIGNING_SECRET=\n');
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: `tsx --test ${legacyTests}` }, dependencies: {}, devDependencies: {} }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/secret-protection-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.24.fixture',
      dataClassifications: [
        { id: 'PUBLIC' },
        { id: 'INTERNAL' },
        { id: 'CONFIDENTIAL' },
        { id: 'SECRET' },
        { id: 'RESTRICTED_PERSONAL_BUSINESS_DATA' },
      ],
      lifecycleGovernance: { automatedRotationSystemImplemented: false },
      loggingAndRedactionPolicy: {
        neverLogSecretValues: true,
        neverExposeSecretsInErrors: true,
        neverPrintDiscoveredSecretsInReports: true,
      },
      gitignoreRequirements: {
        requiredPatterns: ['.env*', '!.env.example', '*.log', 'node_modules/', 'dist/'],
        forbiddenCommittedEnvFiles: ['.env', '.env.local'],
      },
      envExamplePolicy: { path: '.env.example', requireEmptyValues: true },
      approvedExceptions: [],
      hostingControlReality: {
        githubSecretScanningActive: false,
        githubPushProtectionActive: false,
        remoteVaultOrKmsIntegrated: false,
        serverSideSecretRotationActive: false,
      },
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.24: real repository passes verify-secret-protection.mjs with 0 unapproved findings and 4 auditable exceptions', () => {
  const res = runJson(SP_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.24.v1');
  assert.equal(res.json.stats.classificationCount, 5);
  assert.ok((res.json.stats.scannedFiles as number) >= 1070);
  assert.equal(res.json.stats.approvedExceptionMatches, 4);
  assert.equal(res.json.stats.unapprovedFindings, 0);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.24: verify-architecture.mjs integrates SECRET_PROTECTION without altering F1.03 warnings or F1.22 baselines', () => {
  const arch = runJson(ARCH_VALIDATOR);
  assert.equal(arch.status, 0, arch.stderr || arch.stdout);
  assert.equal(arch.json.ok, true);
  assert.equal(arch.json.stats.secretProtectionValidated, true);
  assert.equal(arch.json.stats.secretApprovedExceptions, 4);
  assert.equal(arch.json.stats.secretUnapprovedFindings, 0);
  assert.deepEqual(arch.json.warnings, []);
  assert.equal(Array.isArray(arch.json.secretProtectionWarnings), true);
  assert.equal(arch.json.secretProtectionWarnings?.length, 2);

  const rn = runJson(RN_VALIDATOR);
  assert.equal(rn.status, 0, rn.stderr || rn.stdout);
  assert.equal(rn.json.ok, true);
});

test('F1.24: package.json registers verify:secrets and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['verify:secrets'], 'node scripts/verify-secret-protection.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.24: validator detects unapproved secrets WITHOUT leaking values, rejects .env/.gitignore drift, and blocks false hosting claims', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(SP_VALIDATOR, ['--root', dir]).status, 0);

    // Construct fake violating tokens dynamically so this file itself never triggers scanners
    const fakeAws = ['AK', 'IA', '0123456789ABCDEF'].join('');
    const fakeDb = ['post', 'gres://', 'admin:', 's3cr3tPass', '@db.internal/app'].join('');
    fs.writeFileSync(path.join(dir, 'src/leak.ts'), `const a = "${fakeAws}";\nconst d = "${fakeDb}";\n`);
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\ndist/\n');
    fs.writeFileSync(path.join(dir, '.env.example'), 'GEMINI_API_KEY=not-empty\n');
    fs.writeFileSync(path.join(dir, '.env.local'), 'LOCAL_FLAG=placeholder\n');

    const policyPath = path.join(dir, 'docs/secret-protection-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      hostingControlReality: {
        githubSecretScanningActive: boolean;
        remoteVaultOrKmsIntegrated: boolean;
        serverSideSecretRotationActive: boolean;
      };
      loggingAndRedactionPolicy: { neverLogSecretValues: boolean };
    };
    policy.hostingControlReality.githubSecretScanningActive = true;
    policy.hostingControlReality.remoteVaultOrKmsIntegrated = true;
    policy.hostingControlReality.serverSideSecretRotationActive = true;
    policy.loggingAndRedactionPolicy.neverLogSecretValues = false;
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const bad = runJson(SP_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    // CRITICAL: stdout/JSON must NEVER expose the matched secret values!
    assert.equal(bad.stdout.includes(fakeAws), false);
    assert.equal(bad.stdout.includes('s3cr3tPass'), false);
    assert.equal(bad.stdout.includes('not-empty'), false);

    assert.ok(bad.json.errors.some((e) => e.includes('AWS_ACCESS_KEY')));
    assert.ok(bad.json.errors.some((e) => e.includes('DB_URL_WITH_CREDS')));
    assert.ok(bad.json.errors.some((e) => e.includes('VALUE_REDACTED')));
    assert.ok(bad.json.errors.some((e) => e.includes('.env*')));
    assert.ok(bad.json.errors.some((e) => e.includes('must be empty placeholder')));
    assert.ok(bad.json.errors.some((e) => e.includes('.env.local')));
    assert.ok(bad.json.errors.some((e) => e.includes('githubSecretScanningActive')));
    assert.ok(bad.json.errors.some((e) => e.includes('remoteVaultOrKmsIntegrated')));
    assert.ok(bad.json.errors.some((e) => e.includes('Automated secret rotation')));
    assert.ok(bad.json.errors.some((e) => e.includes('neverLogSecretValues')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.24: validator rejects missing policy and scripts.test count drift', () => {
  const dir = makeCleanFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'tsx --test tests/only.test.ts' }, dependencies: {}, devDependencies: {} }),
    );
    const drift = runJson(SP_VALIDATOR, ['--root', dir]);
    assert.equal(drift.status, 1);
    assert.ok(drift.json.errors.some((e) => e.includes('OBS-P3713-02')));

    const missing = runJson(SP_VALIDATOR, ['--root', dir, '--policy', path.join(dir, 'docs/missing.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.errors.some((e) => e.includes('Missing policy file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
