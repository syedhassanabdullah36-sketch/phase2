/**
 * P7.07 — Focused Adversarial & Contract Tests for Goods Receiving,
 * Inspection, 9-Category Discrepancy Governance & Non-Posting P3.3 Handover.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  buildP33ReceivingLedgerHandoverIntent,
  checkReceivingSubmissionIdempotency,
  evaluateDiscrepancyResolution,
  evaluateReceivingPlanTransition,
  inspectReceivingReadiness,
  planAndValidateReceivingSession,
} from '../server/warehouse/receivingGovernance.ts';
import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asReceivingSessionId } from '../src/shared/goodsReceiptReceivingContracts.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { asPurchaseOrderId } from '../src/shared/procurementContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import {
  ReceivingDiscrepancyKind,
  ReceivingGovernanceErrorCode,
  type ExpectedDeliverySnapshot,
  type ReceivingObservationLineInput,
  type ReceivingSessionPlanRequest,
} from '../src/shared/warehouseReceivingContracts.ts';
import type { IdempotencyPersistencePort } from '../src/shared/warehouseReliabilityContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const LOC_RCV: WarehouseLocationRecord = Object.freeze({
  contractVersion: 'p7.03.v1',
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false,
  isInventoryLedger: false,
  impliesStockExistsAtLocation: false,
  isPersisted: false,
  enablesWarehousePosting: false,
  identity: Object.freeze({
    locationId: asWarehouseLocationId('loc-rcv-1'),
    tenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    code: 'RCV-01',
    name: 'Receiving Dock 1',
    type: WarehouseLocationType.Receiving,
    storageClass: WarehouseLocationStorageClass.DryFood,
    parentLocationId: null,
    groupLabel: null,
  }),
  lifecycle: Object.freeze({
    status: WarehouseLocationStatus.Active,
    statusReason: null,
    version: 1,
    updatedAtIso: '2026-12-01T00:00:00Z',
    updatedBy: 'user-mgr-2',
  }),
  capacity: Object.freeze({
    maxUnitsScaled: null,
    maxWeightGrams: null,
    maxCartons: null,
  }),
  createdAtIso: '2026-12-01T00:00:00Z',
  createdBy: 'user-mgr-2',
});

const GRANT_MAIN: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const RECEIVER: AuthPrincipal = Object.freeze({
  actorId: 'user-rcv-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['receiver']),
  permissions: Object.freeze([INVENTORY_PERMISSIONS.WRITE]),
});

const MANAGER: AuthPrincipal = Object.freeze({
  actorId: 'user-mgr-2',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_manager']),
  permissions: Object.freeze([INVENTORY_PERMISSIONS.WRITE]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([INVENTORY_PERMISSIONS.WRITE]),
});

const PROD_COLA = asProductId('prod-cola-330');
const UNIT_CAN = asUnitId('unit-can');
const PKG_CTN24 = asPackagingId('pkg-ctn-24');
const SUP_1 = 'sup-fmcg-1' as SupplierId;
const PO_1 = asPurchaseOrderId('po-2026-001');

function makeExpected(overrides: Partial<ExpectedDeliverySnapshot> = {}): ExpectedDeliverySnapshot {
  return {
    expectedDeliveryRefId: 'deliv-ref-1',
    purchaseOrderId: PO_1,
    tenantId: 'tenant-alpha',
    supplierId: SUP_1,
    warehouseId: WH_MAIN,
    allowPartialReceipt: true,
    documentationCompleteRequired: true,
    expectedLines: [
      {
        expectedLineId: 'line-1',
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        expectedPackagingId: PKG_CTN24,
        expectedQtyScaled: '120000', // 5 cartons * 24 cans * 1000
        priorReceivedAcceptedScaled: '0',
        requiresBatchAndExpiry: true,
        expectedBatchNumber: 'LOT-2026-A1',
        expectedExpiryDate: '2027-06-30',
      },
    ],
    ...overrides,
  };
}

function makeObs(overrides: Partial<ReceivingObservationLineInput> = {}): ReceivingObservationLineInput {
  return {
    expectedLineId: 'line-1',
    observedProductId: PROD_COLA,
    observedPackagingId: PKG_CTN24,
    packageCount: '5',
    baseQtyPerPackage: { numerator: '24', denominator: '1' },
    observedQtyScaled: null,
    damagedQtyScaled: '0',
    expiredQtyScaled: '0',
    rejectedWrongItemQtyScaled: '0',
    acceptedProposedQtyScaled: '120000',
    observedBatchNumber: 'LOT-2026-A1',
    observedExpiryDate: '2027-06-30',
    batchId: asBatchId('batch-a1'),
    documentationProvided: true,
    evidenceRefs: ['doc-challan-1'],
    ...overrides,
  };
}

function makeReq(overrides: Partial<ReceivingSessionPlanRequest> = {}): ReceivingSessionPlanRequest {
  return {
    receivingSessionId: asReceivingSessionId('grn-sess-1'),
    idempotencyKey: 'idem-rcv-1',
    operationId: 'op-rcv-1',
    correlationId: 'corr-rcv-1',
    inspectionDateIso: '2026-12-27',
    nearExpiryThresholdDaysPolicy: null,
    tenantContext: TENANT_A,
    principal: RECEIVER,
    warehouseAccessGrant: GRANT_MAIN,
    expectedDelivery: makeExpected(),
    receivingLocation: LOC_RCV,
    observations: [makeObs()],
    priorSessionIds: [],
    ...overrides,
  };
}

describe('P7.07 — Goods Receiving, Inspection & Discrepancy Governance', () => {
  describe('Exact package conversion, clean receipt & non-posting P3.3 handover', () => {
    it('plans clean receipt with exact BigInt conversion and builds non-posting P3.3 handover intent', () => {
      const plan = planAndValidateReceivingSession(makeReq());
      assert.equal(plan.ok, true);
      assert.equal(plan.status, 'inspected');
      assert.equal(plan.totalExpectedRemainingScaled, '120000');
      assert.equal(plan.totalObservedScaled, '120000');
      assert.equal(plan.totalAcceptedProposedScaled, '120000');
      assert.equal(plan.unresolvedDiscrepancyCount, 0);
      assert.equal(plan.canProceedToAcceptanceGate, true);
      assert.equal(plan.isAvailableInventory, false);
      assert.equal(plan.isInventoryPosted, false);
      assert.equal(plan.invokesStockLedgerService, false);
      assert.equal(plan.warehousePostingEnabled, false);
      assert.match(plan.requestHashSha256 ?? '', /^[a-f0-9]{64}$/);

      const handover = buildP33ReceivingLedgerHandoverIntent({
        plan,
        expectedDeliveryRefId: 'deliv-ref-1',
        purchaseOrderId: PO_1,
        tenantId: 'tenant-alpha',
        supplierId: SUP_1,
        warehouseId: WH_MAIN,
      });
      assert.equal(handover.ok, true);
      if (handover.ok) {
        assert.equal(handover.intent.targetAuthority, 'P3.3_StockLedgerService');
        assert.equal(handover.intent.gateFlag, 'WAREHOUSE_POSTING_DISABLED');
        assert.equal(handover.intent.postingEnabled, false);
        assert.equal(handover.intent.invokesStockLedgerService, false);
        assert.equal(handover.intent.isAvailableInventory, false);
        assert.equal(handover.intent.totalAcceptedScaled, '120000');
        assert.equal(Object.isFrozen(handover.intent), true);
      }

      const readiness = inspectReceivingReadiness();
      assert.equal(readiness.nonClaims.isInventoryPosted, false);
      assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    });

    it('rejects non-integral rational package conversion and quantity conservation violations', () => {
      const badConv = planAndValidateReceivingSession(
        makeReq({ observations: [makeObs({ packageCount: '1', baseQtyPerPackage: { numerator: '1', denominator: '3' } })] }),
      );
      assert.equal(badConv.ok, false);
      assert.equal(badConv.code, ReceivingGovernanceErrorCode.InvalidConversion);

      const overAccounted = planAndValidateReceivingSession(
        makeReq({
          observations: [
            makeObs({
              damagedQtyScaled: '24000',
              acceptedProposedQtyScaled: '120000',
            }),
          ],
        }),
      );
      assert.equal(overAccounted.ok, false);
      assert.equal(overAccounted.code, ReceivingGovernanceErrorCode.QuantityConservationViolated);
    });
  });

  describe('Partial & repeated receipts', () => {
    it('tracks remaining expected quantity across partial sessions and blocks when partial receipt disabled', () => {
      const expectedPartial = makeExpected({
        expectedLines: [
          {
            ...makeExpected().expectedLines[0],
            priorReceivedAcceptedScaled: '48000', // 2 cartons already received
          },
        ],
      });
      const secondReceipt = planAndValidateReceivingSession(
        makeReq({
          expectedDelivery: expectedPartial,
          priorSessionIds: [asReceivingSessionId('grn-sess-0')],
          observations: [
            makeObs({
              packageCount: '3',
              acceptedProposedQtyScaled: '72000',
            }),
          ],
        }),
      );
      assert.equal(secondReceipt.ok, true);
      assert.equal(secondReceipt.totalExpectedRemainingScaled, '72000');
      assert.equal(secondReceipt.totalObservedScaled, '72000');
      assert.equal(secondReceipt.unresolvedDiscrepancyCount, 0);

      const disallowedPartial = planAndValidateReceivingSession(
        makeReq({
          expectedDelivery: makeExpected({ allowPartialReceipt: false }),
          observations: [makeObs({ packageCount: '3', acceptedProposedQtyScaled: '72000' })],
        }),
      );
      assert.equal(disallowedPartial.ok, false);
      assert.equal(disallowedPartial.code, ReceivingGovernanceErrorCode.PartialReceiptDisabled);
    });
  });

  describe('All 9 deterministic discrepancy classifications', () => {
    it('classifies short, excess, damaged, expired, near-expiry (explicit policy only), wrong product/pkg, batch/expiry mismatch, missing doc', () => {
      const shortDamaged = planAndValidateReceivingSession(
        makeReq({
          observations: [
            makeObs({
              packageCount: '4', // 96000 vs 120000 expected
              damagedQtyScaled: '24000',
              acceptedProposedQtyScaled: '72000',
              documentationProvided: false,
            }),
          ],
        }),
      );
      assert.equal(shortDamaged.ok, true);
      assert.equal(shortDamaged.status, 'discrepancy');
      assert.equal(shortDamaged.canProceedToAcceptanceGate, false);
      const kinds1 = new Set(shortDamaged.discrepancies.map((d) => d.kind));
      assert.equal(kinds1.has(ReceivingDiscrepancyKind.ShortQuantity), true);
      assert.equal(kinds1.has(ReceivingDiscrepancyKind.DamagedGoods), true);
      assert.equal(kinds1.has(ReceivingDiscrepancyKind.MissingDocumentation), true);

      // Handover blocked while discrepancies are unresolved
      const blockedHandover = buildP33ReceivingLedgerHandoverIntent({
        plan: shortDamaged,
        expectedDeliveryRefId: 'deliv-ref-1',
        purchaseOrderId: PO_1,
        tenantId: 'tenant-alpha',
        supplierId: SUP_1,
        warehouseId: WH_MAIN,
      });
      assert.equal(blockedHandover.ok, false);
      if (!blockedHandover.ok) {
        assert.equal(blockedHandover.code, ReceivingGovernanceErrorCode.UnresolvedDiscrepanciesBlock);
      }

      const excessWrong = planAndValidateReceivingSession(
        makeReq({
          observations: [
            makeObs({
              packageCount: '6', // 144000 vs 120000
              observedProductId: asProductId('prod-other'),
              observedPackagingId: asPackagingId('pkg-wrong'),
              observedBatchNumber: 'LOT-WRONG',
              observedExpiryDate: '2026-12-01', // expired before 2026-12-27
              acceptedProposedQtyScaled: '0',
              rejectedWrongItemQtyScaled: '144000',
            }),
          ],
        }),
      );
      assert.equal(excessWrong.ok, true);
      const kinds2 = new Set(excessWrong.discrepancies.map((d) => d.kind));
      assert.equal(kinds2.has(ReceivingDiscrepancyKind.ExcessQuantity), true);
      assert.equal(kinds2.has(ReceivingDiscrepancyKind.WrongProduct), true);
      assert.equal(kinds2.has(ReceivingDiscrepancyKind.WrongPackaging), true);
      assert.equal(kinds2.has(ReceivingDiscrepancyKind.BatchOrExpiryMismatch), true);
      assert.equal(kinds2.has(ReceivingDiscrepancyKind.ExpiredGoods), true);

      // Near-expiry NOT emitted when policy is null (no invented expiry window!)
      const noPolicy = planAndValidateReceivingSession(
        makeReq({
          inspectionDateIso: '2026-12-27',
          nearExpiryThresholdDaysPolicy: null,
          expectedDelivery: makeExpected({
            expectedLines: [{ ...makeExpected().expectedLines[0], expectedExpiryDate: '2027-01-10' }],
          }),
          observations: [makeObs({ observedExpiryDate: '2027-01-10' })],
        }),
      );
      assert.equal(noPolicy.discrepancies.some((d) => d.kind === ReceivingDiscrepancyKind.NearExpiryGoods), false);

      // Near-expiry IS emitted when explicit policy window is provided
      const withPolicy = planAndValidateReceivingSession(
        makeReq({
          inspectionDateIso: '2026-12-27',
          nearExpiryThresholdDaysPolicy: 30,
          expectedDelivery: makeExpected({
            expectedLines: [{ ...makeExpected().expectedLines[0], expectedExpiryDate: '2027-01-10' }],
          }),
          observations: [makeObs({ observedExpiryDate: '2027-01-10' })],
        }),
      );
      assert.equal(withPolicy.discrepancies.some((d) => d.kind === ReceivingDiscrepancyKind.NearExpiryGoods), true);
    });

    it('refuses to accept wrong-product or fully expired goods, and flags missing batch/expiry', () => {
      const acceptWrong = planAndValidateReceivingSession(
        makeReq({
          observations: [makeObs({ observedProductId: asProductId('prod-wrong'), acceptedProposedQtyScaled: '120000' })],
        }),
      );
      assert.equal(acceptWrong.ok, false);
      assert.equal(acceptWrong.code, ReceivingGovernanceErrorCode.QuantityConservationViolated);

      const missingBatch = planAndValidateReceivingSession(
        makeReq({
          observations: [makeObs({ observedBatchNumber: null, observedExpiryDate: null })],
        }),
      );
      assert.equal(missingBatch.ok, true);
      assert.equal(missingBatch.status, 'discrepancy');
      assert.equal(
        missingBatch.discrepancies.some((d) => d.kind === ReceivingDiscrepancyKind.BatchOrExpiryMismatch),
        true,
      );
    });
  });

  describe('Security, cross-tenant, SoD resolution, transitions & idempotency', () => {
    it('blocks invalid supplier/warehouse/location, cross-tenant, AI, and forged client fields', () => {
      const badLoc = planAndValidateReceivingSession(
        makeReq({
          receivingLocation: {
            ...LOC_RCV,
            lifecycle: { ...LOC_RCV.lifecycle, status: WarehouseLocationStatus.Blocked },
          },
        }),
      );
      assert.equal(badLoc.ok, false);
      assert.equal(badLoc.code, ReceivingGovernanceErrorCode.InvalidLocation);

      const crossTenant = planAndValidateReceivingSession(
        makeReq({ expectedDelivery: makeExpected({ tenantId: 'tenant-beta' }) }),
      );
      assert.equal(crossTenant.ok, false);
      assert.equal(crossTenant.code, ReceivingGovernanceErrorCode.CrossTenantDenied);

      const forged = planAndValidateReceivingSession(
        makeReq({ observations: [{ ...makeObs(), expectedQtyScaled: '999999' } as unknown as ReceivingObservationLineInput] }),
      );
      assert.equal(forged.ok, false);
      assert.equal(forged.code, ReceivingGovernanceErrorCode.ForgedClientClaim);

      const aiRes = planAndValidateReceivingSession(makeReq({ principal: AI_AGENT }));
      assert.equal(aiRes.ok, false);
      assert.equal(aiRes.code, ReceivingGovernanceErrorCode.AiMutationForbidden);

      const badSupplier = planAndValidateReceivingSession(
        makeReq({ expectedDelivery: makeExpected({ supplierId: '' as SupplierId }) }),
      );
      assert.equal(badSupplier.ok, false);
      assert.equal(badSupplier.code, ReceivingGovernanceErrorCode.InvalidSupplierRef);
    });

    it('enforces SoD, approvalRef, and evidence on discrepancy resolution without side effects', () => {
      const plan = planAndValidateReceivingSession(
        makeReq({
          observations: [makeObs({ damagedQtyScaled: '24000', acceptedProposedQtyScaled: '96000' })],
        }),
      );
      const disc = plan.discrepancies[0];
      assert.ok(disc);

      const selfRes = evaluateDiscrepancyResolution({
        tenantContext: TENANT_A,
        principal: RECEIVER,
        warehouseId: WH_MAIN,
        warehouseAccessGrant: GRANT_MAIN,
        discrepancy: disc,
        targetResolution: 'quarantine_pending',
        initiatorActorId: RECEIVER.actorId,
        approvalRefId: 'appr-1',
        evidenceRefs: ['photo-1'],
        reason: 'Damaged cartons moved to quarantine pending inspection.',
      });
      assert.equal(selfRes.allowed, false);
      assert.equal(selfRes.code, ReceivingGovernanceErrorCode.SodViolation);

      const validRes = evaluateDiscrepancyResolution({
        tenantContext: TENANT_A,
        principal: MANAGER,
        warehouseId: WH_MAIN,
        warehouseAccessGrant: GRANT_MAIN,
        discrepancy: disc,
        targetResolution: 'quarantine_pending',
        initiatorActorId: RECEIVER.actorId,
        approvalRefId: 'appr-mgr-1',
        evidenceRefs: ['photo-1'],
        reason: 'Verified damage; quarantine pending supplier claim decision.',
      });
      assert.equal(validRes.allowed, true);
      assert.equal(validRes.executesSupplierReturnOrWriteOff, false);
      assert.equal(validRes.mutatesStockLedger, false);
    });

    it('enforces legal receiving transitions, terminal lock, and fail-closed idempotency/ambiguous checks', async () => {
      assert.equal(
        evaluateReceivingPlanTransition({
          currentStatus: 'draft',
          targetStatus: 'submitted',
          unresolvedDiscrepancyCount: 0,
          hasApprovalRef: false,
        }).allowed,
        true,
      );
      assert.equal(
        evaluateReceivingPlanTransition({
          currentStatus: 'closed',
          targetStatus: 'inspected',
          unresolvedDiscrepancyCount: 0,
          hasApprovalRef: true,
        }).code,
        ReceivingGovernanceErrorCode.TerminalStateLocked,
      );
      assert.equal(
        evaluateReceivingPlanTransition({
          currentStatus: 'inspected',
          targetStatus: 'accepted_pending_posting',
          unresolvedDiscrepancyCount: 1,
          hasApprovalRef: true,
        }).code,
        ReceivingGovernanceErrorCode.UnresolvedDiscrepanciesBlock,
      );

      const plan = planAndValidateReceivingSession(makeReq());
      const unavailIdem = await checkReceivingSubmissionIdempotency(plan, 'tenant-alpha');
      assert.equal(unavailIdem.allowed, false);
      assert.equal(unavailIdem.durableIdempotency, false);
      assert.equal(unavailIdem.code, ReceivingGovernanceErrorCode.PersistenceUnavailable);

      const ambiguousPort: IdempotencyPersistencePort = {
        adapterKind: 'test_double',
        durable: false,
        crossProcessSafe: false,
        realPostgresVerified: false,
        async lookup() {
          return {
            status: 'found',
            record: {
              tenantId: 'tenant-alpha',
              operationType: 'warehouse.receiving.submit',
              idempotencyKey: plan.idempotencyKey,
              requestHashSha256: plan.requestHashSha256 ?? '',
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
      const ambigCheck = await checkReceivingSubmissionIdempotency(plan, 'tenant-alpha', ambiguousPort);
      assert.equal(ambigCheck.allowed, false);
      assert.equal(ambigCheck.reconciliationRequired, true);
    });

    it('rejects hostile input and passes static security/purity hygiene scan', () => {
      const polluted = JSON.parse('{"expectedLineId":"line-1","__proto__":{"x":1}}');
      const res = planAndValidateReceivingSession(makeReq({ observations: [polluted] }));
      assert.equal(res.ok, false);
      assert.equal(res.code, ReceivingGovernanceErrorCode.HostileInput);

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
        'src/shared/warehouseReceivingContracts.ts',
        'server/warehouse/receivingGovernance.ts',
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
});
