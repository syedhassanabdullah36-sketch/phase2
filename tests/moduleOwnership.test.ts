/**
 * F1.04 — Automated positive and negative tests for module ownership &
 * responsibility contracts and F1.03 integration.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const OWNERSHIP_SCRIPT = path.resolve('scripts/verify-ownership.mjs');
const ARCH_SCRIPT = path.resolve('scripts/verify-architecture.mjs');

function runJson(script: string, args: string[]): { status: number | null; json: Record<string, unknown> } {
  const res = spawnSync(process.execPath, [script, ...args, '--json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return { status: res.status, json: JSON.parse(res.stdout) as Record<string, unknown> };
}

function createFixture(registryOverride?: Record<string, unknown>): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f104-'));
  const files: Record<string, string> = {
    'src/shared/constants.ts': 'export const X = 1;\n',
    'src/shared/index.ts': "export * from './constants.ts';\n",
    'src/services/api.ts': "import { X } from '../shared/constants.ts';\nexport const call = () => X;\n",
    'src/components/View.tsx': "import { call } from '../services/api.ts';\nexport const View = () => call();\n",
    'server/modules/core-distribution/index.ts': "import { X } from '../../../src/shared/constants.ts';\nexport const core = X;\n",
    'server/modules/operational-intelligence/index.ts': "import { X } from '../../../src/shared/constants.ts';\nexport const ops = X;\n",
    'server/app.ts': "app.use('/api/catalogue', () => {});\n",
    'docs/architecture-boundary-policy.json': JSON.stringify(
      {
        policyVersion: 'test.v1',
        expectedSharedBarrelExports: ['./constants.ts'],
        approvedExceptions: [{ id: 'AE-TEST', ruleId: 'AB-07', from: 'a', to: 'b', edgeKind: 'type' }],
        baselineViolations: [],
      },
      null,
      2,
    ),
  };

  const defaultRegistry = {
    registryVersion: 'f1.04.test.v1',
    canonicalDomainIds: ['core-distribution', 'operational-intelligence'],
    modules: [
      {
        id: 'mod.shared',
        name: 'Shared',
        paths: ['src/shared'],
        domainId: null,
        implementationStatus: 'ISOMORPHIC_CORE',
        ownerRole: 'Technical Owner',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Shared primitives.',
        authoritativeData: [{ key: 'shared_constants', authorityLevel: 'AUTHORITATIVE_CONTRACT' }],
        publicInterfaces: ['X'],
        permittedDependencies: [],
        sharedContractOwnership: ['src/shared/constants.ts'],
        exclusions: [],
      },
      {
        id: 'mod.services',
        name: 'Services',
        paths: ['src/services'],
        domainId: null,
        implementationStatus: 'UI_CLIENT',
        ownerRole: 'PENDING_OWNER_ASSIGNMENT',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'API client.',
        authoritativeData: [],
        publicInterfaces: ['call'],
        permittedDependencies: ['mod.shared'],
        sharedContractOwnership: [],
        exclusions: [],
      },
      {
        id: 'mod.components',
        name: 'Components',
        paths: ['src/components'],
        domainId: null,
        implementationStatus: 'UI_LAYER',
        ownerRole: 'PENDING_OWNER_ASSIGNMENT',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'UI views.',
        authoritativeData: [],
        publicInterfaces: ['View'],
        permittedDependencies: ['mod.services', 'mod.shared'],
        sharedContractOwnership: [],
        exclusions: [],
      },
      {
        id: 'mod.core',
        name: 'Core',
        paths: ['server/modules/core-distribution'],
        domainId: 'core-distribution',
        implementationStatus: 'IMPLEMENTED_IN_MEMORY',
        ownerRole: 'Distribution Engineering',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Core module.',
        authoritativeData: [{ key: 'catalogue_items', authorityLevel: 'AUTHORITATIVE_IN_MEMORY' }],
        publicInterfaces: ['core'],
        permittedDependencies: ['mod.shared'],
        sharedContractOwnership: [],
        exclusions: [],
      },
      {
        id: 'mod.ops',
        name: 'Ops',
        paths: ['server/modules/operational-intelligence'],
        domainId: 'operational-intelligence',
        implementationStatus: 'READ_ONLY_ROUTER',
        ownerRole: 'Intelligence Team',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Ops module.',
        authoritativeData: [],
        publicInterfaces: ['ops'],
        permittedDependencies: ['mod.shared'],
        approvedTypeExceptions: ['AE-TEST'],
        sharedContractOwnership: [],
        exclusions: [],
      },
      {
        id: 'mod.entry',
        name: 'Entry',
        paths: ['server/app.ts'],
        domainId: null,
        implementationStatus: 'INFRASTRUCTURE_ACTIVE',
        ownerRole: 'Technical Owner',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Composition root.',
        authoritativeData: [],
        publicInterfaces: ['app'],
        permittedDependencies: ['mod.core', 'mod.ops'],
        sharedContractOwnership: [],
        exclusions: [],
      },
    ],
    apiRelationships: [
      {
        mountPath: '/api/catalogue',
        providerModuleId: 'mod.core',
        consumerModuleIds: ['mod.services'],
        evidenceFile: 'server/app.ts',
      },
    ],
    unresolvedOwnership: [],
    ...registryOverride,
  };

  files['docs/module-ownership-registry.json'] = JSON.stringify(defaultRegistry, null, 2);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return tmp;
}

describe('F1.04 — Module Ownership & Responsibility Contracts', () => {
  it('passes ownership validation and integrated F1.03 check on the real DISTROVA repository', () => {
    const own = runJson(OWNERSHIP_SCRIPT, []);
    assert.equal(own.status, 0);
    assert.equal(own.json.ok, true);
    assert.deepEqual(own.json.errors, []);
    const stats = own.json.stats as {
      moduleCount: number;
      dataKeyCount: number;
      apiRelationshipCount: number;
      unresolvedCount: number;
      pendingHandleCount: number;
    };
    assert.equal(stats.moduleCount, 23);
    assert.equal(stats.dataKeyCount, 12);
    assert.equal(stats.apiRelationshipCount, 8);
    assert.equal(stats.unresolvedCount, 8);
    assert.equal(stats.pendingHandleCount, 23);

    const arch = runJson(ARCH_SCRIPT, []);
    assert.equal(arch.status, 0);
    const archStats = arch.json.stats as { ownershipValidated: boolean; ownershipModuleCount: number; newViolationCount: number };
    assert.equal(archStats.ownershipValidated, true);
    assert.equal(archStats.ownershipModuleCount, 23);
    assert.equal(archStats.newViolationCount, 0);
  });

  it('registers verify:ownership while preserving F1.01-F1.03 and OBS-P3713-02 scripts', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    assert.equal(pkg.scripts['verify:ownership'], 'node scripts/verify-ownership.mjs');
    const allTests = fs.readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
    assert.equal(allTests.filter((f) => pkg.scripts.test.includes(f)).length, 23);
  });

  it('accepts a clean valid fixture and fails closed through F1.03 when ownership conflicts exist', () => {
    const tmp = createFixture();
    try {
      assert.equal(runJson(OWNERSHIP_SCRIPT, ['--root', tmp]).status, 0);
      assert.equal(runJson(ARCH_SCRIPT, ['--root', tmp]).status, 0);

      // Inject conflicting data ownership and verify F1.03 integrated check fails closed
      const regPath = path.join(tmp, 'docs/module-ownership-registry.json');
      const reg = JSON.parse(fs.readFileSync(regPath, 'utf8')) as {
        modules: Array<{ id: string; authoritativeData: Array<{ key: string; authorityLevel: string }> }>;
      };
      const ops = reg.modules.find((m) => m.id === 'mod.ops');
      assert.ok(ops);
      ops.authoritativeData.push({ key: 'catalogue_items', authorityLevel: 'AUTHORITATIVE' });
      fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

      const ownFail = runJson(OWNERSHIP_SCRIPT, ['--root', tmp]);
      assert.equal(ownFail.status, 1);
      assert.ok((ownFail.json.errors as string[]).some((e) => e.includes('conflicting authoritative data ownership')));

      const archFail = runJson(ARCH_SCRIPT, ['--root', tmp]);
      assert.equal(archFail.status, 1);
      assert.ok(
        (archFail.json.newViolations as Array<{ ruleId: string }>).some((v) => v.ruleId === 'OWNERSHIP'),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects duplicate IDs, phantom paths, unowned source files, and invalid domainIds', () => {
    const tmp = createFixture();
    try {
      fs.writeFileSync(path.join(tmp, 'server/orphan.ts'), 'export const o = 1;\n');
      const regPath = path.join(tmp, 'docs/module-ownership-registry.json');
      const reg = JSON.parse(fs.readFileSync(regPath, 'utf8')) as {
        modules: Array<Record<string, unknown>>;
      };
      reg.modules.push({
        id: 'mod.core',
        name: 'Duplicate',
        paths: ['src/does-not-exist'],
        domainId: 'invented-domain',
        implementationStatus: 'STUB',
        ownerRole: 'Unknown',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Dup',
        authoritativeData: [],
        publicInterfaces: [],
        permittedDependencies: [],
        sharedContractOwnership: [],
        exclusions: [],
      });
      fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

      const res = runJson(OWNERSHIP_SCRIPT, ['--root', tmp]);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('duplicate module id "mod.core"')));
      assert.ok(errors.some((e) => e.includes('unknown domainId "invented-domain"')));
      assert.ok(errors.some((e) => e.includes('non-existent path "src/does-not-exist"')));
      assert.ok(errors.some((e) => e.includes('server/orphan.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects fabricated owners, forbidden dependency declarations, unevidenced APIs, and unknown exceptions', () => {
    const tmp = createFixture();
    try {
      const regPath = path.join(tmp, 'docs/module-ownership-registry.json');
      const reg = JSON.parse(fs.readFileSync(regPath, 'utf8')) as {
        modules: Array<{
          id: string;
          ownerHandle: string;
          permittedDependencies: string[];
          approvedTypeExceptions?: string[];
        }>;
        apiRelationships: Array<Record<string, unknown>>;
      };
      reg.modules.find((m) => m.id === 'mod.shared')!.permittedDependencies = ['mod.core'];
      reg.modules.find((m) => m.id === 'mod.services')!.permittedDependencies = ['mod.components'];
      reg.modules.find((m) => m.id === 'mod.ops')!.permittedDependencies = ['mod.core', 'mod.ghost'];
      reg.modules.find((m) => m.id === 'mod.ops')!.ownerHandle = '@copilot';
      reg.modules.find((m) => m.id === 'mod.ops')!.approvedTypeExceptions = ['AE-UNKNOWN'];
      reg.apiRelationships.push({
        mountPath: '/api/invented',
        providerModuleId: 'mod.core',
        consumerModuleIds: ['mod.services'],
        evidenceFile: 'server/app.ts',
      });
      fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

      const res = runJson(OWNERSHIP_SCRIPT, ['--root', tmp]);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('@copilot')));
      assert.ok(errors.some((e) => e.includes('shared module "mod.shared" cannot depend')));
      assert.ok(errors.some((e) => e.includes('services module "mod.services" cannot reverse-depend')));
      assert.ok(errors.some((e) => e.includes('cross-domain runtime dependency declaration')));
      assert.ok(errors.some((e) => e.includes('unknown permittedDependency "mod.ghost"')));
      assert.ok(errors.some((e) => e.includes('API "/api/invented" not evidenced')));
      assert.ok(errors.some((e) => e.includes('unknown approvedTypeException "AE-UNKNOWN"')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
