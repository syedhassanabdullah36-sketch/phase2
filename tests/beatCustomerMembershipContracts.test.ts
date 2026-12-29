import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  P10_BEAT_MEMBERSHIP_NON_CLAIMS,
  P10BeatMembershipErrorCode,
  asP10BeatMembershipId,
  asP10BeatMembershipVersionId,
  asP10BeatSequenceHistoryId,
  type P10BeatCustomerMembershipRecord,
  type P10BeatSequenceHistoryEntry,
} from '../src/shared/beatCustomerMembershipContracts.ts';
import {
  orderBeatMembershipsDeterministically,
  validateBeatCustomerMembershipRecord,
  validateBeatCustomerMembershipSet,
  validateBeatMembershipLifecycleTransition,
  validateBeatMembershipVersionUpdate,
} from '../src/shared/beatCustomerMembershipValidators.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  asP10BeatVersionId,
  type P10BeatDefinitionRecord,
} from '../src/shared/beatDefinitionContracts.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION, type P10CustomerReference } from '../src/shared/customerGeographyContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  asP10TerritoryAssignmentId,
  asP10TerritoryAssignmentVersionId,
  type P10TerritoryAssignmentRecord,
} from '../src/shared/territoryAssignmentContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';

const TENANT_A = 'tenant_alpha' as TenantId;
const TENANT_B = 'tenant_beta' as TenantId;
const ACTOR_USER = 'actor_planner_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const TER_1 = asP10TerritoryId('ter_north_01');
const TER_2 = asP10TerritoryId('ter_south_01');
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const BEAT_2 = asP10BeatId('beat_tue_02');
const BEAT_2_V1 = asP10BeatVersionId('bver_tue_02_v1');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T1 = asP10IsoUtcTimestamp('2026-02-01T00:00:00.000Z');
const T2 = asP10IsoUtcTimestamp('2026-03-01T00:00:00.000Z');
const T3 = asP10IsoUtcTimestamp('2026-04-01T00:00:00.000Z');

function makeCustomerRef(
  customerId: string = 'cust_1001',
  tenantId: TenantId = TENANT_A,
  outletId: string | null = 'out_2001',
): P10CustomerReference {
  return {
    tenantId,
    tenantSource: 'auth_token',
    partyId: 'pty_1001' as PartyId,
    customerId: customerId as CustomerId,
    outletId: outletId as OutletId | null,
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

function makeTerritory(
  territoryId = TER_1,
  status: P10TerritoryRecord['status'] = 'ACTIVE',
  tenantId: TenantId = TENANT_A,
): P10TerritoryRecord {
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId,
    tenantId,
    tenantSource: 'auth_token',
    code: territoryId === TER_1 ? 'NORTH-01' : 'SOUTH-01',
    name: territoryId === TER_1 ? 'North Territory' : 'South Territory',
    description: null,
    territoryType: 'area',
    classification: 'leaf',
    parentTerritoryId: null,
    parentTenantId: null,
    metadata: {},
    status,
    createdAtUtc: T0,
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId(territoryId === TER_1 ? 'prec_ter_001' : 'prec_ter_002'),
      tenantId,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

function makeBeat(
  overrides: Partial<P10BeatDefinitionRecord> = {},
): P10BeatDefinitionRecord {
  return {
    contractVersion: P10_BEAT_CONTRACT_VERSION,
    beatId: BEAT_1,
    beatVersionId: BEAT_1_V1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    code: 'MON-01',
    name: 'Monday Core Beat',
    description: null,
    classification: 'standard',
    territoryRef: {
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    status: 'ACTIVE',
    createdAtUtc: T0,
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_design',
      sourceRef: 'beat-design-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesBeatVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_beat_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:b0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVersions: true,
    ...overrides,
  };
}

function makeTerritoryAssignment(
  customerId: string = 'cust_1001',
  territoryId = TER_1,
): P10TerritoryAssignmentRecord {
  return {
    contractVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
    assignmentId: asP10TerritoryAssignmentId('tasg_0001'),
    assignmentVersionId: asP10TerritoryAssignmentVersionId('tasv_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    subject: {
      kind: 'CUSTOMER',
      customerRef: makeCustomerRef(customerId, TENANT_A),
    },
    territoryRef: {
      territoryId,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    assignmentRole: 'account_coverage',
    classification: 'PRIMARY',
    status: 'ACTIVE',
    assignmentReason: 'Assigned in Q1 plan',
    provenance: {
      sourceKind: 'manual_admin',
      sourceRef: 'plan-q1-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    supersedesAssignmentVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_tasg_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:d0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    transitionReason: null,
    transitionedAtUtc: null,
    transitionedByActorId: null,
    preservesHistoricalRecord: true,
  };
}

function makeMembership(
  overrides: Partial<P10BeatCustomerMembershipRecord> = {},
): P10BeatCustomerMembershipRecord {
  const id = overrides.membershipId ?? asP10BeatMembershipId('bmbr_0001');
  const beatRef = overrides.beatRef ?? {
    beatId: BEAT_1,
    beatVersionId: BEAT_1_V1,
    territoryId: TER_1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
  };
  return {
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    membershipId: id,
    membershipVersionId: asP10BeatMembershipVersionId('bmbv_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    beatRef,
    customerRef: makeCustomerRef('cust_1001', TENANT_A),
    relationshipType: 'PRIMARY_SALES',
    p9SourceRef: null,
    status: 'ACTIVE',
    sequenceMode: 'SEQUENCED',
    sequencePosition: 1,
    unsequencedReason: null,
    sequenceHistory: [],
    createdAtUtc: T0,
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_curation',
      sourceRef: 'curation-batch-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesMembershipVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_bmbr_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:c0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    impliesProofOfActualService: false,
    p9TransactionsAuthoritativeInP9: true,
    preservesHistoricalRecord: true,
    ...overrides,
  };
}

describe('P10.08 — Beat Customer Membership & Sequencing', () => {
  it('enforces non-claims, valid memberships, cross-tenant/ref/territory/retired-beat guards, and P9 authority boundaries', () => {
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.contractVersion, P10_BEAT_MEMBERSHIP_CONTRACT_VERSION);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.customerGeoVersion, P10_CUSTOMER_GEO_CONTRACT_VERSION);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.impliesProofOfActualService, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.p9TransactionsAuthoritativeInP9, true);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.assumesSingleBeatPerCustomer, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.includesTravelTimeCalculation, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.includesSchedulingOrRecurrence, false);
    assert.equal(P10_BEAT_MEMBERSHIP_NON_CLAIMS.startsP1009OrLater, false);

    const activeBeat = makeBeat({ status: 'ACTIVE' });
    const activeTerritory = makeTerritory(TER_1, 'ACTIVE');
    const assignment = makeTerritoryAssignment('cust_1001', TER_1);

    // Valid ACTIVE membership with matching beat, territory, and customer assignment
    assert.equal(
      validateBeatCustomerMembershipRecord(makeMembership(), TENANT_A, {
        beat: activeBeat,
        territory: activeTerritory,
        customerTerritoryAssignments: [assignment],
      }).ok,
      true,
    );

    // Cross-tenant membership, customerRef, and beatRef
    const crossTenant = validateBeatCustomerMembershipRecord(
      makeMembership({ tenantId: TENANT_B }),
      TENANT_A,
    );
    assert.equal(crossTenant.ok, false);
    assert.ok(
      crossTenant.errors.some((e) => e.code === P10BeatMembershipErrorCode.CrossTenantReference),
    );

    const crossCust = validateBeatCustomerMembershipRecord(
      makeMembership({ customerRef: makeCustomerRef('cust_1001', TENANT_B) }),
      TENANT_A,
    );
    assert.equal(crossCust.ok, false);
    assert.ok(crossCust.errors.some((e) => e.code === P10BeatMembershipErrorCode.CrossTenantReference));

    // Invalid Beat/customer IDs & ownership claim tampering
    const badIds = validateBeatCustomerMembershipRecord(
      makeMembership({
        membershipId: asP10BeatMembershipId('wrong_0001'),
        customerRef: {
          ...makeCustomerRef('cust_1001'),
          ownsCustomerIdentity: true as unknown as false,
        },
      }),
      TENANT_A,
    );
    assert.equal(badIds.ok, false);
    assert.ok(badIds.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidMembershipId));
    assert.ok(
      badIds.errors.some((e) => e.code === P10BeatMembershipErrorCode.IdentityOwnershipClaimForbidden),
    );

    // Missing matching territory assignment for customer
    const terMismatch = validateBeatCustomerMembershipRecord(
      makeMembership({ customerRef: makeCustomerRef('cust_other_999') }),
      TENANT_A,
      {
        beat: activeBeat,
        territory: activeTerritory,
        customerTerritoryAssignments: [assignment],
      },
    );
    assert.equal(terMismatch.ok, false);
    assert.ok(terMismatch.errors.some((e) => e.code === P10BeatMembershipErrorCode.TerritoryIncompatible));

    // Retired Beat rejects ACTIVE membership, preserves historical REMOVED record
    const retiredBeat = makeBeat({ status: 'RETIRED', lifecycleReason: 'Merged beat' });
    const retiredActive = validateBeatCustomerMembershipRecord(
      makeMembership({ status: 'ACTIVE' }),
      TENANT_A,
      { beat: retiredBeat },
    );
    assert.equal(retiredActive.ok, false);
    assert.ok(
      retiredActive.errors.some((e) => e.code === P10BeatMembershipErrorCode.BeatLifecycleIncompatible),
    );
    const retiredHistorical = validateBeatCustomerMembershipRecord(
      makeMembership({ status: 'REMOVED', lifecycleReason: 'Beat retired' }),
      TENANT_A,
      { beat: retiredBeat },
    );
    assert.equal(retiredHistorical.ok, true);

    // VAN_SALES_REFERENCE preserves P9 authority; forbids impliesProofOfActualService: true
    const validVanRef = validateBeatCustomerMembershipRecord(
      makeMembership({
        relationshipType: 'VAN_SALES_REFERENCE',
        p9SourceRef: {
          sourceDomain: P10SourceDomain.P9_VanSales,
          sourceEntityType: 'RouteStop',
          sourceEntityId: 'rstop_001',
          tenantId: TENANT_A,
          sourceContractVersion: 'p9.02.v1',
          referenceMode: 'read_only_reference',
        },
      }),
      TENANT_A,
    );
    assert.equal(validVanRef.ok, true);

    const forgedProof = validateBeatCustomerMembershipRecord(
      makeMembership({
        relationshipType: 'VAN_SALES_REFERENCE',
        impliesProofOfActualService: true as unknown as false,
        p9TransactionsAuthoritativeInP9: false as unknown as true,
        p9SourceRef: {
          sourceDomain: P10SourceDomain.P6_SalesAndCommercial,
          sourceEntityType: 'RouteStop',
          sourceEntityId: 'rstop_001',
          tenantId: TENANT_A,
          sourceContractVersion: 'p9.02.v1',
          referenceMode: 'delegated_authority_ref',
        },
      }),
      TENANT_A,
    );
    assert.equal(forgedProof.ok, false);
    assert.ok(
      forgedProof.errors.some((e) => e.code === P10BeatMembershipErrorCode.AuthorityBoundaryViolation),
    );
    assert.ok(forgedProof.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidP9Reference));

    // TEMPORARY_SERVICING requires finite validToUtc
    const openTemp = validateBeatCustomerMembershipRecord(
      makeMembership({ relationshipType: 'TEMPORARY_SERVICING' }),
      TENANT_A,
    );
    assert.equal(openTemp.ok, false);
    assert.ok(
      openTemp.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidTemporaryBoundary),
    );
    const boundedTemp = validateBeatCustomerMembershipRecord(
      makeMembership({
        relationshipType: 'TEMPORARY_SERVICING',
        biTemporal: {
          recordId: asP10RecordId('prec_temp_001'),
          tenantId: TENANT_A,
          validTime: { validFromUtc: T0, validToUtc: T2 },
          transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
          revisionNumber: 1,
          supersedesRecordId: null,
        },
      }),
      TENANT_A,
    );
    assert.equal(boundedTemp.ok, true);
  });

  it('validates duplicate memberships, conflicting primaries, valid secondary/multi-beat overlays, sequencing, and deterministic ordering', () => {
    const beat1Primary = makeMembership({
      membershipId: asP10BeatMembershipId('bmbr_0001'),
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0001'),
      sequencePosition: 2,
    });
    const beat2Ref = {
      beatId: BEAT_2,
      beatVersionId: BEAT_2_V1,
      territoryId: TER_2,
      tenantId: TENANT_A,
      tenantSource: 'auth_token' as const,
    };

    // Conflicting PRIMARY_SALES across two beats
    const conflictPrimary = validateBeatCustomerMembershipSet(
      [
        beat1Primary,
        makeMembership({
          membershipId: asP10BeatMembershipId('bmbr_0002'),
          membershipVersionId: asP10BeatMembershipVersionId('bmbv_0002'),
          beatRef: beat2Ref,
          relationshipType: 'PRIMARY_SALES',
          sequencePosition: 1,
        }),
      ],
      TENANT_A,
    );
    assert.equal(conflictPrimary.ok, false);
    assert.ok(
      conflictPrimary.errors.some(
        (e) => e.code === P10BeatMembershipErrorCode.ConflictingPrimaryRelationship,
      ),
    );

    // Duplicate same customer + same beatVersionId + same relationshipType
    const dupRes = validateBeatCustomerMembershipSet(
      [
        beat1Primary,
        makeMembership({
          membershipId: asP10BeatMembershipId('bmbr_0003'),
          membershipVersionId: asP10BeatMembershipVersionId('bmbv_0003'),
          sequencePosition: 3,
        }),
      ],
      TENANT_A,
    );
    assert.equal(dupRes.ok, false);
    assert.ok(dupRes.errors.some((e) => e.code === P10BeatMembershipErrorCode.DuplicateMembership));

    // Duplicate sequencePosition within same beatVersionId (different customer)
    const dupSeq = validateBeatCustomerMembershipSet(
      [
        beat1Primary,
        makeMembership({
          membershipId: asP10BeatMembershipId('bmbr_0004'),
          membershipVersionId: asP10BeatMembershipVersionId('bmbv_0004'),
          customerRef: makeCustomerRef('cust_1002'),
          sequencePosition: 2,
        }),
      ],
      TENANT_A,
    );
    assert.equal(dupSeq.ok, false);
    assert.ok(dupSeq.errors.some((e) => e.code === P10BeatMembershipErrorCode.DuplicateSequencePosition));

    // Invalid sequence values (0, negative, float, non-null UNSEQUENCED, missing reason)
    for (const badPos of [0, -2, 1.5, Number.NaN]) {
      const res = validateBeatCustomerMembershipRecord(
        makeMembership({ sequencePosition: badPos }),
        TENANT_A,
      );
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidSequencePosition));
    }
    const badUnseq = validateBeatCustomerMembershipRecord(
      makeMembership({
        sequenceMode: 'UNSEQUENCED',
        sequencePosition: 5,
        unsequencedReason: null,
      }),
      TENANT_A,
    );
    assert.equal(badUnseq.ok, false);
    assert.ok(
      badUnseq.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidSequencePosition),
    );

    // Valid set: multi-beat secondary + specialist + bounded temporary + unsequenced + deterministic order
    const mSeq1 = makeMembership({
      membershipId: asP10BeatMembershipId('bmbr_0010'),
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0010'),
      customerRef: makeCustomerRef('cust_1002'),
      sequencePosition: 1,
    });
    const mUnseq = makeMembership({
      membershipId: asP10BeatMembershipId('bmbr_0011'),
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0011'),
      customerRef: makeCustomerRef('cust_1003'),
      sequenceMode: 'UNSEQUENCED',
      sequencePosition: null,
      unsequencedReason: 'Pending store opening hours confirmation',
    });
    const mSecondary = makeMembership({
      membershipId: asP10BeatMembershipId('bmbr_0012'),
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0012'),
      beatRef: beat2Ref,
      relationshipType: 'SECONDARY_SALES',
      sequencePosition: 1,
    });
    const mTemp = makeMembership({
      membershipId: asP10BeatMembershipId('bmbr_0013'),
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0013'),
      beatRef: beat2Ref,
      relationshipType: 'TEMPORARY_SERVICING',
      sequencePosition: 2,
      biTemporal: {
        recordId: asP10RecordId('prec_bmbr_013'),
        tenantId: TENANT_A,
        validTime: { validFromUtc: T1, validToUtc: T2 },
        transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
        revisionNumber: 1,
        supersedesRecordId: null,
      },
    });
    const setRes = validateBeatCustomerMembershipSet(
      [beat1Primary, mUnseq, mSeq1, mSecondary, mTemp],
      TENANT_A,
    );
    assert.equal(setRes.ok, true);
    if (setRes.ok) {
      assert.equal(setRes.value.activeCount, 5);
      assert.equal(setRes.value.sequencedCount, 4);
      assert.equal(setRes.value.unsequencedCount, 1);
      assert.equal(setRes.value.distinctCustomers, 3);
      assert.equal(setRes.value.distinctBeats, 2);
      assert.equal(setRes.value.assumesSingleBeatPerCustomer, false);
      assert.equal(setRes.value.includesRouteOptimization, false);
      assert.ok(setRes.value.compatibleOverlaps.some((o) => o.overlapKind === 'primary_with_secondary'));
      assert.ok(setRes.value.compatibleOverlaps.some((o) => o.overlapKind === 'temporary_overlay'));
    }

    const ordered = orderBeatMembershipsDeterministically([mUnseq, beat1Primary, mSeq1]);
    assert.deepEqual(
      ordered.map((r) => r.membershipId),
      [mSeq1.membershipId, beat1Primary.membershipId, mUnseq.membershipId],
    );
  });

  it('enforces lifecycle transitions, published Beat amendment guards, append-only sequence history, stale versions, hostile inputs, purity, and barrel isolation', () => {
    const activeBeat = makeBeat({ status: 'ACTIVE' });
    const draft = makeMembership({ status: 'DRAFT' });
    const active = makeMembership({ status: 'ACTIVE' });

    // Valid transitions
    assert.equal(
      validateBeatMembershipLifecycleTransition({
        record: draft,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: T1,
        transitionedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
        reason: null,
        beat: activeBeat,
      }).ok,
      true,
    );
    assert.equal(
      validateBeatMembershipLifecycleTransition({
        record: active,
        targetStatus: 'SUSPENDED',
        transitionedAtUtc: T1,
        transitionedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
        reason: 'Temporary store renovation',
        beat: activeBeat,
      }).ok,
      true,
    );

    // Invalid DRAFT -> SUSPENDED, terminal REMOVED -> ACTIVE, AI actor
    const badTr = validateBeatMembershipLifecycleTransition({
      record: draft,
      targetStatus: 'SUSPENDED',
      transitionedAtUtc: T1,
      transitionedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      reason: 'Invalid jump',
    });
    assert.equal(badTr.ok, false);
    assert.ok(
      badTr.errors.some((e) => e.code === P10BeatMembershipErrorCode.InvalidLifecycleTransition),
    );

    const removed = makeMembership({ status: 'REMOVED', lifecycleReason: 'Store closed' });
    const reopen = validateBeatMembershipLifecycleTransition({
      record: removed,
      targetStatus: 'ACTIVE',
      transitionedAtUtc: T2,
      transitionedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      reason: 'Attempted silent reopen',
    });
    assert.equal(reopen.ok, false);
    assert.ok(
      reopen.errors.some((e) => e.code === P10BeatMembershipErrorCode.HistoricalRewriteForbidden),
    );

    const aiTr = validateBeatMembershipLifecycleTransition({
      record: draft,
      targetStatus: 'ACTIVE',
      transitionedAtUtc: T1,
      transitionedByActorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      reason: null,
    });
    assert.equal(aiTr.ok, false);
    assert.ok(aiTr.errors.some((e) => e.code === P10BeatMembershipErrorCode.AiActorForbidden));

    // Sequence amendment on ACTIVE beat: silent update rejected, explicit amendment + history accepted
    const histEntry: P10BeatSequenceHistoryEntry = {
      sequenceHistoryId: asP10BeatSequenceHistoryId('bsqh_0001'),
      membershipId: active.membershipId,
      beatVersionId: active.beatRef.beatVersionId,
      priorSequenceMode: 'SEQUENCED',
      priorSequencePosition: 1,
      newSequenceMode: 'SEQUENCED',
      newSequencePosition: 4,
      reason: 'Moved stop after market opening',
      amendedAtUtc: T1,
      amendedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    };

    const nextValid = makeMembership({
      membershipVersionId: asP10BeatMembershipVersionId('bmbv_0002'),
      supersedesMembershipVersionId: active.membershipVersionId,
      sequencePosition: 4,
      sequenceHistory: [histEntry],
      amendmentMetadata: {
        amendmentReason: 'Customer requested later visit slot',
        amendedAtUtc: T1,
        amendedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
        preservesPriorVersion: true,
      },
      biTemporal: {
        recordId: asP10RecordId('prec_bmbr_002'),
        tenantId: TENANT_A,
        validTime: { validFromUtc: T1, validToUtc: null },
        transactionTime: { recordedAtUtc: T1, supersededAtUtc: null, isCurrentRevision: true },
        revisionNumber: 2,
        supersedesRecordId: active.biTemporal.recordId,
      },
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:c0000002'),
        updatedAtUtc: T1,
        updatedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
      },
    });
    assert.equal(validateBeatMembershipVersionUpdate(active, nextValid, { beat: activeBeat }).ok, true);

    const silentAmend = validateBeatMembershipVersionUpdate(
      active,
      { ...nextValid, amendmentMetadata: null },
      { beat: activeBeat },
    );
    assert.equal(silentAmend.ok, false);
    assert.ok(
      silentAmend.errors.some(
        (e) => e.code === P10BeatMembershipErrorCode.PublishedBeatModificationForbidden,
      ),
    );

    // Dropping sequenceHistory, mutating createdAtUtc, and stale concurrency version
    const tampered = validateBeatMembershipVersionUpdate(
      nextValid,
      {
        ...nextValid,
        membershipVersionId: asP10BeatMembershipVersionId('bmbv_0003'),
        supersedesMembershipVersionId: nextValid.membershipVersionId,
        sequenceHistory: [],
        createdAtUtc: T3,
        concurrency: {
          ...nextValid.concurrency,
          aggregateVersion: 2,
          versionToken: asP10VersionToken('v2:c0000002'),
        },
      },
      { beat: activeBeat },
    );
    assert.equal(tampered.ok, false);
    assert.ok(
      tampered.errors.some((e) => e.code === P10BeatMembershipErrorCode.HistoricalRewriteForbidden),
    );
    assert.ok(
      tampered.errors.some((e) => e.code === P10BeatMembershipErrorCode.CreationMetadataTampered),
    );
    assert.ok(tampered.errors.some((e) => e.code === P10BeatMembershipErrorCode.VersionConflict));

    // Hostile inputs: own __proto__, non-executing getter trap, circular reference
    const protoHostile: Record<string, unknown> = { ...makeMembership() };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    const protoRes = validateBeatCustomerMembershipRecord(protoHostile, TENANT_A);
    assert.equal(protoRes.ok, false);
    assert.ok(protoRes.errors.some((e) => e.code === P10BeatMembershipErrorCode.HostileInput));

    let getterRan = false;
    const getterHostile: Record<string, unknown> = { ...makeMembership() };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterRan = true;
        return 'boom';
      },
      enumerable: true,
    });
    const getterRes = validateBeatCustomerMembershipRecord(getterHostile, TENANT_A);
    assert.equal(getterRes.ok, false);
    assert.equal(getterRan, false);

    const cyclic: Record<string, unknown> = { ...makeMembership() };
    cyclic.self = cyclic;
    const cyclicRes = validateBeatCustomerMembershipRecord(cyclic, TENANT_A);
    assert.equal(cyclicRes.ok, false);
    assert.ok(cyclicRes.errors.some((e) => e.code === P10BeatMembershipErrorCode.HostileInput));

    // Static purity & barrel isolation
    for (const file of [
      'src/shared/beatCustomerMembershipContracts.ts',
      'src/shared/beatCustomerMembershipValidators.ts',
    ]) {
      const raw = fs.readFileSync(file, 'utf8');
      const src = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.doesNotMatch(src, /\bDate\.now\s*\(/);
      assert.doesNotMatch(src, /\bnew\s+Date\s*\(/);
      assert.doesNotMatch(src, /\bMath\.random\s*\(/);
      assert.doesNotMatch(src, /\bparseFloat\s*\(/);
      assert.doesNotMatch(src, /\bprocess\.env\b|\brequire\s*\(|\bnode:fs\b|\bfetch\s*\(/);
    }

    const indexSrc = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.doesNotMatch(indexSrc, /beatCustomerMembership/);
  });
});
