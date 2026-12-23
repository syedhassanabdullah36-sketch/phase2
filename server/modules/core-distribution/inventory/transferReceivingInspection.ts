/**
 * P3.7.7 — Non-Mutating Receiving, Inspection & Exceptions Coordinator.
 *
 * ARCHITECTURAL BOUNDARIES (STRICT):
 * - Pure, deterministic, read-only/non-mutating coordination layer that
 *   composes existing canonical authorities WITHOUT duplicating them:
 *   - P3.7.2-A (`transferContracts.ts`): sole transfer lifecycle state machine
 *   - P3.7.2-B (`custodyContracts.ts`): sole custody, disposition, discrepancy,
 *     and transfer-to-custody consistency authority
 *   - P3.7.3-F (`securityTenantIsolationContracts.ts`): tenant isolation,
 *     RBAC, AI-mutation denial, and fail-closed `MW-GAP-10` warehouse access
 *   - P3.7.3-G (`reconciliationDiagnosticContracts.ts`): optional passthrough
 *     reconciliation diagnostics (zero second reconciliation engine)
 *   - P3.7.6 (`transferExecutionCustody.ts`): execution non-claims, open
 *     blockers, and transfer/custody reconciliation coordinator
 *   - P3.4 (`batchInventory.ts`): `deriveExpiryClassification`, batch ID and
 *     ISO date validation authority
 *   - Foundation (`quantity.ts`, `inventory.ts`, `security.ts`): exact BigInt
 *     scaled arithmetic (`QUANTITY_SCALE = 1000`) & governance constants
 * - ZERO inventory posting, ZERO ledger/reservation mutation, ZERO availability
 *   creation, ZERO second state machine, ZERO second reconciliation engine, and
 *   ZERO invented expiry/damage/shortage/excess/quarantine-release policies.
 * - P3.7.5 blockers remain strictly OPEN and ENFORCED:
 *   - Production Blocker A (no shared PostgreSQL ACID transaction boundary)
 *   - Production Blocker B (no durable persisted idempotency store)
 *   - HIGH-01 (direct-issue reservation policy unresolved)
 *   - `WAREHOUSE_POSTING_DISABLED` & `MW-GAP-10`
 * - Determinism: zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`.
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
import {
  applyDispositionCommand,
  CUSTODY_PERMISSIONS,
  CustodyErrorCode,
  type AllocationDispositionSnapshot,
  type CustodyChainSnapshot,
  type CustodyEvidenceRef,
  type CustodyPositionRef,
  type DispositionBucketKey,
  type ExclusiveCustodyClaim,
  type MoveDispositionCommand,
  type ReceivingDiscrepancyType,
} from '../../../../src/shared/custodyContracts.ts';
import { QUANTITY_SCALE } from '../../../../src/shared/constants.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from '../../../../src/shared/quantity.ts';
import type {
  P373ReconciliationDiagnosticInput,
  P373ReconciliationDiagnosticReport,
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
  SecurityIsolationErrorCode,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import {
  asTransferDiscrepancyId,
  TRANSFER_PERMISSIONS,
  transitionTransferState,
  type ConfirmFinalReceiptCommand,
  type DispatchManifestId,
  type RecordPartialReceiptCommand,
  type TransferAggregate,
  type TransferCommandId,
  type TransferDiscrepancyId,
  type TransferDispatchedLineRef,
  type TransferId,
  type TransferLifecycleStatus,
  type TransferLineId,
  type TransferReceiptEvidence,
  type TransferReceiptId,
  type TransferReceiptLineEvidence,
  type TransferReconciliationEvidence,
  type TransferReconciliationId,
  type TransferTrackingMode,
} from '../../../../src/shared/transferContracts.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';
import {
  OPEN_TRANSFER_EXECUTION_BLOCKERS,
  reconcileTransferExecutionAndCustody,
  TRANSFER_EXECUTION_NON_CLAIMS,
  type TransferExecutionNonClaims,
  type TransferExecutionReconciliationReport,
} from './transferExecutionCustody.ts';

// ---------------------------------------------------------------------------
// Constants, Non-Claims & Unresolved Owner Policies
// ---------------------------------------------------------------------------

export const RECEIVING_QUANTITY_SCALE = QUANTITY_SCALE;

export interface ReceivingInspectionNonClaims extends TransferExecutionNonClaims {
  readonly receivingIsInventoryPosting: false;
  readonly stockMarkedAvailable: false;
  readonly quarantinedStockAvailable: false;
  readonly rejectedStockAvailable: false;
  readonly shortageAutoResolved: false;
  readonly excessAutoResolved: false;
  readonly quarantineAutoReleased: false;
  readonly unresolvedOwnerPoliciesPreserved: true;
  readonly quantityScale: typeof QUANTITY_SCALE;
}

export const RECEIVING_INSPECTION_NON_CLAIMS: ReceivingInspectionNonClaims = Object.freeze({
  ...TRANSFER_EXECUTION_NON_CLAIMS,
  receivingIsInventoryPosting: false,
  stockMarkedAvailable: false,
  quarantinedStockAvailable: false,
  rejectedStockAvailable: false,
  shortageAutoResolved: false,
  excessAutoResolved: false,
  quarantineAutoReleased: false,
  unresolvedOwnerPoliciesPreserved: true,
  quantityScale: QUANTITY_SCALE,
});

export const OPEN_RECEIVING_BLOCKERS = OPEN_TRANSFER_EXECUTION_BLOCKERS;

export const UNRESOLVED_RECEIVING_OWNER_POLICIES = Object.freeze([
  'NEAR_EXPIRY_THRESHOLD_UNCONFIGURED_OWNER_POLICY',
  'RECEIVING_DAMAGE_ACCEPTANCE_AND_LIABILITY_POLICY',
  'RECEIVING_SHORTAGE_WRITEOFF_AND_CLAIM_POLICY',
  'RECEIVING_EXCESS_SEPARATE_WORKFLOW_POLICY',
  'QUARANTINE_RELEASE_AUTHORITY_POLICY',
  'EXPIRED_ON_ARRIVAL_DISPOSITION_POLICY',
  'HIGH_01_DIRECT_ISSUE_RESERVATION_POLICY_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_DURABLE_WAREHOUSE_RBAC_ALLOWLIST',
] as const);

export type UnresolvedReceivingOwnerPolicy =
  (typeof UNRESOLVED_RECEIVING_OWNER_POLICIES)[number];

// ---------------------------------------------------------------------------
// Typed Enums & Explicit Classification Registers
// ---------------------------------------------------------------------------

export enum ReceivingInspectionErrorCode {
  MalformedInput = 'RCV_MALFORMED_INPUT',
  Unauthorized = 'RCV_UNAUTHORIZED',
  WarehouseAccessDenied = 'RCV_WAREHOUSE_ACCESS_DENIED',
  TenantMismatch = 'RCV_TENANT_MISMATCH',
  WarehouseMismatch = 'RCV_WAREHOUSE_MISMATCH',
  InvalidTransferState = 'RCV_INVALID_TRANSFER_STATE',
  StaleRevision = 'RCV_STALE_REVISION',
  DuplicateReceivingRef = 'RCV_DUPLICATE_RECEIVING_REF',
  DuplicateBatchLine = 'RCV_DUPLICATE_BATCH_LINE',
  DuplicateExceptionId = 'RCV_DUPLICATE_EXCEPTION_ID',
  QuantityInvalid = 'RCV_QUANTITY_INVALID',
  QuantityExceeded = 'RCV_QUANTITY_EXCEEDED',
  ProductIdentityMismatch = 'RCV_PRODUCT_IDENTITY_MISMATCH',
  BatchIdentityMismatch = 'RCV_BATCH_IDENTITY_MISMATCH',
  MissingBatchIdentity = 'RCV_MISSING_BATCH_IDENTITY',
  ExpiryPolicyMissing = 'RCV_EXPIRY_POLICY_MISSING',
  ExpiredStock = 'RCV_EXPIRED_STOCK',
  ContradictoryInspection = 'RCV_CONTRADICTORY_INSPECTION',
  UnresolvedDiscrepancy = 'RCV_UNRESOLVED_DISCREPANCY',
  AutoReleaseForbidden = 'RCV_AUTO_RELEASE_FORBIDDEN',
  AutoResolutionForbidden = 'RCV_AUTO_RESOLUTION_FORBIDDEN',
  TransferTransitionRejected = 'RCV_TRANSFER_TRANSITION_REJECTED',
  DispositionTransitionRejected = 'RCV_DISPOSITION_TRANSITION_REJECTED',
  CustodyConsistencyFailed = 'RCV_CUSTODY_CONSISTENCY_FAILED',
}

/** All 10 explicit receiving discrepancy categories. */
export type ReceivingDiscrepancyCategory =
  | 'shortage'
  | 'excess'
  | 'damaged_stock'
  | 'expired_stock'
  | 'near_expiry_stock'
  | 'wrong_batch_or_product_identity'
  | 'missing_batch_identity'
  | 'quarantined_stock'
  | 'unresolved_inspection'
  | 'other_documented_discrepancy';

export const RECEIVING_DISCREPANCY_CATEGORIES: readonly ReceivingDiscrepancyCategory[] =
  Object.freeze([
    'shortage',
    'excess',
    'damaged_stock',
    'expired_stock',
    'near_expiry_stock',
    'wrong_batch_or_product_identity',
    'missing_batch_identity',
    'quarantined_stock',
    'unresolved_inspection',
    'other_documented_discrepancy',
  ]);

/** All 5 explicit inspection outcomes. */
export type InspectionOutcome =
  | 'accepted'
  | 'accepted_with_discrepancy'
  | 'quarantined'
  | 'rejected'
  | 'pending_inspection';

export const INSPECTION_OUTCOMES: readonly InspectionOutcome[] = Object.freeze([
  'accepted',
  'accepted_with_discrepancy',
  'quarantined',
  'rejected',
  'pending_inspection',
]);

export type ExceptionResolutionStatus =
  | 'open'
  | 'pending_owner_policy'
  | 'pending_approval'
  | 'resolved';

export interface ReceivingIssue {
  readonly code: ReceivingInspectionErrorCode | CustodyErrorCode | string;
  readonly severity: 'blocking' | 'warning';
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface EvidenceProvenance {
  readonly verifiedEvidence: readonly string[];
  readonly callerAssumptions: readonly string[];
}

// ---------------------------------------------------------------------------
// Receiving Exception Record (Auditable, Non-Mutating)
// ---------------------------------------------------------------------------

export interface ReceivingExceptionRecord {
  readonly exceptionId: string;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId | null;
  readonly receivingSessionId: string;
  readonly receiptId: TransferReceiptId;
  readonly lineId: TransferLineId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly category: ReceivingDiscrepancyCategory;
  /** Exact scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly expectedQty: string;
  /** Exact scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly observedQty: string;
  /** Exact signed difference `observedQty - expectedQty`. */
  readonly varianceQty: string;
  readonly evidenceRef: string;
  readonly reason: string;
  readonly inspectionOutcome: InspectionOutcome;
  readonly resolutionStatus: ExceptionResolutionStatus;
  readonly resolutionRef: string | null;
  readonly recordedBy: ActorId;
  readonly recordedAt: string;
  /** Explicit non-claims on every exception record. */
  readonly availableForStock: false;
  readonly autoResolved: false;
  readonly isPolicyDependent: boolean;
  readonly mappedCustodyDiscrepancyType: ReceivingDiscrepancyType | null;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now, Zero Math.random, Zero localeCompare)
// ---------------------------------------------------------------------------

const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const ZERO = asScaledQuantity(0n);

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

function isNonEmptyString(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && raw === raw.trim();
}

function isValidIsoTimestamp(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) return false;
  return !Number.isNaN(Date.parse(raw));
}

function parseNonNegativeQty(raw: unknown): ScaledQuantity | null {
  if (typeof raw !== 'string') return null;
  const res = parseInventoryScaledQuantity(raw);
  if (!res.valid) return null;
  if (res.value < ZERO || res.value > MAX_INVENTORY_SCALED_QUANTITY) return null;
  return res.value;
}

function parsePositiveQty(raw: unknown): ScaledQuantity | null {
  const q = parseNonNegativeQty(raw);
  if (q === null || q === ZERO) return null;
  return q;
}

function checkedAdd(a: ScaledQuantity, b: ScaledQuantity): ScaledQuantity | null {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < ZERO) return null;
  return sum;
}

function positionKey(lineId: string, productId: string, batchId: string | null): string {
  return `${lineId}::${productId}::${batchId ?? '__NON_BATCH__'}`;
}

function mapCategoryToCustodyType(
  category: ReceivingDiscrepancyCategory,
): ReceivingDiscrepancyType | null {
  switch (category) {
    case 'shortage':
      return 'shortage';
    case 'excess':
      return 'excess';
    case 'damaged_stock':
      return 'damage';
    case 'expired_stock':
      return 'expired_on_arrival';
    case 'wrong_batch_or_product_identity':
      return 'wrong_batch';
    case 'quarantined_stock':
      return 'rejected_quality';
    case 'near_expiry_stock':
    case 'missing_batch_identity':
    case 'unresolved_inspection':
    case 'other_documented_discrepancy':
      return null;
  }
}

function evaluateReceivingAuth(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly requiredPermission: PermissionCode;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
}): ReceivingIssue | null {
  const evalRes = evaluateP373TenantAndAccessScope({
    principal: params.principal,
    tenantContext: params.tenantContext,
    targetTenantId: params.targetTenantId,
    requiredPermission: params.requiredPermission,
    isStateMutating: true,
    warehouseAccessGrant: params.warehouseAccessGrant ?? undefined,
    allowLegacyUnassignedAccess: false,
  });

  if (!evalRes.allowed) {
    const firstIssue = evalRes.issues[0];
    const code =
      firstIssue?.code === SecurityIsolationErrorCode.WarehouseAccessUnavailable ||
      firstIssue?.code === SecurityIsolationErrorCode.WarehouseAccessDenied
        ? ReceivingInspectionErrorCode.WarehouseAccessDenied
        : firstIssue?.code === SecurityIsolationErrorCode.CrossTenantDenied
          ? ReceivingInspectionErrorCode.TenantMismatch
          : ReceivingInspectionErrorCode.Unauthorized;
    return Object.freeze({
      code,
      severity: 'blocking' as const,
      message: firstIssue?.message ?? 'Receiving/inspection authorization denied (fail-closed).',
      details: {
        securityCode: firstIssue?.code ?? 'DENIED',
        destinationWarehouseId: params.destinationWarehouseId,
      },
    });
  }

  // Verify the authorized warehouse allowlist explicitly covers destinationWarehouseId.
  const allowedSet = new Set(evalRes.authorizedWarehouseIds);
  if (
    !params.warehouseAccessGrant ||
    params.warehouseAccessGrant.status !== 'explicit_allowlist' ||
    params.warehouseAccessGrant.tenantId !== params.targetTenantId ||
    !allowedSet.has(params.destinationWarehouseId)
  ) {
    return Object.freeze({
      code: ReceivingInspectionErrorCode.WarehouseAccessDenied,
      severity: 'blocking' as const,
      message: `WarehouseAccessGrant does not authorize destination warehouse "${params.destinationWarehouseId}".`,
      details: { destinationWarehouseId: params.destinationWarehouseId },
    });
  }

  return null;
}

function validateTransferAndDestination(params: {
  readonly transfer: TransferAggregate;
  readonly expectedTenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly sourceWarehouseId?: WarehouseId;
}): ReceivingIssue[] {
  const issues: ReceivingIssue[] = [];
  const { transfer, expectedTenantId, destinationWarehouseId, sourceWarehouseId } = params;

  if (transfer.identity.tenantId !== expectedTenantId) {
    issues.push(
      Object.freeze({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: 'Transfer tenantId does not match receiving tenantId.',
        details: {
          transferTenantId: transfer.identity.tenantId,
          receivingTenantId: expectedTenantId,
        },
      }),
    );
  }

  if (
    transfer.identity.sourceWarehouse.tenantId !== transfer.identity.tenantId ||
    transfer.identity.destinationWarehouse.tenantId !== transfer.identity.tenantId
  ) {
    issues.push(
      Object.freeze({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: 'Transfer warehouse attribution tenantId mismatch detected.',
      }),
    );
  }

  if (
    transfer.identity.sourceWarehouse.warehouseId ===
    transfer.identity.destinationWarehouse.warehouseId
  ) {
    issues.push(
      Object.freeze({
        code: ReceivingInspectionErrorCode.WarehouseMismatch,
        severity: 'blocking',
        message: 'Transfer source and destination warehouseId must be distinct.',
      }),
    );
  }

  if (transfer.identity.destinationWarehouse.warehouseId !== destinationWarehouseId) {
    issues.push(
      Object.freeze({
        code: ReceivingInspectionErrorCode.WarehouseMismatch,
        severity: 'blocking',
        message: `Receiving destination warehouse "${destinationWarehouseId}" does not match transfer destination warehouse "${transfer.identity.destinationWarehouse.warehouseId}".`,
        details: {
          expectedDestinationWarehouseId: transfer.identity.destinationWarehouse.warehouseId,
          suppliedDestinationWarehouseId: destinationWarehouseId,
        },
      }),
    );
  }

  if (
    sourceWarehouseId !== undefined &&
    transfer.identity.sourceWarehouse.warehouseId !== sourceWarehouseId
  ) {
    issues.push(
      Object.freeze({
        code: ReceivingInspectionErrorCode.WarehouseMismatch,
        severity: 'blocking',
        message: `Receiving line source warehouse "${sourceWarehouseId}" does not match transfer source warehouse "${transfer.identity.sourceWarehouse.warehouseId}".`,
        details: {
          expectedSourceWarehouseId: transfer.identity.sourceWarehouse.warehouseId,
          suppliedSourceWarehouseId: sourceWarehouseId,
        },
      }),
    );
  }

  return issues;
}

function isReceivableTransferStatus(status: TransferLifecycleStatus): boolean {
  return status === 'IN_TRANSIT' || status === 'PARTIALLY_RECEIVED';
}

function computePriorReceivedByPosition(
  receipts: readonly TransferReceiptEvidence[],
): ReadonlyMap<string, ScaledQuantity> {
  const totals = new Map<string, ScaledQuantity>();
  for (const receipt of receipts) {
    for (const line of receipt.lines) {
      const a = parseNonNegativeQty(line.acceptedQty) ?? ZERO;
      const q = parseNonNegativeQty(line.quarantinedQty) ?? ZERO;
      const r = parseNonNegativeQty(line.rejectedOnArrivalQty) ?? ZERO;
      const sum1 = addQuantity(a, q);
      const lineTotal = addQuantity(sum1, r);
      const key = positionKey(line.lineId, line.productId, line.batchId);
      const prev = totals.get(key) ?? ZERO;
      totals.set(key, addQuantity(prev, lineTotal));
    }
  }
  return totals;
}

// ---------------------------------------------------------------------------
// A. Receiving Session Coordination
// ---------------------------------------------------------------------------

export interface ReceivingExpiryPolicyInput {
  readonly businessDate: string;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
  /** Caller-configured threshold, or `null` when owner policy is unconfigured. */
  readonly nearExpiryThresholdDays: number | null;
}

export interface ReceivingExceptionAnnotation {
  readonly exceptionId: string;
  readonly category: ReceivingDiscrepancyCategory;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly affectedQty: string;
  readonly evidenceRef: string;
  readonly reason: string;
  readonly resolutionStatus?: ExceptionResolutionStatus;
  readonly resolutionRef?: string | null;
}

export interface ReceivingLineInput {
  readonly receiptLineId: string;
  readonly lineId: TransferLineId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly trackingMode: TransferTrackingMode;
  readonly productId: ProductId;
  /** Must be non-null for `batch_tracked` and `null` for `non_batch`. */
  readonly batchId: BatchId | null;
  readonly batchTenantId?: TenantId;
  readonly batchLifecycleStatus?: BatchLifecycleStatus;
  readonly expiryDate: string | null;
  /** Exact non-negative scaled integer strings (`QUANTITY_SCALE = 1000`). */
  readonly acceptedQty: string;
  readonly acceptedWithDiscrepancyQty?: string;
  readonly quarantinedQty: string;
  readonly rejectedOnArrivalQty: string;
  readonly pendingInspectionQty?: string;
  /** Explicit excess quantity observed physically — isolated outside dispatched qty. */
  readonly excessQty?: string;
  /** Explicit shortage quantity reported on this line — never auto-resolved. */
  readonly shortageQty?: string;
  readonly inspectionOutcome: InspectionOutcome;
  readonly inspectionEvidenceRef: string;
  readonly reason?: string | null;
  readonly discrepancyRefs?: readonly TransferDiscrepancyId[];
  readonly exceptions?: readonly ReceivingExceptionAnnotation[];
  /** Explicit opt-in flag when attempting to auto-resolve shortage/excess (always blocked). */
  readonly attemptAutoResolve?: boolean;
}

export interface ReceivingSessionRequest {
  readonly receivingSessionId: string;
  readonly receiptId: TransferReceiptId;
  readonly commandId: TransferCommandId;
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly occurredAt: string;
  readonly expectedRevision: number;
  readonly transfer: TransferAggregate;
  readonly lines: readonly ReceivingLineInput[];
  readonly mode: 'partial' | 'final';
  readonly note: string | null;
  /** Caller-supplied history to detect duplicate references (in-memory only). */
  readonly existingReceivingSessionIds?: readonly string[];
  readonly existingReceiptIds?: readonly TransferReceiptId[];
  /** Optional P3.4 expiry policy evidence (never invents missing threshold). */
  readonly expiryPolicy?: ReceivingExpiryPolicyInput | null;
  /** Optional custody snapshots checked for tenant/consistency alignment. */
  readonly custodyChains?: readonly CustodyChainSnapshot[];
  readonly dispositions?: readonly AllocationDispositionSnapshot[];
  /** Required only for `mode: 'final'`. */
  readonly reconciliationRef?: TransferReconciliationId | null;
  readonly resolvedDiscrepancyRefs?: readonly TransferDiscrepancyId[];
  /** Optional caller claim to suppress unresolved discrepancy check (always rejected). */
  readonly claimAllResolved?: boolean;
}

export interface ReceivingLineVerification {
  readonly receiptLineId: string;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly trackingMode: TransferTrackingMode;
  readonly batchId: BatchId | null;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly dispatchedQty: string;
  readonly previouslyReceivedQty: string;
  readonly observedAccountedQty: string;
  readonly acceptedQty: string;
  readonly acceptedWithDiscrepancyQty: string;
  readonly quarantinedQty: string;
  readonly rejectedOnArrivalQty: string;
  readonly pendingInspectionQty: string;
  readonly remainingInTransitQty: string;
  readonly shortageQty: string;
  readonly excessIsolatedQty: string;
  readonly expiryDate: string | null;
  readonly expiryClassification: ExpiryClassification | 'unconfigured_policy' | 'not_evaluated';
  readonly inspectionOutcome: InspectionOutcome;
  readonly valid: boolean;
}

export interface ReceivingSessionTotals {
  readonly totalDispatchedQty: string;
  readonly totalPreviouslyReceivedQty: string;
  readonly totalObservedAccountedQty: string;
  readonly totalAcceptedQty: string;
  readonly totalAcceptedWithDiscrepancyQty: string;
  readonly totalQuarantinedQty: string;
  readonly totalRejectedOnArrivalQty: string;
  readonly totalPendingInspectionQty: string;
  readonly totalRemainingInTransitQty: string;
  readonly totalShortageQty: string;
  readonly totalExcessIsolatedQty: string;
  readonly unresolvedExceptionCount: number;
}

export interface ReceivingSessionResult extends ReceivingInspectionNonClaims {
  readonly ok: boolean;
  readonly receivingSessionId: string;
  readonly receiptId: TransferReceiptId;
  readonly transferId: TransferId;
  readonly tenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly mode: 'partial' | 'final';
  readonly nextTransferAggregate: TransferAggregate | null;
  readonly nextTransferStatus: TransferLifecycleStatus;
  readonly lineVerifications: readonly ReceivingLineVerification[];
  readonly exceptions: readonly ReceivingExceptionRecord[];
  readonly totals: ReceivingSessionTotals;
  readonly provenance: EvidenceProvenance;
  readonly unresolvedOwnerPolicies: readonly UnresolvedReceivingOwnerPolicy[];
  readonly issues: readonly ReceivingIssue[];
}

function emptySessionTotals(): ReceivingSessionTotals {
  return Object.freeze({
    totalDispatchedQty: '0',
    totalPreviouslyReceivedQty: '0',
    totalObservedAccountedQty: '0',
    totalAcceptedQty: '0',
    totalAcceptedWithDiscrepancyQty: '0',
    totalQuarantinedQty: '0',
    totalRejectedOnArrivalQty: '0',
    totalPendingInspectionQty: '0',
    totalRemainingInTransitQty: '0',
    totalShortageQty: '0',
    totalExcessIsolatedQty: '0',
    unresolvedExceptionCount: 0,
  });
}

function rejectSession(
  request: ReceivingSessionRequest,
  issues: readonly ReceivingIssue[],
  extras?: {
    readonly lineVerifications?: readonly ReceivingLineVerification[];
    readonly exceptions?: readonly ReceivingExceptionRecord[];
    readonly totals?: ReceivingSessionTotals;
    readonly provenance?: EvidenceProvenance;
  },
): ReceivingSessionResult {
  return Object.freeze({
    ...RECEIVING_INSPECTION_NON_CLAIMS,
    ok: false,
    receivingSessionId: request.receivingSessionId,
    receiptId: request.receiptId,
    transferId: request.transfer.identity.transferId,
    tenantId: request.tenantId,
    destinationWarehouseId: request.destinationWarehouseId,
    mode: request.mode,
    nextTransferAggregate: null,
    nextTransferStatus: request.transfer.status,
    lineVerifications: Object.freeze([...(extras?.lineVerifications ?? [])]),
    exceptions: Object.freeze([...(extras?.exceptions ?? [])]),
    totals: extras?.totals ?? emptySessionTotals(),
    provenance:
      extras?.provenance ??
      Object.freeze({
        verifiedEvidence: Object.freeze(['transfer.identity', 'transfer.status']),
        callerAssumptions: Object.freeze(['caller.receivingSessionRequest']),
      }),
    unresolvedOwnerPolicies: UNRESOLVED_RECEIVING_OWNER_POLICIES,
    issues: Object.freeze([...issues]),
  });
}

/**
 * Pure, deterministic receiving session coordinator.
 *
 * Verifies receiver authorization (`MW-GAP-10`), tenant & destination warehouse
 * ownership, transfer lifecycle state (`IN_TRANSIT` / `PARTIALLY_RECEIVED`),
 * duplicate session/receipt/batch claims, batch-level identity & expiry rules
 * (via P3.4), exact `BigInt` quantity conservation (`QUANTITY_SCALE = 1000`),
 * exception classification (all 10 explicit categories), and delegates final
 * lifecycle transitions strictly to P3.7.2-A `transitionTransferState`.
 *
 * NEVER posts inventory, mutates reservations, or establishes availability.
 */
export function evaluateReceivingSession(
  request: ReceivingSessionRequest,
): ReceivingSessionResult {
  const issues: ReceivingIssue[] = [];
  const exceptions: ReceivingExceptionRecord[] = [];
  const verifiedEvidence: string[] = [];
  const callerAssumptions: string[] = [
    'caller.occurredAt (no trusted server clock)',
    'caller.existingReceivingSessionIds (no durable idempotency store)',
    'caller.warehouseAccessGrant (MW-GAP-10)',
  ];

  // 1. Basic structural validation
  if (!isPlainObject(request)) {
    throw new Error('ReceivingSessionRequest must be a plain object.');
  }
  if (!isNonEmptyString(request.receivingSessionId)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'receivingSessionId must be a non-empty trimmed string.',
    });
  }
  if (!isNonEmptyString(request.receiptId)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'receiptId must be a non-empty trimmed string.',
    });
  }
  if (!isNonEmptyString(request.commandId)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'commandId must be a non-empty trimmed string.',
    });
  }
  if (!isNonEmptyString(request.manifestId)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'manifestId must be a non-empty trimmed string.',
    });
  }
  if (!isValidIsoTimestamp(request.occurredAt)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'occurredAt must be a valid ISO-8601 timestamp with timezone.',
    });
  }
  if (request.mode !== 'partial' && request.mode !== 'final') {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'mode must be "partial" or "final".',
    });
  }
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'Receiving session must include at least one receiving line.',
    });
  }
  if (issues.length > 0) {
    return rejectSession(request, issues);
  }

  // 2. Receiver authorization & fail-closed MW-GAP-10 warehouse grant check
  const authIssue = evaluateReceivingAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.tenantId,
    destinationWarehouseId: request.destinationWarehouseId,
    requiredPermission: TRANSFER_PERMISSIONS.RECEIVE,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });
  if (authIssue) {
    return rejectSession(request, [authIssue]);
  }
  verifiedEvidence.push('security.principal.authenticated', 'security.warehouseAccessGrant.checked');

  // 3. Transfer tenant & destination warehouse identity checks
  issues.push(
    ...validateTransferAndDestination({
      transfer: request.transfer,
      expectedTenantId: request.tenantId,
      destinationWarehouseId: request.destinationWarehouseId,
    }),
  );

  // Check optional custody chains and dispositions belong to same tenant/transfer
  for (const chain of request.custodyChains ?? []) {
    if (chain.tenantId !== request.tenantId) {
      issues.push({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: 'Custody chain tenantId does not match receiving tenantId.',
        details: { chainTenantId: chain.tenantId, receivingTenantId: request.tenantId },
      });
    } else if (chain.transferId !== request.transfer.identity.transferId) {
      issues.push({
        code: ReceivingInspectionErrorCode.CustodyConsistencyFailed,
        severity: 'blocking',
        message: 'Custody chain transferId does not match receiving transferId.',
      });
    } else {
      verifiedEvidence.push(`custody.chain:${chain.manifestId}`);
    }
  }
  for (const disp of request.dispositions ?? []) {
    if (disp.tenantId !== request.tenantId) {
      issues.push({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: 'Disposition snapshot tenantId does not match receiving tenantId.',
      });
    } else if (disp.transferId !== request.transfer.identity.transferId) {
      issues.push({
        code: ReceivingInspectionErrorCode.CustodyConsistencyFailed,
        severity: 'blocking',
        message: 'Disposition snapshot transferId does not match receiving transferId.',
      });
    }
  }

  // 4. Transfer state & revision checks
  if (!isReceivableTransferStatus(request.transfer.status)) {
    issues.push({
      code: ReceivingInspectionErrorCode.InvalidTransferState,
      severity: 'blocking',
      message: `Transfer in state "${request.transfer.status}" cannot accept receiving sessions (requires IN_TRANSIT or PARTIALLY_RECEIVED).`,
      details: { transferStatus: request.transfer.status },
    });
  }
  if (request.expectedRevision !== request.transfer.revision) {
    issues.push({
      code: ReceivingInspectionErrorCode.StaleRevision,
      severity: 'blocking',
      message: `Stale expectedRevision ${request.expectedRevision}; current transfer revision is ${request.transfer.revision}.`,
      details: {
        expectedRevision: request.expectedRevision,
        currentRevision: request.transfer.revision,
      },
    });
  }

  const dispatch = request.transfer.evidence.dispatch;
  if (!dispatch) {
    issues.push({
      code: ReceivingInspectionErrorCode.InvalidTransferState,
      severity: 'blocking',
      message: 'Transfer is missing finalized dispatch manifest evidence.',
    });
    return rejectSession(request, issues);
  }
  if (dispatch.manifestId !== request.manifestId) {
    issues.push({
      code: ReceivingInspectionErrorCode.CustodyConsistencyFailed,
      severity: 'blocking',
      message: `Receiving manifestId "${request.manifestId}" does not match dispatched manifestId "${dispatch.manifestId}".`,
    });
  } else {
    verifiedEvidence.push(`transfer.dispatch:${dispatch.manifestId}`);
  }

  // 5. Duplicate receiving session & receipt reference checks (in-memory only)
  if (
    request.existingReceivingSessionIds &&
    request.existingReceivingSessionIds.includes(request.receivingSessionId)
  ) {
    issues.push({
      code: ReceivingInspectionErrorCode.DuplicateReceivingRef,
      severity: 'blocking',
      message: `Duplicate receivingSessionId "${request.receivingSessionId}" detected.`,
      details: { receivingSessionId: request.receivingSessionId },
    });
  }
  const existingReceiptSet = new Set<string>([
    ...request.transfer.receipts.map((r) => r.receiptId),
    ...(request.existingReceiptIds ?? []),
  ]);
  if (existingReceiptSet.has(request.receiptId)) {
    issues.push({
      code: ReceivingInspectionErrorCode.DuplicateReceivingRef,
      severity: 'blocking',
      message: `Duplicate receiptId "${request.receiptId}" detected.`,
      details: { receiptId: request.receiptId },
    });
  }

  if (request.expiryPolicy) {
    callerAssumptions.push(`caller.expiryPolicy.businessDate=${request.expiryPolicy.businessDate}`);
    if (request.expiryPolicy.nearExpiryThresholdDays === null) {
      callerAssumptions.push('ownerPolicy.nearExpiryThresholdDays=UNCONFIGURED');
    } else {
      verifiedEvidence.push(
        `policy.nearExpiryThresholdDays=${request.expiryPolicy.nearExpiryThresholdDays}`,
      );
    }
  } else {
    callerAssumptions.push('caller.expiryPolicy=ABSENT (near-expiry not inferred)');
  }

  if (issues.length > 0) {
    return rejectSession(request, issues, {
      provenance: Object.freeze({
        verifiedEvidence: Object.freeze(verifiedEvidence),
        callerAssumptions: Object.freeze(callerAssumptions),
      }),
    });
  }

  // 6. Build dispatched line index & prior received totals
  const dispatchedMap = new Map<string, TransferDispatchedLineRef>();
  const dispatchedByLineProduct = new Map<string, TransferDispatchedLineRef[]>();
  let totalDispatched = ZERO;

  for (const dLine of dispatch.dispatchedLines) {
    const qty = parsePositiveQty(dLine.dispatchedQty);
    if (qty === null) {
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: `Invalid dispatched quantity on line "${dLine.lineId}".`,
      });
      continue;
    }
    const nextTotal = checkedAdd(totalDispatched, qty);
    if (nextTotal === null) {
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: 'Total dispatched quantity overflowed safe BigInt range.',
      });
      continue;
    }
    totalDispatched = nextTotal;
    dispatchedMap.set(positionKey(dLine.lineId, dLine.productId, dLine.batchId), dLine);
    const lpKey = `${dLine.lineId}::${dLine.productId}`;
    const bucket = dispatchedByLineProduct.get(lpKey) ?? [];
    bucket.push(dLine);
    dispatchedByLineProduct.set(lpKey, bucket);
  }

  const priorReceived = computePriorReceivedByPosition(request.transfer.receipts);
  let totalPreviouslyReceived = ZERO;
  for (const v of priorReceived.values()) {
    const next = checkedAdd(totalPreviouslyReceived, v);
    if (next !== null) totalPreviouslyReceived = next;
  }

  // 7. Validate each receiving line (batch, warehouse, qty, expiry, exceptions)
  const seenReceiptLineIds = new Set<string>();
  const seenBatchClaims = new Set<string>();
  const seenExceptionIds = new Set<string>();
  const lineVerifications: ReceivingLineVerification[] = [];
  const receiptLinesForCommand: TransferReceiptLineEvidence[] = [];
  const lineAccountedNowByPos = new Map<string, ScaledQuantity>();

  let totalObservedAccounted = ZERO;
  let totalAccepted = ZERO;
  let totalAcceptedWithDiscrepancy = ZERO;
  let totalQuarantined = ZERO;
  let totalRejectedOnArrival = ZERO;
  let totalPendingInspection = ZERO;
  let totalShortage = ZERO;
  let totalExcessIsolated = ZERO;

  let syntheticExcCounter = 0;
  const nextSyntheticExcId = (prefix: string): string => {
    syntheticExcCounter += 1;
    return `${request.receivingSessionId}-${prefix}-${syntheticExcCounter}`;
  };

  for (const line of request.lines) {
    let lineValid = true;
    const lineDiscrepancyRefs = new Set<TransferDiscrepancyId>(line.discrepancyRefs ?? []);

    if (!isNonEmptyString(line.receiptLineId)) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.MalformedInput,
        severity: 'blocking',
        message: 'receiptLineId must be a non-empty string.',
      });
    } else if (seenReceiptLineIds.has(line.receiptLineId)) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.DuplicateBatchLine,
        severity: 'blocking',
        message: `Duplicate receiptLineId "${line.receiptLineId}" in receiving session.`,
      });
    } else {
      seenReceiptLineIds.add(line.receiptLineId);
    }

    if (line.attemptAutoResolve === true) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.AutoResolutionForbidden,
        severity: 'blocking',
        message: 'Shortages and excesses cannot be automatically resolved during receiving.',
      });
    }

    // Source/destination warehouse check per line
    if (line.destinationWarehouseId !== request.destinationWarehouseId) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.WarehouseMismatch,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" destinationWarehouseId mismatch.`,
      });
    }
    if (line.sourceWarehouseId !== request.transfer.identity.sourceWarehouse.warehouseId) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.WarehouseMismatch,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" sourceWarehouseId mismatch.`,
      });
    }
    if (line.batchTenantId !== undefined && line.batchTenantId !== request.tenantId) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" batchTenantId does not match receiving tenantId.`,
      });
    }

    // Check tracking mode / batch identity completeness
    if (line.trackingMode === 'batch_tracked') {
      if (line.batchId === null || !isNonEmptyString(line.batchId)) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.MissingBatchIdentity,
          severity: 'blocking',
          message: `Batch-tracked receiving line "${line.receiptLineId}" is missing batchId.`,
        });
        exceptions.push(
          Object.freeze({
            exceptionId: nextSyntheticExcId('missing-batch'),
            transferId: request.transfer.identity.transferId,
            manifestId: dispatch.manifestId,
            receivingSessionId: request.receivingSessionId,
            receiptId: request.receiptId,
            lineId: line.lineId,
            productId: line.productId,
            batchId: null,
            category: 'missing_batch_identity',
            expectedQty: '0',
            observedQty: '0',
            varianceQty: '0',
            evidenceRef: isNonEmptyString(line.inspectionEvidenceRef)
              ? line.inspectionEvidenceRef
              : 'MISSING',
            reason: 'Batch-tracked receiving line omitted required batch identity.',
            inspectionOutcome: line.inspectionOutcome,
            resolutionStatus: 'open',
            resolutionRef: null,
            recordedBy: request.principal.actorId,
            recordedAt: request.occurredAt,
            availableForStock: false,
            autoResolved: false,
            isPolicyDependent: false,
            mappedCustodyDiscrepancyType: null,
          }),
        );
      } else {
        const bIdRes = validateBatchIdentifierStrict(line.batchId, 'batchId');
        if (!bIdRes.valid) {
          lineValid = false;
          issues.push({
            code: ReceivingInspectionErrorCode.BatchIdentityMismatch,
            severity: 'blocking',
            message: bIdRes.message,
          });
        }
      }
    } else if (line.trackingMode === 'non_batch') {
      if (line.batchId !== null) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.BatchIdentityMismatch,
          severity: 'blocking',
          message: `Non-batch receiving line "${line.receiptLineId}" must have batchId = null.`,
        });
      }
    } else {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.MalformedInput,
        severity: 'blocking',
        message: `Invalid trackingMode "${String(line.trackingMode)}".`,
      });
    }

    // Duplicate batch claim prevention (never silently merge batches)
    const claimKey = positionKey(line.lineId, line.productId, line.batchId);
    if (seenBatchClaims.has(claimKey)) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.DuplicateBatchLine,
        severity: 'blocking',
        message: `Duplicate receiving claim for position "${claimKey}"; batches must never be merged silently.`,
        details: { positionKey: claimKey },
      });
    } else {
      seenBatchClaims.add(claimKey);
    }

    // Match against dispatched transfer line
    const dispatchedLine = dispatchedMap.get(claimKey);
    if (!dispatchedLine) {
      lineValid = false;
      const matchingLineOnly = dispatch.dispatchedLines.filter((d) => d.lineId === line.lineId);
      const isProductMismatch =
        matchingLineOnly.length > 0 &&
        matchingLineOnly.every((d) => d.productId !== line.productId);
      const code = isProductMismatch
        ? ReceivingInspectionErrorCode.ProductIdentityMismatch
        : ReceivingInspectionErrorCode.BatchIdentityMismatch;
      issues.push({
        code,
        severity: 'blocking',
        message: isProductMismatch
          ? `Received product "${line.productId}" does not match dispatched product for line "${line.lineId}".`
          : `Received batch/product identity "${claimKey}" does not match any dispatched transfer position.`,
        details: { lineId: line.lineId, productId: line.productId, batchId: line.batchId },
      });
      exceptions.push(
        Object.freeze({
          exceptionId: nextSyntheticExcId('wrong-identity'),
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: 'wrong_batch_or_product_identity',
          expectedQty: '0',
          observedQty: '0',
          varianceQty: '0',
          evidenceRef: isNonEmptyString(line.inspectionEvidenceRef)
            ? line.inspectionEvidenceRef
            : 'MISSING',
          reason: isProductMismatch
            ? 'Received product identity does not match dispatched manifest line.'
            : 'Received batch identity does not match dispatched manifest line.',
          inspectionOutcome: line.inspectionOutcome,
          resolutionStatus: 'open',
          resolutionRef: null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: false,
          mappedCustodyDiscrepancyType: 'wrong_batch',
        }),
      );
    }

    // Parse all quantities strictly using QUANTITY_SCALE = 1000 BigInt primitives
    const accepted = parseNonNegativeQty(line.acceptedQty);
    const acceptedWithDisc = parseNonNegativeQty(line.acceptedWithDiscrepancyQty ?? '0');
    const quarantined = parseNonNegativeQty(line.quarantinedQty);
    const rejected = parseNonNegativeQty(line.rejectedOnArrivalQty);
    const pendingInsp = parseNonNegativeQty(line.pendingInspectionQty ?? '0');
    const excess = parseNonNegativeQty(line.excessQty ?? '0');
    const shortage = parseNonNegativeQty(line.shortageQty ?? '0');

    if (
      accepted === null ||
      acceptedWithDisc === null ||
      quarantined === null ||
      rejected === null ||
      pendingInsp === null ||
      excess === null ||
      shortage === null
    ) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" contains a negative, decimal, or invalid quantity string (must be base-10 scaled integer, QUANTITY_SCALE = ${QUANTITY_SCALE}).`,
      });
      lineVerifications.push(
        Object.freeze({
          receiptLineId: line.receiptLineId,
          lineId: line.lineId,
          productId: line.productId,
          trackingMode: line.trackingMode,
          batchId: line.batchId,
          sourceWarehouseId: line.sourceWarehouseId,
          destinationWarehouseId: line.destinationWarehouseId,
          dispatchedQty: dispatchedLine?.dispatchedQty ?? '0',
          previouslyReceivedQty: serializeScaledQuantity(priorReceived.get(claimKey) ?? ZERO),
          observedAccountedQty: '0',
          acceptedQty: line.acceptedQty,
          acceptedWithDiscrepancyQty: line.acceptedWithDiscrepancyQty ?? '0',
          quarantinedQty: line.quarantinedQty,
          rejectedOnArrivalQty: line.rejectedOnArrivalQty,
          pendingInspectionQty: line.pendingInspectionQty ?? '0',
          remainingInTransitQty: dispatchedLine?.dispatchedQty ?? '0',
          shortageQty: line.shortageQty ?? '0',
          excessIsolatedQty: line.excessQty ?? '0',
          expiryDate: line.expiryDate,
          expiryClassification: 'not_evaluated',
          inspectionOutcome: line.inspectionOutcome,
          valid: false,
        }),
      );
      continue;
    }

    const s1 = checkedAdd(accepted, acceptedWithDisc);
    const s2 = s1 !== null ? checkedAdd(s1, quarantined) : null;
    const s3 = s2 !== null ? checkedAdd(s2, rejected) : null;
    const lineAccounted = s3 !== null ? checkedAdd(s3, pendingInsp) : null;

    if (lineAccounted === null) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" quantity sum overflowed safe BigInt range.`,
      });
      continue;
    }

    if (lineAccounted === ZERO && shortage === ZERO && excess === ZERO) {
      lineValid = false;
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: `Line "${line.receiptLineId}" must account for a positive quantity, shortage, or excess.`,
      });
    }

    // Dispatched vs cumulative received verification
    const dispatchedQty = dispatchedLine
      ? (parsePositiveQty(dispatchedLine.dispatchedQty) ?? ZERO)
      : ZERO;
    const prevPosQty = priorReceived.get(claimKey) ?? ZERO;
    const cumulativeAccounted = checkedAdd(prevPosQty, lineAccounted);
    let remainingInTransit = ZERO;

    if (dispatchedLine && cumulativeAccounted !== null) {
      if (cumulativeAccounted > dispatchedQty) {
        lineValid = false;
        const overBy = subtractQuantity(cumulativeAccounted, dispatchedQty);
        issues.push({
          code: ReceivingInspectionErrorCode.QuantityExceeded,
          severity: 'blocking',
          message: `Cumulative received quantity (${serializeScaledQuantity(cumulativeAccounted)}) exceeds dispatched quantity (${serializeScaledQuantity(dispatchedQty)}) by ${serializeScaledQuantity(overBy)}.`,
          details: {
            dispatchedQty: serializeScaledQuantity(dispatchedQty),
            cumulativeAccountedQty: serializeScaledQuantity(cumulativeAccounted),
            exceededByQty: serializeScaledQuantity(overBy),
          },
        });
      } else {
        remainingInTransit = subtractQuantity(dispatchedQty, cumulativeAccounted);
      }
      lineAccountedNowByPos.set(claimKey, lineAccounted);
    }

    // Expiry verification via canonical P3.4 authority
    let expiryClass: ExpiryClassification | 'unconfigured_policy' | 'not_evaluated' =
      'not_evaluated';
    if (line.expiryDate !== null) {
      const eDateRes = validateIsoDateOnly(line.expiryDate, 'expiryDate');
      if (!eDateRes.valid) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.MalformedInput,
          severity: 'blocking',
          message: eDateRes.message,
        });
      } else if (request.expiryPolicy) {
        const clsRes = deriveExpiryClassification({
          expiryDate: eDateRes.value,
          businessDate: request.expiryPolicy.businessDate,
          boundaryPolicy: request.expiryPolicy.boundaryPolicy,
          nearExpiryThresholdDays: request.expiryPolicy.nearExpiryThresholdDays,
        });
        if (clsRes.valid) {
          expiryClass = clsRes.value.classification;
          if (clsRes.value.classification === ExpiryClassification.Expired) {
            if (accepted > ZERO || acceptedWithDisc > ZERO) {
              lineValid = false;
              issues.push({
                code: ReceivingInspectionErrorCode.ExpiredStock,
                severity: 'blocking',
                message: `Expired batch "${line.batchId ?? 'unknown'}" cannot be accepted as good stock.`,
              });
            }
            const excId = nextSyntheticExcId('expired');
            exceptions.push(
              Object.freeze({
                exceptionId: excId,
                transferId: request.transfer.identity.transferId,
                manifestId: dispatch.manifestId,
                receivingSessionId: request.receivingSessionId,
                receiptId: request.receiptId,
                lineId: line.lineId,
                productId: line.productId,
                batchId: line.batchId,
                category: 'expired_stock',
                expectedQty: serializeScaledQuantity(dispatchedQty),
                observedQty: serializeScaledQuantity(lineAccounted),
                varianceQty: serializeScaledQuantity(subtractQuantity(lineAccounted, dispatchedQty)),
                evidenceRef: line.inspectionEvidenceRef,
                reason: `Batch expired as of businessDate ${request.expiryPolicy.businessDate} (${eDateRes.value}).`,
                inspectionOutcome: line.inspectionOutcome,
                resolutionStatus: 'pending_owner_policy',
                resolutionRef: null,
                recordedBy: request.principal.actorId,
                recordedAt: request.occurredAt,
                availableForStock: false,
                autoResolved: false,
                isPolicyDependent: true,
                mappedCustodyDiscrepancyType: 'expired_on_arrival',
              }),
            );
            lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
          } else if (clsRes.value.classification === ExpiryClassification.NearExpiry) {
            const excId = nextSyntheticExcId('near-expiry');
            exceptions.push(
              Object.freeze({
                exceptionId: excId,
                transferId: request.transfer.identity.transferId,
                manifestId: dispatch.manifestId,
                receivingSessionId: request.receivingSessionId,
                receiptId: request.receiptId,
                lineId: line.lineId,
                productId: line.productId,
                batchId: line.batchId,
                category: 'near_expiry_stock',
                expectedQty: serializeScaledQuantity(dispatchedQty),
                observedQty: serializeScaledQuantity(lineAccounted),
                varianceQty: '0',
                evidenceRef: line.inspectionEvidenceRef,
                reason: `Batch classified near_expiry under configured threshold (${request.expiryPolicy.nearExpiryThresholdDays}d).`,
                inspectionOutcome: line.inspectionOutcome,
                resolutionStatus: 'open',
                resolutionRef: null,
                recordedBy: request.principal.actorId,
                recordedAt: request.occurredAt,
                availableForStock: false,
                autoResolved: false,
                isPolicyDependent: true,
                mappedCustodyDiscrepancyType: null,
              }),
            );
            lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
          }
        } else {
          // Owner near-expiry threshold unconfigured: do NOT invent a threshold!
          expiryClass = 'unconfigured_policy';
          issues.push({
            code: ReceivingInspectionErrorCode.ExpiryPolicyMissing,
            severity: 'warning',
            message:
              'nearExpiryThresholdDays is unconfigured; near-expiry classification skipped without inventing a threshold.',
          });
        }
      }
    }

    // Automatic explicit exception generation for shortage, excess, quarantine, pending inspection
    if (shortage > ZERO) {
      const excId = nextSyntheticExcId('shortage');
      exceptions.push(
        Object.freeze({
          exceptionId: excId,
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: 'shortage',
          expectedQty: serializeScaledQuantity(dispatchedQty),
          observedQty: serializeScaledQuantity(lineAccounted),
          varianceQty: serializeScaledQuantity(subtractQuantity(ZERO, shortage)),
          evidenceRef: line.inspectionEvidenceRef,
          reason: line.reason ?? 'Observed received quantity is short of expected dispatched quantity.',
          inspectionOutcome: line.inspectionOutcome,
          resolutionStatus: 'open',
          resolutionRef: null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: true,
          mappedCustodyDiscrepancyType: 'shortage',
        }),
      );
      lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
    }

    if (excess > ZERO) {
      const excId = nextSyntheticExcId('excess');
      exceptions.push(
        Object.freeze({
          exceptionId: excId,
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: 'excess',
          expectedQty: serializeScaledQuantity(dispatchedQty),
          observedQty: serializeScaledQuantity(addQuantity(lineAccounted, excess)),
          varianceQty: serializeScaledQuantity(excess),
          evidenceRef: line.inspectionEvidenceRef,
          reason:
            line.reason ??
            'Excess quantity observed strictly outside dispatched conservation; requires separate authorized workflow.',
          inspectionOutcome: line.inspectionOutcome,
          resolutionStatus: 'pending_owner_policy',
          resolutionRef: null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: true,
          mappedCustodyDiscrepancyType: 'excess',
        }),
      );
      lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
    }

    if (quarantined > ZERO) {
      const excId = nextSyntheticExcId('quarantine');
      exceptions.push(
        Object.freeze({
          exceptionId: excId,
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: 'quarantined_stock',
          expectedQty: serializeScaledQuantity(quarantined),
          observedQty: serializeScaledQuantity(quarantined),
          varianceQty: '0',
          evidenceRef: line.inspectionEvidenceRef,
          reason:
            line.reason ?? 'Stock placed in quarantine; strictly excluded from available stock.',
          inspectionOutcome: 'quarantined',
          resolutionStatus: 'open',
          resolutionRef: null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: true,
          mappedCustodyDiscrepancyType: 'rejected_quality',
        }),
      );
      lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
    }

    if (pendingInsp > ZERO) {
      const excId = nextSyntheticExcId('pending-inspection');
      exceptions.push(
        Object.freeze({
          exceptionId: excId,
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: 'unresolved_inspection',
          expectedQty: serializeScaledQuantity(pendingInsp),
          observedQty: serializeScaledQuantity(pendingInsp),
          varianceQty: '0',
          evidenceRef: line.inspectionEvidenceRef,
          reason: line.reason ?? 'Received quantity pending inspection outcome.',
          inspectionOutcome: 'pending_inspection',
          resolutionStatus: 'open',
          resolutionRef: null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: false,
          mappedCustodyDiscrepancyType: null,
        }),
      );
      lineDiscrepancyRefs.add(asTransferDiscrepancyId(excId));
    }

    // Explicit caller exception annotations (damage, other_documented_discrepancy, etc.)
    for (const ann of line.exceptions ?? []) {
      if (!isNonEmptyString(ann.exceptionId)) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.MalformedInput,
          severity: 'blocking',
          message: 'Exception annotation must have a non-empty exceptionId.',
        });
        continue;
      }
      if (seenExceptionIds.has(ann.exceptionId)) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.DuplicateExceptionId,
          severity: 'blocking',
          message: `Duplicate exceptionId "${ann.exceptionId}" detected.`,
        });
        continue;
      }
      seenExceptionIds.add(ann.exceptionId);

      const affQty = parseNonNegativeQty(ann.affectedQty);
      if (affQty === null) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.QuantityInvalid,
          severity: 'blocking',
          message: `Exception "${ann.exceptionId}" has invalid affectedQty.`,
        });
        continue;
      }
      if (!RECEIVING_DISCREPANCY_CATEGORIES.includes(ann.category)) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.MalformedInput,
          severity: 'blocking',
          message: `Unknown discrepancy category "${String(ann.category)}".`,
        });
        continue;
      }
      if (!isNonEmptyString(ann.evidenceRef) || !isNonEmptyString(ann.reason)) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.MalformedInput,
          severity: 'blocking',
          message: `Exception "${ann.exceptionId}" requires non-empty evidenceRef and reason.`,
        });
        continue;
      }
      const resStatus = ann.resolutionStatus ?? 'open';
      if (
        (ann.category === 'shortage' || ann.category === 'excess') &&
        resStatus === 'resolved' &&
        !isNonEmptyString(ann.resolutionRef)
      ) {
        lineValid = false;
        issues.push({
          code: ReceivingInspectionErrorCode.AutoResolutionForbidden,
          severity: 'blocking',
          message: `Shortage/excess exception "${ann.exceptionId}" cannot be marked resolved without an explicit resolutionRef.`,
        });
      }

      const policyDep =
        ann.category === 'damaged_stock' ||
        ann.category === 'expired_stock' ||
        ann.category === 'near_expiry_stock' ||
        ann.category === 'shortage' ||
        ann.category === 'excess' ||
        ann.category === 'quarantined_stock';

      exceptions.push(
        Object.freeze({
          exceptionId: ann.exceptionId,
          transferId: request.transfer.identity.transferId,
          manifestId: dispatch.manifestId,
          receivingSessionId: request.receivingSessionId,
          receiptId: request.receiptId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          category: ann.category,
          expectedQty: serializeScaledQuantity(dispatchedQty),
          observedQty: serializeScaledQuantity(affQty),
          varianceQty: serializeScaledQuantity(
            ann.category === 'shortage' ? subtractQuantity(ZERO, affQty) : affQty,
          ),
          evidenceRef: ann.evidenceRef,
          reason: ann.reason,
          inspectionOutcome: line.inspectionOutcome,
          resolutionStatus: resStatus,
          resolutionRef: ann.resolutionRef ?? null,
          recordedBy: request.principal.actorId,
          recordedAt: request.occurredAt,
          availableForStock: false,
          autoResolved: false,
          isPolicyDependent: policyDep,
          mappedCustodyDiscrepancyType: mapCategoryToCustodyType(ann.category),
        }),
      );
      lineDiscrepancyRefs.add(asTransferDiscrepancyId(ann.exceptionId));
    }

    // Track exact BigInt totals
    totalObservedAccounted = addQuantity(totalObservedAccounted, lineAccounted);
    totalAccepted = addQuantity(totalAccepted, accepted);
    totalAcceptedWithDiscrepancy = addQuantity(totalAcceptedWithDiscrepancy, acceptedWithDisc);
    totalQuarantined = addQuantity(totalQuarantined, quarantined);
    totalRejectedOnArrival = addQuantity(totalRejectedOnArrival, rejected);
    totalPendingInspection = addQuantity(totalPendingInspection, pendingInsp);
    totalShortage = addQuantity(totalShortage, shortage);
    totalExcessIsolated = addQuantity(totalExcessIsolated, excess);

    lineVerifications.push(
      Object.freeze({
        receiptLineId: line.receiptLineId,
        lineId: line.lineId,
        productId: line.productId,
        trackingMode: line.trackingMode,
        batchId: line.batchId,
        sourceWarehouseId: line.sourceWarehouseId,
        destinationWarehouseId: line.destinationWarehouseId,
        dispatchedQty: serializeScaledQuantity(dispatchedQty),
        previouslyReceivedQty: serializeScaledQuantity(prevPosQty),
        observedAccountedQty: serializeScaledQuantity(lineAccounted),
        acceptedQty: serializeScaledQuantity(accepted),
        acceptedWithDiscrepancyQty: serializeScaledQuantity(acceptedWithDisc),
        quarantinedQty: serializeScaledQuantity(quarantined),
        rejectedOnArrivalQty: serializeScaledQuantity(rejected),
        pendingInspectionQty: serializeScaledQuantity(pendingInsp),
        remainingInTransitQty: serializeScaledQuantity(remainingInTransit),
        shortageQty: serializeScaledQuantity(shortage),
        excessIsolatedQty: serializeScaledQuantity(excess),
        expiryDate: line.expiryDate,
        expiryClassification: expiryClass,
        inspectionOutcome: line.inspectionOutcome,
        valid: lineValid,
      }),
    );

    // Map into canonical P3.7.2-A receipt line evidence (only if lineAccounted > 0)
    // Note: `pendingInspectionQty` is kept strictly non-accepted and mapped to quarantined
    // ONLY when caller invokes transfer transition? NO — never misclassify pending as quarantined!
    // We only pass accepted+acceptedWithDisc as acceptedQty when calling P3.7.2-A and block
    // final completion whenever pendingInspectionQty > 0.
    if (lineAccounted > ZERO && lineValid && pendingInsp === ZERO) {
      const acceptedCombined = addQuantity(accepted, acceptedWithDisc);
      const sortedDiscRefs = Object.freeze([...lineDiscrepancyRefs].sort(compareStrings));
      if (line.trackingMode === 'batch_tracked' && line.batchId !== null) {
        receiptLinesForCommand.push({
          trackingMode: 'batch_tracked',
          receiptLineId: line.receiptLineId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          acceptedQty: serializeScaledQuantity(acceptedCombined),
          quarantinedQty: serializeScaledQuantity(quarantined),
          rejectedOnArrivalQty: serializeScaledQuantity(rejected),
          discrepancyRefs: sortedDiscRefs,
        });
      } else {
        receiptLinesForCommand.push({
          trackingMode: 'non_batch',
          receiptLineId: line.receiptLineId,
          lineId: line.lineId,
          productId: line.productId,
          batchId: null,
          acceptedQty: serializeScaledQuantity(acceptedCombined),
          quarantinedQty: serializeScaledQuantity(quarantined),
          rejectedOnArrivalQty: serializeScaledQuantity(rejected),
          discrepancyRefs: sortedDiscRefs,
        });
      }
    }
  }

  // Compute remaining in-transit across ALL dispatched positions
  let totalRemainingInTransit = ZERO;
  for (const [posKey, dLine] of dispatchedMap.entries()) {
    const dq = parsePositiveQty(dLine.dispatchedQty) ?? ZERO;
    const prev = priorReceived.get(posKey) ?? ZERO;
    const now = lineAccountedNowByPos.get(posKey) ?? ZERO;
    const cum = addQuantity(prev, now);
    if (dq > cum) {
      totalRemainingInTransit = addQuantity(totalRemainingInTransit, subtractQuantity(dq, cum));
    }
  }

  const unresolvedExceptionCount = exceptions.filter((e) => e.resolutionStatus !== 'resolved').length;

  const totals: ReceivingSessionTotals = Object.freeze({
    totalDispatchedQty: serializeScaledQuantity(totalDispatched),
    totalPreviouslyReceivedQty: serializeScaledQuantity(totalPreviouslyReceived),
    totalObservedAccountedQty: serializeScaledQuantity(totalObservedAccounted),
    totalAcceptedQty: serializeScaledQuantity(totalAccepted),
    totalAcceptedWithDiscrepancyQty: serializeScaledQuantity(totalAcceptedWithDiscrepancy),
    totalQuarantinedQty: serializeScaledQuantity(totalQuarantined),
    totalRejectedOnArrivalQty: serializeScaledQuantity(totalRejectedOnArrival),
    totalPendingInspectionQty: serializeScaledQuantity(totalPendingInspection),
    totalRemainingInTransitQty: serializeScaledQuantity(totalRemainingInTransit),
    totalShortageQty: serializeScaledQuantity(totalShortage),
    totalExcessIsolatedQty: serializeScaledQuantity(totalExcessIsolated),
    unresolvedExceptionCount,
  });

  const provenance: EvidenceProvenance = Object.freeze({
    verifiedEvidence: Object.freeze(verifiedEvidence),
    callerAssumptions: Object.freeze(callerAssumptions),
  });

  // Block immediately if any blocking issue was found
  if (issues.some((i) => i.severity === 'blocking')) {
    return rejectSession(request, issues, { lineVerifications, exceptions, totals, provenance });
  }

  // 8. Final completion guards (strictly refuse premature RECEIVED)
  if (request.mode === 'final') {
    if (request.claimAllResolved === true && unresolvedExceptionCount > 0) {
      issues.push({
        code: ReceivingInspectionErrorCode.UnresolvedDiscrepancy,
        severity: 'blocking',
        message: 'Cannot claim all discrepancies resolved while unresolved exceptions remain.',
        details: { unresolvedExceptionCount },
      });
    }
    if (totalPendingInspection > ZERO) {
      issues.push({
        code: ReceivingInspectionErrorCode.UnresolvedDiscrepancy,
        severity: 'blocking',
        message: 'Final receiving blocked while pending_inspection quantity remains.',
        details: { totalPendingInspectionQty: serializeScaledQuantity(totalPendingInspection) },
      });
    }
    if (totalRemainingInTransit > ZERO) {
      issues.push({
        code: ReceivingInspectionErrorCode.UnresolvedDiscrepancy,
        severity: 'blocking',
        message: 'Final receiving blocked while dispatched quantity remains unreceived in transit.',
        details: { totalRemainingInTransitQty: serializeScaledQuantity(totalRemainingInTransit) },
      });
    }
    if (unresolvedExceptionCount > 0) {
      issues.push({
        code: ReceivingInspectionErrorCode.UnresolvedDiscrepancy,
        severity: 'blocking',
        message: `Final receiving blocked by ${unresolvedExceptionCount} unresolved receiving exception(s).`,
        details: { unresolvedExceptionCount },
      });
    }
    if (!isNonEmptyString(request.reconciliationRef)) {
      issues.push({
        code: ReceivingInspectionErrorCode.MalformedInput,
        severity: 'blocking',
        message: 'Final receiving requires a non-empty reconciliationRef.',
      });
    }
    if (issues.some((i) => i.severity === 'blocking')) {
      return rejectSession(request, issues, { lineVerifications, exceptions, totals, provenance });
    }
  }

  // 9. Delegate transfer state transition strictly to canonical P3.7.2-A
  //    When pending_inspection > 0 in partial mode, keep transfer state untouched
  //    (do NOT mislabel pending stock as accepted/quarantined/rejected).
  if (receiptLinesForCommand.length === 0) {
    return Object.freeze({
      ...RECEIVING_INSPECTION_NON_CLAIMS,
      ok: true,
      receivingSessionId: request.receivingSessionId,
      receiptId: request.receiptId,
      transferId: request.transfer.identity.transferId,
      tenantId: request.tenantId,
      destinationWarehouseId: request.destinationWarehouseId,
      mode: request.mode,
      nextTransferAggregate: null,
      nextTransferStatus: request.transfer.status,
      lineVerifications: Object.freeze(lineVerifications),
      exceptions: Object.freeze(exceptions),
      totals,
      provenance,
      unresolvedOwnerPolicies: UNRESOLVED_RECEIVING_OWNER_POLICIES,
      issues: Object.freeze(issues),
    });
  }

  const receiptEvidence: TransferReceiptEvidence = Object.freeze({
    receiptId: request.receiptId,
    manifestId: dispatch.manifestId,
    receivedBy: request.principal.actorId,
    receivedAt: request.occurredAt,
    lines: Object.freeze(receiptLinesForCommand),
    note: request.note,
  });

  const command: RecordPartialReceiptCommand | ConfirmFinalReceiptCommand =
    request.mode === 'partial'
      ? {
          type: 'RECORD_PARTIAL_RECEIPT',
          commandId: request.commandId,
          actorId: request.principal.actorId,
          occurredAt: request.occurredAt,
          expectedRevision: request.expectedRevision,
          evidence: receiptEvidence,
        }
      : {
          type: 'CONFIRM_FINAL_RECEIPT',
          commandId: request.commandId,
          actorId: request.principal.actorId,
          occurredAt: request.occurredAt,
          expectedRevision: request.expectedRevision,
          evidence: receiptEvidence,
          reconciliation: Object.freeze({
            reconciliationRef: request.reconciliationRef!,
            approvedBy: request.principal.actorId,
            approvedAt: request.occurredAt,
            resolvedDiscrepancyRefs: Object.freeze([
              ...(request.resolvedDiscrepancyRefs ?? []),
            ]),
            unresolvedDiscrepancyCount: unresolvedExceptionCount,
            allDispatchedQtyAccounted: totalRemainingInTransit === ZERO,
            note: request.note,
          } satisfies TransferReconciliationEvidence),
        };

  const trRes = transitionTransferState(request.transfer, command);
  if (!trRes.ok) {
    issues.push({
      code: ReceivingInspectionErrorCode.TransferTransitionRejected,
      severity: 'blocking',
      message: trRes.message,
      details: { transferErrorCode: trRes.code, ...(trRes.details ?? {}) },
    });
    return rejectSession(request, issues, { lineVerifications, exceptions, totals, provenance });
  }

  return Object.freeze({
    ...RECEIVING_INSPECTION_NON_CLAIMS,
    ok: true,
    receivingSessionId: request.receivingSessionId,
    receiptId: request.receiptId,
    transferId: request.transfer.identity.transferId,
    tenantId: request.tenantId,
    destinationWarehouseId: request.destinationWarehouseId,
    mode: request.mode,
    nextTransferAggregate: trRes.aggregate,
    nextTransferStatus: trRes.aggregate.status,
    lineVerifications: Object.freeze(lineVerifications),
    exceptions: Object.freeze(exceptions),
    totals,
    provenance,
    unresolvedOwnerPolicies: UNRESOLVED_RECEIVING_OWNER_POLICIES,
    issues: Object.freeze(issues),
  });
}

// ---------------------------------------------------------------------------
// B. Inspection & Disposition Decision Evaluation
// ---------------------------------------------------------------------------

export interface InspectionDecisionRequest {
  readonly decisionId: string;
  readonly transferId: TransferId;
  readonly receiptId: TransferReceiptId;
  readonly tenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly occurredAt: string;
  readonly position: CustodyPositionRef;
  readonly inspectedQty: string;
  readonly outcome: InspectionOutcome;
  readonly acceptedQty: string;
  readonly acceptedWithDiscrepancyQty?: string;
  readonly quarantinedQty: string;
  readonly rejectedQty: string;
  readonly pendingInspectionQty: string;
  readonly evidenceRef: CustodyEvidenceRef;
  readonly reason: string;
  readonly discrepancyRefs?: readonly string[];
  /** Previous inspection outcome when performing reinspection. */
  readonly previousOutcome?: InspectionOutcome | null;
  readonly isReinspection?: boolean;
  /** Optional silent quarantine release flag (always denied). */
  readonly silentQuarantineRelease?: boolean;
  /** Optional custody disposition snapshot + bucket move to delegate to P3.7.2-B. */
  readonly dispositionSnapshot?: AllocationDispositionSnapshot | null;
  readonly fromBucket?: DispositionBucketKey;
  readonly toBucket?: DispositionBucketKey;
}

export interface InspectionDecisionResult extends ReceivingInspectionNonClaims {
  readonly ok: boolean;
  readonly decisionId: string;
  readonly outcome: InspectionOutcome;
  readonly availableQtyDelta: '0';
  readonly nextDispositionSnapshot: AllocationDispositionSnapshot | null;
  readonly issues: readonly ReceivingIssue[];
}

/**
 * Pure, deterministic inspection decision evaluator.
 *
 * Enforces:
 * - Authorized human inspector + `MW-GAP-10` fail-closed warehouse grant
 * - Exact `QUANTITY_SCALE = 1000` conservation of inspected quantities
 * - Non-contradictory final outcomes (zero silent quarantine release)
 * - Explicit reinspection rules (never re-opens terminal rejection or accepted
 *   state into contradictory outcomes without compensating workflow)
 * - Delegates disposition moves strictly to P3.7.2-B `applyDispositionCommand`
 */
export function evaluateInspectionDecision(
  request: InspectionDecisionRequest,
): InspectionDecisionResult {
  const issues: ReceivingIssue[] = [];
  const baseDeny = (): InspectionDecisionResult =>
    Object.freeze({
      ...RECEIVING_INSPECTION_NON_CLAIMS,
      ok: false,
      decisionId: request.decisionId,
      outcome: request.outcome,
      availableQtyDelta: '0' as const,
      nextDispositionSnapshot: null,
      issues: Object.freeze(issues),
    });

  if (!isNonEmptyString(request.decisionId) || !isNonEmptyString(request.reason)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'Inspection decisionId and reason must be non-empty strings.',
    });
    return baseDeny();
  }
  if (!isValidIsoTimestamp(request.occurredAt)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: 'occurredAt must be a valid ISO-8601 timestamp.',
    });
    return baseDeny();
  }
  if (!INSPECTION_OUTCOMES.includes(request.outcome)) {
    issues.push({
      code: ReceivingInspectionErrorCode.MalformedInput,
      severity: 'blocking',
      message: `Unsupported inspection outcome "${String(request.outcome)}".`,
    });
    return baseDeny();
  }

  // Authorize inspector via P3.7.3-F + MW-GAP-10
  const requiredPerm =
    request.outcome === 'quarantined' ? CUSTODY_PERMISSIONS.QUARANTINE : CUSTODY_PERMISSIONS.INSPECT;
  const authIssue = evaluateReceivingAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.tenantId,
    destinationWarehouseId: request.destinationWarehouseId,
    requiredPermission: requiredPerm,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });
  if (authIssue) {
    issues.push(authIssue);
    return baseDeny();
  }

  // Prevent silent quarantine release
  if (request.silentQuarantineRelease === true) {
    issues.push({
      code: ReceivingInspectionErrorCode.AutoReleaseForbidden,
      severity: 'blocking',
      message: 'Silent release of quarantined stock is strictly forbidden.',
    });
    return baseDeny();
  }

  // Reinspection & contradictory state transitions
  const prev = request.previousOutcome ?? null;
  if (prev !== null) {
    if (prev === 'quarantined' && request.outcome === 'accepted') {
      if (
        request.isReinspection !== true ||
        request.evidenceRef.evidenceType !== 'quarantine_notice'
      ) {
        issues.push({
          code: ReceivingInspectionErrorCode.AutoReleaseForbidden,
          severity: 'blocking',
          message:
            'Moving from quarantined to accepted requires explicit isReinspection=true and evidenceType="quarantine_notice".',
        });
      }
    } else if (prev === 'rejected' && request.outcome !== 'rejected') {
      issues.push({
        code: ReceivingInspectionErrorCode.ContradictoryInspection,
        severity: 'blocking',
        message: 'Rejected stock cannot transition to a contradictory outcome without a separate authorized workflow.',
      });
    } else if (prev === 'accepted' && request.outcome !== 'accepted') {
      issues.push({
        code: ReceivingInspectionErrorCode.ContradictoryInspection,
        severity: 'blocking',
        message: 'Previously accepted stock cannot be overwritten with a contradictory inspection outcome.',
      });
    } else if (prev === 'accepted_with_discrepancy' && request.outcome === 'accepted') {
      issues.push({
        code: ReceivingInspectionErrorCode.ContradictoryInspection,
        severity: 'blocking',
        message: 'accepted_with_discrepancy cannot silently downgrade into clean accepted.',
      });
    }
  }

  // Exact BigInt quantity checks
  const inspected = parsePositiveQty(request.inspectedQty);
  const acc = parseNonNegativeQty(request.acceptedQty);
  const accDisc = parseNonNegativeQty(request.acceptedWithDiscrepancyQty ?? '0');
  const quar = parseNonNegativeQty(request.quarantinedQty);
  const rej = parseNonNegativeQty(request.rejectedQty);
  const pend = parseNonNegativeQty(request.pendingInspectionQty);

  if (
    inspected === null ||
    acc === null ||
    accDisc === null ||
    quar === null ||
    rej === null ||
    pend === null
  ) {
    issues.push({
      code: ReceivingInspectionErrorCode.QuantityInvalid,
      severity: 'blocking',
      message: 'All inspection quantities must be valid scaled integers (QUANTITY_SCALE = 1000).',
    });
    return baseDeny();
  }

  const t1 = checkedAdd(acc, accDisc);
  const t2 = t1 !== null ? checkedAdd(t1, quar) : null;
  const t3 = t2 !== null ? checkedAdd(t2, rej) : null;
  const sum = t3 !== null ? checkedAdd(t3, pend) : null;

  if (sum === null || sum !== inspected) {
    issues.push({
      code: ReceivingInspectionErrorCode.QuantityInvalid,
      severity: 'blocking',
      message: 'Sum of outcome quantities must equal inspectedQty exactly.',
      details: {
        inspectedQty: serializeScaledQuantity(inspected),
        sumQty: sum === null ? 'OVERFLOW' : serializeScaledQuantity(sum),
      },
    });
  }

  // Outcome-to-quantity consistency (prevents contradictory decisions)
  const discRefs = request.discrepancyRefs ?? [];
  switch (request.outcome) {
    case 'accepted':
      if (acc !== inspected || accDisc > ZERO || quar > ZERO || rej > ZERO || pend > ZERO) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "accepted" requires 100% of inspectedQty in acceptedQty and zero quarantined/rejected/pending quantities.',
        });
      }
      if (discRefs.length > 0) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "accepted" cannot carry unresolved discrepancyRefs; use "accepted_with_discrepancy".',
        });
      }
      break;
    case 'accepted_with_discrepancy':
      if (accDisc === ZERO || discRefs.length === 0) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "accepted_with_discrepancy" requires positive acceptedWithDiscrepancyQty and non-empty discrepancyRefs.',
        });
      }
      if (acc > ZERO) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "accepted_with_discrepancy" must not classify discrepant stock as clean acceptedQty.',
        });
      }
      break;
    case 'quarantined':
      if (quar === ZERO || acc > ZERO || accDisc > ZERO) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "quarantined" requires positive quarantinedQty and zero accepted quantities.',
        });
      }
      break;
    case 'rejected':
      if (rej === ZERO || acc > ZERO || accDisc > ZERO) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "rejected" requires positive rejectedQty and zero accepted quantities.',
        });
      }
      break;
    case 'pending_inspection':
      if (pend === ZERO || acc > ZERO || accDisc > ZERO || rej > ZERO) {
        issues.push({
          code: ReceivingInspectionErrorCode.ContradictoryInspection,
          severity: 'blocking',
          message: 'Outcome "pending_inspection" requires positive pendingInspectionQty and zero finalized accepted/rejected quantities.',
        });
      }
      break;
  }

  if (issues.some((i) => i.severity === 'blocking')) {
    return baseDeny();
  }

  // Optional delegation to canonical P3.7.2-B `applyDispositionCommand`
  let nextDispositionSnapshot: AllocationDispositionSnapshot | null = null;
  if (request.dispositionSnapshot && request.fromBucket && request.toBucket) {
    if (request.dispositionSnapshot.tenantId !== request.tenantId) {
      issues.push({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: 'Disposition snapshot tenantId mismatch.',
      });
      return baseDeny();
    }
    if (request.dispositionSnapshot.transferId !== request.transferId) {
      issues.push({
        code: ReceivingInspectionErrorCode.CustodyConsistencyFailed,
        severity: 'blocking',
        message: 'Disposition snapshot transferId mismatch.',
      });
      return baseDeny();
    }
    const moveCmd: MoveDispositionCommand = {
      type: 'MOVE_DISPOSITION',
      expectedRevision: request.dispositionSnapshot.revision,
      fromBucket: request.fromBucket,
      toBucket: request.toBucket,
      quantity: serializeScaledQuantity(inspected),
      evidenceRef: request.evidenceRef,
      lossApprovalPolicyRef: null,
      actorId: request.principal.actorId,
      occurredAt: request.occurredAt,
    };
    const dispRes = applyDispositionCommand(request.dispositionSnapshot, moveCmd);
    if (!dispRes.ok) {
      issues.push({
        code: ReceivingInspectionErrorCode.DispositionTransitionRejected,
        severity: 'blocking',
        message: dispRes.message,
        details: { custodyErrorCode: dispRes.code },
      });
      return baseDeny();
    }
    nextDispositionSnapshot = dispRes.snapshot;
  }

  return Object.freeze({
    ...RECEIVING_INSPECTION_NON_CLAIMS,
    ok: true,
    decisionId: request.decisionId,
    outcome: request.outcome,
    availableQtyDelta: '0' as const,
    nextDispositionSnapshot,
    issues: Object.freeze(issues),
  });
}

// ---------------------------------------------------------------------------
// C. Non-Mutating Receiving & Exception Reconciliation
// ---------------------------------------------------------------------------

export interface ReceivingReconciliationRequest {
  readonly transfer: TransferAggregate;
  readonly custodyChains: readonly CustodyChainSnapshot[];
  readonly dispositions: readonly AllocationDispositionSnapshot[];
  readonly activeExclusiveClaims?: readonly ExclusiveCustodyClaim[];
  readonly receivingSessions: readonly ReceivingSessionResult[];
  readonly peerTransfers?: readonly {
    readonly transferId: TransferId;
    readonly manifestId: DispatchManifestId | null;
  }[];
  /** Optional P3.7.3-G passthrough input (no competing reconciliation engine). */
  readonly p373DiagnosticInput?: P373ReconciliationDiagnosticInput | null;
}

export interface BatchReceivingVariance {
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly expectedDispatchedQty: string;
  readonly observedAccountedQty: string;
  readonly acceptedQty: string;
  readonly acceptedWithDiscrepancyQty: string;
  readonly quarantinedQty: string;
  readonly rejectedOnArrivalQty: string;
  readonly pendingInspectionQty: string;
  readonly remainingInTransitQty: string;
  readonly shortageQty: string;
  readonly excessIsolatedQty: string;
  readonly varianceQty: string;
}

export interface ReceivingReconciliationReport extends ReceivingInspectionNonClaims {
  readonly status: 'consistent_non_posting' | 'discrepancy_detected';
  readonly transferId: TransferId;
  readonly tenantId: TenantId;
  readonly conservationVerified: boolean;
  readonly duplicateOrContradictoryDetected: boolean;
  readonly invalidReferenceDetected: boolean;
  readonly batchVariances: readonly BatchReceivingVariance[];
  readonly totals: {
    readonly dispatchedQty: string;
    readonly receivedAccountedQty: string;
    readonly acceptedQty: string;
    readonly acceptedWithDiscrepancyQty: string;
    readonly quarantinedQty: string;
    readonly rejectedOnArrivalQty: string;
    readonly pendingInspectionQty: string;
    readonly remainingInTransitQty: string;
    readonly shortageQty: string;
    readonly excessIsolatedQty: string;
    readonly unresolvedExceptionQty: string;
    readonly unresolvedExceptionCount: number;
  };
  readonly exceptionsByCategory: Readonly<Record<ReceivingDiscrepancyCategory, number>>;
  readonly provenance: EvidenceProvenance;
  readonly executionReconciliation: TransferExecutionReconciliationReport;
  readonly p373DiagnosticReport: P373ReconciliationDiagnosticReport | null;
  readonly issues: readonly ReceivingIssue[];
}

/**
 * Pure, non-mutating receiving & exception reconciliation.
 *
 * Delegates transfer/custody/exclusive-claim/P3.7.3-G verification directly to
 * `reconcileTransferExecutionAndCustody` (P3.7.6) without duplicating any
 * reconciliation or availability engine.
 */
export function reconcileReceivingAndExceptions(
  request: ReceivingReconciliationRequest,
): ReceivingReconciliationReport {
  const issues: ReceivingIssue[] = [];
  const verifiedEvidence: string[] = ['transfer.dispatch', 'executionReconciliation.p376'];
  const callerAssumptions: string[] = [
    'receivingSessions (in-memory caller-supplied results)',
    'activeExclusiveClaims (no durable DB lock)',
  ];

  const executionReconciliation = reconcileTransferExecutionAndCustody({
    transfer: request.transfer,
    custodyChains: request.custodyChains,
    dispositions: request.dispositions,
    activeExclusiveClaims: request.activeExclusiveClaims,
    peerTransfers: request.peerTransfers,
    p373DiagnosticInput: request.p373DiagnosticInput,
  });

  if (executionReconciliation.p373DiagnosticReport) {
    verifiedEvidence.push('diagnostics.p373G.reconcileP373DomainState');
  }

  let duplicateOrContradictoryDetected = executionReconciliation.duplicateReferenceDetected;
  let invalidReferenceDetected = false;

  const seenSessionIds = new Set<string>();
  const seenReceiptIds = new Set<string>();

  const batchMap = new Map<
    string,
    {
      lineId: TransferLineId;
      productId: ProductId;
      batchId: BatchId | null;
      expected: ScaledQuantity;
      observed: ScaledQuantity;
      accepted: ScaledQuantity;
      acceptedDisc: ScaledQuantity;
      quarantined: ScaledQuantity;
      rejected: ScaledQuantity;
      pending: ScaledQuantity;
      shortage: ScaledQuantity;
      excess: ScaledQuantity;
    }
  >();

  // Seed expected dispatched quantities per batch/position
  const dispatch = request.transfer.evidence.dispatch;
  if (dispatch) {
    for (const dLine of dispatch.dispatchedLines) {
      const key = positionKey(dLine.lineId, dLine.productId, dLine.batchId);
      const dq = parsePositiveQty(dLine.dispatchedQty) ?? ZERO;
      batchMap.set(key, {
        lineId: dLine.lineId,
        productId: dLine.productId,
        batchId: dLine.batchId,
        expected: dq,
        observed: ZERO,
        accepted: ZERO,
        acceptedDisc: ZERO,
        quarantined: ZERO,
        rejected: ZERO,
        pending: ZERO,
        shortage: ZERO,
        excess: ZERO,
      });
    }
  }

  const exceptionsByCategory: Record<ReceivingDiscrepancyCategory, number> = {
    shortage: 0,
    excess: 0,
    damaged_stock: 0,
    expired_stock: 0,
    near_expiry_stock: 0,
    wrong_batch_or_product_identity: 0,
    missing_batch_identity: 0,
    quarantined_stock: 0,
    unresolved_inspection: 0,
    other_documented_discrepancy: 0,
  };

  let unresolvedExceptionCount = 0;
  let unresolvedExceptionQty = ZERO;

  for (const session of request.receivingSessions) {
    if (session.tenantId !== request.transfer.identity.tenantId) {
      invalidReferenceDetected = true;
      issues.push({
        code: ReceivingInspectionErrorCode.TenantMismatch,
        severity: 'blocking',
        message: `Receiving session "${session.receivingSessionId}" tenantId does not match transfer tenantId.`,
      });
    }
    if (session.transferId !== request.transfer.identity.transferId) {
      invalidReferenceDetected = true;
      issues.push({
        code: ReceivingInspectionErrorCode.CustodyConsistencyFailed,
        severity: 'blocking',
        message: `Receiving session "${session.receivingSessionId}" transferId does not match transfer.`,
      });
    }
    if (seenSessionIds.has(session.receivingSessionId)) {
      duplicateOrContradictoryDetected = true;
      issues.push({
        code: ReceivingInspectionErrorCode.DuplicateReceivingRef,
        severity: 'blocking',
        message: `Duplicate receivingSessionId "${session.receivingSessionId}" in reconciliation input.`,
      });
    }
    seenSessionIds.add(session.receivingSessionId);

    if (seenReceiptIds.has(session.receiptId)) {
      duplicateOrContradictoryDetected = true;
      issues.push({
        code: ReceivingInspectionErrorCode.DuplicateReceivingRef,
        severity: 'blocking',
        message: `Duplicate receiptId "${session.receiptId}" in reconciliation input.`,
      });
    }
    seenReceiptIds.add(session.receiptId);

    for (const lv of session.lineVerifications) {
      const key = positionKey(lv.lineId, lv.productId, lv.batchId);
      let row = batchMap.get(key);
      if (!row) {
        invalidReferenceDetected = true;
        row = {
          lineId: lv.lineId,
          productId: lv.productId,
          batchId: lv.batchId,
          expected: ZERO,
          observed: ZERO,
          accepted: ZERO,
          acceptedDisc: ZERO,
          quarantined: ZERO,
          rejected: ZERO,
          pending: ZERO,
          shortage: ZERO,
          excess: ZERO,
        };
        batchMap.set(key, row);
      }
      row.observed = addQuantity(row.observed, parseNonNegativeQty(lv.observedAccountedQty) ?? ZERO);
      row.accepted = addQuantity(row.accepted, parseNonNegativeQty(lv.acceptedQty) ?? ZERO);
      row.acceptedDisc = addQuantity(
        row.acceptedDisc,
        parseNonNegativeQty(lv.acceptedWithDiscrepancyQty) ?? ZERO,
      );
      row.quarantined = addQuantity(row.quarantined, parseNonNegativeQty(lv.quarantinedQty) ?? ZERO);
      row.rejected = addQuantity(row.rejected, parseNonNegativeQty(lv.rejectedOnArrivalQty) ?? ZERO);
      row.pending = addQuantity(row.pending, parseNonNegativeQty(lv.pendingInspectionQty) ?? ZERO);
      row.shortage = addQuantity(row.shortage, parseNonNegativeQty(lv.shortageQty) ?? ZERO);
      row.excess = addQuantity(row.excess, parseNonNegativeQty(lv.excessIsolatedQty) ?? ZERO);
    }

    for (const exc of session.exceptions) {
      exceptionsByCategory[exc.category] += 1;
      if (exc.resolutionStatus !== 'resolved') {
        unresolvedExceptionCount += 1;
        const absVar = parseNonNegativeQty(exc.varianceQty.startsWith('-') ? exc.varianceQty.slice(1) : exc.varianceQty);
        if (absVar !== null) {
          unresolvedExceptionQty = addQuantity(unresolvedExceptionQty, absVar);
        }
      }
    }
  }

  let totalDispatched = ZERO;
  let totalObserved = ZERO;
  let totalAccepted = ZERO;
  let totalAcceptedDisc = ZERO;
  let totalQuarantined = ZERO;
  let totalRejected = ZERO;
  let totalPending = ZERO;
  let totalRemaining = ZERO;
  let totalShortage = ZERO;
  let totalExcess = ZERO;
  let conservationVerified = executionReconciliation.conservationVerified;

  const sortedKeys = [...batchMap.keys()].sort(compareStrings);
  const batchVariances: BatchReceivingVariance[] = [];

  for (const key of sortedKeys) {
    const row = batchMap.get(key)!;
    const sumOutcomes = addQuantity(
      addQuantity(addQuantity(row.accepted, row.acceptedDisc), row.quarantined),
      addQuantity(row.rejected, row.pending),
    );
    if (sumOutcomes !== row.observed) {
      conservationVerified = false;
      issues.push({
        code: ReceivingInspectionErrorCode.QuantityInvalid,
        severity: 'blocking',
        message: `Outcome sum does not equal observed quantity for position "${key}".`,
      });
    }
    if (row.observed > row.expected) {
      conservationVerified = false;
    }
    const rem = row.expected > row.observed ? subtractQuantity(row.expected, row.observed) : ZERO;
    const variance = subtractQuantity(row.observed, row.expected);

    totalDispatched = addQuantity(totalDispatched, row.expected);
    totalObserved = addQuantity(totalObserved, row.observed);
    totalAccepted = addQuantity(totalAccepted, row.accepted);
    totalAcceptedDisc = addQuantity(totalAcceptedDisc, row.acceptedDisc);
    totalQuarantined = addQuantity(totalQuarantined, row.quarantined);
    totalRejected = addQuantity(totalRejected, row.rejected);
    totalPending = addQuantity(totalPending, row.pending);
    totalRemaining = addQuantity(totalRemaining, rem);
    totalShortage = addQuantity(totalShortage, row.shortage);
    totalExcess = addQuantity(totalExcess, row.excess);

    batchVariances.push(
      Object.freeze({
        lineId: row.lineId,
        productId: row.productId,
        batchId: row.batchId,
        expectedDispatchedQty: serializeScaledQuantity(row.expected),
        observedAccountedQty: serializeScaledQuantity(row.observed),
        acceptedQty: serializeScaledQuantity(row.accepted),
        acceptedWithDiscrepancyQty: serializeScaledQuantity(row.acceptedDisc),
        quarantinedQty: serializeScaledQuantity(row.quarantined),
        rejectedOnArrivalQty: serializeScaledQuantity(row.rejected),
        pendingInspectionQty: serializeScaledQuantity(row.pending),
        remainingInTransitQty: serializeScaledQuantity(rem),
        shortageQty: serializeScaledQuantity(row.shortage),
        excessIsolatedQty: serializeScaledQuantity(row.excess),
        varianceQty: serializeScaledQuantity(variance),
      }),
    );
  }

  // Exact top-level equation: observed + remaining === dispatched
  if (addQuantity(totalObserved, totalRemaining) !== totalDispatched) {
    conservationVerified = false;
  }

  // Check custody/transfer consistency errors propagated from P3.7.6
  for (const execIssue of executionReconciliation.issues) {
    issues.push({
      code: execIssue.code,
      severity: execIssue.severity,
      message: execIssue.message,
      details: execIssue.details,
    });
  }

  const hasDiscrepancy =
    !conservationVerified ||
    duplicateOrContradictoryDetected ||
    invalidReferenceDetected ||
    unresolvedExceptionCount > 0 ||
    executionReconciliation.status === 'discrepancy_detected' ||
    issues.some((i) => i.severity === 'blocking');

  return Object.freeze({
    ...RECEIVING_INSPECTION_NON_CLAIMS,
    status: hasDiscrepancy ? 'discrepancy_detected' : 'consistent_non_posting',
    transferId: request.transfer.identity.transferId,
    tenantId: request.transfer.identity.tenantId,
    conservationVerified,
    duplicateOrContradictoryDetected,
    invalidReferenceDetected,
    batchVariances: Object.freeze(batchVariances),
    totals: Object.freeze({
      dispatchedQty: serializeScaledQuantity(totalDispatched),
      receivedAccountedQty: serializeScaledQuantity(totalObserved),
      acceptedQty: serializeScaledQuantity(totalAccepted),
      acceptedWithDiscrepancyQty: serializeScaledQuantity(totalAcceptedDisc),
      quarantinedQty: serializeScaledQuantity(totalQuarantined),
      rejectedOnArrivalQty: serializeScaledQuantity(totalRejected),
      pendingInspectionQty: serializeScaledQuantity(totalPending),
      remainingInTransitQty: serializeScaledQuantity(totalRemaining),
      shortageQty: serializeScaledQuantity(totalShortage),
      excessIsolatedQty: serializeScaledQuantity(totalExcess),
      unresolvedExceptionQty: serializeScaledQuantity(unresolvedExceptionQty),
      unresolvedExceptionCount,
    }),
    exceptionsByCategory: Object.freeze(exceptionsByCategory),
    provenance: Object.freeze({
      verifiedEvidence: Object.freeze(verifiedEvidence),
      callerAssumptions: Object.freeze(callerAssumptions),
    }),
    executionReconciliation,
    p373DiagnosticReport: executionReconciliation.p373DiagnosticReport,
    issues: Object.freeze(issues),
  });
}
