/**
 * P3.7.6 — Non-Mutating Transfer Execution & In-Transit Custody Coordinator.
 *
 * ARCHITECTURAL BOUNDARIES (STRICT):
 * - Composes existing canonical authorities WITHOUT duplicating them:
 *   - P3.7.2-A (`transferContracts.ts`): sole transfer lifecycle state machine
 *   - P3.7.2-B (`custodyContracts.ts`): sole custody transition, disposition,
 *     exclusive-claim, and transfer-to-custody consistency authority
 *   - P3.7.3-A (`locationContracts.ts`): canonical location node mapping
 *   - P3.7.3-F (`securityTenantIsolationContracts.ts`): tenant isolation,
 *     RBAC, AI-mutation denial, and fail-closed `MW-GAP-10` warehouse access
 *   - P3.7.3-G (`reconciliationDiagnosticContracts.ts`): optional passthrough
 *     cross-location reconciliation diagnostics (no competing engine)
 *   - P3.7.4-C (`transferQuantityPlanning.ts`): advisory plan contract checks
 *   - P3.4 (`batchInventory.ts`): `deriveExpiryClassification` authority
 *   - Foundation (`quantity.ts`, `inventory.ts`, `security.ts`): exact BigInt
 *     scaled arithmetic (`QUANTITY_SCALE = 1000`) & governance constants
 * - ZERO second ledger, ZERO second state machine, ZERO second FEFO engine,
 *   ZERO second availability engine, ZERO second reconciliation engine, and
 *   ZERO GPS / routing / fleet optimization (IDN scope).
 * - Production blockers from P3.7.5 remain strictly OPEN and ENFORCED:
 *   - Blocker A: no shared PostgreSQL ACID transaction infrastructure
 *   - Blocker B: no durable persisted idempotency backing
 *   - HIGH-01: direct-issue reservation policy unresolved
 *   - `WAREHOUSE_POSTING_DISABLED` remains active and untouched
 *   - `MW-GAP-10`: warehouse access grant defaults strictly fail-closed
 * - Every result explicitly reports `isInventoryPosted: false`,
 *   `isPersisted: false`, `durableIdempotencyEnforced: false`,
 *   `atomicityGuaranteed: false`, `isProductionSafe: false`,
 *   `warehousePostingEnabled: false`, and
 *   `sellableAvailabilityEstablished: false`.
 */

import {
  BatchLifecycleStatus,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from '../../../../src/shared/batchInventory.ts';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  buildCustodyAllocationKey,
  buildDispatchedPositionKey,
  CUSTODY_EVENT_TYPES,
  CUSTODY_PERMISSIONS,
  CustodyErrorCode,
  DISPOSITION_BUCKET_KEYS,
  validateCustodyTransition,
  validateNoExclusiveCustodyConflict,
  validateTransferCustodyConsistency,
  type AllocationDispositionSnapshot,
  type CustodyChainSnapshot,
  type CustodyEventType,
  type CustodyRecordId,
  type CustodyStage,
  type ExclusiveCustodyClaim,
  type ProposedCustodyTransitionInput,
  type ReceivingDiscrepancyType,
} from '../../../../src/shared/custodyContracts.ts';
import {
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import {
  asLocationId,
  fromCustodyPhysicalLocation,
  type LocationHierarchyNode,
} from '../../../../src/shared/locationContracts.ts';
import {
  PlanningOutcome,
  type TransferPlanId,
} from '../../../../src/shared/planningContracts.ts';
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
  type P373ReconciliationDiagnosticReport,
} from '../../../../src/shared/reconciliationDiagnosticContracts.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from '../../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import {
  isPreDispatchTransferStatus,
  TRANSFER_PERMISSIONS,
  transitionTransferState,
  type DispatchManifestId,
  type TransferAggregate,
  type TransferCommand,
  type TransferCommandId,
  type TransferCommandType,
  type TransferEventType,
  type TransferId,
  type TransferLifecycleStatus,
  type TransferLineId,
  type TransferPriority,
  type TransferReceiptId,
  type TransferTrackingMode,
  type TransferTransitionMetadata,
} from '../../../../src/shared/transferContracts.ts';
import type { TransferQuantityPlanResult } from '../../../../src/shared/transferQuantityPlanning.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Strict Non-Claims & Typed Error Codes
// ---------------------------------------------------------------------------

export interface TransferExecutionNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly ledgerPostingExecuted: false;
  readonly warehousePostingEnabled: false;
  readonly warehousePostingBlockedReason: InventoryErrorCode.WarehousePostingDisabled;
  readonly durableIdempotencyEnforced: false;
  readonly atomicityGuaranteed: false;
  readonly isProductionSafe: false;
  readonly sellableAvailabilityEstablished: false;
  readonly hasPersistedReservation: false;
}

export const TRANSFER_EXECUTION_NON_CLAIMS: TransferExecutionNonClaims = Object.freeze({
  isPersisted: false,
  isInventoryPosted: false,
  ledgerPostingExecuted: false,
  warehousePostingEnabled: false,
  warehousePostingBlockedReason: InventoryErrorCode.WarehousePostingDisabled,
  durableIdempotencyEnforced: false,
  atomicityGuaranteed: false,
  isProductionSafe: false,
  sellableAvailabilityEstablished: false,
  hasPersistedReservation: false,
});

export const OPEN_TRANSFER_EXECUTION_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRES_ACID_TX',
  'PRODUCTION_BLOCKER_B_NO_DURABLE_IDEMPOTENCY_STORE',
  'HIGH_01_DIRECT_ISSUE_RESERVATION_POLICY_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_DURABLE_WAREHOUSE_RBAC_ALLOWLIST',
] as const);

export enum TransferExecutionErrorCode {
  MalformedInput = 'TRF_EXEC_MALFORMED_INPUT',
  Unauthorized = 'TRF_EXEC_UNAUTHORIZED',
  WarehouseAccessDenied = 'TRF_EXEC_WAREHOUSE_ACCESS_DENIED',
  TenantMismatch = 'TRF_EXEC_TENANT_MISMATCH',
  WarehouseMismatch = 'TRF_EXEC_WAREHOUSE_MISMATCH',
  DuplicateCommand = 'TRF_EXEC_DUPLICATE_COMMAND',
  DuplicateManifest = 'TRF_EXEC_DUPLICATE_MANIFEST',
  DuplicateReceipt = 'TRF_EXEC_DUPLICATE_RECEIPT',
  DuplicateTransfer = 'TRF_EXEC_DUPLICATE_TRANSFER',
  DuplicateCustodyRecord = 'TRF_EXEC_DUPLICATE_CUSTODY_RECORD',
  PlanNotReady = 'TRF_EXEC_PLAN_NOT_READY',
  StalePlan = 'TRF_EXEC_STALE_PLAN',
  PlanMismatch = 'TRF_EXEC_PLAN_MISMATCH',
  PlanQuantityExceeded = 'TRF_EXEC_PLAN_QUANTITY_EXCEEDED',
  AvailabilityUnavailable = 'TRF_EXEC_AVAILABILITY_UNAVAILABLE',
  AvailabilityStale = 'TRF_EXEC_AVAILABILITY_STALE',
  InsufficientAvailableStock = 'TRF_EXEC_INSUFFICIENT_AVAILABLE_STOCK',
  OverReserved = 'TRF_EXEC_SOURCE_OVER_RESERVED',
  BatchIdentityMismatch = 'TRF_EXEC_BATCH_IDENTITY_MISMATCH',
  BatchIneligible = 'TRF_EXEC_BATCH_INELIGIBLE',
  BatchExpired = 'TRF_EXEC_BATCH_EXPIRED',
  ExpiryPolicyMissing = 'TRF_EXEC_EXPIRY_POLICY_MISSING',
  FefoOrderViolation = 'TRF_EXEC_FEFO_ORDER_VIOLATION',
  ConservationViolation = 'TRF_EXEC_CONSERVATION_VIOLATION',
  ExclusiveCustodyConflict = 'TRF_EXEC_EXCLUSIVE_CUSTODY_CONFLICT',
  VehicleTenantMismatch = 'TRF_EXEC_VEHICLE_TENANT_MISMATCH',
  TransferStateTransitionRejected = 'TRF_EXEC_STATE_TRANSITION_REJECTED',
  CustodyTransitionRejected = 'TRF_EXEC_CUSTODY_TRANSITION_REJECTED',
  PostDispatchMutationBlocked = 'TRF_EXEC_POST_DISPATCH_MUTATION_BLOCKED',
  DiscrepancyDetected = 'TRF_EXEC_DISCREPANCY_DETECTED',
  DoublePresenceDetected = 'TRF_EXEC_DOUBLE_PRESENCE_DETECTED',
}

export interface TransferExecutionIssue {
  readonly code: TransferExecutionErrorCode | CustodyErrorCode | string;
  readonly severity: 'blocking' | 'warning';
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now, Zero Math.random, Zero localeCompare)
// ---------------------------------------------------------------------------

const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

function checkedAdd(a: ScaledQuantity, b: ScaledQuantity): ScaledQuantity | null {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return null;
  }
  return sum;
}

function parseNonNeg(raw: string): ScaledQuantity | null {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false });
  return res.valid ? res.value : null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function sortIssues(issues: readonly TransferExecutionIssue[]): readonly TransferExecutionIssue[] {
  return Object.freeze(
    [...issues].sort((a, b) => {
      const c1 = compareStrings(String(a.severity), String(b.severity));
      if (c1 !== 0) return c1;
      const c2 = compareStrings(String(a.code), String(b.code));
      if (c2 !== 0) return c2;
      return compareStrings(a.message, b.message);
    }),
  );
}

function permissionForTransferCommand(commandType: TransferCommandType): PermissionCode {
  switch (commandType) {
    case 'SUBMIT':
      return TRANSFER_PERMISSIONS.SUBMIT;
    case 'APPROVE':
      return TRANSFER_PERMISSIONS.APPROVE;
    case 'REJECT':
      return TRANSFER_PERMISSIONS.REJECT;
    case 'ALLOCATE':
      return TRANSFER_PERMISSIONS.ALLOCATE;
    case 'CONFIRM_DISPATCH':
      return TRANSFER_PERMISSIONS.DISPATCH;
    case 'CONFIRM_CUSTODY_HANDOVER':
      return TRANSFER_PERMISSIONS.HANDOVER;
    case 'RECORD_PARTIAL_RECEIPT':
    case 'CONFIRM_FINAL_RECEIPT':
      return TRANSFER_PERMISSIONS.RECEIVE;
    case 'CANCEL':
      return TRANSFER_PERMISSIONS.CANCEL;
  }
}

function permissionForCustodyEvent(eventType: CustodyEventType): PermissionCode {
  switch (eventType) {
    case CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED:
      return CUSTODY_PERMISSIONS.STAGE;
    case CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED:
      return CUSTODY_PERMISSIONS.FINALIZE_MANIFEST;
    case CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER:
    case CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED:
      return CUSTODY_PERMISSIONS.HANDOVER;
    case CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER:
      return CUSTODY_PERMISSIONS.RECEIVE;
    case CUSTODY_EVENT_TYPES.INSPECTION_CUSTODY_ASSIGNED:
      return CUSTODY_PERMISSIONS.INSPECT;
    case CUSTODY_EVENT_TYPES.QUARANTINE_CUSTODY_ASSIGNED:
      return CUSTODY_PERMISSIONS.QUARANTINE;
    case CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN:
      return CUSTODY_PERMISSIONS.VERIFY_RETURN;
  }
}

function requiredWarehousesForCommand(
  aggregate: TransferAggregate,
  commandType: TransferCommandType,
): readonly WarehouseId[] {
  const src = aggregate.identity.sourceWarehouse.warehouseId;
  const dst = aggregate.identity.destinationWarehouse.warehouseId;
  switch (commandType) {
    case 'ALLOCATE':
    case 'CONFIRM_DISPATCH':
      return [src];
    case 'RECORD_PARTIAL_RECEIPT':
    case 'CONFIRM_FINAL_RECEIPT':
      return [dst];
    case 'SUBMIT':
    case 'APPROVE':
    case 'REJECT':
    case 'CONFIRM_CUSTODY_HANDOVER':
    case 'CANCEL':
      return [src, dst];
  }
}

function checkTenantAndWarehouses(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly requiredWarehouseIds: readonly WarehouseId[];
  readonly issues: TransferExecutionIssue[];
}): boolean {
  const evalRes = evaluateP373TenantAndAccessScope({
    principal: params.principal,
    tenantContext: params.tenantContext,
    targetTenantId: params.targetTenantId,
    requiredPermission: params.requiredPermission,
    isStateMutating: true,
    warehouseAccessGrant: params.warehouseAccessGrant ?? null,
    allowLegacyUnassignedAccess: false,
  });

  if (!evalRes.allowed) {
    for (const issue of evalRes.issues) {
      params.issues.push({
        code: TransferExecutionErrorCode.Unauthorized,
        severity: 'blocking',
        message: `[${issue.code}] ${issue.message}`,
        details: { securityCode: issue.code },
      });
    }
    if (evalRes.issues.length === 0) {
      params.issues.push({
        code: TransferExecutionErrorCode.Unauthorized,
        severity: 'blocking',
        message: 'Caller is not authorized for this transfer/custody operation.',
      });
    }
    return false;
  }

  const allowedSet = new Set(evalRes.authorizedWarehouseIds);
  let allAllowed = true;
  for (const whId of params.requiredWarehouseIds) {
    if (!allowedSet.has(whId)) {
      allAllowed = false;
      params.issues.push({
        code: TransferExecutionErrorCode.WarehouseAccessDenied,
        severity: 'blocking',
        message: `Authorized warehouse allowlist does not include warehouse "${whId}".`,
        details: { warehouseId: whId },
      });
    }
  }
  return allAllowed;
}

// ---------------------------------------------------------------------------
// A. Transfer Execution Coordinator (Pure, Non-Mutating, Composes P3.7.2-A)
// ---------------------------------------------------------------------------

export interface TransferPlanBindingEvidence {
  readonly plan: TransferQuantityPlanResult;
  /** Explicit ISO-8601 timestamp when `plan` was generated (caller-supplied). */
  readonly planEvaluatedAt: string;
  /** Maximum permitted age of `plan` in milliseconds relative to `command.occurredAt`. */
  readonly maxPlanAgeMs: number;
  /** Availability revision / sequence captured when `plan` was computed. */
  readonly planAvailabilityRevision: string;
  /** Current authoritative availability revision / sequence. */
  readonly currentAvailabilityRevision: string;
}

export interface AuthoritativeSourceAvailabilityEvidence {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Physical available stock scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly physicalAvailableQty: string;
  /** Active reserved stock scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly activeReservedQty: string;
  /** Single-deduction attestation: `physicalAvailableQty` MUST NOT have reservations pre-subtracted. */
  readonly reservationSubtractedOnce: true;
  readonly freshness: 'fresh' | 'stale' | 'unknown';
  readonly availabilityTrusted: boolean;
  readonly asOfRevision: string;
}

export interface AuthoritativeFefoBatchEvidence {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
  readonly preOrderedFefoRank: number;
  readonly physicalAvailableQty: string;
  readonly activeReservedQty: string;
}

export interface TransferBatchExpiryPolicyEvidence {
  readonly businessDate: string;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays: number;
  readonly allowNearExpiry: boolean;
}

export interface TransferExecutionHistorySnapshot {
  readonly executedCommandIds: readonly TransferCommandId[];
  readonly executedManifestIds: readonly DispatchManifestId[];
  readonly executedReceiptIds: readonly TransferReceiptId[];
}

export interface TransferExecutionTransitionRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly aggregate: TransferAggregate;
  readonly command: TransferCommand;
  /** Optional caller-supplied history for duplicate detection (NOT durable idempotency). */
  readonly executionHistory?: TransferExecutionHistorySnapshot;
  /** Optional P3.7.4-C plan binding evidence (validated on ALLOCATE/CONFIRM_DISPATCH when provided). */
  readonly planBinding?: TransferPlanBindingEvidence | null;
  /** Current authoritative source availability evidence (required on ALLOCATE & CONFIRM_DISPATCH). */
  readonly sourceAvailability?: readonly AuthoritativeSourceAvailabilityEvidence[];
  /** Caller-supplied P3.4 FEFO-ordered batch evidence (never re-sorted by a competing engine). */
  readonly fefoCandidates?: readonly AuthoritativeFefoBatchEvidence[];
  /** Explicit expiry evaluation policy for batch-tracked ALLOCATE/CONFIRM_DISPATCH checks. */
  readonly expiryPolicy?: TransferBatchExpiryPolicyEvidence | null;
}

export interface TransferExecutionAuditEntry {
  readonly transferId: TransferId;
  readonly tenantId: TenantId;
  readonly transferCode: string;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly reason: string;
  readonly priority: TransferPriority;
  readonly commandId: TransferCommandId;
  readonly commandType: TransferCommandType;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly fromStatus: TransferLifecycleStatus;
  readonly toStatus: TransferLifecycleStatus;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly planId: TransferPlanId | null;
  readonly manifestId: DispatchManifestId | null;
  readonly custodianRef: string | null;
}

export interface TransferExecutionTransitionResult extends TransferExecutionNonClaims {
  readonly ok: boolean;
  readonly outcome: 'transition_validated_non_posting' | 'rejected';
  readonly aggregate: TransferAggregate | null;
  readonly transition: TransferTransitionMetadata | null;
  readonly eventType: TransferEventType | null;
  readonly auditEntry: TransferExecutionAuditEntry | null;
  readonly fefoOrderVerified: boolean;
  readonly availabilityVerified: boolean;
  readonly planBindingVerified: boolean;
  readonly blockers: readonly string[];
  readonly issues: readonly TransferExecutionIssue[];
}

function rejectedExecutionResult(
  issues: readonly TransferExecutionIssue[],
): TransferExecutionTransitionResult {
  return deepFreeze({
    ...TRANSFER_EXECUTION_NON_CLAIMS,
    ok: false,
    outcome: 'rejected',
    aggregate: null,
    transition: null,
    eventType: null,
    auditEntry: null,
    fefoOrderVerified: false,
    availabilityVerified: false,
    planBindingVerified: false,
    blockers: OPEN_TRANSFER_EXECUTION_BLOCKERS,
    issues: sortIssues(issues),
  });
}

function validatePlanBinding(
  binding: TransferPlanBindingEvidence,
  aggregate: TransferAggregate,
  command: TransferCommand,
  issues: TransferExecutionIssue[],
): boolean {
  const { plan } = binding;
  let valid = true;

  if (plan.outcome !== PlanningOutcome.ReadyForReview) {
    valid = false;
    issues.push({
      code: TransferExecutionErrorCode.PlanNotReady,
      severity: 'blocking',
      message: `Transfer plan "${plan.planId ?? 'unknown'}" has outcome "${plan.outcome}" and cannot authorize execution preparation.`,
      details: { outcome: plan.outcome, planId: plan.planId },
    });
  }

  const evalMs = parseTimestampMs(binding.planEvaluatedAt);
  const cmdMs = parseTimestampMs(command.occurredAt);
  if (
    evalMs === null ||
    cmdMs === null ||
    typeof binding.maxPlanAgeMs !== 'number' ||
    !Number.isFinite(binding.maxPlanAgeMs) ||
    binding.maxPlanAgeMs < 0
  ) {
    valid = false;
    issues.push({
      code: TransferExecutionErrorCode.StalePlan,
      severity: 'blocking',
      message: 'Plan freshness timestamps or maxPlanAgeMs are invalid.',
    });
  } else {
    if (cmdMs < evalMs) {
      valid = false;
      issues.push({
        code: TransferExecutionErrorCode.StalePlan,
        severity: 'blocking',
        message: 'Command occurredAt precedes planEvaluatedAt.',
        details: { planEvaluatedAt: binding.planEvaluatedAt, occurredAt: command.occurredAt },
      });
    } else if (cmdMs - evalMs > binding.maxPlanAgeMs) {
      valid = false;
      issues.push({
        code: TransferExecutionErrorCode.StalePlan,
        severity: 'blocking',
        message: `Transfer plan age (${cmdMs - evalMs}ms) exceeds maxPlanAgeMs (${binding.maxPlanAgeMs}ms).`,
        details: { ageMs: cmdMs - evalMs, maxPlanAgeMs: binding.maxPlanAgeMs },
      });
    }
  }

  if (
    !binding.planAvailabilityRevision ||
    !binding.currentAvailabilityRevision ||
    binding.planAvailabilityRevision !== binding.currentAvailabilityRevision
  ) {
    valid = false;
    issues.push({
      code: TransferExecutionErrorCode.StalePlan,
      severity: 'blocking',
      message: `Transfer plan availability revision ("${binding.planAvailabilityRevision}") does not match current revision ("${binding.currentAvailabilityRevision}").`,
    });
  }

  if (
    !plan.sourceWarehouse ||
    plan.sourceWarehouse.tenantId !== aggregate.identity.tenantId ||
    plan.sourceWarehouse.warehouseId !== aggregate.identity.sourceWarehouse.warehouseId
  ) {
    valid = false;
    issues.push({
      code: TransferExecutionErrorCode.WarehouseMismatch,
      severity: 'blocking',
      message: 'Transfer plan sourceWarehouse does not match transfer aggregate sourceWarehouse.',
    });
  }

  if (
    !plan.destinationWarehouse ||
    plan.destinationWarehouse.tenantId !== aggregate.identity.tenantId ||
    plan.destinationWarehouse.warehouseId !== aggregate.identity.destinationWarehouse.warehouseId
  ) {
    valid = false;
    issues.push({
      code: TransferExecutionErrorCode.WarehouseMismatch,
      severity: 'blocking',
      message: 'Transfer plan destinationWarehouse does not match transfer aggregate destinationWarehouse.',
    });
  }

  if (plan.position) {
    const matchingLines = aggregate.lines.filter(
      (l) => l.productId === plan.position!.productId && l.baseUnitId === plan.position!.baseUnitId,
    );
    if (matchingLines.length === 0) {
      valid = false;
      issues.push({
        code: TransferExecutionErrorCode.PlanMismatch,
        severity: 'blocking',
        message: `Transfer plan product/unit (${plan.position.productId}/${plan.position.baseUnitId}) does not match any transfer line.`,
      });
    } else if (plan.quantities.recommendedTransferQty !== null) {
      const recQty = parseNonNeg(plan.quantities.recommendedTransferQty);
      if (recQty === null) {
        valid = false;
        issues.push({
          code: TransferExecutionErrorCode.PlanMismatch,
          severity: 'blocking',
          message: 'Transfer plan recommendedTransferQty is invalid.',
        });
      } else {
        let totalLineQty = asScaledQuantity(0n);
        for (const l of matchingLines) {
          const q = parseNonNeg(l.requestedQty);
          if (q === null) {
            valid = false;
            break;
          }
          const nextSum = checkedAdd(totalLineQty, q);
          if (nextSum === null) {
            valid = false;
            break;
          }
          totalLineQty = nextSum;
        }
        if (totalLineQty > recQty) {
          valid = false;
          issues.push({
            code: TransferExecutionErrorCode.PlanQuantityExceeded,
            severity: 'blocking',
            message: `Transfer requested quantity (${serializeScaledQuantity(totalLineQty)}) exceeds planned recommendedTransferQty (${serializeScaledQuantity(recQty)}).`,
            details: {
              requestedQty: serializeScaledQuantity(totalLineQty),
              recommendedTransferQty: serializeScaledQuantity(recQty),
            },
          });
        }
      }
    }
  }

  return valid;
}

function validateAvailabilityAndFefoForItems(params: {
  readonly aggregate: TransferAggregate;
  readonly items: readonly {
    readonly lineId: TransferLineId;
    readonly productId: ProductId;
    readonly trackingMode: TransferTrackingMode;
    readonly batchId: BatchId | null;
    readonly quantity: string;
  }[];
  readonly sourceAvailability?: readonly AuthoritativeSourceAvailabilityEvidence[];
  readonly fefoCandidates?: readonly AuthoritativeFefoBatchEvidence[];
  readonly expiryPolicy?: TransferBatchExpiryPolicyEvidence | null;
  readonly issues: TransferExecutionIssue[];
}): { readonly availabilityVerified: boolean; readonly fefoOrderVerified: boolean } {
  const { aggregate, items, sourceAvailability, fefoCandidates, expiryPolicy, issues } = params;
  const tenantId = aggregate.identity.tenantId;
  const srcWhId = aggregate.identity.sourceWarehouse.warehouseId;
  const lineById = new Map(aggregate.lines.map((l) => [l.lineId, l]));

  let availabilityVerified = true;
  if (!sourceAvailability || sourceAvailability.length === 0) {
    availabilityVerified = false;
    issues.push({
      code: TransferExecutionErrorCode.AvailabilityUnavailable,
      severity: 'blocking',
      message: 'Current authoritative source availability evidence is required for ALLOCATE/CONFIRM_DISPATCH.',
    });
  } else {
    const availByProduct = new Map<string, AuthoritativeSourceAvailabilityEvidence>();
    for (const ev of sourceAvailability) {
      if (ev.tenantId !== tenantId) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.TenantMismatch,
          severity: 'blocking',
          message: `Source availability tenantId "${ev.tenantId}" does not match transfer tenantId "${tenantId}".`,
        });
        continue;
      }
      if (ev.warehouseId !== srcWhId) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.WarehouseMismatch,
          severity: 'blocking',
          message: `Source availability warehouseId "${ev.warehouseId}" does not match source warehouse "${srcWhId}".`,
        });
        continue;
      }
      if (ev.reservationSubtractedOnce !== true) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.AvailabilityUnavailable,
          severity: 'blocking',
          message: 'Source availability must attest reservationSubtractedOnce: true to prevent double reservation deduction.',
        });
        continue;
      }
      if (!ev.availabilityTrusted || ev.freshness !== 'fresh') {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.AvailabilityStale,
          severity: 'blocking',
          message: `Source availability for product "${ev.productId}" is not fresh/trusted (freshness="${ev.freshness}", trusted=${String(ev.availabilityTrusted)}).`,
        });
      }
      availByProduct.set(`${ev.productId.length}:${ev.productId}|${ev.baseUnitId}`, ev);
    }

    const requestedByProduct = new Map<string, { qty: ScaledQuantity; productId: ProductId }>();
    for (const item of items) {
      const line = lineById.get(item.lineId);
      if (!line) continue;
      const q = parseNonNeg(item.quantity);
      if (q === null) continue;
      const key = `${line.productId.length}:${line.productId}|${line.baseUnitId}`;
      const existing = requestedByProduct.get(key);
      if (!existing) {
        requestedByProduct.set(key, { qty: q, productId: line.productId });
      } else {
        const nextSum = checkedAdd(existing.qty, q);
        if (nextSum === null) {
          availabilityVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.ConservationViolation,
            severity: 'blocking',
            message: `Quantity overflow summing transfer items for product "${line.productId}".`,
          });
        } else {
          existing.qty = nextSum;
        }
      }
    }

    for (const [key, entry] of requestedByProduct.entries()) {
      const ev = availByProduct.get(key);
      if (!ev) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.AvailabilityUnavailable,
          severity: 'blocking',
          message: `Missing authoritative source availability evidence for product "${entry.productId}".`,
        });
        continue;
      }
      const phys = parseNonNeg(ev.physicalAvailableQty);
      const resv = parseNonNeg(ev.activeReservedQty);
      if (phys === null || resv === null) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.AvailabilityUnavailable,
          severity: 'blocking',
          message: `Invalid availability quantities for product "${entry.productId}".`,
        });
        continue;
      }
      if (resv > phys) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.OverReserved,
          severity: 'blocking',
          message: `Source warehouse is over-reserved for product "${entry.productId}" (reserved ${serializeScaledQuantity(resv)} > physical ${serializeScaledQuantity(phys)}).`,
        });
        continue;
      }
      const netAvail = subtractQuantity(phys, resv);
      if (entry.qty > netAvail) {
        availabilityVerified = false;
        issues.push({
          code: TransferExecutionErrorCode.InsufficientAvailableStock,
          severity: 'blocking',
          message: `Transfer quantity (${serializeScaledQuantity(entry.qty)}) exceeds net available stock (${serializeScaledQuantity(netAvail)}) for product "${entry.productId}".`,
          details: {
            requestedQty: serializeScaledQuantity(entry.qty),
            netAvailableQty: serializeScaledQuantity(netAvail),
            physicalAvailableQty: serializeScaledQuantity(phys),
            activeReservedQty: serializeScaledQuantity(resv),
          },
        });
      }
    }
  }

  // Batch identity, expiry (delegated to P3.4), and caller-supplied FEFO order check.
  const batchItems = items.filter((i) => i.trackingMode === 'batch_tracked');
  let fefoOrderVerified = true;

  if (batchItems.length > 0) {
    if (!fefoCandidates || fefoCandidates.length === 0) {
      fefoOrderVerified = false;
      issues.push({
        code: TransferExecutionErrorCode.BatchIdentityMismatch,
        severity: 'blocking',
        message: 'Batch-tracked ALLOCATE/CONFIRM_DISPATCH requires caller-supplied P3.4 FEFO batch evidence.',
      });
    } else {
      const candidateByBatch = new Map<string, AuthoritativeFefoBatchEvidence>();
      const seenRanksByProduct = new Map<string, Set<number>>();

      for (const c of fefoCandidates) {
        if (c.tenantId !== tenantId) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.TenantMismatch,
            severity: 'blocking',
            message: `FEFO candidate batch "${c.batchId}" tenantId mismatch.`,
          });
          continue;
        }
        if (c.warehouseId !== srcWhId) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.WarehouseMismatch,
            severity: 'blocking',
            message: `FEFO candidate batch "${c.batchId}" warehouseId "${c.warehouseId}" mismatches source warehouse "${srcWhId}".`,
          });
          continue;
        }
        const bIdRes = validateBatchIdentifierStrict(c.batchId, 'batchId');
        if (!bIdRes.valid) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.BatchIdentityMismatch,
            severity: 'blocking',
            message: bIdRes.message,
          });
          continue;
        }
        if (!Number.isSafeInteger(c.preOrderedFefoRank) || c.preOrderedFefoRank < 0) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.FefoOrderViolation,
            severity: 'blocking',
            message: `FEFO candidate batch "${c.batchId}" has invalid preOrderedFefoRank.`,
          });
          continue;
        }
        let rankSet = seenRanksByProduct.get(c.productId);
        if (!rankSet) {
          rankSet = new Set<number>();
          seenRanksByProduct.set(c.productId, rankSet);
        }
        if (rankSet.has(c.preOrderedFefoRank)) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.FefoOrderViolation,
            severity: 'blocking',
            message: `Duplicate preOrderedFefoRank ${c.preOrderedFefoRank} for product "${c.productId}".`,
          });
        }
        rankSet.add(c.preOrderedFefoRank);
        candidateByBatch.set(`${c.productId.length}:${c.productId}|${c.batchId}`, c);
      }

      // Check each selected batch item against candidate evidence & P3.4 expiry authority.
      const usedQtyByBatch = new Map<string, ScaledQuantity>();
      let lastRankByProduct = new Map<string, number>();

      for (const item of batchItems) {
        if (!item.batchId) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.BatchIdentityMismatch,
            severity: 'blocking',
            message: `Batch-tracked item on line "${item.lineId}" is missing batchId.`,
          });
          continue;
        }
        const bKey = `${item.productId.length}:${item.productId}|${item.batchId}`;
        const cand = candidateByBatch.get(bKey);
        if (!cand) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.BatchIdentityMismatch,
            severity: 'blocking',
            message: `Batch "${item.batchId}" is absent from authoritative source FEFO candidates for product "${item.productId}".`,
          });
          continue;
        }
        if (cand.lifecycleStatus !== BatchLifecycleStatus.Active) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.BatchIneligible,
            severity: 'blocking',
            message: `Batch "${cand.batchId}" is not active (status="${cand.lifecycleStatus}") and cannot be allocated or dispatched.`,
          });
        }

        const phys = parseNonNeg(cand.physicalAvailableQty);
        const resv = parseNonNeg(cand.activeReservedQty);
        const reqQ = parseNonNeg(item.quantity);
        if (phys === null || resv === null || reqQ === null) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.AvailabilityUnavailable,
            severity: 'blocking',
            message: `Invalid batch quantity evidence for batch "${cand.batchId}".`,
          });
        } else if (resv > phys) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.OverReserved,
            severity: 'blocking',
            message: `Batch "${cand.batchId}" is over-reserved.`,
          });
        } else {
          const prev = usedQtyByBatch.get(bKey) ?? asScaledQuantity(0n);
          const next = checkedAdd(prev, reqQ);
          const netBatch = subtractQuantity(phys, resv);
          if (next === null || next > netBatch) {
            fefoOrderVerified = false;
            issues.push({
              code: TransferExecutionErrorCode.InsufficientAvailableStock,
              severity: 'blocking',
              message: `Allocated/dispatched qty for batch "${cand.batchId}" exceeds net batch availability (${serializeScaledQuantity(netBatch)}).`,
            });
          } else {
            usedQtyByBatch.set(bKey, next);
          }
        }

        // Delegate expiry classification strictly to P3.4 `deriveExpiryClassification`.
        if (cand.expiryDate !== null) {
          if (!expiryPolicy) {
            fefoOrderVerified = false;
            issues.push({
              code: TransferExecutionErrorCode.ExpiryPolicyMissing,
              severity: 'blocking',
              message: `Explicit expiryPolicy is required to verify batch "${cand.batchId}" (expiryDate="${cand.expiryDate}").`,
            });
          } else {
            const bizRes = validateIsoDateOnly(expiryPolicy.businessDate, 'businessDate');
            const expRes = validateIsoDateOnly(cand.expiryDate, 'expiryDate');
            if (!bizRes.valid || !expRes.valid) {
              fefoOrderVerified = false;
              issues.push({
                code: TransferExecutionErrorCode.ExpiryPolicyMissing,
                severity: 'blocking',
                message: `Invalid businessDate or expiryDate for batch "${cand.batchId}".`,
              });
            } else {
              const clsRes = deriveExpiryClassification({
                businessDate: bizRes.value,
                expiryDate: expRes.value,
                nearExpiryThresholdDays: expiryPolicy.nearExpiryThresholdDays,
                boundaryPolicy: expiryPolicy.boundaryPolicy,
              });
              if (!clsRes.valid) {
                fefoOrderVerified = false;
                issues.push({
                  code: TransferExecutionErrorCode.ExpiryPolicyMissing,
                  severity: 'blocking',
                  message: `Unable to classify expiry for batch "${cand.batchId}": ${clsRes.message}`,
                });
              } else if (clsRes.value.classification === ExpiryClassification.Expired) {
                fefoOrderVerified = false;
                issues.push({
                  code: TransferExecutionErrorCode.BatchExpired,
                  severity: 'blocking',
                  message: `Batch "${cand.batchId}" is classified EXPIRED on ${bizRes.value} and cannot be transferred.`,
                });
              } else if (
                clsRes.value.classification === ExpiryClassification.NearExpiry &&
                !expiryPolicy.allowNearExpiry
              ) {
                fefoOrderVerified = false;
                issues.push({
                  code: TransferExecutionErrorCode.BatchIneligible,
                  severity: 'blocking',
                  message: `Batch "${cand.batchId}" is NEAR_EXPIRY and allowNearExpiry is false.`,
                });
              }
            }
          }
        }

        // Preserve caller-supplied FEFO ordering (strictly non-decreasing rank order).
        const prevRank = lastRankByProduct.get(cand.productId);
        if (prevRank !== undefined && cand.preOrderedFefoRank < prevRank) {
          fefoOrderVerified = false;
          issues.push({
            code: TransferExecutionErrorCode.FefoOrderViolation,
            severity: 'blocking',
            message: `Batch "${cand.batchId}" (rank ${cand.preOrderedFefoRank}) appears after higher-rank batch (rank ${prevRank}) for product "${cand.productId}".`,
          });
        }
        lastRankByProduct.set(cand.productId, cand.preOrderedFefoRank);
      }

      // Check that no earlier strictly eligible candidate batch was completely skipped.
      for (const item of batchItems) {
        if (!item.batchId) continue;
        const chosen = candidateByBatch.get(`${item.productId.length}:${item.productId}|${item.batchId}`);
        if (!chosen) continue;
        for (const cand of fefoCandidates) {
          if (cand.productId !== item.productId || cand.preOrderedFefoRank >= chosen.preOrderedFefoRank) {
            continue;
          }
          if (cand.lifecycleStatus !== BatchLifecycleStatus.Active) continue;
          const phys = parseNonNeg(cand.physicalAvailableQty);
          const resv = parseNonNeg(cand.activeReservedQty);
          if (phys === null || resv === null || resv >= phys) continue;
          if (cand.expiryDate !== null && expiryPolicy) {
            const bizRes = validateIsoDateOnly(expiryPolicy.businessDate, 'businessDate');
            const expRes = validateIsoDateOnly(cand.expiryDate, 'expiryDate');
            if (bizRes.valid && expRes.valid) {
              const clsRes = deriveExpiryClassification({
                businessDate: bizRes.value,
                expiryDate: expRes.value,
                nearExpiryThresholdDays: expiryPolicy.nearExpiryThresholdDays,
                boundaryPolicy: expiryPolicy.boundaryPolicy,
              });
              if (
                clsRes.valid &&
                (clsRes.value.classification === ExpiryClassification.Expired ||
                  (clsRes.value.classification === ExpiryClassification.NearExpiry &&
                    !expiryPolicy.allowNearExpiry))
              ) {
                continue;
              }
            }
          }
          const earlierKey = `${cand.productId.length}:${cand.productId}|${cand.batchId}`;
          const usedEarlier = usedQtyByBatch.get(earlierKey) ?? asScaledQuantity(0n);
          const availEarlier = subtractQuantity(phys, resv);
          if (usedEarlier < availEarlier) {
            fefoOrderVerified = false;
            issues.push({
              code: TransferExecutionErrorCode.FefoOrderViolation,
              severity: 'blocking',
              message: `Caller FEFO order skipped eligible batch "${cand.batchId}" (rank ${cand.preOrderedFefoRank}) before allocating batch "${chosen.batchId}" (rank ${chosen.preOrderedFefoRank}).`,
            });
          }
        }
      }
    }
  }

  return { availabilityVerified, fefoOrderVerified };
}

/**
 * Pure, non-mutating transfer execution transition evaluator.
 *
 * Enforces tenant/warehouse authorization (`MW-GAP-10`), duplicate command/
 * manifest/receipt checks (non-durable caller history), P3.7.4 plan binding &
 * staleness rejection, source availability bounds (single reservation deduction),
 * P3.4 expiry & FEFO ordering preservation, and delegates state transition
 * strictly to P3.7.2-A `transitionTransferState`.
 *
 * NEVER posts to `StockLedgerService` (`WAREHOUSE_POSTING_DISABLED`).
 */
export function evaluateTransferExecutionTransition(
  request: TransferExecutionTransitionRequest,
): TransferExecutionTransitionResult {
  const issues: TransferExecutionIssue[] = [];

  if (!isPlainObject(request) || !isPlainObject(request.aggregate) || !isPlainObject(request.command)) {
    issues.push({
      code: TransferExecutionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'TransferExecutionTransitionRequest must be a plain object with aggregate and command.',
    });
    return rejectedExecutionResult(issues);
  }

  const { aggregate, command } = request;
  const tenantId = aggregate.identity.tenantId;
  const srcWhId = aggregate.identity.sourceWarehouse.warehouseId;
  const dstWhId = aggregate.identity.destinationWarehouse.warehouseId;

  // 1. Source & destination warehouse tenant/distinctness quick guard.
  if (
    aggregate.identity.sourceWarehouse.tenantId !== tenantId ||
    aggregate.identity.destinationWarehouse.tenantId !== tenantId
  ) {
    issues.push({
      code: TransferExecutionErrorCode.TenantMismatch,
      severity: 'blocking',
      message: 'Source and destination warehouse tenantId must match transfer tenantId.',
    });
    return rejectedExecutionResult(issues);
  }
  if (srcWhId === dstWhId) {
    issues.push({
      code: TransferExecutionErrorCode.WarehouseMismatch,
      severity: 'blocking',
      message: 'Source and destination warehouses must be distinct.',
    });
    return rejectedExecutionResult(issues);
  }

  // 2. Authorization & MW-GAP-10 warehouse access gate (fails closed).
  const authorized = checkTenantAndWarehouses({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: tenantId,
    requiredPermission: permissionForTransferCommand(command.type),
    warehouseAccessGrant: request.warehouseAccessGrant ?? null,
    requiredWarehouseIds: requiredWarehousesForCommand(aggregate, command.type),
    issues,
  });
  if (!authorized) {
    return rejectedExecutionResult(issues);
  }

  // 3. Explicit post-dispatch cancel/reject block (mirrors P3.7.2-A with stable code).
  if (
    (command.type === 'CANCEL' || command.type === 'REJECT') &&
    !isPreDispatchTransferStatus(aggregate.status)
  ) {
    issues.push({
      code: TransferExecutionErrorCode.PostDispatchMutationBlocked,
      severity: 'blocking',
      message: `Command "${command.type}" is forbidden after dispatch (status="${aggregate.status}").`,
      details: { status: aggregate.status, commandType: command.type },
    });
    return rejectedExecutionResult(issues);
  }

  // 4. Caller-supplied duplicate execution checks (explicitly NOT durable DB idempotency).
  if (request.executionHistory) {
    if (request.executionHistory.executedCommandIds.includes(command.commandId)) {
      issues.push({
        code: TransferExecutionErrorCode.DuplicateCommand,
        severity: 'blocking',
        message: `Duplicate commandId "${command.commandId}" detected in caller executionHistory.`,
        details: { commandId: command.commandId },
      });
    }
    if (
      command.type === 'CONFIRM_DISPATCH' &&
      command.evidence?.manifestId &&
      request.executionHistory.executedManifestIds.includes(command.evidence.manifestId)
    ) {
      issues.push({
        code: TransferExecutionErrorCode.DuplicateManifest,
        severity: 'blocking',
        message: `Duplicate manifestId "${command.evidence.manifestId}" detected in caller executionHistory.`,
        details: { manifestId: command.evidence.manifestId },
      });
    }
    if (
      (command.type === 'RECORD_PARTIAL_RECEIPT' || command.type === 'CONFIRM_FINAL_RECEIPT') &&
      command.evidence?.receiptId &&
      request.executionHistory.executedReceiptIds.includes(command.evidence.receiptId)
    ) {
      issues.push({
        code: TransferExecutionErrorCode.DuplicateReceipt,
        severity: 'blocking',
        message: `Duplicate receiptId "${command.evidence.receiptId}" detected in caller executionHistory.`,
        details: { receiptId: command.evidence.receiptId },
      });
    }
    if (issues.length > 0) {
      return rejectedExecutionResult(issues);
    }
  }

  // 5. Optional P3.7.4-C plan binding & staleness check.
  let planBindingVerified = false;
  if (request.planBinding) {
    planBindingVerified = validatePlanBinding(request.planBinding, aggregate, command, issues);
    if (!planBindingVerified) {
      return rejectedExecutionResult(issues);
    }
  }

  // 6. Authoritative availability, batch eligibility, expiry & FEFO preservation checks.
  let availabilityVerified = false;
  let fefoOrderVerified = false;
  if (command.type === 'ALLOCATE' || command.type === 'CONFIRM_DISPATCH') {
    const items =
      command.type === 'ALLOCATE'
        ? command.evidence.proposals.map((p) => ({
            lineId: p.lineId,
            productId: p.productId,
            trackingMode: p.trackingMode,
            batchId: p.batchId,
            quantity: p.proposedQty,
          }))
        : command.evidence.dispatchedLines.map((l) => ({
            lineId: l.lineId,
            productId: l.productId,
            trackingMode: l.trackingMode,
            batchId: l.batchId,
            quantity: l.dispatchedQty,
          }));
    const check = validateAvailabilityAndFefoForItems({
      aggregate,
      items,
      sourceAvailability: request.sourceAvailability,
      fefoCandidates: request.fefoCandidates,
      expiryPolicy: request.expiryPolicy ?? null,
      issues,
    });
    availabilityVerified = check.availabilityVerified;
    fefoOrderVerified = check.fefoOrderVerified;
    if (!availabilityVerified || !fefoOrderVerified) {
      return rejectedExecutionResult(issues);
    }
  }

  // 7. Delegate state transition strictly to canonical P3.7.2-A state machine.
  const trResult = transitionTransferState(aggregate, command);
  if (!trResult.ok) {
    issues.push({
      code: TransferExecutionErrorCode.TransferStateTransitionRejected,
      severity: 'blocking',
      message: `[${trResult.code}] ${trResult.message}`,
      details: { transferErrorCode: trResult.code },
    });
    return rejectedExecutionResult(issues);
  }

  const next = trResult.aggregate;
  const auditEntry: TransferExecutionAuditEntry = Object.freeze({
    transferId: next.identity.transferId,
    tenantId: next.identity.tenantId,
    transferCode: next.identity.transferCode,
    sourceWarehouseId: next.identity.sourceWarehouse.warehouseId,
    destinationWarehouseId: next.identity.destinationWarehouse.warehouseId,
    reason: next.identity.reason,
    priority: next.identity.priority,
    commandId: trResult.transition.commandId,
    commandType: trResult.transition.commandType,
    actorId: trResult.transition.actorId,
    occurredAt: trResult.transition.occurredAt,
    fromStatus: trResult.transition.fromStatus,
    toStatus: trResult.transition.toStatus,
    fromRevision: trResult.transition.fromRevision,
    toRevision: trResult.transition.toRevision,
    planId: request.planBinding?.plan.planId ?? null,
    manifestId: next.evidence.dispatch?.manifestId ?? null,
    custodianRef: next.evidence.custodyHandover?.custodianRef ?? null,
  });

  return deepFreeze({
    ...TRANSFER_EXECUTION_NON_CLAIMS,
    ok: true,
    outcome: 'transition_validated_non_posting',
    aggregate: next,
    transition: trResult.transition,
    eventType: trResult.eventType,
    auditEntry,
    fefoOrderVerified,
    availabilityVerified,
    planBindingVerified,
    blockers: OPEN_TRANSFER_EXECUTION_BLOCKERS,
    issues: Object.freeze([
      {
        code: InventoryErrorCode.WarehousePostingDisabled,
        severity: 'warning' as const,
        message:
          'Transfer transition validated strictly in-memory without ledger posting; WAREHOUSE_POSTING_DISABLED, Blockers A/B, and HIGH-01 remain active.',
      },
    ]),
  });
}

// ---------------------------------------------------------------------------
// B. In-Transit Custody Coordinator (Composes P3.7.2-B & P3.7.3-A/F)
// ---------------------------------------------------------------------------

export interface InTransitCustodyTransitionRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly transfer: TransferAggregate;
  readonly currentChain: CustodyChainSnapshot | null;
  readonly transitionInput: ProposedCustodyTransitionInput;
  /** Caller-supplied known custody record IDs for duplicate detection (NOT durable). */
  readonly knownCustodyRecordIds?: readonly CustodyRecordId[];
  /** Active exclusive custody claims preventing simultaneous source/transit/destination presence. */
  readonly activeExclusiveClaims?: readonly ExclusiveCustodyClaim[];
  /** Exact dispatched quantity map keyed by `buildCustodyAllocationKey`. */
  readonly maxClaimableByAllocation?: ReadonlyMap<string, ScaledQuantity>;
}

export interface InTransitCustodyTransitionResult extends TransferExecutionNonClaims {
  readonly ok: boolean;
  readonly outcome: 'custody_transition_validated_non_posting' | 'rejected';
  readonly chain: CustodyChainSnapshot | null;
  readonly locationNode: LocationHierarchyNode | null;
  readonly physicalHandoverProven: boolean;
  readonly blockers: readonly string[];
  readonly issues: readonly TransferExecutionIssue[];
}

function rejectedCustodyResult(
  issues: readonly TransferExecutionIssue[],
): InTransitCustodyTransitionResult {
  return deepFreeze({
    ...TRANSFER_EXECUTION_NON_CLAIMS,
    ok: false,
    outcome: 'rejected',
    chain: null,
    locationNode: null,
    physicalHandoverProven: false,
    blockers: OPEN_TRANSFER_EXECUTION_BLOCKERS,
    issues: sortIssues(issues),
  });
}

function requiredWarehousesForCustody(
  transfer: TransferAggregate,
  eventType: CustodyEventType,
): readonly WarehouseId[] {
  const src = transfer.identity.sourceWarehouse.warehouseId;
  const dst = transfer.identity.destinationWarehouse.warehouseId;
  switch (eventType) {
    case CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED:
    case CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED:
      return [src];
    case CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER:
    case CUSTODY_EVENT_TYPES.INSPECTION_CUSTODY_ASSIGNED:
    case CUSTODY_EVENT_TYPES.QUARANTINE_CUSTODY_ASSIGNED:
      return [dst];
    case CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER:
    case CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED:
    case CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN:
      return [src, dst];
  }
}

/**
 * Pure, non-mutating in-transit custody transition evaluator.
 *
 * Enforces tenant/warehouse access, transfer-to-custody identity linkage,
 * NOTE-EFR-01 vehicleRef tenant check, duplicate record rejection,
 * exclusive-custody non-overlap (preventing stock from appearing at source,
 * in transit, and destination simultaneously), and delegates strictly to
 * P3.7.2-B `validateCustodyTransition`.
 */
export function evaluateInTransitCustodyTransition(
  request: InTransitCustodyTransitionRequest,
): InTransitCustodyTransitionResult {
  const issues: TransferExecutionIssue[] = [];
  if (
    !isPlainObject(request) ||
    !isPlainObject(request.transfer) ||
    !isPlainObject(request.transitionInput)
  ) {
    issues.push({
      code: TransferExecutionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'InTransitCustodyTransitionRequest must be a plain object with transfer and transitionInput.',
    });
    return rejectedCustodyResult(issues);
  }

  const { transfer, currentChain, transitionInput } = request;
  const tenantId = transfer.identity.tenantId;

  // 1. Authorization & MW-GAP-10 warehouse access gate.
  const authorized = checkTenantAndWarehouses({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: tenantId,
    requiredPermission: permissionForCustodyEvent(transitionInput.eventType),
    warehouseAccessGrant: request.warehouseAccessGrant ?? null,
    requiredWarehouseIds: requiredWarehousesForCustody(transfer, transitionInput.eventType),
    issues,
  });
  if (!authorized) {
    return rejectedCustodyResult(issues);
  }

  // 2. Transfer-to-custody tenant, transferId, and manifest linkage.
  if (transitionInput.tenantId !== tenantId) {
    issues.push({
      code: TransferExecutionErrorCode.TenantMismatch,
      severity: 'blocking',
      message: 'Custody transition tenantId does not match transfer tenantId.',
    });
  }
  if (transitionInput.transferId !== transfer.identity.transferId) {
    issues.push({
      code: TransferExecutionErrorCode.PlanMismatch,
      severity: 'blocking',
      message: 'Custody transition transferId does not match transfer aggregate transferId.',
    });
  }
  const dispatchedManifestId = transfer.evidence.dispatch?.manifestId ?? null;
  if (
    dispatchedManifestId !== null &&
    transitionInput.manifestId !== null &&
    transitionInput.manifestId !== dispatchedManifestId
  ) {
    issues.push({
      code: TransferExecutionErrorCode.PlanMismatch,
      severity: 'blocking',
      message: `Custody manifestId "${transitionInput.manifestId}" does not match dispatched manifestId "${dispatchedManifestId}".`,
    });
  }

  // 3. Defensively enforce NOTE-EFR-01 (`vehicleRef.tenantId === tenantId` on ALL location kinds).
  if (transitionInput.vehicleRef !== null && transitionInput.vehicleRef.tenantId !== tenantId) {
    issues.push({
      code: TransferExecutionErrorCode.VehicleTenantMismatch,
      severity: 'blocking',
      message: `vehicleRef.tenantId "${transitionInput.vehicleRef.tenantId}" does not match transfer tenantId "${tenantId}" (NOTE-EFR-01 guard).`,
    });
  }

  // 4. Verify line/product/unit/batch linkage against transfer lines and dispatched manifest.
  const line = transfer.lines.find((l) => l.lineId === transitionInput.position.transferLineId);
  if (!line) {
    issues.push({
      code: TransferExecutionErrorCode.BatchIdentityMismatch,
      severity: 'blocking',
      message: `Custody position references unknown transferLineId "${transitionInput.position.transferLineId}".`,
    });
  } else if (
    line.productId !== transitionInput.position.productId ||
    line.baseUnitId !== transitionInput.position.baseUnitId
  ) {
    issues.push({
      code: TransferExecutionErrorCode.BatchIdentityMismatch,
      severity: 'blocking',
      message: 'Custody position productId/baseUnitId does not match transfer line.',
    });
  }
  if (transfer.evidence.dispatch) {
    const posKey = buildDispatchedPositionKey(
      transitionInput.position.transferLineId,
      transitionInput.position.trackingMode,
      transitionInput.position.batchId,
    );
    const matchingDispatched = transfer.evidence.dispatch.dispatchedLines.filter(
      (dl) => buildDispatchedPositionKey(dl.lineId, dl.trackingMode, dl.batchId) === posKey,
    );
    if (matchingDispatched.length === 0) {
      issues.push({
        code: TransferExecutionErrorCode.BatchIdentityMismatch,
        severity: 'blocking',
        message: `Custody position ${posKey} does not match any dispatched manifest line.`,
      });
    } else {
      const custQ = parseNonNeg(transitionInput.quantity);
      let maxDisp = asScaledQuantity(0n);
      for (const dl of matchingDispatched) {
        const dq = parseNonNeg(dl.dispatchedQty);
        if (dq !== null) maxDisp = checkedAdd(maxDisp, dq) ?? maxDisp;
      }
      if (custQ !== null && custQ > maxDisp) {
        issues.push({
          code: TransferExecutionErrorCode.ConservationViolation,
          severity: 'blocking',
          message: `Custody quantity (${serializeScaledQuantity(custQ)}) exceeds dispatched quantity (${serializeScaledQuantity(maxDisp)}) for position ${posKey}.`,
        });
      }
    }
  }

  // 5. Caller-supplied duplicate custody record check (non-durable).
  if (
    request.knownCustodyRecordIds &&
    request.knownCustodyRecordIds.includes(transitionInput.custodyRecordId)
  ) {
    issues.push({
      code: TransferExecutionErrorCode.DuplicateCustodyRecord,
      severity: 'blocking',
      message: `Duplicate custodyRecordId "${transitionInput.custodyRecordId}" detected.`,
    });
  }

  // 6. Simultaneous custody / double-presence conflict check.
  if (request.activeExclusiveClaims && request.activeExclusiveClaims.length > 0) {
    const claimRes = validateNoExclusiveCustodyConflict(
      request.activeExclusiveClaims,
      request.maxClaimableByAllocation ?? new Map<string, ScaledQuantity>(),
    );
    if (!claimRes.valid) {
      issues.push({
        code: TransferExecutionErrorCode.ExclusiveCustodyConflict,
        severity: 'blocking',
        message: `[${claimRes.code}] ${claimRes.message}`,
        details: { custodyErrorCode: claimRes.code },
      });
    }
  }

  if (issues.length > 0) {
    return rejectedCustodyResult(issues);
  }

  // 7. Delegate strictly to P3.7.2-B `validateCustodyTransition` with transferStatus bound.
  const custodyRes = validateCustodyTransition(currentChain, {
    ...transitionInput,
    transferStatus: transfer.status,
  });
  if (!custodyRes.ok) {
    issues.push({
      code: TransferExecutionErrorCode.CustodyTransitionRejected,
      severity: 'blocking',
      message: `[${custodyRes.code}] ${custodyRes.message}`,
      details: { custodyErrorCode: custodyRes.code },
    });
    return rejectedCustodyResult(issues);
  }

  // 8. Map resulting physical location into P3.7.3-A canonical location node.
  const derivedLocId = asLocationId(
    `loc-${custodyRes.record.nextLocation.kind}-${custodyRes.record.custodyRecordId}`,
  );
  const locRes = fromCustodyPhysicalLocation(
    custodyRes.record.nextLocation,
    derivedLocId,
    null,
  );
  const locationNode = locRes.valid ? locRes.value : null;

  return deepFreeze({
    ...TRANSFER_EXECUTION_NON_CLAIMS,
    ok: true,
    outcome: 'custody_transition_validated_non_posting',
    chain: custodyRes.chain,
    locationNode,
    physicalHandoverProven: custodyRes.physicalHandoverProven,
    blockers: OPEN_TRANSFER_EXECUTION_BLOCKERS,
    issues: Object.freeze([
      {
        code: InventoryErrorCode.WarehousePostingDisabled,
        severity: 'warning' as const,
        message:
          'Custody transition validated strictly in-memory without ledger posting; WAREHOUSE_POSTING_DISABLED remains enforced.',
      },
    ]),
  });
}

// ---------------------------------------------------------------------------
// C. Transfer Execution & In-Transit Custody Reconciliation
// ---------------------------------------------------------------------------

export interface TransferPositionFlowSummary {
  readonly positionKey: string;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly trackingMode: TransferTrackingMode;
  readonly batchId: BatchId | null;
  readonly requestedQty: string;
  readonly dispatchedQty: string;
  readonly inTransitQty: string;
  readonly receivedAccountedQty: string;
  readonly acceptedPendingAvailabilityQty: string;
  readonly returnedVerifiedOriginQty: string;
  readonly confirmedLossQty: string;
  readonly excessExcludedQty: string;
  readonly sourceVsDispatchedVarianceQty: string;
  readonly dispatchedVsCustodyVarianceQty: string;
  readonly inTransitVsReceivedVarianceQty: string;
  readonly discrepancyTypes: readonly ReceivingDiscrepancyType[];
  readonly unresolvedDiscrepancyCount: number;
  readonly currentCustodyStages: readonly CustodyStage[];
}

export interface TransferExecutionReconciliationRequest {
  readonly transfer: TransferAggregate;
  readonly custodyChains: readonly CustodyChainSnapshot[];
  readonly dispositions: readonly AllocationDispositionSnapshot[];
  readonly activeExclusiveClaims?: readonly ExclusiveCustodyClaim[];
  /** Optional sibling transfer IDs/manifests to detect duplicate execution references. */
  readonly peerTransfers?: readonly {
    readonly transferId: TransferId;
    readonly manifestId: DispatchManifestId | null;
  }[];
  /** Optional P3.7.3-G passthrough input (no competing reconciliation engine). */
  readonly p373DiagnosticInput?: P373ReconciliationDiagnosticInput | null;
}

export interface TransferExecutionReconciliationReport extends TransferExecutionNonClaims {
  readonly status: 'consistent_non_posting' | 'discrepancy_detected';
  readonly transferId: TransferId;
  readonly tenantId: TenantId;
  readonly transferStatus: TransferLifecycleStatus;
  readonly conservationVerified: boolean;
  readonly physicalHandoverProven: boolean;
  readonly doublePresenceDetected: boolean;
  readonly duplicateReferenceDetected: boolean;
  readonly positionFlows: readonly TransferPositionFlowSummary[];
  readonly totals: {
    readonly totalRequestedQty: string;
    readonly totalDispatchedQty: string;
    readonly totalInTransitQty: string;
    readonly totalReceivedAccountedQty: string;
    readonly totalReturnedVerifiedOriginQty: string;
    readonly totalConfirmedLossQty: string;
    readonly totalExcessExcludedQty: string;
    readonly totalUnresolvedDiscrepancies: number;
  };
  readonly issues: readonly TransferExecutionIssue[];
  readonly p373DiagnosticReport: P373ReconciliationDiagnosticReport | null;
}

/**
 * Pure, read-only reconciliation checking exact BigInt conservation from
 * source requested -> dispatched -> in-transit -> received/returned/loss
 * (with excess strictly isolated), custody exclusivity, duplicate references,
 * lifecycle consistency, and optional P3.7.3-G diagnostics.
 */
export function reconcileTransferExecutionAndCustody(
  request: TransferExecutionReconciliationRequest,
): TransferExecutionReconciliationReport {
  const issues: TransferExecutionIssue[] = [];
  const { transfer, custodyChains, dispositions, activeExclusiveClaims = [], peerTransfers = [] } =
    request;
  const tenantId = transfer.identity.tenantId;
  const transferId = transfer.identity.transferId;
  const dispatch = transfer.evidence.dispatch;

  // 1. Duplicate transfer / manifest / custodyRecord reference checks.
  let duplicateReferenceDetected = false;
  const seenCustodyRecordIds = new Set<string>();
  const seenChainIds = new Set<string>();
  const seenManifestForTransfer = new Set<string>();

  if (dispatch) {
    seenManifestForTransfer.add(dispatch.manifestId);
  }
  for (const peer of peerTransfers) {
    if (peer.transferId === transferId) {
      duplicateReferenceDetected = true;
      issues.push({
        code: TransferExecutionErrorCode.DuplicateTransfer,
        severity: 'blocking',
        message: `Duplicate transferId "${transferId}" detected in peer transfer references.`,
      });
    }
    if (peer.manifestId !== null && seenManifestForTransfer.has(peer.manifestId)) {
      duplicateReferenceDetected = true;
      issues.push({
        code: TransferExecutionErrorCode.DuplicateManifest,
        severity: 'blocking',
        message: `Duplicate manifestId "${peer.manifestId}" reused across transfers.`,
      });
    }
  }

  for (const chain of custodyChains) {
    if (seenChainIds.has(chain.chainId)) {
      duplicateReferenceDetected = true;
      issues.push({
        code: TransferExecutionErrorCode.DuplicateCustodyRecord,
        severity: 'blocking',
        message: `Duplicate custody chainId "${chain.chainId}" supplied.`,
      });
    }
    seenChainIds.add(chain.chainId);
    for (const rec of chain.records) {
      if (seenCustodyRecordIds.has(rec.custodyRecordId)) {
        duplicateReferenceDetected = true;
        issues.push({
          code: TransferExecutionErrorCode.DuplicateCustodyRecord,
          severity: 'blocking',
          message: `Duplicate custodyRecordId "${rec.custodyRecordId}" supplied.`,
        });
      }
      seenCustodyRecordIds.add(rec.custodyRecordId);
    }
  }

  // 2. Delegate core cross-model consistency strictly to P3.7.2-B.
  const consistency = validateTransferCustodyConsistency({
    transfer,
    custodyChains,
    dispositions,
    activeExclusiveClaims,
  });
  let doublePresenceDetected = false;
  if (!consistency.ok) {
    for (const v of consistency.violations) {
      if (v.code === CustodyErrorCode.ExclusiveClaimConflict) {
        doublePresenceDetected = true;
      }
      issues.push({
        code: v.code,
        severity: 'blocking',
        message: v.message,
        details: v.details,
      });
    }
  }

  // 3. Explicit multi-location presence check per allocation across activeExclusiveClaims.
  const locKindsByAlloc = new Map<string, Set<string>>();
  for (const claim of activeExclusiveClaims) {
    if (claim.tenantId !== tenantId) {
      issues.push({
        code: TransferExecutionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: `Exclusive custody claim "${claim.claimId}" tenantId mismatch.`,
      });
    }
    if (claim.vehicleRef !== null && claim.vehicleRef.tenantId !== tenantId) {
      issues.push({
        code: TransferExecutionErrorCode.VehicleTenantMismatch,
        severity: 'blocking',
        message: `Exclusive custody claim "${claim.claimId}" vehicleRef tenantId mismatch (NOTE-EFR-01).`,
      });
    }
    const allocKey = buildCustodyAllocationKey(claim.position);
    let kinds = locKindsByAlloc.get(allocKey);
    if (!kinds) {
      kinds = new Set<string>();
      locKindsByAlloc.set(allocKey, kinds);
    }
    kinds.add(claim.location.kind);
  }
  for (const [allocKey, kinds] of locKindsByAlloc.entries()) {
    const hasOrigin = kinds.has('origin_warehouse');
    const hasTransit = kinds.has('in_transit') || kinds.has('vehicle');
    const hasDest =
      kinds.has('destination_warehouse') ||
      kinds.has('receiving_inspection') ||
      kinds.has('quarantine');
    const bucketPresenceCount = (hasOrigin ? 1 : 0) + (hasTransit ? 1 : 0) + (hasDest ? 1 : 0);
    if (bucketPresenceCount > 1) {
      doublePresenceDetected = true;
      issues.push({
        code: TransferExecutionErrorCode.DoublePresenceDetected,
        severity: 'blocking',
        message: `Allocation ${allocKey} appears simultaneously across multiple lifecycle zones (${[...kinds].sort(compareStrings).join(', ')}).`,
      });
    }
  }

  // 4. Exact BigInt 4-stage flow accounting per position.
  const requestedByLine = new Map<TransferLineId, ScaledQuantity>();
  const lineMetaMap = new Map<TransferLineId, { productId: ProductId; requestedQty: ScaledQuantity }>();
  for (const line of transfer.lines) {
    const q = parseNonNeg(line.requestedQty) ?? asScaledQuantity(0n);
    requestedByLine.set(line.lineId, q);
    lineMetaMap.set(line.lineId, { productId: line.productId, requestedQty: q });
  }

  const posBuckets = new Map<
    string,
    {
      lineId: TransferLineId;
      productId: ProductId;
      trackingMode: TransferTrackingMode;
      batchId: BatchId | null;
      dispatched: ScaledQuantity;
      inTransit: ScaledQuantity;
      receivedAccounted: ScaledQuantity;
      accepted: ScaledQuantity;
      returned: ScaledQuantity;
      loss: ScaledQuantity;
      excess: ScaledQuantity;
      allBucketsSum: ScaledQuantity;
      discrepancyTypes: Set<ReceivingDiscrepancyType>;
      unresolvedCount: number;
      stages: Set<CustodyStage>;
    }
  >();

  const getOrCreatePos = (
    lineId: TransferLineId,
    productId: ProductId,
    trackingMode: TransferTrackingMode,
    batchId: BatchId | null,
  ) => {
    const key = buildDispatchedPositionKey(lineId, trackingMode, batchId);
    let rec = posBuckets.get(key);
    if (!rec) {
      rec = {
        lineId,
        productId,
        trackingMode,
        batchId,
        dispatched: asScaledQuantity(0n),
        inTransit: asScaledQuantity(0n),
        receivedAccounted: asScaledQuantity(0n),
        accepted: asScaledQuantity(0n),
        returned: asScaledQuantity(0n),
        loss: asScaledQuantity(0n),
        excess: asScaledQuantity(0n),
        allBucketsSum: asScaledQuantity(0n),
        discrepancyTypes: new Set(),
        unresolvedCount: 0,
        stages: new Set(),
      };
      posBuckets.set(key, rec);
    }
    return rec;
  };

  if (dispatch) {
    for (const dl of dispatch.dispatchedLines) {
      const rec = getOrCreatePos(dl.lineId, dl.productId, dl.trackingMode, dl.batchId);
      const q = parseNonNeg(dl.dispatchedQty) ?? asScaledQuantity(0n);
      rec.dispatched = checkedAdd(rec.dispatched, q) ?? rec.dispatched;
    }
  }

  for (const chain of custodyChains) {
    const rec = getOrCreatePos(
      chain.position.transferLineId,
      chain.position.productId,
      chain.position.trackingMode,
      chain.position.batchId,
    );
    rec.stages.add(chain.currentStage);
  }

  for (const d of dispositions) {
    const rec = getOrCreatePos(
      d.position.transferLineId,
      d.position.productId,
      d.position.trackingMode,
      d.position.batchId,
    );
    const inTransit = parseNonNeg(d.buckets.in_transit_unreceived) ?? asScaledQuantity(0n);
    const insp = parseNonNeg(d.buckets.received_pending_inspection) ?? asScaledQuantity(0n);
    const acc = parseNonNeg(d.buckets.accepted) ?? asScaledQuantity(0n);
    const quar = parseNonNeg(d.buckets.quarantined) ?? asScaledQuantity(0n);
    const rejRet = parseNonNeg(d.buckets.rejected_pending_return) ?? asScaledQuantity(0n);
    const ret = parseNonNeg(d.buckets.returned_verified_origin) ?? asScaledQuantity(0n);
    const loss = parseNonNeg(d.buckets.confirmed_loss) ?? asScaledQuantity(0n);

    rec.inTransit = checkedAdd(rec.inTransit, inTransit) ?? rec.inTransit;
    const rcvSum =
      checkedAdd(
        checkedAdd(insp, acc) ?? asScaledQuantity(0n),
        checkedAdd(quar, rejRet) ?? asScaledQuantity(0n),
      ) ?? asScaledQuantity(0n);
    rec.receivedAccounted = checkedAdd(rec.receivedAccounted, rcvSum) ?? rec.receivedAccounted;
    rec.accepted = checkedAdd(rec.accepted, acc) ?? rec.accepted;
    rec.returned = checkedAdd(rec.returned, ret) ?? rec.returned;
    rec.loss = checkedAdd(rec.loss, loss) ?? rec.loss;

    let bucketSum = asScaledQuantity(0n);
    for (const key of DISPOSITION_BUCKET_KEYS) {
      const bq = parseNonNeg(d.buckets[key]) ?? asScaledQuantity(0n);
      bucketSum = checkedAdd(bucketSum, bq) ?? bucketSum;
    }
    rec.allBucketsSum = checkedAdd(rec.allBucketsSum, bucketSum) ?? rec.allBucketsSum;

    for (const ex of d.excessDiscrepancies) {
      const eq = parseNonNeg(ex.excessQty) ?? asScaledQuantity(0n);
      rec.excess = checkedAdd(rec.excess, eq) ?? rec.excess;
      rec.discrepancyTypes.add('excess');
    }
    for (const disc of d.discrepancies) {
      rec.discrepancyTypes.add(disc.discrepancyType);
      if (disc.status !== 'resolved') {
        rec.unresolvedCount += 1;
      }
    }
  }

  let totalRequested = asScaledQuantity(0n);
  for (const q of requestedByLine.values()) {
    totalRequested = checkedAdd(totalRequested, q) ?? totalRequested;
  }

  // Sum dispatched per line for source-vs-dispatched variance.
  const dispatchedByLine = new Map<TransferLineId, ScaledQuantity>();
  for (const rec of posBuckets.values()) {
    const prev = dispatchedByLine.get(rec.lineId) ?? asScaledQuantity(0n);
    dispatchedByLine.set(rec.lineId, checkedAdd(prev, rec.dispatched) ?? prev);
  }

  let totalDispatched = asScaledQuantity(0n);
  let totalInTransit = asScaledQuantity(0n);
  let totalReceivedAccounted = asScaledQuantity(0n);
  let totalReturned = asScaledQuantity(0n);
  let totalLoss = asScaledQuantity(0n);
  let totalExcess = asScaledQuantity(0n);
  let totalUnresolved = 0;

  const positionFlows: TransferPositionFlowSummary[] = [];
  const sortedKeys = [...posBuckets.keys()].sort(compareStrings);
  for (const key of sortedKeys) {
    const rec = posBuckets.get(key)!;
    const lineReq = requestedByLine.get(rec.lineId) ?? asScaledQuantity(0n);
    const lineDisp = dispatchedByLine.get(rec.lineId) ?? asScaledQuantity(0n);
    const sourceVsDisp = subtractQuantity(lineReq, lineDisp);
    const dispVsCust = subtractQuantity(rec.dispatched, rec.allBucketsSum);
    const accountedNonTransit =
      checkedAdd(
        rec.receivedAccounted,
        checkedAdd(rec.returned, rec.loss) ?? asScaledQuantity(0n),
      ) ?? asScaledQuantity(0n);
    const inTransitVsReceived = subtractQuantity(
      rec.dispatched,
      checkedAdd(rec.inTransit, accountedNonTransit) ?? asScaledQuantity(0n),
    );

    if (dispVsCust !== 0n) {
      issues.push({
        code: TransferExecutionErrorCode.ConservationViolation,
        severity: 'blocking',
        message: `Position ${key} dispatched vs custody bucket variance is ${serializeScaledQuantity(dispVsCust)}.`,
      });
    }
    if (rec.excess > 0n || rec.unresolvedCount > 0 || rec.discrepancyTypes.size > 0) {
      issues.push({
        code: TransferExecutionErrorCode.DiscrepancyDetected,
        severity: rec.unresolvedCount > 0 ? 'blocking' : 'warning',
        message: `Position ${key} records discrepancies (${[...rec.discrepancyTypes].sort(compareStrings).join(', ') || 'none'}; unresolved=${rec.unresolvedCount}; excessExcluded=${serializeScaledQuantity(rec.excess)}).`,
      });
    }

    totalDispatched = checkedAdd(totalDispatched, rec.dispatched) ?? totalDispatched;
    totalInTransit = checkedAdd(totalInTransit, rec.inTransit) ?? totalInTransit;
    totalReceivedAccounted = checkedAdd(totalReceivedAccounted, rec.receivedAccounted) ?? totalReceivedAccounted;
    totalReturned = checkedAdd(totalReturned, rec.returned) ?? totalReturned;
    totalLoss = checkedAdd(totalLoss, rec.loss) ?? totalLoss;
    totalExcess = checkedAdd(totalExcess, rec.excess) ?? totalExcess;
    totalUnresolved += rec.unresolvedCount;

    positionFlows.push(
      Object.freeze({
        positionKey: key,
        lineId: rec.lineId,
        productId: rec.productId,
        trackingMode: rec.trackingMode,
        batchId: rec.batchId,
        requestedQty: serializeScaledQuantity(lineReq),
        dispatchedQty: serializeScaledQuantity(rec.dispatched),
        inTransitQty: serializeScaledQuantity(rec.inTransit),
        receivedAccountedQty: serializeScaledQuantity(rec.receivedAccounted),
        acceptedPendingAvailabilityQty: serializeScaledQuantity(rec.accepted),
        returnedVerifiedOriginQty: serializeScaledQuantity(rec.returned),
        confirmedLossQty: serializeScaledQuantity(rec.loss),
        excessExcludedQty: serializeScaledQuantity(rec.excess),
        sourceVsDispatchedVarianceQty: serializeScaledQuantity(sourceVsDisp),
        dispatchedVsCustodyVarianceQty: serializeScaledQuantity(dispVsCust),
        inTransitVsReceivedVarianceQty: serializeScaledQuantity(inTransitVsReceived),
        discrepancyTypes: Object.freeze([...rec.discrepancyTypes].sort(compareStrings)),
        unresolvedDiscrepancyCount: rec.unresolvedCount,
        currentCustodyStages: Object.freeze([...rec.stages].sort(compareStrings) as CustodyStage[]),
      }),
    );
  }

  // 5. Optional P3.7.3-G read-only passthrough diagnostic (zero competing engine).
  const p373DiagnosticReport = request.p373DiagnosticInput
    ? reconcileP373DomainState(request.p373DiagnosticInput)
    : null;

  const hasBlocking = issues.some((i) => i.severity === 'blocking');
  const conservationVerified =
    consistency.ok &&
    !hasBlocking &&
    positionFlows.every((p) => p.dispatchedVsCustodyVarianceQty === '0');

  return deepFreeze({
    ...TRANSFER_EXECUTION_NON_CLAIMS,
    status: hasBlocking ? 'discrepancy_detected' : 'consistent_non_posting',
    transferId,
    tenantId,
    transferStatus: transfer.status,
    conservationVerified,
    physicalHandoverProven: consistency.ok ? consistency.physicalHandoverProven : false,
    doublePresenceDetected,
    duplicateReferenceDetected,
    positionFlows,
    totals: {
      totalRequestedQty: serializeScaledQuantity(totalRequested),
      totalDispatchedQty: serializeScaledQuantity(totalDispatched),
      totalInTransitQty: serializeScaledQuantity(totalInTransit),
      totalReceivedAccountedQty: serializeScaledQuantity(totalReceivedAccounted),
      totalReturnedVerifiedOriginQty: serializeScaledQuantity(totalReturned),
      totalConfirmedLossQty: serializeScaledQuantity(totalLoss),
      totalExcessExcludedQty: serializeScaledQuantity(totalExcess),
      totalUnresolvedDiscrepancies: totalUnresolved,
    },
    issues: sortIssues(issues),
    p373DiagnosticReport,
  });
}
