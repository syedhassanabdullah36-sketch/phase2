import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BATCH_PERMISSIONS, BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { INVENTORY_PERMISSIONS, InventoryReferenceType } from '../src/shared/inventory.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { PurchaseOrderId } from '../src/shared/procurementContracts.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import type {
  DurableIdempotencyRecord,
  IdempotencyPersistencePort,
} from '../src/shared/warehouseReliabilityContracts.ts';
import {
  ReturnGovErrorCode,
  UNRESOLVED_RETURN_POLICY_DECISIONS,
  WAREHOUSE_RETURN_NON_CLAIMS,
  asOfflineReturnSubmissionId,
  asReturnDispositionProposalId,
  asReturnInspectionId,
  asWarehouseReturnLineId,
  asWarehouseReturnSessionId,
  type ReturnCanonicalBindingRef,
  type ReturnInspectionOutcomeRecord,
  type ReturnQuantityAccountingRef,
} from '../src/shared/warehouseReturnContracts.ts';
import { UnavailableDurableIdempotencyAdapter } from '../server/warehouse/reliabilityFoundation.ts';
import {
  evaluateReturnDispositionProposal,
  evaluateReturnReceiptAndInspection,
  evaluateReturnedStockPickability,
  inspectReturnGovernanceReadiness,
  rejectFinancialMutationInWarehouse,
  validateReturnQuantityConservation,
} from '../server/warehouse/reverseLogisticsGovernance.ts';

const TENANT_A: TenantId = 'tenant-a';
const TENANT_B: TenantId = 'tenant-b';
const WH_1 = asWarehouseId('wh-main');
const WH_2 = asWarehouseId('wh-east');
const LOC_RECV = asWarehouseLocationId('loc-recv-1');
const LOC_QUAR = asWarehouseLocationId('loc-quar-1');
const PROD_1 = asProductId('prod-milk-1l');
const BATCH_1 = asBatchId('batch-ret-01');
const UNIT_EA = asUnitId('unit-ea');
const PARTY_CUST = 'party-cust-1' as PartyId;
const PARTY_SUP = 'party-sup-1' as PartyId;
const CUST_1 = 'cust-1' as CustomerId;
const SUP_1 = 'sup-1' as SupplierId;
const SO_1 = 'so-1001' as SalesOrderId;
const PO_1 = 'po-2001' as PurchaseOrderId;
const ACTOR_RECEIVER: ActorId = 'actor-recv-1';
const ACTOR_INSPECTOR: ActorId = 'actor-insp-1';
const ACTOR_APPROVER: ActorId = 'actor-appr-1';
const ACTOR_AI: ActorId = 'actor-ai-1';

function makeTc(tenantId: TenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return { tenantId, source, isolationMode: 'strict_row_scoped' };
}

function makePrincipal(
  actorId: ActorId,
  permissions: AuthPrincipal['permissions'],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { tenantId, actorId, actorKind, roleIds: ['role-wh'], permissions };
}

function makeGrant(allowedWarehouseIds = [WH_1], tenantId: TenantId = TENANT_A): WarehouseAccessGrant {
  return {
    tenantId,
    status: 'explicit_allowlist',
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeLoc(type: WarehouseLocationType, locationId: ReturnType<typeof asWarehouseLocationId>): WarehouseLocationRecord {
  return {
    contractVersion: 'p7.03.v1',
    identity: {
      tenantId: TENANT_A,
      warehouseId: WH_1,
      locationId,
      code: type === WarehouseLocationType.Quarantine ? 'Q-01' : 'R-01',
      name: type,
      type,
      storageClass: WarehouseLocationStorageClass.Ambient,
    },
    hierarchy: {
      parentLocationId: null,
      zoneLabel: null,
      aisleLabel: null,
      rackLabel: null,
      shelfLabel: null,
      binLabel: null,
    },
    capacity: { maxUnitsScaled: null, maxWeightGrams: null, maxCartons: null },
    lifecycle: {
      status: WarehouseLocationStatus.Active,
      version: 1,
      createdAtUtc: '2026-12-01T00:00:00Z',
      updatedAtUtc: '2026-12-01T00:00:00Z',
      updatedByActorId: ACTOR_APPROVER,
      lastStatusReason: null,
    },
    ownership: {
      ownsStockQuantities: false,
      isInventoryLedger: false,
      isReservationAuthority: false,
      enablesWarehousePosting: false,
      aiAuthorityLevel: 'NO_AI',
    },
  } as unknown as WarehouseLocationRecord;
}

function makeCustomerBinding(overrides?: Partial<ReturnCanonicalBindingRef>): ReturnCanonicalBindingRef {
  return {
    flowKind: 'customer_return',
    partyId: PARTY_CUST,
    customerId: CUST_1,
    supplierId: null,
    salesOrderId: SO_1,
    saleId: null,
    invoiceId: null,
    salesReturnId: null,
    salesReturnLineId: null,
    purchaseOrderId: null,
    goodsReceiptId: null,
    originalInventoryTxId: null,
    reservationId: null,
    productId: PROD_1,
    batchId: BATCH_1,
    baseUnitId: UNIT_EA,
    handlingUnitId: null,
    ...overrides,
  };
}

function makeSupplierBinding(overrides?: Partial<ReturnCanonicalBindingRef>): ReturnCanonicalBindingRef {
  return {
    flowKind: 'supplier_return',
    partyId: PARTY_SUP,
    customerId: null,
    supplierId: SUP_1,
    salesOrderId: null,
    saleId: null,
    invoiceId: null,
    salesReturnId: null,
    salesReturnLineId: null,
    purchaseOrderId: PO_1,
    goodsReceiptId: null,
    originalInventoryTxId: null,
    reservationId: null,
    productId: PROD_1,
    batchId: BATCH_1,
    baseUnitId: UNIT_EA,
    handlingUnitId: null,
    ...overrides,
  };
}

function makeQuantities(overrides?: Partial<ReturnQuantityAccountingRef>): ReturnQuantityAccountingRef {
  return {
    expectedQtyScaled: '100000',
    previouslyReceivedQtyScaled: '20000',
    physicallyReceivedQtyScaled: '50000',
    inspectedQtyScaled: '50000',
    acceptedQtyScaled: '30000',
    rejectedQtyScaled: '10000',
    discrepantQtyScaled: '10000',
    overlapFlagDetected: false,
    ...overrides,
  };
}

class FakeDurablePort implements IdempotencyPersistencePort {
  public readonly adapterKind = 'test_double' as const;
  public readonly durable = true;
  public readonly crossProcessSafe = true;
  public readonly realPostgresVerified = false;
  private readonly records = new Map<string, DurableIdempotencyRecord>();

  public async lookup(tenantId: string, operationType: string, idempotencyKey: string) {
    const rec = this.records.get(`${tenantId}::${operationType}::${idempotencyKey}`);
    return rec ? ({ status: 'found', record: rec } as const) : ({ status: 'not_found' } as const);
  }
}

describe('P7.15 — Customer/Supplier Returns & Reverse Logistics', () => {
  it('enforces exact BigInt quantity conservation and anti-double-counting', () => {
    const ok = validateReturnQuantityConservation(makeQuantities());
    assert.equal(ok.valid, true);
    assert.equal(ok.parsed?.uninspected, 0n);
    assert.equal(ok.parsed?.remainingExpected, 30000n);

    // Overlap rejected
    assert.equal(
      validateReturnQuantityConservation(makeQuantities({ overlapFlagDetected: true })).code,
      ReturnGovErrorCode.BucketDoubleCount,
    );

    // Over-receipt rejected
    assert.equal(
      validateReturnQuantityConservation(makeQuantities({ physicallyReceivedQtyScaled: '90000' })).code,
      ReturnGovErrorCode.QuantityConservationViolation,
    );

    // inspected > physicallyReceived rejected
    assert.equal(
      validateReturnQuantityConservation(makeQuantities({ inspectedQtyScaled: '60000' })).code,
      ReturnGovErrorCode.QuantityConservationViolation,
    );

    // accepted + rejected + discrepant !== inspected rejected
    assert.equal(
      validateReturnQuantityConservation(makeQuantities({ acceptedQtyScaled: '35000' })).code,
      ReturnGovErrorCode.QuantityConservationViolation,
    );
  });

  it('governs partial customer returns, multi-outcome inspection, P7.13 expiry guard, and location rules', async () => {
    const port = new FakeDurablePort();
    const receiver = makePrincipal(ACTOR_RECEIVER, [WAREHOUSE_PERMISSIONS.UPDATE]);
    const recvLoc = makeLoc(WarehouseLocationType.Receiving, LOC_RECV);
    const quarLoc = makeLoc(WarehouseLocationType.Quarantine, LOC_QUAR);

    const outcomes: ReturnInspectionOutcomeRecord[] = [
      {
        inspectionId: asReturnInspectionId('ri-1'),
        classification: 'saleable',
        quantityScaled: '30000',
        batchId: BATCH_1,
        expiryDate: '2027-06-01',
        referenceBusinessDateIso: '2026-12-27',
        destinationLocation: recvLoc,
        quarantineCaseId: null,
        inspectedByActorId: ACTOR_INSPECTOR,
        inspectedAtUtc: '2026-12-27T05:40:00Z',
        findingsSummary: 'Intact packaging and valid expiry.',
        evidenceRefId: 'ev-doc-1',
      },
      {
        inspectionId: asReturnInspectionId('ri-2'),
        classification: 'expired',
        quantityScaled: '20000',
        batchId: BATCH_1,
        expiryDate: '2026-11-01',
        referenceBusinessDateIso: '2026-12-27',
        destinationLocation: quarLoc,
        quarantineCaseId: null,
        inspectedByActorId: ACTOR_INSPECTOR,
        inspectedAtUtc: '2026-12-27T05:40:00Z',
        findingsSummary: 'Expired stock routed to quarantine bin.',
        evidenceRefId: 'ev-doc-2',
      },
    ];

    const baseReq = {
      sessionId: asWarehouseReturnSessionId('ret-sess-1'),
      returnLineId: asWarehouseReturnLineId('ret-line-1'),
      idempotencyKey: 'idem-ret-1',
      operationId: 'op-ret-1',
      occurredAtUtc: '2026-12-27T05:41:00Z',
      isOfflineCaptured: true,
      offlineSubmissionId: asOfflineReturnSubmissionId('off-ret-001'),
      tenantContext: makeTc(),
      principal: receiver,
      warehouseAccessGrant: makeGrant(),
      targetTenantId: TENANT_A,
      sourceWarehouseId: null,
      destinationWarehouseId: WH_1,
      binding: makeCustomerBinding(),
      quantities: makeQuantities(),
      receivedByActorId: ACTOR_RECEIVER,
      requireInspectionSod: true,
      inspectionOutcomes: outcomes,
      notes: 'Partial customer return batch.',
    };

    // Valid multi-outcome partial return (with expired -> discrepancy)
    const ok = await evaluateReturnReceiptAndInspection(baseReq, [], port);
    assert.equal(ok.allowed, true);
    assert.equal(ok.resultingStatus, 'discrepancy');
    assert.equal(ok.remainingExpectedQtyScaled, '30000');
    assert.equal(ok.quarantinedQtyScaled, '20000');
    assert.equal(ok.makesStockPickable, false);
    assert.equal(ok.postsStockReceipt, false);
    assert.equal(ok.issuesRefund, false);
    assert.equal(ok.issuesCreditNote, false);
    assert.equal(ok.executesSupplierFinancialSettlement, false);
    assert.equal(ok.warehousePostingEnabled, false);

    // Rejects labelling expired batch as 'saleable' (P7.13 guard)
    const expiredAsSaleable = await evaluateReturnReceiptAndInspection(
      {
        ...baseReq,
        inspectionOutcomes: [
          { ...outcomes[0], expiryDate: '2026-10-01' },
          outcomes[1],
        ],
      },
      [],
      port,
    );
    assert.equal(expiredAsSaleable.allowed, false);
    assert.equal(expiredAsSaleable.code, ReturnGovErrorCode.ExpiryClassificationMismatch);

    // Rejects quarantine/damaged/expired going to non-Quarantine location
    const badLoc = await evaluateReturnReceiptAndInspection(
      {
        ...baseReq,
        inspectionOutcomes: [outcomes[0], { ...outcomes[1], destinationLocation: recvLoc }],
      },
      [],
      port,
    );
    assert.equal(badLoc.allowed, false);
    assert.equal(badLoc.code, ReturnGovErrorCode.LocationIneligible);

    // Rejects SoD violation (inspector == receiver)
    const sodBad = await evaluateReturnReceiptAndInspection(
      {
        ...baseReq,
        inspectionOutcomes: [
          { ...outcomes[0], inspectedByActorId: ACTOR_RECEIVER },
          outcomes[1],
        ],
      },
      [],
      port,
    );
    assert.equal(sodBad.allowed, false);
    assert.equal(sodBad.code, ReturnGovErrorCode.SodViolation);

    // Rejects duplicate offline replay
    const dupOffline = await evaluateReturnReceiptAndInspection(
      baseReq,
      ['off-ret-001'],
      port,
    );
    assert.equal(dupOffline.allowed, false);
    assert.equal(dupOffline.code, ReturnGovErrorCode.DuplicateOfflineReplay);

    // Rejects missing P5/P6 canonical binding
    const badBind = await evaluateReturnReceiptAndInspection(
      { ...baseReq, binding: makeCustomerBinding({ salesOrderId: null, salesReturnId: null }) },
      [],
      port,
    );
    assert.equal(badBind.allowed, false);
    assert.equal(badBind.code, ReturnGovErrorCode.InvalidPartyOrTransactionBinding);

    // Rejects unavailable upstream auth (MW-GAP-10)
    const noGrant = await evaluateReturnReceiptAndInspection(
      { ...baseReq, warehouseAccessGrant: null },
      [],
      port,
    );
    assert.equal(noGrant.allowed, false);
    assert.equal(noGrant.code, ReturnGovErrorCode.UpstreamAuthUnavailable);
  });

  it('prevents uninspected, quarantined, expired, or even saleable returns from becoming pickable automatically', () => {
    assert.equal(
      evaluateReturnedStockPickability({
        classification: 'saleable',
        uninspectedQtyScaled: '1000',
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).code,
      ReturnGovErrorCode.UninspectedPickableForbidden,
    );

    assert.equal(
      evaluateReturnedStockPickability({
        classification: 'quarantine',
        uninspectedQtyScaled: '0',
        batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).code,
      ReturnGovErrorCode.QuarantinedPickableForbidden,
    );

    const evenSaleable = evaluateReturnedStockPickability({
      classification: 'saleable',
      uninspectedQtyScaled: '0',
      batchLifecycleStatus: BatchLifecycleStatus.Active,
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2027-06-01',
    });
    assert.equal(evenSaleable.pickable, false);
    assert.equal(evenSaleable.code, ReturnGovErrorCode.PolicyGateBlocked);
  });

  it('permanently blocks P7 from issuing refunds, credit notes, or supplier financial settlements', () => {
    const r1 = rejectFinancialMutationInWarehouse('refund');
    assert.equal(r1.allowed, false);
    assert.equal(r1.code, ReturnGovErrorCode.FinancialMutationForbidden);
    assert.equal(r1.owningAuthority, 'P6_SalesOrderManagement');

    const r2 = rejectFinancialMutationInWarehouse('credit_note');
    assert.equal(r2.allowed, false);
    assert.equal(r2.code, ReturnGovErrorCode.FinancialMutationForbidden);

    const r3 = rejectFinancialMutationInWarehouse('supplier_settlement');
    assert.equal(r3.allowed, false);
    assert.equal(r3.code, ReturnGovErrorCode.FinancialMutationForbidden);
    assert.equal(r3.owningAuthority, 'Finance_Settlement_Authority');
  });

  it('governs non-posting disposition proposals with NO_AI, SoD, unresolved policies, and P3.3 target', async () => {
    const port = new FakeDurablePort();
    const approver = makePrincipal(ACTOR_APPROVER, [
      BATCH_PERMISSIONS.QUARANTINE,
      BATCH_PERMISSIONS.RELEASE_QUARANTINE,
      BATCH_PERMISSIONS.BLOCK,
      INVENTORY_PERMISSIONS.ADJUST,
    ]);
    const ai = makePrincipal(ACTOR_AI, [BATCH_PERMISSIONS.BLOCK, INVENTORY_PERMISSIONS.ADJUST], ActorKind.AiAgent);

    const baseProp = {
      proposalId: asReturnDispositionProposalId('rdisp-1'),
      sessionId: asWarehouseReturnSessionId('ret-sess-1'),
      returnLineId: asWarehouseReturnLineId('ret-line-1'),
      idempotencyKey: 'idem-rdisp-1',
      operationId: 'op-rdisp-1',
      occurredAtUtc: '2026-12-27T05:45:00Z',
      tenantContext: makeTc(),
      principal: approver,
      warehouseAccessGrant: makeGrant(),
      targetTenantId: TENANT_A,
      warehouseId: WH_1,
      binding: makeSupplierBinding(),
      classification: 'damaged' as const,
      action: 'return_to_supplier_dispatch' as const,
      proposedQtyScaled: '10000',
      batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
      expiryDate: '2027-06-01',
      referenceBusinessDateIso: '2026-12-27',
      inspectionId: asReturnInspectionId('ri-2'),
      inspectorActorId: ACTOR_INSPECTOR,
      initiatorActorId: ACTOR_RECEIVER,
      approvalRefId: 'appr-ret-01',
      ownerWriteOffPolicyApproved: false,
      ownerSupplierReturnPolicyApproved: false,
      reason: 'Damaged batch pending supplier return claim.',
    };

    // AI denied
    assert.equal(
      (await evaluateReturnDispositionProposal({ ...baseProp, principal: ai }, port)).code,
      ReturnGovErrorCode.AiMutationForbidden,
    );

    // Fails closed without durable idempotency
    assert.equal(
      (await evaluateReturnDispositionProposal(
        { ...baseProp, ownerSupplierReturnPolicyApproved: true },
        new UnavailableDurableIdempotencyAdapter(),
      )).code,
      ReturnGovErrorCode.PersistenceUnavailable,
    );

    // Restock blocked pending P6-OD-07
    assert.equal(
      (await evaluateReturnDispositionProposal({ ...baseProp, action: 'restock_to_saleable' }, port)).code,
      ReturnGovErrorCode.PolicyGateBlocked,
    );

    // Unapproved supplier return policy blocked
    assert.equal(
      (await evaluateReturnDispositionProposal(baseProp, port)).code,
      ReturnGovErrorCode.PolicyGateBlocked,
    );

    // Unapproved write-off blocked
    assert.equal(
      (await evaluateReturnDispositionProposal({ ...baseProp, action: 'destroy_write_off' }, port)).code,
      ReturnGovErrorCode.PolicyGateBlocked,
    );

    // Approved non-posting supplier-return proposal stays blocked from posting
    const okProp = await evaluateReturnDispositionProposal(
      { ...baseProp, ownerSupplierReturnPolicyApproved: true },
      port,
    );
    assert.equal(okProp.allowed, true);
    assert.equal(okProp.authorityTarget, 'P3.3_StockLedgerService');
    assert.equal(okProp.referenceType, InventoryReferenceType.Return);
    assert.equal(okProp.postingStatus, 'blocked_warehouse_posting_disabled');
    assert.equal(okProp.postsStockReceipt, false);
    assert.equal(okProp.executesWriteOff, false);
    assert.equal(okProp.issuesRefund, false);
    assert.equal(okProp.issuesCreditNote, false);
    assert.equal(okProp.executesSupplierFinancialSettlement, false);
    assert.equal(okProp.mutatesReservations, false);
    assert.equal(okProp.allowsAiReturnMutations, false);
    assert.equal(okProp.warehousePostingEnabled, false);

    // Forged financial override rejected
    const forged = await evaluateReturnDispositionProposal(
      { ...baseProp, ...({ issueRefund: true } as Record<string, unknown>) },
      port,
    );
    assert.equal(forged.allowed, false);
    assert.equal(forged.code, ReturnGovErrorCode.ForgedClientClaim);

    // Ambiguous commit blocks blind retry
    const ambig = await evaluateReturnDispositionProposal(
      { ...baseProp, priorAttemptAmbiguous: true },
      port,
    );
    assert.equal(ambig.allowed, false);
    assert.equal(ambig.code, ReturnGovErrorCode.ReconciliationRequired);
    assert.equal(ambig.blindRetryPermitted, false);

    const readiness = inspectReturnGovernanceReadiness();
    assert.equal(readiness.nonClaims.solePartyAuthority, WAREHOUSE_RETURN_NON_CLAIMS.solePartyAuthority);
    assert.equal(readiness.unresolvedPolicies.length, UNRESOLVED_RETURN_POLICY_DECISIONS.length);
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
  });

  it('denies cross-tenant and unauthorized warehouse access', async () => {
    const port = new FakeDurablePort();
    const receiver = makePrincipal(ACTOR_RECEIVER, [WAREHOUSE_PERMISSIONS.UPDATE]);
    const cross = await evaluateReturnReceiptAndInspection(
      {
        sessionId: asWarehouseReturnSessionId('ret-sess-x'),
        returnLineId: asWarehouseReturnLineId('ret-line-x'),
        idempotencyKey: 'idem-x',
        operationId: 'op-x',
        occurredAtUtc: '2026-12-27T05:45:00Z',
        isOfflineCaptured: false,
        offlineSubmissionId: null,
        tenantContext: makeTc(TENANT_A),
        principal: receiver,
        warehouseAccessGrant: makeGrant([WH_2], TENANT_A),
        targetTenantId: TENANT_B,
        sourceWarehouseId: null,
        destinationWarehouseId: WH_1,
        binding: makeCustomerBinding(),
        quantities: makeQuantities({ inspectedQtyScaled: '0', acceptedQtyScaled: '0', rejectedQtyScaled: '0', discrepantQtyScaled: '0' }),
        receivedByActorId: ACTOR_RECEIVER,
        requireInspectionSod: true,
        inspectionOutcomes: [],
        notes: null,
      },
      [],
      port,
    );
    assert.equal(cross.allowed, false);
    assert.equal(cross.code, ReturnGovErrorCode.CrossTenantDenied);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const files = [
      resolve(process.cwd(), 'src/shared/warehouseReturnContracts.ts'),
      resolve(process.cwd(), 'server/warehouse/reverseLogisticsGovernance.ts'),
    ];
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
    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      const executableLines = content
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
        })
        .join('\n');
      for (const token of forbidden) {
        assert.equal(
          executableLines.includes(token),
          false,
          `Forbidden token "${token}" found in executable code of ${filePath}`,
        );
      }
    }
  });
});
