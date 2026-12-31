import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_TYPES = path.join(ROOT, 'scripts/verify-type-safety.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f114-'));
  try {
    setup(dir);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function writeText(filePath: string, text: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
}

function createCleanFixture(dir: string) {
  writeText(path.join(dir, 'src/example.ts'), 'export function add(a: number, b: number): number { return a + b; }\n');
  writeText(path.join(dir, 'server/app.ts'), 'export const health = (): { ok: boolean } => ({ ok: true });\n');
  writeJson(path.join(dir, 'tsconfig.json'), {
    compilerOptions: {
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      noFallthroughCasesInSwitch: true,
      isolatedModules: true,
      moduleDetection: 'force',
      noEmit: true,
    },
  });
  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [],
    baselineViolations: [],
  });
  writeJson(path.join(dir, 'docs/type-safety-policy.json'), {
    policyVersion: 'test.f1.14.v1',
    compilerPolicy: {
      configFile: 'tsconfig.json',
      requiredStrictOptions: {
        strict: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        noFallthroughCasesInSwitch: true,
        isolatedModules: true,
        moduleDetection: 'force',
        noEmit: true,
      },
    },
    typeSafetyRules: Array.from({ length: 9 }, (_, i) => ({ id: `TS-0${i + 1}` })),
    staticVsRuntimeBoundary: {
      typeScriptIsNotRuntimeSecurity: true,
    },
    baselinePatternCeilings: {
      scope: ['src', 'server', 'server.ts'],
      maxExplicitAny: 0,
      maxAsAny: 0,
      maxDoubleAssertions: 0,
      maxTsIgnore: 0,
      maxTsExpectError: 0,
      maxTsNoCheck: 0,
      maxFunctionType: 0,
    },
    exceptionGovernance: {
      requiredFields: ['id', 'ruleId', 'filePath', 'justification', 'scope', 'reviewStatus', 'expiryOrReviewDate', 'ownerHandle'],
      allowedReviewStatuses: ['APPROVED', 'PENDING_OWNER_REVIEW'],
      exceptions: [],
    },
    unresolvedGaps: [],
  });
}

describe('F1.14 TypeScript & Type Safety Enforcement', () => {
  it('validates the real DISTROVA tsconfig, production TS patterns, and exception governance', () => {
    const res = runScript(VERIFY_TYPES, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.policyVersion, 'f1.14.v1');
    assert.equal(json.stats.ruleCount, 9);
    assert.ok(json.stats.scannedProdTsFiles >= 396);
    assert.equal(json.stats.explicitAnyCount, 0);
    assert.equal(json.stats.asAnyCount, 0);
    assert.equal(json.stats.tsIgnoreCount, 0);
    assert.equal(json.stats.tsExpectErrorCount, 0);
    assert.equal(json.stats.tsNoCheckCount, 0);
    assert.equal(json.stats.functionTypeCount, 0);
    assert.equal(json.stats.doubleAssertionCount, 667);
    assert.equal(json.stats.exceptionCount, 0);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.typeSafetyValidated, true);
    assert.equal(json.stats.typeSafetyDoubleAssertions, 667);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.typeSafetyWarnings) && json.typeSafetyWarnings.length >= 1);
  });

  it('preserves all 14 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through verify-architecture.mjs when tsconfig weakens strict', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.typeSafetyValidated, true);

      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8')) as { compilerOptions: Record<string, unknown> };
      tsconfig.compilerOptions.strict = false;
      writeJson(tsconfigPath, tsconfig);

      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string; message: string }) => v.ruleId === 'TYPE_SAFETY' && v.message.includes('compilerOptions.strict')));
    });
  });

  it('detects explicit any, as any, Function type, @ts-ignore, @ts-expect-error, @ts-nocheck, and double assertions', () => {
    withTempFixture(createCleanFixture, (dir) => {
      writeText(
        path.join(dir, 'src/unsafe.ts'),
        [
          '// @ts-nocheck',
          '// @ts-ignore',
          '// @ts-expect-error',
          'export const x: any = 1;',
          'export const y = x as any;',
          'export const z = x as unknown as string;',
          'export const fn: Function = () => {};',
        ].join('\n') + '\n',
      );
      const res = runScript(VERIFY_TYPES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('explicitAny=1')));
      assert.ok(json.errors.some((e: string) => e.includes('asAny=1')));
      assert.ok(json.errors.some((e: string) => e.includes('doubleAssertions (as unknown as)=1')));
      assert.ok(json.errors.some((e: string) => e.includes('@ts-ignore=1')));
      assert.ok(json.errors.some((e: string) => e.includes('@ts-expect-error=1')));
      assert.ok(json.errors.some((e: string) => e.includes('@ts-nocheck=1')));
      assert.ok(json.errors.some((e: string) => e.includes('Function type=1')));
    });
  });

  it('rejects missing TS-04 rule and false typeScriptIsNotRuntimeSecurity claim', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const policyPath = path.join(dir, 'docs/type-safety-policy.json');
      const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
        typeSafetyRules: Array<{ id: string }>;
        staticVsRuntimeBoundary: { typeScriptIsNotRuntimeSecurity: boolean };
      };
      policy.typeSafetyRules = policy.typeSafetyRules.filter((r) => r.id !== 'TS-04');
      policy.staticVsRuntimeBoundary.typeScriptIsNotRuntimeSecurity = false;
      writeJson(policyPath, policy);

      const res = runScript(VERIFY_TYPES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing typeSafetyRule "TS-04"')));
      assert.ok(json.errors.some((e: string) => e.includes('typeScriptIsNotRuntimeSecurity must be true')));
    });
  });

  it('rejects invalid controlled exceptions, missing files, pending APPROVED, and AI owner handles', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const policyPath = path.join(dir, 'docs/type-safety-policy.json');
      const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
        exceptionGovernance: { exceptions: Array<Record<string, unknown>> };
      };
      policy.exceptionGovernance.exceptions = [
        {
          id: 'TSE-01',
          ruleId: 'TS-99',
          filePath: 'src/does-not-exist.ts',
          justification: 'Bad exception.',
          scope: 'one line',
          reviewStatus: 'APPROVED',
          expiryOrReviewDate: '2027-01-01',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        },
        {
          id: 'TSE-02',
          ruleId: 'TS-02',
          filePath: 'src/example.ts',
          justification: 'AI approved.',
          scope: 'file',
          reviewStatus: 'PENDING_OWNER_REVIEW',
          expiryOrReviewDate: '2027-01-01',
          ownerHandle: '@copilot',
        },
      ];
      writeJson(policyPath, policy);

      const res = runScript(VERIFY_TYPES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unknown ruleId "TS-99"')));
      assert.ok(json.errors.some((e: string) => e.includes('filePath missing on disk')));
      assert.ok(json.errors.some((e: string) => e.includes('cannot be APPROVED with PENDING_OWNER_ASSIGNMENT')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle "@copilot"')));
    });
  });
});
