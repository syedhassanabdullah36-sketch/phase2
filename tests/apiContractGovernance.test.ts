import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_CONTRACTS = path.join(ROOT, 'scripts/verify-api-contracts.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f108-'));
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
    path.join(dir, 'src/shared/events.ts'),
    [
      'export interface DomainEventEnvelope {',
      '  readonly schemaVersion: number;',
      '  readonly tenantId: string;',
      '  readonly correlationId: string;',
      '  readonly idempotencyKey: string;',
      '}',
    ].join('\n') + '\n',
  );
  writeText(
    path.join(dir, 'src/services/client.ts'),
    'import type { ApiResponse } from "../shared/api"; export type R = ApiResponse<string>;\n',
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
      { id: 'mod.services', name: 'Services', paths: ['src/services'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.shared'], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose typed interfaces.',
      consumerResponsibility: 'Handle errors explicitly.',
      crossModuleDataAccess: 'No direct cross-module mutation.',
      dependencyDirection: 'Services -> Shared.',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero runtime cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.services',
        providerModuleId: 'mod.shared',
        interfaceOrChannel: 'API envelopes',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'Pure types.',
        timeoutBoundary: 'N/A',
        evidenceFile: 'src/shared/api.ts',
        evidenceNote: 'Services import shared API.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });

  const schemaRules = Array.from({ length: 10 }, (_, idx) => ({
    id: `CG-${String(idx + 1).padStart(2, '0')}`,
    title: `Rule ${idx + 1}`,
    requirement: 'Test requirement.',
    enforcement: 'AUTOMATED',
  }));

  writeJson(path.join(dir, 'docs/api-contract-governance.json'), {
    governanceVersion: 'test.f1.08.v1',
    profiles: [
      { id: 'INTERNAL_APPLICATION_INTERFACE' },
      { id: 'EXTERNAL_REST_API' },
      { id: 'ASYNCHRONOUS_EVENT_CONTRACT' },
    ],
    schemaRules,
    evolutionRules: {
      NON_BREAKING: ['Add optional response field.'],
      CONDITIONALLY_BREAKING: ['Expand enum.'],
      BREAKING: ['Remove field.'],
      unknownFields: 'Reject unknown command fields.',
      deprecatedFields: 'Retain until consumers migrate.',
      enumExpansion: 'CONDITIONALLY_BREAKING.',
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
        consumerModuleIds: ['mod.services'],
        interactionIds: ['IX-T1'],
        sourceFile: 'src/shared/api.ts',
        exportedSymbols: ['ApiErrorCode', 'ApiResponse'],
        evolutionPolicy: 'ADDITIVE_ONLY',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'SC-T2',
        schemaName: 'DomainEventEnvelope',
        surface: 'ASYNCHRONOUS_EVENT_CONTRACT',
        implementationStatus: 'IMPLEMENTED',
        schemaFormat: 'TYPESCRIPT_STATIC_CONTRACT',
        runtimeValidator: 'MANUAL_BOUNDARY_VALIDATION',
        ownerModuleId: 'mod.shared',
        consumerModuleIds: ['mod.services'],
        interactionIds: ['IX-T1'],
        sourceFile: 'src/shared/events.ts',
        exportedSymbols: ['DomainEventEnvelope'],
        evolutionPolicy: 'SCHEMA_VERSION_INTEGER',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });
}

function mutateGovernance(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/api-contract-governance.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.08 API Contract & Schema Governance', () => {
  it('validates the real DISTROVA contract registry with 3 profiles, 10 rules, and 20 verified schemas', () => {
    const res = runScript(VERIFY_CONTRACTS, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.governanceVersion, 'f1.08.v1');
    assert.equal(json.stats.profileCount, 3);
    assert.equal(json.stats.ruleCount, 10);
    assert.equal(json.stats.schemaCount, 20);
    assert.equal(json.stats.surfaceCounts.EXTERNAL_REST_API, 5);
    assert.equal(json.stats.surfaceCounts.INTERNAL_APPLICATION_INTERFACE, 10);
    assert.equal(json.stats.surfaceCounts.ASYNCHRONOUS_EVENT_CONTRACT, 5);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.contractsValidated, true);
    assert.equal(json.stats.contractSchemaCount, 20);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.contractWarnings) && json.contractWarnings.length >= 1);
  });

  it('preserves all 8 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.contractsValidated, true);
      assert.equal(cleanJson.stats.contractSchemaCount, 2);

      mutateGovernance(dir, (doc) => {
        (doc.contractRegistry as Array<Record<string, unknown>>)[0].ownerHandle = '@gemini';
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'API_CONTRACT'));
    });
  });

  it('rejects duplicate schema definitions and unsupported OPENAPI_3 declarations without artifacts', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateGovernance(dir, (doc) => {
        const list = doc.contractRegistry as Array<Record<string, unknown>>;
        list.push({ ...list[0], id: 'SC-DUP' });
        list[1].schemaFormat = 'OPENAPI_3';
      });
      const res = runScript(VERIFY_CONTRACTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('duplicate schema definition')));
      assert.ok(json.errors.some((e: string) => e.includes('claims "OPENAPI_3" without an artifactPath')));
    });
  });

  it('rejects missing CG-* rule, missing profile, and missing evolution policy keys', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateGovernance(dir, (doc) => {
        (doc.profiles as Array<Record<string, unknown>>).pop();
        (doc.schemaRules as Array<Record<string, unknown>>).pop();
        delete (doc.evolutionRules as Record<string, unknown>).enumExpansion;
      });
      const res = runScript(VERIFY_CONTRACTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing governance profile')));
      assert.ok(json.errors.some((e: string) => e.includes('missing required schemaRule "CG-10"')));
      assert.ok(json.errors.some((e: string) => e.includes('evolutionRules missing non-empty "enumExpansion"')));
    });
  });

  it('rejects unknown owner/consumer/interaction refs and owner path mismatch', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateGovernance(dir, (doc) => {
        const list = doc.contractRegistry as Array<Record<string, unknown>>;
        list[0].ownerModuleId = 'mod.services';
        list[0].consumerModuleIds = ['mod.ghost'];
        list[0].interactionIds = ['IX-404'];
      });
      const res = runScript(VERIFY_CONTRACTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('is not owned by module "mod.services"')));
      assert.ok(json.errors.some((e: string) => e.includes('unknown consumerModuleId')));
      assert.ok(json.errors.some((e: string) => e.includes('unknown F1.06 interactionId')));
    });
  });

  it('rejects missing exported symbol, fabricated AI handle, and weakened REST/event envelopes', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateGovernance(dir, (doc) => {
        const list = doc.contractRegistry as Array<Record<string, unknown>>;
        list[0].exportedSymbols = ['PhantomSchema'];
        list[0].ownerHandle = '@copilot';
      });
      writeText(path.join(dir, 'src/shared/events.ts'), 'export interface DomainEventEnvelope { readonly tenantId: string; }\n');
      const res = runScript(VERIFY_CONTRACTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('exported symbol "PhantomSchema" not found')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
      assert.ok(json.errors.some((e: string) => e.includes('Required event envelope field "idempotencyKey" missing')));
    });
  });
});
