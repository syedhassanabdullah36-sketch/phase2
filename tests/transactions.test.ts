import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_TRANSACTIONS = path.join(ROOT, 'scripts/verify-transactions.mjs');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f112-'));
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
  writeText(path.join(dir, 'server/db/unitOfWork.ts'), 'export class TransactionalUnitOfWork {}\nexport class UnavailablePostgresDriverAdapter {}\n');
  writeText(path.join(dir, 'server/events/eventBus.ts'), 'export class DomainEventBus {}\n');
  writeText(
    path.join(dir, 'server/modules/core-distribution/inventory/repository.ts'),
    'export interface LedgerCommitBundle {}\nexport interface LedgerLockKey {}\n',
  );
  writeText(path.join(dir, 'server/modules/core-distribution/inventory/projectionService.ts'), 'export class StockBalanceProjectionService {}\n');
  writeText(path.join(dir, 'server/sales/invoiceGovernance.ts'), 'export const CREDIT_NOTE_TERMINAL_STATES = [];\n');
  writeText(path.join(dir, 'src/shared/constants.ts'), 'export const QUANTITY_SCALE = 1000;\n');
  writeText(path.join(dir, 'src/shared/money.ts'), 'export type PaisaAmount = bigint;\n');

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
      {
        id: 'mod.core-distribution.inventory',
        name: 'Inventory',
        paths: ['server/modules/core-distribution/inventory'],
        implementationStatus: 'IMPLEMENTED_IN_MEMORY',
        ownerRole: 'Test',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Test',
        authoritativeData: [
          { key: 'stock_ledger_posting_and_reversal', authorityLevel: 'AUTHORITATIVE_IN_MEMORY' },
        ],
        publicInterfaces: [],
        permittedDependencies: [],
        sharedContractOwnership: [],
        exclusions: [],
      },
      {
        id: 'mod.server.db',
        name: 'DB',
        paths: ['server/db'],
        implementationStatus: 'INFRASTRUCTURE_SKELETON',
        ownerRole: 'Test',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        responsibility: 'Test',
        authoritativeData: [],
        publicInterfaces: [],
        permittedDependencies: [],
        sharedContractOwnership: [],
        exclusions: [],
      },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose interface.',
      consumerResponsibility: 'Use interface.',
      crossModuleDataAccess: 'None.',
      dependencyDirection: 'DB -> Inventory (type-only).',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'CONTROLLED_INTERFACE_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.server.db',
        providerModuleId: 'mod.core-distribution.inventory',
        interfaceOrChannel: 'type LedgerLockKey',
        crossModuleDataAccess: 'TYPE_ONLY_ZERO_RUNTIME_COUPLING',
        failureBoundary: 'Non-operational.',
        timeoutBoundary: 'N/A.',
        evidenceFile: 'server/db/unitOfWork.ts',
        evidenceNote: 'Type-only.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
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
    deliverySemantics: { exactlyOnceClaimAllowed: false },
    patternsAndRuntimeStatus: {
      inMemoryEventBus: { implementationStatus: 'IMPLEMENTED_IN_MEMORY', evidenceFile: 'server/events/eventBus.ts', evidenceToken: 'DomainEventBus' },
      transactionalOutbox: { implementationStatus: 'NOT_IMPLEMENTED' },
      consumerInboxDedupe: { implementationStatus: 'NOT_IMPLEMENTED' },
      deadLetterAndPoisonMessageIsolation: { implementationStatus: 'NOT_IMPLEMENTED' },
      replayAndRecoveryPipeline: { implementationStatus: 'NOT_IMPLEMENTED' },
    },
    securityAndTenantIsolation: { mandatoryContextFields: ['tenantId'] },
    verifiedEvents: [],
    proposedEvents: [],
    unresolvedGaps: [],
  });

  writeJson(path.join(dir, 'docs/transaction-consistency-standards.json'), {
    standardsVersion: 'test.f1.12.v1',
    transactionOwnership: {
      singleModuleBoundaries: [
        {
          id: 'TX-BOUND-T1',
          ownerModuleId: 'mod.core-distribution.inventory',
          boundaryName: 'Stock Ledger',
          consistencyModel: 'STRONG_WITHIN_TRANSACTION',
          implementationStatus: 'IMPLEMENTED_IN_MEMORY',
          authoritativeDataKeys: ['stock_ledger_posting_and_reversal'],
          evidenceFile: 'server/modules/core-distribution/inventory/repository.ts',
          evidenceToken: 'LedgerCommitBundle',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        },
      ],
      permittedCrossModuleCoordination: [
        {
          id: 'COORD-T1',
          pattern: 'TYPE_ONLY_LOCK_REUSE',
          sourceModuleId: 'mod.server.db',
          targetModuleId: 'mod.core-distribution.inventory',
          interactionId: 'IX-T1',
          evidenceFile: 'server/db/unitOfWork.ts',
          evidenceToken: 'TransactionalUnitOfWork',
        },
      ],
      prohibitedAssumptions: {
        distributedTwoPhaseCommitAllowed: false,
        crossModuleAcidClaimAllowed: false,
        crossRepositoryAtomicClaimAllowed: false,
        realPostgresVerified: false,
      },
    },
    consistencyModels: [
      { id: 'STRONG_WITHIN_TRANSACTION' },
      { id: 'EVENTUAL_ASYNC_BOUNDARY' },
      { id: 'READ_MODEL_PROJECTION' },
    ],
    transactionRules: [
      { id: 'TC-01' },
      { id: 'TC-02' },
      { id: 'TC-03' },
      { id: 'TC-04' },
      { id: 'TC-05' },
      { id: 'TC-06' },
    ],
    financialAndInventoryIntegrity: [
      { id: 'FI-01', evidenceFile: 'server/modules/core-distribution/inventory/repository.ts', evidenceToken: 'LedgerCommitBundle' },
      { id: 'FI-02', evidenceFile: 'server/sales/invoiceGovernance.ts', evidenceToken: 'CREDIT_NOTE_TERMINAL_STATES' },
      { id: 'FI-03', evidenceFile: 'src/shared/constants.ts', evidenceToken: 'QUANTITY_SCALE' },
      { id: 'FI-04', evidenceFile: 'src/shared/money.ts', evidenceToken: 'PaisaAmount' },
      { id: 'FI-05', evidenceFile: 'server/modules/core-distribution/inventory/projectionService.ts', evidenceToken: 'StockBalanceProjectionService' },
    ],
    outboxInboxAndRuntimeStatus: {
      inMemoryEventBus: { implementationStatus: 'IMPLEMENTED_IN_MEMORY', evidenceFile: 'server/events/eventBus.ts', evidenceToken: 'DomainEventBus' },
      unitOfWorkSkeleton: { implementationStatus: 'IMPLEMENTED_CONTRACT_ONLY', evidenceFile: 'server/db/unitOfWork.ts', evidenceToken: 'UnavailablePostgresDriverAdapter' },
      transactionalOutbox: { implementationStatus: 'NOT_IMPLEMENTED' },
      consumerInboxDedupe: { implementationStatus: 'NOT_IMPLEMENTED' },
      livePostgresAcid: { implementationStatus: 'NOT_IMPLEMENTED' },
      durableIdempotencyStore: { implementationStatus: 'NOT_IMPLEMENTED' },
      invoiceAndFinancialPostingPersistence: { implementationStatus: 'NOT_IMPLEMENTED' },
      liveTaxDeterminationEngine: { implementationStatus: 'NOT_IMPLEMENTED' },
    },
    dataOwnershipMatrix: [
      {
        dataKey: 'stock_ledger_posting_and_reversal',
        ownerModuleId: 'mod.core-distribution.inventory',
        authorityLevel: 'AUTHORITATIVE_IN_MEMORY',
        consistencyModel: 'STRONG_WITHIN_TRANSACTION',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });
}

function mutateTx(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/transaction-consistency-standards.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.12 Cross-Module Transaction & Data Consistency Rules', () => {
  it('validates the real DISTROVA repository transaction & consistency standards cleanly', () => {
    const res = runScript(VERIFY_TRANSACTIONS, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.standardsVersion, 'f1.12.v1');
    assert.equal(json.stats.boundaryCount, 6);
    assert.equal(json.stats.coordinationCount, 3);
    assert.equal(json.stats.consistencyModelCount, 3);
    assert.equal(json.stats.transactionRuleCount, 6);
    assert.equal(json.stats.financialIntegrityRuleCount, 5);
    assert.equal(json.stats.dataOwnershipCount, 12);
    assert.equal(json.stats.gapCount, 8);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.transactionsValidated, true);
    assert.equal(json.stats.transactionBoundaryCount, 6);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.transactionWarnings) && json.transactionWarnings.length >= 1);
  });

  it('preserves all 12 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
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
    assert.equal(pkg.scripts['verify:transactions'], 'node scripts/verify-transactions.mjs');

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through verify-architecture.mjs on unsafe ACID/PG claims', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_TRANSACTIONS, ['--root', dir, '--json']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.ok, true);
      assert.equal(cleanJson.stats.dataOwnershipCount, 1);

      mutateTx(dir, (doc) => {
        const prohibited = (doc.transactionOwnership as Record<string, Record<string, unknown>>).prohibitedAssumptions;
        prohibited.crossModuleAcidClaimAllowed = true;
        prohibited.realPostgresVerified = true;
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'TRANSACTION'));
    });
  });

  it('rejects fabricated outbox, inbox, PostgreSQL, and tax-engine claims and F1.11 contradictions', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateTx(dir, (doc) => {
        const st = doc.outboxInboxAndRuntimeStatus as Record<string, Record<string, unknown>>;
        st.transactionalOutbox = { implementationStatus: 'IMPLEMENTED' };
        st.consumerInboxDedupe = { implementationStatus: 'IMPLEMENTED_IN_MEMORY', evidenceFile: 'server/missingInbox.ts' };
        st.livePostgresAcid = { implementationStatus: 'IMPLEMENTED' };
        st.liveTaxDeterminationEngine = { implementationStatus: 'IMPLEMENTED' };
      });
      const res = runScript(VERIFY_TRANSACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('transactionalOutbox') && e.includes('missing evidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('transactionalOutbox') && e.includes('contradicts F1.11')));
      assert.ok(json.errors.some((e: string) => e.includes('consumerInboxDedupe') && e.includes('missing on disk')));
      assert.ok(json.errors.some((e: string) => e.includes('livePostgresAcid') && e.includes('missing evidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('liveTaxDeterminationEngine') && e.includes('missing evidenceFile')));
    });
  });

  it('rejects mismatched F1.04 data ownership, missing authoritativeData keys, unknown modules, and AI handles', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateTx(dir, (doc) => {
        const ownership = doc.transactionOwnership as Record<string, Array<Record<string, unknown>>>;
        ownership.singleModuleBoundaries[0].ownerModuleId = 'mod.does.not.exist';
        ownership.singleModuleBoundaries[0].ownerHandle = '@gemini';
        doc.dataOwnershipMatrix = [
          {
            dataKey: 'unregistered_phantom_key',
            ownerModuleId: 'mod.server.db',
            authorityLevel: 'AUTHORITATIVE_IN_MEMORY',
            consistencyModel: 'STRONG_WITHIN_TRANSACTION',
            ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
          },
        ];
      });
      const res = runScript(VERIFY_TRANSACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('unknown F1.04 ownerModuleId')));
      assert.ok(json.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
      assert.ok(json.errors.some((e: string) => e.includes('unregistered_phantom_key')));
      assert.ok(json.errors.some((e: string) => e.includes('stock_ledger_posting_and_reversal') && e.includes('missing from dataOwnershipMatrix')));
    });
  });

  it('rejects missing consistency model, missing TC/FI rules, and distributed 2PC permission', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateTx(dir, (doc) => {
        (doc.consistencyModels as Array<Record<string, unknown>>).pop();
        doc.transactionRules = (doc.transactionRules as Array<Record<string, unknown>>).filter((r) => r.id !== 'TC-04');
        doc.financialAndInventoryIntegrity = (doc.financialAndInventoryIntegrity as Array<Record<string, unknown>>).filter((r) => r.id !== 'FI-04');
        (doc.transactionOwnership as Record<string, Record<string, unknown>>).prohibitedAssumptions.distributedTwoPhaseCommitAllowed = true;
      });
      const res = runScript(VERIFY_TRANSACTIONS, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing consistencyModel "READ_MODEL_PROJECTION"')));
      assert.ok(json.errors.some((e: string) => e.includes('missing transactionRule "TC-04"')));
      assert.ok(json.errors.some((e: string) => e.includes('missing financialAndInventoryIntegrity rule "FI-04"')));
      assert.ok(json.errors.some((e: string) => e.includes('distributedTwoPhaseCommitAllowed must be false')));
    });
  });
});
