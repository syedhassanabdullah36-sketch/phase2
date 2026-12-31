import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_INTERNAL_APIS = path.join(ROOT, 'scripts/verify-internal-apis.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f107-'));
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
    path.join(dir, 'src/shared/api.ts'),
    [
      'export enum ApiErrorCode { BadRequest = "BAD_REQUEST" }',
      'export interface ApiMeta { readonly requestId: string }',
      'export interface ApiSuccess<T> { readonly ok: true; readonly data: T }',
      'export interface ApiError { readonly ok: false; readonly error: ApiErrorCode }',
      'export type ApiResponse<T> = ApiSuccess<T> | ApiError;',
    ].join('\n') + '\n',
  );
  writeText(
    path.join(dir, 'server/middleware/requestContext.ts'),
    [
      'export interface RequestContext { readonly requestId: string }',
      'export const attachRequestContext = () => undefined;',
      'export const sendSuccess = () => undefined;',
      'export const sendError = () => undefined;',
      'export const requireTenantContext = () => undefined;',
      'export const requireIdempotencyKey = () => undefined;',
    ].join('\n') + '\n',
  );
  writeText(
    path.join(dir, 'server/middleware/errorHandler.ts'),
    [
      'export const apiNotFoundHandler = () => undefined;',
      'export const globalErrorHandler = () => undefined;',
    ].join('\n') + '\n',
  );
  writeText(
    path.join(dir, 'server/modules/core-distribution/index.ts'),
    'export type PrincipalResolver = () => null;\nexport const coreDist = true;\n',
  );
  writeText(
    path.join(dir, 'server/modules/operational-intelligence/index.ts'),
    'export type AuditSink = () => void;\n',
  );
  writeText(
    path.join(dir, 'server/app.ts'),
    'import { coreDist } from "./modules/core-distribution/index"; export const app = coreDist;\n',
  );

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
    baselineViolations: [],
  });

  writeJson(path.join(dir, 'docs/module-ownership-registry.json'), {
    registryVersion: 'test.v1',
    canonicalDomainIds: ['core-distribution', 'operational-intelligence'],
    modules: [
      { id: 'mod.shared', name: 'Shared', paths: ['src/shared'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.middleware', name: 'Middleware', paths: ['server/middleware'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.shared'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.core', name: 'Core', paths: ['server/modules/core-distribution'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.opintel', name: 'OpIntel', paths: ['server/modules/operational-intelligence'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.entry', name: 'Entry', paths: ['server/app.ts'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.core'], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose typed interfaces.',
      consumerResponsibility: 'Handle errors explicitly.',
      crossModuleDataAccess: 'No direct cross-module mutation.',
      dependencyDirection: 'Entry -> Modules; Middleware -> Shared.',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero runtime cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.entry',
        providerModuleId: 'mod.core',
        interfaceOrChannel: 'module mount',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'Fail closed.',
        timeoutBoundary: 'HTTP default.',
        evidenceFile: 'server/app.ts',
        evidenceNote: 'Mount core.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'IX-T2',
        classification: 'CONTROLLED_INTERFACE_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.opintel',
        providerModuleId: 'mod.core',
        interfaceOrChannel: 'type PrincipalResolver (AE-01)',
        crossModuleDataAccess: 'TYPE_ONLY',
        failureBoundary: 'Fail closed.',
        timeoutBoundary: 'N/A',
        evidenceFile: 'server/modules/operational-intelligence/index.ts',
        evidenceNote: 'AE-01.',
        linkedExceptionId: 'AE-01',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });

  const standards = Array.from({ length: 10 }, (_, idx) => {
    const id = `IAS-${String(idx + 1).padStart(2, '0')}`;
    return {
      id,
      title: `Standard ${id}`,
      category: 'TEST',
      requirement: `Requirement for ${id}.`,
      enforcement: 'AUTOMATED',
    };
  });

  writeJson(path.join(dir, 'docs/internal-api-standards.json'), {
    standardsVersion: 'test.f1.07.v1',
    surfaceDefinitions: [
      { id: 'INTERNAL_APPLICATION_INTERFACE' },
      { id: 'EXTERNAL_REST_API' },
      { id: 'ASYNCHRONOUS_EVENT_CONTRACT' },
    ],
    standards,
    verifiedInterfaces: [
      {
        id: 'IF-T1',
        surface: 'EXTERNAL_REST_API',
        implementationStatus: 'IMPLEMENTED',
        ownerModuleId: 'mod.shared',
        sourceFile: 'src/shared/api.ts',
        exportedSymbols: ['ApiErrorCode', 'ApiResponse'],
        interactionIds: ['IX-T1'],
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'IF-T2',
        surface: 'INTERNAL_APPLICATION_INTERFACE',
        implementationStatus: 'IMPLEMENTED',
        ownerModuleId: 'mod.core',
        sourceFile: 'server/modules/core-distribution/index.ts',
        exportedSymbols: ['PrincipalResolver'],
        interactionIds: ['IX-T1', 'IX-T2'],
        linkedExceptions: ['AE-01'],
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });
}

function mutateStandards(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/internal-api-standards.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.07 Internal API Design Standards', () => {
  it('validates the real DISTROVA repository internal API standards with 10 rules, 3 surfaces, 22 interfaces, and 8/8 AE-* links', () => {
    const res = runScript(VERIFY_INTERNAL_APIS, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.standardsVersion, 'f1.07.v1');
    assert.equal(json.stats.standardCount, 10);
    assert.equal(json.stats.surfaceCount, 3);
    assert.equal(json.stats.interfaceCount, 22);
    assert.equal(json.stats.coveredExceptionCount, 8);
    assert.equal(json.stats.unresolvedGapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.internalApisValidated, true);
    assert.equal(json.stats.internalApiInterfaceCount, 22);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.internalApiWarnings) && json.internalApiWarnings.length >= 1);
  });

  it('preserves all 7 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.internalApisValidated, true);
      assert.equal(cleanJson.stats.internalApiInterfaceCount, 2);

      mutateStandards(dir, (doc) => {
        (doc.verifiedInterfaces as Array<Record<string, unknown>>)[0].ownerHandle = '@claude';
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'INTERNAL_API'));
    });
  });

  it('rejects invalid surface/status enums and missing required IAS-* standard', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateStandards(dir, (doc) => {
        (doc.standards as Array<Record<string, unknown>>).pop();
        const ifaces = doc.verifiedInterfaces as Array<Record<string, unknown>>;
        ifaces[0].surface = 'GRAPHQL_MAGIC';
        ifaces[0].implementationStatus = 'PRODUCTION_READY';
      });
      const res = runScript(VERIFY_INTERNAL_APIS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing required standard "IAS-10"')));
      assert.ok(json.errors.some((e: string) => e.includes('invalid surface')));
      assert.ok(json.errors.some((e: string) => e.includes('invalid implementationStatus')));
    });
  });

  it('rejects unknown ownerModuleId, unknown interactionId, and misattributed sourceFile ownership', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateStandards(dir, (doc) => {
        const ifaces = doc.verifiedInterfaces as Array<Record<string, unknown>>;
        ifaces[0].ownerModuleId = 'mod.unknown';
        ifaces[0].interactionIds = ['IX-999'];
        ifaces[1].ownerModuleId = 'mod.opintel';
      });
      const res = runScript(VERIFY_INTERNAL_APIS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unknown ownerModuleId')));
      assert.ok(json.errors.some((e: string) => e.includes('unknown F1.06 interactionId')));
      assert.ok(json.errors.some((e: string) => e.includes('is not owned by module "mod.opintel"')));
    });
  });

  it('rejects fabricated AI owner handles, missing sourceFile, and missing exportedSymbol', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateStandards(dir, (doc) => {
        const ifaces = doc.verifiedInterfaces as Array<Record<string, unknown>>;
        ifaces[0].ownerHandle = '@copilot';
        ifaces[0].exportedSymbols = ['NonExistentDto'];
        ifaces[1].sourceFile = 'server/modules/core-distribution/missing.ts';
      });
      const res = runScript(VERIFY_INTERNAL_APIS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
      assert.ok(json.errors.some((e: string) => e.includes('exported symbol "NonExistentDto" not found')));
      assert.ok(json.errors.some((e: string) => e.includes('sourceFile missing on disk')));
    });
  });

  it('rejects uncovered F1.03 AE-* exception and weakened core REST/error envelope contract', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateStandards(dir, (doc) => {
        const ifaces = doc.verifiedInterfaces as Array<Record<string, unknown>>;
        delete ifaces[1].linkedExceptions;
      });
      writeText(path.join(dir, 'server/middleware/errorHandler.ts'), 'export const apiNotFoundHandler = () => undefined;\n');
      const res = runScript(VERIFY_INTERNAL_APIS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('AE-01') && e.includes('not linked')));
      assert.ok(json.errors.some((e: string) => e.includes('globalErrorHandler')));
    });
  });
});
