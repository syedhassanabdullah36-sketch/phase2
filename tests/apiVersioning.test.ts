import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compareContractSnapshots } from '../scripts/verify-api-versioning.mjs';

const ROOT = process.cwd();
const VERIFY_VERSIONING = path.join(ROOT, 'scripts/verify-api-versioning.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f109-'));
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
  writeText(
    path.join(dir, 'src/shared/constants.ts'),
    "export const API_VERSION = 'v1' as const;\nexport const API_BASE_PATH = `/api/${API_VERSION}` as const;\n",
  );
  writeText(
    path.join(dir, 'src/shared/api.ts'),
    'export enum ApiErrorCode { BadRequest = "BAD_REQUEST" }\nexport interface ApiMeta { readonly requestId: string }\nexport interface ApiSuccess<T> { readonly ok: true; readonly data: T }\nexport interface ApiError { readonly ok: false; readonly error: ApiErrorCode }\nexport type ApiResponse<T> = ApiSuccess<T> | ApiError;\n',
  );
  writeText(
    path.join(dir, 'server/app.ts'),
    "app.use('/api/catalogue', router);\napp.use(`${API_BASE_PATH}/${mod.manifest.id}`, mod.router);\n",
  );

  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [],
    baselineViolations: [],
  });

  writeJson(path.join(dir, 'docs/module-ownership-registry.json'), {
    registryVersion: 'test.v1',
    canonicalDomainIds: ['core-distribution'],
    modules: [
      { id: 'mod.shared', name: 'Shared', paths: ['src/shared'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.entry', name: 'Entry', paths: ['server/app.ts'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.shared'], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/api-contract-governance.json'), {
    governanceVersion: 'test.f1.08.v1',
    profiles: [
      { id: 'EXTERNAL_REST_API' },
      { id: 'INTERNAL_APPLICATION_INTERFACE' },
      { id: 'ASYNCHRONOUS_EVENT_CONTRACT' },
    ],
    schemaRules: Array.from({ length: 10 }, (_, idx) => ({ id: `CG-${String(idx + 1).padStart(2, '0')}` })),
    evolutionRules: {
      NON_BREAKING: ['Add optional field.'],
      CONDITIONALLY_BREAKING: ['Expand enum.'],
      BREAKING: ['Remove field.'],
      unknownFields: 'Reject.',
      deprecatedFields: 'Retain.',
      enumExpansion: 'Conditional.',
    },
    contractRegistry: [
      {
        id: 'SC-T1',
        schemaName: 'ApiEnvelope',
        surface: 'EXTERNAL_REST_API',
        implementationStatus: 'IMPLEMENTED',
        schemaFormat: 'TYPESCRIPT_STATIC_CONTRACT',
        runtimeValidator: 'MANUAL_BOUNDARY_VALIDATION',
        ownerModuleId: 'mod.shared',
        consumerModuleIds: ['mod.entry'],
        interactionIds: ['IX-T1'],
        sourceFile: 'src/shared/api.ts',
        exportedSymbols: ['ApiResponse'],
        evolutionPolicy: 'ADDITIVE_ONLY',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose typed interfaces.',
      consumerResponsibility: 'Handle errors.',
      crossModuleDataAccess: 'None.',
      dependencyDirection: 'Entry -> Shared.',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.entry',
        providerModuleId: 'mod.shared',
        interfaceOrChannel: 'API envelopes',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'Pure types.',
        timeoutBoundary: 'N/A',
        evidenceFile: 'src/shared/api.ts',
        evidenceNote: 'Entry uses shared.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });

  writeJson(path.join(dir, 'docs/api-versioning-compatibility.json'), {
    policyVersion: 'test.f1.09.v1',
    versioningStrategies: [
      { surface: 'EXTERNAL_REST_API', strategy: 'URL_PLUS_ENVELOPE' },
      { surface: 'INTERNAL_APPLICATION_INTERFACE', strategy: 'CO_DEPLOYED' },
      { surface: 'ASYNCHRONOUS_EVENT_CONTRACT', strategy: 'INTEGER_ENVELOPE' },
    ],
    compatibilityClassifications: [
      { id: 'BACKWARD_COMPATIBLE' },
      { id: 'FORWARD_COMPATIBLE' },
      { id: 'CONDITIONALLY_COMPATIBLE' },
      { id: 'BREAKING_CHANGE' },
    ],
    changeMatrix: {
      fields: { addOptional: 'BACKWARD_COMPATIBLE' },
      methodsAndExports: { removeOrRename: 'BREAKING_CHANGE' },
      endpoints: { addEndpoint: 'BACKWARD_COMPATIBLE' },
      eventProperties: { downgradeSchemaVersion: 'BREAKING_CHANGE' },
    },
    deprecationLifecycle: {
      stages: ['ACTIVE', 'DEPRECATED', 'MIGRATION_WINDOW', 'RETIRED'],
    },
    consumerCompatibility: {
      minimumSupportedRestApiVersion: 'v1',
      minimumSupportedEventSchemaVersion: '1',
    },
    restMountVersioning: [
      { mountPath: '/api/catalogue', urlVersioned: false, envelopeVersion: 'v1', evidenceFile: 'server/app.ts', evidenceToken: "'/api/catalogue'" },
      { mountPath: '/api/v1/<domain>', urlVersioned: true, envelopeVersion: 'v1', evidenceFile: 'server/app.ts', evidenceToken: '${API_BASE_PATH}/${mod.manifest.id}' },
    ],
    versionRegistry: [
      {
        schemaId: 'SC-T1',
        surface: 'EXTERNAL_REST_API',
        ownerModuleId: 'mod.shared',
        declaredVersion: 'v1',
        minimumSupportedVersion: 'v1',
        deprecationStatus: 'ACTIVE',
        verificationBasis: 'STATIC_EVIDENCE_ONLY',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });
}

function mutateVersioning(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/api-versioning-compatibility.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.09 API Versioning & Backward Compatibility', () => {
  it('validates the real DISTROVA repository versioning policy, 10 mounts, and 20/20 F1.08 schemas', () => {
    const res = runScript(VERIFY_VERSIONING, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.policyVersion, 'f1.09.v1');
    assert.equal(json.stats.strategyCount, 3);
    assert.equal(json.stats.classificationCount, 4);
    assert.equal(json.stats.versionedSchemaCount, 20);
    assert.equal(json.stats.restMountCount, 10);
    assert.equal(json.stats.gapCount, 6);
    assert.equal(json.diff.classification, 'BACKWARD_COMPATIBLE');
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.versioningValidated, true);
    assert.equal(json.stats.versionedSchemaCount, 20);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.versioningWarnings) && json.versioningWarnings.length >= 1);
  });

  it('preserves all 9 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.versioningValidated, true);
      assert.equal(cleanJson.stats.versionedSchemaCount, 1);

      mutateVersioning(dir, (doc) => {
        (doc.versionRegistry as Array<Record<string, unknown>>)[0].ownerHandle = '@chatgpt';
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'API_VERSIONING'));
    });
  });

  it('rejects missing strategy, compatibility class, and deprecation lifecycle stage', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateVersioning(dir, (doc) => {
        (doc.versioningStrategies as Array<Record<string, unknown>>).pop();
        (doc.compatibilityClassifications as Array<Record<string, unknown>>).pop();
        (doc.deprecationLifecycle as { stages: string[] }).stages.pop();
      });
      const res = runScript(VERIFY_VERSIONING, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing versioningStrategy')));
      assert.ok(json.errors.some((e: string) => e.includes('missing compatibilityClassification "BREAKING_CHANGE"')));
      assert.ok(json.errors.some((e: string) => e.includes('missing stage "RETIRED"')));
    });
  });

  it('rejects unbacked RUNTIME_VERIFIED claims, unbacked DEPRECATED/RETIRED statuses, and fabricated AI handles', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateVersioning(dir, (doc) => {
        const list = doc.versionRegistry as Array<Record<string, unknown>>;
        list[0].verificationBasis = 'RUNTIME_VERIFIED';
        list[0].deprecationStatus = 'DEPRECATED';
        list[0].ownerHandle = '@bot';
      });
      const res = runScript(VERIFY_VERSIONING, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('claims RUNTIME_VERIFIED without existing runtimeTestEvidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('missing deprecationNotice')));
      assert.ok(json.errors.some((e: string) => e.includes('missing replacementTarget')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
    });
  });

  it('rejects missing F1.08 schema coverage, mismatched surface, and dishonest urlVersioned flags', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateVersioning(dir, (doc) => {
        const list = doc.versionRegistry as Array<Record<string, unknown>>;
        list[0].surface = 'INTERNAL_APPLICATION_INTERFACE';
        list.push({
          schemaId: 'SC-UNKNOWN',
          surface: 'EXTERNAL_REST_API',
          ownerModuleId: 'mod.shared',
          declaredVersion: 'v1',
          minimumSupportedVersion: 'v1',
          deprecationStatus: 'ACTIVE',
          verificationBasis: 'STATIC_EVIDENCE_ONLY',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        });
        (doc.restMountVersioning as Array<Record<string, unknown>>)[0].urlVersioned = true;
      });
      const res = runScript(VERIFY_VERSIONING, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('mismatches F1.08 surface')));
      assert.ok(json.errors.some((e: string) => e.includes('does not exist in F1.08 contractRegistry')));
      assert.ok(json.errors.some((e: string) => e.includes('urlVersioned=true contradicts path prefix')));
    });
  });

  it('detects breaking, conditional, and backward-compatible changes via compareContractSnapshots and --baseline CLI', () => {
    const base = {
      schemas: [
        { id: 'SC-1', surface: 'EXTERNAL_REST_API', version: 'v2', exportedSymbols: ['A', 'B'] },
        { id: 'SC-2', surface: 'ASYNCHRONOUS_EVENT_CONTRACT', version: '2', exportedSymbols: ['Evt'] },
      ],
    };

    const breaking = compareContractSnapshots(base, {
      schemas: [
        { id: 'SC-1', surface: 'INTERNAL_APPLICATION_INTERFACE', version: 'v1', exportedSymbols: ['A'] },
      ],
    });
    assert.equal(breaking.ok, false);
    assert.equal(breaking.classification, 'BREAKING_CHANGE');
    assert.ok(breaking.breakingChanges.some((c: string) => c.includes('SURFACE_CHANGED')));
    assert.ok(breaking.breakingChanges.some((c: string) => c.includes('VERSION_DOWNGRADED')));
    assert.ok(breaking.breakingChanges.some((c: string) => c.includes('REMOVED_EXPORTED_SYMBOL')));
    assert.ok(breaking.breakingChanges.some((c: string) => c.includes('REMOVED_SCHEMA')));

    const conditional = compareContractSnapshots(base, {
      schemas: [
        { id: 'SC-1', surface: 'EXTERNAL_REST_API', version: 'v2', exportedSymbols: ['A', 'B', 'C'], enumExpanded: true },
        { id: 'SC-2', surface: 'ASYNCHRONOUS_EVENT_CONTRACT', version: '2', exportedSymbols: ['Evt'] },
      ],
    });
    assert.equal(conditional.ok, true);
    assert.equal(conditional.classification, 'CONDITIONALLY_COMPATIBLE');

    const compatible = compareContractSnapshots(base, {
      schemas: [
        { id: 'SC-1', surface: 'EXTERNAL_REST_API', version: 'v2', exportedSymbols: ['A', 'B', 'C'] },
        { id: 'SC-2', surface: 'ASYNCHRONOUS_EVENT_CONTRACT', version: '2', exportedSymbols: ['Evt'] },
        { id: 'SC-3', surface: 'EXTERNAL_REST_API', version: 'v1', exportedSymbols: ['NewDto'] },
      ],
    });
    assert.equal(compatible.ok, true);
    assert.equal(compatible.classification, 'BACKWARD_COMPATIBLE');

    withTempFixture(createCleanFixture, (dir) => {
      const snapFile = path.join(dir, 'baseline.json');
      writeJson(snapFile, {
        schemas: [
          { id: 'SC-T1', surface: 'EXTERNAL_REST_API', version: 'v2', exportedSymbols: ['ApiResponse', 'OldDto'] },
        ],
      });
      const cliFail = runScript(VERIFY_VERSIONING, ['--root', dir, '--baseline', snapFile, '--json']);
      assert.equal(cliFail.status, 1);
      const cliJson = JSON.parse(cliFail.stdout);
      assert.equal(cliJson.diff.classification, 'BREAKING_CHANGE');
      assert.ok(cliJson.errors.some((e: string) => e.includes('VERSION_DOWNGRADED')));
    });
  });
});
