/**
 * P3.7.12 — Deterministic Reconciliation, Recovery-Proposal & KPI Verification Layer.
 *
 * Strictly DB-agnostic, pure, read-only, deterministic, and non-mutating.
 *
 * AUTHORITIES REUSED (ZERO DUPLICATE ENGINES):
 * - Quantity & scale (`QUANTITY_SCALE = 1000`, BigInt):
 *   `src/shared/constants.ts`, `src/shared/quantity.ts`, `src/shared/inventory.ts`
 * - 7-bucket disposition conservation & batch/expiry identity:
 *   `validateBatchConservationAcrossSnapshots` (`src/shared/custodyContracts.ts`)
 * - Location/custody/availability/security reconciliation:
 *   `reconcileP373DomainState` (`src/shared/reconciliationDiagnosticContracts.ts`)
 * - Transfer & in-transit custody reconciliation:
 *   `reconcileTransferExecutionAndCustody` (`transferExecutionCustody.ts`, P3.7.6)
 * - Receiving & inspection reconciliation:
 *   `reconcileReceivingAndExceptions` (`transferReceivingInspection.ts`, P3.7.7)
 * - Van-load advisory plan validation:
 *   `validateVanLoadPlan` (`vanLoadPlanningEngine.ts`, P3.7.8)
 * - Vehicle stock lifecycle & offline revalidation:
 *   `reconcileVehicleStockLifecycle`, `revalidateOfflineVehicleOperation`
 *   (`vehicleStockReturnsOffline.ts`, P3.7.9)
 * - Security, RBAC, tenant isolation & AI governance:
 *   `evaluateGovernanceGuard` (`src/shared/security.ts`),
 *   `evaluateP373TenantAndAccessScope` (`src/shared/securityTenantIsolationContracts.ts`)
 *
 * OPEN BLOCKERS PRESERVED:
 * - `WAREHOUSE_POSTING_DISABLED`
 * - `Production Blocker A`
 * - `Production Blocker B`
 * - `HIGH-01`
 * - `MW-GAP-10`
 * - Production Enablement Verdict: `BLOCKED`
 */

import crypto from 'node:crypto';
import { QUANTITY_SCALE } from '../../../../src/shared/constants.ts';
import {
  CUSTODY_PERMISSIONS,
  DISPOSITION_BUCKET_KEYS,
  NON_SELLABLE_DISPOSITION_BUCKETS,
  validateBatchConservationAcrossSnapshots,
  type AllocationDispositionSnapshot,
} from '../../../../src/shared/custodyContracts.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from '../../../../src/shared/quantity.ts';
import {
  reconcileP373DomainState,
  type P373ReconciliationDiagnosticInput,
} from '../../../../src/shared/reconciliationDiagnosticContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import { TRANSFER_PERMISSIONS } from '../../../../src/shared/transferContracts.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';
import {
  reconcileTransferExecutionAndCustody,
  type TransferExecutionReconciliationRequest,
} from './transferExecutionCustody.ts';
import {
  reconcileReceivingAndExceptions,
  type ReceivingReconciliationRequest,
} from './transferReceivingInspection.ts';
import {
  reconcileVehicleStockLifecycle,
  revalidateOfflineVehicleOperation,
  type BatchConservationInput,
  type OfflineRevalidationRequest,
} from './vehicleStockReturnsOffline.ts';

// ---------------------------------------------------------------------------
// Constants, Blockers & Non-Claim Guarantees
// ---------------------------------------------------------------------------

export const P3712_OPEN_BLOCKERS = Object.freeze([
  InventoryErrorCode.WarehousePostingDisabled,
  'Production Blocker A',
  'Production Blocker B',
  'HIGH-01',
  'MW-GAP-10',
] as const);

export interface P3712NonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isReservationMutated: false;
  readonly isTransferPosted: false;
  readonly isReceivingPosted: false;
  readonly isQuarantineReleased: false;
  readonly autoCorrected: false;
  readonly deletesAuditHistory: false;
  readonly warehousePostingEnabled: false;
  readonly claimsExactlyOnceOffline: false;
  readonly productionEnablementVerdict: 'BLOCKED';
}

const NON_CLAIMS: P3712NonClaims = Object.freeze({
  isPersisted: false,
  isInventoryPosted: false,
  isReservationMutated: false,
  isTransferPosted: false,
  isReceivingPosted: false,
  isQuarantineReleased: false,
  autoCorrected: false,
  deletesAuditHistory: false,
  warehousePostingEnabled: false,
  claimsExactlyOnceOffline: false,
  productionEnablementVerdict: 'BLOCKED',
});

const FORBIDDEN_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'forcePost',
  'overridePostingDisabled',
  'autoReverse',
  'autoCorrect',
  'bypassAuth',
  'bypassRbac',
  'skipWarehouseGuard',
  'deleteAuditHistory',
  'releaseQuarantine',
]);

// ---------------------------------------------------------------------------
// Discrepancy & Recovery Proposal Model
// ---------------------------------------------------------------------------

export type RecoveryClassification =
  | 'missing_evidence'
  | 'duplicate_evidence'
  | 'quantity_mismatch'
  | 'stale_operation'
  | 'conflicting_custody'
  | 'invalid_reference'
  | 'pending_inspection'
  | 'unresolved_ownership'
  | 'unrecoverable_human_investigation';

export type ReconciliationSeverity = 'critical' | 'error' | 'warning' | 'info';

export type ReconciliationDomain =
  | 'security'
  | 'conservation'
  | 'transfer'
  | 'receiving'
  | 'vehicle'
  | 'returns'
  | 'handover'
  | 'offline'
  | 'van_load'
  | 'p373_diagnostics';

export interface UnifiedDiscrepancy {
  readonly discrepancyId: string;
  readonly domain: ReconciliationDomain;
  readonly classification: RecoveryClassification;
  readonly severity: ReconciliationSeverity;
  readonly code: string;
  readonly message: string;
  readonly evidenceRefs: readonly string[];
  readonly expectedQty: string | null;
  readonly observedQty: string | null;
  readonly deltaQty: string | null;
  readonly sourceAuthority: string;
}

export interface RecoveryProposal {
  readonly proposalId: string;
  readonly discrepancyRef: string;
  readonly classification: RecoveryClassification;
  readonly originalEvidenceRefs: readonly string[];
  readonly detectedInconsistency: string;
  readonly proposedCorrectiveAction: string;
  readonly expectedImpact: string;
  readonly requiredAuthorization: readonly PermissionCode[];
  readonly requiredAdditionalEvidence: readonly string[];
  readonly humanReviewMandatory: true;
  readonly postingInfrastructureUnavailable: true;
  readonly executable: false;
  readonly autoCorrected: false;
  readonly deletesAuditHistory: false;
  readonly reversesStockAutomatically: false;
  readonly compensatingMovementTraceRef: string;
  readonly blockedReason: typeof InventoryErrorCode.WarehousePostingDisabled;
}

// ---------------------------------------------------------------------------
// Offline Revalidation Mapping (Explicit 7-Outcome Model)
// ---------------------------------------------------------------------------

export type P3712OfflineOutcome =
  | 'valid_for_further_review'
  | 'stale'
  | 'duplicate'
  | 'conflicting'
  | 'unauthorized'
  | 'missing_evidence'
  | 'blocked_pending_infrastructure';

export interface P3712OfflineEvaluationResult {
  readonly operationId: string;
  readonly outcome: P3712OfflineOutcome;
  readonly rawP379Outcome: string | null;
  readonly isProvisionalOffline: true;
  readonly overwritesAuthoritativeOnlineState: false;
  readonly exactlyOnceClaimed: false;
  readonly message: string;
  readonly evidenceRefs: readonly string[];
}

export function evaluateOfflineRevalidationForReconciliation(
  request: OfflineRevalidationRequest | null | undefined,
  options?: { readonly authoritativeInfrastructureReady?: false },
): P3712OfflineEvaluationResult {
  if (!request || typeof request !== 'object' || !request.operation) {
    return Object.freeze({
      operationId: 'missing',
      outcome: 'missing_evidence',
      rawP379Outcome: null,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: 'Offline operation evidence payload is missing.',
      evidenceRefs: Object.freeze([]),
    });
  }

  const op = request.operation;
  const refs = Object.freeze([op.operationId, op.warehouseId, op.vehicleRefId, op.batchId].filter(Boolean));

  if (
    !op.localSnapshotRevision ||
    !request.currentOnlineSnapshotRevision ||
    !op.offlineContext
  ) {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'missing_evidence',
      rawP379Outcome: null,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: 'Required snapshot revision or offline context evidence is missing.',
      evidenceRefs: refs,
    });
  }

  const raw = revalidateOfflineVehicleOperation(request);
  if (raw.outcome === 'denied') {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'unauthorized',
      rawP379Outcome: raw.outcome,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: raw.diagnostics.map((d) => d.explanation).join(' | ') || 'Unauthorized offline operation.',
      evidenceRefs: refs,
    });
  }
  if (raw.outcome === 'stale_requires_replan') {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'stale',
      rawP379Outcome: raw.outcome,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: raw.diagnostics.map((d) => d.explanation).join(' | ') || 'Offline operation is stale.',
      evidenceRefs: refs,
    });
  }
  if (raw.outcome === 'duplicate_rejected') {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'duplicate',
      rawP379Outcome: raw.outcome,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: raw.diagnostics.map((d) => d.explanation).join(' | ') || 'Duplicate offline operation rejected.',
      evidenceRefs: refs,
    });
  }
  if (raw.outcome === 'conflict_requires_review') {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'conflicting',
      rawP379Outcome: raw.outcome,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: raw.diagnostics.map((d) => d.explanation).join(' | ') || 'Conflicting offline operation detected.',
      evidenceRefs: refs,
    });
  }

  if (options?.authoritativeInfrastructureReady === false) {
    return Object.freeze({
      operationId: op.operationId,
      outcome: 'blocked_pending_infrastructure',
      rawP379Outcome: raw.outcome,
      isProvisionalOffline: true,
      overwritesAuthoritativeOnlineState: false,
      exactlyOnceClaimed: false,
      message: 'Valid provisionally, but execution is blocked pending authoritative DB & posting infrastructure.',
      evidenceRefs: refs,
    });
  }

  return Object.freeze({
    operationId: op.operationId,
    outcome: 'valid_for_further_review',
    rawP379Outcome: raw.outcome,
    isProvisionalOffline: true,
    overwritesAuthoritativeOnlineState: false,
    exactlyOnceClaimed: false,
    message: 'Offline operation is valid for human review only (never overwrites online authority).',
    evidenceRefs: refs,
  });
}

// ---------------------------------------------------------------------------
// Exact BigInt KPI Verification Engine (Zero False Zeros, Zero Div-by-Zero)
// ---------------------------------------------------------------------------

export type VerifiedKpiId =
  | 'transfer_fulfilment_ratio'
  | 'in_transit_discrepancy_rate'
  | 'receiving_discrepancy_rate'
  | 'receiving_inspection_completion'
  | 'van_load_planning_readiness'
  | 'vehicle_custody_discrepancy_rate'
  | 'return_reconciliation_completion'
  | 'unresolved_exception_count'
  | 'reconciliation_completion_rate';

export type VerifiedKpiStatus =
  | 'verified'
  | 'unavailable'
  | 'zero_denominator'
  | 'stale'
  | 'mixed_state_rejected';

export interface VerifiedKpiRecord {
  readonly id: VerifiedKpiId;
  readonly definition: string;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly units: 'ratio_bps' | 'count';
  /** Exact formatted value (e.g. `75.00%` or integer count), or `null` if unavailable/zero denom/stale. */
  readonly value: string | null;
  readonly status: VerifiedKpiStatus;
  readonly dataSource: string;
  readonly timeWindow: string | null;
  readonly exclusionRules: string;
  readonly missingDataBehavior: 'unavailable_never_zero';
  readonly freshnessRequirement: string;
  readonly evidenceRefs: readonly string[];
  readonly plannedIncludedInCompleted: false;
  readonly doubleCountingExcluded: true;
}

export interface KpiVerificationInputs {
  readonly timeWindow: string | null;
  readonly evidenceIsFresh: boolean;
  readonly sourceRefs?: readonly string[];
  /** Completed transfers only — NEVER planned/draft transfers. */
  readonly completedTransferFulfilledQty?: string | null;
  readonly completedTransferDispatchedQty?: string | null;
  readonly plannedTransferQtyExcluded?: string | null;
  /** In-transit discrepancy */
  readonly inTransitDiscrepancyCount?: number | null;
  readonly inTransitRecordCount?: number | null;
  /** Receiving discrepancy */
  readonly receivingDiscrepancyQty?: string | null;
  readonly receivingExpectedQty?: string | null;
  /** Receiving inspection completion */
  readonly inspectedLineCount?: number | null;
  readonly totalReceivedLineCount?: number | null;
  /** Van-load planning readiness (advisory) */
  readonly readyVanLoadPlanCount?: number | null;
  readonly totalVanLoadPlanCount?: number | null;
  /** Vehicle custody discrepancy */
  readonly vehicleDiscrepancyBatchCount?: number | null;
  readonly totalVehicleBatchCount?: number | null;
  /** Return reconciliation completion */
  readonly reconciledReturnCount?: number | null;
  readonly totalReturnCount?: number | null;
  /** Unresolved exceptions */
  readonly unresolvedExceptionCount?: number | null;
  /** Reconciliation completion rate */
  readonly reconciledDomainCount?: number | null;
  readonly totalDomainCount?: number | null;
}

function formatRatioExact(numerator: bigint, denominator: bigint): string {
  // Compute percentage to 2 decimal places strictly via BigInt integer arithmetic
  // (basis points = numerator * 10000n / denominator).
  const bps = (numerator * 10000n) / denominator;
  const whole = bps / 100n;
  const frac = bps % 100n;
  return `${whole.toString()}.${frac.toString().padStart(2, '0')}%`;
}

function buildQtyRatioKpi(params: {
  readonly id: VerifiedKpiId;
  readonly definition: string;
  readonly numeratorRaw: string | null | undefined;
  readonly denominatorRaw: string | null | undefined;
  readonly dataSource: string;
  readonly timeWindow: string | null;
  readonly exclusionRules: string;
  readonly freshnessRequirement: string;
  readonly evidenceIsFresh: boolean;
  readonly evidenceRefs: readonly string[];
}): VerifiedKpiRecord {
  const base = {
    id: params.id,
    definition: params.definition,
    units: 'ratio_bps' as const,
    dataSource: params.dataSource,
    timeWindow: params.timeWindow,
    exclusionRules: params.exclusionRules,
    missingDataBehavior: 'unavailable_never_zero' as const,
    freshnessRequirement: params.freshnessRequirement,
    evidenceRefs: Object.freeze([...params.evidenceRefs]),
    plannedIncludedInCompleted: false as const,
    doubleCountingExcluded: true as const,
  };

  if (
    params.numeratorRaw === null ||
    params.numeratorRaw === undefined ||
    params.denominatorRaw === null ||
    params.denominatorRaw === undefined
  ) {
    return Object.freeze({
      ...base,
      numerator: null,
      denominator: null,
      value: null,
      status: 'unavailable',
    });
  }

  const num = parseInventoryScaledQuantity(params.numeratorRaw, { allowNegative: false });
  const den = parseInventoryScaledQuantity(params.denominatorRaw, { allowNegative: false });
  if (!num.valid || !den.valid) {
    return Object.freeze({
      ...base,
      numerator: null,
      denominator: null,
      value: null,
      status: 'unavailable',
    });
  }
  if (!params.evidenceIsFresh) {
    return Object.freeze({
      ...base,
      numerator: serializeScaledQuantity(num.value),
      denominator: serializeScaledQuantity(den.value),
      value: null,
      status: 'stale',
    });
  }
  if (den.value === 0n) {
    return Object.freeze({
      ...base,
      numerator: serializeScaledQuantity(num.value),
      denominator: '0',
      value: null,
      status: 'zero_denominator',
    });
  }
  return Object.freeze({
    ...base,
    numerator: serializeScaledQuantity(num.value),
    denominator: serializeScaledQuantity(den.value),
    value: formatRatioExact(num.value, den.value),
    status: 'verified',
  });
}

function buildCountRatioKpi(params: {
  readonly id: VerifiedKpiId;
  readonly definition: string;
  readonly numerator: number | null | undefined;
  readonly denominator: number | null | undefined;
  readonly dataSource: string;
  readonly timeWindow: string | null;
  readonly exclusionRules: string;
  readonly freshnessRequirement: string;
  readonly evidenceIsFresh: boolean;
  readonly evidenceRefs: readonly string[];
}): VerifiedKpiRecord {
  const base = {
    id: params.id,
    definition: params.definition,
    units: 'ratio_bps' as const,
    dataSource: params.dataSource,
    timeWindow: params.timeWindow,
    exclusionRules: params.exclusionRules,
    missingDataBehavior: 'unavailable_never_zero' as const,
    freshnessRequirement: params.freshnessRequirement,
    evidenceRefs: Object.freeze([...params.evidenceRefs]),
    plannedIncludedInCompleted: false as const,
    doubleCountingExcluded: true as const,
  };

  if (
    typeof params.numerator !== 'number' ||
    typeof params.denominator !== 'number' ||
    !Number.isInteger(params.numerator) ||
    !Number.isInteger(params.denominator) ||
    params.numerator < 0 ||
    params.denominator < 0
  ) {
    return Object.freeze({
      ...base,
      numerator: null,
      denominator: null,
      value: null,
      status: 'unavailable',
    });
  }
  if (!params.evidenceIsFresh) {
    return Object.freeze({
      ...base,
      numerator: String(params.numerator),
      denominator: String(params.denominator),
      value: null,
      status: 'stale',
    });
  }
  if (params.denominator === 0) {
    return Object.freeze({
      ...base,
      numerator: String(params.numerator),
      denominator: '0',
      value: null,
      status: 'zero_denominator',
    });
  }
  return Object.freeze({
    ...base,
    numerator: String(params.numerator),
    denominator: String(params.denominator),
    value: formatRatioExact(BigInt(params.numerator), BigInt(params.denominator)),
    status: 'verified',
  });
}

export function verifyOperationalKpis(
  input: KpiVerificationInputs | null | undefined,
): readonly VerifiedKpiRecord[] {
  const refs = input?.sourceRefs ?? [];
  const tw = input?.timeWindow ?? null;
  const fresh = input?.evidenceIsFresh === true;

  const unresolved =
    typeof input?.unresolvedExceptionCount === 'number' &&
    Number.isInteger(input.unresolvedExceptionCount) &&
    input.unresolvedExceptionCount >= 0
      ? input.unresolvedExceptionCount
      : null;

  return Object.freeze([
    buildQtyRatioKpi({
      id: 'transfer_fulfilment_ratio',
      definition: 'Completed received accounted transfer quantity divided by dispatched transfer quantity.',
      numeratorRaw: input?.completedTransferFulfilledQty,
      denominatorRaw: input?.completedTransferDispatchedQty,
      dataSource: 'P3.7.6 reconcileTransferExecutionAndCustody',
      timeWindow: tw,
      exclusionRules: 'Excludes planned/draft/cancelled transfers and isolated excess receipts.',
      freshnessRequirement: 'Requires current authoritative transfer & receiving snapshot.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildCountRatioKpi({
      id: 'in_transit_discrepancy_rate',
      definition: 'In-transit records with open custody or quantity discrepancies divided by total in-transit records.',
      numerator: input?.inTransitDiscrepancyCount,
      denominator: input?.inTransitRecordCount,
      dataSource: 'P3.7.6 reconcileTransferExecutionAndCustody',
      timeWindow: tw,
      exclusionRules: 'Excludes warehouse-staged and completed transfers.',
      freshnessRequirement: 'Requires fresh custody chain revision.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildQtyRatioKpi({
      id: 'receiving_discrepancy_rate',
      definition: 'Total receiving discrepancy quantity divided by expected dispatched quantity.',
      numeratorRaw: input?.receivingDiscrepancyQty,
      denominatorRaw: input?.receivingExpectedQty,
      dataSource: 'P3.7.7 reconcileReceivingAndExceptions',
      timeWindow: tw,
      exclusionRules: 'Excludes excess receipts from denominator to prevent distortion.',
      freshnessRequirement: 'Requires current receiving session evidence.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildCountRatioKpi({
      id: 'receiving_inspection_completion',
      definition: 'Inspected receiving lines divided by total received lines.',
      numerator: input?.inspectedLineCount,
      denominator: input?.totalReceivedLineCount,
      dataSource: 'P3.7.7 reconcileReceivingAndExceptions',
      timeWindow: tw,
      exclusionRules: 'Pending inspection lines remain in denominator and excluded from numerator.',
      freshnessRequirement: 'Requires signed human inspection evidence.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildCountRatioKpi({
      id: 'van_load_planning_readiness',
      definition: 'Advisory van-load plans passing validation divided by total evaluated advisory plans.',
      numerator: input?.readyVanLoadPlanCount,
      denominator: input?.totalVanLoadPlanCount,
      dataSource: 'P3.7.8 validateVanLoadPlan (advisory only)',
      timeWindow: tw,
      exclusionRules: 'Advisory plans only; NEVER mixed with dispatched/loaded physical counts.',
      freshnessRequirement: 'Requires current warehouse availability snapshot revision.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildCountRatioKpi({
      id: 'vehicle_custody_discrepancy_rate',
      definition: 'Vehicle product/batch rows failing conservation divided by total reconciled vehicle product/batch rows.',
      numerator: input?.vehicleDiscrepancyBatchCount,
      denominator: input?.totalVehicleBatchCount,
      dataSource: 'P3.7.9 reconcileVehicleStockLifecycle',
      timeWindow: tw,
      exclusionRules: 'Deduplicates by (productId, batchId) to prevent double counting.',
      freshnessRequirement: 'Requires current handover/delivery/return evidence.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    buildCountRatioKpi({
      id: 'return_reconciliation_completion',
      definition: 'Customer/undelivered return rows with reconciled disposition divided by total return rows.',
      numerator: input?.reconciledReturnCount,
      denominator: input?.totalReturnCount,
      dataSource: 'P3.7.9 reconcileVehicleStockLifecycle',
      timeWindow: tw,
      exclusionRules: 'Excludes unverified return claims lacking delivery reference.',
      freshnessRequirement: 'Requires fresh return verification evidence.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
    Object.freeze({
      id: 'unresolved_exception_count',
      definition: 'Total unique unresolved blocking/error discrepancies across reconciled domains.',
      numerator: unresolved === null ? null : String(unresolved),
      denominator: null,
      units: 'count',
      value: unresolved === null ? null : !fresh ? null : String(unresolved),
      status: unresolved === null ? 'unavailable' : !fresh ? 'stale' : 'verified',
      dataSource: 'P3.7.12 unified discrepancy ledger (in-memory)',
      timeWindow: tw,
      exclusionRules: 'Deduplicated by canonical discrepancyId; never silently dismissed.',
      missingDataBehavior: 'unavailable_never_zero',
      freshnessRequirement: 'Requires current evaluation run.',
      evidenceRefs: Object.freeze([...refs]),
      plannedIncludedInCompleted: false,
      doubleCountingExcluded: true,
    }),
    buildCountRatioKpi({
      id: 'reconciliation_completion_rate',
      definition: 'Reconciled domains with verified conservation divided by total requested reconciliation domains.',
      numerator: input?.reconciledDomainCount,
      denominator: input?.totalDomainCount,
      dataSource: 'P3.7.12 reconcileDistributionOperations',
      timeWindow: tw,
      exclusionRules: 'Unavailable/unprovided domains are excluded from numerator.',
      freshnessRequirement: 'Requires current reconciliation evaluation run.',
      evidenceIsFresh: fresh,
      evidenceRefs: refs,
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Unified Reconciliation Request & Report Contracts
// ---------------------------------------------------------------------------

export interface DistributionReconciliationSecurityContext {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredWarehouseIds: readonly WarehouseId[];
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly authorizedVehicleRefIds?: readonly string[];
  readonly isApprovalOrMutationAttempt?: boolean;
}

export interface DuplicateHandoverInput {
  readonly handoverId: string;
  readonly tenantId: TenantId;
  readonly vehicleRefId: string;
  readonly warehouseId: WarehouseId;
}

export interface CustomerReturnEvidenceInput {
  readonly returnId: string;
  readonly tenantId: TenantId;
  readonly productId: string;
  readonly batchId: string | null;
  readonly deliveredQty: string;
  readonly returnedQty: string;
  readonly disposition: string | null;
}

export interface DistributionReconciliationRequest {
  readonly security: DistributionReconciliationSecurityContext;
  readonly quantityScale?: number;
  readonly snapshots?: readonly AllocationDispositionSnapshot[];
  readonly transferReconciliation?: TransferExecutionReconciliationRequest | null;
  readonly receivingReconciliation?: ReceivingReconciliationRequest | null;
  readonly vehicleConservationItems?: readonly BatchConservationInput[];
  readonly handovers?: readonly DuplicateHandoverInput[];
  readonly customerReturns?: readonly CustomerReturnEvidenceInput[];
  readonly offlineOperation?: OfflineRevalidationRequest | null;
  readonly p373DiagnosticInput?: P373ReconciliationDiagnosticInput | null;
  readonly kpiInputs?: KpiVerificationInputs | null;
  readonly timeWindow?: string | null;
}

export interface DistributionReconciliationReport extends P3712NonClaims {
  readonly ok: boolean;
  readonly status: 'reconciled_advisory' | 'discrepancies_detected' | 'blocked_security_or_invalid_input';
  readonly tenantId: TenantId | null;
  readonly quantityScaleVerified: number;
  readonly observedEvidence: readonly string[];
  readonly expectedState: readonly string[];
  readonly derivedState: readonly string[];
  readonly unverifiedAssumptions: readonly string[];
  readonly conservationSummary: {
    readonly checkedSnapshots: number;
    readonly conservationVerified: boolean;
    readonly nonSellableExcludedFromAvailable: true;
    readonly totalsByBucket: Readonly<Record<string, string>>;
    readonly totalsByBatchKey: Readonly<Record<string, string>>;
  };
  readonly offlineRevalidation: P3712OfflineEvaluationResult | null;
  readonly unresolvedDiscrepancies: readonly UnifiedDiscrepancy[];
  readonly recoveryProposals: readonly RecoveryProposal[];
  readonly kpis: readonly VerifiedKpiRecord[];
  readonly openBlockers: typeof P3712_OPEN_BLOCKERS;
  readonly reportFingerprint: string;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

function scanForBypassFlags(raw: unknown, found: string[], depth = 0): void {
  if (depth > 12 || raw === null || typeof raw !== 'object') return;
  if (Array.isArray(raw)) {
    for (const item of raw) scanForBypassFlags(item, found, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_BYPASS_KEYS.has(k) && v !== undefined && v !== false) {
      found.push(k);
    }
    scanForBypassFlags(v, found, depth + 1);
  }
}

function canonicalHash(payload: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(normalize);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v as Record<string, unknown>).sort()) {
      out[key] = normalize((v as Record<string, unknown>)[key]);
    }
    return out;
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalize(payload)), 'utf8').digest('hex');
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) deepFreeze(item, seen);
  } else {
    for (const k of Object.keys(obj)) deepFreeze((obj as Record<string, unknown>)[k], seen);
  }
  return Object.freeze(value);
}

function makeDiscrepancy(params: Omit<UnifiedDiscrepancy, 'discrepancyId'>): UnifiedDiscrepancy {
  const id = JSON.stringify([
    params.domain,
    params.classification,
    params.code,
    params.sourceAuthority,
    [...params.evidenceRefs].sort(),
    params.message,
  ]);
  return Object.freeze({
    ...params,
    evidenceRefs: Object.freeze([...params.evidenceRefs].sort()),
    discrepancyId: id,
  });
}

function buildRecoveryProposal(d: UnifiedDiscrepancy): RecoveryProposal {
  let action = 'Initiate mandatory human investigation; do not modify inventory automatically.';
  let impact = 'Zero automated stock change; advisory proposal only.';
  let requiredAuth: readonly PermissionCode[] = [INVENTORY_PERMISSIONS.READ, CUSTODY_PERMISSIONS.READ];
  let requiredEvidence: readonly string[] = ['signed_investigation_note'];

  switch (d.classification) {
    case 'missing_evidence':
      action = 'Obtain and verify missing authoritative dispatch, receiving, or custody evidence.';
      requiredEvidence = ['authoritative_source_document', 'operator_attestation'];
      break;
    case 'duplicate_evidence':
      action = 'Quarantine duplicate references and retain a single canonical evidence record without deleting audit history.';
      requiredEvidence = ['canonical_operation_id_audit', 'duplicate_resolution_approval'];
      requiredAuth = [CUSTODY_PERMISSIONS.READ, TRANSFER_PERMISSIONS.APPROVE];
      break;
    case 'quantity_mismatch':
      action = 'Prepare a non-executable compensating-movement proposal matching the verified delta after physical recount.';
      impact = d.deltaQty ? `Proposed compensating delta: ${d.deltaQty} scaled units.` : 'Delta requires recount.';
      requiredAuth = [TRANSFER_PERMISSIONS.APPROVE, INVENTORY_PERMISSIONS.WRITE];
      requiredEvidence = ['signed_physical_recount', 'supervisor_variance_approval'];
      break;
    case 'stale_operation':
      action = 'Reject stale operation against old snapshot revision and re-run advisory planning on current state.';
      requiredEvidence = ['latest_authoritative_snapshot_revision'];
      break;
    case 'conflicting_custody':
      action = 'Freeze transfer/vehicle progression pending custody handover verification across conflicting claims.';
      requiredAuth = [CUSTODY_PERMISSIONS.HANDOVER, TRANSFER_PERMISSIONS.APPROVE];
      requiredEvidence = ['signed_handover_receipt', 'custodian_reconciliation'];
      break;
    case 'invalid_reference':
      action = 'Correct malformed or cross-tenant/unauthorized reference in upstream request payload.';
      requiredEvidence = ['validated_reference_mapping'];
      break;
    case 'pending_inspection':
      action = 'Complete authorized human QA inspection; keep quantities in non-sellable bucket until decided.';
      requiredAuth = [CUSTODY_PERMISSIONS.INSPECT];
      requiredEvidence = ['signed_inspection_report'];
      break;
    case 'unresolved_ownership':
      action = 'Verify tenant, warehouse, and vehicle ownership records with operations leadership.';
      requiredEvidence = ['authoritative_ownership_registry_record'];
      break;
    case 'unrecoverable_human_investigation':
      action = 'Escalate to operations owner for manual audit and policy determination.';
      requiredEvidence = ['executive_audit_signoff'];
      break;
  }

  return Object.freeze({
    proposalId: `prop-${canonicalHash({ ref: d.discrepancyId, cls: d.classification }).slice(0, 16)}`,
    discrepancyRef: d.discrepancyId,
    classification: d.classification,
    originalEvidenceRefs: d.evidenceRefs,
    detectedInconsistency: d.message,
    proposedCorrectiveAction: action,
    expectedImpact: impact,
    requiredAuthorization: Object.freeze(requiredAuth),
    requiredAdditionalEvidence: Object.freeze(requiredEvidence),
    humanReviewMandatory: true,
    postingInfrastructureUnavailable: true,
    executable: false,
    autoCorrected: false,
    deletesAuditHistory: false,
    reversesStockAutomatically: false,
    compensatingMovementTraceRef: `comp-trace-${canonicalHash(d.discrepancyId).slice(0, 16)}`,
    blockedReason: InventoryErrorCode.WarehousePostingDisabled,
  });
}

// ---------------------------------------------------------------------------
// Primary Pure Unified Reconciliation Composer (P3.7.12)
// ---------------------------------------------------------------------------

export function reconcileDistributionOperations(
  rawInput: unknown,
): DistributionReconciliationReport {
  const discrepancies: UnifiedDiscrepancy[] = [];
  const observedEvidence: string[] = [];
  const expectedState: string[] = [];
  const derivedState: string[] = [];
  const unverifiedAssumptions: string[] = [
    'In-memory caller-supplied evidence (no live PostgreSQL or durable audit log wired).',
    'WAREHOUSE_POSTING_DISABLED, Production Blocker A, Production Blocker B, HIGH-01, and MW-GAP-10 remain active.',
  ];

  const emptyTotalsByBucket: Record<string, string> = {};
  for (const k of DISPOSITION_BUCKET_KEYS) emptyTotalsByBucket[k] = '0';

  if (!isPlainObject(rawInput)) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'security',
        classification: 'invalid_reference',
        severity: 'critical',
        code: 'MALFORMED_REQUEST',
        message: 'Reconciliation request must be a plain object.',
        evidenceRefs: [],
        expectedQty: null,
        observedQty: null,
        deltaQty: null,
        sourceAuthority: 'P3.7.12',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: null,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: null,
      timeWindow: null,
    });
  }

  const req = rawInput as unknown as DistributionReconciliationRequest;

  // 0. Detect bypass / mutation flags inside nested input
  const bypassFlags: string[] = [];
  scanForBypassFlags(rawInput, bypassFlags);
  if (bypassFlags.length > 0) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'security',
        classification: 'invalid_reference',
        severity: 'critical',
        code: 'BLOCKED_BYPASS_ATTEMPT',
        message: `Forbidden bypass/posting flag(s) rejected: ${[...new Set(bypassFlags)].sort().join(', ')}.`,
        evidenceRefs: [...new Set(bypassFlags)].sort(),
        expectedQty: null,
        observedQty: null,
        deltaQty: null,
        sourceAuthority: 'P3.7.12 / WAREHOUSE_POSTING_DISABLED',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: null,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: req.kpiInputs ?? null,
      timeWindow: req.timeWindow ?? null,
    });
  }

  // 1. Validate QUANTITY_SCALE explicitly
  if (req.quantityScale !== undefined && req.quantityScale !== QUANTITY_SCALE) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'conservation',
        classification: 'quantity_mismatch',
        severity: 'critical',
        code: 'INVALID_QUANTITY_SCALE',
        message: `Expected QUANTITY_SCALE=${QUANTITY_SCALE}, received ${String(req.quantityScale)}.`,
        evidenceRefs: ['QUANTITY_SCALE'],
        expectedQty: String(QUANTITY_SCALE),
        observedQty: String(req.quantityScale),
        deltaQty: null,
        sourceAuthority: 'src/shared/constants.ts',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: req.security?.targetTenantId ?? null,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: req.kpiInputs ?? null,
      timeWindow: req.timeWindow ?? null,
    });
  }

  // 2. Fail-closed security, tenant isolation, AI guard, MW-GAP-10 warehouse & vehicle access
  const sec = req.security;
  if (!sec || !isPlainObject(sec) || !sec.principal || !sec.tenantContext || !sec.targetTenantId) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'security',
        classification: 'unresolved_ownership',
        severity: 'critical',
        code: 'MISSING_SECURITY_CONTEXT',
        message: 'Trusted security context (principal, tenantContext, targetTenantId) is required.',
        evidenceRefs: [],
        expectedQty: null,
        observedQty: null,
        deltaQty: null,
        sourceAuthority: 'P3.7.10 / P3.7.3-F',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: null,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: null,
      timeWindow: req.timeWindow ?? null,
    });
  }

  if (sec.principal.actorKind === ActorKind.AiAgent && sec.isApprovalOrMutationAttempt === true) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'security',
        classification: 'invalid_reference',
        severity: 'critical',
        code: 'AI_MUTATION_DENIED',
        message: 'AI actors may prepare advisory reconciliation analysis only and cannot approve or execute recovery actions.',
        evidenceRefs: [sec.principal.actorId],
        expectedQty: null,
        observedQty: null,
        deltaQty: null,
        sourceAuthority: 'src/shared/security.ts',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: sec.targetTenantId,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: null,
      timeWindow: req.timeWindow ?? null,
    });
  }

  const rbac = evaluateGovernanceGuard({
    principal: sec.principal,
    targetTenantId: sec.targetTenantId,
    requiredPermission: CUSTODY_PERMISSIONS.READ,
    isStateMutating: sec.isApprovalOrMutationAttempt === true,
  });
  const scope = evaluateP373TenantAndAccessScope({
    principal: sec.principal,
    tenantContext: sec.tenantContext,
    targetTenantId: sec.targetTenantId,
    requiredPermission: CUSTODY_PERMISSIONS.READ,
    isStateMutating: sec.isApprovalOrMutationAttempt === true,
    warehouseAccessGrant: sec.warehouseAccessGrant,
    allowLegacyUnassignedAccess: false,
  });

  if (!rbac.allowed || !scope.allowed) {
    discrepancies.push(
      makeDiscrepancy({
        domain: 'security',
        classification: 'unresolved_ownership',
        severity: 'critical',
        code: !rbac.allowed ? 'RBAC_OR_TENANT_DENIED' : 'WAREHOUSE_SCOPE_DENIED',
        message: !rbac.allowed ? rbac.reason : scope.issues.map((i) => i.message).join(' | '),
        evidenceRefs: [sec.targetTenantId, ...sec.requiredWarehouseIds],
        expectedQty: null,
        observedQty: null,
        deltaQty: null,
        sourceAuthority: 'P3.7.3-F / MW-GAP-10',
      }),
    );
    return finalizeReport({
      status: 'blocked_security_or_invalid_input',
      tenantId: sec.targetTenantId,
      quantityScaleVerified: QUANTITY_SCALE,
      observedEvidence,
      expectedState,
      derivedState,
      unverifiedAssumptions,
      checkedSnapshots: 0,
      conservationVerified: false,
      totalsByBucket: emptyTotalsByBucket,
      totalsByBatchKey: {},
      offlineRevalidation: null,
      discrepancies,
      kpiInputs: null,
      timeWindow: req.timeWindow ?? null,
    });
  }

  const allowedWhSet = new Set(scope.authorizedWarehouseIds.map(String));
  for (const whId of sec.requiredWarehouseIds) {
    if (!allowedWhSet.has(whId)) {
      discrepancies.push(
        makeDiscrepancy({
          domain: 'security',
          classification: 'unresolved_ownership',
          severity: 'critical',
          code: 'UNAUTHORIZED_WAREHOUSE_REF',
          message: `Warehouse "${whId}" is outside authorized server-verified scope.`,
          evidenceRefs: [whId],
          expectedQty: null,
          observedQty: null,
          deltaQty: null,
          sourceAuthority: 'MW-GAP-10',
        }),
      );
      return finalizeReport({
        status: 'blocked_security_or_invalid_input',
        tenantId: sec.targetTenantId,
        quantityScaleVerified: QUANTITY_SCALE,
        observedEvidence,
        expectedState,
        derivedState,
        unverifiedAssumptions,
        checkedSnapshots: 0,
        conservationVerified: false,
        totalsByBucket: emptyTotalsByBucket,
        totalsByBatchKey: {},
        offlineRevalidation: null,
        discrepancies,
        kpiInputs: null,
        timeWindow: req.timeWindow ?? null,
      });
    }
  }

  const authorizedVehicles =
    sec.authorizedVehicleRefIds !== undefined ? new Set(sec.authorizedVehicleRefIds) : null;

  const tenantId = sec.targetTenantId;
  let domainsRequested = 0;
  let domainsVerified = 0;

  // 3. 7-Bucket Conservation Verification (reusing P3.7.2-B `validateBatchConservationAcrossSnapshots`)
  let checkedSnapshots = 0;
  let conservationVerified = true;
  const bucketSums: Record<string, ScaledQuantity> = {};
  for (const k of DISPOSITION_BUCKET_KEYS) bucketSums[k] = asScaledQuantity(0n);
  let totalsByBatchKey: Readonly<Record<string, string>> = {};

  if (req.snapshots !== undefined) {
    domainsRequested++;
    observedEvidence.push(`snapshots:${req.snapshots.length}`);
    expectedState.push('dispatchedQty === sum(7 mutually exclusive disposition buckets)');

    for (const snap of req.snapshots) {
      if (snap.tenantId !== tenantId) {
        discrepancies.push(
          makeDiscrepancy({
            domain: 'security',
            classification: 'unresolved_ownership',
            severity: 'critical',
            code: 'CROSS_TENANT_SNAPSHOT',
            message: `Snapshot for transfer "${snap.transferId}" belongs to tenant "${snap.tenantId}", expected "${tenantId}".`,
            evidenceRefs: [snap.transferId, snap.manifestId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.2-B / P3.7.3-F',
          }),
        );
      }
    }

    const consRes = validateBatchConservationAcrossSnapshots(req.snapshots);
    if (!consRes.valid) {
      conservationVerified = false;
      const cls: RecoveryClassification =
        consRes.code === 'CUSTODY_DOUBLE_COUNTING_DETECTED'
          ? 'duplicate_evidence'
          : consRes.code === 'CUSTODY_CONSERVATION_VIOLATION'
            ? 'quantity_mismatch'
            : 'invalid_reference';
      discrepancies.push(
        makeDiscrepancy({
          domain: 'conservation',
          classification: cls,
          severity: 'critical',
          code: consRes.code,
          message: consRes.message,
          evidenceRefs: req.snapshots.map((s) => s.manifestId),
          expectedQty: null,
          observedQty: null,
          deltaQty: null,
          sourceAuthority: 'P3.7.2-B validateBatchConservationAcrossSnapshots',
        }),
      );
    } else {
      checkedSnapshots = consRes.value.allocationCount;
      totalsByBatchKey = consRes.value.totalsByBatchKey;
      domainsVerified++;
      derivedState.push(`conservation_verified:${checkedSnapshots}`);
      for (const snap of req.snapshots) {
        for (const bk of DISPOSITION_BUCKET_KEYS) {
          const parsed = parseInventoryScaledQuantity(snap.buckets[bk], { allowNegative: false });
          if (parsed.valid) {
            bucketSums[bk] = addQuantity(bucketSums[bk], parsed.value);
            if (bk === 'received_pending_inspection' && parsed.value > 0n) {
              discrepancies.push(
                makeDiscrepancy({
                  domain: 'receiving',
                  classification: 'pending_inspection',
                  severity: 'warning',
                  code: 'PENDING_INSPECTION_NON_SELLABLE',
                  message: `Snapshot "${snap.manifestId}" holds ${serializeScaledQuantity(parsed.value)} scaled units pending inspection (non-sellable).`,
                  evidenceRefs: [snap.transferId, snap.manifestId],
                  expectedQty: null,
                  observedQty: serializeScaledQuantity(parsed.value),
                  deltaQty: null,
                  sourceAuthority: 'P3.7.2-B / NON_SELLABLE_DISPOSITION_BUCKETS',
                }),
              );
            }
          }
        }
      }
      // Explicitly record quarantine/non-sellable exclusion in derived state
      let nonSellableSum = asScaledQuantity(0n);
      for (const nsk of NON_SELLABLE_DISPOSITION_BUCKETS) {
        nonSellableSum = addQuantity(nonSellableSum, bucketSums[nsk]);
      }
      derivedState.push(`non_sellable_excluded_qty:${serializeScaledQuantity(nonSellableSum)}`);
    }
  }

  // 4. Transfer & In-Transit Reconciliation (delegating strictly to P3.7.6)
  if (req.transferReconciliation) {
    domainsRequested++;
    observedEvidence.push(`transfer:${req.transferReconciliation.transfer.identity.transferId}`);
    if (req.transferReconciliation.transfer.identity.tenantId !== tenantId) {
      discrepancies.push(
        makeDiscrepancy({
          domain: 'security',
          classification: 'unresolved_ownership',
          severity: 'critical',
          code: 'CROSS_TENANT_TRANSFER',
          message: 'Transfer aggregate tenantId does not match verified tenant context.',
          evidenceRefs: [req.transferReconciliation.transfer.identity.transferId],
          expectedQty: null,
          observedQty: null,
          deltaQty: null,
          sourceAuthority: 'P3.7.6 / P3.7.3-F',
        }),
      );
    } else {
      const trReport = reconcileTransferExecutionAndCustody(req.transferReconciliation);
      if (trReport.status === 'consistent_non_posting' && trReport.conservationVerified) {
        domainsVerified++;
      } else {
        conservationVerified = conservationVerified && trReport.conservationVerified;
        for (const issue of trReport.issues) {
          const cls: RecoveryClassification =
            issue.code.includes('DUPLICATE')
              ? 'duplicate_evidence'
              : issue.code.includes('MISSING')
                ? 'missing_evidence'
                : issue.code.includes('EXCLUSIVE') || issue.code.includes('CUSTODY')
                  ? 'conflicting_custody'
                  : 'quantity_mismatch';
          discrepancies.push(
            makeDiscrepancy({
              domain: 'transfer',
              classification: cls,
              severity: issue.severity === 'blocking' ? 'critical' : 'warning',
              code: issue.code,
              message: issue.message,
              evidenceRefs: [trReport.transferId],
              expectedQty: null,
              observedQty: null,
              deltaQty: null,
              sourceAuthority: 'P3.7.6 reconcileTransferExecutionAndCustody',
            }),
          );
        }
      }
    }
  }

  // 5. Receiving & Inspection Reconciliation (delegating strictly to P3.7.7)
  if (req.receivingReconciliation) {
    domainsRequested++;
    observedEvidence.push(`receiving:${req.receivingReconciliation.transfer.identity.transferId}`);
    if (req.receivingReconciliation.transfer.identity.tenantId !== tenantId) {
      discrepancies.push(
        makeDiscrepancy({
          domain: 'security',
          classification: 'unresolved_ownership',
          severity: 'critical',
          code: 'CROSS_TENANT_RECEIVING',
          message: 'Receiving transfer tenantId does not match verified tenant context.',
          evidenceRefs: [req.receivingReconciliation.transfer.identity.transferId],
          expectedQty: null,
          observedQty: null,
          deltaQty: null,
          sourceAuthority: 'P3.7.7 / P3.7.3-F',
        }),
      );
    } else {
      const rcvReport = reconcileReceivingAndExceptions(req.receivingReconciliation);
      if (rcvReport.status === 'consistent_non_posting' && rcvReport.conservationVerified) {
        domainsVerified++;
      } else {
        for (const issue of rcvReport.issues) {
          const cls: RecoveryClassification =
            issue.code.includes('INSPECTION')
              ? 'pending_inspection'
              : issue.code.includes('DUPLICATE')
                ? 'duplicate_evidence'
                : issue.code.includes('MISSING')
                  ? 'missing_evidence'
                  : 'quantity_mismatch';
          discrepancies.push(
            makeDiscrepancy({
              domain: 'receiving',
              classification: cls,
              severity: issue.severity === 'blocking' ? 'critical' : 'warning',
              code: issue.code,
              message: issue.message,
              evidenceRefs: [rcvReport.transferId],
              expectedQty: rcvReport.totals.dispatchedQty,
              observedQty: rcvReport.totals.receivedAccountedQty,
              deltaQty: rcvReport.totals.shortageQty,
              sourceAuthority: 'P3.7.7 reconcileReceivingAndExceptions',
            }),
          );
        }
      }
    }
  }

  // 6. Vehicle Stock Lifecycle Reconciliation (delegating strictly to P3.7.9)
  if (req.vehicleConservationItems && req.vehicleConservationItems.length > 0) {
    domainsRequested++;
    observedEvidence.push(`vehicle_items:${req.vehicleConservationItems.length}`);
    const vehReport = reconcileVehicleStockLifecycle(req.vehicleConservationItems);
    if (vehReport.allConserved && vehReport.ok) {
      domainsVerified++;
    } else {
      conservationVerified = false;
      for (const diag of vehReport.diagnostics) {
        const cls: RecoveryClassification =
          diag.code.includes('DUPLICATE')
            ? 'duplicate_evidence'
            : diag.code.includes('QUANTITY')
              ? 'quantity_mismatch'
              : 'conflicting_custody';
        discrepancies.push(
          makeDiscrepancy({
            domain: 'vehicle',
            classification: cls,
            severity: diag.severity === 'critical' ? 'critical' : 'warning',
            code: diag.code,
            message: diag.explanation,
            evidenceRefs: [diag.productId ?? '', diag.batchId ?? ''].filter(Boolean),
            expectedQty: diag.expectedQty ?? null,
            observedQty: diag.observedQty ?? null,
            deltaQty: diag.differenceQty ?? null,
            sourceAuthority: 'P3.7.9 reconcileVehicleStockLifecycle',
          }),
        );
      }
    }
  }

  // 7. Duplicate Handover & Vehicle Access Checks
  if (req.handovers && req.handovers.length > 0) {
    domainsRequested++;
    const seenHandovers = new Set<string>();
    let handoverClean = true;
    for (const ho of req.handovers) {
      if (ho.tenantId !== tenantId) {
        handoverClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'handover',
            classification: 'unresolved_ownership',
            severity: 'critical',
            code: 'CROSS_TENANT_HANDOVER',
            message: `Handover "${ho.handoverId}" belongs to tenant "${ho.tenantId}", expected "${tenantId}".`,
            evidenceRefs: [ho.handoverId, ho.vehicleRefId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12 / P3.7.3-F',
          }),
        );
      }
      if (authorizedVehicles && !authorizedVehicles.has(ho.vehicleRefId)) {
        handoverClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'security',
            classification: 'unresolved_ownership',
            severity: 'critical',
            code: 'UNAUTHORIZED_VEHICLE_REF',
            message: `Vehicle "${ho.vehicleRefId}" is outside authorized vehicle scope.`,
            evidenceRefs: [ho.handoverId, ho.vehicleRefId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12 / P3.7.10',
          }),
        );
      }
      if (seenHandovers.has(ho.handoverId)) {
        handoverClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'handover',
            classification: 'duplicate_evidence',
            severity: 'critical',
            code: 'DUPLICATE_HANDOVER_ID',
            message: `Duplicate handoverId "${ho.handoverId}" detected.`,
            evidenceRefs: [ho.handoverId, ho.vehicleRefId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12',
          }),
        );
      }
      seenHandovers.add(ho.handoverId);
    }
    if (handoverClean) domainsVerified++;
  }

  // 8. Customer Returns Discrepancy & Missing Disposition Check
  if (req.customerReturns && req.customerReturns.length > 0) {
    domainsRequested++;
    let returnsClean = true;
    for (const ret of req.customerReturns) {
      if (ret.tenantId !== tenantId) {
        returnsClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'returns',
            classification: 'unresolved_ownership',
            severity: 'critical',
            code: 'CROSS_TENANT_RETURN',
            message: `Return "${ret.returnId}" belongs to tenant "${ret.tenantId}".`,
            evidenceRefs: [ret.returnId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12 / P3.7.3-F',
          }),
        );
        continue;
      }
      const del = parseInventoryScaledQuantity(ret.deliveredQty, { allowNegative: false });
      const rq = parseInventoryScaledQuantity(ret.returnedQty, { allowNegative: false });
      if (!del.valid || !rq.valid) {
        returnsClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'returns',
            classification: 'invalid_reference',
            severity: 'critical',
            code: 'INVALID_RETURN_QUANTITY',
            message: `Return "${ret.returnId}" contains invalid scaled quantity.`,
            evidenceRefs: [ret.returnId, ret.productId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12 / QUANTITY_SCALE',
          }),
        );
      } else if (rq.value > del.value) {
        returnsClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'returns',
            classification: 'quantity_mismatch',
            severity: 'critical',
            code: 'RETURN_EXCEEDS_DELIVERED',
            message: `Return "${ret.returnId}" quantity (${serializeScaledQuantity(rq.value)}) exceeds delivered quantity (${serializeScaledQuantity(del.value)}).`,
            evidenceRefs: [ret.returnId, ret.productId],
            expectedQty: serializeScaledQuantity(del.value),
            observedQty: serializeScaledQuantity(rq.value),
            deltaQty: serializeScaledQuantity(subtractQuantity(rq.value, del.value)),
            sourceAuthority: 'P3.7.12 / P3.7.9',
          }),
        );
      }
      if (!ret.disposition || ret.disposition.trim().length === 0) {
        returnsClean = false;
        discrepancies.push(
          makeDiscrepancy({
            domain: 'returns',
            classification: 'missing_evidence',
            severity: 'warning',
            code: 'MISSING_RETURN_DISPOSITION',
            message: `Return "${ret.returnId}" is missing required disposition classification.`,
            evidenceRefs: [ret.returnId],
            expectedQty: null,
            observedQty: null,
            deltaQty: null,
            sourceAuthority: 'P3.7.12 / P3.7.9',
          }),
        );
      }
    }
    if (returnsClean) domainsVerified++;
  }

  // 9. Offline Revalidation (reusing P3.7.9)
  let offlineResult: P3712OfflineEvaluationResult | null = null;
  if (req.offlineOperation) {
    domainsRequested++;
    offlineResult = evaluateOfflineRevalidationForReconciliation(req.offlineOperation);
    if (offlineResult.outcome === 'valid_for_further_review') {
      domainsVerified++;
    } else {
      const cls: RecoveryClassification =
        offlineResult.outcome === 'stale'
          ? 'stale_operation'
          : offlineResult.outcome === 'duplicate'
            ? 'duplicate_evidence'
            : offlineResult.outcome === 'conflicting'
              ? 'conflicting_custody'
              : offlineResult.outcome === 'unauthorized'
                ? 'unresolved_ownership'
                : 'missing_evidence';
      discrepancies.push(
        makeDiscrepancy({
          domain: 'offline',
          classification: cls,
          severity: 'warning',
          code: `OFFLINE_${offlineResult.outcome.toUpperCase()}`,
          message: offlineResult.message,
          evidenceRefs: offlineResult.evidenceRefs,
          expectedQty: null,
          observedQty: null,
          deltaQty: null,
          sourceAuthority: 'P3.7.9 revalidateOfflineVehicleOperation',
        }),
      );
    }
  }

  // 10. Optional P3.7.3-G Diagnostics Delegation
  if (req.p373DiagnosticInput) {
    domainsRequested++;
    const p373 = reconcileP373DomainState(req.p373DiagnosticInput);
    if (p373.status === 'reconciled' && p373.conservation.conservationVerified) {
      domainsVerified++;
    } else {
      for (const d of p373.discrepancies) {
        discrepancies.push(
          makeDiscrepancy({
            domain: 'p373_diagnostics',
            classification: d.category === 'duplication' ? 'duplicate_evidence' : d.category === 'conservation' ? 'quantity_mismatch' : 'invalid_reference',
            severity: d.severity,
            code: d.code,
            message: d.message,
            evidenceRefs: [d.evidence.positionKey ?? '', d.evidence.transferId ?? ''].filter(Boolean),
            expectedQty: d.evidence.expectedQty,
            observedQty: d.evidence.actualQty,
            deltaQty: d.evidence.deltaQty,
            sourceAuthority: 'P3.7.3-G reconcileP373DomainState',
          }),
        );
      }
    }
  }

  const serializedBuckets: Record<string, string> = {};
  for (const k of DISPOSITION_BUCKET_KEYS) {
    serializedBuckets[k] = serializeScaledQuantity(bucketSums[k]);
  }

  const mergedKpiInputs: KpiVerificationInputs = {
    ...(req.kpiInputs ?? { timeWindow: req.timeWindow ?? null, evidenceIsFresh: true }),
    timeWindow: req.kpiInputs?.timeWindow ?? req.timeWindow ?? null,
    evidenceIsFresh: req.kpiInputs?.evidenceIsFresh ?? true,
    unresolvedExceptionCount: discrepancies.filter((d) => d.severity === 'critical' || d.severity === 'error').length,
    reconciledDomainCount: domainsRequested > 0 ? domainsVerified : null,
    totalDomainCount: domainsRequested > 0 ? domainsRequested : null,
  };

  return finalizeReport({
    status: discrepancies.some((d) => d.severity === 'critical' || d.severity === 'error')
      ? 'discrepancies_detected'
      : 'reconciled_advisory',
    tenantId,
    quantityScaleVerified: QUANTITY_SCALE,
    observedEvidence,
    expectedState,
    derivedState,
    unverifiedAssumptions,
    checkedSnapshots,
    conservationVerified,
    totalsByBucket: serializedBuckets,
    totalsByBatchKey,
    offlineRevalidation: offlineResult,
    discrepancies,
    kpiInputs: mergedKpiInputs,
    timeWindow: req.timeWindow ?? null,
  });
}

function finalizeReport(params: {
  readonly status: DistributionReconciliationReport['status'];
  readonly tenantId: TenantId | null;
  readonly quantityScaleVerified: number;
  readonly observedEvidence: readonly string[];
  readonly expectedState: readonly string[];
  readonly derivedState: readonly string[];
  readonly unverifiedAssumptions: readonly string[];
  readonly checkedSnapshots: number;
  readonly conservationVerified: boolean;
  readonly totalsByBucket: Readonly<Record<string, string>>;
  readonly totalsByBatchKey: Readonly<Record<string, string>>;
  readonly offlineRevalidation: P3712OfflineEvaluationResult | null;
  readonly discrepancies: readonly UnifiedDiscrepancy[];
  readonly kpiInputs: KpiVerificationInputs | null;
  readonly timeWindow: string | null;
}): DistributionReconciliationReport {
  // Deterministic dedupe + stable sort
  const byId = new Map<string, UnifiedDiscrepancy>();
  for (const d of params.discrepancies) {
    byId.set(d.discrepancyId, d);
  }
  const sevRank: Record<ReconciliationSeverity, number> = {
    critical: 0,
    error: 1,
    warning: 2,
    info: 3,
  };
  const sortedDiscrepancies = [...byId.values()].sort((a, b) => {
    const s = sevRank[a.severity] - sevRank[b.severity];
    if (s !== 0) return s;
    return a.discrepancyId < b.discrepancyId ? -1 : a.discrepancyId > b.discrepancyId ? 1 : 0;
  });

  const recoveryProposals = sortedDiscrepancies.map(buildRecoveryProposal);
  const kpis = verifyOperationalKpis(params.kpiInputs);

  const body = {
    ...NON_CLAIMS,
    ok: params.status === 'reconciled_advisory',
    status: params.status,
    tenantId: params.tenantId,
    quantityScaleVerified: params.quantityScaleVerified,
    observedEvidence: [...new Set(params.observedEvidence)].sort(),
    expectedState: [...new Set(params.expectedState)].sort(),
    derivedState: [...new Set(params.derivedState)].sort(),
    unverifiedAssumptions: [...new Set(params.unverifiedAssumptions)].sort(),
    conservationSummary: {
      checkedSnapshots: params.checkedSnapshots,
      conservationVerified: params.conservationVerified,
      nonSellableExcludedFromAvailable: true as const,
      totalsByBucket: params.totalsByBucket,
      totalsByBatchKey: params.totalsByBatchKey,
    },
    offlineRevalidation: params.offlineRevalidation,
    unresolvedDiscrepancies: sortedDiscrepancies,
    recoveryProposals,
    kpis,
    openBlockers: P3712_OPEN_BLOCKERS,
  };

  const reportFingerprint = canonicalHash(body);
  return deepFreeze({
    ...body,
    reportFingerprint,
  });
}
