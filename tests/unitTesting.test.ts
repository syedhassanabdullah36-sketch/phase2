import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const UNIT_VALIDATOR = path.join(ROOT, 'scripts/verify-unit-testing.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string;
  stats: Record<string, number | boolean>;
  errors: string[];
  warnings: string[];
  unitTestingWarnings?: string[];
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

function makeCleanUnitFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f118-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/shared'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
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
  fs.writeFileSync(
    path.join(dir, 'scripts/run-all-tests.mjs'),
    'const compareCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);\n[].sort(compareCodeUnit);\n',
  );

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
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(dir, 'tests/sample.test.ts'),
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'test("positive sample", () => {',
      '  assert.equal(1 + 1, 2);',
      '});',
      '',
    ].join('\n'),
  );

  fs.writeFileSync(
    path.join(dir, 'docs/unit-testing-policy.json'),
    JSON.stringify(
      {
        policyVersion: 'f1.18.fixture',
        unitTestingScope: [
          { id: 'PURE_FUNCTIONS' },
          { id: 'VALIDATORS_AND_EVALUATORS' },
          { id: 'DOMAIN_RULES' },
          { id: 'CALCULATIONS' },
          { id: 'STATE_TRANSITIONS' },
          { id: 'ERROR_AND_EDGE_CASES' },
        ],
        requiredScenarioMatrix: [
          { id: 'POSITIVE' },
          { id: 'NEGATIVE' },
          { id: 'BOUNDARY' },
          { id: 'NULL_UNDEFINED' },
          { id: 'MALFORMED_INPUT' },
        ],
        testStructureAndConventions: {
          testDirectory: 'tests',
          filenamePattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]*\\.test\\.ts$',
          disallowNonTestFilesInTestsDir: true,
        },
        isolationAndDeterminismRules: {
          forbidTestOnly: true,
          forbidTestSkip: true,
          forbidTestTodo: true,
          forbidMathRandomCalls: true,
          forbidExternalNetworkCalls: true,
          allowedLocalHosts: ['127.0.0.1', 'localhost', 'example.com'],
        },
        coverageAndMutationPolicy: {
          repoWideCoverageBaselineMeasured: false,
          mutationTestingToolInstalled: false,
          mutationResistanceClaimed: false,
        },
        discoveryAndRatchets: {
          legacyScriptsTestFileCount: 23,
          minimumTestFileCount: 1,
        },
        unresolvedGaps: [],
      },
      null,
      2,
    ),
  );
  return dir;
}

test('F1.18: real repository passes verify-unit-testing.mjs with exact expected stats', () => {
  const res = runJson(UNIT_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.18.v1');
  assert.equal(res.json.stats.scopeCount, 6);
  assert.equal(res.json.stats.scenarioCount, 5);
  const fileCount = res.json.stats.testFileCount as number;
  assert.ok(fileCount >= 235, `Expected at least 235 test files, found ${fileCount}`);
  assert.equal(res.json.stats.nodeTestImportCount, fileCount);
  assert.equal(res.json.stats.assertStrictImportCount, fileCount);
  assert.equal(res.json.stats.onlyCount, 0);
  assert.equal(res.json.stats.skipCount, 0);
  assert.equal(res.json.stats.todoCount, 0);
  assert.equal(res.json.stats.mathRandomCallCount, 0);
  assert.equal(res.json.stats.externalNetworkCallCount, 0);
  assert.equal(res.json.stats.legacyScriptsTestCount, 23);
  assert.equal(res.json.stats.gapCount, 5);
  assert.equal(res.json.stats.errorCount, 0);
  assert.deepEqual(res.json.errors, []);
});

test('F1.18: verify-architecture.mjs integrates UNIT_TESTING without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.unitTestingValidated, true);
  assert.ok((res.json.stats.unitTestFileCount as number) >= 235);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.unitTestingWarnings), true);
  assert.equal(res.json.unitTestingWarnings?.length, 2);
});

test('F1.18: package.json registers verify:unit-testing and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(pkg.scripts['verify:unit-testing'], 'node scripts/verify-unit-testing.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.18: synthetic clean fixture passes integrated validator and fails with UNIT_TESTING on focus/skip/todo', () => {
  const dir = makeCleanUnitFixture();
  try {
    const clean = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(clean.status, 0, clean.stdout);
    assert.equal(clean.json.ok, true);
    assert.equal(clean.json.stats.unitTestingValidated, true);

    const onlyCall = ['test', '.', 'only'].join('');
    const skipCall = ['test', '.', 'skip'].join('');
    const todoCall = ['test', '.', 'todo'].join('');
    fs.writeFileSync(
      path.join(dir, 'tests/bad.test.ts'),
      [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        `${onlyCall}("x", () => { assert.equal(1, 1); });`,
        `${skipCall}("y", () => {});`,
        `${todoCall}("z");`,
        '',
      ].join('\n'),
    );

    const bad = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.ok, false);
    const utViolations = (bad.json.newViolations ?? []).filter((v) => v.ruleId === 'UNIT_TESTING');
    assert.ok(utViolations.some((v) => v.message.includes('.only(')));
    assert.ok(utViolations.some((v) => v.message.includes('.skip(')));
    assert.ok(utViolations.some((v) => v.message.includes('.todo(')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.18: rejects non-deterministic Math.random call and external network host while ignoring string literals', () => {
  const dir = makeCleanUnitFixture();
  try {
    const randCall = ['Math', '.', 'random()'].join('');
    const extUrl = ['https://', 'api.external-service.example-blocked.org', '/v1'].join('');
    fs.writeFileSync(
      path.join(dir, 'tests/nondet.test.ts'),
      [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'test("bad", () => {',
        `  const r = ${randCall};`,
        `  const u = "${extUrl}";`,
        '  assert.ok(r >= 0 && u.length > 0);',
        '});',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(dir, 'tests/literalOnly.test.ts'),
      [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'test("literal check", () => {',
        `  const forbidden = "${randCall}";`,
        '  assert.ok(forbidden.length > 0);',
        '});',
        '',
      ].join('\n'),
    );

    const res = runJson(UNIT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.equal(res.json.stats.mathRandomCallCount, 1);
    assert.ok(res.json.errors.some((e) => e.includes('nondet.test.ts') && e.includes('Math.random')));
    assert.ok(res.json.errors.some((e) => e.includes('api.external-service.example-blocked.org')));
    assert.equal(
      res.json.errors.some((e) => e.includes('literalOnly.test.ts')),
      false,
      'String literal mentioning Math.random must not trigger false positive',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.18: rejects stray non-test file, empty test file, missing node:test/assert, and scripts.test drift', () => {
  const dir = makeCleanUnitFixture();
  try {
    fs.writeFileSync(path.join(dir, 'tests/helper.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(dir, 'tests/empty.test.ts'), '   \n');
    fs.writeFileSync(path.join(dir, 'tests/noImports.test.ts'), 'console.log(1);\n');
    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts.test = 'tsx --test tests/only-one.test.ts';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const res = runJson(UNIT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('naming pattern: helper.ts')));
    assert.ok(res.json.errors.some((e) => e.includes('Empty test file: tests/empty.test.ts')));
    assert.ok(res.json.errors.some((e) => e.includes('must import from "node:test"')));
    assert.ok(res.json.errors.some((e) => e.includes('OBS-P3713-02')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.18: rejects false mutation-resistance claim, unbacked coverage baseline, and missing required scenario', () => {
  const dir = makeCleanUnitFixture();
  try {
    const policyPath = path.join(dir, 'docs/unit-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      requiredScenarioMatrix: Array<{ id: string }>;
      coverageAndMutationPolicy: {
        mutationResistanceClaimed: boolean;
        mutationTestingToolInstalled: boolean;
        repoWideCoverageBaselineMeasured: boolean;
      };
    };
    policy.requiredScenarioMatrix = policy.requiredScenarioMatrix.filter((s) => s.id !== 'MALFORMED_INPUT');
    policy.coverageAndMutationPolicy.mutationResistanceClaimed = true;
    policy.coverageAndMutationPolicy.mutationTestingToolInstalled = false;
    policy.coverageAndMutationPolicy.repoWideCoverageBaselineMeasured = true;
    fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));

    const res = runJson(UNIT_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('MALFORMED_INPUT')));
    assert.ok(res.json.errors.some((e) => e.includes('mutationResistanceClaimed')));
    assert.ok(res.json.errors.some((e) => e.includes('baselineReportFile')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
