import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  COST_EVIDENCE_SCHEMA_VERSION,
  MAX_COST_PAISA,
} from '../src/shared/costEvidenceContracts.ts';
import { CostingMethodId } from '../src/shared/costingPolicyArchitecture.ts';
import { COST_LAYER_HISTORY_SCHEMA_VERSION } from '../src/shared/costLayerHistory.ts';
import { CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION } from '../src/shared/crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  buildCanonicalDistrovaDependencyGraph,
  validateAndAnalyzeDependencyGraph,
} from '../src/shared/domainDependencyGraph.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from '../src/shared/inventoryReconciliationEnvelope.ts';
import { TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION } from '../src/shared/transferVanCostContinuity.ts';
import { WRCC_CONTRACT_VERSION } from '../src/shared/warehouseReservationCustodyConsistency.ts';
import {
  VCEC_CONTRACT_VERSION,
  VcecFindingCode,
  assessValuationCostEvidenceConsistency,
  serializeVcecResultDeterministically,
  type RawVcecAssessmentInput,
  type VcecAssessmentOptions,
} from '../src/shared/valuationCostEvidenceConsistency.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_ID = 'tenant-alpha' as TenantId;
const WH_A = 'wh-alpha-01' as WarehouseId;
const WH_B = 'wh-beta-02' as WarehouseId;
const REF_TIME = '2026-12-23T12:00:00.000Z';
const OBS_TIME = '2026-12-23T11:30:00.000Z';

function makeOptions(overrides: Partial<VcecAssessmentOptions> = {}): VcecAssessmentOptions {
  const tenantContext: TenantContext = {
    tenantId: TENANT_ID,
    source: 'auth_token',
    isolationMode: 'strict_row_scoped',
  };
  const warehouseAccessGrant: WarehouseAccessGrant = {
    status: 'explicit_allowlist',
    tenantId: TENANT_ID,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: [WH_A, WH_B],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
  return {
    tenantContext,
    warehouseAccessGrant,
    referenceTime: REF_TIME,
    maxAgeMs: 3_600_000,
    requireExplicitWarehouseScope: true,
    ...overrides,
  };
}

function makeConsistentInput(): RawVcecAssessmentInput {
  return {
    contractVersion: VCEC_CONTRACT_VERSION,
    assessmentId: 'vcec-0001',
    tenantId: TENANT_ID,
    warehouseId: WH_A,
    productId: 'prod-201',
    batchId: 'batch-2026-c',
    inventoryEvidence: {
      provenance: {
        sourceRefId: 'inv-ref-01',
        schemaVersion: 'p3.8.2.v1',
        snapshotId: 'snap-inv-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      warehouseId: WH_A,
      productId: 'prod-201',
      batchId: 'batch-2026-c',
      unitId: 'unit-pcs',
      quantityScale: 1000,
      physicalQtyScaled: '100000',
      usesPhysicalFefo: true,
    },
    valuationEvidence: {
      provenance: {
        sourceRefId: 'val-ref-01',
        schemaVersion: 'p3.9.8.v1',
        snapshotId: 'snap-val-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      warehouseId: WH_A,
      productId: 'prod-201',
      batchId: 'batch-2026-c',
      unitId: 'unit-pcs',
      currency: 'PKR',
      quantityScale: 1000,
      monetaryScale: 100,
      costingMethod: CostingMethodId.FifoFinancial,
      treatedAsPhysicalFefo: false,
      coverageStatus: 'FULL',
      costEvidenceState: 'PRESENT',
      valuedQtyScaled: '100000',
      unvaluedQtyScaled: '0',
      physicalQtyScaled: '100000',
      totalValuedPaisa: '9007199254740993125', // > Number.MAX_SAFE_INTEGER
      zeroCostAssignedToUnvaluedStock: false,
      batchAttributionBasis: 'METHOD_POOLED_NOT_BATCH_SPECIFIC',
      expectedLayerProvenanceRefIds: ['prov-layer-01'],
    },
    costLayers: [
      {
        layerId: 'layer-01',
        provenanceRefId: 'prov-layer-01',
        schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
        tenantId: TENANT_ID,
        warehouseId: WH_A,
        productId: 'prod-201',
        batchId: 'batch-2026-c',
        costingMethod: CostingMethodId.FifoFinancial,
        costEvidenceState: 'PRESENT',
        quantityScaled: '100000',
        amountPaisa: '9007199254740993125',
        currency: 'PKR',
      },
    ],
    transferContinuity: {
      continuityRefId: 'cont-01',
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      tenantId: TENANT_ID,
      sourceWarehouseId: WH_A,
      destinationWarehouseId: WH_B,
      vehicleRefId: 'veh-01',
      costingMethod: CostingMethodId.FifoFinancial,
      outgoingValuePaisa: '500000',
      incomingValuePaisa: '500000',
      currency: 'PKR',
      hasUnexplainedDelta: false,
    },
  };
}

function hasFinding(
  findings: readonly { code: VcecFindingCode }[],
  code: VcecFindingCode,
): boolean {
  return findings.some((f) => f.code === code);
}

test('P3.10.6-1: Fully compatible evidence returns CONSISTENT, deep-frozen, deterministic, with non-claims', () => {
  const input = makeConsistentInput();
  const r1 = assessValuationCostEvidenceConsistency(input, makeOptions());
  const r2 = assessValuationCostEvidenceConsistency(input, makeOptions());

  assert.equal(r1.ok, true);
  assert.equal(r1.classification, 'CONSISTENT');
  assert.equal(r1.contractVersion, VCEC_CONTRACT_VERSION);
  assert.equal(r1.findings.length, 0);
  assert.equal(r1.nonClaims.recalculatesValuationOrCogs, false);
  assert.equal(r1.nonClaims.treatsMissingCostAsZeroCost, false);
  assert.equal(r1.nonClaims.equatesPhysicalFefoWithFinancialFifo, false);
  assert.equal(r1.nonClaims.claimsFinancialCorrectnessFromQuantityConsistency, false);
  assert.equal(Object.isFrozen(r1), true);
  assert.equal(
    serializeVcecResultDeterministically(r1),
    serializeVcecResultDeterministically(r2),
  );
  // Ensure COST_EVIDENCE_SCHEMA_VERSION import stays valid
  assert.equal(COST_EVIDENCE_SCHEMA_VERSION, 'p3.9.2.v1');
});

test('P3.10.6-2: Detects tenant, warehouse, product, batch, and unit mismatches', () => {
  const base = makeConsistentInput();
  const res = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        tenantId: 'tenant-beta',
        warehouseId: WH_B,
        productId: 'prod-999',
        batchId: 'batch-wrong',
        unitId: 'unit-box',
      },
    },
    makeOptions(),
  );
  assert.equal(res.classification, 'INCONSISTENT');
  assert.equal(hasFinding(res.findings, VcecFindingCode.TenantMismatch), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.WarehouseMismatch), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.ProductMismatch), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.BatchMismatch), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.UnitMismatch), true);
});

test('P3.10.6-3: Distinguishes partial coverage, explicit unvalued inventory, missing cost vs explicit zero, and zero-cost substitution', () => {
  const base = makeConsistentInput();

  // Partial coverage -> INCOMPLETE
  const partial = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        coverageStatus: 'PARTIAL',
        valuedQtyScaled: '70000',
        unvaluedQtyScaled: '30000',
      },
    },
    makeOptions(),
  );
  assert.equal(partial.classification, 'INCOMPLETE');
  assert.equal(hasFinding(partial.findings, VcecFindingCode.PartialValuationCoverage), true);

  // Explicit unvalued stock -> INCOMPLETE (NOT zero-valued)
  const unval = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        coverageStatus: 'UNVALUED',
        costEvidenceState: 'UNVALUED',
        valuedQtyScaled: '0',
        unvaluedQtyScaled: '100000',
        totalValuedPaisa: null,
      },
    },
    makeOptions(),
  );
  assert.equal(unval.classification, 'INCOMPLETE');
  assert.equal(hasFinding(unval.findings, VcecFindingCode.ExplicitUnvaluedInventory), true);

  // Explicit zero cost with totalValuedPaisa='0' -> CONSISTENT (distinct from missing!)
  const explicitZero = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        costEvidenceState: 'EXPLICIT_ZERO',
        totalValuedPaisa: '0',
      },
    },
    makeOptions(),
  );
  assert.equal(explicitZero.classification, 'CONSISTENT');

  // Missing cost evidence -> INCOMPLETE (never CONSISTENT)
  const missingCost = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        costEvidenceState: 'MISSING',
        totalValuedPaisa: null,
      },
    },
    makeOptions(),
  );
  assert.equal(missingCost.classification, 'INCOMPLETE');
  assert.equal(hasFinding(missingCost.findings, VcecFindingCode.MissingCostEvidence), true);

  // Zero-cost substitution on unvalued stock -> INCONSISTENT
  const zeroSub = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        costEvidenceState: 'UNVALUED',
        totalValuedPaisa: '0',
        zeroCostAssignedToUnvaluedStock: true,
      },
    },
    makeOptions(),
  );
  assert.equal(zeroSub.classification, 'INCONSISTENT');
  assert.equal(hasFinding(zeroSub.findings, VcecFindingCode.ZeroCostSubstitutionViolation), true);
});

test('P3.10.6-4: Detects duplicate/conflicting cost layers, provenance mismatch, transfer discontinuity, and FIFO/FEFO confusion', () => {
  const base = makeConsistentInput();

  const res = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        costingMethod: 'FEFO',
        treatedAsPhysicalFefo: true,
      },
      costLayers: [
        base.costLayers![0],
        {
          ...base.costLayers![0],
          amountPaisa: '999999',
          provenanceRefId: 'prov-rogue-99',
        },
      ],
      transferContinuity: {
        ...base.transferContinuity!,
        outgoingValuePaisa: '500000',
        incomingValuePaisa: '450000',
      },
    },
    makeOptions(),
  );

  assert.equal(res.classification, 'INCONSISTENT');
  assert.equal(hasFinding(res.findings, VcecFindingCode.FifoFefoSemanticConfusion), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.ConflictingCostLayer), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.CostProvenanceMismatch), true);
  assert.equal(hasFinding(res.findings, VcecFindingCode.TransferCostDiscontinuity), true);

  // Unsupported costing method
  const badMethod = assessValuationCostEvidenceConsistency(
    {
      ...base,
      valuationEvidence: {
        ...base.valuationEvidence!,
        costingMethod: 'LIFO_UNSUPPORTED',
      },
    },
    makeOptions(),
  );
  assert.equal(badMethod.classification, 'UNSUPPORTED');
  assert.equal(hasFinding(badMethod.findings, VcecFindingCode.UnsupportedCostingMethod), true);
});

test('P3.10.6-5: Rejects incompatible quantity/money representations, overflow, stale/incomplete snapshots, malformed, and frozen inputs', () => {
  const base = makeConsistentInput();

  const badRep = assessValuationCostEvidenceConsistency(
    {
      ...base,
      inventoryEvidence: {
        ...base.inventoryEvidence!,
        quantityScale: 100,
        physicalQtyScaled: '100.5',
      },
      valuationEvidence: {
        ...base.valuationEvidence!,
        monetaryScale: 1000,
        totalValuedPaisa: (MAX_COST_PAISA + 1n).toString(),
      },
    },
    makeOptions(),
  );
  assert.equal(badRep.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(badRep.findings, VcecFindingCode.IncompatibleQuantityRepresentation),
    true,
  );
  assert.equal(
    hasFinding(badRep.findings, VcecFindingCode.IncompatibleMonetaryRepresentation),
    true,
  );
  assert.equal(hasFinding(badRep.findings, VcecFindingCode.MonetaryOverflow), true);

  // Stale & incomplete snapshot -> UNVERIFIED
  const stale = assessValuationCostEvidenceConsistency(
    {
      ...base,
      inventoryEvidence: {
        ...base.inventoryEvidence!,
        provenance: {
          ...base.inventoryEvidence!.provenance,
          observedAt: '2026-12-23T06:00:00.000Z',
          isComplete: false,
        },
      },
    },
    makeOptions(),
  );
  assert.equal(stale.classification, 'UNVERIFIED');
  assert.equal(hasFinding(stale.findings, VcecFindingCode.StaleSnapshotEvidence), true);
  assert.equal(hasFinding(stale.findings, VcecFindingCode.IncompleteSnapshotMetadata), true);

  // Malformed & frozen
  assert.equal(assessValuationCostEvidenceConsistency(null, makeOptions()).ok, false);
  const frozen = Object.freeze(makeConsistentInput());
  assert.equal(assessValuationCostEvidenceConsistency(frozen, makeOptions()).ok, true);
});

test('P3.10.6-6: Runtime purity scan & P3.10.2–P3.10.5 compatibility regression', () => {
  const src = fs.readFileSync(
    path.resolve('src/shared/valuationCostEvidenceConsistency.ts'),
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

  const res = assessValuationCostEvidenceConsistency(makeConsistentInput(), makeOptions());
  assert.equal(res.nonClaims.baseIntegrationContractVersion, CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION);
  assert.equal(res.nonClaims.baseDependencyGraphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.equal(res.nonClaims.baseReconciliationEnvelopeVersion, INVENTORY_RECONCILIATION_ENVELOPE_VERSION);
  assert.equal(res.nonClaims.baseWrccContractVersion, WRCC_CONTRACT_VERSION);

  const gRes = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());
  assert.equal(gRes.ok, true);
  assert.equal(gRes.runtimeCycles.length, 0);
});
