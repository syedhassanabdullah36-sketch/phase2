/**
 * P8.17 — Pure Read-Only Delivery Command Centre Analytics Engine.
 *
 * Deterministic, zero-mutation aggregation computing operational read models
 * across P8.09–P8.16 source envelopes without becoming an authority, posting
 * system, or live/real-time analytics store.
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Exact BigInt arithmetic for quantities (`QUANTITY_SCALE = 1000`),
 *   currency (`PKR` paisa), and basis-point ratios (`numerator * 10000n / denominator`).
 * - Never coerces unavailable/unknown data to `0`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import {
  DELIVERY_COMMAND_CENTRE_NON_CLAIMS,
  DELIVERY_COMMAND_CENTRE_VERSION,
  DeliveryCommandCentreErrorCode,
  MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE,
  REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS,
  type ComputeDeliveryCommandCentreInput,
  type DeliveryAdvisoryAlert,
  type DeliveryAlertCategory,
  type DeliveryAlertSeverity,
  type DeliveryCommandCentreIssue,
  type DeliveryCommandCentreSnapshot,
  type DeliveryRatioMetric,
  type DriverWorkloadSummaryItem,
  type WorkloadVisibilityMetrics,
} from './deliveryCommandCentreContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
  type PodStatus,
} from './deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind, type TenantId } from './security.ts';
import type {
  AnalyticsSourceEnvelope,
  DataAvailabilityState,
  DataFreshnessState,
  MetricStatus,
  MetricValue,
  SourceQualityReport,
} from './warehouseCommandCentreContracts.ts';

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

const DISPUTED_POD_STATUSES: ReadonlySet<PodStatus> = new Set([
  'rejected_tampered',
  'rejected_insufficient',
  'expired_disputed',
]);

const AWAITING_REPLAY_STATUSES = new Set([
  'pending_local',
  'queued_for_upload',
  'in_flight',
]);

const BLOCKED_OFFLINE_STATUSES = new Set([
  'sequence_gap_held',
  'dependency_blocked',
  'conflicted',
  'rejected',
]);

function parseStrictUtcMs(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || !STRICT_ISO_UTC_RE.test(iso)) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function unavail<T>(reason: string): MetricValue<T> {
  return Object.freeze({ status: 'unavailable' as const, value: null, reason });
}

function nullMetric<T>(status: MetricStatus, label: string): MetricValue<T> {
  const s: MetricStatus = status === 'conflicting' ? 'conflicting' : 'unavailable';
  const reason = s === 'conflicting' ? `${label} snapshot conflict detected.` : `${label} source unavailable.`;
  return Object.freeze({ status: s, value: null, reason });
}

function metric<T>(status: MetricStatus, value: T | null, reason: string | null = null): MetricValue<T> {
  return Object.freeze({ status, value, reason });
}

function computeBasisPointsRatio(
  metricId: string,
  sourceStatus: MetricStatus,
  numerator: bigint | null,
  denominator: bigint | null,
  reasonIfUnavailable: string | null,
): DeliveryRatioMetric {
  if (sourceStatus === 'unavailable' || sourceStatus === 'conflicting' || numerator === null || denominator === null) {
    return Object.freeze({
      metricId,
      status: sourceStatus === 'conflicting' ? 'conflicting' : 'unavailable',
      numerator: null,
      denominator: null,
      unit: 'basis_points' as const,
      basisPoints: null,
      reason: reasonIfUnavailable ?? 'Source data unavailable.',
    });
  }
  if (denominator === 0n) {
    return Object.freeze({
      metricId,
      status: 'not_applicable' as const,
      numerator,
      denominator,
      unit: 'basis_points' as const,
      basisPoints: null,
      reason: 'Denominator is zero; ratio is not applicable.',
    });
  }
  const bps = Number((numerator * 10_000n) / denominator);
  return Object.freeze({
    metricId,
    status: sourceStatus,
    numerator,
    denominator,
    unit: 'basis_points' as const,
    basisPoints: bps,
    reason: null,
  });
}

function evaluateSourceQuality<T extends { readonly tenantId: TenantId; readonly eventOccurredAtUtc: string }>(params: {
  envelope: AnalyticsSourceEnvelope<T>;
  tenantId: TenantId;
  windowStartMs: number;
  windowEndMs: number;
  reportingAsOfMs: number;
  maxFreshnessAgeSeconds: number;
  issues: DeliveryCommandCentreIssue[];
  alerts: DeliveryAdvisoryAlert[];
  nextAlertId: () => string;
}): {
  report: SourceQualityReport;
  usableRecords: T[] | null;
  metricStatus: MetricStatus;
} {
  const { envelope, tenantId, windowStartMs, windowEndMs, reportingAsOfMs, maxFreshnessAgeSeconds, issues, alerts, nextAlertId } = params;

  const updatedMs = parseStrictUtcMs(envelope.lastVerifiedUpdatedAtUtc);
  let ageSeconds: number | null = null;
  let freshness: DataFreshnessState = 'unknown';

  if (envelope.availability === 'unavailable' || envelope.records === null) {
    freshness = 'unavailable';
    issues.push({
      code: DeliveryCommandCentreErrorCode.SourceUnavailable,
      severity: 'warning',
      sourceId: envelope.sourceId,
      message: `Source '${envelope.sourceId}' is unavailable; metrics remain null (never coerced to 0).`,
    });
    alerts.push(
      Object.freeze({
        alertId: nextAlertId(),
        category: 'stale_or_unavailable_source_data',
        severity: 'warning',
        sourceId: envelope.sourceId,
        message: `Source '${envelope.sourceId}' is unavailable.`,
        advisoryOnly: true as const,
        autoActionTaken: false as const,
      }),
    );
    return {
      report: Object.freeze({
        sourceId: envelope.sourceId,
        availability: 'unavailable' as DataAvailabilityState,
        freshness,
        snapshotId: envelope.snapshotId,
        snapshotVersion: envelope.snapshotVersion,
        lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
        ageSeconds: null,
        recordCount: null,
        isEmpty: null,
        conflictsDetected: envelope.conflictingSnapshotDetected,
        isAuthoritativeLiveDb: false as const,
      }),
      usableRecords: null,
      metricStatus: 'unavailable',
    };
  }

  if (envelope.tenantId !== tenantId) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.CrossTenantDenied,
      severity: 'error',
      sourceId: envelope.sourceId,
      message: `Source '${envelope.sourceId}' tenantId crosses requested tenant boundary.`,
    });
    return {
      report: Object.freeze({
        sourceId: envelope.sourceId,
        availability: 'unavailable' as DataAvailabilityState,
        freshness: 'unavailable',
        snapshotId: envelope.snapshotId,
        snapshotVersion: envelope.snapshotVersion,
        lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
        ageSeconds: null,
        recordCount: null,
        isEmpty: null,
        conflictsDetected: true,
        isAuthoritativeLiveDb: false as const,
      }),
      usableRecords: null,
      metricStatus: 'unavailable',
    };
  }

  if (envelope.conflictingSnapshotDetected) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.ConflictingSourceSnapshot,
      severity: 'error',
      sourceId: envelope.sourceId,
      message: `Conflicting snapshot detected on source '${envelope.sourceId}'.`,
    });
    return {
      report: Object.freeze({
        sourceId: envelope.sourceId,
        availability: 'conflicting',
        freshness: 'unknown',
        snapshotId: envelope.snapshotId,
        snapshotVersion: envelope.snapshotVersion,
        lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
        ageSeconds: null,
        recordCount: null,
        isEmpty: null,
        conflictsDetected: true,
        isAuthoritativeLiveDb: false as const,
      }),
      usableRecords: null,
      metricStatus: 'conflicting',
    };
  }

  if (envelope.records.length > MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.SourceLimitExceeded,
      severity: 'error',
      sourceId: envelope.sourceId,
      message: `Source '${envelope.sourceId}' exceeds record cap (${MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE}).`,
    });
    return {
      report: Object.freeze({
        sourceId: envelope.sourceId,
        availability: 'unavailable',
        freshness: 'unknown',
        snapshotId: envelope.snapshotId,
        snapshotVersion: envelope.snapshotVersion,
        lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
        ageSeconds: null,
        recordCount: null,
        isEmpty: null,
        conflictsDetected: false,
        isAuthoritativeLiveDb: false as const,
      }),
      usableRecords: null,
      metricStatus: 'unavailable',
    };
  }

  if (updatedMs !== null) {
    ageSeconds = Math.floor((reportingAsOfMs - updatedMs) / 1000);
    if (ageSeconds > maxFreshnessAgeSeconds || ageSeconds < 0) {
      freshness = 'stale';
      issues.push({
        code: DeliveryCommandCentreErrorCode.StaleSourceData,
        severity: 'warning',
        sourceId: envelope.sourceId,
        message: `Source '${envelope.sourceId}' is stale (ageSeconds=${ageSeconds}, max=${maxFreshnessAgeSeconds}).`,
      });
      alerts.push(
        Object.freeze({
          alertId: nextAlertId(),
          category: 'stale_or_unavailable_source_data',
          severity: 'warning',
          sourceId: envelope.sourceId,
          message: `Source '${envelope.sourceId}' freshness exceeded policy (${ageSeconds}s).`,
          advisoryOnly: true as const,
          autoActionTaken: false as const,
        }),
      );
    } else {
      freshness = 'fresh';
    }
  }

  // Filter strictly by tenant AND event-time window (event time <= reporting time).
  const usable: T[] = [];
  for (const rec of envelope.records) {
    if (rec.tenantId !== tenantId) {
      issues.push({
        code: DeliveryCommandCentreErrorCode.CrossTenantDenied,
        severity: 'error',
        sourceId: envelope.sourceId,
        message: `Record in source '${envelope.sourceId}' crosses tenant boundaries.`,
      });
      return {
        report: Object.freeze({
          sourceId: envelope.sourceId,
          availability: 'unavailable',
          freshness: 'unavailable',
          snapshotId: envelope.snapshotId,
          snapshotVersion: envelope.snapshotVersion,
          lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
          ageSeconds,
          recordCount: null,
          isEmpty: null,
          conflictsDetected: true,
          isAuthoritativeLiveDb: false as const,
        }),
        usableRecords: null,
        metricStatus: 'unavailable',
      };
    }
    const evMs = parseStrictUtcMs(rec.eventOccurredAtUtc);
    if (evMs === null || evMs < windowStartMs || evMs > windowEndMs || evMs > reportingAsOfMs) {
      continue;
    }
    usable.push(rec);
  }

  const availability: DataAvailabilityState =
    freshness === 'stale'
      ? 'stale'
      : envelope.availability === 'partial'
        ? 'partial'
        : usable.length === 0
          ? 'empty'
          : 'available';

  const metricStatus: MetricStatus =
    freshness === 'stale'
      ? 'stale'
      : freshness === 'unknown'
        ? 'partial'
        : envelope.availability === 'partial'
          ? 'partial'
          : 'verified';

  return {
    report: Object.freeze({
      sourceId: envelope.sourceId,
      availability,
      freshness,
      snapshotId: envelope.snapshotId,
      snapshotVersion: envelope.snapshotVersion,
      lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
      ageSeconds,
      recordCount: usable.length,
      isEmpty: usable.length === 0,
      conflictsDetected: false,
      isAuthoritativeLiveDb: false as const,
    }),
    usableRecords: usable,
    metricStatus,
  };
}

function dedupeById<T>(
  records: readonly T[],
  keyFn: (r: T) => string,
  sourceId: string,
  issues: DeliveryCommandCentreIssue[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of records) {
    const k = keyFn(r);
    if (seen.has(k)) {
      issues.push({
        code: DeliveryCommandCentreErrorCode.DuplicateRecordDetected,
        severity: 'warning',
        sourceId,
        message: `Duplicate record '${k}' excluded from '${sourceId}' aggregation.`,
      });
      continue;
    }
    seen.add(k);
    out.push(r);
  }
  return out;
}

function buildUnavailableSnapshot(
  input: ComputeDeliveryCommandCentreInput,
  issues: DeliveryCommandCentreIssue[],
  authorized: boolean,
): DeliveryCommandCentreSnapshot {
  const r = authorized ? 'Source or window invalid.' : 'Unauthorized or unverified tenant context.';
  return Object.freeze({
    contractVersion: DELIVERY_COMMAND_CENTRE_VERSION,
    calculationId: input.calculationId,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: DELIVERY_COMMAND_CENTRE_NON_CLAIMS.warehousePostingFlag,
    tenantId: input.tenantId,
    windowStartUtc: input.windowStartUtc,
    windowEndUtc: input.windowEndUtc,
    reportingAsOfUtc: input.reportingAsOfUtc,
    authorized,
    sourceQualityReports: Object.freeze([]),
    execution: Object.freeze({
      totalTrips: unavail<bigint>(r),
      delayedTrips: unavail<bigint>(r),
      unresolvedTrips: unavail<bigint>(r),
      totalPlannedStops: unavail<bigint>(r),
      deliveredStops: unavail<bigint>(r),
      partialStops: unavail<bigint>(r),
      failedStops: unavail<bigint>(r),
      rescheduledStops: unavail<bigint>(r),
      cancelledPreDispatchStops: unavail<bigint>(r),
      unresolvedStops: unavail<bigint>(r),
      disputedStops: unavail<bigint>(r),
      uniqueAttempts: unavail<bigint>(r),
      excludedReplayedAttempts: unavail<bigint>(r),
      cleanDeliveryCompletionRate: computeBasisPointsRatio('clean_delivery_completion_rate', 'unavailable', null, null, r),
    }),
    podEvidence: Object.freeze({
      totalPods: unavail<bigint>(r),
      verifiedPods: unavail<bigint>(r),
      missingOrUnverifiedPods: unavail<bigint>(r),
      disputedOrRejectedPods: unavail<bigint>(r),
      podVerificationRate: computeBasisPointsRatio('pod_verification_rate', 'unavailable', null, null, r),
    }),
    returns: Object.freeze({
      totalDriverDeclaredReturnQty: unavail<bigint>(r),
      totalWarehousePhysicallyReceivedReturnQty: unavail<bigint>(r),
      totalDisputedReturnQty: unavail<bigint>(r),
      totalUnresolvedReturnQty: unavail<bigint>(r),
      declaredMinusReceivedDeltaQty: unavail<bigint>(r),
    }),
    collections: Object.freeze({
      currency: null,
      totalExpectedPaisa: unavail<bigint>(r),
      totalDeclaredPaisa: unavail<bigint>(r),
      totalVerifiedPaisa: unavail<bigint>(r),
      totalPostedPaisa: unavail<bigint>(r),
      declaredMinusVerifiedVariancePaisa: unavail<bigint>(r),
    }),
    reconciliations: Object.freeze({
      totalReconciliations: unavail<bigint>(r),
      balancedCount: unavail<bigint>(r),
      unresolvedDiscrepancyCount: unavail<bigint>(r),
      incompleteCount: unavail<bigint>(r),
      totalUnresolvedVariances: unavail<bigint>(r),
    }),
    offlineBacklog: Object.freeze({
      totalOfflineOps: unavail<bigint>(r),
      awaitingReplayCount: unavail<bigint>(r),
      blockedOrConflictedCount: unavail<bigint>(r),
      interruptedCount: unavail<bigint>(r),
      retryExhaustedCount: unavail<bigint>(r),
    }),
    workload: Object.freeze({
      status: 'unavailable' as const,
      verifiedAssignments: null,
      unverifiedAssignmentCount: null,
      reason: r,
    }),
    externalTelemetry: Object.freeze({
      gpsTelemetry: 'unavailable' as const,
      etaProvider: 'unavailable' as const,
      distanceProvider: 'unavailable' as const,
    }),
    advisoryAlerts: Object.freeze([]),
    issues: Object.freeze(issues.map((i) => Object.freeze({ ...i }))),
    requiredLiveAdapters: REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS,
    isReadOnlyAnalytics: true as const,
    liveDatabaseBacked: false as const,
    realTimeVerified: false as const,
    hasGpsTelemetry: false as const,
    hasEtaOrDistanceProvider: false as const,
    hasFinancialPostingAuthority: false as const,
    mutatesSourceRecords: false as const,
    mutatesInventoryOrReservations: false as const,
    issuesReceiptOrRefundOrSettlement: false as const,
    interpretsUnavailableAsZero: false as const,
    autoAssignsOrApprovesAlerts: false as const,
    enablesWarehousePosting: false as const,
    mutatesP3P5P6P7Authority: false as const,
    isLiveAuthorization: false as const,
    isPersisted: false as const,
  });
}

/**
 * Pure, deterministic, read-only Delivery Command Centre snapshot builder.
 * Never coerces unavailable data to zero, never invents GPS/ETA/distance/postings,
 * and never mutates any source record or authority.
 */
export function computeDeliveryCommandCentreSnapshot(
  input: ComputeDeliveryCommandCentreInput,
): DeliveryCommandCentreSnapshot {
  const issues: DeliveryCommandCentreIssue[] = [];
  const alerts: DeliveryAdvisoryAlert[] = [];
  let alertSeq = 1;
  const nextAlertId = () => `alert:${alertSeq++}`;
  const pushAlert = (category: DeliveryAlertCategory, severity: DeliveryAlertSeverity, sourceId: string, message: string) => {
    alerts.push(
      Object.freeze({
        alertId: nextAlertId(),
        category,
        severity,
        sourceId,
        message,
        advisoryOnly: true as const,
        autoActionTaken: false as const,
      }),
    );
  };

  // 1. Auth, NO_AI, untrusted claims & tenant boundary gates.
  if (!input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: DeliveryCommandCentreErrorCode.AuthUnavailable,
      severity: 'error',
      sourceId: null,
      message: 'Authentication resolver unavailable or tenant context unverified.',
    });
    return buildUnavailableSnapshot(input, issues, false);
  }
  if (input.auth.principal.actorKind === ActorKind.AiAgent) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.AiActorForbidden,
      severity: 'error',
      sourceId: null,
      message: 'AI actor denied consequential Command Centre access (NO_AI).',
    });
    return buildUnavailableSnapshot(input, issues, false);
  }
  if (
    input.auth.untrustedClientClaims &&
    (input.auth.untrustedClientClaims.bypassAuth === true ||
      (typeof input.auth.untrustedClientClaims.assertedTenantId === 'string' &&
        input.auth.untrustedClientClaims.assertedTenantId !== input.tenantId) ||
      (Array.isArray(input.auth.untrustedClientClaims.assertedRoleIds) &&
        input.auth.untrustedClientClaims.assertedRoleIds.length > 0))
  ) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.UntrustedClientClaim,
      severity: 'error',
      sourceId: null,
      message: 'Client-supplied identity, tenant, role, or bypass claims are rejected.',
    });
    return buildUnavailableSnapshot(input, issues, false);
  }
  if (
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId
  ) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.CrossTenantDenied,
      severity: 'error',
      sourceId: null,
      message: 'Principal or tenantContext tenantId does not match requested tenantId.',
    });
    return buildUnavailableSnapshot(input, issues, false);
  }
  if (!input.auth.principal.permissions.includes(DELIVERY_PROVISIONAL_PERMISSIONS.RECONCILIATION_READ)) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.PermissionDenied,
      severity: 'error',
      sourceId: null,
      message: `Missing required permission '${DELIVERY_PROVISIONAL_PERMISSIONS.RECONCILIATION_READ}'.`,
    });
    return buildUnavailableSnapshot(input, issues, false);
  }

  // 2. Reporting window validation (event time vs reporting time).
  const windowStartMs = parseStrictUtcMs(input.windowStartUtc);
  const windowEndMs = parseStrictUtcMs(input.windowEndUtc);
  const reportingAsOfMs = parseStrictUtcMs(input.reportingAsOfUtc);
  if (
    windowStartMs === null ||
    windowEndMs === null ||
    reportingAsOfMs === null ||
    windowStartMs > windowEndMs ||
    windowEndMs > reportingAsOfMs
  ) {
    issues.push({
      code: DeliveryCommandCentreErrorCode.InvalidWindow,
      severity: 'error',
      sourceId: null,
      message: 'Invalid ISO UTC reporting window or windowEndUtc exceeds reportingAsOfUtc.',
    });
    return buildUnavailableSnapshot(input, issues, true);
  }

  const evalSrc = <T extends { readonly tenantId: TenantId; readonly eventOccurredAtUtc: string }>(
    envelope: AnalyticsSourceEnvelope<T>,
  ) =>
    evaluateSourceQuality({
      envelope,
      tenantId: input.tenantId,
      windowStartMs,
      windowEndMs,
      reportingAsOfMs,
      maxFreshnessAgeSeconds: input.maxFreshnessAgeSeconds,
      issues,
      alerts,
      nextAlertId,
    });

  const tripsQ = evalSrc(input.sources.trips);
  const stopsQ = evalSrc(input.sources.stops);
  const attemptsQ = evalSrc(input.sources.attempts);
  const podsQ = evalSrc(input.sources.pods);
  const returnsQ = evalSrc(input.sources.returns);
  const collectionsQ = evalSrc(input.sources.collections);
  const reconciliationsQ = evalSrc(input.sources.reconciliations);
  const offlineQ = evalSrc(input.sources.offlineOps);
  const assignmentsQ = evalSrc(input.sources.assignments);

  // 3. Trips, Stops & Attempts aggregation (deduplicated, BigInt).
  let totalTrips: MetricValue<bigint> = nullMetric<bigint>(tripsQ.metricStatus, 'Trips');
  let delayedTrips: MetricValue<bigint> = nullMetric<bigint>(tripsQ.metricStatus, 'Trips');
  let unresolvedTrips: MetricValue<bigint> = nullMetric<bigint>(tripsQ.metricStatus, 'Trips');
  if (tripsQ.usableRecords !== null) {
    const trips = dedupeById(tripsQ.usableRecords, (t) => t.tripId, input.sources.trips.sourceId, issues);
    let delayed = 0n;
    let unresolved = 0n;
    for (const t of trips) {
      if (t.isDelayed) delayed += 1n;
      if (t.hasUnresolvedException || t.status === 'reconciling') unresolved += 1n;
    }
    totalTrips = metric(tripsQ.metricStatus, BigInt(trips.length));
    delayedTrips = metric(tripsQ.metricStatus, delayed);
    unresolvedTrips = metric(tripsQ.metricStatus, unresolved);
    if (delayed > 0n || unresolved > 0n) {
      pushAlert('delayed_or_unresolved_trips', 'warning', input.sources.trips.sourceId, `${delayed} delayed and ${unresolved} unresolved trip(s).`);
    }
  }

  let totalPlannedStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let deliveredStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let partialStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let failedStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let rescheduledStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let cancelledPreDispatchStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let unresolvedStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let disputedStops: MetricValue<bigint> = nullMetric<bigint>(stopsQ.metricStatus, 'Stops');
  let cleanCompletionRate = computeBasisPointsRatio('clean_delivery_completion_rate', stopsQ.metricStatus, null, null, stopsQ.metricStatus === 'conflicting' ? 'Stops snapshot conflict detected.' : 'Stops source unavailable.');

  if (stopsQ.usableRecords !== null) {
    const stops = dedupeById(stopsQ.usableRecords, (s) => s.stopId, input.sources.stops.sourceId, issues);
    let cleanDelivered = 0n;
    let partial = 0n;
    let failed = 0n;
    let rescheduled = 0n;
    let cancelled = 0n;
    let unresolved = 0n;
    let disputed = 0n;

    for (const s of stops) {
      if (s.isDisputed) disputed += 1n;
      switch (s.outcomeBucket) {
        case 'delivered':
          // Exclude disputed/unresolved stops from falsely successful completion.
          if (!s.isDisputed) cleanDelivered += 1n;
          break;
        case 'partial':
          partial += 1n;
          break;
        case 'failed':
          failed += 1n;
          break;
        case 'rescheduled':
          rescheduled += 1n;
          break;
        case 'cancelled_pre_dispatch':
          cancelled += 1n;
          break;
        case 'unresolved':
          unresolved += 1n;
          break;
      }
    }

    const totalCount = BigInt(stops.length);
    const eligibleDenom = totalCount - cancelled;
    totalPlannedStops = metric(stopsQ.metricStatus, totalCount);
    deliveredStops = metric(stopsQ.metricStatus, cleanDelivered);
    partialStops = metric(stopsQ.metricStatus, partial);
    failedStops = metric(stopsQ.metricStatus, failed);
    rescheduledStops = metric(stopsQ.metricStatus, rescheduled);
    cancelledPreDispatchStops = metric(stopsQ.metricStatus, cancelled);
    unresolvedStops = metric(stopsQ.metricStatus, unresolved);
    disputedStops = metric(stopsQ.metricStatus, disputed);
    cleanCompletionRate = computeBasisPointsRatio(
      'clean_delivery_completion_rate',
      stopsQ.metricStatus,
      cleanDelivered,
      eligibleDenom,
      null,
    );

    if (failed > 0n || partial > 0n) {
      pushAlert('failed_or_partial_concentration', 'warning', input.sources.stops.sourceId, `${failed} failed and ${partial} partial stop outcome(s).`);
    }
  }

  let uniqueAttempts: MetricValue<bigint> = nullMetric<bigint>(attemptsQ.metricStatus, 'Attempts');
  let excludedReplayedAttempts: MetricValue<bigint> = nullMetric<bigint>(attemptsQ.metricStatus, 'Attempts');
  if (attemptsQ.usableRecords !== null) {
    const attempts = dedupeById(attemptsQ.usableRecords, (a) => a.attemptId, input.sources.attempts.sourceId, issues);
    let unique = 0n;
    let replayed = 0n;
    for (const a of attempts) {
      if (a.isReplayedDuplicate) replayed += 1n;
      else unique += 1n;
    }
    uniqueAttempts = metric(attemptsQ.metricStatus, unique);
    excludedReplayedAttempts = metric(attemptsQ.metricStatus, replayed);
  }

  // 4. POD evidence completeness.
  let totalPods: MetricValue<bigint> = nullMetric<bigint>(podsQ.metricStatus, 'POD');
  let verifiedPods: MetricValue<bigint> = nullMetric<bigint>(podsQ.metricStatus, 'POD');
  let missingOrUnverifiedPods: MetricValue<bigint> = nullMetric<bigint>(podsQ.metricStatus, 'POD');
  let disputedOrRejectedPods: MetricValue<bigint> = nullMetric<bigint>(podsQ.metricStatus, 'POD');
  let podVerificationRate = computeBasisPointsRatio('pod_verification_rate', podsQ.metricStatus, null, null, podsQ.metricStatus === 'conflicting' ? 'POD snapshot conflict detected.' : 'POD source unavailable.');
  if (podsQ.usableRecords !== null) {
    const pods = dedupeById(podsQ.usableRecords, (p) => p.podRecordId, input.sources.pods.sourceId, issues);
    let verified = 0n;
    let missingUnverified = 0n;
    let disputedRej = 0n;
    for (const p of pods) {
      if (p.status === 'verified') verified += 1n;
      else if (DISPUTED_POD_STATUSES.has(p.status)) disputedRej += 1n;
      else missingUnverified += 1n;
    }
    const tot = BigInt(pods.length);
    totalPods = metric(podsQ.metricStatus, tot);
    verifiedPods = metric(podsQ.metricStatus, verified);
    missingOrUnverifiedPods = metric(podsQ.metricStatus, missingUnverified);
    disputedOrRejectedPods = metric(podsQ.metricStatus, disputedRej);
    podVerificationRate = computeBasisPointsRatio('pod_verification_rate', podsQ.metricStatus, verified, tot, null);
    if (missingUnverified > 0n || disputedRej > 0n) {
      pushAlert('missing_or_unverified_pod', 'warning', input.sources.pods.sourceId, `${missingUnverified} missing/unverified and ${disputedRej} disputed/rejected POD(s).`);
    }
  }

  // 5. Returns summary (exact BigInt scaled quantities; never treat declared as received).
  let totalDriverDeclaredReturnQty: MetricValue<bigint> = nullMetric<bigint>(returnsQ.metricStatus, 'Returns');
  let totalWarehousePhysicallyReceivedReturnQty: MetricValue<bigint> = nullMetric<bigint>(returnsQ.metricStatus, 'Returns');
  let totalDisputedReturnQty: MetricValue<bigint> = nullMetric<bigint>(returnsQ.metricStatus, 'Returns');
  let totalUnresolvedReturnQty: MetricValue<bigint> = nullMetric<bigint>(returnsQ.metricStatus, 'Returns');
  let declaredMinusReceivedDeltaQty: MetricValue<bigint> = nullMetric<bigint>(returnsQ.metricStatus, 'Returns');
  if (returnsQ.usableRecords !== null) {
    const returns = dedupeById(returnsQ.usableRecords, (r) => r.returnRecordId, input.sources.returns.sourceId, issues);
    let declared = 0n;
    let received = 0n;
    let disputed = 0n;
    let unresolved = 0n;
    let anyNullReceived = false;
    let qtyValid = true;
    for (const r of returns) {
      if (
        typeof r.driverDeclaredReturnQty !== 'bigint' ||
        r.driverDeclaredReturnQty < 0n ||
        r.driverDeclaredReturnQty > MAX_INVENTORY_SCALED_QUANTITY ||
        (r.warehousePhysicallyReceivedReturnQty !== null &&
          (typeof r.warehousePhysicallyReceivedReturnQty !== 'bigint' ||
            r.warehousePhysicallyReceivedReturnQty < 0n ||
            r.warehousePhysicallyReceivedReturnQty > MAX_INVENTORY_SCALED_QUANTITY)) ||
        typeof r.disputedQty !== 'bigint' ||
        r.disputedQty < 0n ||
        typeof r.unresolvedQty !== 'bigint' ||
        r.unresolvedQty < 0n
      ) {
        qtyValid = false;
        issues.push({
          code: DeliveryCommandCentreErrorCode.InvalidQuantity,
          severity: 'error',
          sourceId: input.sources.returns.sourceId,
          message: `Invalid non-BigInt or negative quantity in return '${r.returnRecordId}'.`,
        });
        break;
      }
      declared += r.driverDeclaredReturnQty;
      if (r.warehousePhysicallyReceivedReturnQty === null) anyNullReceived = true;
      else received += r.warehousePhysicallyReceivedReturnQty;
      disputed += r.disputedQty;
      unresolved += r.unresolvedQty;
    }
    if (qtyValid) {
      totalDriverDeclaredReturnQty = metric(returnsQ.metricStatus, declared);
      totalDisputedReturnQty = metric(returnsQ.metricStatus, disputed);
      totalUnresolvedReturnQty = metric(returnsQ.metricStatus, unresolved);
      if (anyNullReceived) {
        totalWarehousePhysicallyReceivedReturnQty = unavail('One or more returns lack physical warehouse receipt.');
        declaredMinusReceivedDeltaQty = unavail('Physical warehouse receipt incomplete.');
      } else {
        totalWarehousePhysicallyReceivedReturnQty = metric(returnsQ.metricStatus, received);
        const delta = declared - received;
        declaredMinusReceivedDeltaQty = metric(returnsQ.metricStatus, delta);
        if (delta !== 0n || disputed > 0n || unresolved > 0n) {
          pushAlert('return_quantity_discrepancy', 'warning', input.sources.returns.sourceId, `Return discrepancy delta=${delta}, disputed=${disputed}, unresolved=${unresolved}.`);
        }
      }
    }
  }

  // 6. Collections summary (exact BigInt paisa, PKR only; posted strictly null if P6 unavailable).
  let colCurrency: typeof SUPPORTED_COST_CURRENCY | null = null;
  let totalExpectedPaisa: MetricValue<bigint> = nullMetric<bigint>(collectionsQ.metricStatus, 'Collections');
  let totalDeclaredPaisa: MetricValue<bigint> = nullMetric<bigint>(collectionsQ.metricStatus, 'Collections');
  let totalVerifiedPaisa: MetricValue<bigint> = nullMetric<bigint>(collectionsQ.metricStatus, 'Collections');
  let totalPostedPaisa: MetricValue<bigint> = collectionsQ.metricStatus === 'conflicting'
    ? nullMetric<bigint>('conflicting', 'Collections')
    : unavail<bigint>('P6 financial posting authority unavailable.');
  let declaredMinusVerifiedVariancePaisa: MetricValue<bigint> = nullMetric<bigint>(collectionsQ.metricStatus, 'Collections');
  if (collectionsQ.usableRecords !== null) {
    const cols = dedupeById(collectionsQ.usableRecords, (c) => c.declarationId, input.sources.collections.sourceId, issues);
    let expected = 0n;
    let declared = 0n;
    let verified = 0n;
    let posted = 0n;
    let anyNullVerified = false;
    let anyNullPosted = false;
    let valid = true;

    for (const c of cols) {
      if (c.currency !== SUPPORTED_COST_CURRENCY) {
        valid = false;
        issues.push({
          code: DeliveryCommandCentreErrorCode.CurrencyMismatch,
          severity: 'error',
          sourceId: input.sources.collections.sourceId,
          message: `Unsupported currency '${c.currency}'; expected ${SUPPORTED_COST_CURRENCY}.`,
        });
        break;
      }
      if (
        typeof c.expectedAmountPaisa === 'number' ||
        typeof c.declaredAmountPaisa === 'number' ||
        typeof c.verifiedAmountPaisa === 'number' ||
        typeof c.postedAmountPaisa === 'number'
      ) {
        valid = false;
        issues.push({
          code: DeliveryCommandCentreErrorCode.FloatingPointForbidden,
          severity: 'error',
          sourceId: input.sources.collections.sourceId,
          message: `Floating-point/number amount forbidden in collection '${c.declarationId}'.`,
        });
        break;
      }
      if (
        typeof c.expectedAmountPaisa !== 'bigint' ||
        c.expectedAmountPaisa < 0n ||
        c.expectedAmountPaisa > MAX_COST_PAISA ||
        typeof c.declaredAmountPaisa !== 'bigint' ||
        c.declaredAmountPaisa < 0n ||
        c.declaredAmountPaisa > MAX_COST_PAISA ||
        (c.verifiedAmountPaisa !== null &&
          (typeof c.verifiedAmountPaisa !== 'bigint' ||
            c.verifiedAmountPaisa < 0n ||
            c.verifiedAmountPaisa > MAX_COST_PAISA)) ||
        (c.postedAmountPaisa !== null &&
          (typeof c.postedAmountPaisa !== 'bigint' ||
            c.postedAmountPaisa < 0n ||
            c.postedAmountPaisa > MAX_COST_PAISA))
      ) {
        valid = false;
        issues.push({
          code: DeliveryCommandCentreErrorCode.InvalidAmount,
          severity: 'error',
          sourceId: input.sources.collections.sourceId,
          message: `Invalid BigInt paisa amount in collection '${c.declarationId}'.`,
        });
        break;
      }
      expected += c.expectedAmountPaisa;
      declared += c.declaredAmountPaisa;
      if (c.verifiedAmountPaisa === null) anyNullVerified = true;
      else verified += c.verifiedAmountPaisa;
      if (c.postedAmountPaisa === null) anyNullPosted = true;
      else posted += c.postedAmountPaisa;
    }

    if (valid) {
      colCurrency = cols.length > 0 ? SUPPORTED_COST_CURRENCY : null;
      totalExpectedPaisa = metric(collectionsQ.metricStatus, expected);
      totalDeclaredPaisa = metric(collectionsQ.metricStatus, declared);
      if (anyNullVerified) {
        totalVerifiedPaisa = unavail('One or more collections lack independent verification.');
        declaredMinusVerifiedVariancePaisa = unavail('Verification incomplete.');
      } else {
        totalVerifiedPaisa = metric(collectionsQ.metricStatus, verified);
        const variance = declared - verified;
        declaredMinusVerifiedVariancePaisa = metric(collectionsQ.metricStatus, variance);
        if (variance !== 0n) {
          pushAlert('cash_collection_variance', 'critical', input.sources.collections.sourceId, `Cash collection variance (declared - verified) = ${variance} paisa.`);
        }
      }
      if (input.p6PaymentsPostingAvailable && !anyNullPosted) {
        totalPostedPaisa = metric(collectionsQ.metricStatus, posted);
      } else {
        totalPostedPaisa = unavail('P6 PaymentReceipt/Khata posting authority is unavailable.');
      }
    }
  }

  // 7. Reconciliations summary.
  let totalReconciliations: MetricValue<bigint> = nullMetric<bigint>(reconciliationsQ.metricStatus, 'Reconciliations');
  let balancedCount: MetricValue<bigint> = nullMetric<bigint>(reconciliationsQ.metricStatus, 'Reconciliations');
  let unresolvedDiscrepancyCount: MetricValue<bigint> = nullMetric<bigint>(reconciliationsQ.metricStatus, 'Reconciliations');
  let incompleteCount: MetricValue<bigint> = nullMetric<bigint>(reconciliationsQ.metricStatus, 'Reconciliations');
  let totalUnresolvedVariances: MetricValue<bigint> = nullMetric<bigint>(reconciliationsQ.metricStatus, 'Reconciliations');
  if (reconciliationsQ.usableRecords !== null) {
    const recs = dedupeById(reconciliationsQ.usableRecords, (r) => r.reconciliationId, input.sources.reconciliations.sourceId, issues);
    let balanced = 0n;
    let unresolvedDisc = 0n;
    let incomplete = 0n;
    let varianceCount = 0n;
    for (const r of recs) {
      if (r.status === 'balanced') balanced += 1n;
      else if (r.status === 'unresolved_discrepancies') unresolvedDisc += 1n;
      else incomplete += 1n;
      varianceCount += BigInt(r.unresolvedVarianceCount);
    }
    totalReconciliations = metric(reconciliationsQ.metricStatus, BigInt(recs.length));
    balancedCount = metric(reconciliationsQ.metricStatus, balanced);
    unresolvedDiscrepancyCount = metric(reconciliationsQ.metricStatus, unresolvedDisc);
    incompleteCount = metric(reconciliationsQ.metricStatus, incomplete);
    totalUnresolvedVariances = metric(reconciliationsQ.metricStatus, varianceCount);
    if (unresolvedDisc > 0n || varianceCount > 0n) {
      pushAlert('reconciliation_exception', 'warning', input.sources.reconciliations.sourceId, `${unresolvedDisc} unresolved reconciliation(s) with ${varianceCount} open variance(s).`);
    }
  }

  // 8. Offline backlog summary.
  let totalOfflineOps: MetricValue<bigint> = nullMetric<bigint>(offlineQ.metricStatus, 'Offline operations');
  let awaitingReplayCount: MetricValue<bigint> = nullMetric<bigint>(offlineQ.metricStatus, 'Offline operations');
  let blockedOrConflictedCount: MetricValue<bigint> = nullMetric<bigint>(offlineQ.metricStatus, 'Offline operations');
  let interruptedCount: MetricValue<bigint> = nullMetric<bigint>(offlineQ.metricStatus, 'Offline operations');
  let retryExhaustedCount: MetricValue<bigint> = nullMetric<bigint>(offlineQ.metricStatus, 'Offline operations');
  if (offlineQ.usableRecords !== null) {
    const ops = dedupeById(offlineQ.usableRecords, (o) => o.operationId, input.sources.offlineOps.sourceId, issues);
    let awaiting = 0n;
    let blocked = 0n;
    let interrupted = 0n;
    let exhausted = 0n;
    for (const o of ops) {
      if (AWAITING_REPLAY_STATUSES.has(o.replayStatus)) awaiting += 1n;
      if (o.blocked || BLOCKED_OFFLINE_STATUSES.has(o.replayStatus)) blocked += 1n;
      if (o.replayStatus === 'unresolved_interrupted') interrupted += 1n;
      if (o.replayStatus === 'retry_exhausted') exhausted += 1n;
    }
    totalOfflineOps = metric(offlineQ.metricStatus, BigInt(ops.length));
    awaitingReplayCount = metric(offlineQ.metricStatus, awaiting);
    blockedOrConflictedCount = metric(offlineQ.metricStatus, blocked);
    interruptedCount = metric(offlineQ.metricStatus, interrupted);
    retryExhaustedCount = metric(offlineQ.metricStatus, exhausted);
    if (blocked > 0n || interrupted > 0n || exhausted > 0n) {
      pushAlert('offline_replay_backlog_or_blocked', 'warning', input.sources.offlineOps.sourceId, `${blocked} blocked, ${interrupted} interrupted, ${exhausted} retry-exhausted offline op(s).`);
    }
  }

  // 9. Driver/vehicle workload (only authoritative verified references!).
  let workload: WorkloadVisibilityMetrics = Object.freeze({
    status: assignmentsQ.metricStatus === 'conflicting' ? 'conflicting' : 'unavailable',
    verifiedAssignments: null,
    unverifiedAssignmentCount: null,
    reason: assignmentsQ.metricStatus === 'conflicting' ? 'Assignments snapshot conflict detected.' : 'Assignments source unavailable.',
  });
  if (assignmentsQ.usableRecords !== null) {
    const assigns = dedupeById(assignmentsQ.usableRecords, (a) => a.assignmentRefId, input.sources.assignments.sourceId, issues);
    const grouped = new Map<string, { driverActorId: typeof assigns[0]['driverActorId']; vehicleRefId: typeof assigns[0]['vehicleRefId']; verifiedTripCount: bigint; assignedStopCount: bigint }>();
    let unverified = 0n;
    for (const a of assigns) {
      if (!a.authoritativeRefVerified) {
        unverified += 1n;
        continue;
      }
      const key = `${a.driverActorId}|${a.vehicleRefId}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.verifiedTripCount += 1n;
        existing.assignedStopCount += BigInt(a.assignedStopCount);
      } else {
        grouped.set(key, {
          driverActorId: a.driverActorId,
          vehicleRefId: a.vehicleRefId,
          verifiedTripCount: 1n,
          assignedStopCount: BigInt(a.assignedStopCount),
        });
      }
    }
    const items: DriverWorkloadSummaryItem[] = [...grouped.values()]
      .sort((x, y) => {
        if (x.driverActorId !== y.driverActorId) {
          return x.driverActorId < y.driverActorId ? -1 : 1;
        }
        return x.vehicleRefId < y.vehicleRefId ? -1 : x.vehicleRefId > y.vehicleRefId ? 1 : 0;
      })
      .map((item) => Object.freeze({ ...item }));
    workload = Object.freeze({
      status: assignmentsQ.metricStatus,
      verifiedAssignments: Object.freeze(items),
      unverifiedAssignmentCount: unverified,
      reason: null,
    });
  }

  return Object.freeze({
    contractVersion: DELIVERY_COMMAND_CENTRE_VERSION,
    calculationId: input.calculationId,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: DELIVERY_COMMAND_CENTRE_NON_CLAIMS.warehousePostingFlag,
    tenantId: input.tenantId,
    windowStartUtc: input.windowStartUtc,
    windowEndUtc: input.windowEndUtc,
    reportingAsOfUtc: input.reportingAsOfUtc,
    authorized: true,
    sourceQualityReports: Object.freeze([
      tripsQ.report,
      stopsQ.report,
      attemptsQ.report,
      podsQ.report,
      returnsQ.report,
      collectionsQ.report,
      reconciliationsQ.report,
      offlineQ.report,
      assignmentsQ.report,
    ]),
    execution: Object.freeze({
      totalTrips,
      delayedTrips,
      unresolvedTrips,
      totalPlannedStops,
      deliveredStops,
      partialStops,
      failedStops,
      rescheduledStops,
      cancelledPreDispatchStops,
      unresolvedStops,
      disputedStops,
      uniqueAttempts,
      excludedReplayedAttempts,
      cleanDeliveryCompletionRate: cleanCompletionRate,
    }),
    podEvidence: Object.freeze({
      totalPods,
      verifiedPods,
      missingOrUnverifiedPods,
      disputedOrRejectedPods,
      podVerificationRate,
    }),
    returns: Object.freeze({
      totalDriverDeclaredReturnQty,
      totalWarehousePhysicallyReceivedReturnQty,
      totalDisputedReturnQty,
      totalUnresolvedReturnQty,
      declaredMinusReceivedDeltaQty,
    }),
    collections: Object.freeze({
      currency: colCurrency,
      totalExpectedPaisa,
      totalDeclaredPaisa,
      totalVerifiedPaisa,
      totalPostedPaisa,
      declaredMinusVerifiedVariancePaisa,
    }),
    reconciliations: Object.freeze({
      totalReconciliations,
      balancedCount,
      unresolvedDiscrepancyCount,
      incompleteCount,
      totalUnresolvedVariances,
    }),
    offlineBacklog: Object.freeze({
      totalOfflineOps,
      awaitingReplayCount,
      blockedOrConflictedCount,
      interruptedCount,
      retryExhaustedCount,
    }),
    workload,
    externalTelemetry: Object.freeze({
      gpsTelemetry: 'unavailable' as const,
      etaProvider: 'unavailable' as const,
      distanceProvider: 'unavailable' as const,
    }),
    advisoryAlerts: Object.freeze(alerts),
    issues: Object.freeze(issues.map((i) => Object.freeze({ ...i }))),
    requiredLiveAdapters: REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS,
    isReadOnlyAnalytics: true as const,
    liveDatabaseBacked: false as const,
    realTimeVerified: false as const,
    hasGpsTelemetry: false as const,
    hasEtaOrDistanceProvider: false as const,
    hasFinancialPostingAuthority: false as const,
    mutatesSourceRecords: false as const,
    mutatesInventoryOrReservations: false as const,
    issuesReceiptOrRefundOrSettlement: false as const,
    interpretsUnavailableAsZero: false as const,
    autoAssignsOrApprovesAlerts: false as const,
    enablesWarehousePosting: false as const,
    mutatesP3P5P6P7Authority: false as const,
    isLiveAuthorization: false as const,
    isPersisted: false as const,
  });
}
