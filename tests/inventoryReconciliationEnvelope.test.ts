import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  IntegrationSourceDomain,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  buildCanonicalDistrovaDependencyGraph,
  validateAndAnalyzeDependencyGraph,
} from '../src/shared/domainDependencyGraph.ts';
import {
  CLASSIFICATION_PRECEDENCE,
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  ReconciliationEnvelopeFindingCode,
  evaluateInventoryReconciliationEnvelope,
  serializeReconciliationEnvelopeDeterministically,
  type InventoryReconciliationValidationOptions,
  type RawInventoryReconciliationEnvelope,
} from '../src/shared/inventoryReconciliationEnvelope.ts';
import { MAX_COST_PAISA } from '../src/shared/costEvidenceContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_ID = 'tenant-alpha' as TenantId;
const WH_ID = 'wh-main-01' as WarehouseId;
const REF_TIME = '2026-12-23T12:00:00.000Z';
const OBSERVED_TIME = '2026-12-23T11:30:00.000Z';

function makeOptions(
  overrides: Partial<InventoryReconciliationValidationOptions> = {},
): InventoryReconciliationValidationOptions {
  const tenantContext: TenantContext = {
    tenantId: TENANT_ID,
    source: 'auth_token',
    isolationMode: 'strict_row_scoped',
  };
  const warehouseAccessGrant: WarehouseAccessGrant = {
    status: 'explicit_allowlist',
    tenantId: TENANT_ID,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: [WH_ID],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
  return {
    tenantContext,
    warehouseAccessGrant,
    referenceTime: REF_TIME,
    maxAgeMs: 3_600_000,
    requireAllThreeDomains: true,
    requireExplicitWarehouseScope: true,
    ...overrides,
  };
}

function makeConsistentEnvelope(): RawInventoryReconciliationEnvelope {
  return {
    envelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    envelopeId: 'ire-0001',
    tenantId: TENANT_ID,
    warehouseId: WH_ID,
    productId: 'prod-001',
    batchId: 'batch-2026-a',
    unitId: 'unit-pcs',
    distributionEvidence: {
      provenance: {
        sourceRefId: 'p37-ref-001',
        schemaVersion: 'p3.7.12.v1',
        snapshotId: 'snap-p37-001',
        observedAt: OBSERVED_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      warehouseId: WH_ID,
      productId: 'prod-001',
      batchId: 'batch-2026-a',
      unitId: 'unit-pcs',
      reportStatus: 'reconciled_advisory',
      conservationVerified: true,
      nonSellableExcludedFromAvailable: true,
      custodyLocationState: 'CONSISTENT',
      custodyTotalQtyScaled: '100000',
      unresolvedDiscrepancyCount: 0,
      reportFingerprint: 'abc123def456',
    },
    intelligenceEvidence: {
      provenance: {
        sourceRefId: 'p38-ref-001',
        schemaVersion: 'p3.8.2.v1',
        snapshotId: 'snap-p38-001',
        observedAt: OBSERVED_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      productId: 'prod-001',
      warehouseId: WH_ID,
      batchId: 'batch-2026-a',
      unitId: 'unit-pcs',
      availableQtyScaled: '80000',
      reservedQtyScaled: '20000',
      isBatchTracked: true,
      qualityStatus: 'verified',
      isComplete: true,
      freshnessStatus: 'FRESH',
      declaredLocationId: 'bin-a1',
    },
    valuationEvidence: {
      provenance: {
        sourceRefId: 'p39-ref-001',
        schemaVersion: 'p3.9.8.v1',
        snapshotId: 'snap-p39-001',
        observedAt: OBSERVED_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      productId: 'prod-001',
      warehouseId: WH_ID,
      batchId: 'batch-2026-a',
      unitId: 'unit-pcs',
      currency: 'PKR',
      costingMethod: 'FIFO_FINANCIAL',
      coverageStatus: 'FULL',
      valuedQtyScaled: '100000',
      unvaluedQtyScaled: '0',
      physicalQtyScaled: '100000',
      totalValuedPaisa: '9007199254740993125', // > Number.MAX_SAFE_INTEGER
      zeroCostAssignedToUnvaluedStock: false,
      treatedAsPhysicalFefo: false,
      fefoDivergenceCount: 1,
    },
  };
}

function hasFinding(
  findings: readonly { code: ReconciliationEnvelopeFindingCode }[],
  code: ReconciliationEnvelopeFindingCode,
): boolean {
  return findings.some((f) => f.code === code);
}

test('P3.10.4-1: Fully compatible evidence yields CONSISTENT, preserves BigInt & sources, deep-freezes, and is deterministic', () => {
  const input = makeConsistentEnvelope();
  const r1 = evaluateInventoryReconciliationEnvelope(input, makeOptions());
  const r2 = evaluateInventoryReconciliationEnvelope(input, makeOptions());

  assert.equal(r1.ok, true);
  assert.equal(r1.classification, 'CONSISTENT');
  assert.equal(r1.envelopeVersion, INVENTORY_RECONCILIATION_ENVELOPE_VERSION);
  assert.equal(r1.preservedSources.valuation?.totalValuedPaisa, '9007199254740993125');
  assert.equal(r1.nonClaims.isPersisted, false);
  assert.equal(r1.nonClaims.replacesP37Reconciliation, false);
  assert.equal(r1.nonClaims.replacesP38Intelligence, false);
  assert.equal(r1.nonClaims.replacesP39Valuation, false);
  assert.equal(r1.nonClaims.performsAutomaticRepair, false);
  assert.equal(r1.nonClaims.equatesFinancialFifoWithPhysicalFefo, false);
  assert.equal(r1.nonClaims.treatsMissingValuationAsZeroCost, false);
  assert.equal(r1.nonClaims.claimsRealTimeCrossStoreSnapshot, false);
  assert.deepEqual(CLASSIFICATION_PRECEDENCE, [
    'INCONSISTENT',
    'UNVERIFIED',
    'UNSUPPORTED',
    'INCOMPLETE',
    'CONSISTENT',
  ]);
  assert.equal(Object.isFrozen(r1), true);
  assert.equal(Object.isFrozen(r1.preservedSources), true);
  assert.equal(
    serializeReconciliationEnvelopeDeterministically(r1),
    serializeReconciliationEnvelopeDeterministically(r2),
  );
});

test('P3.10.4-2: Detects tenant, warehouse, product, batch, quantity, unit, and custody mismatches', () => {
  const base = makeConsistentEnvelope();

  // Tenant mismatch
  const tRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: { ...base.valuationEvidence!, tenantId: 'tenant-beta' },
    },
    makeOptions(),
  );
  assert.equal(tRes.classification, 'INCONSISTENT');
  assert.equal(hasFinding(tRes.findings, ReconciliationEnvelopeFindingCode.TenantMismatch), true);

  // Warehouse mismatch
  const wRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      intelligenceEvidence: { ...base.intelligenceEvidence!, warehouseId: 'wh-other-02' },
    },
    makeOptions(),
  );
  assert.equal(wRes.classification, 'INCONSISTENT');
  assert.equal(hasFinding(wRes.findings, ReconciliationEnvelopeFindingCode.WarehouseMismatch), true);

  // Product & batch mismatch
  const pbRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      intelligenceEvidence: {
        ...base.intelligenceEvidence!,
        productId: 'prod-999',
        batchId: 'batch-other',
      },
    },
    makeOptions(),
  );
  assert.equal(pbRes.classification, 'INCONSISTENT');
  assert.equal(hasFinding(pbRes.findings, ReconciliationEnvelopeFindingCode.ProductMismatch), true);
  assert.equal(hasFinding(pbRes.findings, ReconciliationEnvelopeFindingCode.BatchMismatch), true);

  // Quantity & unit mismatch
  const quRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        unitId: 'unit-box',
        physicalQtyScaled: '99000',
        valuedQtyScaled: '99000',
      },
    },
    makeOptions(),
  );
  assert.equal(quRes.classification, 'INCONSISTENT');
  assert.equal(hasFinding(quRes.findings, ReconciliationEnvelopeFindingCode.UnitMismatch), true);
  assert.equal(hasFinding(quRes.findings, ReconciliationEnvelopeFindingCode.QuantityMismatch), true);

  // Custody inconsistency
  const cRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      distributionEvidence: {
        ...base.distributionEvidence!,
        reportStatus: 'discrepancies_detected',
        conservationVerified: false,
        custodyLocationState: 'CONFLICTING',
        unresolvedDiscrepancyCount: 2,
      },
    },
    makeOptions(),
  );
  assert.equal(cRes.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(cRes.findings, ReconciliationEnvelopeFindingCode.CustodyInconsistency),
    true,
  );
});

test('P3.10.4-3: Distinguishes missing evidence, partial valuation, explicit unvalued stock, zero-cost coercion, and FIFO/FEFO conflation', () => {
  const base = makeConsistentEnvelope();

  // Missing inventory & valuation evidence -> INCOMPLETE (never CONSISTENT)
  const missRes = evaluateInventoryReconciliationEnvelope(
    { ...base, distributionEvidence: null, valuationEvidence: null },
    makeOptions(),
  );
  assert.equal(missRes.ok, false);
  assert.equal(
    hasFinding(missRes.findings, ReconciliationEnvelopeFindingCode.MissingInventoryEvidence),
    true,
  );
  assert.equal(
    hasFinding(missRes.findings, ReconciliationEnvelopeFindingCode.MissingValuationEvidence),
    true,
  );
  assert.notEqual(missRes.classification, 'CONSISTENT');

  // Partially valued -> INCOMPLETE
  const partialRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        coverageStatus: 'PARTIAL',
        valuedQtyScaled: '60000',
        unvaluedQtyScaled: '40000',
      },
    },
    makeOptions(),
  );
  assert.equal(partialRes.classification, 'INCOMPLETE');
  assert.equal(
    hasFinding(partialRes.findings, ReconciliationEnvelopeFindingCode.PartialValuationCoverage),
    true,
  );

  // Explicit unvalued stock -> INCOMPLETE
  const unvalRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        coverageStatus: 'UNVALUED',
        valuedQtyScaled: '0',
        unvaluedQtyScaled: '100000',
        totalValuedPaisa: null,
      },
    },
    makeOptions(),
  );
  assert.equal(unvalRes.classification, 'INCOMPLETE');
  assert.equal(
    hasFinding(unvalRes.findings, ReconciliationEnvelopeFindingCode.ExplicitUnvaluedStock),
    true,
  );

  // Zero-cost substitution & FIFO/FEFO conflation & monetary overflow -> INCONSISTENT
  const badValRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        zeroCostAssignedToUnvaluedStock: true,
        treatedAsPhysicalFefo: true,
        totalValuedPaisa: (MAX_COST_PAISA + 1n).toString(),
      },
    },
    makeOptions(),
  );
  assert.equal(badValRes.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(
      badValRes.findings,
      ReconciliationEnvelopeFindingCode.MissingValuationCoercedToZero,
    ),
    true,
  );
  assert.equal(
    hasFinding(badValRes.findings, ReconciliationEnvelopeFindingCode.FifoFefoConflationDetected),
    true,
  );
  assert.equal(
    hasFinding(badValRes.findings, ReconciliationEnvelopeFindingCode.MonetaryOverflow),
    true,
  );
});

test('P3.10.4-4: Detects conflicting/unsupported versions, duplicate evidence, stale/incomplete snapshots, and unsupported comparisons', () => {
  const base = makeConsistentEnvelope();

  // Unsupported source version & conflicting duplicate evidence
  const verDupRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        provenance: {
          ...base.valuationEvidence!.provenance,
          schemaVersion: 'p3.9.999.v1',
        },
      },
      duplicateEvidenceEntries: [
        {
          ...base.distributionEvidence!.provenance,
          snapshotId: 'snap-conflict-999',
        },
      ],
    },
    makeOptions(),
  );
  assert.equal(verDupRes.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(verDupRes.findings, ReconciliationEnvelopeFindingCode.UnsupportedSourceVersion),
    true,
  );
  assert.equal(
    hasFinding(
      verDupRes.findings,
      ReconciliationEnvelopeFindingCode.ConflictingDuplicateEvidence,
    ),
    true,
  );

  // Exact duplicate evidence ref -> INCOMPLETE
  const exactDupRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      duplicateEvidenceEntries: [base.distributionEvidence!.provenance],
    },
    makeOptions(),
  );
  assert.equal(exactDupRes.classification, 'INCOMPLETE');
  assert.equal(
    hasFinding(exactDupRes.findings, ReconciliationEnvelopeFindingCode.DuplicateEvidenceRef),
    true,
  );

  // Stale & incomplete snapshot metadata -> UNVERIFIED (outranks INCOMPLETE)
  const staleRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      distributionEvidence: {
        ...base.distributionEvidence!,
        provenance: {
          ...base.distributionEvidence!.provenance,
          observedAt: '2026-12-23T08:00:00.000Z', // 4h old > 1h maxAgeMs
          isComplete: false,
        },
      },
    },
    makeOptions(),
  );
  assert.equal(staleRes.classification, 'UNVERIFIED');
  assert.equal(
    hasFinding(staleRes.findings, ReconciliationEnvelopeFindingCode.StaleSnapshotEvidence),
    true,
  );
  assert.equal(
    hasFinding(staleRes.findings, ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata),
    true,
  );

  // Unsupported comparisons (e.g., P3.7.12 lacks warehouseId/productId/unitId; valuation lacks warehouseId/batchId)
  const unsupRes = evaluateInventoryReconciliationEnvelope(
    {
      ...base,
      warehouseId: null,
      distributionEvidence: {
        ...base.distributionEvidence!,
        warehouseId: null,
        productId: null,
        batchId: null,
        unitId: null,
        custodyLocationState: 'UNAVAILABLE',
      },
      intelligenceEvidence: {
        ...base.intelligenceEvidence!,
        warehouseId: null,
        batchId: null,
        unitId: null,
      },
      valuationEvidence: {
        ...base.valuationEvidence!,
        productId: null,
        warehouseId: null,
        batchId: null,
        unitId: null,
      },
    },
    makeOptions({ requireExplicitWarehouseScope: false }),
  );
  assert.equal(unsupRes.classification, 'UNSUPPORTED');
  assert.ok(unsupRes.unsupportedComparisons.length > 0);
  assert.equal(
    hasFinding(unsupRes.findings, ReconciliationEnvelopeFindingCode.UnsupportedComparison),
    true,
  );
});

test('P3.10.4-5: Fails closed on malformed, untrusted tenant, unauthorized warehouse, prototype pollution, circular ref, and frozen inputs', () => {
  assert.equal(evaluateInventoryReconciliationEnvelope(null, makeOptions()).ok, false);
  assert.equal(evaluateInventoryReconciliationEnvelope('invalid', makeOptions()).ok, false);

  // Missing & untrusted tenant context
  const noTenant = evaluateInventoryReconciliationEnvelope(
    makeConsistentEnvelope(),
    makeOptions({ tenantContext: null }),
  );
  assert.equal(noTenant.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(noTenant.findings, ReconciliationEnvelopeFindingCode.MissingTenantContext),
    true,
  );

  // Unauthorized warehouse (MW-GAP-10)
  const deniedWh = evaluateInventoryReconciliationEnvelope(
    makeConsistentEnvelope(),
    makeOptions({
      warehouseAccessGrant: {
        status: 'explicit_allowlist',
        tenantId: TENANT_ID,
        source: 'server_verified_allowlist',
        allowedWarehouseIds: ['wh-other-99' as WarehouseId],
        isPersisted: false,
        grantsWarehouseAccessByDefault: false,
      },
    }),
  );
  assert.equal(deniedWh.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(deniedWh.findings, ReconciliationEnvelopeFindingCode.WarehouseAccessDenied),
    true,
  );

  // Prototype pollution
  const polluted = JSON.parse(
    JSON.stringify(makeConsistentEnvelope()).replace('{', '{"__proto__":{"x":1},'),
  );
  const pollRes = evaluateInventoryReconciliationEnvelope(polluted, makeOptions());
  assert.equal(pollRes.ok, false);
  assert.equal(
    hasFinding(pollRes.findings, ReconciliationEnvelopeFindingCode.PrototypePollutionKey),
    true,
  );

  // Circular JS reference
  const circ: Record<string, unknown> = { ...makeConsistentEnvelope() };
  circ.self = circ;
  const circRes = evaluateInventoryReconciliationEnvelope(circ, makeOptions());
  assert.equal(circRes.ok, false);
  assert.equal(
    hasFinding(circRes.findings, ReconciliationEnvelopeFindingCode.UnsafeObjectStructure),
    true,
  );

  // Frozen input succeeds with zero mutation
  const frozen = Object.freeze(makeConsistentEnvelope());
  const frozenRes = evaluateInventoryReconciliationEnvelope(frozen, makeOptions());
  assert.equal(frozenRes.ok, true);
  assert.equal(frozenRes.classification, 'CONSISTENT');
});

test('P3.10.4-6: Runtime purity scan & P3.10.2/P3.10.3 contract compatibility regression', () => {
  // Purity scan on executable code
  const src = fs.readFileSync(
    path.resolve('src/shared/inventoryReconciliationEnvelope.ts'),
    'utf8',
  );
  const lines = src.split('\n');
  let inBlock = false;
  const codeLines: string[] = [];
  for (const rawLine of lines) {
    let l = rawLine;
    if (inBlock) {
      const end = l.indexOf('*/');
      if (end === -1) continue;
      l = l.slice(end + 2);
      inBlock = false;
    }
    while (true) {
      const bs = l.indexOf('/*');
      const ls = l.indexOf('//');
      if (bs !== -1 && (ls === -1 || bs < ls)) {
        const be = l.indexOf('*/', bs + 2);
        if (be === -1) {
          inBlock = true;
          l = l.slice(0, bs);
          break;
        }
        l = l.slice(0, bs) + l.slice(be + 2);
      } else if (ls !== -1) {
        l = l.slice(0, ls);
        break;
      } else break;
    }
    codeLines.push(l);
  }
  const executable = codeLines.join('\n');
  for (const banned of [
    'Date.now(',
    'new Date(',
    'Math.random(',
    '.localeCompare(',
    'process.env',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'node:fs',
    'node:http',
    'express',
    'fetch(',
    'parseFloat(',
    'Math.round(',
    'Math.floor(',
  ]) {
    assert.equal(executable.includes(banned), false, `Forbidden token: ${banned}`);
  }

  // P3.10.2 & P3.10.3 compatibility
  const envRes = evaluateInventoryReconciliationEnvelope(makeConsistentEnvelope(), makeOptions());
  assert.equal(envRes.nonClaims.baseIntegrationContractVersion, CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION);
  assert.equal(envRes.nonClaims.baseDependencyGraphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.ok(envRes.domainAuthorities[IntegrationSourceDomain.P37Distribution]);
  assert.ok(envRes.domainAuthorities[IntegrationSourceDomain.P38Intelligence]);
  assert.ok(envRes.domainAuthorities[IntegrationSourceDomain.P39CostIntelligence]);

  const graphRes = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());
  assert.equal(graphRes.ok, true);
  assert.equal(graphRes.runtimeCycles.length, 0);
});
