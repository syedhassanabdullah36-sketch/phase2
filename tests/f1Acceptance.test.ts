import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  auditCrossPolicyConsistency,
  collectCanonicalGaps,
  runF1Acceptance,
} from '../scripts/run-f1-acceptance.mjs';

const ROOT = process.cwd();

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeLegacyTestScript(count = 23): string {
  return `tsx --test ${Array.from({ length: count }, (_, i) => `tests/legacy_${i + 1}.test.ts`).join(' ')}`;
}

function createSyntheticRepo(tmpDir: string): void {
  fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, '.github/workflows'), { recursive: true });

  const scripts: Record<string, string> = {
    test: makeLegacyTestScript(23),
  };
  const verifyNames = [
    'verify:workspace',
    'verify:governance',
    'verify:architecture',
    'verify:standards',
    ...Array.from({ length: 25 }, (_, i) => `verify:mod-${i + 1}`),
  ];
  const archImports: string[] = [];

  for (const name of verifyNames) {
    const file = `${name.replace(':', '-')}.mjs`;
    scripts[name] = `node scripts/${file}`;
    if (name !== 'verify:architecture' && name !== 'verify:workspace' && name !== 'verify:governance' && name !== 'verify:standards') {
      archImports.push(`import { check } from './${file}';`);
    }
    if (name !== 'verify:architecture') {
      fs.writeFileSync(path.join(tmpDir, 'scripts', file), 'export const check = () => ({ ok: true });\n', 'utf8');
    }
  }
  fs.writeFileSync(path.join(tmpDir, 'scripts/verify-architecture.mjs'), archImports.join('\n') + '\n', 'utf8');

  const deps = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`dep-${i}`, '^1.0.0']));
  const devDeps = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`dev-${i}`, '^1.0.0']));
  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'synthetic', scripts, dependencies: deps, devDependencies: devDeps }, null, 2));
  fs.writeFileSync(path.join(tmpDir, 'bun.lock'), '{}\n', 'utf8');

  for (let i = 1; i <= 29; i += 1) {
    fs.writeFileSync(path.join(tmpDir, `F1.${String(i).padStart(2, '0')}-SYNTHETIC-REPORT.md`), '# report\n', 'utf8');
  }

  const wfBody = 'permissions:\n  contents: read\n';
  fs.writeFileSync(path.join(tmpDir, '.github/workflows/governance-check.yml'), wfBody, 'utf8');

  const baselines = [0, 1, 2, 3].map((idx) => {
    const rel = `docs/bl-${idx}.json`;
    const body = JSON.stringify({ idx });
    fs.writeFileSync(path.join(tmpDir, rel), body, 'utf8');
    return { id: `BL-0${idx + 1}`, path: rel, sha256: sha256(body) };
  });

  fs.writeFileSync(
    path.join(tmpDir, 'docs/regression-negative-testing-policy.json'),
    JSON.stringify({
      baselineUpdateGovernance: { governedBaselines: baselines },
      honestyReality: { mutationTestingInstalled: false },
    }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/e2e-testing-policy.json'),
    JSON.stringify({ toolingReality: { browserE2ECount: 0, mobileE2ECount: 0 } }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/dependency-security-license-policy.json'),
    JSON.stringify({
      vulnerabilityAssessmentReality: {
        authoritativeAdvisoryScanExecuted: false,
        currentAdvisoryStatus: 'UNKNOWN_OFFLINE_NOT_QUERIED',
      },
    }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/supply-chain-integrity-policy.json'),
    JSON.stringify({
      capabilityReality: {
        cryptographicSigningImplemented: false,
        reproducibleBuildVerified: false,
      },
    }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/build-provenance.json'),
    JSON.stringify({ sourceIdentity: { hasGitRepository: false, commitSha: null } }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/observability-telemetry-policy.json'),
    JSON.stringify({
      implementationReality: {
        openTelemetryActive: false,
        prometheusExporterActive: false,
        grafanaDashboardsConfigured: false,
        externalMonitoringActive: false,
        egrsPeqStatus: 'unresolved_not_invented',
      },
    }),
  );
  fs.writeFileSync(
    path.join(tmpDir, 'docs/ci-quality-gates-policy.json'),
    JSON.stringify({
      stagedWorkflowInventory: {
        workflowPath: '.github/workflows/governance-check.yml',
        expectedSha256: sha256(wfBody),
      },
      hostingAndEnforcementReality: {
        remoteCiActive: false,
        branchProtectionActive: false,
        mandatoryPrChecksActive: false,
        requiredReviewersEnforced: false,
        egrsPeqStatus: 'unresolved_not_invented',
      },
    }),
  );
}

function withSyntheticRepo(fn: (tmpDir: string) => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f130-'));
  try {
    createSyntheticRepo(tmpDir);
    fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('F1.30 integration, hardening & acceptance', () => {
  it('passes full cross-policy consistency checks on the live repository', () => {
    const res = runF1Acceptance({ root: ROOT, executeValidators: false });
    assert.equal(res.ok, true, res.errors.join('\n'));
    assert.equal(res.status, 'ACCEPTED / PASS');
    assert.equal(res.stats.verifyScriptCount, 29);
    assert.equal(res.stats.cascadedValidatorCount, 25);
    assert.equal(res.stats.standaloneValidatorCount, 3);
    assert.equal(res.stats.baselineCountVerified, 4);
    assert.equal(res.stats.prodDependencies, 9);
    assert.equal(res.stats.devDependencies, 9);
    assert.equal(res.stats.legacyTestFiles, 23);
    assert.equal(res.stats.totalGaps, 145);
    assert.equal(res.stats.uniqueCanonicalGapKeys, 145);
    assert.equal(res.stats.rawGapIdCollisionCount, 6);
    assert.equal(res.errors.length, 0);
  });

  it('keeps the machine-readable acceptance manifest aligned with live files', () => {
    const manifestPath = path.join(ROOT, 'docs/f1-acceptance-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      acceptanceStatus: string;
      scopeBoundary: {
        f1TasksCovered: number;
        f2Started: boolean;
        businessModulesAdded: boolean;
        newDependenciesAdded: boolean;
        egrsPeqStatus: string;
      };
      regressionBaselines: Array<{ id: string; path: string; sha256: string }>;
      coverageMatrix: Array<{ id: string; validator: string; policy: string | null; testFile: string; report: string }>;
      integrationDefects: Array<{ id: string }>;
      unavailableInfrastructure: Array<{ capability: string; outcome: string }>;
    };

    assert.equal(manifest.acceptanceStatus, 'ACCEPTED / PASS');
    assert.equal(manifest.scopeBoundary.f1TasksCovered, 29);
    assert.equal(manifest.scopeBoundary.f2Started, false);
    assert.equal(manifest.scopeBoundary.businessModulesAdded, false);
    assert.equal(manifest.scopeBoundary.newDependenciesAdded, false);
    assert.equal(manifest.scopeBoundary.egrsPeqStatus, 'unresolved_not_invented');
    assert.equal(manifest.coverageMatrix.length, 29);
    assert.equal(manifest.integrationDefects.length, 3);
    assert.equal(manifest.unavailableInfrastructure.length, 10);

    for (const row of manifest.coverageMatrix) {
      assert.equal(fs.existsSync(path.join(ROOT, row.validator)), true, `missing ${row.validator}`);
      if (row.policy) {
        assert.equal(fs.existsSync(path.join(ROOT, row.policy)), true, `missing ${row.policy}`);
      }
      assert.equal(fs.existsSync(path.join(ROOT, row.testFile)), true, `missing ${row.testFile}`);
      assert.equal(fs.existsSync(path.join(ROOT, row.report)), true, `missing ${row.report}`);
    }

    for (const bl of manifest.regressionBaselines) {
      const actual = sha256(fs.readFileSync(path.join(ROOT, bl.path), 'utf8'));
      assert.equal(actual, bl.sha256, `baseline mismatch for ${bl.id}`);
    }
  });

  it('passes on a clean synthetic repository fixture', () => {
    withSyntheticRepo((tmpDir) => {
      const result = auditCrossPolicyConsistency({ root: tmpDir });
      assert.equal(result.ok, true, result.errors.join('\n'));
      assert.equal(result.stats.verifyScriptCount, 29);
      assert.equal(result.stats.baselineCountVerified, 4);
    });
  });

  it('fails on competing lockfile, tampered baseline, and extra dependency', () => {
    withSyntheticRepo((tmpDir) => {
      fs.writeFileSync(path.join(tmpDir, 'package-lock.json'), '{}\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'docs/bl-0.json'), '{"tampered":true}', 'utf8');
      const pkg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>;
      };
      pkg.dependencies['unauthorized-pkg'] = '^1.0.0';
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(pkg, null, 2));

      const result = auditCrossPolicyConsistency({ root: tmpDir });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /F1-LOCKFILE/);
      assert.match(text, /F1-BASELINES/);
      assert.match(text, /F1-DEPS-FROZEN/);
    });
  });

  it('fails on disconnected validator, missing report, and fabricated remote CI flags', () => {
    withSyntheticRepo((tmpDir) => {
      const pkg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      };
      pkg.scripts['verify:unwired'] = 'node scripts/verify-unwired.mjs';
      fs.writeFileSync(path.join(tmpDir, 'scripts/verify-unwired.mjs'), 'export const x = 1;\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(pkg, null, 2));
      fs.rmSync(path.join(tmpDir, 'F1.29-SYNTHETIC-REPORT.md'));

      const ciPolicyPath = path.join(tmpDir, 'docs/ci-quality-gates-policy.json');
      const ciPolicy = JSON.parse(fs.readFileSync(ciPolicyPath, 'utf8')) as {
        hostingAndEnforcementReality: Record<string, unknown>;
      };
      ciPolicy.hostingAndEnforcementReality.remoteCiActive = true;
      fs.writeFileSync(ciPolicyPath, JSON.stringify(ciPolicy, null, 2));

      const result = auditCrossPolicyConsistency({ root: tmpDir });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /F1-CONNECTIVITY/);
      assert.match(text, /F1-REPORTS/);
      assert.match(text, /F1-HONESTY/);
    });
  });

  it('namespaces duplicate raw gap IDs transparently without losing entries', () => {
    withSyntheticRepo((tmpDir) => {
      fs.writeFileSync(
        path.join(tmpDir, 'docs/api-contract-governance.json'),
        JSON.stringify({ unresolvedGaps: [{ id: 'CG-GAP-01', severity: 'medium', title: 'F1.08 gap' }] }),
      );
      const ciPath = path.join(tmpDir, 'docs/ci-quality-gates-policy.json');
      const ci = JSON.parse(fs.readFileSync(ciPath, 'utf8')) as Record<string, unknown>;
      ci.unresolvedGaps = [{ id: 'CG-GAP-01', severity: 'high', title: 'F1.29 gap' }];
      fs.writeFileSync(ciPath, JSON.stringify(ci, null, 2));

      const { gaps, rawCollisions, totalGaps } = collectCanonicalGaps({ root: tmpDir });
      assert.equal(totalGaps, 2);
      assert.deepEqual(
        gaps.map((g) => g.canonicalKey).sort(),
        ['F1.08:CG-GAP-01', 'F1.29:CG-GAP-01'],
      );
      assert.equal(rawCollisions.length, 1);
      assert.equal(rawCollisions[0].rawId, 'CG-GAP-01');
    });
  });
});
