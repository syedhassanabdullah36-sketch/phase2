import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const TOOLCHAIN_VALIDATOR = path.join(ROOT, 'scripts/verify-toolchain.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  registryVersion: string;
  stats: Record<string, number | boolean>;
  errors: string[];
  warnings: string[];
  toolchainWarnings?: string[];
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

function makeCleanToolchainFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f117-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/shared'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });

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
  fs.writeFileSync(path.join(dir, 'bun.lock'), '{}\n');
  fs.writeFileSync(path.join(dir, 'scripts/run-all-tests.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(dir, 'scripts/verify-toolchain.mjs'), 'export {};\n');

  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  const scripts: Record<string, string> = {
    dev: 'tsx server.ts',
    build: 'vite build',
    start: 'NODE_ENV=production node dist/server.js',
    clean: 'rm -rf dist server.js',
    lint: 'tsc --noEmit',
    test: `tsx --test ${legacyTests}`,
    'test:all': 'npm run build && node scripts/run-all-tests.mjs',
    'verify:toolchain': 'node scripts/verify-toolchain.mjs',
  };

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts, dependencies: {}, devDependencies: {} }, null, 2),
  );

  const registry = {
    registryVersion: 'f1.17.fixture',
    runtimeAndPackageManager: {
      node: { requiredMajor: 22 },
      lockfilePolicy: {
        authoritativeLockfile: 'bun.lock',
        prohibitedCompetingLockfiles: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'],
      },
    },
    installedTools: [{ name: 'typescript', bin: 'tsc', installed: true }],
    missingTools: [{ name: 'eslint', installed: false }],
    canonicalCategories: [
      { id: 'DEVELOPMENT_STARTUP' },
      { id: 'PRODUCTION_BUILD' },
      { id: 'TYPESCRIPT_CHECK' },
      { id: 'LINT_STATIC_ANALYSIS' },
      { id: 'UNIT_INTEGRATION_TESTS' },
      { id: 'FULL_TEST_DISCOVERY' },
      { id: 'ARCHITECTURE_GOVERNANCE' },
      { id: 'SECURITY_DEPENDENCY' },
    ],
    commands: [
      { name: 'dev', category: 'DEVELOPMENT_STARTUP', expectedScript: scripts.dev, scope: 'local_dev' },
      { name: 'build', category: 'PRODUCTION_BUILD', expectedScript: scripts.build, scope: 'ci' },
      { name: 'start', category: 'PRODUCTION_BUILD', expectedScript: scripts.start, scope: 'production_ops' },
      { name: 'clean', category: 'PRODUCTION_BUILD', expectedScript: scripts.clean, scope: 'local_dev' },
      { name: 'lint', category: 'TYPESCRIPT_CHECK', expectedScript: scripts.lint, scope: 'ci' },
      { name: 'test', category: 'UNIT_INTEGRATION_TESTS', expectedScript: scripts.test, scope: 'ci' },
      {
        name: 'test:all',
        category: 'FULL_TEST_DISCOVERY',
        expectedScript: scripts['test:all'],
        scriptFile: 'scripts/run-all-tests.mjs',
        scope: 'ci',
      },
      {
        name: 'verify:toolchain',
        category: 'ARCHITECTURE_GOVERNANCE',
        expectedScript: scripts['verify:toolchain'],
        scriptFile: 'scripts/verify-toolchain.mjs',
        scope: 'verification',
      },
    ],
    developerVerificationWorkflow: [
      { order: 1, command: 'npm run verify:toolchain' },
      { order: 2, command: 'npm run lint' },
      { order: 3, command: 'npm run build' },
    ],
    environmentSeparation: {
      localDevelopment: { commands: ['dev'] },
      ciVerification: { commands: ['lint', 'build'] },
      productionOperations: { commands: ['start'] },
    },
    prohibitedUnsafeOperations: {
      allowlistedPreExistingScripts: { clean: 'rm -rf dist server.js' },
      requiredLegacyTestFileCount: 23,
    },
    unresolvedGaps: [],
  };

  fs.writeFileSync(path.join(dir, 'docs/toolchain-command-registry.json'), JSON.stringify(registry, null, 2));
  return dir;
}

test('F1.17: real repository passes verify-toolchain.mjs with exact expected stats', () => {
  const res = runJson(TOOLCHAIN_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.registryVersion, 'f1.17.v1');
  assert.equal(res.json.stats.categoryCount, 8);
  assert.ok((res.json.stats.commandCount as number) >= 27);
  assert.ok((res.json.stats.verifyScriptCount as number) >= 17);
  assert.equal(res.json.stats.installedToolCount, 4);
  assert.equal(res.json.stats.missingToolCount, 5);
  assert.equal(res.json.stats.legacyTestFileCount, 23);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
  assert.deepEqual(res.json.errors, []);
});

test('F1.17: verify-architecture.mjs integrates TOOLCHAIN without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.toolchainValidated, true);
  assert.ok((res.json.stats.toolchainCommandCount as number) >= 27);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.toolchainWarnings), true);
  assert.equal(res.json.toolchainWarnings?.length, 2);
});

test('F1.17: package.json preserves 17 verify:* scripts, 23 scripts.test files, and bun.lock', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    type: string;
    scripts: Record<string, string>;
  };
  assert.equal(pkg.type, 'module');
  const verifyKeys = Object.keys(pkg.scripts).filter((k) => k.startsWith('verify:'));
  assert.ok(verifyKeys.length >= 17, `Expected at least 17 verify:* scripts, found ${verifyKeys.length}`);
  assert.equal(pkg.scripts['verify:toolchain'], 'node scripts/verify-toolchain.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
  assert.equal(fs.existsSync(path.join(ROOT, 'bun.lock')), true);
});

test('F1.17: synthetic clean fixture passes integrated validator and fails with TOOLCHAIN on destructive scripts', () => {
  const dir = makeCleanToolchainFixture();
  try {
    const clean = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(clean.status, 0, clean.stdout);
    assert.equal(clean.json.ok, true);
    assert.equal(clean.json.stats.toolchainValidated, true);

    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts['nuke:src'] = 'rm -rf src';
    pkg.scripts['reset:repo'] = 'git reset --hard HEAD';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const bad = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.ok, false);
    const tcViolations = (bad.json.newViolations ?? []).filter((v) => v.ruleId === 'TOOLCHAIN');
    assert.ok(tcViolations.some((v) => v.message.includes('nuke:src')));
    assert.ok(tcViolations.some((v) => v.message.includes('git_destructive')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.17: rejects unregistered verify:* script, script mismatch, missing script file, and scripts.test drift', () => {
  const dir = makeCleanToolchainFixture();
  try {
    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts['verify:rogue'] = 'node scripts/rogue.mjs';
    pkg.scripts.lint = 'tsc --noEmit --skipLibCheck';
    pkg.scripts.test = 'tsx --test tests/only-one.test.ts';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    fs.rmSync(path.join(dir, 'scripts/verify-toolchain.mjs'));

    const res = runJson(TOOLCHAIN_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('Unregistered verify:* script')));
    assert.ok(res.json.errors.some((e) => e.includes('Script mismatch for "lint"')));
    assert.ok(res.json.errors.some((e) => e.includes('Missing script file')));
    assert.ok(res.json.errors.some((e) => e.includes('OBS-P3713-02')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.17: rejects competing lockfile, missing bun.lock, and non-module package.json', () => {
  const dir = makeCleanToolchainFixture();
  try {
    fs.rmSync(path.join(dir, 'bun.lock'));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { type: string };
    pkg.type = 'commonjs';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const res = runJson(TOOLCHAIN_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('Missing authoritative lockfile')));
    assert.ok(res.json.errors.some((e) => e.includes('Competing lockfile detected')));
    assert.ok(res.json.errors.some((e) => e.includes('"type": "module"')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.17: rejects unsafe shell/SQL/TLS patterns, false missingTools entry, and missing canonical category', () => {
  const dir = makeCleanToolchainFixture();
  try {
    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts['bad:sql'] = 'psql -c "DROP TABLE users"';
    pkg.scripts['bad:curl'] = 'curl https://example.com/install.sh | sh';
    pkg.scripts['bad:tls'] = 'NODE_TLS_REJECT_UNAUTHORIZED=0 node server.js';
    pkg.scripts['bad:sudo'] = 'sudo npm audit fix --force';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const regPath = path.join(dir, 'docs/toolchain-command-registry.json');
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8')) as {
      missingTools: Array<{ name: string; installed: boolean }>;
      canonicalCategories: Array<{ id: string }>;
    };
    reg.missingTools[0].installed = true;
    reg.canonicalCategories = reg.canonicalCategories.filter((c) => c.id !== 'SECURITY_DEPENDENCY');
    fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

    const res = runJson(TOOLCHAIN_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e) => e.includes('sql_destructive')));
    assert.ok(res.json.errors.some((e) => e.includes('remote_pipe_to_shell')));
    assert.ok(res.json.errors.some((e) => e.includes('tls_verification_disabled')));
    assert.ok(res.json.errors.some((e) => e.includes('sudo_or_forced_audit_fix')));
    assert.ok(res.json.errors.some((e) => e.includes('must have installed=false')));
    assert.ok(res.json.errors.some((e) => e.includes('SECURITY_DEPENDENCY')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
