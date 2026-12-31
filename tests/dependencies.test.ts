import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_DEPENDENCIES = path.join(ROOT, 'scripts/verify-dependencies.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f113-'));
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
  writeJson(path.join(dir, 'package.json'), {
    name: 'fixture',
    version: '0.0.0',
    type: 'module',
    dependencies: {
      react: '^19.0.1',
    },
    devDependencies: {
      typescript: '^7.0.2',
    },
  });

  writeText(
    path.join(dir, 'bun.lock'),
    `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "fixture",
      "dependencies": {
        "react": "^19.0.1",
      },
      "devDependencies": {
        "typescript": "^7.0.2",
      },
    },
  },
  "packages": {
    "react": ["react@19.0.1", "", {}, "sha512-abc=="],
    "typescript": ["typescript@7.0.2", "", {}, "sha512-def=="],
  },
}
`,
  );

  writeJson(path.join(dir, 'node_modules/react/package.json'), { name: 'react', version: '19.0.1', license: 'MIT' });
  writeJson(path.join(dir, 'node_modules/typescript/package.json'), { name: 'typescript', version: '7.0.2', license: 'Apache-2.0' });

  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [],
    baselineViolations: [],
  });

  writeJson(path.join(dir, 'docs/dependency-governance-policy.json'), {
    policyVersion: 'test.f1.13.v1',
    dependencyClassifications: [
      { id: 'PRODUCTION', manifestSection: 'dependencies' },
      { id: 'DEVELOPMENT', manifestSection: 'devDependencies' },
      { id: 'OPTIONAL', manifestSection: 'optionalDependencies' },
      { id: 'PROHIBITED', manifestSection: null },
    ],
    approvedDirectManifest: {
      dependencies: { react: '^19.0.1' },
      devDependencies: { typescript: '^7.0.2' },
      optionalDependencies: {},
    },
    prohibitedPolicy: {
      disallowedPackages: ['request', 'vm2'],
      disallowedSpecPatterns: ['^\\*$', '^latest$', '^git\\+', '^file:'],
      forbidDuplicateDirectDependencies: true,
      forbidUnlistedDirectDependencies: true,
    },
    changeControlAndApprovals: {
      add: { ownerApproval: 'PENDING_OWNER_ASSIGNMENT', requiredEvidence: ['License check'] },
      upgrade: { ownerApproval: 'PENDING_OWNER_ASSIGNMENT', requiredEvidence: ['Changelog'] },
      remove: { ownerApproval: 'PENDING_OWNER_ASSIGNMENT', requiredEvidence: ['Zero usage'] },
      replace: { ownerApproval: 'PENDING_OWNER_ASSIGNMENT', requiredEvidence: ['Comparison'] },
    },
    governancePolicies: {
      lockfileAndReproducibility: {
        canonicalDecisionStatus: 'OPEN_UNDECIDED_OD_IR_08',
        forbiddenUnsanctionedLockfiles: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'],
      },
      licenseRestrictions: {
        allowedLicenses: ['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause'],
      },
    },
    unresolvedGaps: [],
  });
}

describe('F1.13 Package & Dependency Governance', () => {
  it('validates the real DISTROVA manifests, bun.lock, and installed licenses cleanly', () => {
    const res = runScript(VERIFY_DEPENDENCIES, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.policyVersion, 'f1.13.v1');
    assert.equal(json.stats.productionDependencyCount, 9);
    assert.equal(json.stats.devDependencyCount, 9);
    assert.equal(json.stats.optionalDependencyCount, 0);
    assert.equal(json.stats.approvedDirectDependencyCount, 18);
    assert.equal(json.stats.bunLockPackageEntryCount, 292);
    assert.equal(json.stats.licensesCheckedCount, 18);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.dependenciesValidated, true);
    assert.equal(json.stats.approvedDirectDependencyCount, 18);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.dependencyWarnings) && json.dependencyWarnings.length >= 1);
  });

  it('preserves all 13 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through verify-architecture.mjs on unauthorized dependency', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.dependenciesValidated, true);
      assert.equal(cleanJson.stats.approvedDirectDependencyCount, 2);

      const pkgPath = path.join(dir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { dependencies: Record<string, string> };
      pkg.dependencies['sneaky-pkg'] = '^1.0.0';
      writeJson(pkgPath, pkg);

      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string; message: string }) => v.ruleId === 'DEPENDENCY' && v.message.includes('sneaky-pkg')));
    });
  });

  it('rejects duplicate direct packages, version drift, silent removal, prohibited packages, and unsafe specs', () => {
    withTempFixture(createCleanFixture, (dir) => {
      writeJson(path.join(dir, 'package.json'), {
        name: 'fixture',
        version: '0.0.0',
        type: 'module',
        dependencies: {
          react: '^18.0.0',
          request: 'latest',
          evil: 'git+https://example.com/evil.git',
        },
        devDependencies: {
          react: '^19.0.1',
        },
      });
      const res = runScript(VERIFY_DEPENDENCIES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unapproved version drift for "react"')));
      assert.ok(json.errors.some((e: string) => e.includes('duplicate direct dependency "react"')));
      assert.ok(json.errors.some((e: string) => e.includes('approved direct dependency "typescript" missing/removed')));
      assert.ok(json.errors.some((e: string) => e.includes('prohibited package "request"')));
      assert.ok(json.errors.some((e: string) => e.includes('disallowed spec "latest"')));
      assert.ok(json.errors.some((e: string) => e.includes('disallowed spec "git+https://example.com/evil.git"')));
    });
  });

  it('rejects unsanctioned competing package-lock.json and bun.lock version mismatch', () => {
    withTempFixture(createCleanFixture, (dir) => {
      writeJson(path.join(dir, 'package-lock.json'), { lockfileVersion: 3 });
      writeText(
        path.join(dir, 'bun.lock'),
        `{
  "lockfileVersion": 2,
  "workspaces": {
    "": {
      "dependencies": { "react": "^18.2.0" },
      "devDependencies": { "typescript": "^7.0.2" },
    },
  },
  "packages": {},
}`,
      );
      const res = runScript(VERIFY_DEPENDENCIES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unsanctioned competing lockfile "package-lock.json"')));
      assert.ok(json.errors.some((e: string) => e.includes('bun.lock mismatch for "react"')));
    });
  });

  it('rejects disallowed copyleft license, missing classification, and fabricated AI approval handle', () => {
    withTempFixture(createCleanFixture, (dir) => {
      writeJson(path.join(dir, 'node_modules/react/package.json'), { name: 'react', version: '19.0.1', license: 'GPL-3.0' });
      const policyPath = path.join(dir, 'docs/dependency-governance-policy.json');
      const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
        dependencyClassifications: Array<Record<string, unknown>>;
        changeControlAndApprovals: Record<string, Record<string, unknown>>;
      };
      policy.dependencyClassifications.pop();
      policy.changeControlAndApprovals.add.ownerApproval = '@chatgpt';
      writeJson(policyPath, policy);

      const res = runScript(VERIFY_DEPENDENCIES, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing dependencyClassification "PROHIBITED"')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerApproval "@chatgpt"')));
      assert.ok(json.errors.some((e: string) => e.includes('disallowed/unknown license "GPL-3.0"')));
    });
  });
});
