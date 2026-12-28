import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import {
  ASSIGNMENT_NON_CLAIMS,
  ASSIGNMENT_RECOVERY_PLAYBOOKS,
  DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION,
  DeliveryAssignmentErrorCode,
  getAssignmentRecoveryPlaybook,
  type AssignmentRecoveryScenario,
  type EvaluateAssignmentInput,
} from '../src/shared/deliveryAssignmentGovernance.ts';
import {
  evaluateAssignmentHandoverReadiness,
  evaluateDriverAssignmentGovernance,
} from '../src/shared/deliveryAssignmentValidators.ts';
import {
  asDeliveryTripId,
  DELIVERY_LOCK_SUB_TIER,
} from '../src/shared/deliveryContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { CustodianRefId } from '../src/shared/transferContracts.ts';
import type {
  CapacitySpecId,
  DriverAssignmentRefId,
  VehicleCapacitySpec,
} from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const PROPOSER = 'actor-proposer-1' as ActorId;
const APPROVER = 'actor-supervisor-1' as ActorId;
const ISSUER = 'actor-wh-issuer-1' as ActorId;
const DRIVER = 'actor-driver-1' as ActorId;
const CUSTODIAN = 'cust-driver-1' as CustodianRefId;
const VEHICLE = 'veh-01' as VehicleRefId;
const ASN_1 = 'asn-001' as DriverAssignmentRefId;
const ASN_2 = 'asn-002' as DriverAssignmentRefId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_LTR = 'unit-ltr' as UnitId;
const HASH_OK = 'a'.repeat(64);
const HASH_ALT = 'b'.repeat(64);

function makeCapacitySpec(overrides: Partial<VehicleCapacitySpec> = {}): VehicleCapacitySpec {
  return {
    capacitySpecId: 'cap-1' as CapacitySpecId,
    tenantId: TENANT,
    vehicleRefId: VEHICLE,
    policyRef: {} as VehicleCapacitySpec['policyRef'],
    limits: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'KG',
        unitDimension: UnitDimension.Mass,
        maxLimit: '100000',
        limitStatus: 'VERIFIED',
      },
    ],
    restrictions: [],
    specEvidence: {} as VehicleCapacitySpec['specEvidence'],
    ...overrides,
  };
}

function makeBaseInput(overrides: Partial<EvaluateAssignmentInput> = {}): EvaluateAssignmentInput {
  return {
    operation: 'propose_assign',
    tenantId: TENANT,
    tripId: asDeliveryTripId('trip-1'),
    warehouseId: WH_1,
    tripStatus: 'planned',
    assignmentRefId: ASN_1,
    operationId: 'op-asn-1',
    requestHashSha256: HASH_OK,
    expectedVersion: 1,
    currentVersion: 1,
    validFromUtc: '2026-12-28T06:00:00Z',
    validUntilUtc: '2026-12-28T18:00:00Z',
    driver: {
      tenantId: TENANT,
      driverActorId: DRIVER,
      driverActorKind: ActorKind.HumanUser,
      custodianRef: {
        kind: 'assigned_driver',
        tenantId: TENANT,
        custodianRefId: CUSTODIAN,
        actorId: DRIVER,
        displayName: 'Driver One',
        driverAssignmentRef: ASN_1,
      },
      externalUnresolvedDriverRef: null,
      directoryAvailability: 'verified_available',
      employmentStatus: 'active',
      authorizedWarehouseIds: [WH_1],
      qualifiedVehicleClasses: ['van'],
      hasCanonicalP5EmployeeId: false,
      isLiveHrDirectoryBacked: false,
    },
    vehicle: {
      tenantId: TENANT,
      vehicleRef: { tenantId: TENANT, vehicleRefId: VEHICLE, vehicleCode: 'VAN-01' },
      registryAvailability: 'verified_available',
      operationalStatus: 'active',
      vehicleClass: 'van',
      capacitySpec: makeCapacitySpec(),
      isLiveVehicleRegistryBacked: false,
    },
    auth: {
      authResolverAvailable: true,
      warehouseAccessVerified: true,
      proposerActorId: PROPOSER,
      proposerActorKind: ActorKind.HumanUser,
      handoverIssuerActorId: ISSUER,
      handoverIssuerActorKind: ActorKind.HumanUser,
    },
    approval: null,
    plannedLoadMeasurements: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'KG',
        unitDimension: UnitDimension.Mass,
        value: '40000',
        isNormalized: true,
        measurementSourceRef: 'load-1',
      },
    ],
    ...overrides,
  };
}

describe('P8.08 — Driver, Vehicle & Assignment Governance', () => {
  it('approves structurally valid draft assignment and handover readiness while preserving all non-claim boundaries', () => {
    const out = evaluateDriverAssignmentGovernance(makeBaseInput());
    assert.equal(out.allowed, true);
    assert.equal(out.governanceVersion, DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION);
    assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(out.nextVersion, 2);
    assert.equal(out.capacityStatus, 'within_limit');
    assert.equal(out.requiresServerSideAuthorization, true);
    assert.equal(out.isPurePolicyEvaluationOnly, true);
    assert.equal(out.hasCanonicalP5EmployeeId, false);
    assert.equal(out.isLiveHrDirectoryBacked, false);
    assert.equal(out.isLiveVehicleRegistryBacked, false);
    assert.equal(out.isLiveAuthorization, false);
    assert.equal(out.executesAssignment, false);
    assert.equal(out.authorizesDispatch, false);
    assert.equal(out.enablesWarehousePosting, false);
    assert.equal(out.reservesInventory, false);
    assert.equal(ASSIGNMENT_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(Object.isFrozen(out), true);

    const readiness = evaluateAssignmentHandoverReadiness(
      makeBaseInput({ tripStatus: 'manifested' }),
    );
    assert.equal(readiness.allowed, true);
    assert.equal(readiness.handoverReady, true);
    assert.equal(readiness.authorizesDispatch, false);
  });

  it('fails closed on cross-tenant refs, missing driver directory, missing vehicle registry, incompatibility, and vehicle-as-custodian', () => {
    const bad = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        driver: {
          ...makeBaseInput().driver,
          tenantId: OTHER_TENANT,
          directoryAvailability: 'unavailable',
          employmentStatus: 'unknown',
        },
        vehicle: {
          ...makeBaseInput().vehicle,
          tenantId: OTHER_TENANT,
          vehicleRef: { tenantId: OTHER_TENANT, vehicleRefId: VEHICLE, vehicleCode: 'VAN-01' },
          registryAvailability: 'unavailable',
          operationalStatus: 'unknown',
          capacitySpec: null,
        },
      }),
    );
    assert.equal(bad.allowed, false);
    assert.equal(bad.capacityStatus, 'unknown_or_missing');
    assert.ok(bad.issues.some((i) => i.code === DeliveryAssignmentErrorCode.CrossTenantMismatch));
    assert.ok(bad.issues.some((i) => i.code === DeliveryAssignmentErrorCode.DriverIdentityUnavailable));
    assert.ok(bad.issues.some((i) => i.code === DeliveryAssignmentErrorCode.VehicleRegistryUnavailable));
    assert.ok(bad.issues.some((i) => i.code === DeliveryAssignmentErrorCode.CapacityUnknown));

    const vehAsCustodian = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        driver: {
          ...makeBaseInput().driver,
          qualifiedVehicleClasses: ['truck'],
          custodianRef: {
            kind: 'assigned_driver',
            tenantId: TENANT,
            custodianRefId: VEHICLE as unknown as CustodianRefId,
            actorId: DRIVER,
            displayName: 'Wrong',
            driverAssignmentRef: ASN_1,
          },
        },
      }),
    );
    assert.equal(vehAsCustodian.allowed, false);
    assert.ok(vehAsCustodian.issues.some((i) => i.code === DeliveryAssignmentErrorCode.VehicleAsCustodian));
    assert.ok(vehAsCustodian.issues.some((i) => i.code === DeliveryAssignmentErrorCode.DriverVehicleIncompatible));
  });

  it('rejects capacity overflow, unit mismatch, conflicts, stale versions, duplicate ops, and terminal trips', () => {
    const overflowAndUnit = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        plannedLoadMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'KG', unitDimension: UnitDimension.Mass, value: '120000', isNormalized: true, measurementSourceRef: 'm1' },
          { dimension: 'gross_weight', unitId: UNIT_LTR, unitCode: 'LTR', unitDimension: UnitDimension.Volume, value: '5000', isNormalized: true, measurementSourceRef: 'm2' },
        ],
        expectedVersion: 5,
        tripStatus: 'closed',
        priorOperationHashes: new Map([['op-asn-1', HASH_ALT]]),
        otherActiveAssignments: [
          {
            assignmentRefId: ASN_2,
            tripId: asDeliveryTripId('trip-other'),
            tenantId: TENANT,
            driverActorId: DRIVER,
            vehicleRefId: VEHICLE,
            status: 'active',
            version: 1,
            validFromUtc: '2026-12-28T10:00:00Z',
            validUntilUtc: '2026-12-28T20:00:00Z',
          },
        ],
      }),
    );
    assert.equal(overflowAndUnit.allowed, false);
    assert.equal(overflowAndUnit.capacityStatus, 'incompatible_unit');
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.CapacityExceeded));
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.UnitIncompatible));
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.StaleVersion));
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.TerminalTripForbidden));
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.IdempotencyPayloadConflict));
    assert.ok(overflowAndUnit.issues.some((i) => i.code === DeliveryAssignmentErrorCode.AssignmentConflict));

    const replay = evaluateDriverAssignmentGovernance(
      makeBaseInput({ priorOperationHashes: new Map([['op-asn-1', HASH_OK]]) }),
    );
    assert.equal(replay.allowed, false);
    assert.equal(replay.idempotentReplay, true);
    assert.ok(replay.issues.some((i) => i.code === DeliveryAssignmentErrorCode.DuplicateOperation));
  });

  it('enforces auth availability, untrusted client claims, NO_AI, approval, and SoD rules', () => {
    const authFail = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        auth: {
          authResolverAvailable: false,
          warehouseAccessVerified: false,
          proposerActorId: PROPOSER,
          proposerActorKind: ActorKind.AiAgent,
          handoverIssuerActorId: DRIVER,
          handoverIssuerActorKind: ActorKind.HumanUser,
          untrustedClientClaims: { bypassAuth: true, assertedApproved: true },
        },
        requestedAuthorityClaims: { postsInventory: true },
      }),
    );
    assert.equal(authFail.allowed, false);
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.AuthUnavailable));
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.WarehouseAccessUnavailable));
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.UntrustedAuthClaim));
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.AiActorForbidden));
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.SodViolation));
    assert.ok(authFail.issues.some((i) => i.code === DeliveryAssignmentErrorCode.NonClaimBoundaryBreach));

    const selfApprove = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        operation: 'replace_reassign',
        assignmentRefId: ASN_2,
        supersedesAssignmentRefId: ASN_1,
        reason: 'Driver sick',
        currentActiveTripAssignment: {
          assignmentRefId: ASN_1,
          tripId: asDeliveryTripId('trip-1'),
          tenantId: TENANT,
          driverActorId: DRIVER,
          vehicleRefId: VEHICLE,
          status: 'active',
          version: 1,
          validFromUtc: '2026-12-28T06:00:00Z',
          validUntilUtc: '2026-12-28T18:00:00Z',
        },
        approval: {
          approvalAuthorityAvailability: 'verified_available',
          approvalRefId: 'appr-1',
          status: 'approved',
          approverActorId: PROPOSER,
          approverActorKind: ActorKind.HumanUser,
          reason: 'Self',
        },
      }),
    );
    assert.equal(selfApprove.allowed, false);
    assert.ok(selfApprove.issues.some((i) => i.code === DeliveryAssignmentErrorCode.SodViolation));
  });

  it('preserves reassignment history, blocks silent overwrites, exposes all 9 recovery playbooks, and is pure/deterministic', () => {
    const active = {
      assignmentRefId: ASN_1,
      tripId: asDeliveryTripId('trip-1'),
      tenantId: TENANT,
      driverActorId: DRIVER,
      vehicleRefId: VEHICLE,
      status: 'active' as const,
      version: 1,
      validFromUtc: '2026-12-28T06:00:00Z',
      validUntilUtc: '2026-12-28T18:00:00Z',
    };

    const overwrite = evaluateDriverAssignmentGovernance(
      makeBaseInput({
        operation: 'replace_reassign',
        assignmentRefId: ASN_1,
        supersedesAssignmentRefId: null,
        reason: ' ',
        currentActiveTripAssignment: active,
      }),
    );
    assert.equal(overwrite.allowed, false);
    assert.ok(overwrite.issues.some((i) => i.code === DeliveryAssignmentErrorCode.HistoryOverwriteForbidden));
    assert.ok(overwrite.issues.some((i) => i.code === DeliveryAssignmentErrorCode.ReassignmentReasonRequired));
    assert.ok(overwrite.issues.some((i) => i.code === DeliveryAssignmentErrorCode.ApprovalUnavailableOrInvalid));

    const validReassignInput = makeBaseInput({
      operation: 'replace_reassign',
      assignmentRefId: ASN_2,
      supersedesAssignmentRefId: ASN_1,
      reason: 'Scheduled shift change',
      currentActiveTripAssignment: active,
      historicalAssignmentIds: ['asn-000' as DriverAssignmentRefId],
      approval: {
        approvalAuthorityAvailability: 'verified_available',
        approvalRefId: 'appr-ok-1',
        status: 'approved',
        approverActorId: APPROVER,
        approverActorKind: ActorKind.HumanUser,
        reason: 'Approved',
      },
    });
    const before = JSON.stringify(validReassignInput);
    const r1 = evaluateDriverAssignmentGovernance(validReassignInput);
    const r2 = evaluateDriverAssignmentGovernance(validReassignInput);
    assert.equal(JSON.stringify(validReassignInput), before);
    assert.deepEqual(r1, r2);
    assert.equal(r1.allowed, true);
    assert.deepEqual(r1.preservedHistoryRefIds, ['asn-000', ASN_1]);
    assert.equal(r1.proposedAssignmentPreview?.supersedesAssignmentRefId, ASN_1);
    assert.equal(r1.authorizesDispatch, false);

    const scenarios = Object.keys(ASSIGNMENT_RECOVERY_PLAYBOOKS) as AssignmentRecoveryScenario[];
    assert.equal(scenarios.length, 9);
    for (const s of scenarios) {
      const pb = getAssignmentRecoveryPlaybook(s);
      assert.equal(pb.preservesHistory, true);
      assert.equal(pb.autoAuthorizesDispatch, false);
    }
  });

  it('passes static purity hygiene scan across both P8.08 modules', () => {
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
      'console.log',
      'fetch(',
    ];
    for (const file of [
      'src/shared/deliveryAssignmentGovernance.ts',
      'src/shared/deliveryAssignmentValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
