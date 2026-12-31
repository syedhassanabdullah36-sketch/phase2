import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_EVENTS = path.join(ROOT, 'scripts/verify-async-events.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f111-'));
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
    path.join(dir, 'src/shared/events.ts'),
    [
      'export interface DomainEventEnvelope {',
      '  readonly eventId: string;',
      '  readonly eventType: string;',
      '  readonly schemaVersion: number;',
      '  readonly sourceDomain: string;',
      '  readonly tenantId: string;',
      '  readonly actorId: string;',
      '  readonly occurredAt: string;',
      '  readonly correlationId: string;',
      '  readonly causationId?: string;',
      '  readonly idempotencyKey: string;',
      '  readonly payload: unknown;',
      '}',
    ].join('\n') + '\n',
  );
  writeText(
    path.join(dir, 'server/events/eventBus.ts'),
    'const MAX_SEEN_KEYS = 5000;\nexport class DomainEventBus { private readonly seenIdempotencyKeys = new Set<string>(); }\nexport const domainEventBus = new DomainEventBus();\n',
  );
  writeText(
    path.join(dir, 'server/modules/core-distribution/catalogue/service.ts'),
    'export async function emit(eventBus: { publish: (e: unknown) => Promise<void> }, e: unknown) { await eventBus.publish(e); }\n',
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
      { id: 'mod.core-distribution.catalogue', name: 'Catalogue', paths: ['server/modules/core-distribution/catalogue'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.server.events'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.server.events', name: 'Events', paths: ['server/events'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.shared', name: 'Shared', paths: ['src/shared'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose bus.',
      consumerResponsibility: 'Publish envelopes.',
      crossModuleDataAccess: 'None.',
      dependencyDirection: 'Catalogue -> Events.',
      failureAndTimeoutBoundaries: 'In-memory.',
      circularDependencyPrevention: 'Zero cycles.',
    },
    interactions: [
      {
        id: 'IX-EV1',
        classification: 'EVENT_BASED_INTERACTION',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.core-distribution.catalogue',
        providerModuleId: 'mod.server.events',
        interfaceOrChannel: 'domainEventBus.publish',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'In-memory.',
        timeoutBoundary: 'Sequential.',
        evidenceFile: 'server/modules/core-distribution/catalogue/service.ts',
        evidenceNote: 'Publish.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });

  writeJson(path.join(dir, 'docs/api-contract-governance.json'), {
    governanceVersion: 'test.f1.08.v1',
    profiles: [
      { id: 'INTERNAL_APPLICATION_INTERFACE' },
      { id: 'EXTERNAL_REST_API' },
      { id: 'ASYNCHRONOUS_EVENT_CONTRACT' },
    ],
    schemaRules: Array.from({ length: 10 }, (_, idx) => ({ id: `CG-${String(idx + 1).padStart(2, '0')}` })),
    evolutionRules: {
      NON_BREAKING: ['Add optional field.'],
      CONDITIONALLY_BREAKING: ['Expand enum.'],
      BREAKING: ['Remove field.'],
      unknownFields: 'Tolerant.',
      deprecatedFields: 'Retain.',
      enumExpansion: 'Conditional.',
    },
    contractRegistry: [
      {
        id: 'SC-EV1',
        schemaName: 'DomainEventEnvelope',
        surface: 'ASYNCHRONOUS_EVENT_CONTRACT',
        implementationStatus: 'IMPLEMENTED',
        schemaFormat: 'TYPESCRIPT_STATIC_CONTRACT',
        runtimeValidator: 'MANUAL_BOUNDARY_VALIDATION',
        ownerModuleId: 'mod.shared',
        consumerModuleIds: ['mod.server.events'],
        interactionIds: ['IX-EV1'],
        sourceFile: 'src/shared/events.ts',
        exportedSymbols: ['DomainEventEnvelope'],
        evolutionPolicy: 'SCHEMA_VERSION_INTEGER',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });

  writeJson(path.join(dir, 'docs/async-events-standards.json'), {
    standardsVersion: 'test.f1.11.v1',
    eventClassifications: [
      { id: 'DOMAIN_EVENT' },
      { id: 'INTEGRATION_EVENT' },
      { id: 'INTERNAL_ASYNC_COMMAND' },
      { id: 'NOTIFICATION' },
    ],
    envelopeRequirements: {
      requiredFields: ['eventId', 'eventType', 'schemaVersion', 'sourceDomain', 'tenantId', 'actorId', 'occurredAt', 'correlationId', 'idempotencyKey', 'payload'],
      optionalFields: ['causationId'],
    },
    deliverySemantics: {
      exactlyOnceClaimAllowed: false,
    },
    patternsAndRuntimeStatus: {
      inMemoryEventBus: {
        implementationStatus: 'IMPLEMENTED_IN_MEMORY',
        evidenceFile: 'server/events/eventBus.ts',
        evidenceToken: 'DomainEventBus',
      },
      transactionalOutbox: { implementationStatus: 'NOT_IMPLEMENTED' },
      consumerInboxDedupe: { implementationStatus: 'NOT_IMPLEMENTED' },
      deadLetterAndPoisonMessageIsolation: { implementationStatus: 'NOT_IMPLEMENTED' },
      replayAndRecoveryPipeline: { implementationStatus: 'NOT_IMPLEMENTED' },
    },
    securityAndTenantIsolation: {
      mandatoryContextFields: ['tenantId', 'actorId', 'correlationId'],
    },
    verifiedEvents: [
      {
        id: 'EV-T1',
        classification: 'DOMAIN_EVENT',
        emitterName: 'TestService',
        ownerModuleId: 'mod.core-distribution.catalogue',
        interactionIds: ['IX-EV1'],
        schemaId: 'SC-EV1',
        publishStatus: 'IMPLEMENTED_IN_MEMORY',
        subscriberCount: 0,
        consumerModuleIds: [],
        evidenceFile: 'server/modules/core-distribution/catalogue/service.ts',
        evidenceToken: 'eventBus.publish',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    proposedEvents: [],
    unresolvedGaps: [],
  });
}

function mutateEvents(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/async-events-standards.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.11 Asynchronous Events & Messaging Standards', () => {
  it('validates the real DISTROVA repository event governance with 4 classes, 6 emitters, and 2/2 F1.06 event interactions', () => {
    const res = runScript(VERIFY_EVENTS, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.standardsVersion, 'f1.11.v1');
    assert.equal(json.stats.classificationCount, 4);
    assert.equal(json.stats.verifiedEventCount, 6);
    assert.equal(json.stats.proposedEventCount, 0);
    assert.equal(json.stats.coveredEventInteractionCount, 2);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.asyncEventsValidated, true);
    assert.equal(json.stats.verifiedEventCount, 6);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.asyncEventWarnings) && json.asyncEventWarnings.length >= 1);
  });

  it('preserves all 11 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.asyncEventsValidated, true);
      assert.equal(cleanJson.stats.verifiedEventCount, 1);

      mutateEvents(dir, (doc) => {
        (doc.deliverySemantics as Record<string, unknown>).exactlyOnceClaimAllowed = true;
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'ASYNC_EVENT'));
    });
  });

  it('rejects fabricated outbox, inbox, DLQ, and replay implementation claims without disk evidence', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateEvents(dir, (doc) => {
        const pat = doc.patternsAndRuntimeStatus as Record<string, Record<string, unknown>>;
        pat.transactionalOutbox = { implementationStatus: 'IMPLEMENTED' };
        pat.consumerInboxDedupe = { implementationStatus: 'IMPLEMENTED_IN_MEMORY', evidenceFile: 'server/missingInbox.ts' };
        pat.deadLetterAndPoisonMessageIsolation = { implementationStatus: 'IMPLEMENTED' };
        pat.replayAndRecoveryPipeline = { implementationStatus: 'IMPLEMENTED' };
      });
      const res = runScript(VERIFY_EVENTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('transactionalOutbox') && e.includes('without evidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('consumerInboxDedupe') && e.includes('missing on disk')));
      assert.ok(json.errors.some((e: string) => e.includes('deadLetterAndPoisonMessageIsolation') && e.includes('without evidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('replayAndRecoveryPipeline') && e.includes('without evidenceFile')));
    });
  });

  it('rejects false subscriberCount claims, fabricated AI handles, and uncovered F1.06 event interactions', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateEvents(dir, (doc) => {
        const list = doc.verifiedEvents as Array<Record<string, unknown>>;
        list[0].subscriberCount = 2;
        list[0].ownerHandle = '@claude';
        list[0].interactionIds = [];
      });
      const res = runScript(VERIFY_EVENTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('claims subscriberCount=2')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
      assert.ok(json.errors.some((e: string) => e.includes('IX-EV1') && e.includes('not covered')));
    });
  });

  it('rejects missing classification, missing tenantId security requirement, and weakened envelope fields', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateEvents(dir, (doc) => {
        (doc.eventClassifications as Array<Record<string, unknown>>).pop();
        (doc.securityAndTenantIsolation as Record<string, unknown>).mandatoryContextFields = ['actorId'];
      });
      writeText(path.join(dir, 'src/shared/events.ts'), 'export interface DomainEventEnvelope { readonly eventId: string; }\n');
      const res = runScript(VERIFY_EVENTS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing eventClassification "NOTIFICATION"')));
      assert.ok(json.errors.some((e: string) => e.includes('must include "tenantId"')));
      assert.ok(json.errors.some((e: string) => e.includes('DomainEventEnvelope field "idempotencyKey" missing')));
    });
  });
});
