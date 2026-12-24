import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION } from '../src/shared/crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  buildCanonicalDistrovaDependencyGraph,
  validateAndAnalyzeDependencyGraph,
} from '../src/shared/domainDependencyGraph.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from '../src/shared/inventoryReconciliationEnvelope.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import {
  WRCC_CONTRACT_VERSION,
  WrccFindingCode,
  assessWarehouseReservationCustodyConsistency,
  serializeWrccResultDeterministically,
  type RawWrccAssessmentInput,
  type WrccAssessmentOptions,
} from '../src/shared/warehouseReservationCustodyConsistency.ts';

const TENANT_ID = 'tenant-alpha' as TenantId;
const WH_A = 'wh-alpha-01' as WarehouseId;
const WH_B = 'wh-beta-02' as WarehouseId;
const REF_TIME = '2026-12-23T12:00:00.000Z';
const OBS_TIME = '2026-12-23T11:45:00.000Z';

function makeOptions(overrides: Partial<WrccAssessmentOptions> = {}): WrccAssessmentOptions {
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
    requireTransferEvidence: true,
    requireHandoverEvidence: true,
    ...overrides,
  };
}

function makeConsistentInput(): RawWrccAssessmentInput {
  return {
    contractVersion: WRCC_CONTRACT_VERSION,
    assessmentId: 'wrcc-0001',
    tenantId: TENANT_ID,
    declaredWarehouseId: WH_A,
    declaredProductId: 'prod-101',
    declaredBatchId: 'batch-2026-x',
    warehouseEvidence: {
      provenance: {
        sourceRefId: 'wh-ref-01',
        schemaVersion: 'p3.6.v1',
        snapshotId: 'snap-wh-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      tenantId: TENANT_ID,
      warehouseId: WH_A,
      status: 'active',
    },
    reservationEvidence: {
      provenance: {
        sourceRefId: 'res-ref-01',
        schemaVersion: 'p3.5.v1',
        snapshotId: 'snap-res-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      reservationId: 'res-001',
      allocationId: 'alloc-001',
      tenantId: TENANT_ID,
      productId: 'prod-101',
      batchId: 'batch-2026-x',
      warehouseId: WH_A,
    },
    custodyEvidence: {
      provenance: {
        sourceRefId: 'cust-ref-01',
        schemaVersion: 'p3.7.v1',
        snapshotId: 'snap-cust-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      custodyRecordId: 'crec-001',
      tenantId: TENANT_ID,
      locationKind: 'origin_warehouse',
      warehouseId: WH_A,
      productId: 'prod-101',
      batchId: 'batch-2026-x',
      custodianTenantId: TENANT_ID,
      custodianKind: 'authorized_operational_custodian',
      vehicleRefId: null,
    },
    transferEvidence: {
      provenance: {
        sourceRefId: 'tr-ref-01',
        schemaVersion: 'p3.7.6.v1',
        snapshotId: 'snap-tr-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      transferId: 'tr-001',
      tenantId: TENANT_ID,
      sourceTenantId: TENANT_ID,
      sourceWarehouseId: WH_A,
      destinationTenantId: TENANT_ID,
      destinationWarehouseId: WH_B,
      productId: 'prod-101',
      batchId: 'batch-2026-x',
    },
    handoverEvidence: {
      provenance: {
        sourceRefId: 'ho-ref-01',
        schemaVersion: 'p3.7.8.v1',
        snapshotId: 'snap-ho-01',
        observedAt: OBS_TIME,
        isComplete: true,
        verified: true,
      },
      handoverRefId: 'ho-001',
      tenantId: TENANT_ID,
      vehicleRefId: 'veh-01',
      custodianKind: 'assigned_driver',
      handedOverByActorId: 'actor-dispatch-1',
      receivedByActorId: 'actor-driver-1',
      explicitHandoverConfirmed: true,
    },
  };
}

function hasFinding(
  findings: readonly { code: WrccFindingCode }[],
  code: WrccFindingCode,
): boolean {
  return findings.some((f) => f.code === code);
}

test('P3.10.5-1: Valid same-tenant, same-warehouse evidence returns CONSISTENT, deep-frozen, deterministic, with non-claims', () => {
  const input = makeConsistentInput();
  const r1 = assessWarehouseReservationCustodyConsistency(input, makeOptions());
  const r2 = assessWarehouseReservationCustodyConsistency(input, makeOptions());

  assert.equal(r1.ok, true);
  assert.equal(r1.classification, 'CONSISTENT');
  assert.equal(r1.contractVersion, WRCC_CONTRACT_VERSION);
  assert.equal(r1.findings.length, 0);
  assert.equal(r1.nonClaims.isPersisted, false);
  assert.equal(r1.nonClaims.infersMissingReservationWarehouseId, false);
  assert.equal(r1.nonClaims.treatsVehicleAsProofOfHandover, false);
  assert.equal(r1.nonClaims.replacesP35ReservationAuthority, false);
  assert.equal(r1.nonClaims.replacesP36WarehouseAuthority, false);
  assert.equal(r1.nonClaims.replacesP37CustodyAuthority, false);
  assert.equal(Object.isFrozen(r1), true);
  assert.equal(
    serializeWrccResultDeterministically(r1),
    serializeWrccResultDeterministically(r2),
  );
});

test('P3.10.5-2: Detects tenant, warehouse, product/batch, and custody-location mismatches', () => {
  const base = makeConsistentInput();

  const tenantMismatch = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      warehouseEvidence: { ...base.warehouseEvidence!, tenantId: 'tenant-other' },
    },
    makeOptions(),
  );
  assert.equal(tenantMismatch.classification, 'INCONSISTENT');
  assert.equal(hasFinding(tenantMismatch.findings, WrccFindingCode.TenantMismatch), true);

  const whMismatch = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      warehouseEvidence: { ...base.warehouseEvidence!, warehouseId: WH_B },
    },
    makeOptions(),
  );
  assert.equal(whMismatch.classification, 'INCONSISTENT');
  assert.equal(hasFinding(whMismatch.findings, WrccFindingCode.WarehouseMismatch), true);

  const pbMismatch = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      reservationEvidence: {
        ...base.reservationEvidence!,
        productId: 'prod-wrong',
        batchId: 'batch-wrong',
      },
    },
    makeOptions(),
  );
  assert.equal(pbMismatch.classification, 'INCONSISTENT');
  assert.equal(hasFinding(pbMismatch.findings, WrccFindingCode.ProductMismatch), true);
  assert.equal(hasFinding(pbMismatch.findings, WrccFindingCode.BatchMismatch), true);

  const custLocMismatch = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      custodyEvidence: { ...base.custodyEvidence!, warehouseId: WH_B },
    },
    makeOptions(),
  );
  assert.equal(custLocMismatch.classification, 'INCONSISTENT');
  assert.equal(hasFinding(custLocMismatch.findings, WrccFindingCode.CustodyLocationMismatch), true);
});

test('P3.10.5-3: Missing reservation warehouseId is UNSUPPORTED (never inferred); denied/unavailable warehouse scope fails closed', () => {
  const base = makeConsistentInput();

  // Real P3.5 limitation: ReservationIdentity has no warehouseId
  const noResWh = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      reservationEvidence: {
        ...base.reservationEvidence!,
        warehouseId: null,
      },
    },
    makeOptions(),
  );
  assert.equal(noResWh.ok, false);
  assert.equal(noResWh.classification, 'UNSUPPORTED');
  assert.equal(
    hasFinding(noResWh.findings, WrccFindingCode.MissingReservationWarehouseIdentity),
    true,
  );
  assert.equal(noResWh.missingEvidence.includes('reservationEvidence.warehouseId'), true);

  // Denied warehouse allowlist (MW-GAP-10)
  const denied = assessWarehouseReservationCustodyConsistency(
    base,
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
  assert.equal(denied.classification, 'INCONSISTENT');
  assert.equal(hasFinding(denied.findings, WrccFindingCode.WarehouseAccessDenied), true);

  // Unavailable warehouse grant (MW-GAP-10)
  const unavailable = assessWarehouseReservationCustodyConsistency(
    base,
    makeOptions({
      warehouseAccessGrant: {
        status: 'unavailable',
        tenantId: TENANT_ID,
        source: 'unconfigured',
        allowedWarehouseIds: [],
        isPersisted: false,
        grantsWarehouseAccessByDefault: false,
      },
    }),
  );
  assert.equal(unavailable.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(unavailable.findings, WrccFindingCode.WarehouseAccessUnavailable),
    true,
  );
});

test('P3.10.5-4: Rejects invalid transfer endpoints, cross-tenant custody/transfer, vehicle-as-custodian, and incomplete handover', () => {
  const base = makeConsistentInput();

  const badTransfer = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      transferEvidence: {
        ...base.transferEvidence!,
        sourceWarehouseId: WH_A,
        destinationWarehouseId: WH_A,
        destinationTenantId: 'tenant-intruder',
      },
    },
    makeOptions(),
  );
  assert.equal(badTransfer.classification, 'INCONSISTENT');
  assert.equal(hasFinding(badTransfer.findings, WrccFindingCode.InvalidTransferEndpoints), true);
  assert.equal(
    hasFinding(badTransfer.findings, WrccFindingCode.CrossTenantTransferReference),
    true,
  );

  const crossTenantCust = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      custodyEvidence: {
        ...base.custodyEvidence!,
        custodianTenantId: 'tenant-intruder',
        custodianKind: 'vehicle',
      },
    },
    makeOptions(),
  );
  assert.equal(crossTenantCust.classification, 'INCONSISTENT');
  assert.equal(
    hasFinding(crossTenantCust.findings, WrccFindingCode.CrossTenantCustodyReference),
    true,
  );
  assert.equal(
    hasFinding(crossTenantCust.findings, WrccFindingCode.VehicleUsedAsCustodianViolation),
    true,
  );

  const incompleteHandover = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      handoverEvidence: {
        ...base.handoverEvidence!,
        explicitHandoverConfirmed: false,
        receivedByActorId: null,
      },
    },
    makeOptions(),
  );
  assert.equal(incompleteHandover.classification, 'INCOMPLETE');
  assert.equal(
    hasFinding(incompleteHandover.findings, WrccFindingCode.MissingOrIncompleteHandover),
    true,
  );
});

test('P3.10.5-5: Detects conflicting versions, duplicates, malformed/polluted/circular inputs, and handles frozen inputs', () => {
  const base = makeConsistentInput();

  const verDup = assessWarehouseReservationCustodyConsistency(
    {
      ...base,
      warehouseEvidence: {
        ...base.warehouseEvidence!,
        provenance: {
          ...base.warehouseEvidence!.provenance,
          schemaVersion: 'p3.6.999.v9',
        },
      },
      duplicateEvidenceRefs: [
        {
          ...base.custodyEvidence!.provenance,
          snapshotId: 'snap-conflict-999',
        },
      ],
    },
    makeOptions(),
  );
  assert.equal(verDup.classification, 'INCONSISTENT');
  assert.equal(hasFinding(verDup.findings, WrccFindingCode.UnsupportedSourceVersion), true);
  assert.equal(hasFinding(verDup.findings, WrccFindingCode.ConflictingDuplicateEvidence), true);

  assert.equal(assessWarehouseReservationCustodyConsistency(null, makeOptions()).ok, false);
  assert.equal(assessWarehouseReservationCustodyConsistency('bad', makeOptions()).ok, false);

  const polluted = JSON.parse(
    JSON.stringify(makeConsistentInput()).replace('{', '{"__proto__":{"p":1},'),
  );
  assert.equal(
    hasFinding(
      assessWarehouseReservationCustodyConsistency(polluted, makeOptions()).findings,
      WrccFindingCode.PrototypePollutionKey,
    ),
    true,
  );

  const circ: Record<string, unknown> = { ...makeConsistentInput() };
  circ.self = circ;
  assert.equal(
    hasFinding(
      assessWarehouseReservationCustodyConsistency(circ, makeOptions()).findings,
      WrccFindingCode.UnsafeObjectStructure,
    ),
    true,
  );

  const frozen = Object.freeze(makeConsistentInput());
  const frozenRes = assessWarehouseReservationCustodyConsistency(frozen, makeOptions());
  assert.equal(frozenRes.ok, true);
  assert.equal(frozenRes.classification, 'CONSISTENT');
});

test('P3.10.5-6: Runtime purity scan & P3.10.2–P3.10.4 compatibility regression', () => {
  const src = fs.readFileSync(
    path.resolve('src/shared/warehouseReservationCustodyConsistency.ts'),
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

  const res = assessWarehouseReservationCustodyConsistency(makeConsistentInput(), makeOptions());
  assert.equal(res.nonClaims.baseIntegrationContractVersion, CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION);
  assert.equal(res.nonClaims.baseDependencyGraphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.equal(res.nonClaims.baseReconciliationEnvelopeVersion, INVENTORY_RECONCILIATION_ENVELOPE_VERSION);

  const gRes = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());
  assert.equal(gRes.ok, true);
  assert.equal(gRes.runtimeCycles.length, 0);
});
