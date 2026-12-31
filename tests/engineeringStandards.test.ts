/**
 * F1.05 — Automated positive and negative tests for engineering standards,
 * change-governance policy, unsafe-pattern scanning, and CI integration.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const STANDARDS_SCRIPT = path.resolve('scripts/verify-standards.mjs');

function runStandards(args: string[]): { status: number | null; json: Record<string, unknown> } {
  const res = spawnSync(process.execPath, [STANDARDS_SCRIPT, ...args, '--json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return { status: res.status, json: JSON.parse(res.stdout) as Record<string, unknown> };
}

function createFixture(policyOverride?: Record<string, unknown>): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f105-'));
  const basePolicy = {
    policyVersion: 'f1.05.test.v1',
    hostingEnforcementActive: false,
    standards: ['STD-01', 'STD-02', 'STD-03', 'STD-04', 'STD-05', 'STD-06'].map((id) => ({
      id,
      area: id.toLowerCase(),
      summary: 'ok',
    })),
    changeClasses: [
      'routine',
      'architectural',
      'security-sensitive',
      'data-model',
      'breaking-contract',
    ].map((id) => ({
      id,
      riskLevel: 'HIGH',
      description: id,
      pathPatterns: ['**'],
      requiredChecks: ['verify:standards'],
      requiredEvidence: ['evidence'],
      compatibilityChecks: ['compat'],
      minimumIndependentHumanApprovals: 1,
      requiredApproverRoles: ['Technical Owner'],
      approvalStatus: 'PENDING_OWNER_ASSIGNMENT',
      aiCanApprove: false,
    })),
    unresolvedDependencies: [
      { id: 'EGRS', status: 'MISSING_EXTERNAL_SPECIFICATION' },
      { id: 'PEQ', status: 'MISSING_EXTERNAL_SPECIFICATION' },
      { id: 'NO_GIT_REPO', status: 'HOSTING_NOT_CONFIGURED' },
    ],
    ...policyOverride,
  };

  const wf = [
    'on: pull_request',
    'permissions:',
    '  contents: read',
    'steps:',
    '  - run: node scripts/verify-workspace.mjs',
    '  - run: node scripts/verify-governance.mjs',
    '  - run: node scripts/verify-architecture.mjs',
    '  - run: node scripts/verify-ownership.mjs',
    '  - run: node scripts/verify-standards.mjs',
    '  - run: npm run lint',
    '  - run: npm run build',
    '  - run: npx tsx --test tests/workspaceFoundation.test.ts tests/repositoryGovernance.test.ts tests/architectureBoundaries.test.ts tests/moduleOwnership.test.ts tests/engineeringStandards.test.ts tests/domainDependencyGraph.test.ts',
  ].join('\n');

  const files: Record<string, string> = {
    'docs/engineering-standards-policy.json': JSON.stringify(basePolicy, null, 2),
    '.github/workflows/governance-check.yml': wf,
    'src/clean.ts': 'export const ok = (x: number): number => x + 1;\n',
    'server/clean.ts': 'export const msg = "console.log(safe in string)";\n',
  };

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return tmp;
}

describe('F1.05 — Engineering Standards & Change Governance', () => {
  it('passes full standards and change-governance verification on the real DISTROVA repository', () => {
    const res = runStandards([]);
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, true);
    assert.deepEqual(res.json.errors, []);
    const stats = res.json.stats as {
      scannedFiles: number;
      standardCount: number;
      changeClassCount: number;
      pendingApprovalCount: number;
      hostingEnforcementActive: boolean;
    };
    assert.ok(stats.scannedFiles > 300);
    assert.equal(stats.standardCount, 6);
    assert.equal(stats.changeClassCount, 5);
    assert.equal(stats.pendingApprovalCount, 5);
    assert.equal(stats.hostingEnforcementActive, false);
  });

  it('registers verify:standards while preserving F1.01-F1.04 and OBS-P3713-02 scripts', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    assert.equal(pkg.scripts['verify:ownership'], 'node scripts/verify-ownership.mjs');
    assert.equal(pkg.scripts['verify:standards'], 'node scripts/verify-standards.mjs');
    const allTests = fs.readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
    assert.equal(allTests.filter((f) => pkg.scripts.test.includes(f)).length, 23);
  });

  it('accepts a clean fixture with string literals containing example pattern text', () => {
    const tmp = createFixture();
    try {
      const res = runStandards(['--root', tmp, '--skip-deliverables']);
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects missing change classes, AI approval, zero human approvals, fabricated APPROVED status, and missing EGRS/PEQ', () => {
    const tmp = createFixture({
      hostingEnforcementActive: true,
      changeClasses: [
        {
          id: 'routine',
          riskLevel: 'LOW',
          description: 'bad',
          pathPatterns: ['**'],
          requiredChecks: ['verify:standards'],
          requiredEvidence: ['ev'],
          compatibilityChecks: ['cc'],
          minimumIndependentHumanApprovals: 0,
          requiredApproverRoles: ['AI Assistant'],
          approvalStatus: 'APPROVED',
          aiCanApprove: true,
        },
      ],
      unresolvedDependencies: [],
    });
    try {
      const res = runStandards(['--root', tmp, '--skip-deliverables']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('breaking-contract')));
      assert.ok(errors.some((e) => e.includes('minimumIndependentHumanApprovals >= 1')));
      assert.ok(errors.some((e) => e.includes('aiCanApprove: false')));
      assert.ok(errors.some((e) => e.includes('claims "APPROVED"')));
      assert.ok(errors.some((e) => e.includes('AI Assistant')));
      assert.ok(errors.some((e) => e.includes('EGRS')));
      assert.ok(errors.some((e) => e.includes('PEQ')));
      assert.ok(errors.some((e) => e.includes('hostingEnforcementActive must be false')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects unsafe code patterns and TS suppression directives with exact file:line', () => {
    const tmp = createFixture();
    try {
      fs.writeFileSync(
        path.join(tmp, 'src/unsafe.ts'),
        [
          '// @ts-ignore',
          'export function bad(x: any) {',
          '  console.log(x);',
          '  try { return eval(x); } catch (e) {}',
          '}',
          'export const make = () => new Function("return 1");',
          'export const html = { dangerouslySetInnerHTML: { __html: "x" } };',
        ].join('\n'),
      );
      const res = runStandards(['--root', tmp, '--skip-deliverables']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('src/unsafe.ts:1') && e.includes('suppression')));
      assert.ok(errors.some((e) => e.includes('src/unsafe.ts:2') && e.includes('explicit any')));
      assert.ok(errors.some((e) => e.includes('src/unsafe.ts:3') && e.includes('console.log()')));
      assert.ok(errors.some((e) => e.includes('src/unsafe.ts:4') && e.includes('eval()')));
      assert.ok(errors.some((e) => e.includes('src/unsafe.ts:4') && e.includes('empty catch block')));
      assert.ok(errors.some((e) => e.includes('new Function()')));
      assert.ok(errors.some((e) => e.includes('dangerouslySetInnerHTML')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects weakened CI workflow missing F1 validators or granting write permissions', () => {
    const tmp = createFixture();
    try {
      fs.writeFileSync(
        path.join(tmp, '.github/workflows/governance-check.yml'),
        'on: pull_request\npermissions:\n  contents: write\nsteps:\n  - run: npm run lint\n',
      );
      const res = runStandards(['--root', tmp, '--skip-deliverables']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('contents: read')));
      assert.ok(errors.some((e) => e.includes('write permissions')));
      assert.ok(errors.some((e) => e.includes('verify-standards.mjs')));
      assert.ok(errors.some((e) => e.includes('verify-architecture.mjs')));
      assert.ok(errors.some((e) => e.includes('verify-ownership.mjs')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
