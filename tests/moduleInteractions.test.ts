import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_INTERACTIONS = path.join(ROOT, 'scripts/verify-interactions.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f106-'));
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
  writeText(path.join(dir, 'src/shared/index.ts'), 'export const SHARED_OK = true;\n');
  writeText(path.join(dir, 'src/services/client.ts'), 'import { SHARED_OK } from "../shared/index"; export const svc = SHARED_OK;\n');
  writeText(path.join(dir, 'src/components/View.tsx'), 'import { svc } from "../services/client"; export const View = () => svc;\n');
  writeText(path.join(dir, 'server/modules/core-distribution/index.ts'), 'export const coreDist = true;\n');
  writeText(path.join(dir, 'server/modules/operational-intelligence/index.ts'), 'export const opIntel = true;\n');
  writeText(path.join(dir, 'server/app.ts'), 'import { coreDist } from "./modules/core-distribution/index"; export const app = coreDist;\n');

  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [
      {
        id: 'AE-01',
        ruleId: 'AB-07',
        from: 'server/modules/operational-intelligence/index.ts',
        to: 'server/modules/core-distribution/index.ts',
        edgeKind: 'type',
      },
    ],
    baselineViolations: [
      {
        id: 'BE-01',
        ruleId: 'AB-01',
        from: 'src/shared/index.ts',
        to: 'server/modules/core-distribution/index.ts',
        edgeKind: 'type',
        status: 'OPEN',
      },
    ],
  });

  writeJson(path.join(dir, 'docs/module-ownership-registry.json'), {
    registryVersion: 'test.v1',
    canonicalDomainIds: ['core-distribution', 'operational-intelligence'],
    modules: [
      { id: 'mod.shared', name: 'Shared', paths: ['src/shared'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.services', name: 'Services', paths: ['src/services'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.shared'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.components', name: 'Components', paths: ['src/components'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.services', 'mod.shared'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.entry', name: 'Entry', paths: ['server/app.ts'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.core'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.core', name: 'Core', paths: ['server/modules/core-distribution'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.opintel', name: 'OpIntel', paths: ['server/modules/operational-intelligence'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose typed interfaces.',
      consumerResponsibility: 'Handle errors explicitly.',
      crossModuleDataAccess: 'No direct cross-module mutation.',
      dependencyDirection: 'Client -> Services -> Shared; Entry -> Modules.',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero runtime cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.components',
        providerModuleId: 'mod.services',
        interfaceOrChannel: 'client helper',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'Explicit error state.',
        timeoutBoundary: 'Fetch default.',
        evidenceFile: 'src/components/View.tsx',
        evidenceNote: 'Component imports service.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'IX-T2',
        classification: 'CONTROLLED_INTERFACE_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.opintel',
        providerModuleId: 'mod.core',
        interfaceOrChannel: 'type interface (AE-01)',
        crossModuleDataAccess: 'TYPE_ONLY',
        failureBoundary: 'Fail closed.',
        timeoutBoundary: 'N/A',
        evidenceFile: 'server/modules/operational-intelligence/index.ts',
        evidenceNote: 'AE-01.',
        linkedExceptionId: 'AE-01',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'IX-T3',
        classification: 'UNRESOLVED_RELATIONSHIP',
        implementationStatus: 'UNRESOLVED',
        consumerModuleId: 'mod.shared',
        providerModuleId: 'mod.core',
        interfaceOrChannel: 'type debt (BE-01)',
        crossModuleDataAccess: 'TYPE_ONLY_BASELINE_DEBT',
        failureBoundary: 'Open debt.',
        timeoutBoundary: 'N/A',
        evidenceFile: 'src/shared/index.ts',
        evidenceNote: 'BE-01.',
        linkedBaselineDebtId: 'BE-01',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });
}

function mutateContracts(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/module-interaction-contracts.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.06 Module Interaction & Dependency Architecture', () => {
  it('validates the real DISTROVA repository interaction contracts with all 6 classifications and F1.03 coverage', () => {
    const res = runScript(VERIFY_INTERACTIONS, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.contractVersion, 'f1.06.v1');
    assert.equal(json.stats.interactionCount, 41);
    assert.equal(json.stats.coveredExceptionCount, 8);
    assert.equal(json.stats.coveredBaselineEdgeCount, 3);
    assert.equal(json.stats.runtimeCycleCount, 0);
    assert.deepEqual(json.errors, []);

    const counts = json.stats.classificationCounts;
    assert.equal(counts.ALLOWED_DIRECT_DEPENDENCY, 11);
    assert.equal(counts.CONTROLLED_INTERFACE_DEPENDENCY, 9);
    assert.equal(counts.READ_ONLY_DATA_ACCESS, 6);
    assert.equal(counts.EVENT_BASED_INTERACTION, 2);
    assert.equal(counts.PROHIBITED_DEPENDENCY, 6);
    assert.equal(counts.UNRESOLVED_RELATIONSHIP, 7);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.interactionsValidated, true);
    assert.equal(json.stats.interactionCount, 41);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.interactionWarnings) && json.interactionWarnings.length >= 1);
  });

  it('preserves all verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    assert.equal(pkg.scripts['verify:ownership'], 'node scripts/verify-ownership.mjs');
    assert.equal(pkg.scripts['verify:standards'], 'node scripts/verify-standards.mjs');
    assert.equal(pkg.scripts['verify:interactions'], 'node scripts/verify-interactions.mjs');

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.interactionsValidated, true);
      assert.equal(cleanJson.stats.interactionCount, 3);

      mutateContracts(dir, (doc) => {
        (doc.interactions as Array<Record<string, unknown>>)[0].ownerHandle = '@copilot';
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'INTERACTION'));
    });
  });

  it('rejects invalid classification and implementationStatus values', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        list[0].classification = 'MAGIC_LINK';
        list[0].implementationStatus = 'MAYBE';
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('invalid classification')));
      assert.ok(json.errors.some((e: string) => e.includes('invalid implementationStatus')));
    });
  });

  it('rejects unknown module IDs and self-interactions', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        list[0].consumerModuleId = 'mod.does-not-exist';
        list[1].consumerModuleId = 'mod.core';
        list[1].providerModuleId = 'mod.core';
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unknown consumerModuleId')));
      assert.ok(json.errors.some((e: string) => e.includes('self-interaction')));
    });
  });

  it('rejects fabricated AI owner handles and missing evidence files', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        list[0].ownerHandle = '@gemini';
        list[0].evidenceFile = 'src/components/MissingFile.tsx';
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
      assert.ok(json.errors.some((e: string) => e.includes('evidenceFile missing on disk')));
    });
  });

  it('rejects ALLOWED_DIRECT_DEPENDENCY violations (shared->server, services->components, cross-domain)', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        list.push(
          {
            id: 'IX-BAD1',
            classification: 'ALLOWED_DIRECT_DEPENDENCY',
            implementationStatus: 'IMPLEMENTED',
            consumerModuleId: 'mod.shared',
            providerModuleId: 'mod.core',
            interfaceOrChannel: 'bad import',
            crossModuleDataAccess: 'NONE',
            failureBoundary: 'None',
            timeoutBoundary: 'None',
            evidenceFile: 'src/shared/index.ts',
            evidenceNote: 'Negative test.',
            ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
          },
          {
            id: 'IX-BAD2',
            classification: 'ALLOWED_DIRECT_DEPENDENCY',
            implementationStatus: 'IMPLEMENTED',
            consumerModuleId: 'mod.services',
            providerModuleId: 'mod.components',
            interfaceOrChannel: 'reverse import',
            crossModuleDataAccess: 'NONE',
            failureBoundary: 'None',
            timeoutBoundary: 'None',
            evidenceFile: 'src/services/client.ts',
            evidenceNote: 'Negative test.',
            ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
          },
          {
            id: 'IX-BAD3',
            classification: 'ALLOWED_DIRECT_DEPENDENCY',
            implementationStatus: 'IMPLEMENTED',
            consumerModuleId: 'mod.opintel',
            providerModuleId: 'mod.core',
            interfaceOrChannel: 'cross-domain runtime',
            crossModuleDataAccess: 'NONE',
            failureBoundary: 'None',
            timeoutBoundary: 'None',
            evidenceFile: 'server/modules/operational-intelligence/index.ts',
            evidenceNote: 'Negative test.',
            ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
          },
        );
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('IX-BAD1') && e.includes('shared module')));
      assert.ok(json.errors.some((e: string) => e.includes('IX-BAD2') && e.includes('services module')));
      assert.ok(json.errors.some((e: string) => e.includes('IX-BAD3') && e.includes('cross-domain direct dependency')));
    });
  });

  it('rejects runtime cycles among ALLOWED_DIRECT_DEPENDENCY interactions', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        list.push({
          id: 'IX-CYC',
          classification: 'ALLOWED_DIRECT_DEPENDENCY',
          implementationStatus: 'IMPLEMENTED',
          consumerModuleId: 'mod.services',
          providerModuleId: 'mod.components',
          interfaceOrChannel: 'cycle edge',
          crossModuleDataAccess: 'NONE',
          failureBoundary: 'None',
          timeoutBoundary: 'None',
          evidenceFile: 'src/services/client.ts',
          evidenceNote: 'Cycle test.',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        });
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('runtime interaction cycle detected')));
    });
  });

  it('rejects uncovered F1.03 AE-* exception and PROHIBITED/UNRESOLVED status mismatches', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateContracts(dir, (doc) => {
        const list = doc.interactions as Array<Record<string, unknown>>;
        delete list[1].linkedExceptionId;
        list[2].implementationStatus = 'IMPLEMENTED';
        list.push({
          id: 'IX-PROHIB',
          classification: 'PROHIBITED_DEPENDENCY',
          implementationStatus: 'IMPLEMENTED',
          consumerModuleId: 'mod.shared',
          providerModuleId: 'mod.core',
          interfaceOrChannel: 'forbidden',
          crossModuleDataAccess: 'FORBIDDEN',
          failureBoundary: 'Blocked',
          timeoutBoundary: 'N/A',
          evidenceFile: 'src/shared/index.ts',
          evidenceNote: 'Mismatch test.',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        });
      });
      const res = runScript(VERIFY_INTERACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('AE-01') && e.includes('not covered')));
      assert.ok(json.errors.some((e: string) => e.includes('UNRESOLVED_RELATIONSHIP') && e.includes('must have implementationStatus "UNRESOLVED"')));
      assert.ok(json.errors.some((e: string) => e.includes('PROHIBITED_DEPENDENCY') && e.includes('must have implementationStatus "PROHIBITED"')));
    });
  });
});
