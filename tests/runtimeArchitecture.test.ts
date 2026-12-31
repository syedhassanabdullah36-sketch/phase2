import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateRuntimeArchitecture } from '../scripts/verify-runtime-architecture.mjs';

const ROOT = process.cwd();

function loadLiveRegistry(): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(ROOT, 'docs/runtime-architecture-registry.json'), 'utf8'),
  ) as Record<string, unknown>;
}

function createSyntheticFixture(tmpDir: string): {
  registryPath: string;
  readRegistry: () => Record<string, unknown>;
  writeRegistry: (data: Record<string, unknown>) => void;
} {
  fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'server/modules/demo'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'server.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/app.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/modules/index.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/config.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/events.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/health.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/obs.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/err.ts'), 'export {};\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'server/db.ts'), 'export {};\n', 'utf8');

  const f1Modules = [
    'mod.server.entry',
    'mod.server.config',
    'mod.server.health',
    'mod.server.middleware',
    'mod.server.events',
    'mod.server.db',
    'mod.server.modules-root',
  ];
  fs.writeFileSync(
    path.join(tmpDir, 'docs/module-ownership-registry.json'),
    JSON.stringify({ modules: f1Modules.map((id) => ({ id })) }),
  );

  // Clone live registry with local paths verified in temp fixture
  const live = structuredClone(loadLiveRegistry()) as {
    components: Array<{ currentPath: string | null }>;
  };
  for (const comp of live.components) {
    if (comp.currentPath && !fs.existsSync(path.join(tmpDir, comp.currentPath))) {
      fs.mkdirSync(path.dirname(path.join(tmpDir, comp.currentPath)), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, comp.currentPath), 'export {};\n', 'utf8');
    }
  }
  const registryPath = path.join(tmpDir, 'docs/runtime-architecture-registry.json');
  fs.writeFileSync(registryPath, JSON.stringify(live, null, 2), 'utf8');

  return {
    registryPath,
    readRegistry: () => JSON.parse(fs.readFileSync(registryPath, 'utf8')) as Record<string, unknown>,
    writeRegistry: (data) => fs.writeFileSync(registryPath, JSON.stringify(data, null, 2), 'utf8'),
  };
}

function withFixture(fn: (ctx: ReturnType<typeof createSyntheticFixture> & { tmpDir: string }) => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f201-'));
  try {
    fn({ ...createSyntheticFixture(tmpDir), tmpDir });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('F2.01 enterprise runtime architecture & execution model', () => {
  it('validates the live DISTROVA runtime architecture registry cleanly', () => {
    const result = validateRuntimeArchitecture({ root: ROOT });
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.equal(result.stats.layerCount, 5);
    assert.equal(result.stats.componentCount, 23);
    assert.equal(result.stats.processRoleCount, 4);
    assert.equal(result.stats.lifecycleStateCount, 10);
    assert.equal(result.stats.adrCount, 12);
    assert.equal(result.stats.cycleCount, 0);
    assert.equal(result.stats.approvedExceptionCount, 1);
    assert.equal(result.stats.businessToHostImportCount, 0);
    assert.equal(result.stats.unresolvedGapCount, 8);
    assert.equal(result.errors.length, 0);
  });

  it('passes on a clean synthetic fixture', () => {
    withFixture(({ tmpDir, registryPath }) => {
      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, true, result.errors.join('\n'));
    });
  });

  it('detects circular dependencies and self-dependencies', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const comps = reg.components as Array<{ id: string; allowedDependencies: string[] }>;
      const a = comps.find((c) => c.id === 'rt.host.bootstrap')!;
      const b = comps.find((c) => c.id === 'rt.host.lifecycle')!;
      a.allowedDependencies.push('rt.host.lifecycle');
      b.allowedDependencies.push('rt.host.bootstrap');
      const c = comps.find((x) => x.id === 'rt.svc.resources')!;
      c.allowedDependencies.push('rt.svc.resources');
      writeRegistry(reg);

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /Circular runtime dependency detected/);
      assert.match(text, /Circular self-dependency detected/);
    });
  });

  it('detects invalid layer dependencies and infrastructure-to-business coupling', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const comps = reg.components as Array<{ id: string; allowedDependencies: string[] }>;
      const db = comps.find((c) => c.id === 'rt.adp.database')!;
      db.allowedDependencies.push('rt.biz.domain-boundary');
      const cfg = comps.find((c) => c.id === 'rt.svc.config')!;
      cfg.allowedDependencies.push('rt.host.composition-root');
      writeRegistry(reg);

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /Prohibited infrastructure-to-business coupling/);
      assert.match(text, /Invalid layer dependency/);
    });
  });

  it('detects duplicate component ownership and invalid F1.04 module references', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const comps = reg.components as Array<Record<string, unknown>>;
      const dup = structuredClone(comps[0]);
      dup.f1OwnershipModuleId = 'mod.nonexistent.owner';
      comps.push(dup);
      writeRegistry(reg);

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /Duplicate component id \/ ownership/);
      assert.match(text, /unknown F1\.04 module ownership ID/);
    });
  });

  it('detects prohibited business/runtime coupling in registry and live server/modules imports', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const comps = reg.components as Array<{ id: string; allowedDependencies: string[]; secretAccessLevel: string }>;
      const biz = comps.find((c) => c.id === 'rt.biz.domain-boundary')!;
      biz.allowedDependencies.push('rt.host.composition-root');
      biz.secretAccessLevel = 'raw_secret_access';
      writeRegistry(reg);

      fs.writeFileSync(
        path.join(tmpDir, 'server/modules/demo/bad.ts'),
        "import { createApiApp } from '../../app.ts';\nexport const x = createApiApp;\n",
        'utf8',
      );

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /Prohibited business-to-runtime coupling/);
      assert.match(text, /must not have raw_secret_access/);
      assert.match(text, /Prohibited live business-to-runtime-host import/);
    });
  });

  it('detects invalid process-role registration and implicit cross-role startup', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const roles = reg.processRoles as Array<Record<string, unknown>>;
      const api = roles.find((r) => r.id === 'api')!;
      api.implicitlyStartsOtherRoles = true;
      const worker = roles.find((r) => r.id === 'worker')!;
      worker.implementationStatus = 'implemented_baseline';
      worker.requiredComponents = ['rt.missing.component'];
      writeRegistry(reg);

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /implicitlyStartsOtherRoles=false/);
      assert.match(text, /without an existing entryPoint/);
      assert.match(text, /unknown component "rt\.missing\.component"/);
    });
  });

  it('detects unapproved exceptions, terminal lifecycle edges, and fabricated honesty claims', () => {
    withFixture(({ tmpDir, registryPath, readRegistry, writeRegistry }) => {
      const reg = readRegistry();
      const exceptions = reg.approvedExceptions as Array<Record<string, unknown>>;
      exceptions.push({
        id: 'RT-EX-99',
        componentId: 'rt.svc.config',
        path: 'server/config.ts',
        owner: 'unassigned',
        rationale: 'bypass',
        expiryCondition: 'never',
        status: 'unapproved',
      });
      const lc = reg.lifecycleModel as { transitions: Record<string, string[]> };
      lc.transitions.STOPPED = ['READY'];
      const honesty = reg.honestyReality as Record<string, unknown>;
      honesty.gracefulShutdownImplemented = true;
      honesty.numericSloTargetsStatus = '99.99%';
      honesty.egrsPeqStatus = 'invented';
      writeRegistry(reg);

      const result = validateRuntimeArchitecture({ root: tmpDir, registryPath });
      assert.equal(result.ok, false);
      const text = result.errors.join('\n');
      assert.match(text, /Unapproved architecture exception/);
      assert.match(text, /Terminal lifecycle state "STOPPED"/);
      assert.match(text, /gracefulShutdownImplemented/);
      assert.match(text, /numericSloTargetsStatus/);
      assert.match(text, /egrsPeqStatus/);
    });
  });
});
