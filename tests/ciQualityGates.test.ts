import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { evaluateGateOutcome, validateCiGates } from '../scripts/verify-ci-gates.mjs';

const ROOT = process.cwd();
const VALIDATOR = path.join(ROOT, 'scripts/verify-ci-gates.mjs');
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

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function makeLegacyTestScript(count = 23): string {
  const files = Array.from({ length: count }, (_, idx) => `tests/legacy_${idx + 1}.test.ts`);
  return `tsx --test ${files.join(' ')}`;
}

function createSyntheticFixture(tmpDir: string): {
  policyPath: string;
  pkgPath: string;
  workflowPath: string;
  regPolicyPath: string;
  readPolicy: () => Record<string, unknown>;
  writePolicy: (data: Record<string, unknown>) => void;
  readPkg: () => Record<string, unknown>;
  writePkg: (data: Record<string, unknown>) => void;
} {
  fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, '.github/workflows'), { recursive: true });

  const workflowContent = [
    'name: Synthetic CI',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  check:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 10',
    '    steps:',
    '      - run: npm run verify:ci-gates',
    '',
  ].join('\n');
  const workflowPath = path.join(tmpDir, '.github/workflows/governance-check.yml');
  fs.writeFileSync(workflowPath, workflowContent, 'utf8');

  const baselines = [0, 1, 2, 3].map((idx) => {
    const rel = `docs/baseline-${idx}.json`;
    const body = JSON.stringify({ id: `BL-${idx}` });
    fs.writeFileSync(path.join(tmpDir, rel), body, 'utf8');
    return { id: `BL-0${idx + 1}`, path: rel, sha256: sha256(body) };
  });

  const regPolicyPath = path.join(tmpDir, 'docs/regression-negative-testing-policy.json');
  fs.writeFileSync(
    regPolicyPath,
    JSON.stringify({ baselineUpdateGovernance: { governedBaselines: baselines } }, null, 2),
    'utf8',
  );

  const pkgPath = path.join(tmpDir, 'package.json');
  const pkgData = {
    name: 'synthetic-distrova-ci-fixture',
    private: true,
    scripts: {
      test: makeLegacyTestScript(23),
      lint: 'tsc --noEmit',
      build: 'vite build',
      'test:all': 'node scripts/run-all-tests.mjs',
      'verify:ci-gates': 'node scripts/verify-ci-gates.mjs',
    },
  };
  fs.writeFileSync(pkgPath, JSON.stringify(pkgData, null, 2), 'utf8');

  const policyPath = path.join(tmpDir, 'docs/ci-quality-gates-policy.json');
  const policyData = {
    policyVersion: 'f1.29.v1',
    gateOutcomes: ['PASS', 'FAIL', 'BLOCKED', 'NOT_APPLICABLE'],
    executionPolicy: {
      deterministicOrderRequired: true,
      failFast: true,
      allowSkippingRequiredGates: false,
      allowContinueOnError: false,
      allowOrTrueBypass: false,
      preserveCommandEvidence: true,
    },
    gateClassifications: [
      { id: 'REPO_ARCHITECTURE_INTEGRITY', description: 'a' },
      { id: 'TYPESCRIPT_CODE_QUALITY', description: 'b' },
      { id: 'TESTING_PYRAMID', description: 'c' },
      { id: 'REGRESSION_TEST_DATA', description: 'd' },
      { id: 'SECRET_SENSITIVE_DATA', description: 'e' },
      { id: 'DEPENDENCY_LICENSE', description: 'f' },
      { id: 'SBOM_PROVENANCE_ARTIFACTS', description: 'g' },
      { id: 'ERROR_HANDLING_OBSERVABILITY', description: 'h' },
    ],
    canonicalVerificationGates: [
      { order: 1, id: 'GATE-01', command: 'verify:ci-gates', classification: 'REPO_ARCHITECTURE_INTEGRITY', required: true, enabled: true, severity: 'CRITICAL' },
      { order: 2, id: 'GATE-02', command: 'lint', classification: 'TYPESCRIPT_CODE_QUALITY', required: true, enabled: true, severity: 'CRITICAL' },
      { order: 3, id: 'GATE-03', command: 'build', classification: 'SBOM_PROVENANCE_ARTIFACTS', required: true, enabled: true, severity: 'CRITICAL' },
      { order: 4, id: 'GATE-04', command: 'test:all', classification: 'TESTING_PYRAMID', required: true, enabled: true, severity: 'CRITICAL' },
    ],
    stagedWorkflowInventory: {
      workflowPath: '.github/workflows/governance-check.yml',
      expectedSha256: sha256(workflowContent),
      requiresTimeoutMinutes: true,
    },
    ciSafeDataHandling: {
      allowProductionSecretsInCiLogs: false,
      allowProductionCustomerDataInTests: false,
      allowUnredactedEnvDumps: false,
      postBuildArtifactIntegrityRequired: true,
      regressionBaselineCountPinned: 4,
    },
    hostingAndEnforcementReality: {
      localVerificationAvailable: true,
      remoteCiActive: false,
      githubActionsVerified: false,
      branchProtectionActive: false,
      mandatoryPrChecksActive: false,
      requiredReviewersEnforced: false,
      egrsPeqStatus: 'unresolved_not_invented',
    },
    unresolvedGaps: [{ id: 'CG-GAP-01', severity: 'high', status: 'open', title: 'No Git repo' }],
  };
  fs.writeFileSync(policyPath, JSON.stringify(policyData, null, 2), 'utf8');

  return {
    policyPath,
    pkgPath,
    workflowPath,
    regPolicyPath,
    readPolicy: () => JSON.parse(fs.readFileSync(policyPath, 'utf8')) as Record<string, unknown>,
    writePolicy: (data) => fs.writeFileSync(policyPath, JSON.stringify(data, null, 2), 'utf8'),
    readPkg: () => JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>,
    writePkg: (data) => fs.writeFileSync(pkgPath, JSON.stringify(data, null, 2), 'utf8'),
  };
}

function withTempFixture(fn: (ctx: ReturnType<typeof createSyntheticFixture> & { tmpDir: string }) => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f129-'));
  try {
    const ctx = createSyntheticFixture(tmpDir);
    fn({ ...ctx, tmpDir });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('F1.29 CI quality gates & automated verification', () => {
  it('validates the live DISTROVA repository cleanly', () => {
    const res = runNode(VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean;
      stats: {
        classificationCount: number;
        canonicalGateCount: number;
        verifyScriptCount: number;
        baselineCountVerified: number;
        workflowHashVerified: boolean;
        unresolvedGapCount: number;
      };
      errors: string[];
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.stats.classificationCount, 8);
    assert.equal(parsed.stats.canonicalGateCount, 32);
    assert.equal(parsed.stats.verifyScriptCount, 29);
    assert.equal(parsed.stats.baselineCountVerified, 4);
    assert.equal(parsed.stats.workflowHashVerified, true);
    assert.equal(parsed.stats.unresolvedGapCount, 7);
    assert.equal(parsed.errors.length, 0);
  });

  it('cascades F1.29 inside verify-architecture.mjs with zero warnings', () => {
    const res = runNode(ARCH_VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean;
      stats: {
        ciGatesValidated: boolean;
        ciGateCount: number;
        ciGateClassificationCount: number;
        ciBaselinesVerified: number;
      };
      warnings: string[];
      ciGatesWarnings: string[];
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.stats.ciGatesValidated, true);
    assert.equal(parsed.stats.ciGateCount, 32);
    assert.equal(parsed.stats.ciGateClassificationCount, 8);
    assert.equal(parsed.stats.ciBaselinesVerified, 4);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(parsed.ciGatesWarnings, []);
  });

  it('evaluates all four canonical gate outcomes strictly', () => {
    assert.equal(evaluateGateOutcome({ required: true, exitCode: 0 }).outcome, 'PASS');
    assert.equal(evaluateGateOutcome({ required: true, exitCode: 1 }).outcome, 'FAIL');
    assert.equal(evaluateGateOutcome({ required: true, exitCode: null, blockedReason: 'NO_GIT_REPO' }).outcome, 'BLOCKED');
    assert.equal(evaluateGateOutcome({ required: true, exitCode: null }).outcome, 'BLOCKED');
    assert.equal(evaluateGateOutcome({ required: false, applicable: false }).outcome, 'NOT_APPLICABLE');
    assert.equal(evaluateGateOutcome({ required: true, applicable: false }).outcome, 'FAIL');
  });

  it('passes on a clean synthetic fixture', () => {
    withTempFixture(({ tmpDir, policyPath }) => {
      const result = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(result.ok, true, result.errors.join('\n'));
      assert.equal(result.stats.workflowHashVerified, true);
      assert.equal(result.stats.baselineCountVerified, 4);
    });
  });

  it('fails closed when the policy file is missing', () => {
    withTempFixture(({ tmpDir }) => {
      const result = validateCiGates({ root: tmpDir, policyPath: path.join(tmpDir, 'docs/missing.json') });
      assert.equal(result.ok, false);
      assert.match(result.errors.join('\n'), /not found/i);
    });
  });

  it('rejects unregistered verify:* scripts and disabled canonical gates', () => {
    withTempFixture(({ tmpDir, policyPath, readPkg, writePkg, readPolicy, writePolicy }) => {
      const pkg = readPkg();
      (pkg.scripts as Record<string, string>)['verify:rogue'] = 'node scripts/rogue.mjs';
      writePkg(pkg);
      const r1 = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(r1.ok, false);
      assert.match(r1.errors.join('\n'), /verify:rogue/);

      const policy = readPolicy();
      const gates = policy.canonicalVerificationGates as Array<Record<string, unknown>>;
      gates[0].enabled = false;
      writePolicy(policy);
      const r2 = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(r2.ok, false);
      assert.match(r2.errors.join('\n'), /disabled/i);
    });
  });

  it('rejects bypass patterns in package.json scripts', () => {
    withTempFixture(({ tmpDir, policyPath, readPkg, writePkg }) => {
      const pkg = readPkg();
      const scripts = pkg.scripts as Record<string, string>;
      scripts.lint = 'tsc --noEmit || true';
      scripts.build = 'NODE_TLS_REJECT_UNAUTHORIZED=0 vite build';
      writePkg(pkg);
      const result = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(result.ok, false);
      assert.match(result.errors.join('\n'), /\|\| true bypass/);
      assert.match(result.errors.join('\n'), /NODE_TLS_REJECT_UNAUTHORIZED=0/);
    });
  });

  it('rejects weakened or tampered staged CI workflow files', () => {
    withTempFixture(({ tmpDir, policyPath, workflowPath }) => {
      const weakened = [
        'name: Weakened CI',
        'permissions: write-all',
        'jobs:',
        '  check:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: npm run verify:ci-gates || true',
        '        continue-on-error: true',
        '',
      ].join('\n');
      fs.writeFileSync(workflowPath, weakened, 'utf8');
      const result = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /SHA-256 mismatch/);
      assert.match(text, /contents: read/);
      assert.match(text, /write-all/);
      assert.match(text, /timeout-minutes/);
      assert.match(text, /continue-on-error: true/);
      assert.match(text, /\|\| true bypass/);
    });
  });

  it('rejects fabricated remote enforcement claims and invented EGRS/PEQ status', () => {
    withTempFixture(({ tmpDir, policyPath, readPolicy, writePolicy }) => {
      const policy = readPolicy();
      policy.hostingAndEnforcementReality = {
        localVerificationAvailable: true,
        remoteCiActive: true,
        githubActionsVerified: true,
        branchProtectionActive: true,
        mandatoryPrChecksActive: true,
        requiredReviewersEnforced: true,
        egrsPeqStatus: 'invented',
      };
      writePolicy(policy);
      const result = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /remoteCiActive/);
      assert.match(text, /githubActionsVerified/);
      assert.match(text, /branchProtectionActive/);
      assert.match(text, /mandatoryPrChecksActive/);
      assert.match(text, /requiredReviewersEnforced/);
      assert.match(text, /egrsPeqStatus/);
    });
  });

  it('rejects non-monotonic gate order, missing classifications, and scripts.test drift', () => {
    withTempFixture(({ tmpDir, policyPath, readPolicy, writePolicy, readPkg, writePkg }) => {
      const policy = readPolicy();
      const gates = policy.canonicalVerificationGates as Array<Record<string, unknown>>;
      gates[1].order = 1;
      policy.gateClassifications = (policy.gateClassifications as Array<Record<string, unknown>>).slice(1);
      writePolicy(policy);
      const pkg = readPkg();
      (pkg.scripts as Record<string, string>).test = makeLegacyTestScript(22);
      writePkg(pkg);
      const result = validateCiGates({ root: tmpDir, policyPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /strictly increasing/);
      assert.match(text, /Missing required gate classification/);
      assert.match(text, /OBS-P3713-02/);
    });
  });
});
