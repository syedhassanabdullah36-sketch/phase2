import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { asP10BeatMembershipId } from '../src/shared/beatCustomerMembershipContracts.ts';
import { asP10BeatVersionId } from '../src/shared/beatDefinitionContracts.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  asP10CustomerLocationId,
  type P10CustomerReference,
} from '../src/shared/customerGeographyContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from '../src/shared/deliveryContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10CausationId,
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10TerritoryId,
  asP10TerritoryVersionId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  asP10FieldVisitId,
  asP10FieldVisitVersionId,
} from '../src/shared/fieldVisitContracts.ts';
import {
  OUTLET_IDENTITY_CONTRACT_VERSION,
  type OutletId,
} from '../src/shared/outletIdentityContracts.ts';
import {
  asP10IntegrationLinkId,
  asP10SalesAttributionRefId,
  type P10P11WorkforceIntegrationRef,
  type P10P5CustomerIntegrationRef,
  type P10P6SalesAttributionRef,
} from '../src/shared/p10CrossDomainIntegrationContracts.ts';
import {
  PARTY_IDENTITY_CONTRACT_VERSION,
  type CustomerId,
  type PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import {
  asP10PublishedPlanId,
  asP10PublishedPlanVersionId,
} from '../src/shared/publishedBeatPlanContracts.ts';
import {
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  P10_SALES_ATTRIBUTION_NON_CLAIMS,
  P10SalesAttributionErrorCode,
  asP10AttributionFingerprint,
  asP10SalesAttributionId,
  asP10SalesAttributionVersionId,
  type P10AuthoritativeExternalFactRef,
  type P10SalesAttributionInput,
  type P10SalesAttributionRecord,
  type P10TerritoryOwnershipCandidate,
  type P10VisitCandidateRef,
} from '../src/shared/salesAttributionContracts.ts';
import {
  computeAttributionFingerprint,
  evaluateDuplicateAttribution,
  evaluateSalesAttribution,
  validateAttributionSupersession,
  validateExternalFactRef,
  validateSalesAttributionRecord,
} from '../src/shared/salesAttributionValidators.ts';
import {
  SALES_ORDER_CONTRACT_VERSION,
  type SaleId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asP10TerritoryAssignmentId,
  asP10TerritoryAssignmentVersionId,
  type P10EmployeeAssignmentSubject,
} from '../src/shared/territoryAssignmentContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from '../src/shared/vanSalesContracts.ts';

const TENANT_A = 'tenant_alpha' as TenantId;
const TENANT_B = 'tenant_beta' as TenantId;
const ACTOR_REP = 'actor_rep_01' as ActorId;
const ACTOR_SUP = 'actor_sup_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const T_FROM = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_TO = asP10IsoUtcTimestamp('2026-02-01T00:00:00.000Z');
const T_TX_OCC = asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z');
const T_TX_REC = asP10IsoUtcTimestamp('2026-01-19T10:02:00.000Z');
const T_EVAL = asP10IsoUtcTimestamp('2026-01-19T10:05:00.000Z');
const T_REC = asP10IsoUtcTimestamp('2026-01-19T10:06:00.000Z');
const T_REC_2 = asP10IsoUtcTimestamp('2026-01-20T08:00:00.000Z');

function makeCustomerRef(tenantId: TenantId = TENANT_A): P10CustomerReference {
  return {
    tenantId,
    tenantSource: 'auth_token',
    partyId: 'pty_cust_01' as PartyId,
    customerId: 'cust_1001' as CustomerId,
    outletId: 'out_cust_1001' as OutletId,
    p5SourceRef: {
      sourceDomain: P10SourceDomain.P5_PartyIdentity,
      sourceEntityType: 'Customer',
      sourceEntityId: 'cust_1001',
      tenantId,
      sourceContractVersion: PARTY_IDENTITY_CONTRACT_VERSION,
      referenceMode: 'read_only_reference',
    },
    ownsCustomerIdentity: false,
    coordinatesEstablishIdentity: false,
  };
}

function makeP5Ref(
  overrides: Partial<P10P5CustomerIntegrationRef> = {},
): P10P5CustomerIntegrationRef {
  return {
    linkId: asP10IntegrationLinkId('ilnk_p5_001'),
    tenantId: TENANT_A,
    customerRef: makeCustomerRef(TENANT_A),
    locationId: asP10CustomerLocationId('cloc_001'),
    customerStatusSnapshot: 'ACTIVE',
    referenceState: 'ACTIVE',
    p5PartyContractVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    p5OutletContractVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    p5IsSoleCustomerAuthority: true,
    p10CreatesOrModifiesCustomer: false,
    ...overrides,
  };
}

function makeEmployeeRef(tenantId: TenantId = TENANT_A): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId,
    tenantSource: 'auth_token',
    actorId: ACTOR_REP,
    partyId: 'pty_emp_01' as PartyId,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'EmployeeRef',
      sourceEntityId: ACTOR_REP,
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

function makeP11Ref(tenantId: TenantId = TENANT_A): P10P11WorkforceIntegrationRef {
  return {
    linkId: asP10IntegrationLinkId('ilnk_p11_001'),
    tenantId,
    employeeRef: makeEmployeeRef(tenantId),
    referenceState: 'UNRESOLVED_EXTERNAL_REF',
    p11Authoritative: true,
    hasCanonicalP11ContractInRepo: false,
    hasCanonicalP5EmployeeId: false,
    p10InventsEmployeeAttributes: false,
  };
}

function makeP6Ref(tenantId: TenantId = TENANT_A): P10P6SalesAttributionRef {
  return {
    attributionRefId: asP10SalesAttributionRefId('satr_0001'),
    tenantId,
    publicationId: asP10PublishedPlanId('ppln_0001'),
    visitId: asP10FieldVisitId('fvst_0001'),
    customerRef: makeCustomerRef(tenantId),
    fieldActivityKind: 'COMPLETED_VISIT',
    commercialOutcomeKind: 'SALE',
    salesOrderId: null,
    saleId: 'sale_1001' as SaleId,
    invoiceId: null,
    salesReturnId: null,
    correlationId: asP10CorrelationId('corr_attr_0001'),
    p6ContractVersion: SALES_ORDER_CONTRACT_VERSION,
    p6Authoritative: true,
    p10CreatesOrPostsP6Transaction: false,
    visitImpliesOrderOrSale: false,
  };
}

function makeP6Fact(
  overrides: Partial<P10AuthoritativeExternalFactRef> = {},
): P10AuthoritativeExternalFactRef {
  return {
    tenantId: TENANT_A,
    sourceDomain: 'P6',
    factKind: 'SALE',
    externalFactId: 'sale_1001',
    sourceContractVersion: SALES_ORDER_CONTRACT_VERSION,
    occurredAtUtc: T_TX_OCC,
    recordedAtUtc: T_TX_REC,
    transactionPeriodKey: '2026-01',
    provenanceSourceRef: 'p6-ledger-001',
    originalExternalFactRef: null,
    correlatedPeerFactRef: null,
    p10MutatesSourceFact: false,
    p10ReinterpretsSourceFact: false,
    ...overrides,
  };
}

function makeP9Fact(
  overrides: Partial<P10AuthoritativeExternalFactRef> = {},
): P10AuthoritativeExternalFactRef {
  return {
    tenantId: TENANT_A,
    sourceDomain: 'P9',
    factKind: 'VAN_SALE',
    externalFactId: 'vsale_2001',
    sourceContractVersion: VAN_SALES_CONTRACT_VERSION,
    occurredAtUtc: T_TX_OCC,
    recordedAtUtc: T_TX_REC,
    transactionPeriodKey: '2026-01',
    provenanceSourceRef: 'p9-van-001',
    originalExternalFactRef: null,
    correlatedPeerFactRef: null,
    p10MutatesSourceFact: false,
    p10ReinterpretsSourceFact: false,
    ...overrides,
  };
}

function makeTerritoryCandidate(
  overrides: Partial<P10TerritoryOwnershipCandidate> = {},
): P10TerritoryOwnershipCandidate {
  return {
    tenantId: TENANT_A,
    territoryId: asP10TerritoryId('ter_north'),
    territoryVersionId: asP10TerritoryVersionId('terv_0001'),
    assignmentId: asP10TerritoryAssignmentId('tasg_0001'),
    assignmentVersionId: asP10TerritoryAssignmentVersionId('tasv_0001'),
    assignmentRole: 'sales_rep',
    classification: 'PRIMARY',
    lifecycleStatus: 'ACTIVE',
    effectiveInterval: { validFromUtc: T_FROM, validToUtc: T_TO },
    revenueCounted: true,
    ...overrides,
  };
}

function makeVisitCandidate(
  overrides: Partial<P10VisitCandidateRef> = {},
): P10VisitCandidateRef {
  return {
    tenantId: TENANT_A,
    visitId: asP10FieldVisitId('fvst_0001'),
    visitVersionId: asP10FieldVisitVersionId('fvsv_0001'),
    publicationId: asP10PublishedPlanId('ppln_0001'),
    publicationVersionId: asP10PublishedPlanVersionId('pplv_0001'),
    beatId: asP10BeatId('beat_0001'),
    beatVersionId: asP10BeatVersionId('bver_0001'),
    territoryId: asP10TerritoryId('ter_north'),
    customerId: 'cust_1001',
    visitStatus: 'COMPLETED',
    explicitlyLinkedToFact: true,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<P10SalesAttributionInput> = {},
): P10SalesAttributionInput {
  return {
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    stageKind: 'CONFIRMED_SALE',
    scenarioKind: 'STANDARD_SINGLE_VISIT',
    isHistoricalSnapshot: false,
    historicalPeriodAdjustmentApproved: false,
    delayThresholdSeconds: 3600,
    delayReason: null,
    externalFact: makeP6Fact(),
    claimedPeerExternalFacts: [],
    dimensions: {
      customerRef: makeCustomerRef(TENANT_A),
      territoryId: asP10TerritoryId('ter_north'),
      territoryVersionId: asP10TerritoryVersionId('terv_0001'),
      territoryAssignmentId: asP10TerritoryAssignmentId('tasg_0001'),
      territoryAssignmentVersionId: asP10TerritoryAssignmentVersionId('tasv_0001'),
      territoryLifecycleStatus: 'ACTIVE',
      currentTerritoryVersionId: asP10TerritoryVersionId('terv_0001'),
      beatId: asP10BeatId('beat_0001'),
      beatVersionId: asP10BeatVersionId('bver_0001'),
      beatLifecycleStatus: 'ACTIVE',
      currentBeatVersionId: asP10BeatVersionId('bver_0001'),
      beatMembershipId: asP10BeatMembershipId('bmem_0001'),
      responsibleEmployeeRef: makeEmployeeRef(TENANT_A),
      assignmentClassification: 'PRIMARY',
      visitId: asP10FieldVisitId('fvst_0001'),
      visitVersionId: asP10FieldVisitVersionId('fvsv_0001'),
      visitStatusAtAttribution: 'COMPLETED',
      publicationId: asP10PublishedPlanId('ppln_0001'),
      publicationVersionId: asP10PublishedPlanVersionId('pplv_0001'),
      transactionSource: 'P6_DIRECT_SALE',
      effectiveInterval: { validFromUtc: T_FROM, validToUtc: T_TO },
      transactionOccurredAtUtc: T_TX_OCC,
      transactionRecordedAtUtc: T_TX_REC,
      transactionPeriodKey: '2026-01',
      attributionPeriodKey: '2026-01',
      revenueCounted: true,
    },
    domainRefs: {
      p5CustomerRef: makeP5Ref(),
      p6SalesRef: makeP6Ref(),
      p8DeliveryRef: null,
      p9VanSalesRef: null,
      p11WorkforceRef: makeP11Ref(),
    },
    territoryCandidates: [makeTerritoryCandidate()],
    visitCandidates: [makeVisitCandidate()],
    evidenceRefs: ['ev_p6_sale_1001', 'ev_visit_0001'],
    evaluatedAtUtc: T_EVAL,
    actorId: ACTOR_SUP,
    actorKind: ActorKind.HumanUser,
    trace: {
      correlationId: asP10CorrelationId('corr_attr_0001'),
      causationId: asP10CausationId('caus_attr_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_attr_0001'),
    },
    ...overrides,
  };
}

function makeRecord(
  overrides: Partial<P10SalesAttributionRecord> = {},
): P10SalesAttributionRecord {
  const input = makeInput();
  const base: Omit<P10SalesAttributionRecord, 'decisionFingerprint'> = {
    contractVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    attributionId: asP10SalesAttributionId('attr_0001'),
    attributionVersionId: asP10SalesAttributionVersionId('attv_0001'),
    supersedesAttributionVersionId: null,
    revisionNumber: 1,
    decisionStatus: 'ACTIVE',
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    stageKind: input.stageKind,
    scenarioKind: input.scenarioKind,
    outcome: 'VALID_ATTRIBUTED',
    externalFact: input.externalFact,
    dimensions: input.dimensions,
    domainRefs: input.domainRefs,
    findings: [],
    evidenceRefs: input.evidenceRefs,
    correctionReason: null,
    correctionSourceRef: null,
    evaluatedAtUtc: T_EVAL,
    recordedAtUtc: T_REC,
    actorId: ACTOR_SUP,
    actorKind: ActorKind.HumanUser,
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:abcdef12'),
      updatedAtUtc: T_REC,
      updatedByActorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    },
    trace: input.trace,
    preservesOriginalDecision: true,
    preservesEvidenceHistory: true,
    mutatesSourceDomainRecords: false,
    autoResolvedConflict: false,
    infersSaleFromVisitWithoutEvidence: false,
    ...overrides,
  };
  return {
    ...base,
    decisionFingerprint: overrides.decisionFingerprint ?? computeAttributionFingerprint(base),
  };
}

describe('P10.19 Sales Attribution & Cross-Domain Consistency Contracts', () => {
  it('enforces non-claims, valid attribution, P11 transparency, and stage separation', () => {
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.contractVersion, 'p10.19.v1');
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.p8DeliveryLockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.p11CanonicalContractInRepo, false);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.createsOrPostsTransactions, false);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.autoResolvesConflicts, false);
    assert.equal(P10_SALES_ATTRIBUTION_NON_CLAIMS.startsP1020OrLater, false);

    // Valid attribution passes and emits informational unresolved P11 finding
    const validRes = evaluateSalesAttribution(makeInput(), TENANT_A);
    assert.equal(validRes.ok, true);
    if (validRes.ok) {
      assert.equal(validRes.value.outcome, 'VALID_ATTRIBUTED');
      assert.equal(validRes.value.autoResolvedConflict, false);
      assert.equal(validRes.value.mutatesSourceDomainRecords, false);
      assert.ok(validRes.value.findings.some((f) => f.findingCode === 'UNRESOLVED_P11_EMPLOYEE_REF'));
    }

    // False visit-to-sale inference rejected for PLANNED_VISIT and COMPLETED_VISIT
    for (const stage of ['ORDER_CREATED', 'CONFIRMED_SALE', 'INVOICE_ISSUED', 'DELIVERY_EXECUTED', 'RETURN_RECORDED'] as const) {
      const noFactRes = evaluateSalesAttribution(
        makeInput({ stageKind: stage, externalFact: null }),
        TENANT_A,
      );
      assert.equal(noFactRes.ok, false);
      if (!noFactRes.ok) {
        assert.ok(
          noFactRes.errors.some((e) => e.code === P10SalesAttributionErrorCode.FalseStageInference),
        );
      }
    }

    const activityWithTxRes = evaluateSalesAttribution(
      makeInput({ stageKind: 'COMPLETED_VISIT', externalFact: null }),
      TENANT_A,
    );
    assert.equal(activityWithTxRes.ok, false);
    if (!activityWithTxRes.ok) {
      assert.ok(
        activityWithTxRes.errors.some(
          (e) => e.code === P10SalesAttributionErrorCode.FalseStageInference,
        ),
      );
    }

    // Cross-tenant rejection & AI actor rejection
    const crossTenantRes = evaluateSalesAttribution(makeInput({ tenantId: TENANT_B }), TENANT_A);
    assert.equal(crossTenantRes.ok, false);
    if (!crossTenantRes.ok) {
      assert.ok(
        crossTenantRes.errors.some(
          (e) => e.code === P10SalesAttributionErrorCode.CrossTenantReference,
        ),
      );
    }

    const aiRes = evaluateSalesAttribution(
      makeInput({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      TENANT_A,
    );
    assert.equal(aiRes.ok, false);
    if (!aiRes.ok) {
      assert.ok(aiRes.errors.some((e) => e.code === P10SalesAttributionErrorCode.AiActorForbidden));
    }

    // P8 delivery cannot independently be revenueCounted
    const p8RevenueRes = evaluateSalesAttribution(
      makeInput({
        stageKind: 'DELIVERY_EXECUTED',
        externalFact: makeP6Fact({
          sourceDomain: 'P8',
          factKind: 'DELIVERY_TRIP_STOP',
          externalFactId: 'dtstp_001',
          sourceContractVersion: DELIVERY_CONTRACT_VERSION,
        }),
      }),
      TENANT_A,
    );
    assert.equal(p8RevenueRes.ok, false);
    if (!p8RevenueRes.ok) {
      assert.ok(
        p8RevenueRes.errors.some(
          (e) => e.code === P10SalesAttributionErrorCode.OwnershipViolation,
        ),
      );
    }
  });

  it('detects conflicts, ambiguity, stale versions, delays, returns, and P9/P6 conflicts without silent resolution', () => {
    // 1. Conflicting PRIMARY territory ownership at transactionOccurredAtUtc
    const conflictTerr = evaluateSalesAttribution(
      makeInput({
        territoryCandidates: [
          makeTerritoryCandidate({
            assignmentId: asP10TerritoryAssignmentId('tasg_0001'),
            territoryId: asP10TerritoryId('ter_north'),
          }),
          makeTerritoryCandidate({
            assignmentId: asP10TerritoryAssignmentId('tasg_0002'),
            territoryId: asP10TerritoryId('ter_east'),
          }),
        ],
      }),
      TENANT_A,
    );
    assert.equal(conflictTerr.ok, true);
    if (conflictTerr.ok) {
      assert.equal(conflictTerr.value.outcome, 'CONFLICTING');
      assert.equal(conflictTerr.value.resolvedTerritoryId, null);
      assert.equal(conflictTerr.value.resolvedAssignmentId, null);
      assert.ok(
        conflictTerr.value.findings.some(
          (f) => f.findingCode === 'CONFLICTING_TERRITORY_OWNERSHIP' && f.severity === 'CRITICAL',
        ),
      );
    }

    // 2. Multiple unlinked visits -> AMBIGUOUS (never silently chooses)
    const multiVisit = evaluateSalesAttribution(
      makeInput({
        scenarioKind: 'MULTIPLE_VISITS',
        visitCandidates: [
          makeVisitCandidate({ visitId: asP10FieldVisitId('fvst_0001'), explicitlyLinkedToFact: false }),
          makeVisitCandidate({ visitId: asP10FieldVisitId('fvst_0002'), explicitlyLinkedToFact: false }),
        ],
      }),
      TENANT_A,
    );
    assert.equal(multiVisit.ok, true);
    if (multiVisit.ok) {
      assert.equal(multiVisit.value.outcome, 'AMBIGUOUS');
      assert.equal(multiVisit.value.resolvedVisitId, null);
      assert.ok(
        multiVisit.value.findings.some((f) => f.findingCode === 'AMBIGUOUS_MULTIPLE_VISITS'),
      );
    }

    // 3. Invalid effective dates rejected
    const baseInput = makeInput();
    const badDates = evaluateSalesAttribution(
      makeInput({
        dimensions: {
          ...baseInput.dimensions,
          effectiveInterval: { validFromUtc: T_TO, validToUtc: T_FROM },
        },
      }),
      TENANT_A,
    );
    assert.equal(badDates.ok, false);
    if (!badDates.ok) {
      assert.ok(
        badDates.errors.some(
          (e) => e.code === P10SalesAttributionErrorCode.InvalidEffectiveInterval,
        ),
      );
    }

    // 4. Stale territory & beat versions
    const staleVer = evaluateSalesAttribution(
      makeInput({
        scenarioKind: 'BEAT_CHANGE',
        dimensions: {
          ...baseInput.dimensions,
          currentTerritoryVersionId: asP10TerritoryVersionId('terv_0002'),
          currentBeatVersionId: asP10BeatVersionId('bver_0002'),
        },
      }),
      TENANT_A,
    );
    assert.equal(staleVer.ok, true);
    if (staleVer.ok) {
      assert.equal(staleVer.value.outcome, 'STALE_REFERENCE');
      assert.ok(staleVer.value.findings.some((f) => f.findingCode === 'STALE_TERRITORY_VERSION'));
      assert.ok(staleVer.value.findings.some((f) => f.findingCode === 'STALE_BEAT_VERSION'));
    }

    // 5. Delayed transaction + cross-period
    const delayedCross = evaluateSalesAttribution(
      makeInput({
        scenarioKind: 'DELAYED_TRANSACTION',
        delayThresholdSeconds: 60,
        delayReason: null,
        dimensions: {
          ...baseInput.dimensions,
          transactionOccurredAtUtc: asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z'),
          transactionRecordedAtUtc: asP10IsoUtcTimestamp('2026-01-19T12:00:00.000Z'),
          transactionPeriodKey: '2026-01',
          attributionPeriodKey: '2026-02',
        },
      }),
      TENANT_A,
    );
    assert.equal(delayedCross.ok, true);
    if (delayedCross.ok) {
      assert.equal(delayedCross.value.outcome, 'RECONCILIATION_REQUIRED');
      assert.ok(
        delayedCross.value.findings.some((f) => f.findingCode === 'DELAYED_TRANSACTION_RECORDING'),
      );
      assert.ok(
        delayedCross.value.findings.some((f) => f.findingCode === 'CROSS_PERIOD_TRANSACTION'),
      );
    }

    // 6. Missing originalExternalFactRef on return rejected; valid cross-period return flagged
    const badReturn = validateExternalFactRef(
      makeP6Fact({ factKind: 'SALES_RETURN', externalFactId: 'ret_001', originalExternalFactRef: null }),
      TENANT_A,
    );
    assert.equal(badReturn.ok, false);
    if (!badReturn.ok) {
      assert.ok(
        badReturn.errors.some(
          (e) => e.code === P10SalesAttributionErrorCode.ReturnMissingOriginalRef,
        ),
      );
    }

    const crossPeriodReturn = evaluateSalesAttribution(
      makeInput({
        stageKind: 'RETURN_RECORDED',
        scenarioKind: 'RETURN_ATTRIBUTION',
        externalFact: makeP6Fact({
          factKind: 'SALES_RETURN',
          externalFactId: 'ret_001',
          originalExternalFactRef: 'sale_1001',
        }),
        dimensions: {
          ...baseInput.dimensions,
          transactionSource: 'P6_RETURN',
          transactionPeriodKey: '2026-01',
          attributionPeriodKey: '2026-02',
        },
      }),
      TENANT_A,
    );
    assert.equal(crossPeriodReturn.ok, true);
    if (crossPeriodReturn.ok) {
      assert.equal(crossPeriodReturn.value.outcome, 'RECONCILIATION_REQUIRED');
      assert.ok(crossPeriodReturn.value.findings.some((f) => f.findingCode === 'RETURN_CROSS_PERIOD'));
    }

    // 7. P9 vs P6 ownership conflict
    const p9P6Conflict = evaluateSalesAttribution(
      makeInput({
        scenarioKind: 'VAN_SALES',
        externalFact: makeP9Fact(),
        claimedPeerExternalFacts: [makeP6Fact()],
        dimensions: {
          ...baseInput.dimensions,
          transactionSource: 'P9_VAN_SALE',
        },
      }),
      TENANT_A,
    );
    assert.equal(p9P6Conflict.ok, true);
    if (p9P6Conflict.ok) {
      assert.equal(p9P6Conflict.value.outcome, 'CONFLICTING');
      assert.ok(
        p9P6Conflict.value.findings.some((f) => f.findingCode === 'P9_P6_OWNERSHIP_CONFLICT'),
      );
    }

    // 8. Missing visit never fabricates a visit
    const missingVisit = evaluateSalesAttribution(
      makeInput({
        scenarioKind: 'MISSING_VISIT',
        visitCandidates: [],
        dimensions: { ...baseInput.dimensions, visitId: null, visitVersionId: null, visitStatusAtAttribution: null },
      }),
      TENANT_A,
    );
    assert.equal(missingVisit.ok, true);
    if (missingVisit.ok) {
      assert.equal(missingVisit.value.resolvedVisitId, null);
      assert.ok(missingVisit.value.findings.some((f) => f.findingCode === 'MISSING_FIELD_VISIT'));
    }
  });

  it('enforces duplicate external-fact rejection, legitimate multiple servicing, supersession, purity, and barrel isolation', () => {
    const rec1 = makeRecord();
    assert.equal(validateSalesAttributionRecord(rec1, TENANT_A).ok, true);

    // Duplicate revenue attribution blocked
    const dupRev = evaluateDuplicateAttribution(makeP6Fact(), true, [rec1], TENANT_A);
    assert.equal(dupRev.ok, true);
    if (dupRev.ok) {
      assert.equal(dupRev.value.outcome, 'DUPLICATE_REVENUE_ATTRIBUTION');
      assert.equal(dupRev.value.matchedAttributionId, rec1.attributionId);
    }

    // Legitimate multiple servicing (non-revenue-counted) allowed
    const multiSvc = evaluateDuplicateAttribution(makeP6Fact(), false, [rec1], TENANT_A);
    assert.equal(multiSvc.ok, true);
    if (multiSvc.ok) {
      assert.equal(multiSvc.value.outcome, 'LEGITIMATE_MULTIPLE_SERVICING');
    }

    // Unique fact allowed
    const uniqueFact = evaluateDuplicateAttribution(
      makeP6Fact({ externalFactId: 'sale_9999' }),
      true,
      [rec1],
      TENANT_A,
    );
    assert.equal(uniqueFact.ok, true);
    if (uniqueFact.ok) {
      assert.equal(uniqueFact.value.outcome, 'UNIQUE_EXTERNAL_FACT');
    }

    // Valid append-only supersession preserving evidence
    const rec2 = makeRecord({
      attributionVersionId: asP10SalesAttributionVersionId('attv_0002'),
      supersedesAttributionVersionId: rec1.attributionVersionId,
      revisionNumber: 2,
      evidenceRefs: [...rec1.evidenceRefs, 'ev_correction_memo_01'],
      correctionReason: 'Territory boundary audit corrected beat metadata',
      correctionSourceRef: 'audit-ticket-042',
      recordedAtUtc: T_REC_2,
    });
    assert.equal(validateAttributionSupersession(rec1, rec2, TENANT_A).ok, true);

    // Supersession dropping prior evidence rejected
    const recDroppedEvidence = makeRecord({
      attributionVersionId: asP10SalesAttributionVersionId('attv_0002'),
      supersedesAttributionVersionId: rec1.attributionVersionId,
      revisionNumber: 2,
      evidenceRefs: ['ev_only_new'],
      correctionReason: 'Dropped old evidence',
      correctionSourceRef: 'audit-ticket-043',
      recordedAtUtc: T_REC_2,
    });
    const droppedRes = validateAttributionSupersession(rec1, recDroppedEvidence, TENANT_A);
    assert.equal(droppedRes.ok, false);
    if (!droppedRes.ok) {
      assert.ok(
        droppedRes.errors.some((e) => e.code === P10SalesAttributionErrorCode.EvidenceLossForbidden),
      );
    }

    // Tampered fingerprint rejected
    const tampered = makeRecord({
      decisionFingerprint: asP10AttributionFingerprint('atfp_0000000000000000'),
    });
    const tamperedRes = validateSalesAttributionRecord(tampered, TENANT_A);
    assert.equal(tamperedRes.ok, false);
    if (!tamperedRes.ok) {
      assert.ok(
        tamperedRes.errors.some((e) => e.code === P10SalesAttributionErrorCode.FingerprintMismatch),
      );
    }

    // Hostile inputs rejected without executing getter traps
    let getterExecuted = false;
    const hostileGetter = Object.defineProperty({ ...makeInput() }, 'tenantId', {
      enumerable: true,
      get() {
        getterExecuted = true;
        return TENANT_A;
      },
    });
    const getterRes = evaluateSalesAttribution(hostileGetter, TENANT_A);
    assert.equal(getterRes.ok, false);
    assert.equal(getterExecuted, false);

    const protoObj = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(evaluateSalesAttribution(protoObj, TENANT_A).ok, false);

    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    assert.equal(evaluateSalesAttribution(cyclic, TENANT_A).ok, false);

    const symObj: Record<PropertyKey, unknown> = { [Symbol('s')]: 1 };
    assert.equal(evaluateSalesAttribution(symObj, TENANT_A).ok, false);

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
    for (const file of [
      'src/shared/salesAttributionContracts.ts',
      'src/shared/salesAttributionValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      for (const token of forbidden) {
        assert.equal(src.includes(token), false, `Forbidden token '${token}' found in ${file}`);
      }
    }

    // Barrel isolation check
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('salesAttribution'), false);
  });
});
