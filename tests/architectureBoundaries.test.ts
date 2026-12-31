/**
 * F1.03 — Automated positive and negative tests for DISTROVA architecture
 * boundary and dependency enforcement (`scripts/verify-architecture.mjs`).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const VERIFY_SCRIPT = path.resolve('scripts/verify-architecture.mjs');

interface ArchViolation {
  ruleId: string;
  source: string;
  target: string;
  edgeKind: string;
  message: string;
}

interface ArchResult {
  ok: boolean;
  stats: {
    scannedFiles: number;
    resolvedEdges: number;
    runtimeCycleCount: number;
    typeOnlyCycleCount: number;
    newViolationCount: number;
    knownBaselineViolationCount: number;
    approvedExceptionCount: number;
  };
  newViolations: ArchViolation[];
  knownBaselineViolations: Array<{ id: string; ruleId: string; status: string }>;
  approvedExceptionsMatched: Array<{ id: string; ruleId: string }>;
  warnings: string[];
}

function runArch(args: string[]): { status: number | null; json: ArchResult } {
  const res = spawnSync(process.execPath, [VERIFY_SCRIPT, ...args, '--json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return { status: res.status, json: JSON.parse(res.stdout) as ArchResult };
}

function createFixture(
  files: Record<string, string>,
  policyOverrides: Record<string, unknown> = {},
): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f103-'));
  const basePolicy = {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: ['./constants.ts'],
    rules: [],
    approvedExceptions: [],
    baselineViolations: [],
    ...policyOverrides,
  };
  const policyPath = path.join(tmp, 'docs/architecture-boundary-policy.json');
  fs.mkdirSync(path.dirname(policyPath), { recursive: true });
  fs.writeFileSync(policyPath, JSON.stringify(basePolicy, null, 2));

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return tmp;
}

describe('F1.03 — Architecture Boundary & Dependency Enforcement', () => {
  it('passes on the real DISTROVA repo with 0 new violations and reports baseline debt honestly', () => {
    const { status, json } = runArch([]);
    assert.equal(status, 0);
    assert.equal(json.ok, true);
    assert.equal(json.stats.newViolationCount, 0);
    assert.equal(json.stats.runtimeCycleCount, 0);
    assert.equal(json.stats.knownBaselineViolationCount, 4);
    assert.equal(json.stats.approvedExceptionCount, 8);
    assert.deepEqual(json.warnings, []);
    const baselineIds = json.knownBaselineViolations.map((b) => b.id).sort();
    assert.deepEqual(baselineIds, ['BE-01', 'BE-02', 'BE-03', 'BE-04']);
    const exceptionIds = json.approvedExceptionsMatched.map((e) => e.id).sort();
    assert.deepEqual(exceptionIds, [
      'AE-01',
      'AE-02',
      'AE-03',
      'AE-04',
      'AE-05',
      'AE-06',
      'AE-07',
      'AE-08',
    ]);
  });

  it('registers verify:architecture while preserving F1.01, F1.02, and OBS-P3713-02 scripts', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    const allTests = fs.readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
    assert.equal(allTests.filter((f) => pkg.scripts.test.includes(f)).length, 23);
  });

  it('accepts clean layered fixture including type-position import(...) annotations', () => {
    const tmp = createFixture({
      'src/shared/constants.ts': 'export const X = 1;\n',
      'src/shared/index.ts': "export * from './constants.ts';\n",
      'src/shared/types.ts': "export interface Box { ref?: import('./constants.ts').MissingOk; }\n",
      'src/services/api.ts': "import { X } from '../shared/constants.ts';\nexport const call = () => X;\n",
      'src/components/View.tsx': "import { call } from '../services/api.ts';\nexport const View = () => call();\n",
      'server/modules/core-distribution/index.ts': "import { X } from '../../../src/shared/constants.ts';\nexport const core = X;\n",
      'server/app.ts': "import { core } from './modules/core-distribution/index.ts';\nexport const app = core;\n",
    });
    try {
      const res = runArch(['--root', tmp]);
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.stats.newViolationCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects reverse coupling, client-to-server, server-to-client, Node built-ins, and service-to-component (AB-01..AB-05)', () => {
    const tmp = createFixture({
      'src/shared/constants.ts': 'export const X = 1;\n',
      'src/shared/index.ts': "export * from './constants.ts';\n",
      'src/shared/bad.ts': [
        "import fs from 'node:fs';",
        "import type { S } from '../../server/mod.ts';",
        'export const bad = { fs };',
        'export type T = S;',
      ].join('\n'),
      'src/services/svc.ts': "import { Comp } from '../components/Comp.tsx';\nexport const s = Comp;\n",
      'src/components/Comp.tsx': "import { S } from '../../server/mod.ts';\nexport const Comp = S;\n",
      'server/mod.ts': "import { Comp } from '../src/components/Comp.tsx';\nexport const S = Comp;\n",
    });
    try {
      const res = runArch(['--root', tmp]);
      assert.equal(res.status, 1);
      const rules = new Set(res.json.newViolations.map((v) => v.ruleId));
      assert.ok(rules.has('AB-01'));
      assert.ok(rules.has('AB-02'));
      assert.ok(rules.has('AB-03'));
      assert.ok(rules.has('AB-04'));
      assert.ok(rules.has('AB-05'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects unauthorized cross-domain imports (AB-06, AB-07), server/db coupling (AB-13), and barrel pollution (AB-08)', () => {
    const tmp = createFixture({
      'src/shared/constants.ts': 'export const X = 1;\n',
      'src/shared/p11Secret.ts': 'export const P11 = 11;\n',
      'src/shared/index.ts': "export * from './constants.ts';\nexport * from './p11Secret.ts';\n",
      'server/modules/core-distribution/core.ts': 'export const c = 1;\nexport type CT = number;\n',
      'server/modules/operational-intelligence/ops.ts': [
        "import { c } from '../core-distribution/core.ts';",
        "import type { CT } from '../core-distribution/core.ts';",
        'export const o: CT = c;',
      ].join('\n'),
      'server/db/badDb.ts': "import { c } from '../modules/core-distribution/core.ts';\nexport const db = c;\n",
    });
    try {
      const res = runArch(['--root', tmp]);
      assert.equal(res.status, 1);
      const rules = new Set(res.json.newViolations.map((v) => v.ruleId));
      assert.ok(rules.has('AB-06'));
      assert.ok(rules.has('AB-07'));
      assert.ok(rules.has('AB-08'));
      assert.ok(rules.has('AB-13'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects both runtime (AB-09) and new type-only (AB-10) circular dependencies', () => {
    const tmp = createFixture({
      'src/shared/constants.ts': 'export const X = 1;\n',
      'src/shared/index.ts': "export * from './constants.ts';\n",
      'src/shared/ra.ts': "import { b } from './rb.ts';\nexport const a = b;\n",
      'src/shared/rb.ts': "import { a } from './ra.ts';\nexport const b = a;\n",
      'src/shared/ta.ts': "import type { TB } from './tb.ts';\nexport type TA = TB;\n",
      'src/shared/tb.ts': "import type { TA } from './ta.ts';\nexport type TB = TA;\n",
    });
    try {
      const res = runArch(['--root', tmp]);
      assert.equal(res.status, 1);
      const rules = res.json.newViolations.map((v) => v.ruleId);
      assert.ok(rules.includes('AB-09'));
      assert.ok(rules.includes('AB-10'));
      assert.equal(res.json.stats.runtimeCycleCount, 1);
      assert.equal(res.json.stats.typeOnlyCycleCount, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects dynamic import / require bypasses (AB-11) and unresolved internal imports (AB-12)', () => {
    const tmp = createFixture({
      'src/shared/constants.ts': 'export const X = 1;\n',
      'src/shared/index.ts': "export * from './constants.ts';\n",
      'src/shared/bypass.ts': [
        "import { nope } from './missing-file.ts';",
        "const mod = require('./constants.ts');",
        "export const load = () => import('./constants.ts');",
        'export const out = [nope, mod];',
      ].join('\n'),
    });
    try {
      const res = runArch(['--root', tmp]);
      assert.equal(res.status, 1);
      const rules = res.json.newViolations.map((v) => v.ruleId);
      assert.ok(rules.includes('AB-11'));
      assert.ok(rules.includes('AB-12'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('distinguishes a registered baseline violation from a newly added violation', () => {
    const tmp = createFixture(
      {
        'src/shared/constants.ts': 'export const X = 1;\n',
        'src/shared/index.ts': "export * from './constants.ts';\n",
        'src/shared/known.ts': "import type { S } from '../../server/s.ts';\nexport type K = S;\n",
        'server/s.ts': 'export type S = string;\n',
      },
      {
        baselineViolations: [
          {
            id: 'BE-TEST',
            ruleId: 'AB-01',
            from: 'src/shared/known.ts',
            to: 'server/s.ts',
            edgeKind: 'type',
            status: 'OPEN_BASELINE_DEBT',
          },
        ],
      },
    );
    try {
      const baselineOnly = runArch(['--root', tmp]);
      assert.equal(baselineOnly.status, 0);
      assert.equal(baselineOnly.json.stats.knownBaselineViolationCount, 1);
      assert.equal(baselineOnly.json.stats.newViolationCount, 0);

      fs.writeFileSync(
        path.join(tmp, 'src/shared/newViolation.ts'),
        "import type { S } from '../../server/s.ts';\nexport type N = S;\n",
      );
      const withNew = runArch(['--root', tmp]);
      assert.equal(withNew.status, 1);
      assert.equal(withNew.json.stats.knownBaselineViolationCount, 1);
      assert.equal(withNew.json.stats.newViolationCount, 1);
      assert.equal(withNew.json.newViolations[0].source, 'src/shared/newViolation.ts');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
