import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { asP10BeatMembershipId } from '../src/shared/beatCustomerMembershipContracts.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  asP10CustomerLocationId,
  type P10CustomerReference,
} from '../src/shared/customerGeographyContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryRouteId,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from '../src/shared/deliveryContracts.ts';
import {
  P10SourceDomain,
  asP10CausationId,
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import { asP10FieldVisitId } from '../src/shared/fieldVisitContracts.ts';
import {
  OUTLET_IDENTITY_CONTRACT_VERSION,
  type OutletId,
} from '../src/shared/outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  P10_CROSS_DOMAIN_NON_CLAIMS,
  P10_DOMAIN_OWNERSHIP_MATRIX,
  P10CrossDomainErrorCode,
  asP10IntegrationEventId,
  asP10IntegrationLinkId,
  asP10IntegrationPayloadFingerprint,
  asP10SalesAttributionRefId,
  type P10IntegrationEventEnvelope,
  type P10P11WorkforceIntegrationRef,
  type P10P5CustomerIntegrationRef,
  type P10P6SalesAttributionRef,
  type P10P8DeliveryIntegrationRef,
  type P10P9VanSalesIntegrationRef,
} from '../src/shared/p10CrossDomainIntegrationContracts.ts';
import {
  assertDomainOwnership,
  checkDuplicateExternalFact,
  computeIntegrationEventFingerprint,
  evaluateIntegrationEventIdempotency,
  validateIntegrationEventEnvelope,
  validateP11WorkforceIntegrationRef,
  validateP5CustomerIntegrationRef,
  validateP6SalesAttributionRef,
  validateP8DeliveryIntegrationRef,
  validateP9VanSalesIntegrationRef,
} from '../src/shared/p10CrossDomainIntegrationValidators.ts';
import {
  PARTY_IDENTITY_CONTRACT_VERSION,
  type CustomerId,
  type PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { asP10PublishedPlanId } from '../src/shared/publishedBeatPlanContracts.ts';
import {
  SALES_ORDER_CONTRACT_VERSION,
  type SaleId,
  type SalesOrderId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { P10EmployeeAssignmentSubject } from '../src/shared/territoryAssignmentContracts.ts';
import {
  VAN_SALES_CONTRACT_VERSION,
  type CustomerVisitId,
  type VanSaleRequestId,
  type VanTripId,
} from '../src/shared/vanSalesContracts.ts';

const TENANT_A = 'tenant_alpha' as TenantId;
const TENANT_B = 'tenant_beta' as TenantId;
const ACTOR_EMP = 'actor_rep_01' as ActorId;
const ACTOR_SYS = 'actor_int_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const T_OCC = asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z');
const T_REC = asP10IsoUtcTimestamp('2026-01-19T09:01:00.000Z');
const T_PROC = asP10IsoUtcTimestamp('2026-01-19T09:02:00.000Z');

function makeCustomerRef(
  customerId = 'cust_1001',
  tenantId: TenantId = TENANT_A,
): P10CustomerReference {
  return {
    tenantId,
    tenantSource: 'auth_token',
    partyId: 'pty_cust_01' as PartyId,
    customerId: customerId as CustomerId,
    outletId: `out_${customerId}` as OutletId,
    p5SourceRef: {
      sourceDomain: P10SourceDomain.P5_PartyIdentity,
      sourceEntityType: 'Customer',
      sourceEntityId: customerId,
      tenantId,
      sourceContractVersion: 'p5.2.v1',
      referenceMode: 'read_only_reference',
    },
    ownsCustomerIdentity: false,
    coordinatesEstablishIdentity: false,
  };
}

function makeEmployeeRef(tenantId: TenantId = TENANT_A): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId,
    tenantSource: 'auth_token',
    actorId: ACTOR_EMP,
    partyId: 'pty_emp_01' as PartyId,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'EmployeeRef',
      sourceEntityId: ACTOR_EMP,
      tenantId,
      sourceContractVersion: null,
      referenceMode: 'read_only_reference',
    },
    ownsEmployeeIdentity: false,
    verifiesEmploymentEligibility: false,
    hasCanonicalP11ContractInRepo: false,
    hasCanonicalP5EmployeeId: false,
  };
}

function makeEvent(
  overrides: Partial<P10IntegrationEventEnvelope> = {},
): P10IntegrationEventEnvelope {
  const base: Omit<P10IntegrationEventEnvelope, 'payloadFingerprint'> = {
    contractVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    schemaVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    eventId: asP10IntegrationEventId('ievt_0001'),
    direction: 'INBOUND_TO_P10',
    sourceDomain: 'P6',
    targetDomain: 'P10',
    sourceContractVersion: SALES_ORDER_CONTRACT_VERSION,
    eventType: 'SALES_ORDER_RECORDED',
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    occurredAtUtc: T_OCC,
    recordedAtUtc: T_REC,
    processedAtUtc: null,
    processingStatus: 'OCCURRED_UNPROCESSED',
    failureKind: null,
    failureReason: null,
    payloadSummary: 'Order reference correlated with field visit',
    provenanceSourceRef: 'p6-outbox-001',
    actorId: ACTOR_SYS,
    actorKind: ActorKind.ServiceAccount,
    trace: {
      correlationId: asP10CorrelationId('corr_ievt_0001'),
      causationId: asP10CausationId('caus_ievt_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_ievt_0001'),
    },
    mutatesSourceDomainAuthority: false,
    silentlyDropped: false,
    ...overrides,
  };
  const payloadFingerprint =
    overrides.payloadFingerprint ?? computeIntegrationEventFingerprint(base);
  return { ...base, payloadFingerprint };
}

describe('P10.18 — Cross-Domain Integration Contracts', () => {
  it('enforces non-claims, domain ownership matrix, and P5/P6/P8/P9/P11 reference safety', () => {
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.contractVersion, P10_CROSS_DOMAIN_CONTRACT_VERSION);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.p8DeliveryLockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.p11CanonicalContractInRepo, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.includesEventTransport, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.includesAdapters, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.includesBackgroundJobs, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.createsOrModifiesP5CustomerRecords, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.createsOrPostsP6Transactions, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.createsOrModifiesP8DeliveryRecords, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.createsOrModifiesP9VanSalesRecords, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.inventsP11EmployeeContracts, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.modifiesF6, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_CROSS_DOMAIN_NON_CLAIMS.startsP1019OrLater, false);

    // Ownership matrix checks
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P5.p10MayMutate, false);
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P6.p10MayMutate, false);
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P8.p10MayMutate, false);
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P9.p10MayMutate, false);
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P11.hasCanonicalContractInRepo, false);
    assert.equal(assertDomainOwnership('P10', 'field_visits', true).ok, true);
    assert.equal(
      assertDomainOwnership('P5', 'customer_identity', true).errors[0].code,
      P10CrossDomainErrorCode.OwnershipViolation,
    );
    assert.equal(
      assertDomainOwnership('P6', 'sales_orders', true).errors[0].code,
      P10CrossDomainErrorCode.OwnershipViolation,
    );
    assert.equal(
      assertDomainOwnership('P8', 'delivery_proof', true).errors[0].code,
      P10CrossDomainErrorCode.OwnershipViolation,
    );
    assert.equal(
      assertDomainOwnership('P9', 'van_sales', true).errors[0].code,
      P10CrossDomainErrorCode.OwnershipViolation,
    );

    // P5 customer integration ref
    const p5Ref: P10P5CustomerIntegrationRef = {
      linkId: asP10IntegrationLinkId('ilnk_p5_01'),
      tenantId: TENANT_A,
      customerRef: makeCustomerRef(),
      locationId: asP10CustomerLocationId('cloc_1001'),
      customerStatusSnapshot: 'ACTIVE',
      referenceState: 'ACTIVE',
      p5PartyContractVersion: PARTY_IDENTITY_CONTRACT_VERSION,
      p5OutletContractVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
      p5IsSoleCustomerAuthority: true,
      p10CreatesOrModifiesCustomer: false,
    };
    assert.equal(validateP5CustomerIntegrationRef(p5Ref, TENANT_A).ok, true);
    assert.equal(
      validateP5CustomerIntegrationRef({ ...p5Ref, referenceState: 'RETIRED' }, TENANT_A).errors[0]
        .code,
      P10CrossDomainErrorCode.StaleOrRetiredReference,
    );
    assert.equal(
      validateP5CustomerIntegrationRef({ ...p5Ref, p10CreatesOrModifiesCustomer: true }, TENANT_A)
        .errors[0].code,
      P10CrossDomainErrorCode.OwnershipViolation,
    );

    // P6 sales attribution ref
    const p6Ok: P10P6SalesAttributionRef = {
      attributionRefId: asP10SalesAttributionRefId('satr_0001'),
      tenantId: TENANT_A,
      publicationId: asP10PublishedPlanId('ppln_0001'),
      visitId: asP10FieldVisitId('fvst_0001'),
      customerRef: makeCustomerRef(),
      fieldActivityKind: 'COMPLETED_VISIT',
      commercialOutcomeKind: 'SALE',
      salesOrderId: 'so_0001' as SalesOrderId,
      saleId: 'sale_0001' as SaleId,
      invoiceId: null,
      salesReturnId: null,
      correlationId: asP10CorrelationId('corr_p6_0001'),
      p6ContractVersion: SALES_ORDER_CONTRACT_VERSION,
      p6Authoritative: true,
      p10CreatesOrPostsP6Transaction: false,
      visitImpliesOrderOrSale: false,
    };
    assert.equal(validateP6SalesAttributionRef(p6Ok, TENANT_A).ok, true);
    const falseSale = validateP6SalesAttributionRef(
      { ...p6Ok, fieldActivityKind: 'PLANNED_VISIT' },
      TENANT_A,
    );
    assert.equal(falseSale.ok, false);
    assert.ok(
      falseSale.errors.some((e) => e.code === P10CrossDomainErrorCode.FalseSalesAttribution),
    );

    // P8 delivery integration ref
    const p8Ok: P10P8DeliveryIntegrationRef = {
      linkId: asP10IntegrationLinkId('ilnk_p8_01'),
      tenantId: TENANT_A,
      visitId: asP10FieldVisitId('fvst_0001'),
      customerRef: makeCustomerRef(),
      deliveryRouteId: 'droute_01' as DeliveryRouteId,
      deliveryTripId: 'dtrip_01' as DeliveryTripId,
      deliveryTripStopId: 'dstop_01' as DeliveryTripStopId,
      deliveryOutcomeRef: 'pod_0001',
      evidenceDistinction: 'DELIVERY_PROOF',
      p8ContractVersion: DELIVERY_CONTRACT_VERSION,
      preservedLockSubTier: DELIVERY_LOCK_SUB_TIER,
      p8Authoritative: true,
      p10CreatesOrModifiesDeliveryOrReturn: false,
      fieldVisitEqualsDeliveryProof: false,
    };
    assert.equal(validateP8DeliveryIntegrationRef(p8Ok, TENANT_A).ok, true);
    const confusedDeliv = validateP8DeliveryIntegrationRef(
      { ...p8Ok, fieldVisitEqualsDeliveryProof: true, deliveryOutcomeRef: null },
      TENANT_A,
    );
    assert.equal(confusedDeliv.ok, false);
    assert.ok(
      confusedDeliv.errors.some((e) => e.code === P10CrossDomainErrorCode.DeliveryVisitConfusion),
    );

    // P9 van-sales integration ref
    const p9MemOnly: P10P9VanSalesIntegrationRef = {
      linkId: asP10IntegrationLinkId('ilnk_p9_01'),
      tenantId: TENANT_A,
      membershipId: asP10BeatMembershipId('bmbr_0001'),
      visitId: null,
      customerRef: makeCustomerRef(),
      vanTripId: 'vtrip_01' as VanTripId,
      vanCustomerVisitId: 'vcv_01' as CustomerVisitId,
      vanSaleRequestId: null,
      vanReturnRequestId: null,
      vanDeliveryLinkId: null,
      distinction: 'SERVICING_MEMBERSHIP_ONLY',
      p9ContractVersion: VAN_SALES_CONTRACT_VERSION,
      p9Authoritative: true,
      p10CreatesVanTransactionOrInventoryFact: false,
      membershipImpliesVanService: false,
    };
    assert.equal(validateP9VanSalesIntegrationRef(p9MemOnly, TENANT_A).ok, true);
    const badVan = validateP9VanSalesIntegrationRef(
      { ...p9MemOnly, vanSaleRequestId: 'vsr_0001' as VanSaleRequestId },
      TENANT_A,
    );
    assert.equal(badVan.ok, false);
    assert.ok(
      badVan.errors.some((e) => e.code === P10CrossDomainErrorCode.VanMembershipConfusion),
    );

    // P11 workforce integration ref (unresolved upstream contract)
    const p11Ok: P10P11WorkforceIntegrationRef = {
      linkId: asP10IntegrationLinkId('ilnk_p11_01'),
      tenantId: TENANT_A,
      employeeRef: makeEmployeeRef(),
      referenceState: 'UNRESOLVED_EXTERNAL_REF',
      p11Authoritative: true,
      hasCanonicalP11ContractInRepo: false,
      hasCanonicalP5EmployeeId: false,
      p10InventsEmployeeAttributes: false,
    };
    assert.equal(validateP11WorkforceIntegrationRef(p11Ok, TENANT_A).ok, true);
    const inventedP11 = validateP11WorkforceIntegrationRef(
      { ...p11Ok, hasCanonicalP11ContractInRepo: true, p10InventsEmployeeAttributes: true },
      TENANT_A,
    );
    assert.equal(inventedP11.ok, false);
    assert.ok(
      inventedP11.errors.some((e) => e.code === P10CrossDomainErrorCode.UnsupportedP11Contract),
    );
  });

  it('validates event envelopes, idempotency, duplicate external facts, hostile inputs, purity, and barrel isolation', () => {
    const evt = makeEvent();
    assert.equal(validateIntegrationEventEnvelope(evt, TENANT_A).ok, true);

    const processed = makeEvent({
      eventId: asP10IntegrationEventId('ievt_0002'),
      processingStatus: 'PROCESSED',
      processedAtUtc: T_PROC,
    });
    assert.equal(validateIntegrationEventEnvelope(processed, TENANT_A).ok, true);

    const outbound = makeEvent({
      eventId: asP10IntegrationEventId('ievt_0003'),
      direction: 'OUTBOUND_FROM_P10',
      sourceDomain: 'P10',
      targetDomain: 'P6',
      sourceContractVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
      eventType: 'FIELD_VISIT_COMPLETED',
    });
    assert.equal(validateIntegrationEventEnvelope(outbound, TENANT_A).ok, true);

    const p11Inbound = makeEvent({
      eventId: asP10IntegrationEventId('ievt_0004'),
      direction: 'INBOUND_TO_P10',
      sourceDomain: 'P11',
      targetDomain: 'P10',
      sourceContractVersion: null,
      eventType: 'WORKFORCE_STATUS_SIGNAL',
    });
    assert.equal(validateIntegrationEventEnvelope(p11Inbound, TENANT_A).ok, true);

    // Retryable failure requires matching failureKind & failureReason
    const retryFail = makeEvent({
      eventId: asP10IntegrationEventId('ievt_0005'),
      processingStatus: 'RETRYABLE_FAILURE',
      failureKind: 'RETRYABLE',
      failureReason: 'Downstream endpoint unavailable',
    });
    assert.equal(validateIntegrationEventEnvelope(retryFail, TENANT_A).ok, true);

    // Idempotency: ACCEPTED_NEW, EXACT_DUPLICATE_NOOP, CONFLICTING_PAYLOAD_REUSE
    const acc = evaluateIntegrationEventIdempotency(evt, [], TENANT_A);
    assert.equal(acc.ok, true);
    assert.equal(acc.value.outcome, 'ACCEPTED_NEW');

    const dup = evaluateIntegrationEventIdempotency(evt, [evt], TENANT_A);
    assert.equal(dup.ok, true);
    assert.equal(dup.value.outcome, 'EXACT_DUPLICATE_NOOP');
    assert.equal(dup.value.shouldApply, false);

    const conflict = evaluateIntegrationEventIdempotency(
      makeEvent({ eventId: evt.eventId, payloadSummary: 'Tampered payload reuse' }),
      [evt],
      TENANT_A,
    );
    assert.equal(conflict.ok, true);
    assert.equal(conflict.value.outcome, 'CONFLICTING_PAYLOAD_REUSE');
    assert.equal(conflict.value.shouldApply, false);

    // Duplicate external facts rejected for P8 and P9
    assert.equal(
      checkDuplicateExternalFact('P8_DELIVERY_OR_RETURN', 'pod_0001', ['pod_0001']).outcome,
      'DUPLICATE_DELIVERY_OR_RETURN_FACT',
    );
    assert.equal(
      checkDuplicateExternalFact('P9_VAN_SALES', 'vsr_0001', ['vsr_0001']).outcome,
      'DUPLICATE_VAN_SALES_FACT',
    );
    assert.equal(
      checkDuplicateExternalFact('P9_VAN_SALES', 'vsr_0002', ['vsr_0001']).outcome,
      'ACCEPTED_NEW',
    );

    // Multi-error invalid envelope
    const badEvt = validateIntegrationEventEnvelope(
      {
        ...evt,
        contractVersion: 'p10.99.v1',
        eventId: 'bad_id',
        tenantId: TENANT_B,
        direction: 'OUTBOUND_FROM_P10',
        sourceDomain: 'P11',
        targetDomain: 'P6',
        sourceContractVersion: 'p11.1.v1',
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        occurredAtUtc: T_PROC,
        recordedAtUtc: T_REC,
        processingStatus: 'OCCURRED_UNPROCESSED',
        processedAtUtc: T_PROC,
        mutatesSourceDomainAuthority: true,
        silentlyDropped: true,
        payloadFingerprint: asP10IntegrationPayloadFingerprint('bad-fp'),
      },
      TENANT_A,
    );
    assert.equal(badEvt.ok, false);
    const codes = new Set(badEvt.errors.map((e) => e.code));
    assert.ok(codes.has(P10CrossDomainErrorCode.UnsupportedContractVersion));
    assert.ok(codes.has(P10CrossDomainErrorCode.InvalidIdentifier));
    assert.ok(codes.has(P10CrossDomainErrorCode.CrossTenantReference));
    assert.ok(codes.has(P10CrossDomainErrorCode.WrongSourceDomain));
    assert.ok(codes.has(P10CrossDomainErrorCode.UnsupportedP11Contract));
    assert.ok(codes.has(P10CrossDomainErrorCode.AiActorForbidden));
    assert.ok(codes.has(P10CrossDomainErrorCode.TimestampContradiction));
    assert.ok(codes.has(P10CrossDomainErrorCode.InvalidProcessingState));
    assert.ok(codes.has(P10CrossDomainErrorCode.AuthorityBoundaryViolation));
    assert.ok(codes.has(P10CrossDomainErrorCode.PayloadFingerprintMismatch));

    // Tampered valid-format fingerprint rejected
    const badFp = validateIntegrationEventEnvelope(
      {
        ...evt,
        payloadFingerprint: asP10IntegrationPayloadFingerprint('ifp_0123456789abcdef'),
      },
      TENANT_A,
    );
    assert.equal(badFp.ok, false);
    assert.ok(
      badFp.errors.some((e) => e.code === P10CrossDomainErrorCode.PayloadFingerprintMismatch),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref, symbol key
    const protoHostile: Record<string, unknown> = { ...evt };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateIntegrationEventEnvelope(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10CrossDomainErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...evt };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateIntegrationEventEnvelope(getterHostile, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...evt };
    circHostile.self = circHostile;
    assert.equal(
      validateIntegrationEventEnvelope(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10CrossDomainErrorCode.HostileInput,
      ),
      true,
    );

    const symHostile: Record<PropertyKey, unknown> = { ...evt, [Symbol('evil')]: 1 };
    assert.equal(
      validateIntegrationEventEnvelope(symHostile, TENANT_A).errors.some(
        (e) => e.code === P10CrossDomainErrorCode.HostileInput,
      ),
      true,
    );

    // Static purity scan
    const forbidden = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'parseFloat(',
      'process.env',
      'require(',
      'node:fs',
      'node:crypto',
      'fetch(',
    ];
    for (const filePath of [
      'src/shared/p10CrossDomainIntegrationContracts.ts',
      'src/shared/p10CrossDomainIntegrationValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('p10CrossDomainIntegration'), false);
    assert.equal(barrel.includes('P10_CROSS_DOMAIN'), false);
  });
});
