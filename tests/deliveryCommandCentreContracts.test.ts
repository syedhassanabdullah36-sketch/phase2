import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DELIVERY_COMMAND_CENTRE_NON_CLAIMS,
  DELIVERY_COMMAND_CENTRE_VERSION,
  DeliveryCommandCentreErrorCode,
  MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE,
  REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS,
  type CollectionAnalyticsRecord,
  type ComputeDeliveryCommandCentreInput,
  type DeliveryAttemptAnalyticsRecord,
  type DeliveryStopAnalyticsRecord,
  type DeliveryTripAnalyticsRecord,
  type DriverVehicleWorkloadRecord,
  type OfflineOpAnalyticsRecord,
  type PodAnalyticsRecord,
  type ReconciliationAnalyticsRecord,
  type ReturnAnalyticsRecord,
} from '../src/shared/deliveryCommandCentreContracts.ts';
import { computeDeliveryCommandCentreSnapshot } from '../src/shared/deliveryCommandCentreAnalytics.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverSettlementId,
  type PodRecordId,
} from '../src/shared/deliveryContracts.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import type { PaisaAmount } from '../src/shared/money.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type { AnalyticsSourceEnvelope } from '../src/shared/warehouseCommandCentreContracts.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-lahore-1' as WarehouseId;
const ACTOR_MGR = 'actor-manager-1' as ActorId;
const ACTOR_DRV_A = 'actor-driver-a' as ActorId;
const ACTOR_DRV_B = 'actor-driver-b' as ActorId;
const VEH_1 = 'veh-van-01' as VehicleRefId;
const VEH_2 = 'veh-van-02' as VehicleRefId;
const TRIP_1 = 'trip-001' as DeliveryTripId;
const TRIP_2 = 'trip-002' as DeliveryTripId;
const WINDOW_START = '2026-12-01T00:00:00Z';
const WINDOW_END = '2026-12-01T23:59:59Z';
const REPORTING_AS_OF = '2026-12-02T00:10:00Z';
const UPDATED_FRESH = '2026-12-02T00:05:00Z';

function env<T>(
  sourceId: string,
  records: readonly T[] | null,
  overrides: Partial<AnalyticsSourceEnvelope<T>> = {},
): AnalyticsSourceEnvelope<T> {
  return {
    sourceId,
    tenantId: TENANT_A,
    availability: records === null ? 'unavailable' : 'available',
    snapshotId: `snap-${sourceId}-1`,
    snapshotVersion: 1,
    lastVerifiedUpdatedAtUtc: UPDATED_FRESH,
    conflictingSnapshotDetected: false,
    isAuthoritativeLiveDb: false,
    records,
    ...overrides,
  };
}

function makeBaseInput(overrides: Partial<ComputeDeliveryCommandCentreInput> = {}): ComputeDeliveryCommandCentreInput {
  const trips: DeliveryTripAnalyticsRecord[] = [
    {
      tripId: TRIP_1,
      tenantId: TENANT_A,
      warehouseId: WH_1,
      status: 'reconciling',
      plannedStopCount: 4,
      completedStopCount: 2,
      assignmentRefId: 'asgn-1' as DriverAssignmentRefId,
      driverActorId: ACTOR_DRV_B,
      vehicleRefId: VEH_2,
      hasUnresolvedException: true,
      isDelayed: true,
      eventOccurredAtUtc: '2026-12-01T08:00:00Z',
    },
    {
      tripId: TRIP_2,
      tenantId: TENANT_A,
      warehouseId: WH_1,
      status: 'closed',
      plannedStopCount: 3,
      completedStopCount: 3,
      assignmentRefId: 'asgn-2' as DriverAssignmentRefId,
      driverActorId: ACTOR_DRV_A,
      vehicleRefId: VEH_1,
      hasUnresolvedException: false,
      isDelayed: false,
      eventOccurredAtUtc: '2026-12-01T09:00:00Z',
    },
  ];

  const stops: DeliveryStopAnalyticsRecord[] = [
    {
      stopId: 'stop-1' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      status: 'delivered_verified',
      outcomeBucket: 'delivered',
      latestAttemptId: 'att-1' as DeliveryAttemptId,
      podRecordId: 'pod-1' as PodRecordId,
      podStatus: 'verified',
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T10:00:00Z',
    },
    {
      stopId: 'stop-2' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      status: 'delivered_verified',
      outcomeBucket: 'delivered',
      latestAttemptId: 'att-2' as DeliveryAttemptId,
      podRecordId: 'pod-2' as PodRecordId,
      podStatus: 'uploaded_unverified',
      isDisputed: true, // disputed stop MUST NOT count as clean delivered
      eventOccurredAtUtc: '2026-12-01T11:00:00Z',
    },
    {
      stopId: 'stop-3' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      status: 'partially_delivered',
      outcomeBucket: 'partial',
      latestAttemptId: 'att-3' as DeliveryAttemptId,
      podRecordId: 'pod-3' as PodRecordId,
      podStatus: 'verified',
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T12:00:00Z',
    },
    {
      stopId: 'stop-4' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      status: 'failed_pending_return',
      outcomeBucket: 'failed',
      latestAttemptId: 'att-4' as DeliveryAttemptId,
      podRecordId: null,
      podStatus: null,
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T13:00:00Z',
    },
    {
      stopId: 'stop-5' as DeliveryTripStopId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      status: 'rescheduled',
      outcomeBucket: 'rescheduled',
      latestAttemptId: 'att-5' as DeliveryAttemptId,
      podRecordId: null,
      podStatus: null,
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T14:00:00Z',
    },
    {
      stopId: 'stop-6' as DeliveryTripStopId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      status: 'cancelled_pre_dispatch',
      outcomeBucket: 'cancelled_pre_dispatch',
      latestAttemptId: null,
      podRecordId: null,
      podStatus: null,
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T07:00:00Z',
    },
    {
      stopId: 'stop-7' as DeliveryTripStopId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      status: 'delivered_pending_pod',
      outcomeBucket: 'unresolved',
      latestAttemptId: 'att-6' as DeliveryAttemptId,
      podRecordId: null,
      podStatus: null,
      isDisputed: false,
      eventOccurredAtUtc: '2026-12-01T15:00:00Z',
    },
  ];

  const attempts: DeliveryAttemptAnalyticsRecord[] = [
    {
      attemptId: 'att-1' as DeliveryAttemptId,
      stopId: 'stop-1' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      attemptNumber: 1,
      outcomeBucket: 'delivered',
      isReplayedDuplicate: false,
      eventOccurredAtUtc: '2026-12-01T10:00:00Z',
    },
    {
      attemptId: 'att-1-dup' as DeliveryAttemptId,
      stopId: 'stop-1' as DeliveryTripStopId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      attemptNumber: 1,
      outcomeBucket: 'delivered',
      isReplayedDuplicate: true,
      eventOccurredAtUtc: '2026-12-01T10:01:00Z',
    },
  ];

  const pods: PodAnalyticsRecord[] = [
    {
      podRecordId: 'pod-1' as PodRecordId,
      stopId: 'stop-1' as DeliveryTripStopId,
      attemptId: 'att-1' as DeliveryAttemptId,
      tenantId: TENANT_A,
      status: 'verified',
      eventOccurredAtUtc: '2026-12-01T10:05:00Z',
    },
    {
      podRecordId: 'pod-2' as PodRecordId,
      stopId: 'stop-2' as DeliveryTripStopId,
      attemptId: 'att-2' as DeliveryAttemptId,
      tenantId: TENANT_A,
      status: 'uploaded_unverified',
      eventOccurredAtUtc: '2026-12-01T11:05:00Z',
    },
    {
      podRecordId: 'pod-3' as PodRecordId,
      stopId: 'stop-3' as DeliveryTripStopId,
      attemptId: 'att-3' as DeliveryAttemptId,
      tenantId: TENANT_A,
      status: 'rejected_tampered',
      eventOccurredAtUtc: '2026-12-01T12:05:00Z',
    },
    {
      podRecordId: 'pod-4' as PodRecordId,
      stopId: 'stop-4' as DeliveryTripStopId,
      attemptId: 'att-4' as DeliveryAttemptId,
      tenantId: TENANT_A,
      status: 'pending_upload',
      eventOccurredAtUtc: '2026-12-01T13:05:00Z',
    },
  ];

  const returns: ReturnAnalyticsRecord[] = [
    {
      returnRecordId: 'ret-1',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      driverDeclaredReturnQty: 10_000n as ScaledQuantity,
      warehousePhysicallyReceivedReturnQty: 8_000n as ScaledQuantity,
      disputedQty: 1_500n as ScaledQuantity,
      unresolvedQty: 500n as ScaledQuantity,
      eventOccurredAtUtc: '2026-12-01T18:00:00Z',
    },
  ];

  const collections: CollectionAnalyticsRecord[] = [
    {
      declarationId: 'col-1' as CollectionDeclarationId,
      tripId: TRIP_1,
      settlementId: 'stl-1' as DriverSettlementId,
      tenantId: TENANT_A,
      currency: 'PKR',
      expectedAmountPaisa: 500_000n as PaisaAmount,
      declaredAmountPaisa: 480_000n as PaisaAmount,
      verifiedAmountPaisa: 470_000n as PaisaAmount,
      postedAmountPaisa: null,
      eventOccurredAtUtc: '2026-12-01T19:00:00Z',
    },
  ];

  const reconciliations: ReconciliationAnalyticsRecord[] = [
    {
      reconciliationId: 'rec-1',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      status: 'unresolved_discrepancies',
      unresolvedVarianceCount: 2,
      varianceCategories: ['cash_shortage', 'return_declared_not_received'],
      eventOccurredAtUtc: '2026-12-01T20:00:00Z',
    },
    {
      reconciliationId: 'rec-2',
      tripId: TRIP_2,
      tenantId: TENANT_A,
      status: 'balanced',
      unresolvedVarianceCount: 0,
      varianceCategories: [],
      eventOccurredAtUtc: '2026-12-01T20:30:00Z',
    },
  ];

  const offlineOps: OfflineOpAnalyticsRecord[] = [
    {
      operationId: 'op-1',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      replayStatus: 'pending_local',
      blocked: false,
      eventOccurredAtUtc: '2026-12-01T21:00:00Z',
    },
    {
      operationId: 'op-2',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      replayStatus: 'sequence_gap_held',
      blocked: true,
      eventOccurredAtUtc: '2026-12-01T21:05:00Z',
    },
    {
      operationId: 'op-3',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      replayStatus: 'unresolved_interrupted',
      blocked: false,
      eventOccurredAtUtc: '2026-12-01T21:10:00Z',
    },
    {
      operationId: 'op-4',
      tripId: TRIP_1,
      tenantId: TENANT_A,
      replayStatus: 'retry_exhausted',
      blocked: false,
      eventOccurredAtUtc: '2026-12-01T21:15:00Z',
    },
  ];

  const assignments: DriverVehicleWorkloadRecord[] = [
    {
      assignmentRefId: 'asgn-1' as DriverAssignmentRefId,
      tripId: TRIP_1,
      tenantId: TENANT_A,
      driverActorId: ACTOR_DRV_B,
      vehicleRefId: VEH_2,
      authoritativeRefVerified: true,
      assignedStopCount: 4,
      eventOccurredAtUtc: '2026-12-01T07:30:00Z',
    },
    {
      assignmentRefId: 'asgn-2' as DriverAssignmentRefId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      driverActorId: ACTOR_DRV_A,
      vehicleRefId: VEH_1,
      authoritativeRefVerified: true,
      assignedStopCount: 3,
      eventOccurredAtUtc: '2026-12-01T07:35:00Z',
    },
    {
      assignmentRefId: 'asgn-3' as DriverAssignmentRefId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      driverActorId: ACTOR_DRV_A,
      vehicleRefId: VEH_1,
      authoritativeRefVerified: true,
      assignedStopCount: 2,
      eventOccurredAtUtc: '2026-12-01T07:40:00Z',
    },
    {
      assignmentRefId: 'asgn-unverified' as DriverAssignmentRefId,
      tripId: TRIP_2,
      tenantId: TENANT_A,
      driverActorId: 'actor-unverified' as ActorId,
      vehicleRefId: VEH_1,
      authoritativeRefVerified: false,
      assignedStopCount: 5,
      eventOccurredAtUtc: '2026-12-01T07:45:00Z',
    },
  ];

  return {
    calculationId: 'calc-p817-001',
    tenantId: TENANT_A,
    windowStartUtc: WINDOW_START,
    windowEndUtc: WINDOW_END,
    reportingAsOfUtc: REPORTING_AS_OF,
    maxFreshnessAgeSeconds: 900,
    p6PaymentsPostingAvailable: false,
    sources: {
      trips: env('trips', trips),
      stops: env('stops', stops),
      attempts: env('attempts', attempts),
      pods: env('pods', pods),
      returns: env('returns', returns),
      collections: env('collections', collections),
      reconciliations: env('reconciliations', reconciliations),
      offlineOps: env('offlineOps', offlineOps),
      assignments: env('assignments', assignments),
    },
    auth: {
      authResolverAvailable: true,
      tenantContext: {
        tenantId: TENANT_A,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
      principal: {
        actorId: ACTOR_MGR,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT_A,
        roleIds: ['delivery_manager'],
        permissions: [DELIVERY_PROVISIONAL_PERMISSIONS.RECONCILIATION_READ],
      },
    },
    ...overrides,
  };
}

test('P8.17 computes exact read-only snapshot across all 9 sources with non-claims intact', () => {
  const input = makeBaseInput();
  const snap = computeDeliveryCommandCentreSnapshot(input);

  assert.equal(snap.contractVersion, DELIVERY_COMMAND_CENTRE_VERSION);
  assert.equal(snap.authorized, true);
  assert.equal(snap.lockSubTier, DELIVERY_LOCK_SUB_TIER);
  assert.equal(snap.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
  assert.equal(snap.isReadOnlyAnalytics, true);
  assert.equal(snap.liveDatabaseBacked, false);
  assert.equal(snap.realTimeVerified, false);
  assert.equal(snap.hasGpsTelemetry, false);
  assert.equal(snap.hasEtaOrDistanceProvider, false);
  assert.equal(snap.hasFinancialPostingAuthority, false);
  assert.equal(snap.mutatesSourceRecords, false);
  assert.equal(snap.mutatesInventoryOrReservations, false);
  assert.equal(snap.issuesReceiptOrRefundOrSettlement, false);
  assert.equal(snap.interpretsUnavailableAsZero, false);
  assert.equal(snap.autoAssignsOrApprovesAlerts, false);
  assert.equal(snap.enablesWarehousePosting, false);
  assert.equal(snap.mutatesP3P5P6P7Authority, false);
  assert.equal(snap.isLiveAuthorization, false);
  assert.equal(snap.isPersisted, false);
  assert.deepEqual(snap.requiredLiveAdapters, REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS);
  assert.equal(DELIVERY_COMMAND_CENTRE_NON_CLAIMS.lockSubTier, '5.75');

  // External telemetry strictly unavailable.
  assert.deepEqual(snap.externalTelemetry, {
    gpsTelemetry: 'unavailable',
    etaProvider: 'unavailable',
    distanceProvider: 'unavailable',
  });

  // Trips.
  assert.equal(snap.execution.totalTrips.value, 2n);
  assert.equal(snap.execution.delayedTrips.value, 1n);
  assert.equal(snap.execution.unresolvedTrips.value, 1n);

  // Stops: 7 total, 1 cancelled_pre_dispatch -> eligible denominator 6n.
  // Only stop-1 is cleanly delivered (stop-2 is disputed, so excluded!).
  assert.equal(snap.execution.totalPlannedStops.value, 7n);
  assert.equal(snap.execution.deliveredStops.value, 1n);
  assert.equal(snap.execution.partialStops.value, 1n);
  assert.equal(snap.execution.failedStops.value, 1n);
  assert.equal(snap.execution.rescheduledStops.value, 1n);
  assert.equal(snap.execution.cancelledPreDispatchStops.value, 1n);
  assert.equal(snap.execution.unresolvedStops.value, 1n);
  assert.equal(snap.execution.disputedStops.value, 1n);
  assert.equal(snap.execution.cleanDeliveryCompletionRate.numerator, 1n);
  assert.equal(snap.execution.cleanDeliveryCompletionRate.denominator, 6n);
  assert.equal(snap.execution.cleanDeliveryCompletionRate.basisPoints, 1666); // floor(10000 / 6)

  // Replayed attempt excluded from unique attempts.
  assert.equal(snap.execution.uniqueAttempts.value, 1n);
  assert.equal(snap.execution.excludedReplayedAttempts.value, 1n);

  // PODs: 4 total, 1 verified, 2 missing/unverified, 1 disputed/rejected.
  assert.equal(snap.podEvidence.totalPods.value, 4n);
  assert.equal(snap.podEvidence.verifiedPods.value, 1n);
  assert.equal(snap.podEvidence.missingOrUnverifiedPods.value, 2n);
  assert.equal(snap.podEvidence.disputedOrRejectedPods.value, 1n);
  assert.equal(snap.podEvidence.podVerificationRate.basisPoints, 2500);

  // Returns (exact BigInt scaled quantities).
  assert.equal(snap.returns.totalDriverDeclaredReturnQty.value, 10_000n);
  assert.equal(snap.returns.totalWarehousePhysicallyReceivedReturnQty.value, 8_000n);
  assert.equal(snap.returns.totalDisputedReturnQty.value, 1_500n);
  assert.equal(snap.returns.totalUnresolvedReturnQty.value, 500n);
  assert.equal(snap.returns.declaredMinusReceivedDeltaQty.value, 2_000n);

  // Collections (exact BigInt paisa PKR; posted strictly unavailable when P6 unavailable).
  assert.equal(snap.collections.currency, 'PKR');
  assert.equal(snap.collections.totalExpectedPaisa.value, 500_000n);
  assert.equal(snap.collections.totalDeclaredPaisa.value, 480_000n);
  assert.equal(snap.collections.totalVerifiedPaisa.value, 470_000n);
  assert.equal(snap.collections.declaredMinusVerifiedVariancePaisa.value, 10_000n);
  assert.equal(snap.collections.totalPostedPaisa.status, 'unavailable');
  assert.equal(snap.collections.totalPostedPaisa.value, null);

  // Reconciliations.
  assert.equal(snap.reconciliations.totalReconciliations.value, 2n);
  assert.equal(snap.reconciliations.balancedCount.value, 1n);
  assert.equal(snap.reconciliations.unresolvedDiscrepancyCount.value, 1n);
  assert.equal(snap.reconciliations.incompleteCount.value, 0n);
  assert.equal(snap.reconciliations.totalUnresolvedVariances.value, 2n);

  // Offline backlog.
  assert.equal(snap.offlineBacklog.totalOfflineOps.value, 4n);
  assert.equal(snap.offlineBacklog.awaitingReplayCount.value, 1n);
  assert.equal(snap.offlineBacklog.blockedOrConflictedCount.value, 1n);
  assert.equal(snap.offlineBacklog.interruptedCount.value, 1n);
  assert.equal(snap.offlineBacklog.retryExhaustedCount.value, 1n);

  // Authoritative-only workload sorted deterministically by driverActorId then vehicleRefId.
  assert.equal(snap.workload.status, 'verified');
  assert.equal(snap.workload.unverifiedAssignmentCount, 1n);
  assert.deepEqual(snap.workload.verifiedAssignments, [
    {
      driverActorId: ACTOR_DRV_A,
      vehicleRefId: VEH_1,
      verifiedTripCount: 2n,
      assignedStopCount: 5n,
    },
    {
      driverActorId: ACTOR_DRV_B,
      vehicleRefId: VEH_2,
      verifiedTripCount: 1n,
      assignedStopCount: 4n,
    },
  ]);

  // All alerts are strictly advisory.
  assert.ok(snap.advisoryAlerts.length >= 6);
  for (const alert of snap.advisoryAlerts) {
    assert.equal(alert.advisoryOnly, true);
    assert.equal(alert.autoActionTaken, false);
  }
  assert.equal(Object.isFrozen(snap), true);
});

test('P8.17 enforces auth, NO_AI, untrusted claims, permission, and tenant isolation gates', () => {
  const base = makeBaseInput();

  // Auth resolver unavailable.
  const noAuth = computeDeliveryCommandCentreSnapshot({
    ...base,
    auth: { ...base.auth, authResolverAvailable: false },
  });
  assert.equal(noAuth.authorized, false);
  assert.equal(noAuth.execution.totalTrips.value, null);
  assert.equal(noAuth.issues[0]?.code, DeliveryCommandCentreErrorCode.AuthUnavailable);

  // Unverified tenantContext source.
  const badSource = computeDeliveryCommandCentreSnapshot({
    ...base,
    auth: { ...base.auth, tenantContext: { ...base.auth.tenantContext, source: 'header' as 'auth_token' } },
  });
  assert.equal(badSource.authorized, false);
  assert.equal(badSource.issues[0]?.code, DeliveryCommandCentreErrorCode.AuthUnavailable);

  // AI agent denied (NO_AI).
  const aiSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    auth: { ...base.auth, principal: { ...base.auth.principal, actorKind: ActorKind.AiAgent } },
  });
  assert.equal(aiSnap.authorized, false);
  assert.equal(aiSnap.issues[0]?.code, DeliveryCommandCentreErrorCode.AiActorForbidden);

  // Untrusted client claims rejected.
  for (const untrustedClientClaims of [
    { bypassAuth: true },
    { assertedTenantId: TENANT_B },
    { assertedRoleIds: ['super_admin'] },
  ]) {
    const claimed = computeDeliveryCommandCentreSnapshot({
      ...base,
      auth: { ...base.auth, untrustedClientClaims },
    });
    assert.equal(claimed.authorized, false);
    assert.equal(claimed.issues[0]?.code, DeliveryCommandCentreErrorCode.UntrustedClientClaim);
  }

  // Cross-tenant principal mismatch.
  const crossPrincipal = computeDeliveryCommandCentreSnapshot({
    ...base,
    auth: { ...base.auth, principal: { ...base.auth.principal, tenantId: TENANT_B } },
  });
  assert.equal(crossPrincipal.authorized, false);
  assert.equal(crossPrincipal.issues[0]?.code, DeliveryCommandCentreErrorCode.CrossTenantDenied);

  // Missing RECONCILIATION_READ permission.
  const noPerm = computeDeliveryCommandCentreSnapshot({
    ...base,
    auth: { ...base.auth, principal: { ...base.auth.principal, permissions: [] } },
  });
  assert.equal(noPerm.authorized, false);
  assert.equal(noPerm.issues[0]?.code, DeliveryCommandCentreErrorCode.PermissionDenied);

  // Cross-tenant source envelope.
  const crossEnv = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', base.sources.trips.records, { tenantId: TENANT_B }),
    },
  });
  assert.equal(crossEnv.execution.totalTrips.status, 'unavailable');
  assert.equal(crossEnv.execution.totalTrips.value, null);
  assert.ok(crossEnv.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.CrossTenantDenied && i.sourceId === 'trips'));

  // Cross-tenant record smuggled inside valid envelope.
  const badTrip: DeliveryTripAnalyticsRecord = {
    ...base.sources.trips.records![0]!,
    tripId: 'trip-leak' as DeliveryTripId,
    tenantId: TENANT_B,
  };
  const crossRec = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', [...base.sources.trips.records!, badTrip]),
    },
  });
  assert.equal(crossRec.execution.totalTrips.status, 'unavailable');
  assert.equal(crossRec.execution.totalTrips.value, null);
  assert.ok(crossRec.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.CrossTenantDenied));
});

test('P8.17 distinguishes genuine zero from unavailable, incomplete, and not-applicable ratios', () => {
  const base = makeBaseInput();

  // Genuine empty arrays produce 0n, and 0/0 completion rate is not_applicable.
  const emptySnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      trips: env('trips', []),
      stops: env('stops', []),
      attempts: env('attempts', []),
      pods: env('pods', []),
      returns: env('returns', []),
      collections: env('collections', []),
      reconciliations: env('reconciliations', []),
      offlineOps: env('offlineOps', []),
      assignments: env('assignments', []),
    },
  });
  assert.equal(emptySnap.execution.totalTrips.value, 0n);
  assert.equal(emptySnap.execution.cleanDeliveryCompletionRate.status, 'not_applicable');
  assert.equal(emptySnap.execution.cleanDeliveryCompletionRate.basisPoints, null);
  assert.equal(emptySnap.podEvidence.podVerificationRate.status, 'not_applicable');
  assert.equal(emptySnap.returns.totalDriverDeclaredReturnQty.value, 0n);
  assert.equal(emptySnap.collections.currency, null);
  assert.equal(emptySnap.collections.totalExpectedPaisa.value, 0n);

  // Unavailable sources (records: null) stay strictly unavailable with null values.
  const unavailSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      returns: env<ReturnAnalyticsRecord>('returns', null),
      collections: env<CollectionAnalyticsRecord>('collections', null),
      assignments: env<DriverVehicleWorkloadRecord>('assignments', null),
    },
  });
  assert.equal(unavailSnap.returns.totalDriverDeclaredReturnQty.status, 'unavailable');
  assert.equal(unavailSnap.returns.totalDriverDeclaredReturnQty.value, null);
  assert.equal(unavailSnap.collections.totalDeclaredPaisa.status, 'unavailable');
  assert.equal(unavailSnap.collections.totalDeclaredPaisa.value, null);
  assert.equal(unavailSnap.workload.status, 'unavailable');
  assert.equal(unavailSnap.workload.verifiedAssignments, null);

  // Incomplete warehouse return receipt & unverified collection MUST remain unavailable (never 0n).
  const incompleteSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      returns: env('returns', [
        { ...base.sources.returns.records![0]!, warehousePhysicallyReceivedReturnQty: null },
      ]),
      collections: env('collections', [
        { ...base.sources.collections.records![0]!, verifiedAmountPaisa: null },
      ]),
    },
  });
  assert.equal(incompleteSnap.returns.totalDriverDeclaredReturnQty.value, 10_000n);
  assert.equal(incompleteSnap.returns.totalWarehousePhysicallyReceivedReturnQty.status, 'unavailable');
  assert.equal(incompleteSnap.returns.totalWarehousePhysicallyReceivedReturnQty.value, null);
  assert.equal(incompleteSnap.returns.declaredMinusReceivedDeltaQty.status, 'unavailable');
  assert.equal(incompleteSnap.collections.totalVerifiedPaisa.status, 'unavailable');
  assert.equal(incompleteSnap.collections.declaredMinusVerifiedVariancePaisa.status, 'unavailable');
});

test('P8.17 deduplicates duplicate records across sources and rejects invalid BigInt money/qty/currency', () => {
  const base = makeBaseInput();

  // Duplicate records across trips/stops/attempts.
  const dupSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', [...base.sources.trips.records!, base.sources.trips.records![0]!]),
      stops: env('stops', [...base.sources.stops.records!, base.sources.stops.records![0]!]),
      attempts: env('attempts', [...base.sources.attempts.records!, base.sources.attempts.records![0]!]),
    },
  });
  assert.equal(dupSnap.execution.totalTrips.value, 2n);
  assert.equal(dupSnap.execution.totalPlannedStops.value, 7n);
  assert.equal(dupSnap.execution.uniqueAttempts.value, 1n);
  assert.equal(dupSnap.issues.filter((i) => i.code === DeliveryCommandCentreErrorCode.DuplicateRecordDetected).length, 3);

  // Float / JS number forbidden in collections.
  const floatSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      collections: env('collections', [
        { ...base.sources.collections.records![0]!, declaredAmountPaisa: 4800.5 as unknown as PaisaAmount },
      ]),
    },
  });
  assert.equal(floatSnap.collections.totalDeclaredPaisa.value, null);
  assert.ok(floatSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.FloatingPointForbidden));

  // Negative verifiedAmountPaisa rejected as InvalidAmount.
  const negVerifiedSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      collections: env('collections', [
        { ...base.sources.collections.records![0]!, verifiedAmountPaisa: -1n as PaisaAmount },
      ]),
    },
  });
  assert.equal(negVerifiedSnap.collections.totalVerifiedPaisa.value, null);
  assert.ok(negVerifiedSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.InvalidAmount));

  // Non-PKR currency rejected.
  const usdSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      collections: env('collections', [
        { ...base.sources.collections.records![0]!, currency: 'USD' as 'PKR' },
      ]),
    },
  });
  assert.equal(usdSnap.collections.totalExpectedPaisa.value, null);
  assert.ok(usdSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.CurrencyMismatch));

  // Negative return quantity rejected.
  const badQtySnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      returns: env('returns', [
        { ...base.sources.returns.records![0]!, driverDeclaredReturnQty: -5n as ScaledQuantity },
      ]),
    },
  });
  assert.equal(badQtySnap.returns.totalDriverDeclaredReturnQty.value, null);
  assert.ok(badQtySnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.InvalidQuantity));
});

test('P8.17 enforces event-time vs reporting-time windows, staleness, conflicts, and record cap', () => {
  const base = makeBaseInput();

  // Invalid window: windowEndUtc > reportingAsOfUtc.
  const badWindow = computeDeliveryCommandCentreSnapshot({
    ...base,
    windowEndUtc: '2026-12-03T00:00:00Z',
  });
  assert.equal(badWindow.authorized, true);
  assert.equal(badWindow.execution.totalTrips.value, null);
  assert.equal(badWindow.issues[0]?.code, DeliveryCommandCentreErrorCode.InvalidWindow);

  // Out-of-window record excluded by event time.
  const earlyTrip: DeliveryTripAnalyticsRecord = {
    ...base.sources.trips.records![0]!,
    tripId: 'trip-early' as DeliveryTripId,
    eventOccurredAtUtc: '2026-11-30T23:59:59Z',
  };
  const winSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', [...base.sources.trips.records!, earlyTrip]),
    },
  });
  assert.equal(winSnap.execution.totalTrips.value, 2n);

  // Stale source marks metrics stale and emits advisory alert.
  const staleSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', base.sources.trips.records, {
        lastVerifiedUpdatedAtUtc: '2026-12-01T20:00:00Z',
      }),
    },
  });
  assert.equal(staleSnap.execution.totalTrips.status, 'stale');
  assert.ok(staleSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.StaleSourceData));
  assert.ok(staleSnap.advisoryAlerts.some((a) => a.category === 'stale_or_unavailable_source_data'));

  // Conflicting snapshot marks metrics conflicting and null.
  const conflictSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      pods: env('pods', base.sources.pods.records, { conflictingSnapshotDetected: true }),
    },
  });
  assert.equal(conflictSnap.podEvidence.totalPods.status, 'conflicting');
  assert.equal(conflictSnap.podEvidence.totalPods.value, null);
  assert.ok(conflictSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.ConflictingSourceSnapshot));

  // Exceeding record cap fails closed for that source.
  const oversized = Array.from({ length: MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE + 1 }, (_, idx) => ({
    ...base.sources.trips.records![0]!,
    tripId: `trip-cap-${idx}` as DeliveryTripId,
  }));
  const capSnap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', oversized),
    },
  });
  assert.equal(capSnap.execution.totalTrips.status, 'unavailable');
  assert.equal(capSnap.execution.totalTrips.value, null);
  assert.ok(capSnap.issues.some((i) => i.code === DeliveryCommandCentreErrorCode.SourceLimitExceeded));
});

test('P8.17 is strictly deterministic, non-mutating, and passes static purity scan', () => {
  const input = makeBaseInput();
  const beforeJson = JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

  const first = computeDeliveryCommandCentreSnapshot(input);
  const second = computeDeliveryCommandCentreSnapshot(input);
  assert.deepEqual(first, second);

  const afterJson = JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  assert.equal(afterJson, beforeJson);

  const src = readFileSync('src/shared/deliveryCommandCentreAnalytics.ts', 'utf8');
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const forbidden = [
    'Date.now',
    'new Date',
    'Math.random',
    '.localeCompare',
    'parseFloat',
    '.toFixed',
    'process.env',
    'localStorage',
    'sessionStorage',
    'console.log',
    'eval(',
    'new Function',
  ];
  for (const token of forbidden) {
    assert.equal(codeOnly.includes(token), false, `Forbidden token '${token}' found in deliveryCommandCentreAnalytics.ts`);
  }
});

test('P8.19-F02 regression: unknown freshness source envelope never reports verified metric status', () => {
  const base = makeBaseInput();
  const snap = computeDeliveryCommandCentreSnapshot({
    ...base,
    sources: {
      ...base.sources,
      trips: env('trips', base.sources.trips.records, { lastVerifiedUpdatedAtUtc: null }),
    },
  });
  const tripsReport = snap.sourceQualityReports.find((r) => r.sourceId === 'trips');
  assert.equal(tripsReport?.freshness, 'unknown');
  assert.equal(snap.execution.totalTrips.status, 'partial');
});

