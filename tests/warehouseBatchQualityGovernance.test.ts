/**
 * P7.13 — Focused Adversarial & Contract Tests for Batch Expiry, Quarantine,
 * Damage, Recall Traceability & Disposition Governance.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  checkQualityIdempotency,
  classifyBatchExpiryDeterministic,
  evaluateDispositionRecommendation,
  evaluateFefoBatchEligibility,
  evaluateQuarantinePlacement,
  evaluateQuarantineRelease,
  evaluateRecallTraceabilityImpact,
  inspectQualityGovernanceReadiness,
  validateBatchBucketProjectionNoDoubleCount,
} from '../server/warehouse/batchQualityGovernance.ts';
import {
  BATCH_PERMISSIONS,
  BatchLifecycleStatus,
  ExpiryClassification,
  asBatchId,
} from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { asReservationId } from '../src/shared/inventoryReservation.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asTransferId } from '../src/shared/transferContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import { asStockPlacementId } from '../src/shared/warehousePutawayContracts.ts';
import {
  QualityGovErrorCode,
  asDispositionRecommendationId,
  asQualityInspectionId,
  asQuarantineCaseId,
  asRecallCaseId,
  type BatchRecallTraceabilityRequest,
  type DispositionRecommendationRequest,
  type QuarantinePlacementRequest,
  type QuarantineReleaseRequest,
} from '../src/shared/warehouseQualityContracts.ts';
import type { IdempotencyPersistencePort } from '../src/shared/warehouseReliabilityContracts.ts';
import { asHandlingUnitId } from '../src/shared/warehouseStockDimensions.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const WH_EAST = asWarehouseId('wh-east');
const PROD_COLA = asProductId('prod-cola-330');
const PROD_JUICE = asProductId('prod-juice-500');
const UNIT_CAN = asUnitId('unit-can');
const BATCH_1 = asBatchId('batch-q1');
const INSP_1 = asQualityInspectionId('insp-q1');
const QCASE_1 = asQuarantineCaseId('qcase-1');
const DISP_1 = asDispositionRecommendationId('disp-1');
const RECALL_1 = asRecallCaseId('recall-1');
const SUP_1 = 'sup-alpha-1' as SupplierId;

const GRANT_BOTH: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN, WH_EAST]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const OPERATOR: AuthPrincipal = Object.freeze({
  actorId: 'user-op-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['operator']),
  permissions: Object.freeze([BATCH_PERMISSIONS.READ]),
});

const QA_LEAD: AuthPrincipal = Object.freeze({
  actorId: 'user-qa-2',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['qa_lead']),
  permissions: Object.freeze([
    BATCH_PERMISSIONS.READ,
    BATCH_PERMISSIONS.QUARANTINE,
    BATCH_PERMISSIONS.RELEASE_QUARANTINE,
    BATCH_PERMISSIONS.BLOCK,
    INVENTORY_PERMISSIONS.READ,
  ]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([
    BATCH_PERMISSIONS.READ,
    BATCH_PERMISSIONS.QUARANTINE,
    BATCH_PERMISSIONS.RELEASE_QUARANTINE,
    BATCH_PERMISSIONS.BLOCK,
  ]),
});

function makeDurablePort(): IdempotencyPersistencePort {
  return {
    adapterKind: 'test_double',
    durable: true,
    crossProcessSafe: true,
    realPostgresVerified: false,
    async lookup() {
      return { status: 'not_found' };
    },
  };
}

function makeLoc(overrides: {
  id: string;
  code: string;
  type: WarehouseLocationType;
  status?: WarehouseLocationStatus;
}): WarehouseLocationRecord {
  return Object.freeze({
    contractVersion: 'p7.03.v1',
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    impliesStockExistsAtLocation: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    identity: Object.freeze({
      locationId: asWarehouseLocationId(overrides.id),
      tenantId: 'tenant-alpha',
      warehouseId: WH_MAIN,
      code: overrides.code,
      name: `Loc ${overrides.code}`,
      type: overrides.type,
      storageClass: WarehouseLocationStorageClass.DryFood,
      parentLocationId: null,
      groupLabel: null,
    }),
    lifecycle: Object.freeze({
      status: overrides.status ?? WarehouseLocationStatus.Active,
      statusReason: null,
      version: 1,
      updatedAtIso: '2026-12-01T00:00:00Z',
      updatedBy: QA_LEAD.actorId,
    }),
    capacity: Object.freeze({
      maxUnitsScaled: '500000',
      maxWeightGrams: null,
      maxCartons: null,
    }),
    createdAtIso: '2026-12-01T00:00:00Z',
    createdBy: QA_LEAD.actorId,
  });
}

function makeBaseBucket() {
  return {
    totalOnHandQtyScaled: '100000',
    availableQtyScaled: '50000',
    reservedQtyScaled: '20000',
    inTransitQtyScaled: '15000',
    quarantinedQtyScaled: '20000',
    damagedQtyScaled: '10000',
    overlapFlagDetected: false,
  };
}

function makeInsp(overrides: Partial<QuarantinePlacementRequest['inspection']> = {}) {
  return {
    inspectionId: INSP_1,
    batchId: BATCH_1,
    productId: PROD_COLA,
    inspectedByActorId: OPERATOR.actorId,
    inspectedAtUtc: '2026-12-27T05:00:00Z',
    condition: 'damaged' as const,
    findingsSummary: 'Visual leak found in 10 cans.',
    evidenceRefId: 'ev-lab-1',
    ...overrides,
  };
}

function makeQuarPlaceReq(
  overrides: Partial<QuarantinePlacementRequest> = {},
): QuarantinePlacementRequest {
  return {
    quarantineCaseId: QCASE_1,
    idempotencyKey: 'idem-qp-1',
    operationId: 'op-qp-1',
    occurredAtUtc: '2026-12-27T05:35:00Z',
    tenantContext: TENANT_A,
    principal: QA_LEAD,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    batchId: BATCH_1,
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    quarantineLocation: makeLoc({ id: 'loc-q1', code: 'Q-01', type: WarehouseLocationType.Quarantine }),
    affectedQtyScaled: '20000',
    bucketProjection: makeBaseBucket(),
    inspection: makeInsp(),
    reason: 'Hold suspected damaged lot pending QA lab test.',
    initiatorActorId: OPERATOR.actorId,
    approvalRefId: 'appr-qp-1',
    requireSod: true,
    ...overrides,
  };
}

function makeQuarReleaseReq(
  overrides: Partial<QuarantineReleaseRequest> = {},
): QuarantineReleaseRequest {
  return {
    quarantineCaseId: QCASE_1,
    idempotencyKey: 'idem-qr-1',
    operationId: 'op-qr-1',
    occurredAtUtc: '2026-12-27T05:40:00Z',
    tenantContext: TENANT_A,
    principal: QA_LEAD,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    batchId: BATCH_1,
    productId: PROD_COLA,
    destinationLocation: makeLoc({ id: 'loc-s1', code: 'S-01', type: WarehouseLocationType.Storage }),
    releaseQtyScaled: '10000',
    bucketProjection: makeBaseBucket(),
    inspection: makeInsp({ condition: 'saleable_active', findingsSummary: 'Lab cleared remaining sealed units.' }),
    reason: 'Request release of cleared portion.',
    initiatorActorId: OPERATOR.actorId,
    approvalRefId: 'appr-qr-1',
    ...overrides,
  };
}

function makeDispReq(
  overrides: Partial<DispositionRecommendationRequest> = {},
): DispositionRecommendationRequest {
  return {
    recommendationId: DISP_1,
    idempotencyKey: 'idem-disp-1',
    operationId: 'op-disp-1',
    occurredAtUtc: '2026-12-27T05:45:00Z',
    tenantContext: TENANT_A,
    principal: QA_LEAD,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    batchId: BATCH_1,
    productId: PROD_COLA,
    condition: 'damaged',
    recommendedAction: 'return_to_supplier',
    quantityScaled: '10000',
    bucketProjection: makeBaseBucket(),
    inspection: makeInsp(),
    reason: 'Recommend supplier RTV claim for crushed lot.',
    initiatorActorId: OPERATOR.actorId,
    approvalRefId: 'appr-disp-1',
    ownerWriteOffPolicyApproved: false,
    ...overrides,
  };
}

function makeRecallReq(
  overrides: Partial<BatchRecallTraceabilityRequest> = {},
): BatchRecallTraceabilityRequest {
  return {
    recallCaseId: RECALL_1,
    tenantContext: TENANT_A,
    principal: OPERATOR,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    authorizedWarehouseIds: [WH_MAIN, WH_EAST],
    batchId: BATCH_1,
    productId: PROD_COLA,
    referenceBusinessDateIso: '2026-12-27',
    batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
    condition: 'recalled',
    expiryDate: '2027-06-01',
    records: [
      {
        traceRefId: 'tr-2',
        warehouseId: WH_EAST,
        locationId: asWarehouseLocationId('loc-e1'),
        placementId: asStockPlacementId('plc-e1'),
        handlingUnitId: asHandlingUnitId('hu-e1'),
        salesOrderId: 'so-2' as SalesOrderId,
        reservationId: asReservationId('res-2'),
        transferId: asTransferId('xfer-1'),
        supplierId: SUP_1,
        quantityScaled: '30000',
        isInTransit: true,
      },
      {
        traceRefId: 'tr-1',
        warehouseId: WH_MAIN,
        locationId: asWarehouseLocationId('loc-m1'),
        placementId: asStockPlacementId('plc-m1'),
        handlingUnitId: asHandlingUnitId('hu-m1'),
        salesOrderId: 'so-1' as SalesOrderId,
        reservationId: asReservationId('res-1'),
        transferId: null,
        supplierId: SUP_1,
        quantityScaled: '70000',
        isInTransit: false,
      },
    ],
    ...overrides,
  };
}

describe('P7.13 — Batch, Expiry, Quarantine, Damage & Disposition Governance', () => {
  it('classifies expiry deterministically and timezone-safely while preserving unresolved near-expiry policy', () => {
    // Unknown expiry is never assumed safe
    const unk = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: null,
      nearExpiryThresholdDaysPolicy: null,
      policyApprovedByOwner: false,
    });
    assert.equal(unk.status, 'unknown_expiry');
    assert.equal(unk.assumedSafe, false);
    assert.equal(unk.isPickableByExpiry, false);
    assert.equal(unk.nearExpiryPolicyUnresolved, true);

    // Invalid calendar date rejected
    const bad = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2026-02-30',
      nearExpiryThresholdDaysPolicy: null,
      policyApprovedByOwner: false,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, QualityGovErrorCode.InvalidExpiryDate);
    assert.equal(bad.status, 'invalid_date');

    // Unapproved near-expiry threshold fails closed
    const unapproved = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2027-01-10',
      nearExpiryThresholdDaysPolicy: 30,
      policyApprovedByOwner: false,
    });
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.code, QualityGovErrorCode.PolicyGateBlocked);

    // Approved threshold classifies near_expiry vs fresh
    const near = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2027-01-10',
      nearExpiryThresholdDaysPolicy: 30,
      policyApprovedByOwner: true,
    });
    assert.equal(near.ok, true);
    assert.equal(near.status, ExpiryClassification.NearExpiry);
    assert.equal(near.remainingDays, 14);
    assert.equal(near.isPickableByExpiry, false);

    // Expired date
    const exp = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2026-12-27',
      nearExpiryThresholdDaysPolicy: null,
      policyApprovedByOwner: false,
    });
    assert.equal(exp.status, ExpiryClassification.Expired);
    assert.equal(exp.isPickableByExpiry, false);

    // FEFO compatibility guard
    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        condition: 'saleable_active',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).pickable,
      true,
    );
    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
        condition: 'saleable_active',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).pickable,
      false,
    );
    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        condition: 'recalled',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).pickable,
      false,
    );
    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        condition: 'inspection_pending',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).pickable,
      false,
    );
  });

  it('prevents double-counting across on-hand, reserved, in-transit, quarantined, and damaged buckets', () => {
    assert.equal(validateBatchBucketProjectionNoDoubleCount(makeBaseBucket()).valid, true);
    assert.equal(
      validateBatchBucketProjectionNoDoubleCount({ ...makeBaseBucket(), overlapFlagDetected: true }).code,
      QualityGovErrorCode.BucketDoubleCount,
    );
    assert.equal(
      validateBatchBucketProjectionNoDoubleCount({ ...makeBaseBucket(), damagedQtyScaled: '15000' }).code,
      QualityGovErrorCode.BucketDoubleCount,
    );
    assert.equal(
      validateBatchBucketProjectionNoDoubleCount({ ...makeBaseBucket(), availableQtyScaled: '50000.5' }).code,
      QualityGovErrorCode.MalformedInput,
    );
  });

  it('governs quarantine placement and fails closed on quarantine release (P6-OD-07) and unapproved write-offs', async () => {
    const port = makeDurablePort();

    const placed = await evaluateQuarantinePlacement(makeQuarPlaceReq(), port);
    assert.equal(placed.allowed, true);
    assert.equal(placed.fefoEligibleAfterQuarantine, false);
    assert.equal(placed.postsQuarantineMovement, false);
    assert.equal(placed.modifiesStockLedger, false);
    assert.equal(placed.mutatesReservations, false);
    assert.equal(placed.warehousePostingEnabled, false);

    // Wrong location type or mismatched inspection evidence rejected
    assert.equal(
      (await evaluateQuarantinePlacement(makeQuarPlaceReq({ quarantineLocation: makeLoc({ id: 'loc-s', code: 'S-1', type: WarehouseLocationType.Storage }) }), port)).code,
      QualityGovErrorCode.LocationIneligible,
    );
    assert.equal(
      (await evaluateQuarantinePlacement(makeQuarPlaceReq({ inspection: makeInsp({ productId: PROD_JUICE }) }), port)).code,
      QualityGovErrorCode.MissingInspectionEvidence,
    );

    // Quarantine release always fails closed on P6-OD-07
    const released = await evaluateQuarantineRelease(makeQuarReleaseReq(), port);
    assert.equal(released.allowed, false);
    assert.equal(released.code, QualityGovErrorCode.PolicyGateBlocked);
    assert.equal(released.releasesQuarantineWithoutPolicy, false);

    // Disposition recommendations: return_to_supplier allowed; destroy_write_off gated; release gated
    const rtv = await evaluateDispositionRecommendation(makeDispReq(), port);
    assert.equal(rtv.allowed, true);
    assert.equal(rtv.executesWriteOff, false);
    assert.equal(rtv.allowsAiStockDisposition, false);
    assert.equal(rtv.modifiesStockLedger, false);

    assert.equal(
      (await evaluateDispositionRecommendation(makeDispReq({ recommendedAction: 'destroy_write_off', ownerWriteOffPolicyApproved: false }), port)).code,
      QualityGovErrorCode.PolicyGateBlocked,
    );
    assert.equal(
      (await evaluateDispositionRecommendation(makeDispReq({ recommendedAction: 'release_to_saleable' }), port)).code,
      QualityGovErrorCode.PolicyGateBlocked,
    );
  });

  it('computes deterministic recall traceability impact with separate on-hand and in-transit totals', () => {
    const res = evaluateRecallTraceabilityImpact(makeRecallReq());
    assert.equal(res.ok, true);
    assert.deepEqual(res.affectedWarehouseIds, ['wh-east', 'wh-main']);
    assert.deepEqual(res.affectedSalesOrderIds, ['so-1', 'so-2']);
    assert.deepEqual(res.affectedReservationIds, ['res-1', 'res-2']);
    assert.deepEqual(res.affectedTransferIds, ['xfer-1']);
    assert.deepEqual(res.affectedSupplierIds, ['sup-alpha-1']);
    assert.equal(res.totalAffectedOnHandQtyScaled, '70000');
    assert.equal(res.totalAffectedInTransitQtyScaled, '30000');
    assert.equal(res.fefoPickable, false);
    assert.equal(res.modifiesStockLedger, false);
    assert.equal(res.mutatesReservations, false);

    // Duplicate traceRefId & unauthorized warehouse record rejected
    assert.equal(
      evaluateRecallTraceabilityImpact(makeRecallReq({ records: [makeRecallReq().records[0], makeRecallReq().records[0]] })).code,
      QualityGovErrorCode.DuplicateTraceabilityRef,
    );
    assert.equal(
      evaluateRecallTraceabilityImpact(makeRecallReq({ records: [{ ...makeRecallReq().records[0], warehouseId: asWarehouseId('wh-rogue') }] })).code,
      QualityGovErrorCode.WarehouseAccessDenied,
    );
  });

  it('enforces NO_AI, SoD, cross-tenant, forged overrides, durable idempotency, and ambiguous reconciliation', async () => {
    const port = makeDurablePort();

    assert.equal((await evaluateQuarantinePlacement(makeQuarPlaceReq({ principal: AI_AGENT }), port)).code, QualityGovErrorCode.AiMutationForbidden);
    assert.equal((await evaluateDispositionRecommendation(makeDispReq({ principal: AI_AGENT }), port)).code, QualityGovErrorCode.AiMutationForbidden);
    assert.equal((await evaluateQuarantinePlacement(makeQuarPlaceReq({ initiatorActorId: QA_LEAD.actorId }), port)).code, QualityGovErrorCode.SodViolation);
    assert.equal((await evaluateQuarantinePlacement(makeQuarPlaceReq({ targetTenantId: 'tenant-beta' }), port)).code, QualityGovErrorCode.CrossTenantDenied);

    const forged = { ...makeDispReq(), executesWriteOff: true } as unknown as DispositionRecommendationRequest;
    assert.equal((await evaluateDispositionRecommendation(forged, port)).code, QualityGovErrorCode.ForgedClientClaim);

    assert.equal((await evaluateQuarantinePlacement(makeQuarPlaceReq())).code, QualityGovErrorCode.PersistenceUnavailable);

    const ambigPort: IdempotencyPersistencePort = {
      adapterKind: 'test_double',
      durable: false,
      crossProcessSafe: false,
      realPostgresVerified: false,
      async lookup() {
        return {
          status: 'found',
          record: {
            tenantId: 'tenant-alpha',
            operationType: 'warehouse.quality.quarantine_place',
            idempotencyKey: 'idem-q-ambig',
            requestHashSha256: 'e'.repeat(64),
            status: 'commit_ambiguous',
            operationId: 'op-old',
            responseSummaryJson: null,
            createdAtUtc: '2026-12-27T00:00:00Z',
            updatedAtUtc: '2026-12-27T00:00:01Z',
            expiresAtUtc: '2026-12-28T00:00:00Z',
          },
        };
      },
    };
    const ambig = await checkQualityIdempotency({
      tenantId: 'tenant-alpha',
      operationType: 'warehouse.quality.quarantine_place',
      idempotencyKey: 'idem-q-ambig',
      requestHashSha256: 'e'.repeat(64),
      port: ambigPort,
    });
    assert.equal(ambig.allowed, false);
    assert.equal(ambig.reconciliationRequired, true);

    const readiness = inspectQualityGovernanceReadiness();
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.allowsAiStockDisposition, false);
    assert.equal(readiness.nonClaims.executesWriteOff, false);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const forbidden = [
      'process.env',
      'localStorage',
      'sessionStorage',
      'eval(',
      'new Function',
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
    ];
    for (const rel of [
      'src/shared/warehouseQualityContracts.ts',
      'server/warehouse/batchQualityGovernance.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const executable = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
      for (const token of forbidden) {
        assert.equal(
          executable.includes(token),
          false,
          `Forbidden token "${token}" found in ${rel}`,
        );
      }
    }
  });
});
