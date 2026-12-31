import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const DS_VALIDATOR = path.join(ROOT, 'scripts/verify-dependency-security.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');
const RN_VALIDATOR = path.join(ROOT, 'scripts/verify-regression-testing.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string | null;
  stats: Record<string, number | boolean | string>;
  errors: string[];
  warnings: string[];
  dependencySecurityWarnings?: string[];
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f125-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules/pkg-ok'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'node_modules/pkg-ok/package.json'),
    JSON.stringify({ name: 'pkg-ok', version: '1.0.0', license: 'MIT' }),
  );
  const lockContent = '{\n  "packages": {\n    "pkg-ok": ["pkg-ok@1.0.0", "", {}, "sha512-abc123=="]\n  }\n}\n';
  fs.writeFileSync(path.join(dir, 'bun.lock'), lockContent);
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      type: 'module',
      scripts: { test: `tsx --test ${legacyTests}` },
      dependencies: { 'pkg-ok': '^1.0.0' },
      devDependencies: {},
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'docs/dependency-security-license-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.25.fixture',
      vulnerabilitySeverityClassifications: [
        { id: 'CRITICAL' },
        { id: 'HIGH' },
        { id: 'MODERATE' },
        { id: 'LOW' },
        { id: 'UNKNOWN' },
      ],
      vulnerabilityAssessmentReality: {
        authoritativeAdvisoryScanExecuted: false,
        missingDataTreatedAsZeroVulnerabilities: false,
        scannersInstalled: { snyk: false, trivy: false },
      },
      licenseClassifications: [
        { id: 'PERMISSIVE' },
        { id: 'WEAK_COPYLEFT' },
        { id: 'STRONG_COPYLEFT' },
        { id: 'COMMERCIAL_PROPRIETARY' },
        { id: 'UNKNOWN_UNVERIFIED' },
      ],
      approvedTransitiveExceptions: [],
      provenanceAndIntegrity: {
        authoritativeLockfile: 'bun.lock',
        expectedBunLockSha256: sha256(lockContent),
        requireIntegrityHashPerEntry: true,
      },
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.25: real repository passes verify-dependency-security.mjs with exact inventory, lockfile integrity, and honest license counts', () => {
  const res = runJson(DS_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.25.v1');
  assert.equal(res.json.stats.directProdCount, 9);
  assert.equal(res.json.stats.directDevCount, 9);
  assert.equal(res.json.stats.directTotalCount, 18);
  assert.equal(res.json.stats.installedPackageCount, 184);
  assert.equal(res.json.stats.lockfileEntryCount, 292);
  assert.equal(res.json.stats.lockfileIntegrityCount, 292);
  assert.equal(res.json.stats.permissiveCount, 182);
  assert.equal(res.json.stats.weakCopyleftCount, 2);
  assert.equal(res.json.stats.strongCopyleftCount, 0);
  assert.equal(res.json.stats.commercialCount, 0);
  assert.equal(res.json.stats.unknownLicenseCount, 0);
  assert.equal(res.json.stats.approvedExceptionMatches, 3);
  assert.equal(res.json.stats.unapprovedLicenseFindings, 0);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.25: verify-architecture.mjs integrates DEPENDENCY_SECURITY without altering F1.03 warnings or F1.22 baselines', () => {
  const arch = runJson(ARCH_VALIDATOR);
  assert.equal(arch.status, 0, arch.stderr || arch.stdout);
  assert.equal(arch.json.ok, true);
  assert.equal(arch.json.stats.dependencySecurityValidated, true);
  assert.equal(arch.json.stats.installedPackageCount, 184);
  assert.equal(arch.json.stats.lockfileIntegrityCount, 292);
  assert.equal(arch.json.stats.depLicenseExceptions, 3);
  assert.deepEqual(arch.json.warnings, []);
  assert.equal(Array.isArray(arch.json.dependencySecurityWarnings), true);
  assert.equal(arch.json.dependencySecurityWarnings?.length, 3);

  const rn = runJson(RN_VALIDATOR);
  assert.equal(rn.status, 0, rn.stderr || rn.stdout);
  assert.equal(rn.json.ok, true);
});

test('F1.25: package.json registers verify:dep-security, preserves scripts.test (23 files), and makes zero dependency changes', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(pkg.scripts['verify:dep-security'], 'node scripts/verify-dependency-security.mjs');
  assert.equal(Object.keys(pkg.dependencies).length, 9);
  assert.equal(Object.keys(pkg.devDependencies).length, 9);
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.25: validator rejects false advisory/scanner claims, lockfile tampering, missing integrity hashes, and unapproved licenses', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(DS_VALIDATOR, ['--root', dir]).status, 0);

    // Tamper bun.lock & remove integrity hash
    fs.writeFileSync(path.join(dir, 'bun.lock'), '{\n  "packages": {\n    "pkg-ok": ["pkg-ok@1.0.0", "", {}, ""]\n  }\n}\n');
    // Inject strong copyleft, unapproved weak copyleft, and missing license packages
    fs.mkdirSync(path.join(dir, 'node_modules/pkg-gpl'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/pkg-gpl/package.json'), JSON.stringify({ name: 'pkg-gpl', version: '1.0.0', license: 'GPL-3.0' }));
    fs.mkdirSync(path.join(dir, 'node_modules/pkg-mpl'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/pkg-mpl/package.json'), JSON.stringify({ name: 'pkg-mpl', version: '1.0.0', license: 'MPL-2.0' }));
    fs.mkdirSync(path.join(dir, 'node_modules/pkg-nolic'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/pkg-nolic/package.json'), JSON.stringify({ name: 'pkg-nolic', version: '1.0.0' }));

    const policyPath = path.join(dir, 'docs/dependency-security-license-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      vulnerabilityAssessmentReality: {
        authoritativeAdvisoryScanExecuted: boolean;
        missingDataTreatedAsZeroVulnerabilities: boolean;
        scannersInstalled: { snyk: boolean };
      };
    };
    policy.vulnerabilityAssessmentReality.authoritativeAdvisoryScanExecuted = true;
    policy.vulnerabilityAssessmentReality.missingDataTreatedAsZeroVulnerabilities = true;
    policy.vulnerabilityAssessmentReality.scannersInstalled.snyk = true;
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const bad = runJson(DS_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.ok(bad.json.errors.some((e) => e.includes('missingDataTreatedAsZeroVulnerabilities')));
    assert.ok(bad.json.errors.some((e) => e.includes('authoritativeAdvisoryScanExecuted')));
    assert.ok(bad.json.errors.some((e) => e.includes('Scanner "snyk"')));
    assert.ok(bad.json.errors.some((e) => e.includes('SHA-256 mismatch')));
    assert.ok(bad.json.errors.some((e) => e.includes('fewer sha512 integrity hashes')));
    assert.ok(bad.json.errors.some((e) => e.includes('STRONG_COPYLEFT') && e.includes('pkg-gpl')));
    assert.ok(bad.json.errors.some((e) => e.includes('WEAK_COPYLEFT') && e.includes('pkg-mpl')));
    assert.ok(bad.json.errors.some((e) => e.includes('UNKNOWN_UNVERIFIED') && e.includes('pkg-nolic')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.25: validator rejects missing policy and scripts.test count drift', () => {
  const dir = makeCleanFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'tsx --test tests/only.test.ts' }, dependencies: {}, devDependencies: {} }),
    );
    const drift = runJson(DS_VALIDATOR, ['--root', dir]);
    assert.equal(drift.status, 1);
    assert.ok(drift.json.errors.some((e) => e.includes('OBS-P3713-02')));

    const missing = runJson(DS_VALIDATOR, ['--root', dir, '--policy', path.join(dir, 'docs/missing.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.errors.some((e) => e.includes('Missing policy file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
