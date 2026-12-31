import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_QUALITY = path.join(ROOT, 'scripts/verify-code-standards.mjs');
const VERIFY_ARCHITECTURE = path.join(ROOT, 'scripts/verify-architecture.mjs');

function runScript(scriptPath: string, args: string[]) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return { status: 0, stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function withTempFixture(
  setup: (dir: string) => void,
  fn: (dir: string) => void,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f115-'));
  try {
    setup(dir);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function writeText(filePath: string, text: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
}

function createCleanFixture(dir: string) {
  writeText(path.join(dir, 'src/clean.ts'), 'export function sum(a: number, b: number): number {\n  return a + b;\n}\n');
  writeText(path.join(dir, 'server/app.ts'), 'export const ok = true;\n');

  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [],
    baselineViolations: [],
  });

  writeJson(path.join(dir, 'docs/type-safety-policy.json'), {
    policyVersion: 'test.f1.14.v1',
    compilerPolicy: {
      requiredStrictOptions: { strict: true },
    },
    typeSafetyRules: Array.from({ length: 9 }, (_, i) => ({ id: `TS-0${i + 1}` })),
    staticVsRuntimeBoundary: { typeScriptIsNotRuntimeSecurity: true },
    baselinePatternCeilings: {
      scope: ['src', 'server', 'server.ts'],
      maxExplicitAny: 0,
      maxAsAny: 0,
      maxDoubleAssertions: 667,
      maxTsIgnore: 0,
      maxTsExpectError: 0,
      maxTsNoCheck: 0,
      maxFunctionType: 0,
    },
    exceptionGovernance: { exceptions: [] },
    unresolvedGaps: [],
  });

  writeJson(path.join(dir, 'tsconfig.json'), {
    compilerOptions: { strict: true },
  });

  writeJson(path.join(dir, 'docs/code-standards-static-analysis-policy.json'), {
    policyVersion: 'test.f1.15.v1',
    severityLevels: [
      { id: 'ERROR', blocksVerification: true },
      { id: 'WARNING', blocksVerification: false },
      { id: 'INFORMATION', blocksVerification: false },
    ],
    existingToolingStatus: {
      thirdPartyLinters: { eslintInstalled: false },
    },
    rules: Array.from({ length: 8 }, (_, i) => ({
      id: `SA-0${i + 1}`,
      severity: i === 1 || i === 2 || i === 4 ? 'WARNING' : 'ERROR',
    })),
    baselineRatchet: {
      scope: ['src', 'server', 'server.ts'],
      maxDebuggerStatements: 0,
      maxEvalOrNewFunction: 0,
      maxConsoleLogCalls: 0,
      maxLintSuppressions: 0,
      maxEmptyCatchBlocks: 0,
      maxTabIndentedFiles: 0,
      maxMissingFinalNewlineFiles: 0,
      maxCrlfFiles: 0,
      maxFilesOver1000Lines: 0,
      maxTodoFixmeMarkers: 0,
      f114DoubleAssertionCeiling: 667,
    },
    exceptionGovernance: {
      requiredFields: ['id', 'ruleId', 'filePath', 'justification', 'scope', 'reviewStatus', 'ownerHandle'],
      allowedReviewStatuses: ['APPROVED', 'PENDING_OWNER_REVIEW'],
      exceptions: [],
    },
    unresolvedGaps: [],
  });
}

describe('F1.15 Code Standards & Static Analysis', () => {
  it('validates the real DISTROVA repository baseline quality metrics and F1.14 ratchet alignment', () => {
    const res = runScript(VERIFY_QUALITY, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.policyVersion, 'f1.15.v1');
    assert.equal(json.stats.ruleCount, 8);
    assert.ok(json.stats.scannedProdTsFiles >= 396);
    assert.equal(json.stats.debuggerStatements, 0);
    assert.equal(json.stats.evalOrNewFunction, 0);
    assert.equal(json.stats.consoleLogCalls, 0);
    assert.equal(json.stats.lintSuppressions, 7);
    assert.equal(json.stats.emptyCatchBlocks, 4);
    assert.equal(json.stats.tabIndentedFiles, 0);
    assert.equal(json.stats.missingFinalNewlineFiles, 0);
    assert.equal(json.stats.crlfFiles, 0);
    assert.equal(json.stats.filesOver1000Lines, 158);
    assert.equal(json.stats.todoFixmeMarkers, 0);
    assert.equal(json.stats.exceptionCount, 0);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.codeStandardsValidated, true);
    assert.equal(json.stats.qualityLintSuppressions, 7);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.codeStandardsWarnings) && json.codeStandardsWarnings.length >= 1);
  });

  it('preserves all 15 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    assert.equal(pkg.scripts['verify:ownership'], 'node scripts/verify-ownership.mjs');
    assert.equal(pkg.scripts['verify:standards'], 'node scripts/verify-standards.mjs');
    assert.equal(pkg.scripts['verify:interactions'], 'node scripts/verify-interactions.mjs');
    assert.equal(pkg.scripts['verify:internal-apis'], 'node scripts/verify-internal-apis.mjs');
    assert.equal(pkg.scripts['verify:contracts'], 'node scripts/verify-api-contracts.mjs');
    assert.equal(pkg.scripts['verify:versioning'], 'node scripts/verify-api-versioning.mjs');
    assert.equal(pkg.scripts['verify:sync'], 'node scripts/verify-sync-communication.mjs');
    assert.equal(pkg.scripts['verify:events'], 'node scripts/verify-async-events.mjs');
    assert.equal(pkg.scripts['verify:transactions'], 'node scripts/verify-transactions.mjs');
    assert.equal(pkg.scripts['verify:dependencies'], 'node scripts/verify-dependencies.mjs');
    assert.equal(pkg.scripts['verify:types'], 'node scripts/verify-type-safety.mjs');
    assert.equal(pkg.scripts['verify:quality'], 'node scripts/verify-code-standards.mjs');

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through verify-architecture.mjs on new quality violations', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.codeStandardsValidated, true);

      writeText(
        path.join(dir, 'src/bad.ts'),
        '// eslint-disable-next-line\r\n// TODO fix later\r\n\texport function bad() { debugger; console.log(1); eval("x"); try { return 1; } catch {} }',
      );
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      const csMessages = brokenJson.newViolations
        .filter((v: { ruleId: string }) => v.ruleId === 'CODE_STANDARDS')
        .map((v: { message: string }) => v.message)
        .join('\n');
      assert.ok(csMessages.includes('debuggerStatements=1'));
      assert.ok(csMessages.includes('evalOrNewFunction=1'));
      assert.ok(csMessages.includes('consoleLogCalls=1'));
      assert.ok(csMessages.includes('lintSuppressions=1'));
      assert.ok(csMessages.includes('emptyCatchBlocks=1'));
      assert.ok(csMessages.includes('tabIndentedFiles=1'));
      assert.ok(csMessages.includes('missingFinalNewlineFiles=1'));
      assert.ok(csMessages.includes('crlfFiles=1'));
      assert.ok(csMessages.includes('todoFixmeMarkers=1'));
    });
  });

  it('rejects weakening or mismatch of the F1.14 667 double-assertion ratchet', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const p = path.join(dir, 'docs/code-standards-static-analysis-policy.json');
      const doc = JSON.parse(fs.readFileSync(p, 'utf8')) as { baselineRatchet: { f114DoubleAssertionCeiling: number } };
      doc.baselineRatchet.f114DoubleAssertionCeiling = 999;
      writeJson(p, doc);

      const res = runScript(VERIFY_QUALITY, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('f114DoubleAssertionCeiling (999) disagrees with F1.14 maxDoubleAssertions (667)')));
    });
  });

  it('rejects missing severity level and missing rule SA-06', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const p = path.join(dir, 'docs/code-standards-static-analysis-policy.json');
      const doc = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        severityLevels: Array<{ id: string }>;
        rules: Array<{ id: string }>;
      };
      doc.severityLevels = doc.severityLevels.filter((s) => s.id !== 'WARNING');
      doc.rules = doc.rules.filter((r) => r.id !== 'SA-06');
      writeJson(p, doc);

      const res = runScript(VERIFY_QUALITY, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing severityLevel "WARNING"')));
      assert.ok(json.errors.some((e: string) => e.includes('missing rule "SA-06"')));
    });
  });

  it('rejects invalid exception governance (unknown rule, missing file, pending APPROVED, AI handle)', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const p = path.join(dir, 'docs/code-standards-static-analysis-policy.json');
      const doc = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        exceptionGovernance: { exceptions: Array<Record<string, unknown>> };
      };
      doc.exceptionGovernance.exceptions = [
        {
          id: 'SAE-01',
          ruleId: 'SA-99',
          filePath: 'src/missing.ts',
          justification: 'Bad.',
          scope: 'line',
          reviewStatus: 'APPROVED',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        },
        {
          id: 'SAE-02',
          ruleId: 'SA-06',
          filePath: 'src/clean.ts',
          justification: 'AI.',
          scope: 'line',
          reviewStatus: 'PENDING_OWNER_REVIEW',
          ownerHandle: '@claude',
        },
      ];
      writeJson(p, doc);

      const res = runScript(VERIFY_QUALITY, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unknown ruleId "SA-99"')));
      assert.ok(json.errors.some((e: string) => e.includes('filePath missing on disk')));
      assert.ok(json.errors.some((e: string) => e.includes('cannot be APPROVED with PENDING_OWNER_ASSIGNMENT')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle "@claude"')));
    });
  });
});
