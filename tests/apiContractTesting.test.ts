import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareContractCompatibility } from '../scripts/verify-api-contract-testing.mjs';

const ROOT = process.cwd();
const CT_VALIDATOR = path.join(ROOT, 'scripts/verify-api-contract-testing.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string;
  stats: Record<string, number | boolean | string>;
  errors: string[];
  warnings: string[];
  contractTestingWarnings?: string[];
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

function makeBaseSnapshot() {
  return {
    restMounts: [{ mountPath: '/api/health', urlVersioned: false, envelopeVersion: 'v1' }],
    contracts: [
      {
        id: 'SC-01',
        schemaName: 'ApiEnvelope',
        surface: 'EXTERNAL_REST_API',
        implementationStatus: 'IMPLEMENTED',
        ownerModuleId: 'mod.shared.core-foundation',
        sourceFile: 'src/shared/api.ts',
        exportedSymbols: ['ApiSuccess', 'ApiError'],
        declaredVersion: 'v1',
        minimumSupportedVersion: 'v1',
        deprecationStatus: 'ACTIVE',
        enumMembers: { ApiErrorCode: ['BAD_REQUEST', 'NOT_FOUND'] },
      },
    ],
  };
}

function makeCleanFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f120-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/c.test.ts'), 'import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.ok(true));\n');
  const legacyTests = Array.from({ length: 23 }, (_, i) => `tests/t${i + 1}.test.ts`).join(' ');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: `tsx --test ${legacyTests}` }, dependencies: {}, devDependencies: {} }),
  );
  const f108 = {
    contractRegistry: [
      {
        id: 'SC-01',
        schemaName: 'ApiEnvelope',
        surface: 'EXTERNAL_REST_API',
        implementationStatus: 'IMPLEMENTED',
        ownerModuleId: 'mod.a',
        sourceFile: 'src/shared/api.ts',
        exportedSymbols: ['ApiSuccess'],
      },
      {
        id: 'SC-02',
        schemaName: 'FutureContract',
        surface: 'INTERNAL_APPLICATION_INTERFACE',
        implementationStatus: 'CONTRACT_ONLY',
        ownerModuleId: 'mod.b',
        sourceFile: 'src/shared/future.ts',
        exportedSymbols: ['FutureDto'],
      },
    ],
  };
  const f109 = {
    restMountVersioning: [{ mountPath: '/api/health', urlVersioned: false, envelopeVersion: 'v1' }],
    versionRegistry: [
      { schemaId: 'SC-01', declaredVersion: 'v1', minimumSupportedVersion: 'v1', deprecationStatus: 'ACTIVE' },
      { schemaId: 'SC-02', declaredVersion: 'UNVERSIONED_IN_PROCESS', minimumSupportedVersion: 'UNVERSIONED_IN_PROCESS', deprecationStatus: 'ACTIVE' },
    ],
  };
  const snapshot = {
    restMounts: f109.restMountVersioning,
    contracts: [
      { ...f108.contractRegistry[0], declaredVersion: 'v1', minimumSupportedVersion: 'v1', deprecationStatus: 'ACTIVE' },
      { ...f108.contractRegistry[1], declaredVersion: 'UNVERSIONED_IN_PROCESS', minimumSupportedVersion: 'UNVERSIONED_IN_PROCESS', deprecationStatus: 'ACTIVE' },
    ],
  };
  fs.writeFileSync(path.join(dir, 'docs/api-contract-governance.json'), JSON.stringify(f108));
  fs.writeFileSync(path.join(dir, 'docs/api-versioning-compatibility.json'), JSON.stringify(f109));
  fs.writeFileSync(path.join(dir, 'docs/api-contract-snapshot.json'), JSON.stringify(snapshot));
  fs.writeFileSync(
    path.join(dir, 'docs/api-contract-testing-policy.json'),
    JSON.stringify({
      policyVersion: 'f1.20.fixture',
      classifications: [
        { id: 'SCHEMA_STRUCTURE_VALIDATION' },
        { id: 'REQUEST_RESPONSE_VALIDATION' },
        { id: 'PROVIDER_CONTRACT_VERIFICATION' },
        { id: 'CONSUMER_COMPATIBILITY_VERIFICATION' },
        { id: 'VERSION_BACKWARD_COMPATIBILITY' },
      ],
      verificationModes: [{ id: 'STATIC_TYPESCRIPT_CONTRACT' }, { id: 'RUNTIME_HTTP_VERIFICATION' }],
      compatibilityClassifications: [{ id: 'NON_BREAKING' }, { id: 'CONDITIONALLY_BREAKING' }, { id: 'BREAKING' }],
      artifactReality: { openApiPresent: false, pactInstalled: false, runtimeSchemaLibraryInstalled: false },
      snapshotFile: 'docs/api-contract-snapshot.json',
      contractTestRegistry: [
        { contractId: 'SC-01', ownerModuleId: 'mod.a', verificationMode: 'RUNTIME_HTTP_VERIFICATION', providerVerified: true, testFiles: ['tests/c.test.ts'] },
        { contractId: 'SC-02', ownerModuleId: 'mod.b', verificationMode: 'STATIC_TYPESCRIPT_CONTRACT', providerVerified: false, testFiles: ['tests/c.test.ts'] },
      ],
      unresolvedGaps: [],
    }),
  );
  return dir;
}

test('F1.20: real repository passes verify-api-contract-testing.mjs with exact expected stats', () => {
  const res = runJson(CT_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.20.v1');
  assert.equal(res.json.stats.contractCount, 20);
  assert.equal(res.json.stats.tracedContractCount, 20);
  assert.equal(res.json.stats.runtimeHttpCount, 11);
  assert.equal(res.json.stats.staticContractCount, 9);
  assert.equal(res.json.stats.providerVerifiedCount, 17);
  assert.equal(res.json.stats.contractOnlyCount, 3);
  assert.equal(res.json.stats.restMountCount, 10);
  assert.equal(res.json.stats.compatibilityStatus, 'NON_BREAKING');
  assert.equal(res.json.stats.snapshotChangeCount, 0);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
});

test('F1.20: verify-architecture.mjs integrates CONTRACT_TESTING without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.contractTestingValidated, true);
  assert.equal(res.json.stats.contractTestCount, 20);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.contractTestingWarnings), true);
  assert.equal(res.json.contractTestingWarnings?.length, 2);
});

test('F1.20: package.json registers verify:contract-tests and preserves scripts.test (23 files)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['verify:contract-tests'], 'node scripts/verify-api-contract-testing.mjs');
  const testFiles = pkg.scripts.test.split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.20: compareContractCompatibility classifies NON_BREAKING additive changes accurately', () => {
  const base = makeBaseSnapshot();
  const live = structuredClone(base);
  live.contracts[0].exportedSymbols.push('ApiMeta');
  live.restMounts.push({ mountPath: '/api/v1/extra', urlVersioned: true, envelopeVersion: 'v1' });
  live.contracts.push({
    id: 'SC-02',
    schemaName: 'NewDto',
    surface: 'INTERNAL_APPLICATION_INTERFACE',
    implementationStatus: 'IMPLEMENTED',
    ownerModuleId: 'mod.shared.core-foundation',
    sourceFile: 'src/shared/new.ts',
    exportedSymbols: ['NewDto'],
    declaredVersion: 'UNVERSIONED_IN_PROCESS',
    minimumSupportedVersion: 'UNVERSIONED_IN_PROCESS',
    deprecationStatus: 'ACTIVE',
    enumMembers: { ApiErrorCode: [] },
  });
  const res = compareContractCompatibility(base, live) as { overall: string; changes: Array<{ kind: string }> };
  assert.equal(res.overall, 'NON_BREAKING');
  assert.ok(res.changes.some((c) => c.kind === 'ADDED_EXPORTED_SYMBOL'));
  assert.ok(res.changes.some((c) => c.kind === 'ADDED_REST_MOUNT'));
  assert.ok(res.changes.some((c) => c.kind === 'ADDED_CONTRACT'));
});

test('F1.20: compareContractCompatibility classifies CONDITIONALLY_BREAKING enum expansion, deprecation, and major bump', () => {
  const base = makeBaseSnapshot();
  const live = structuredClone(base);
  live.contracts[0].enumMembers.ApiErrorCode.push('RATE_LIMITED');
  live.contracts[0].deprecationStatus = 'DEPRECATED';
  live.contracts[0].declaredVersion = 'v2';
  const res = compareContractCompatibility(base, live) as { overall: string; changes: Array<{ kind: string }> };
  assert.equal(res.overall, 'CONDITIONALLY_BREAKING');
  assert.ok(res.changes.some((c) => c.kind === 'ENUM_EXPANDED'));
  assert.ok(res.changes.some((c) => c.kind === 'DEPRECATED_MARKED'));
  assert.ok(res.changes.some((c) => c.kind === 'VERSION_MAJOR_BUMPED'));
});

test('F1.20: compareContractCompatibility classifies BREAKING removals, surface change, and unsupported version raise', () => {
  const base = makeBaseSnapshot();
  const live = structuredClone(base);
  live.contracts[0].exportedSymbols = ['ApiSuccess'];
  live.contracts[0].surface = 'INTERNAL_APPLICATION_INTERFACE';
  live.contracts[0].declaredVersion = 'v2';
  live.contracts[0].minimumSupportedVersion = 'v2';
  live.restMounts = [];
  const res = compareContractCompatibility(base, live) as { overall: string; changes: Array<{ kind: string; classification: string }> };
  assert.equal(res.overall, 'BREAKING');
  assert.ok(res.changes.some((c) => c.kind === 'REMOVED_EXPORTED_SYMBOL'));
  assert.ok(res.changes.some((c) => c.kind === 'SURFACE_CHANGED'));
  assert.ok(res.changes.some((c) => c.kind === 'MINIMUM_VERSION_RAISED_UNSUPPORTED'));
  assert.ok(res.changes.some((c) => c.kind === 'REST_MOUNT_REMOVED'));
});

test('F1.20: validator rejects CONTRACT_ONLY providerVerified=true, false artifact claims, owner mismatch, and snapshot breakage', () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runJson(CT_VALIDATOR, ['--root', dir]).status, 0);

    const policyPath = path.join(dir, 'docs/api-contract-testing-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as {
      artifactReality: { openApiPresent: boolean; pactInstalled: boolean; runtimeSchemaLibraryInstalled: boolean };
      contractTestRegistry: Array<{ contractId: string; ownerModuleId: string; providerVerified: boolean }>;
    };
    policy.artifactReality.openApiPresent = true;
    policy.artifactReality.pactInstalled = true;
    policy.artifactReality.runtimeSchemaLibraryInstalled = true;
    policy.contractTestRegistry[0].ownerModuleId = 'mod.wrong';
    policy.contractTestRegistry[1].providerVerified = true;
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const f108Path = path.join(dir, 'docs/api-contract-governance.json');
    const f108 = JSON.parse(fs.readFileSync(f108Path, 'utf8')) as { contractRegistry: Array<{ exportedSymbols: string[] }> };
    f108.contractRegistry[0].exportedSymbols = [];
    fs.writeFileSync(f108Path, JSON.stringify(f108));

    const bad = runJson(CT_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.ok(bad.json.errors.some((e) => e.includes('openApiPresent')));
    assert.ok(bad.json.errors.some((e) => e.includes('pactInstalled')));
    assert.ok(bad.json.errors.some((e) => e.includes('runtimeSchemaLibraryInstalled')));
    assert.ok(bad.json.errors.some((e) => e.includes('ownerModuleId mismatch')));
    assert.ok(bad.json.errors.some((e) => e.includes('CONTRACT_ONLY contract SC-02')));
    assert.ok(bad.json.errors.some((e) => e.includes('REMOVED_EXPORTED_SYMBOL')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
