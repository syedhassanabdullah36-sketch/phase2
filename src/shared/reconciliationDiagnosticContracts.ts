/**
 * Shared Pure, Deterministic Reconciliation & Diagnostic Contracts
 * for DISTROVA Phase 2 (P3.7.3-G).
 *
 * DB-agnostic, isomorphic, strictly pure, read-only, deterministic, and
 * non-mutating.
 *
 * Composes existing canonical DISTROVA A–F authorities without duplicating them:
 * - P3.7.3-F (`securityTenantIsolationContracts.ts`):
 *   `evaluateP373TenantAndAccessScope`, `SecurityIsolationErrorCode`,
 *   `TRACKED_UPSTREAM_SECURITY_OBSERVATIONS`, `P373TenantScopeEvaluationResult`,
 *   `WarehouseAccessGrant`
 * - P3.7.3-E (`crossLocationConsistencyContracts.ts`):
 *   `validateCrossLocationStockConsistency`, `CrossLocationConsistencyInput`,
 *   `CrossLocationConsistencyIssueCode`, `CrossLocationStockConsistencySnapshot`,
 *   `CrossLocationTotals`
 * - P3.7.3-D (`availabilityClassificationContracts.ts`):
 *   `AvailabilityClassificationTotals` (via E snapshot)
 * - P3.7.3-A/B/C (`locationContracts.ts`, `custodyAssignmentContracts.ts`,
 *   `stockLocationCustodyRecords.ts`): inspected read-only for orphan/duplicate/
 *   cross-reference diagnostics without modifying or duplicating their engines.
 * - Foundation (`quantity.ts`, `inventory.ts`, `security.ts`):
 *   `addQuantity`, `asScaledQuantity`, `serializeScaledQuantity`,
 *   `subtractQuantity`, `parseInventoryScaledQuantity`, `AuthPrincipal`,
 *   `PermissionCode`, `TenantContext`, `TenantId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-G):
 * - Pure, read-only reconciliation diagnostics ONLY.
 * - Does NOT create a second ledger, reservation, FEFO, availability, custody,
 *   location, or RBAC/authorization engine.
 * - Does NOT perform DB, schema, migration, API, UI, posting, write-off, or
 *   persisted RBAC changes.
 * - Does NOT invent owner-policy defaults (legacy mapping, write-off approval,
 *   warehouse allowlists, posting activation, or over-reservation handling).
 * - Does NOT silently close inherited observations (`OBS-CR-01`–`04`,
 *   `OBS-DR-01`–`04`, `OBS-ER-05`, `NOTE-EFR-01`).
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all governance guards.
 */

import {
  CrossLocationConsistencyIssueCode,
  validateCrossLocationStockConsistency,
  type CrossLocationConsistencyInput,
  type CrossLocationStockConsistencySnapshot,
} from './crossLocationConsistencyContracts.ts';
import { parseInventoryScaledQuantity } from './inventory.ts';
import { getOwningWarehouseId, type LocationHierarchyNode } from './locationContracts.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type {
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import {
  evaluateP373TenantAndAccessScope,
  SecurityIsolationErrorCode,
  TRACKED_UPSTREAM_SECURITY_OBSERVATIONS,
  type P373TenantScopeEvaluationResult,
  type WarehouseAccessGrant,
} from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Unresolved Policy Register & Honest Upstream Tracking
// ---------------------------------------------------------------------------

/**
 * Owner policies that remain explicitly UNRESOLVED.
 * Diagnostics surface issues requiring policy decisions rather than defaulting them.
 */
export const UNRESOLVED_RECONCILIATION_POLICY_DECISIONS = Object.freeze([
  'discrepancy_write_off_approval_matrix',
  'custody_record_correction_and_adjustment_policy',
  'over_reserved_stock_handling_policy',
  'legacy_unassigned_reconciliation_policy',
  'legacy_unassigned_access_policy',
  'reference_balance_authoritative_source_policy',
  'warehouse_rbac_allowlist_source_policy',
  'cross_tenant_intercompany_transfer_policy',
  'warehouse_posting_activation',
] as const);

export type UnresolvedReconciliationPolicyDecision =
  (typeof UNRESOLVED_RECONCILIATION_POLICY_DECISIONS)[number];

/** Re-exports honest consolidated open upstream finding tracking unchanged. */
export const TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS = Object.freeze({
  ...TRACKED_UPSTREAM_SECURITY_OBSERVATIONS,
  gLayerStatement:
    'P3.7.3-G composes A–F read-only without modifying any upstream file; all inherited OBS findings and NOTE-EFR-01 remain honestly open in their originating layers.',
} as const);

// ---------------------------------------------------------------------------
// Strict Non-Claim Flags (Always False in Pure Diagnostic Layer)
// ---------------------------------------------------------------------------

export interface ReconciliationDiagnosticNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isReconciliationExecuted: false;
  readonly authorizesAdjustmentOrWriteOff: false;
  readonly grantsAccess: false;
  readonly establishesFinalSellablePromise: false;
  readonly resolvesUpstreamFindings: false;
}

const NON_CLAIMS: ReconciliationDiagnosticNonClaims = Object.freeze({
  isPersisted: false,
  isInventoryPosted: false,
  isReconciliationExecuted: false,
  authorizesAdjustmentOrWriteOff: false,
  grantsAccess: false,
  establishesFinalSellablePromise: false,
  resolvesUpstreamFindings: false,
});

// ---------------------------------------------------------------------------
// Typed Discrepancy Taxonomy, Evidence & Advisory Action Labels
// ---------------------------------------------------------------------------

export type ReconciliationDiscrepancyCategory =
  | 'tenant_isolation'
  | 'warehouse_access'
  | 'reference_integrity'
  | 'duplication'
  | 'conservation'
  | 'reservation_consistency'
  | 'availability_consistency'
  | 'transfer_custody_consistency'
  | 'stale_or_missing_evidence'
  | 'legacy_isolation'
  | 'malformed_input';

export type ReconciliationDiscrepancySeverity = 'critical' | 'error' | 'warning' | 'info';

export type ReconciliationSourceLayer =
  | 'P3.7.3-A'
  | 'P3.7.3-B'
  | 'P3.7.3-C'
  | 'P3.7.3-D'
  | 'P3.7.3-E'
  | 'P3.7.3-F'
  | 'P3.7.3-G'
  | 'P3.7.2-B'
  | 'security';

export type ReconciliationRecommendedAction =
  | 'block_and_investigate_tenant_violation'
  | 'review_warehouse_allowlist'
  | 'repair_malformed_input'
  | 'resolve_orphan_reference'
  | 'inspect_duplicate_representation'
  | 'reconcile_quantity_variance'
  | 'review_reservation_backing'
  | 'inspect_transfer_custody_trace'
  | 'refresh_stale_or_missing_evidence'
  | 'provide_security_context_for_full_check'
  | 'manual_owner_policy_required';

export enum ReconciliationDiscrepancyCode {
  // Input & Upstream Failure
  MalformedDiagnosticInput = 'RECON_MALFORMED_INPUT',
  UpstreamConsistencyFailed = 'RECON_UPSTREAM_CONSISTENCY_FAILED',
  // Security & Tenant Isolation
  SecurityContextNotEvaluated = 'RECON_SECURITY_CONTEXT_NOT_EVALUATED',
  SecurityScopeDenied = 'RECON_SECURITY_SCOPE_DENIED',
  CrossLayerTenantMismatch = 'RECON_CROSS_LAYER_TENANT_MISMATCH',
  WarehouseAccessViolation = 'RECON_WAREHOUSE_ACCESS_VIOLATION',
  VehicleTenantMismatch = 'RECON_VEHICLE_TENANT_MISMATCH',
  LegacyAccessUnconfigured = 'RECON_LEGACY_ACCESS_UNCONFIGURED',
  // Reference Integrity & Orphans
  MissingLocationReference = 'RECON_MISSING_LOCATION_REFERENCE',
  MissingCustodyAssignmentReference = 'RECON_MISSING_CUSTODY_ASSIGNMENT_REFERENCE',
  MissingPriorAssignmentReference = 'RECON_MISSING_PRIOR_ASSIGNMENT_REFERENCE',
  MissingPriorRecordReference = 'RECON_MISSING_PRIOR_RECORD_REFERENCE',
  LocationWarehouseMismatch = 'RECON_LOCATION_WAREHOUSE_MISMATCH',
  AssignmentLocationMismatch = 'RECON_ASSIGNMENT_LOCATION_MISMATCH',
  AssignmentWarehouseMismatch = 'RECON_ASSIGNMENT_WAREHOUSE_MISMATCH',
  OrphanedReference = 'RECON_ORPHANED_REFERENCE',
  // Duplication
  DuplicateReservationAllocationId = 'RECON_DUPLICATE_RESERVATION_ALLOCATION_ID',
  DuplicateLocationReference = 'RECON_DUPLICATE_LOCATION_REFERENCE',
  DuplicateCustodyAssignmentId = 'RECON_DUPLICATE_CUSTODY_ASSIGNMENT_ID',
  DuplicateStockRecordId = 'RECON_DUPLICATE_STOCK_RECORD_ID',
  DuplicateRepresentation = 'RECON_DUPLICATE_REPRESENTATION',
  // Conservation & Quantity Variance
  LocationPartitionConservationFailed = 'RECON_LOCATION_PARTITION_CONSERVATION_FAILED',
  AvailabilityPartitionConservationFailed = 'RECON_AVAILABILITY_PARTITION_CONSERVATION_FAILED',
  ReferenceBalanceVariance = 'RECON_REFERENCE_BALANCE_VARIANCE',
  SuppressedPriorQuantityDetected = 'RECON_SUPPRESSED_PRIOR_QTY_DETECTED',
  // Reservation, Availability & Transfer Custody
  ReservationInconsistency = 'RECON_RESERVATION_INCONSISTENCY',
  AvailabilityInconsistency = 'RECON_AVAILABILITY_INCONSISTENCY',
  TransferCustodyInconsistency = 'RECON_TRANSFER_CUSTODY_INCONSISTENCY',
  // Stale / Missing Evidence & Legacy
  StaleOrMissingEvidence = 'RECON_STALE_OR_MISSING_EVIDENCE',
  LegacyUnassignedPresent = 'RECON_LEGACY_UNASSIGNED_PRESENT',
}

export interface ReconciliationEvidenceRef {
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly positionKey: string | null;
  readonly transferId: string | null;
  readonly locationIds: readonly string[];
  readonly recordIds: readonly string[];
  readonly assignmentIds: readonly string[];
  readonly claimIds: readonly string[];
  readonly reservationIds: readonly string[];
  readonly expectedQty: string | null;
  readonly actualQty: string | null;
  readonly deltaQty: string | null;
  readonly sourceCode: string | null;
}

export interface ReconciliationDiscrepancy {
  /** Deterministic collision-free JSON tuple key. */
  readonly discrepancyId: string;
  readonly code: ReconciliationDiscrepancyCode;
  readonly category: ReconciliationDiscrepancyCategory;
  readonly severity: ReconciliationDiscrepancySeverity;
  readonly sourceLayer: ReconciliationSourceLayer;
  readonly message: string;
  readonly recommendedAction: ReconciliationRecommendedAction;
  readonly evidence: ReconciliationEvidenceRef;
}

// ---------------------------------------------------------------------------
// Input & Output Contracts
// ---------------------------------------------------------------------------

export interface P373ReconciliationSecurityContext {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly allowLegacyUnassignedAccess?: boolean;
}

export interface P373ReconciliationDiagnosticInput {
  readonly consistencyInput: CrossLocationConsistencyInput;
  /**
   * Optional P3.7.3-F security/tenant-isolation evaluation context.
   * When omitted, `securityScopeEvaluated` and `securityScopeAllowed` are
   * strictly `false` and a warning discrepancy is emitted (never assumes authorized).
   */
  readonly securityContext?: P373ReconciliationSecurityContext | null;
}

export interface ReconciliationConservationSummary {
  readonly upstreamConservationVerified: boolean;
  readonly locationPartitionSumQty: string | null;
  readonly availabilityPartitionSumQty: string | null;
  readonly totalObservedQty: string | null;
  readonly totalReferenceQty: string | null;
  readonly totalDeltaVsReferenceQty: string | null;
  readonly totalSuppressedPriorQty: string | null;
  readonly totalActiveReservedQty: string | null;
  readonly totalUnbackedOverReservedQty: string | null;
  readonly locationPartitionConserved: boolean;
  readonly availabilityPartitionConserved: boolean;
  readonly conservationVerified: boolean;
}

export interface ReconciliationDiscrepancyCounts {
  readonly total: number;
  readonly critical: number;
  readonly error: number;
  readonly warning: number;
  readonly info: number;
  readonly byCategory: Readonly<Record<ReconciliationDiscrepancyCategory, number>>;
}

export type ReconciliationStatus =
  | 'reconciled'
  | 'reconciled_with_warnings'
  | 'discrepancies_detected'
  | 'blocked_security_or_invalid_input';

export interface P373ReconciliationDiagnosticReport extends ReconciliationDiagnosticNonClaims {
  readonly status: ReconciliationStatus;
  readonly tenantId: TenantId | null;
  readonly businessDate: string | null;
  readonly securityScopeEvaluated: boolean;
  readonly securityScopeAllowed: boolean;
  readonly doubleCountingDetected: boolean;
  readonly referenceComparisonPerformed: boolean;
  readonly conservation: ReconciliationConservationSummary;
  readonly counts: ReconciliationDiscrepancyCounts;
  readonly discrepancies: readonly ReconciliationDiscrepancy[];
  readonly consistencySnapshot: CrossLocationStockConsistencySnapshot | null;
  readonly securityEvaluation: P373TenantScopeEvaluationResult | null;
  readonly trackedUpstreamObservations: typeof TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS;
  readonly unresolvedPolicyDecisions: readonly UnresolvedReconciliationPolicyDecision[];
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Exceptions, Locale-Invariant UTF-16 Ordering)
// ---------------------------------------------------------------------------

const ALLOWED_TOP_KEYS = new Set(['consistencyInput', 'securityContext']);
const ALLOWED_SECURITY_CTX_KEYS = new Set([
  'principal',
  'tenantContext',
  'targetTenantId',
  'requiredPermission',
  'isStateMutating',
  'warehouseAccessGrant',
  'allowLegacyUnassignedAccess',
]);

const ALL_CATEGORIES: readonly ReconciliationDiscrepancyCategory[] = Object.freeze([
  'tenant_isolation',
  'warehouse_access',
  'reference_integrity',
  'duplication',
  'conservation',
  'reservation_consistency',
  'availability_consistency',
  'transfer_custody_consistency',
  'stale_or_missing_evidence',
  'legacy_isolation',
  'malformed_input',
]);

const SEVERITY_RANK: Readonly<Record<ReconciliationDiscrepancySeverity, number>> = Object.freeze({
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
});

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function uniqueSorted(values: readonly (string | null | undefined)[]): readonly string[] {
  const set = new Set<string>();
  for (const v of values) {
    if (typeof v === 'string' && v.length > 0) {
      set.add(v);
    }
  }
  return [...set].sort(compareUtf16);
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

function safeString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) {
      deepFreeze(item, seen);
    }
  } else {
    for (const key of Object.keys(obj)) {
      deepFreeze((obj as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

function parseScaledSafe(raw: string | null | undefined): ScaledQuantity | null {
  if (typeof raw !== 'string') return null;
  const res = parseInventoryScaledQuantity(raw, { fieldName: 'qty' });
  return res.valid ? res.value : null;
}

function makeEvidence(
  partial?: Partial<ReconciliationEvidenceRef>,
): ReconciliationEvidenceRef {
  return Object.freeze({
    tenantId: partial?.tenantId ?? null,
    warehouseId: partial?.warehouseId ?? null,
    positionKey: partial?.positionKey ?? null,
    transferId: partial?.transferId ?? null,
    locationIds: uniqueSorted(partial?.locationIds ?? []),
    recordIds: uniqueSorted(partial?.recordIds ?? []),
    assignmentIds: uniqueSorted(partial?.assignmentIds ?? []),
    claimIds: uniqueSorted(partial?.claimIds ?? []),
    reservationIds: uniqueSorted(partial?.reservationIds ?? []),
    expectedQty: partial?.expectedQty ?? null,
    actualQty: partial?.actualQty ?? null,
    deltaQty: partial?.deltaQty ?? null,
    sourceCode: partial?.sourceCode ?? null,
  });
}

function makeDiscrepancy(params: {
  readonly code: ReconciliationDiscrepancyCode;
  readonly category: ReconciliationDiscrepancyCategory;
  readonly severity: ReconciliationDiscrepancySeverity;
  readonly sourceLayer: ReconciliationSourceLayer;
  readonly message: string;
  readonly recommendedAction: ReconciliationRecommendedAction;
  readonly evidence?: Partial<ReconciliationEvidenceRef>;
}): ReconciliationDiscrepancy {
  const evidence = makeEvidence(params.evidence);
  const discrepancyId = JSON.stringify([
    params.sourceLayer,
    params.category,
    params.code,
    evidence.sourceCode ?? '',
    evidence.tenantId ?? '',
    evidence.warehouseId ?? '',
    evidence.positionKey ?? '',
    evidence.transferId ?? '',
    evidence.locationIds,
    evidence.recordIds,
    evidence.assignmentIds,
    evidence.claimIds,
    evidence.reservationIds,
    params.message,
  ]);
  return Object.freeze({
    discrepancyId,
    code: params.code,
    category: params.category,
    severity: params.severity,
    sourceLayer: params.sourceLayer,
    message: params.message,
    recommendedAction: params.recommendedAction,
    evidence,
  });
}

function sortAndDedupeDiscrepancies(
  discrepancies: readonly ReconciliationDiscrepancy[],
): readonly ReconciliationDiscrepancy[] {
  const byId = new Map<string, ReconciliationDiscrepancy>();
  for (const d of discrepancies) {
    if (!byId.has(d.discrepancyId)) {
      byId.set(d.discrepancyId, d);
    }
  }
  return [...byId.values()].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return compareUtf16(a.discrepancyId, b.discrepancyId);
  });
}

function buildCounts(
  discrepancies: readonly ReconciliationDiscrepancy[],
): ReconciliationDiscrepancyCounts {
  const byCategory: Record<ReconciliationDiscrepancyCategory, number> = {
    tenant_isolation: 0,
    warehouse_access: 0,
    reference_integrity: 0,
    duplication: 0,
    conservation: 0,
    reservation_consistency: 0,
    availability_consistency: 0,
    transfer_custody_consistency: 0,
    stale_or_missing_evidence: 0,
    legacy_isolation: 0,
    malformed_input: 0,
  };
  let critical = 0;
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const d of discrepancies) {
    byCategory[d.category]++;
    if (d.severity === 'critical') critical++;
    else if (d.severity === 'error') error++;
    else if (d.severity === 'warning') warning++;
    else info++;
  }
  // Ensure every category key exists cleanly
  for (const cat of ALL_CATEGORIES) {
    if (byCategory[cat] === undefined) byCategory[cat] = 0;
  }
  return {
    total: discrepancies.length,
    critical,
    error,
    warning,
    info,
    byCategory,
  };
}

function mapSecurityCode(
  code: SecurityIsolationErrorCode,
): {
  readonly mapped: ReconciliationDiscrepancyCode;
  readonly category: ReconciliationDiscrepancyCategory;
  readonly severity: ReconciliationDiscrepancySeverity;
  readonly action: ReconciliationRecommendedAction;
} {
  switch (code) {
    case SecurityIsolationErrorCode.CrossTenantDenied:
    case SecurityIsolationErrorCode.UntrustedTenantSource:
    case SecurityIsolationErrorCode.OwnershipConflict:
      return {
        mapped: ReconciliationDiscrepancyCode.SecurityScopeDenied,
        category: 'tenant_isolation',
        severity: 'critical',
        action: 'block_and_investigate_tenant_violation',
      };
    case SecurityIsolationErrorCode.VehicleTenantMismatch:
      return {
        mapped: ReconciliationDiscrepancyCode.VehicleTenantMismatch,
        category: 'tenant_isolation',
        severity: 'critical',
        action: 'block_and_investigate_tenant_violation',
      };
    case SecurityIsolationErrorCode.WarehouseAccessUnavailable:
    case SecurityIsolationErrorCode.WarehouseAccessDenied:
      return {
        mapped: ReconciliationDiscrepancyCode.WarehouseAccessViolation,
        category: 'warehouse_access',
        severity: 'critical',
        action: 'review_warehouse_allowlist',
      };
    case SecurityIsolationErrorCode.LegacyAccessUnconfigured:
      return {
        mapped: ReconciliationDiscrepancyCode.LegacyAccessUnconfigured,
        category: 'legacy_isolation',
        severity: 'error',
        action: 'manual_owner_policy_required',
      };
    case SecurityIsolationErrorCode.DuplicateId:
      return {
        mapped: ReconciliationDiscrepancyCode.DuplicateRepresentation,
        category: 'duplication',
        severity: 'error',
        action: 'inspect_duplicate_representation',
      };
    case SecurityIsolationErrorCode.AiMutationDenied:
    case SecurityIsolationErrorCode.PermissionDenied:
      return {
        mapped: ReconciliationDiscrepancyCode.SecurityScopeDenied,
        category: 'tenant_isolation',
        severity: 'critical',
        action: 'block_and_investigate_tenant_violation',
      };
    default:
      return {
        mapped: ReconciliationDiscrepancyCode.SecurityScopeDenied,
        category: 'malformed_input',
        severity: 'critical',
        action: 'repair_malformed_input',
      };
  }
}

function mapCrossLocationIssue(
  code: CrossLocationConsistencyIssueCode,
  severity: 'error' | 'warning' | 'info',
): {
  readonly mapped: ReconciliationDiscrepancyCode;
  readonly category: ReconciliationDiscrepancyCategory;
  readonly sev: ReconciliationDiscrepancySeverity;
  readonly action: ReconciliationRecommendedAction;
} {
  switch (code) {
    case CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations:
    case CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations:
    case CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict:
      return {
        mapped: ReconciliationDiscrepancyCode.DuplicateRepresentation,
        category: 'duplication',
        sev: 'error',
        action: 'inspect_duplicate_representation',
      };
    case CrossLocationConsistencyIssueCode.TenantConsistencyMismatch:
      return {
        mapped: ReconciliationDiscrepancyCode.CrossLayerTenantMismatch,
        category: 'tenant_isolation',
        sev: 'critical',
        action: 'block_and_investigate_tenant_violation',
      };
    case CrossLocationConsistencyIssueCode.CrossScopePriorChainSuppressedQty:
      return {
        mapped: ReconciliationDiscrepancyCode.SuppressedPriorQuantityDetected,
        category: 'conservation',
        sev: 'error',
        action: 'reconcile_quantity_variance',
      };
    case CrossLocationConsistencyIssueCode.ReferenceBalanceMismatch:
      return {
        mapped: ReconciliationDiscrepancyCode.ReferenceBalanceVariance,
        category: 'conservation',
        sev: 'error',
        action: 'reconcile_quantity_variance',
      };
    case CrossLocationConsistencyIssueCode.OverReservedPosition:
    case CrossLocationConsistencyIssueCode.ZeroQtyActiveReservation:
    case CrossLocationConsistencyIssueCode.UnresolvedReservationAttribution:
    case CrossLocationConsistencyIssueCode.OrphanReservationExpiryMetadataMismatch:
      return {
        mapped: ReconciliationDiscrepancyCode.ReservationInconsistency,
        category: 'reservation_consistency',
        sev: severity,
        action: 'review_reservation_backing',
      };
    case CrossLocationConsistencyIssueCode.OrphanedReservationReference:
    case CrossLocationConsistencyIssueCode.OrphanedWarehouseReference:
    case CrossLocationConsistencyIssueCode.OrphanedExclusiveClaim:
    case CrossLocationConsistencyIssueCode.OrphanedDispositionSnapshot:
    case CrossLocationConsistencyIssueCode.SupersededAssignmentReference:
      return {
        mapped: ReconciliationDiscrepancyCode.OrphanedReference,
        category: 'reference_integrity',
        sev: severity,
        action: 'resolve_orphan_reference',
      };
    case CrossLocationConsistencyIssueCode.CustodyStageLocationMismatch:
    case CrossLocationConsistencyIssueCode.NonVehicleWithVehicleRef:
    case CrossLocationConsistencyIssueCode.InTransitMissingManifest:
    case CrossLocationConsistencyIssueCode.DispositionLocationMismatch:
    case CrossLocationConsistencyIssueCode.DispositionQuantityExceeded:
    case CrossLocationConsistencyIssueCode.DispositionQuantityShortfall:
    case CrossLocationConsistencyIssueCode.DispositionBucketQuantityExceeded:
      return {
        mapped: ReconciliationDiscrepancyCode.TransferCustodyInconsistency,
        category: 'transfer_custody_consistency',
        sev: severity,
        action: 'inspect_transfer_custody_trace',
      };
    case CrossLocationConsistencyIssueCode.CrossLocationExpiryConflict:
    case CrossLocationConsistencyIssueCode.CrossLocationBaseUnitConflict:
    case CrossLocationConsistencyIssueCode.TrackingModeConflict:
    case CrossLocationConsistencyIssueCode.PositionExpiryMetadataDrift:
      return {
        mapped: ReconciliationDiscrepancyCode.AvailabilityInconsistency,
        category: 'availability_consistency',
        sev: severity,
        action: 'reconcile_quantity_variance',
      };
    case CrossLocationConsistencyIssueCode.StaleReferenceBalance:
    case CrossLocationConsistencyIssueCode.MissingReferenceBalance:
    case CrossLocationConsistencyIssueCode.IncompleteReferenceBalance:
    case CrossLocationConsistencyIssueCode.StaleOrMissingProjectionEvidence:
    case CrossLocationConsistencyIssueCode.MissingBatchEvidence:
      return {
        mapped: ReconciliationDiscrepancyCode.StaleOrMissingEvidence,
        category: 'stale_or_missing_evidence',
        sev: severity,
        action: 'refresh_stale_or_missing_evidence',
      };
    case CrossLocationConsistencyIssueCode.LegacyUnassignedStockPresent:
      return {
        mapped: ReconciliationDiscrepancyCode.LegacyUnassignedPresent,
        category: 'legacy_isolation',
        sev: severity,
        action: 'manual_owner_policy_required',
      };
  }
}

function classifyMappedCrossLocationIssue(
  code: CrossLocationConsistencyIssueCode,
  severity: 'error' | 'warning' | 'info',
): {
  readonly mapped: ReconciliationDiscrepancyCode;
  readonly category: ReconciliationDiscrepancyCategory;
  readonly sev: ReconciliationDiscrepancySeverity;
  readonly action: ReconciliationRecommendedAction;
} {
  if (
    code === CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations ||
    code === CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations ||
    code === CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict
  ) {
    return {
      mapped: ReconciliationDiscrepancyCode.DuplicateRepresentation,
      category: 'duplication',
      sev: 'error',
      action: 'inspect_duplicate_representation',
    };
  }
  return mapCrossLocationIssue(code, severity);
}

/**
 * Performs read-only reference-integrity and duplicate-ID inspection across
 * the raw A/B/C/reservation arrays provided to `classificationInput`.
 * Never throws, never mutates, never duplicates upstream business math.
 */
function inspectCrossLayerReferences(
  rawClassificationInput: unknown,
  discrepancies: ReconciliationDiscrepancy[],
): void {
  if (!isPlainObject(rawClassificationInput)) {
    return;
  }

  const locationById = new Map<string, { tenantId: string | null; warehouseId: string | null }>();
  const locationIdsSeen = new Set<string>();
  const rawLocations = rawClassificationInput.locationNodes;
  if (Array.isArray(rawLocations)) {
    for (const node of rawLocations) {
      if (!isPlainObject(node)) continue;
      const locId = safeString(node.locationId);
      if (!locId) continue;
      if (locationIdsSeen.has(locId)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.DuplicateLocationReference,
            category: 'duplication',
            severity: 'error',
            sourceLayer: 'P3.7.3-A',
            message: `Duplicate locationId "${locId}" detected across locationNodes.`,
            recommendedAction: 'inspect_duplicate_representation',
            evidence: {
              tenantId: safeString(node.tenantId),
              locationIds: [locId],
            },
          }),
        );
        continue;
      }
      locationIdsSeen.add(locId);
      let whId: string | null = null;
      if (isPlainObject(node.warehouse)) {
        whId = safeString(node.warehouse.warehouseId);
      } else {
        try {
          whId = getOwningWarehouseId(node as unknown as LocationHierarchyNode);
        } catch {
          whId = null;
        }
      }
      locationById.set(locId, {
        tenantId: safeString(node.tenantId),
        warehouseId: whId,
      });
    }
  }

  const assignmentById = new Map<
    string,
    {
      tenantId: string | null;
      locationId: string | null;
      warehouseId: string | null;
      priorAssignmentId: string | null;
    }
  >();
  const assignmentIdsSeen = new Set<string>();
  const rawAssignments = rawClassificationInput.rawCustodyAssignments;
  if (Array.isArray(rawAssignments)) {
    for (const item of rawAssignments) {
      if (!isPlainObject(item)) continue;
      const assignId = safeString(item.assignmentId);
      if (!assignId) continue;
      if (assignmentIdsSeen.has(assignId)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.DuplicateCustodyAssignmentId,
            category: 'duplication',
            severity: 'error',
            sourceLayer: 'P3.7.3-B',
            message: `Duplicate assignmentId "${assignId}" detected across rawCustodyAssignments.`,
            recommendedAction: 'inspect_duplicate_representation',
            evidence: {
              tenantId: safeString(item.tenantId),
              assignmentIds: [assignId],
            },
          }),
        );
        continue;
      }
      assignmentIdsSeen.add(assignId);
      const whId = isPlainObject(item.warehouse) ? safeString(item.warehouse.warehouseId) : null;
      assignmentById.set(assignId, {
        tenantId: safeString(item.tenantId),
        locationId: safeString(item.locationId),
        warehouseId: whId,
        priorAssignmentId: safeString(item.priorAssignmentId),
      });
    }

    for (const [assignId, meta] of assignmentById.entries()) {
      if (meta.locationId !== null && locationById.size > 0) {
        const loc = locationById.get(meta.locationId);
        if (!loc) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.MissingLocationReference,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-B',
              message: `Custody assignment "${assignId}" references missing locationId "${meta.locationId}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                warehouseId: meta.warehouseId as WarehouseId | null,
                locationIds: [meta.locationId],
                assignmentIds: [assignId],
              },
            }),
          );
        } else if (loc.warehouseId !== meta.warehouseId) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.AssignmentWarehouseMismatch,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-B',
              message: `Custody assignment "${assignId}" warehouse "${meta.warehouseId ?? 'null'}" conflicts with location "${meta.locationId}" warehouse "${loc.warehouseId ?? 'null'}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                warehouseId: meta.warehouseId as WarehouseId | null,
                locationIds: [meta.locationId],
                assignmentIds: [assignId],
              },
            }),
          );
        }
      }
      if (meta.priorAssignmentId !== null && !assignmentById.has(meta.priorAssignmentId)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.MissingPriorAssignmentReference,
            category: 'reference_integrity',
            severity: 'error',
            sourceLayer: 'P3.7.3-B',
            message: `Custody assignment "${assignId}" references missing priorAssignmentId "${meta.priorAssignmentId}".`,
            recommendedAction: 'resolve_orphan_reference',
            evidence: {
              tenantId: meta.tenantId,
              assignmentIds: [assignId, meta.priorAssignmentId],
            },
          }),
        );
      }
    }
  }

  const recordIdsSeen = new Set<string>();
  const recordMetaList: Array<{
    recordId: string;
    tenantId: string | null;
    locationId: string | null;
    warehouseId: string | null;
    assignmentId: string | null;
    priorRecordId: string | null;
  }> = [];
  const rawRecords = rawClassificationInput.records;
  if (Array.isArray(rawRecords)) {
    for (const rec of rawRecords) {
      if (!isPlainObject(rec)) continue;
      const recordId = safeString(rec.recordId);
      if (!recordId) continue;
      if (recordIdsSeen.has(recordId)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.DuplicateStockRecordId,
            category: 'duplication',
            severity: 'error',
            sourceLayer: 'P3.7.3-C',
            message: `Duplicate recordId "${recordId}" detected across stock location records.`,
            recommendedAction: 'inspect_duplicate_representation',
            evidence: {
              tenantId: safeString(rec.tenantId),
              recordIds: [recordId],
            },
          }),
        );
        continue;
      }
      recordIdsSeen.add(recordId);
      const whId =
        isPlainObject(rec.warehouseAttribution) &&
        rec.warehouseAttribution.mode === 'attributed' &&
        isPlainObject(rec.warehouseAttribution.warehouseRef)
          ? safeString(rec.warehouseAttribution.warehouseRef.warehouseId)
          : null;
      const assignId = isPlainObject(rec.custodyLink)
        ? safeString(rec.custodyLink.custodyAssignmentId)
        : null;
      recordMetaList.push({
        recordId,
        tenantId: safeString(rec.tenantId),
        locationId: safeString(rec.locationId),
        warehouseId: whId,
        assignmentId: assignId,
        priorRecordId: safeString(rec.priorRecordId),
      });
    }

    for (const meta of recordMetaList) {
      if (meta.locationId !== null && locationById.size > 0) {
        const loc = locationById.get(meta.locationId);
        if (!loc) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.MissingLocationReference,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-C',
              message: `Stock record "${meta.recordId}" references missing locationId "${meta.locationId}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                warehouseId: meta.warehouseId as WarehouseId | null,
                locationIds: [meta.locationId],
                recordIds: [meta.recordId],
              },
            }),
          );
        } else if (loc.warehouseId !== meta.warehouseId) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.LocationWarehouseMismatch,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-C',
              message: `Stock record "${meta.recordId}" warehouse "${meta.warehouseId ?? 'null'}" conflicts with location "${meta.locationId}" warehouse "${loc.warehouseId ?? 'null'}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                warehouseId: meta.warehouseId as WarehouseId | null,
                locationIds: [meta.locationId],
                recordIds: [meta.recordId],
              },
            }),
          );
        }
      }

      if (meta.assignmentId !== null && assignmentById.size > 0) {
        const assign = assignmentById.get(meta.assignmentId);
        if (!assign) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.MissingCustodyAssignmentReference,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-C',
              message: `Stock record "${meta.recordId}" references missing custodyAssignmentId "${meta.assignmentId}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                recordIds: [meta.recordId],
                assignmentIds: [meta.assignmentId],
              },
            }),
          );
        } else if (meta.locationId !== null && assign.locationId !== meta.locationId) {
          discrepancies.push(
            makeDiscrepancy({
              code: ReconciliationDiscrepancyCode.AssignmentLocationMismatch,
              category: 'reference_integrity',
              severity: 'error',
              sourceLayer: 'P3.7.3-C',
              message: `Stock record "${meta.recordId}" locationId "${meta.locationId}" conflicts with custody assignment "${meta.assignmentId}" locationId "${assign.locationId ?? 'null'}".`,
              recommendedAction: 'resolve_orphan_reference',
              evidence: {
                tenantId: meta.tenantId,
                locationIds:
                  assign.locationId !== null
                    ? [meta.locationId, assign.locationId]
                    : [meta.locationId],
                recordIds: [meta.recordId],
                assignmentIds: [meta.assignmentId],
              },
            }),
          );
        }
      }

      if (meta.priorRecordId !== null && !recordIdsSeen.has(meta.priorRecordId)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.MissingPriorRecordReference,
            category: 'reference_integrity',
            severity: 'error',
            sourceLayer: 'P3.7.3-C',
            message: `Stock record "${meta.recordId}" references missing priorRecordId "${meta.priorRecordId}".`,
            recommendedAction: 'resolve_orphan_reference',
            evidence: {
              tenantId: meta.tenantId,
              recordIds: [meta.recordId, meta.priorRecordId],
            },
          }),
        );
      }
    }
  }

  // Detect duplicate reservation allocation IDs inside tenant scope
  const rawReservations = rawClassificationInput.reservationAllocations;
  if (Array.isArray(rawReservations)) {
    const seenResAllocKeys = new Set<string>();
    for (const r of rawReservations) {
      if (!isPlainObject(r)) continue;
      const tId = safeString(r.tenantId);
      const resId = safeString(r.reservationId);
      const allocId = safeString(r.allocationId);
      if (!tId || !allocId) continue;
      const composite = JSON.stringify([tId, allocId]);
      if (seenResAllocKeys.has(composite)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.DuplicateReservationAllocationId,
            category: 'duplication',
            severity: 'error',
            sourceLayer: 'P3.7.3-G',
            message: `Duplicate reservation allocationId "${allocId}" detected in tenant "${tId}".`,
            recommendedAction: 'inspect_duplicate_representation',
            evidence: {
              tenantId: tId,
              warehouseId: safeString(r.warehouseId) as WarehouseId | null,
              reservationIds: resId ? [resId, allocId] : [allocId],
            },
          }),
        );
      } else {
        seenResAllocKeys.add(composite);
      }
    }
  }
}

function emptyConservationSummary(): ReconciliationConservationSummary {
  return {
    upstreamConservationVerified: false,
    locationPartitionSumQty: null,
    availabilityPartitionSumQty: null,
    totalObservedQty: null,
    totalReferenceQty: null,
    totalDeltaVsReferenceQty: null,
    totalSuppressedPriorQty: null,
    totalActiveReservedQty: null,
    totalUnbackedOverReservedQty: null,
    locationPartitionConserved: false,
    availabilityPartitionConserved: false,
    conservationVerified: false,
  };
}

// ---------------------------------------------------------------------------
// Primary Pure Reconciliation Diagnostic Composer (P3.7.3-G)
// ---------------------------------------------------------------------------

/**
 * Pure, read-only, deterministic reconciliation diagnostic composing:
 * - P3.7.3-E (`validateCrossLocationStockConsistency`, which composes A–D & P3.7.2-B)
 * - P3.7.3-F (`evaluateP373TenantAndAccessScope`, when `securityContext` is supplied)
 * - Independent read-only BigInt partition checks & cross-layer reference diagnostics
 *
 * Zero uncaught exceptions, zero input mutation, deeply frozen deterministic output.
 */
export function reconcileP373DomainState(
  input: unknown,
): P373ReconciliationDiagnosticReport {
  const discrepancies: ReconciliationDiscrepancy[] = [];

  if (!isPlainObject(input)) {
    discrepancies.push(
      makeDiscrepancy({
        code: ReconciliationDiscrepancyCode.MalformedDiagnosticInput,
        category: 'malformed_input',
        severity: 'critical',
        sourceLayer: 'P3.7.3-G',
        message: 'Reconciliation diagnostic input must be a plain object.',
        recommendedAction: 'repair_malformed_input',
      }),
    );
    const sorted = sortAndDedupeDiscrepancies(discrepancies);
    return deepFreeze({
      ...NON_CLAIMS,
      status: 'blocked_security_or_invalid_input',
      tenantId: null,
      businessDate: null,
      securityScopeEvaluated: false,
      securityScopeAllowed: false,
      doubleCountingDetected: false,
      referenceComparisonPerformed: false,
      conservation: emptyConservationSummary(),
      counts: buildCounts(sorted),
      discrepancies: sorted,
      consistencySnapshot: null,
      securityEvaluation: null,
      trackedUpstreamObservations: TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS,
      unresolvedPolicyDecisions: UNRESOLVED_RECONCILIATION_POLICY_DECISIONS,
    });
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      discrepancies.push(
        makeDiscrepancy({
          code: ReconciliationDiscrepancyCode.MalformedDiagnosticInput,
          category: 'malformed_input',
          severity: 'critical',
          sourceLayer: 'P3.7.3-G',
          message: `Unexpected field "${key}" in P373ReconciliationDiagnosticInput.`,
          recommendedAction: 'repair_malformed_input',
        }),
      );
    }
  }

  const rawConsistencyInput = input.consistencyInput;
  const rawClassificationInput = isPlainObject(rawConsistencyInput)
    ? rawConsistencyInput.classificationInput
    : undefined;

  // 1. Read-only cross-layer reference & duplicate-ID inspection
  inspectCrossLayerReferences(rawClassificationInput, discrepancies);

  // 2. Delegate cross-location stock consistency directly to P3.7.3-E
  let consistencySnapshot: CrossLocationStockConsistencySnapshot | null = null;
  if (!isPlainObject(rawConsistencyInput)) {
    discrepancies.push(
      makeDiscrepancy({
        code: ReconciliationDiscrepancyCode.MalformedDiagnosticInput,
        category: 'malformed_input',
        severity: 'critical',
        sourceLayer: 'P3.7.3-E',
        message: 'consistencyInput must be a plain object.',
        recommendedAction: 'repair_malformed_input',
      }),
    );
  } else {
    const eRes = validateCrossLocationStockConsistency(rawConsistencyInput);
    if (!eRes.valid) {
      const isTenant = eRes.code === 'CROSS_LOC_TENANT_MISMATCH';
      discrepancies.push(
        makeDiscrepancy({
          code: isTenant
            ? ReconciliationDiscrepancyCode.CrossLayerTenantMismatch
            : ReconciliationDiscrepancyCode.UpstreamConsistencyFailed,
          category: isTenant ? 'tenant_isolation' : 'malformed_input',
          severity: 'critical',
          sourceLayer: 'P3.7.3-E',
          message: eRes.message,
          recommendedAction: isTenant
            ? 'block_and_investigate_tenant_violation'
            : 'repair_malformed_input',
          evidence: {
            tenantId: safeString(rawConsistencyInput.expectedTenantId),
            sourceCode: eRes.code,
          },
        }),
      );
    } else {
      consistencySnapshot = eRes.value;
      for (const issue of consistencySnapshot.issues) {
        const mapped = classifyMappedCrossLocationIssue(issue.code, issue.severity);
        discrepancies.push(
          makeDiscrepancy({
            code: mapped.mapped,
            category: mapped.category,
            severity: mapped.sev,
            sourceLayer: 'P3.7.3-E',
            message: issue.message,
            recommendedAction: mapped.action,
            evidence: {
              tenantId: issue.tenantId,
              warehouseId: issue.warehouseId,
              positionKey: issue.positionKey,
              locationIds: issue.locationIds,
              recordIds: issue.recordIds,
              sourceCode: issue.code,
            },
          }),
        );
      }
    }
  }

  // 3. Delegate security & tenant-isolation check directly to P3.7.3-F
  let securityEvaluation: P373TenantScopeEvaluationResult | null = null;
  let securityScopeEvaluated = false;
  let securityScopeAllowed = false;
  const rawSecCtx = input.securityContext;

  if (rawSecCtx === undefined || rawSecCtx === null) {
    discrepancies.push(
      makeDiscrepancy({
        code: ReconciliationDiscrepancyCode.SecurityContextNotEvaluated,
        category: 'tenant_isolation',
        severity: 'warning',
        sourceLayer: 'P3.7.3-F',
        message:
          'securityContext was omitted; tenant-isolation, RBAC, and MW-GAP-10 warehouse allowlist were NOT verified.',
        recommendedAction: 'provide_security_context_for_full_check',
        evidence: {
          tenantId: consistencySnapshot?.tenantId ?? null,
        },
      }),
    );
  } else if (!isPlainObject(rawSecCtx)) {
    securityScopeEvaluated = true;
    discrepancies.push(
      makeDiscrepancy({
        code: ReconciliationDiscrepancyCode.MalformedDiagnosticInput,
        category: 'malformed_input',
        severity: 'critical',
        sourceLayer: 'P3.7.3-F',
        message: 'securityContext must be a plain object when provided.',
        recommendedAction: 'repair_malformed_input',
      }),
    );
  } else {
    securityScopeEvaluated = true;
    for (const key of Object.keys(rawSecCtx)) {
      if (!ALLOWED_SECURITY_CTX_KEYS.has(key)) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.MalformedDiagnosticInput,
            category: 'malformed_input',
            severity: 'critical',
            sourceLayer: 'P3.7.3-F',
            message: `Unexpected field "${key}" in securityContext.`,
            recommendedAction: 'repair_malformed_input',
          }),
        );
      }
    }

    const forwardLocations =
      isPlainObject(rawClassificationInput) && rawClassificationInput.locationNodes !== undefined
        ? rawClassificationInput.locationNodes
        : undefined;
    const forwardAssignments =
      isPlainObject(rawClassificationInput) &&
      rawClassificationInput.rawCustodyAssignments !== undefined
        ? rawClassificationInput.rawCustodyAssignments
        : undefined;
    const forwardRecords =
      isPlainObject(rawClassificationInput) && rawClassificationInput.records !== undefined
        ? rawClassificationInput.records
        : undefined;
    const forwardClaims =
      isPlainObject(rawConsistencyInput) && rawConsistencyInput.exclusiveClaims !== undefined
        ? rawConsistencyInput.exclusiveClaims
        : undefined;
    const forwardSnapshots =
      isPlainObject(rawConsistencyInput) && rawConsistencyInput.dispositionSnapshots !== undefined
        ? rawConsistencyInput.dispositionSnapshots
        : undefined;

    securityEvaluation = evaluateP373TenantAndAccessScope({
      principal: rawSecCtx.principal,
      tenantContext: rawSecCtx.tenantContext,
      targetTenantId: rawSecCtx.targetTenantId,
      requiredPermission: rawSecCtx.requiredPermission,
      isStateMutating: rawSecCtx.isStateMutating,
      ...(rawSecCtx.warehouseAccessGrant !== undefined
        ? { warehouseAccessGrant: rawSecCtx.warehouseAccessGrant }
        : {}),
      ...(rawSecCtx.allowLegacyUnassignedAccess !== undefined
        ? { allowLegacyUnassignedAccess: rawSecCtx.allowLegacyUnassignedAccess }
        : {}),
      ...(forwardLocations !== undefined ? { locationNodes: forwardLocations } : {}),
      ...(forwardAssignments !== undefined ? { custodyAssignments: forwardAssignments } : {}),
      ...(forwardRecords !== undefined ? { stockLocationRecords: forwardRecords } : {}),
      ...(forwardClaims !== undefined ? { exclusiveClaims: forwardClaims } : {}),
      ...(forwardSnapshots !== undefined ? { dispositionSnapshots: forwardSnapshots } : {}),
    });

    securityScopeAllowed = securityEvaluation.allowed;

    for (const issue of securityEvaluation.issues) {
      const mapped = mapSecurityCode(issue.code);
      discrepancies.push(
        makeDiscrepancy({
          code: mapped.mapped,
          category: mapped.category,
          severity: mapped.severity,
          sourceLayer: 'P3.7.3-F',
          message: issue.message,
          recommendedAction: mapped.action,
          evidence: {
            tenantId: issue.actualTenantId ?? issue.expectedTenantId,
            warehouseId: issue.warehouseId,
            recordIds: issue.recordId ? [issue.recordId] : [],
            sourceCode: issue.code,
          },
        }),
      );
    }

    // Cross-layer tenant identity agreement between E and F
    if (
      consistencySnapshot?.tenantId !== null &&
      consistencySnapshot?.tenantId !== undefined &&
      securityEvaluation.tenantId !== null &&
      consistencySnapshot.tenantId !== securityEvaluation.tenantId
    ) {
      discrepancies.push(
        makeDiscrepancy({
          code: ReconciliationDiscrepancyCode.CrossLayerTenantMismatch,
          category: 'tenant_isolation',
          severity: 'critical',
          sourceLayer: 'P3.7.3-G',
          message: `Cross-location snapshot tenant "${consistencySnapshot.tenantId}" conflicts with security scope tenant "${securityEvaluation.tenantId}".`,
          recommendedAction: 'block_and_investigate_tenant_violation',
          evidence: {
            tenantId: securityEvaluation.tenantId,
            sourceCode: 'CROSS_LAYER_TENANT_CONFLICT',
          },
        }),
      );
    }
  }

  // 4. Independent exact BigInt conservation checks over E totals & D breakdown
  let conservation = emptyConservationSummary();
  if (consistencySnapshot !== null) {
    const t = consistencySnapshot.totals;
    const availTotals = consistencySnapshot.availabilitySnapshot.totals;
    const locB = availTotals.locationBreakdown;

    const observed = parseScaledSafe(t.totalObservedQty);
    const locParts = [
      parseScaledSafe(locB.warehouseQty),
      parseScaledSafe(locB.receivingInspectionQty),
      parseScaledSafe(locB.quarantineQty),
      parseScaledSafe(locB.inTransitQty),
      parseScaledSafe(locB.vehicleQty),
      parseScaledSafe(locB.legacyUnassignedQty),
    ];
    const availParts = [
      parseScaledSafe(t.totalEligibleUnreservedQty),
      parseScaledSafe(t.totalReservedAgainstEligibleQty),
      parseScaledSafe(t.totalUnavailableQty),
      parseScaledSafe(t.totalCustodyLocationExceptionQty),
    ];

    let locationPartitionSum: ScaledQuantity | null = null;
    let locationPartitionConserved = false;
    if (observed !== null && locParts.every((p): p is ScaledQuantity => p !== null)) {
      let sum = asScaledQuantity(0n);
      for (const p of locParts) {
        sum = addQuantity(sum, p);
      }
      locationPartitionSum = sum;
      locationPartitionConserved = sum === observed;
      if (!locationPartitionConserved) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.LocationPartitionConservationFailed,
            category: 'conservation',
            severity: 'error',
            sourceLayer: 'P3.7.3-G',
            message: `Location breakdown sum (${serializeScaledQuantity(sum)}) does not equal totalObservedQty (${serializeScaledQuantity(observed)}).`,
            recommendedAction: 'reconcile_quantity_variance',
            evidence: {
              tenantId: consistencySnapshot.tenantId,
              expectedQty: serializeScaledQuantity(observed),
              actualQty: serializeScaledQuantity(sum),
              deltaQty: serializeScaledQuantity(subtractQuantity(sum, observed)),
            },
          }),
        );
      }
    }

    let availabilityPartitionSum: ScaledQuantity | null = null;
    let availabilityPartitionConserved = false;
    if (observed !== null && availParts.every((p): p is ScaledQuantity => p !== null)) {
      let sum = asScaledQuantity(0n);
      for (const p of availParts) {
        sum = addQuantity(sum, p);
      }
      availabilityPartitionSum = sum;
      availabilityPartitionConserved = sum === observed;
      if (!availabilityPartitionConserved) {
        discrepancies.push(
          makeDiscrepancy({
            code: ReconciliationDiscrepancyCode.AvailabilityPartitionConservationFailed,
            category: 'conservation',
            severity: 'error',
            sourceLayer: 'P3.7.3-G',
            message: `Availability partition sum (${serializeScaledQuantity(sum)}) does not equal totalObservedQty (${serializeScaledQuantity(observed)}).`,
            recommendedAction: 'reconcile_quantity_variance',
            evidence: {
              tenantId: consistencySnapshot.tenantId,
              expectedQty: serializeScaledQuantity(observed),
              actualQty: serializeScaledQuantity(sum),
              deltaQty: serializeScaledQuantity(subtractQuantity(sum, observed)),
            },
          }),
        );
      }
    }

    const conservationVerified =
      consistencySnapshot.conservationVerified &&
      locationPartitionConserved &&
      availabilityPartitionConserved;

    conservation = {
      upstreamConservationVerified: consistencySnapshot.conservationVerified,
      locationPartitionSumQty:
        locationPartitionSum !== null ? serializeScaledQuantity(locationPartitionSum) : null,
      availabilityPartitionSumQty:
        availabilityPartitionSum !== null ? serializeScaledQuantity(availabilityPartitionSum) : null,
      totalObservedQty: t.totalObservedQty,
      totalReferenceQty: t.totalReferenceQty,
      totalDeltaVsReferenceQty: t.totalDeltaVsReferenceQty,
      totalSuppressedPriorQty: t.totalSuppressedPriorQty,
      totalActiveReservedQty: t.totalActiveReservedQty,
      totalUnbackedOverReservedQty: t.totalUnbackedOverReservedQty,
      locationPartitionConserved,
      availabilityPartitionConserved,
      conservationVerified,
    };
  }

  const sortedDiscrepancies = sortAndDedupeDiscrepancies(discrepancies);
  const counts = buildCounts(sortedDiscrepancies);

  let status: ReconciliationStatus;
  if (
    counts.critical > 0 ||
    consistencySnapshot === null ||
    (securityScopeEvaluated && !securityScopeAllowed)
  ) {
    status = 'blocked_security_or_invalid_input';
  } else if (counts.error > 0 || !conservation.conservationVerified) {
    status = 'discrepancies_detected';
  } else if (counts.warning > 0) {
    status = 'reconciled_with_warnings';
  } else {
    status = 'reconciled';
  }

  return deepFreeze({
    ...NON_CLAIMS,
    status,
    tenantId: securityEvaluation?.tenantId ?? consistencySnapshot?.tenantId ?? null,
    businessDate: consistencySnapshot?.businessDate ?? null,
    securityScopeEvaluated,
    securityScopeAllowed,
    doubleCountingDetected: consistencySnapshot?.doubleCountingDetected ?? false,
    referenceComparisonPerformed: consistencySnapshot?.referenceComparisonPerformed ?? false,
    conservation,
    counts,
    discrepancies: sortedDiscrepancies,
    consistencySnapshot,
    securityEvaluation,
    trackedUpstreamObservations: TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS,
    unresolvedPolicyDecisions: UNRESOLVED_RECONCILIATION_POLICY_DECISIONS,
  });
}
