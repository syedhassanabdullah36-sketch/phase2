/**
 * DISTROVA — P6.13: Partial Fulfilment, Backorders & Delivery Handover.
 *
 * Module Version: `p6.13.v1`
 *
 * CRITICAL AUTHORITY & INFRASTRUCTURE BOUNDARY (VERIFIED):
 * - Pure deterministic partial-fulfilment planning, exact BigInt quantity
 *   conservation (`Ordered = Fulfilled + Remaining + Cancelled`), explicit
 *   backorder tracking, multi-batch/duplicate-command validation, P6.12
 *   allocation-evidence binding, delivery-handover readiness evaluation,
 *   immutable snapshot integrity verification, and a strictly fail-closed
 *   execution boundary.
 * - Reuses P6.02 (`P6_OWNER_DECISION_REGISTER`, `SALES_ORDER_TRANSITIONS`,
 *   `SALES_PROVISIONAL_PERMISSIONS`), P6.07 (`TransactionalUnitOfWork`,
 *   `createCanonicalLockKey`, `sortAndDedupeCanonicalLocks`), and P6.12
 *   (`verifyFulfilmentPlanSnapshot`, `ImmutableFulfilmentPlanSnapshot`).
 * - Preserves `QUANTITY_SCALE = 1000` exact BigInt arithmetic with zero floats
 *   and zero negative quantities.
 * - Backorders and delivery handovers are planning/readiness records ONLY:
 *   they NEVER post stock movements, NEVER consume P3.5 reservations, NEVER
 *   finalize invoices, and NEVER mutate confirmed pricing snapshots.
 * - Live PostgreSQL ACID (`RC-DB-01`, `P2.4`), durable idempotency
 *   (`RC-IDEM-01`), shared P3.3/P3.5 transactions (`P3_5_HIGH_01_UNRESOLVED`),
 *   warehouse posting (`WAREHOUSE_POSTING_DISABLED`), and owner policy gates
 *   (`P6-OD-01`, `P6-OD-06`, `P6-OD-09`) remain unresolved.
 */

import type { BatchId } from '../../src/shared/batchInventory.ts';
import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_SCALE,
} from '../../src/shared/constants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import type { ReservationId } from '../../src/shared/inventoryReservation.ts';
import type { OutletId } from '../../src/shared/outletIdentityContracts.ts';
import type {
  CustomerId,
  PartyId,
  PartyLifecycleStatus,
} from '../../src/shared/partyIdentityContracts.ts';
import type {
  CustomerLifecycleStatus,
  CustomerRelationshipId,
} from '../../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_ORDER_TRANSITIONS,
  SALES_PROVISIONAL_PERMISSIONS,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
  type SalesPriceSnapshotId,
} from '../../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';
import {
  verifyFulfilmentPlanSnapshot,
  type ImmutableFulfilmentPlanSnapshot,
} from './orderFulfilment.ts';

export const PARTIAL_FULFILMENT_VERSION = 'p6.13.v1' as const;
export const PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const PARTIAL_FULFILMENT_QUANTITY_SCALE = QUANTITY_SCALE;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const CANONICAL_FNV_DIGEST_HEX_PATTERN = /^[a-f0-9]{32}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID_LENGTH = 128;
const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 25_000;

export type PricingSnapshotDigestAlgorithm =
  | 'sha256'
  | typeof PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM;

export type BackorderStatus =
  | 'none'
  | 'open_backorder'
  | 'partially_allocated_backorder'
  | 'fulfilled';

export type PartialFulfilmentPlanStatus =
  | 'FULL_FULFILMENT_PLANNED'
  | 'PARTIAL_FULFILMENT_PLANNED'
  | 'BLOCKED_SHORTAGE_OR_EXCEPTION'
  | 'REJECTED';

export type HandoverReadinessStatus =
  | 'NOT_READY_POLICY_BLOCKED'
  | 'NOT_READY_MISSING_EVIDENCE'
  | 'NOT_READY_UNAUTHORIZED'
  | 'BLOCKED_EXCEPTION'
  | 'REJECTED';

export type PartialFulfilmentReasonCode =
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'WAREHOUSE_ACCESS_DENIED'
  | 'INVALID_INPUT'
  | 'UNSAFE_OBJECT_STRUCTURE'
  | 'ORDER_NOT_ELIGIBLE'
  | 'ORDER_TERMINAL_STATE'
  | 'CUSTOMER_NOT_ELIGIBLE'
  | 'CUSTOMER_OR_ORDER_IDENTITY_MISMATCH'
  | 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH'
  | 'DUPLICATE_ORDER_LINE'
  | 'DUPLICATE_BATCH_REF'
  | 'DUPLICATE_BATCH_LEG'
  | 'DUPLICATE_COMMAND_IDEMPOTENCY'
  | 'AMBIGUOUS_RETRY_OUTCOME'
  | 'NEGATIVE_QUANTITY_FORBIDDEN'
  | 'INVALID_QUANTITY_CONSERVATION'
  | 'OVER_FULFILMENT_FORBIDDEN'
  | 'PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN'
  | 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN'
  | 'RESERVATION_MISSING'
  | 'RESERVATION_SCOPE_MISMATCH'
  | 'ALLOCATION_SNAPSHOT_INVALID'
  | 'ALLOCATION_SNAPSHOT_SCOPE_MISMATCH'
  | 'ALLOCATION_SNAPSHOT_STALE'
  | 'ALLOCATION_PICK_EVIDENCE_MISSING'
  | 'BATCH_EXCEEDS_ALLOCATION_EVIDENCE'
  | 'PARTIAL_FULFILMENT_DISALLOWED'
  | 'BACKORDER_REMAINING_OPEN'
  | 'SILENT_CANCELLATION_FORBIDDEN'
  | 'HANDOVER_EVIDENCE_MISSING'
  | 'HANDOVER_NOT_AUTHORIZED'
  | 'LIFECYCLE_TRANSITION_POLICY_BLOCKED'
  | 'SNAPSHOT_VERSION_UNSUPPORTED'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'SNAPSHOT_RECOMPUTATION_MISMATCH'
  | 'SNAPSHOT_NOT_IMMUTABLE'
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED'
  | 'WAREHOUSE_POSTING_DISABLED';

export interface PartialFulfilmentDiagnostic {
  readonly code: PartialFulfilmentReasonCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly path: string;
  readonly message: string;
}

export interface PartialFulfilmentOrderLineInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly salesOrderId: SalesOrderId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Immutable confirmed price snapshot reference — never mutated or cleared. */
  readonly priceSnapshotId: SalesPriceSnapshotId;
  /** Exact scaled BigInt (QUANTITY_SCALE = 1000). */
  readonly orderedQty: bigint;
  /** Exact cumulative qty already fulfilled in prior batches. */
  readonly alreadyFulfilledQty: bigint;
  /** Explicit prior cancelled qty (never silently modified by planning). */
  readonly cancelledQty: bigint;
  readonly reservationId: ReservationId | null;
}

export interface PriorFulfilmentBatchLegInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId;
  readonly reservationId: ReservationId | null;
  readonly fulfilledQty: bigint;
}

export interface PriorFulfilmentBatchInput {
  readonly batchRefId: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly customerId: CustomerId;
  readonly warehouseId: WarehouseId;
  readonly allocationPlanSnapshotId: string;
  readonly allocationPlanDigest: string;
  readonly commitStatus: 'committed_simulated' | 'ambiguous_unknown';
  readonly createdAtIso: string;
  readonly legs: readonly PriorFulfilmentBatchLegInput[];
}

export interface ProposedFulfilmentBatchLegInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId;
  readonly reservationId: ReservationId | null;
  readonly pickSequence: number;
  readonly plannedQty: bigint;
}

export interface ProposedFulfilmentBatchInput {
  readonly batchRefId: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly customerId: CustomerId;
  readonly warehouseId: WarehouseId;
  readonly legs: readonly ProposedFulfilmentBatchLegInput[];
}

export interface DeliveryHandoverInput {
  readonly handoverId: string;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly customerId: CustomerId;
  readonly warehouseId: WarehouseId;
  readonly deliveryOutletId: OutletId | null;
  readonly recipientReference: string | null;
  readonly transportManifestRef: string | null;
  readonly handoverRequestedAtIso: string;
  /** Caller-supplied flag; never bypasses server auth or policy gates. */
  readonly ownerApprovalClaim?: boolean;
}

export interface PartialFulfilmentPlanningRequest {
  readonly planId: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly orderVersion: number;
  readonly orderStatus: SalesOrderStatus;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly customerLifecycleStatus: CustomerLifecycleStatus;
  readonly fulfilmentWarehouseId: WarehouseId;
  /** Preserved confirmed order pricing snapshot identifier & digest. */
  readonly confirmedPricingSnapshotId: SalesPriceSnapshotId;
  readonly confirmedPricingSnapshotDigest: string;
  /**
   * Explicit algorithm discriminator for `confirmedPricingSnapshotDigest`.
   * Defaults strictly to `'sha256'` (64-hex) when omitted so bare 32-hex digests
   * are never silently accepted or reinterpreted. Pass `'canonical-json-fnv1a64x2'`
   * explicitly when binding a P6.08 `ImmutablePricingCalculationSnapshot.integrityDigest`.
   */
  readonly confirmedPricingSnapshotDigestAlgorithm?: PricingSnapshotDigestAlgorithm;
  readonly evaluatedAtIso: string;
  readonly maxAllocationAgeSeconds: number;
  readonly allowPartialFulfilment: boolean;
  /** Verified P6.12 allocation plan snapshot (never re-allocated here). */
  readonly allocationPlanSnapshot: ImmutableFulfilmentPlanSnapshot;
  readonly lines: readonly PartialFulfilmentOrderLineInput[];
  readonly priorBatches: readonly PriorFulfilmentBatchInput[];
  readonly proposedBatch: ProposedFulfilmentBatchInput;
  readonly handover: DeliveryHandoverInput | null;
}

export interface PartialFulfilmentLinePlan {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId;
  readonly reservationId: ReservationId | null;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly orderedQty: bigint;
  readonly priorFulfilledQty: bigint;
  readonly thisBatchQty: bigint;
  readonly projectedFulfilledQty: bigint;
  readonly remainingBackorderQty: bigint;
  readonly cancelledQty: bigint;
  readonly backorderStatus: BackorderStatus;
  readonly exceptionCodes: readonly PartialFulfilmentReasonCode[];
}

export interface BackorderEntry {
  readonly backorderId: string;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId;
  readonly originalOrderedQty: bigint;
  readonly fulfilledToDateIncludingBatchQty: bigint;
  readonly cancelledQty: bigint;
  readonly openBackorderQty: bigint;
  readonly status: BackorderStatus;
  readonly reasonCodes: readonly PartialFulfilmentReasonCode[];
}

export interface HandoverReadinessReport {
  readonly evaluated: boolean;
  readonly handoverId: string | null;
  readonly status: HandoverReadinessStatus;
  readonly impliesStockPosting: false;
  readonly impliesReservationConsumption: false;
  readonly impliesInvoiceFinalization: false;
  readonly blockedPolicyGates: readonly ('P6-OD-06' | 'P6-OD-09')[];
  readonly missingEvidence: readonly string[];
  readonly diagnostics: readonly PartialFulfilmentDiagnostic[];
}

export interface LifecycleTransitionAssessment {
  readonly fromStatus: SalesOrderStatus;
  readonly proposedToStatus: SalesOrderStatus;
  readonly transitionAllowedByTable: boolean;
  readonly transitionStatus: 'BLOCKED_UNRESOLVED_POLICY' | 'ILLEGAL_TRANSITION';
  readonly requiredPolicyGates: readonly string[];
  readonly blockedPolicyGates: readonly string[];
}

export interface SerializedPartialFulfilmentLinePlan {
  readonly salesOrderLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly reservationId: string | null;
  readonly priceSnapshotId: string;
  readonly orderedQtyScaled: string;
  readonly priorFulfilledQtyScaled: string;
  readonly thisBatchQtyScaled: string;
  readonly projectedFulfilledQtyScaled: string;
  readonly remainingBackorderQtyScaled: string;
  readonly cancelledQtyScaled: string;
  readonly backorderStatus: BackorderStatus;
  readonly exceptionCodes: readonly PartialFulfilmentReasonCode[];
}

export interface SerializedProposedBatchLeg {
  readonly salesOrderLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly batchId: string;
  readonly reservationId: string;
  readonly pickSequence: number;
  readonly plannedQtyScaled: string;
}

export interface SerializedBackorderEntry {
  readonly backorderId: string;
  readonly salesOrderId: string;
  readonly salesOrderLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly originalOrderedQtyScaled: string;
  readonly fulfilledToDateIncludingBatchQtyScaled: string;
  readonly cancelledQtyScaled: string;
  readonly openBackorderQtyScaled: string;
  readonly status: BackorderStatus;
  readonly reasonCodes: readonly PartialFulfilmentReasonCode[];
}

export interface ImmutablePartialFulfilmentSnapshot {
  readonly version: typeof PARTIAL_FULFILMENT_VERSION;
  readonly integrityAlgorithm: typeof PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly planId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly quantityScale: typeof PARTIAL_FULFILMENT_QUANTITY_SCALE;
  readonly isImmutable: true;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly isDeliveryPosted: false;
  readonly isInvoiceFinalized: false;
  readonly isPricingSnapshotMutated: false;
  readonly isWarehousePostingEnabled: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly status: PartialFulfilmentPlanStatus;
  readonly header: {
    readonly tenantId: string;
    readonly salesOrderId: string;
    readonly orderVersion: number;
    readonly orderStatus: SalesOrderStatus;
    readonly partyId: string;
    readonly customerId: string;
    readonly customerRelationshipId: string;
    readonly fulfilmentWarehouseId: string;
    readonly batchRefId: string;
    readonly idempotencyKey: string;
    readonly allocationPlanId: string;
    readonly allocationPlanDigest: string;
    readonly confirmedPricingSnapshotId: string;
    readonly confirmedPricingSnapshotDigest: string;
    readonly confirmedPricingSnapshotDigestAlgorithm: PricingSnapshotDigestAlgorithm;
    readonly evaluatedAtIso: string;
    readonly allowPartialFulfilment: boolean;
  };
  readonly linePlans: readonly SerializedPartialFulfilmentLinePlan[];
  readonly proposedLegs: readonly SerializedProposedBatchLeg[];
  readonly backorders: readonly SerializedBackorderEntry[];
  readonly totals: {
    readonly totalOrderedQtyScaled: string;
    readonly totalPriorFulfilledQtyScaled: string;
    readonly totalThisBatchQtyScaled: string;
    readonly totalProjectedFulfilledQtyScaled: string;
    readonly totalRemainingBackorderQtyScaled: string;
    readonly totalCancelledQtyScaled: string;
    readonly totalProposedLegs: number;
    readonly openBackorderCount: number;
  };
  readonly lifecycleAssessment: LifecycleTransitionAssessment;
  readonly handoverStatus: HandoverReadinessStatus;
  readonly unmetPrerequisites: readonly string[];
}

export interface PartialFulfilmentPlanningResult {
  readonly ok: boolean;
  readonly status: PartialFulfilmentPlanStatus;
  readonly isExecutionReady: false;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly isDeliveryPosted: false;
  readonly isInvoiceFinalized: false;
  readonly isPricingSnapshotMutated: false;
  readonly isWarehousePostingEnabled: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly snapshot: ImmutablePartialFulfilmentSnapshot | null;
  readonly linePlans: readonly PartialFulfilmentLinePlan[];
  readonly backorders: readonly BackorderEntry[];
  readonly handoverReadiness: HandoverReadinessReport;
  readonly lifecycleAssessment: LifecycleTransitionAssessment | null;
  readonly unmetPrerequisites: readonly string[];
  readonly diagnostics: readonly PartialFulfilmentDiagnostic[];
}

export interface PartialFulfilmentSnapshotVerificationResult {
  readonly valid: boolean;
  readonly version: string | null;
  readonly diagnostics: readonly PartialFulfilmentDiagnostic[];
}

export interface PartialFulfilmentExecutionPorts {
  readonly stockLedger: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly reservation: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly salesOrder: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly backorder: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly idempotency: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly auditOutbox: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
}

export interface ExecutePartialFulfilmentCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly planSnapshot: ImmutablePartialFulfilmentSnapshot;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly knownIdempotencyOutcome?: {
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly outcome: 'committed_simulated' | 'ambiguous_unknown';
  } | null;
  /** Strictly ignored; P6-OD-01/06/09 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface PartialFulfilmentExecutionResult {
  readonly ok: false;
  readonly status: 'blocked_no_atomic_transaction' | 'blocked_unresolved_policy' | 'rejected';
  readonly code: PartialFulfilmentReasonCode;
  readonly message: string;
  readonly blockedDecisionIds: readonly ('P6-OD-01' | 'P6-OD-06' | 'P6-OD-09')[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isWarehousePostingEnabled: false;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly isDeliveryPosted: false;
  readonly isInvoiceFinalized: false;
  readonly mutationsPerformed: false;
  readonly canonicalLockOrder: readonly CanonicalLockKey[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTrimmedId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= MAX_ID_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function parseIsoUtcSeconds(iso: string): bigint | null {
  if (!STRICT_ISO_UTC_PATTERN.test(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  const y = BigInt(year);
  const prevY = y - 1n;
  const monthOffsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days =
    prevY * 365n +
    prevY / 4n -
    prevY / 100n +
    prevY / 400n +
    BigInt(monthOffsets[month - 1] + (month > 2 && isLeap ? 1 : 0) + (day - 1));
  return days * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
}

function diag(
  code: PartialFulfilmentReasonCode,
  severity: PartialFulfilmentDiagnostic['severity'],
  path: string,
  message: string,
): PartialFulfilmentDiagnostic {
  return Object.freeze({ code, severity, path, message });
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: PartialFulfilmentDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input nesting exceeds safe depth.'));
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input graph exceeds safe node bound.'));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Circular object reference rejected.'));
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}[${i}]`, 'Sparse or accessor array rejected.'));
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Only plain data objects and arrays are accepted.'));
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, `Forbidden key "${String(key)}" rejected.`));
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}.${key}`, 'Accessor properties are rejected.'));
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(utf16Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function computeCanonicalDigest(payload: unknown): string {
  const text = canonicalJsonStringify(payload);
  const MASK_64 = 0xffffffffffffffffn;
  const PRIME_64 = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const code = BigInt(text.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * PRIME_64) & MASK_64;
    h2 ^= code ^ BigInt((i + 1) & 0xff);
    h2 = (h2 * PRIME_64) & MASK_64;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function collectExecutionPrerequisites(): string[] {
  return [
    'P6-OD-01_UNRESOLVED',
    'P6-OD-06_UNRESOLVED',
    'P6-OD-09_UNRESOLVED',
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'RC-IDEM-01_NO_DURABLE_IDEMPOTENCY',
    'P3_5_HIGH_01_DISJOINT_LEDGER_RESERVATION_TX',
    'WAREHOUSE_POSTING_DISABLED',
  ];
}

function emptyHandoverReport(status: HandoverReadinessStatus, reason?: PartialFulfilmentDiagnostic): HandoverReadinessReport {
  return {
    evaluated: status !== 'REJECTED',
    handoverId: null,
    status,
    impliesStockPosting: false,
    impliesReservationConsumption: false,
    impliesInvoiceFinalization: false,
    blockedPolicyGates: ['P6-OD-06', 'P6-OD-09'],
    missingEvidence: [],
    diagnostics: reason ? [reason] : [],
  };
}

function rejectPlan(
  diagnostics: readonly PartialFulfilmentDiagnostic[],
  handoverStatus: HandoverReadinessStatus = 'REJECTED',
): PartialFulfilmentPlanningResult {
  return deepFreeze({
    ok: false,
    status: 'REJECTED',
    isExecutionReady: false,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isDeliveryPosted: false,
    isInvoiceFinalized: false,
    isPricingSnapshotMutated: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    snapshot: null,
    linePlans: [],
    backorders: [],
    handoverReadiness: emptyHandoverReport(handoverStatus, diagnostics[0]),
    lifecycleAssessment: null,
    unmetPrerequisites: ['PLANNING_INPUT_REJECTED'],
    diagnostics,
  });
}

function validateAuthAndWarehouse(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
}): PartialFulfilmentDiagnostic | null {
  if (
    !params.tenantContext ||
    params.tenantContext.source !== 'auth_token' ||
    params.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    return diag(
      'UNVERIFIED_TENANT_CONTEXT',
      'blocking',
      'tenantContext',
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    );
  }
  if (params.tenantContext.tenantId !== params.targetTenantId) {
    return diag(
      'TENANT_MISMATCH',
      'blocking',
      'targetTenantId',
      'targetTenantId does not match verified TenantContext.tenantId.',
    );
  }
  if (params.principal?.actorKind === ActorKind.AiAgent) {
    return diag(
      'AI_ACTOR_FORBIDDEN',
      'blocking',
      'principal.actorKind',
      'AI actors are forbidden from consequential fulfilment, backorder, or delivery handover operations (NO_AI).',
    );
  }
  const guard = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: params.targetTenantId,
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
    isStateMutating: false,
  });
  if (!guard.allowed) {
    const code: PartialFulfilmentReasonCode =
      params.principal.tenantId !== params.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED';
    return diag(code, 'blocking', 'principal', guard.reason);
  }
  const grant = params.warehouseAccessGrant;
  if (
    !grant ||
    grant.status !== 'explicit_allowlist' ||
    grant.source !== 'server_verified_allowlist' ||
    grant.tenantId !== params.targetTenantId ||
    !grant.allowedWarehouseIds.includes(params.warehouseId)
  ) {
    return diag(
      'WAREHOUSE_ACCESS_DENIED',
      'blocking',
      'warehouseAccessGrant',
      'Missing or non-matching server-verified WarehouseAccessGrant (MW_GAP_10).',
    );
  }
  return null;
}

/**
 * Construct canonical P6.05 lock keys using P6.07 lock-tier authority.
 */
export function buildPartialFulfilmentLockKeys(params: {
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly legs: readonly {
    readonly reservationId: string;
    readonly productId: string;
    readonly batchId: string;
  }[];
}): readonly CanonicalLockKey[] {
  const keys: CanonicalLockKey[] = [
    createCanonicalLockKey('idempotency', params.tenantId, `sales_partial_fulfil:${params.idempotencyKey}`),
    createCanonicalLockKey('sales_order', params.tenantId, params.salesOrderId),
  ];
  for (const leg of params.legs) {
    keys.push(createCanonicalLockKey('reservation', params.tenantId, leg.reservationId));
    keys.push(createCanonicalLockKey('product', params.tenantId, `${params.warehouseId}:${leg.productId}`));
    keys.push(createCanonicalLockKey('batch', params.tenantId, `${params.warehouseId}:${leg.productId}:${leg.batchId}`));
  }
  return sortAndDedupeCanonicalLocks(keys);
}

// ---------------------------------------------------------------------------
// 1. Pure Deterministic Partial Fulfilment, Backorder & Handover Planner
// ---------------------------------------------------------------------------

/**
 * Deterministically plan a partial (or final) fulfilment batch against a
 * confirmed order and verified P6.12 allocation snapshot, enforce exact BigInt
 * conservation (`Ordered = Fulfilled + Remaining + Cancelled`), track explicit
 * backorders without silent cancellation, validate multi-batch duplicate
 * protection, preserve confirmed pricing snapshots, and evaluate delivery
 * handover readiness.
 *
 * ZERO stock movements are posted. ZERO reservations are consumed.
 * ZERO invoices are finalized. ZERO delivery handovers are executed.
 */
export function planPartialFulfilmentAndBackorders(
  request: PartialFulfilmentPlanningRequest,
): PartialFulfilmentPlanningResult {
  const diagnostics: PartialFulfilmentDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) {
    return rejectPlan(diagnostics);
  }

  // 1. Auth, TenantContext, NO_AI, WarehouseAccessGrant
  const authErr = validateAuthAndWarehouse({
    principal: request.principal,
    tenantContext: request.tenantContext,
    warehouseAccessGrant: request.warehouseAccessGrant,
    targetTenantId: request.targetTenantId,
    warehouseId: request.fulfilmentWarehouseId,
  });
  if (authErr) {
    return rejectPlan([authErr], 'NOT_READY_UNAUTHORIZED');
  }

  // 2. Identifiers, timestamps, bounds & confirmed pricing snapshot evidence
  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.targetTenantId) ||
    !isValidTrimmedId(request.salesOrderId) ||
    !isValidTrimmedId(request.partyId) ||
    !isValidTrimmedId(request.customerId) ||
    !isValidTrimmedId(request.customerRelationshipId) ||
    !isValidTrimmedId(request.fulfilmentWarehouseId) ||
    !Number.isSafeInteger(request.orderVersion) ||
    request.orderVersion < 1 ||
    !Number.isSafeInteger(request.maxAllocationAgeSeconds) ||
    request.maxAllocationAgeSeconds < 0 ||
    typeof request.allowPartialFulfilment !== 'boolean'
  ) {
    return rejectPlan([
      diag('INVALID_INPUT', 'blocking', 'request', 'Invalid plan/order/customer identifiers, version, maxAllocationAgeSeconds, or allowPartialFulfilment.'),
    ]);
  }
  const pricingDigestAlgorithm: unknown =
    request.confirmedPricingSnapshotDigestAlgorithm === undefined
      ? 'sha256'
      : request.confirmedPricingSnapshotDigestAlgorithm;
  if (
    pricingDigestAlgorithm !== 'sha256' &&
    pricingDigestAlgorithm !== PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM
  ) {
    return rejectPlan([
      diag(
        'PRICING_SNAPSHOT_MISSING_OR_MISMATCH',
        'blocking',
        'confirmedPricingSnapshotDigestAlgorithm',
        'Unsupported pricing snapshot digest algorithm. Expected "sha256" or "canonical-json-fnv1a64x2".',
      ),
    ]);
  }
  const pricingDigestPattern =
    pricingDigestAlgorithm === 'sha256' ? SHA256_HEX_PATTERN : CANONICAL_FNV_DIGEST_HEX_PATTERN;
  if (
    !isValidTrimmedId(request.confirmedPricingSnapshotId) ||
    typeof request.confirmedPricingSnapshotDigest !== 'string' ||
    !pricingDigestPattern.test(request.confirmedPricingSnapshotDigest)
  ) {
    return rejectPlan([
      diag(
        'PRICING_SNAPSHOT_MISSING_OR_MISMATCH',
        'blocking',
        'confirmedPricingSnapshot',
        pricingDigestAlgorithm === 'sha256'
          ? 'Confirmed pricing snapshot ID and 64-hex sha256 digest must be preserved verbatim.'
          : 'Confirmed pricing snapshot ID and 32-hex canonical-json-fnv1a64x2 digest must be preserved verbatim.',
      ),
    ]);
  }
  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return rejectPlan([
      diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'evaluatedAtIso must be a valid strict ISO-8601 UTC timestamp.'),
    ]);
  }

  // 3. Order & Customer lifecycle eligibility against P6.02 SALES_ORDER_TRANSITIONS
  if (request.orderStatus === 'fulfilled' || request.orderStatus === 'cancelled') {
    return rejectPlan([
      diag(
        'ORDER_TERMINAL_STATE',
        'blocking',
        'orderStatus',
        `Order in terminal status "${request.orderStatus}" cannot accept fulfilment batches.`,
      ),
    ]);
  }
  const canFulfil = SALES_ORDER_TRANSITIONS.some(
    (r) => r.from === request.orderStatus && (r.to === 'partially_fulfilled' || r.to === 'fulfilled'),
  );
  if (!canFulfil) {
    return rejectPlan([
      diag(
        'ORDER_NOT_ELIGIBLE',
        'blocking',
        'orderStatus',
        `Order status "${request.orderStatus}" is not eligible for fulfilment (must be "confirmed" or "partially_fulfilled").`,
      ),
    ]);
  }
  if (request.partyLifecycleStatus !== 'active' || request.customerLifecycleStatus !== 'active') {
    return rejectPlan([
      diag(
        'CUSTOMER_NOT_ELIGIBLE',
        'blocking',
        'partyLifecycleStatus',
        `Active party and customer lifecycle required (party=${request.partyLifecycleStatus}, customer=${request.customerLifecycleStatus}).`,
      ),
    ]);
  }

  // 4. Verify P6.12 allocation plan snapshot integrity, scope & freshness
  const allocVerify = verifyFulfilmentPlanSnapshot(request.allocationPlanSnapshot);
  if (!allocVerify.valid) {
    return rejectPlan([
      diag(
        'ALLOCATION_SNAPSHOT_INVALID',
        'blocking',
        'allocationPlanSnapshot',
        'P6.12 allocation snapshot failed integrity or conservation verification.',
      ),
    ]);
  }
  const allocSnap = request.allocationPlanSnapshot;
  if (
    allocSnap.header.tenantId !== request.targetTenantId ||
    allocSnap.header.salesOrderId !== request.salesOrderId ||
    allocSnap.header.fulfilmentWarehouseId !== request.fulfilmentWarehouseId ||
    allocSnap.header.orderVersion !== request.orderVersion
  ) {
    return rejectPlan([
      diag(
        'ALLOCATION_SNAPSHOT_SCOPE_MISMATCH',
        'blocking',
        'allocationPlanSnapshot.header',
        'P6.12 allocation snapshot tenant, order, warehouse, or version does not match request.',
      ),
    ]);
  }
  const allocSec = parseIsoUtcSeconds(allocSnap.header.evaluatedAtIso);
  if (
    allocSec === null ||
    allocSec > evalSec ||
    evalSec - allocSec > BigInt(request.maxAllocationAgeSeconds)
  ) {
    return rejectPlan([
      diag(
        'ALLOCATION_SNAPSHOT_STALE',
        'blocking',
        'allocationPlanSnapshot.header.evaluatedAtIso',
        'P6.12 allocation snapshot is stale or future-dated.',
      ),
    ]);
  }

  // 5. Validate order lines and initial conservation (Ordered = AlreadyFulfilled + PriorRemaining + Cancelled)
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return rejectPlan([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one order line is required.')]);
  }
  const lineById = new Map<string, PartialFulfilmentOrderLineInput>();
  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.salesOrderLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId)
    ) {
      diagnostics.push(diag('INVALID_INPUT', 'blocking', lp, 'Line IDs must be valid trimmed strings.'));
      continue;
    }
    if (lineById.has(line.salesOrderLineId)) {
      diagnostics.push(diag('DUPLICATE_ORDER_LINE', 'blocking', `${lp}.salesOrderLineId`, `Duplicate order line "${line.salesOrderLineId}".`));
      continue;
    }
    if (line.tenantId !== request.targetTenantId) {
      diagnostics.push(diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Order line belongs to a different tenant.'));
      continue;
    }
    if (line.salesOrderId !== request.salesOrderId) {
      diagnostics.push(diag('CUSTOMER_OR_ORDER_IDENTITY_MISMATCH', 'blocking', `${lp}.salesOrderId`, 'Order line belongs to a different salesOrderId.'));
      continue;
    }
    if (line.warehouseId !== request.fulfilmentWarehouseId) {
      diagnostics.push(diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${lp}.warehouseId`, 'Line warehouse does not match order fulfilmentWarehouseId.'));
      continue;
    }
    if (!isValidTrimmedId(line.priceSnapshotId)) {
      diagnostics.push(diag('PRICING_SNAPSHOT_MISSING_OR_MISMATCH', 'blocking', `${lp}.priceSnapshotId`, 'Line must preserve a valid confirmed priceSnapshotId.'));
      continue;
    }
    if (
      typeof line.orderedQty !== 'bigint' ||
      typeof line.alreadyFulfilledQty !== 'bigint' ||
      typeof line.cancelledQty !== 'bigint'
    ) {
      diagnostics.push(diag('INVALID_QUANTITY_CONSERVATION', 'blocking', lp, 'Line quantities must be BigInt (QUANTITY_SCALE = 1000).'));
      continue;
    }
    if (line.orderedQty < 0n || line.alreadyFulfilledQty < 0n || line.cancelledQty < 0n) {
      diagnostics.push(diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', lp, 'Negative line quantities are forbidden.'));
      continue;
    }
    if (line.orderedQty === 0n || line.orderedQty > MAX_INVENTORY_SCALED_QUANTITY) {
      diagnostics.push(diag('INVALID_QUANTITY_CONSERVATION', 'blocking', `${lp}.orderedQty`, 'orderedQty must be strictly positive and bounded.'));
      continue;
    }
    if (line.alreadyFulfilledQty + line.cancelledQty > line.orderedQty) {
      diagnostics.push(diag('OVER_FULFILMENT_FORBIDDEN', 'blocking', lp, 'alreadyFulfilledQty + cancelledQty exceeds orderedQty.'));
      continue;
    }
    lineById.set(line.salesOrderLineId, line);
  }
  if (diagnostics.some((d) => d.severity === 'blocking')) {
    return rejectPlan(diagnostics);
  }

  // 6. Validate prior batches (multi-batch consistency, duplicates, ambiguous retries)
  const seenBatchRefs = new Set<string>();
  const priorByIdempotency = new Map<string, PriorFulfilmentBatchInput>();
  const priorSumByLine = new Map<string, bigint>();

  for (let i = 0; i < request.priorBatches.length; i += 1) {
    const pb = request.priorBatches[i];
    const pp = `priorBatches[${i}]`;
    if (
      !isValidTrimmedId(pb.batchRefId) ||
      !isValidTrimmedId(pb.idempotencyKey) ||
      !SHA256_HEX_PATTERN.test(pb.requestHashSha256)
    ) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', pp, 'Prior batch identifiers or request hash invalid.')]);
    }
    if (pb.tenantId !== request.targetTenantId) {
      return rejectPlan([diag('TENANT_MISMATCH', 'blocking', `${pp}.tenantId`, 'Prior batch belongs to a different tenant.')]);
    }
    if (pb.salesOrderId !== request.salesOrderId || pb.customerId !== request.customerId) {
      return rejectPlan([diag('CUSTOMER_OR_ORDER_IDENTITY_MISMATCH', 'blocking', pp, 'Prior batch order/customer mismatch.')]);
    }
    if (pb.warehouseId !== request.fulfilmentWarehouseId) {
      return rejectPlan([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${pp}.warehouseId`, 'Prior batch warehouse mismatch.')]);
    }
    if (seenBatchRefs.has(pb.batchRefId)) {
      return rejectPlan([diag('DUPLICATE_BATCH_REF', 'blocking', `${pp}.batchRefId`, `Duplicate prior batch "${pb.batchRefId}".`)]);
    }
    if (priorByIdempotency.has(pb.idempotencyKey)) {
      return rejectPlan([diag('DUPLICATE_COMMAND_IDEMPOTENCY', 'blocking', `${pp}.idempotencyKey`, `Duplicate prior idempotencyKey "${pb.idempotencyKey}".`)]);
    }
    seenBatchRefs.add(pb.batchRefId);
    priorByIdempotency.set(pb.idempotencyKey, pb);

    if (pb.commitStatus === 'ambiguous_unknown') {
      return rejectPlan([
        diag('AMBIGUOUS_RETRY_OUTCOME', 'blocking', `${pp}.commitStatus`, `Prior batch "${pb.batchRefId}" has ambiguous commit status; fail closed before planning another batch.`),
      ]);
    }

    for (let j = 0; j < pb.legs.length; j += 1) {
      const leg = pb.legs[j];
      const line = lineById.get(leg.salesOrderLineId);
      if (!line) {
        return rejectPlan([diag('INVALID_INPUT', 'blocking', `${pp}.legs[${j}]`, 'Prior batch references unknown order line.')]);
      }
      if (leg.productId !== line.productId || leg.baseUnitId !== line.baseUnitId) {
        return rejectPlan([diag('PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN', 'blocking', `${pp}.legs[${j}]`, 'Prior batch leg product/unit mismatch.')]);
      }
      if (leg.warehouseId !== line.warehouseId) {
        return rejectPlan([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${pp}.legs[${j}]`, 'Prior batch leg warehouse mismatch.')]);
      }
      if (typeof leg.fulfilledQty !== 'bigint' || leg.fulfilledQty <= 0n) {
        return rejectPlan([diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', `${pp}.legs[${j}].fulfilledQty`, 'Prior batch leg quantity must be strictly positive BigInt.')]);
      }
      priorSumByLine.set(leg.salesOrderLineId, (priorSumByLine.get(leg.salesOrderLineId) ?? 0n) + leg.fulfilledQty);
    }
  }

  for (const [lineId, line] of lineById) {
    const priorSum = priorSumByLine.get(lineId) ?? 0n;
    if (priorSum !== line.alreadyFulfilledQty) {
      return rejectPlan([
        diag(
          'INVALID_QUANTITY_CONSERVATION',
          'blocking',
          `line:${lineId}`,
          `Prior batch leg sum (${priorSum.toString()}) does not equal line.alreadyFulfilledQty (${line.alreadyFulfilledQty.toString()}).`,
        ),
      ]);
    }
  }

  // 7. Validate proposed fulfilment batch (identity, duplicates, retry safety)
  const prop = request.proposedBatch;
  if (
    !prop ||
    !isValidTrimmedId(prop.batchRefId) ||
    !isValidTrimmedId(prop.idempotencyKey) ||
    !SHA256_HEX_PATTERN.test(prop.requestHashSha256)
  ) {
    return rejectPlan([diag('INVALID_INPUT', 'blocking', 'proposedBatch', 'Invalid proposedBatch ID, idempotencyKey, or requestHashSha256.')]);
  }
  if (prop.tenantId !== request.targetTenantId) {
    return rejectPlan([diag('TENANT_MISMATCH', 'blocking', 'proposedBatch.tenantId', 'Proposed batch belongs to a different tenant.')]);
  }
  if (prop.salesOrderId !== request.salesOrderId || prop.customerId !== request.customerId) {
    return rejectPlan([diag('CUSTOMER_OR_ORDER_IDENTITY_MISMATCH', 'blocking', 'proposedBatch', 'Proposed batch order or customer does not match request.')]);
  }
  if (prop.warehouseId !== request.fulfilmentWarehouseId) {
    return rejectPlan([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', 'proposedBatch.warehouseId', 'Proposed batch warehouse does not match order fulfilmentWarehouseId.')]);
  }
  if (seenBatchRefs.has(prop.batchRefId)) {
    return rejectPlan([diag('DUPLICATE_BATCH_REF', 'blocking', 'proposedBatch.batchRefId', `Duplicate batch reference "${prop.batchRefId}" already exists.`)]);
  }
  const existingIdem = priorByIdempotency.get(prop.idempotencyKey);
  if (existingIdem) {
    return rejectPlan([
      diag(
        existingIdem.requestHashSha256 === prop.requestHashSha256 ? 'DUPLICATE_COMMAND_IDEMPOTENCY' : 'AMBIGUOUS_RETRY_OUTCOME',
        'blocking',
        'proposedBatch.idempotencyKey',
        `Idempotency key "${prop.idempotencyKey}" already used by prior batch "${existingIdem.batchRefId}".`,
      ),
    ]);
  }

  // Build lookup of P6.12 picking evidence legs
  const pickMap = new Map<string, { remainingPickQty: bigint; reservationId: string; productId: string; baseUnitId: string; warehouseId: string }>();
  for (const leg of allocSnap.pickingList) {
    const key = `${leg.salesOrderLineId}|${leg.pickSequence}|${leg.batchId}`;
    pickMap.set(key, {
      remainingPickQty: BigInt(leg.pickQtyScaled),
      reservationId: leg.reservationId,
      productId: leg.productId,
      baseUnitId: leg.baseUnitId,
      warehouseId: leg.warehouseId,
    });
  }

  // Validate proposed batch legs against lines and P6.12 picking evidence
  if (!Array.isArray(prop.legs) || prop.legs.length === 0) {
    return rejectPlan([diag('INVALID_INPUT', 'blocking', 'proposedBatch.legs', 'Proposed fulfilment batch must contain at least one leg.')]);
  }

  const seenLegKeys = new Set<string>();
  const batchQtyByLine = new Map<string, bigint>();
  const lineExceptionMap = new Map<string, PartialFulfilmentReasonCode[]>();
  const normalizedLegs: {
    readonly salesOrderLineId: SalesOrderLineId;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly warehouseId: WarehouseId;
    readonly batchId: BatchId;
    readonly reservationId: ReservationId;
    readonly pickSequence: number;
    readonly plannedQty: bigint;
  }[] = [];

  for (let i = 0; i < prop.legs.length; i += 1) {
    const leg = prop.legs[i];
    const lp = `proposedBatch.legs[${i}]`;
    const addLineErr = (lineId: string, code: PartialFulfilmentReasonCode, msg: string) => {
      const list = lineExceptionMap.get(lineId) ?? [];
      if (!list.includes(code)) list.push(code);
      lineExceptionMap.set(lineId, list);
      diagnostics.push(diag(code, 'blocking', lp, msg));
    };

    if (
      !isValidTrimmedId(leg.salesOrderLineId) ||
      !isValidTrimmedId(leg.productId) ||
      !isValidTrimmedId(leg.baseUnitId) ||
      !isValidTrimmedId(leg.batchId) ||
      !Number.isSafeInteger(leg.pickSequence) ||
      leg.pickSequence < 1
    ) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', lp, 'Proposed leg identifiers or pickSequence invalid.')]);
    }
    const line = lineById.get(leg.salesOrderLineId);
    if (!line) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', `${lp}.salesOrderLineId`, `Proposed leg references unknown order line "${leg.salesOrderLineId}".`)]);
    }
    if (typeof leg.plannedQty !== 'bigint' || leg.plannedQty < 0n) {
      return rejectPlan([diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', `${lp}.plannedQty`, 'Proposed leg plannedQty must be a non-negative BigInt.')]);
    }
    if (leg.plannedQty === 0n) {
      return rejectPlan([diag('INVALID_QUANTITY_CONSERVATION', 'blocking', `${lp}.plannedQty`, 'Proposed leg plannedQty must be strictly positive.')]);
    }
    if (leg.productId !== line.productId || leg.baseUnitId !== line.baseUnitId) {
      return rejectPlan([diag('PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN', 'blocking', lp, 'Unauthorized product or unit substitution rejected.')]);
    }
    if (leg.warehouseId !== line.warehouseId) {
      return rejectPlan([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${lp}.warehouseId`, 'Unauthorized warehouse substitution rejected.')]);
    }
    if (!isValidTrimmedId(leg.reservationId)) {
      addLineErr(leg.salesOrderLineId, 'RESERVATION_MISSING', `Proposed leg for line "${leg.salesOrderLineId}" lacks P3.5 reservationId.`);
      continue;
    }
    if (line.reservationId !== null && leg.reservationId !== line.reservationId) {
      addLineErr(leg.salesOrderLineId, 'RESERVATION_SCOPE_MISMATCH', 'Proposed leg reservationId does not match order line reservationId.');
      continue;
    }

    const legKey = `${leg.salesOrderLineId}|${leg.pickSequence}|${leg.batchId}`;
    if (seenLegKeys.has(legKey)) {
      return rejectPlan([diag('DUPLICATE_BATCH_LEG', 'blocking', lp, `Duplicate leg for "${legKey}" inside proposedBatch.`)]);
    }
    seenLegKeys.add(legKey);

    const pick = pickMap.get(legKey);
    if (!pick) {
      addLineErr(leg.salesOrderLineId, 'ALLOCATION_PICK_EVIDENCE_MISSING', `No matching P6.12 picking evidence for "${legKey}".`);
      continue;
    }
    if (
      pick.reservationId !== leg.reservationId ||
      pick.productId !== leg.productId ||
      pick.baseUnitId !== leg.baseUnitId ||
      pick.warehouseId !== leg.warehouseId
    ) {
      addLineErr(leg.salesOrderLineId, 'RESERVATION_SCOPE_MISMATCH', `P6.12 picking evidence scope mismatch for "${legKey}".`);
      continue;
    }
    if (leg.plannedQty > pick.remainingPickQty) {
      addLineErr(
        leg.salesOrderLineId,
        'BATCH_EXCEEDS_ALLOCATION_EVIDENCE',
        `Proposed qty (${leg.plannedQty.toString()}) exceeds P6.12 pick evidence (${pick.remainingPickQty.toString()}) for "${legKey}".`,
      );
      continue;
    }

    pick.remainingPickQty -= leg.plannedQty;
    batchQtyByLine.set(leg.salesOrderLineId, (batchQtyByLine.get(leg.salesOrderLineId) ?? 0n) + leg.plannedQty);
    normalizedLegs.push({
      salesOrderLineId: leg.salesOrderLineId,
      productId: leg.productId,
      baseUnitId: leg.baseUnitId,
      warehouseId: leg.warehouseId,
      batchId: leg.batchId,
      reservationId: leg.reservationId,
      pickSequence: leg.pickSequence,
      plannedQty: leg.plannedQty,
    });
  }

  // Deterministic UTF-16 sorting of proposed legs
  normalizedLegs.sort((a, b) => {
    const c1 = utf16Compare(a.salesOrderLineId, b.salesOrderLineId);
    if (c1 !== 0) return c1;
    if (a.pickSequence !== b.pickSequence) return a.pickSequence - b.pickSequence;
    return utf16Compare(a.batchId, b.batchId);
  });

  // 8. Compute line plans, exact conservation, and explicit backorder records
  const orderedLines = [...lineById.values()].sort((a, b) =>
    utf16Compare(a.salesOrderLineId, b.salesOrderLineId),
  );
  const linePlans: PartialFulfilmentLinePlan[] = [];
  const backorders: BackorderEntry[] = [];
  let hasBlockingLineError = diagnostics.some((d) => d.severity === 'blocking');
  let hasOpenBackorder = false;

  for (const line of orderedLines) {
    const thisBatchQty = batchQtyByLine.get(line.salesOrderLineId) ?? 0n;
    const projectedFulfilledQty = line.alreadyFulfilledQty + thisBatchQty;
    const exceptionCodes = [...(lineExceptionMap.get(line.salesOrderLineId) ?? [])];

    if (projectedFulfilledQty + line.cancelledQty > line.orderedQty) {
      exceptionCodes.push('OVER_FULFILMENT_FORBIDDEN');
      diagnostics.push(
        diag(
          'OVER_FULFILMENT_FORBIDDEN',
          'blocking',
          `line:${line.salesOrderLineId}`,
          `Projected fulfilled (${projectedFulfilledQty.toString()}) + cancelled (${line.cancelledQty.toString()}) exceeds ordered (${line.orderedQty.toString()}).`,
        ),
      );
      hasBlockingLineError = true;
    }

    const remainingBackorderQty =
      projectedFulfilledQty + line.cancelledQty <= line.orderedQty
        ? line.orderedQty - projectedFulfilledQty - line.cancelledQty
        : 0n;

    let backorderStatus: BackorderStatus = 'none';
    if (remainingBackorderQty === 0n) {
      backorderStatus = 'fulfilled';
    } else if (projectedFulfilledQty > 0n) {
      backorderStatus = 'partially_allocated_backorder';
      hasOpenBackorder = true;
      exceptionCodes.push('BACKORDER_REMAINING_OPEN');
    } else {
      backorderStatus = 'open_backorder';
      hasOpenBackorder = true;
      exceptionCodes.push('BACKORDER_REMAINING_OPEN');
    }

    if (remainingBackorderQty > 0n && !request.allowPartialFulfilment) {
      exceptionCodes.push('PARTIAL_FULFILMENT_DISALLOWED');
      diagnostics.push(
        diag(
          'PARTIAL_FULFILMENT_DISALLOWED',
          'blocking',
          `line:${line.salesOrderLineId}`,
          `Remaining backorder qty (${remainingBackorderQty.toString()}) disallowed when allowPartialFulfilment is false.`,
        ),
      );
      hasBlockingLineError = true;
    } else if (remainingBackorderQty > 0n) {
      diagnostics.push(
        diag(
          'BACKORDER_REMAINING_OPEN',
          'warning',
          `line:${line.salesOrderLineId}`,
          `Explicit backorder retained for ${remainingBackorderQty.toString()} scaled units (never silently cancelled).`,
        ),
      );
    }

    linePlans.push({
      salesOrderLineId: line.salesOrderLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      warehouseId: line.warehouseId,
      reservationId: line.reservationId,
      priceSnapshotId: line.priceSnapshotId,
      orderedQty: line.orderedQty,
      priorFulfilledQty: line.alreadyFulfilledQty,
      thisBatchQty,
      projectedFulfilledQty,
      remainingBackorderQty,
      cancelledQty: line.cancelledQty,
      backorderStatus,
      exceptionCodes,
    });

    if (remainingBackorderQty > 0n) {
      backorders.push({
        backorderId: `bo:${request.salesOrderId}:${line.salesOrderLineId}`,
        salesOrderId: request.salesOrderId,
        salesOrderLineId: line.salesOrderLineId,
        productId: line.productId,
        baseUnitId: line.baseUnitId,
        warehouseId: line.warehouseId,
        originalOrderedQty: line.orderedQty,
        fulfilledToDateIncludingBatchQty: projectedFulfilledQty,
        cancelledQty: line.cancelledQty,
        openBackorderQty: remainingBackorderQty,
        status: backorderStatus,
        reasonCodes: [...exceptionCodes],
      });
    }
  }

  // 9. Lifecycle transition assessment (always policy-blocked in P6.13)
  const proposedToStatus: SalesOrderStatus = hasOpenBackorder ? 'partially_fulfilled' : 'fulfilled';
  const matchedRule = SALES_ORDER_TRANSITIONS.find(
    (r) => r.from === request.orderStatus && r.to === proposedToStatus,
  );
  const requiredPolicyGates = matchedRule ? [...matchedRule.requiredPolicyGates] : ['P6-OD-01', 'P6-OD-06', 'P6-OD-09'];
  const blockedPolicyGates = requiredPolicyGates.filter(
    (id) => P6_OWNER_DECISION_REGISTER[id as keyof typeof P6_OWNER_DECISION_REGISTER]?.status === 'UNRESOLVED_POLICY_REQUIRED',
  );
  const lifecycleAssessment: LifecycleTransitionAssessment = {
    fromStatus: request.orderStatus,
    proposedToStatus,
    transitionAllowedByTable: Boolean(matchedRule),
    transitionStatus: matchedRule ? 'BLOCKED_UNRESOLVED_POLICY' : 'ILLEGAL_TRANSITION',
    requiredPolicyGates,
    blockedPolicyGates,
  };

  // 10. Delivery handover readiness evaluation (NEVER implies stock posting or invoice finalization)
  const handoverDiagnostics: PartialFulfilmentDiagnostic[] = [];
  const missingEvidence: string[] = [];
  let handoverStatus: HandoverReadinessStatus = 'NOT_READY_POLICY_BLOCKED';
  let handoverId: string | null = null;

  if (request.handover !== null) {
    const h = request.handover;
    handoverId = isValidTrimmedId(h.handoverId) ? h.handoverId : null;
    if (
      h.tenantId !== request.targetTenantId ||
      h.salesOrderId !== request.salesOrderId ||
      h.customerId !== request.customerId ||
      h.warehouseId !== request.fulfilmentWarehouseId
    ) {
      handoverStatus = 'REJECTED';
      handoverDiagnostics.push(
        diag('CUSTOMER_OR_ORDER_IDENTITY_MISMATCH', 'blocking', 'handover', 'Delivery handover scope does not match order tenant/order/customer/warehouse.'),
      );
      hasBlockingLineError = true;
    } else {
      if (!handoverId) missingEvidence.push('handoverId');
      if (!isValidTrimmedId(h.recipientReference)) missingEvidence.push('recipientReference');
      if (!isValidTrimmedId(h.transportManifestRef)) missingEvidence.push('transportManifestRef');
      if (parseIsoUtcSeconds(h.handoverRequestedAtIso) === null) missingEvidence.push('handoverRequestedAtIso');
      if (hasBlockingLineError) {
        handoverStatus = 'BLOCKED_EXCEPTION';
      } else if (missingEvidence.length > 0) {
        handoverStatus = 'NOT_READY_MISSING_EVIDENCE';
        handoverDiagnostics.push(
          diag('HANDOVER_EVIDENCE_MISSING', 'blocking', 'handover', `Missing handover evidence: ${missingEvidence.join(', ')}.`),
        );
      } else {
        handoverStatus = 'NOT_READY_POLICY_BLOCKED';
        handoverDiagnostics.push(
          diag(
            'LIFECYCLE_TRANSITION_POLICY_BLOCKED',
            'blocking',
            'handover',
            'Delivery handover remains blocked pending P6-OD-06/P6-OD-09 ratification and live stock-posting infrastructure.',
          ),
        );
      }
    }
  } else if (hasBlockingLineError) {
    handoverStatus = 'BLOCKED_EXCEPTION';
  }

  const handoverReadiness: HandoverReadinessReport = {
    evaluated: request.handover !== null,
    handoverId,
    status: handoverStatus,
    impliesStockPosting: false,
    impliesReservationConsumption: false,
    impliesInvoiceFinalization: false,
    blockedPolicyGates: ['P6-OD-06', 'P6-OD-09'],
    missingEvidence,
    diagnostics: handoverDiagnostics,
  };

  // 11. Plan status & exact totals
  let status: PartialFulfilmentPlanStatus;
  if (hasBlockingLineError) {
    status = 'BLOCKED_SHORTAGE_OR_EXCEPTION';
  } else if (hasOpenBackorder) {
    status = 'PARTIAL_FULFILMENT_PLANNED';
  } else {
    status = 'FULL_FULFILMENT_PLANNED';
  }

  const totalOrdered = linePlans.reduce((a, l) => a + l.orderedQty, 0n);
  const totalPrior = linePlans.reduce((a, l) => a + l.priorFulfilledQty, 0n);
  const totalThisBatch = linePlans.reduce((a, l) => a + l.thisBatchQty, 0n);
  const totalProjected = linePlans.reduce((a, l) => a + l.projectedFulfilledQty, 0n);
  const totalRemaining = linePlans.reduce((a, l) => a + l.remainingBackorderQty, 0n);
  const totalCancelled = linePlans.reduce((a, l) => a + l.cancelledQty, 0n);

  const unmetPrerequisites = collectExecutionPrerequisites();
  if (hasOpenBackorder) {
    unmetPrerequisites.push('OPEN_BACKORDERS_REMAIN');
  }
  if (missingEvidence.length > 0) {
    unmetPrerequisites.push('HANDOVER_EVIDENCE_INCOMPLETE');
  }

  const unsignedSnapshot: Omit<ImmutablePartialFulfilmentSnapshot, 'integrityDigest'> = {
    version: PARTIAL_FULFILMENT_VERSION,
    integrityAlgorithm: PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM,
    planId: request.planId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    quantityScale: PARTIAL_FULFILMENT_QUANTITY_SCALE,
    isImmutable: true,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isDeliveryPosted: false,
    isInvoiceFinalized: false,
    isPricingSnapshotMutated: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    status,
    header: {
      tenantId: request.targetTenantId,
      salesOrderId: request.salesOrderId,
      orderVersion: request.orderVersion,
      orderStatus: request.orderStatus,
      partyId: request.partyId,
      customerId: request.customerId,
      customerRelationshipId: request.customerRelationshipId,
      fulfilmentWarehouseId: request.fulfilmentWarehouseId,
      batchRefId: prop.batchRefId,
      idempotencyKey: prop.idempotencyKey,
      allocationPlanId: allocSnap.planId,
      allocationPlanDigest: allocSnap.integrityDigest,
      confirmedPricingSnapshotId: request.confirmedPricingSnapshotId,
      confirmedPricingSnapshotDigest: request.confirmedPricingSnapshotDigest,
      confirmedPricingSnapshotDigestAlgorithm: pricingDigestAlgorithm,
      evaluatedAtIso: request.evaluatedAtIso,
      allowPartialFulfilment: request.allowPartialFulfilment,
    },
    linePlans: linePlans.map((l) => ({
      salesOrderLineId: l.salesOrderLineId,
      productId: l.productId,
      baseUnitId: l.baseUnitId,
      warehouseId: l.warehouseId,
      reservationId: l.reservationId,
      priceSnapshotId: l.priceSnapshotId,
      orderedQtyScaled: l.orderedQty.toString(),
      priorFulfilledQtyScaled: l.priorFulfilledQty.toString(),
      thisBatchQtyScaled: l.thisBatchQty.toString(),
      projectedFulfilledQtyScaled: l.projectedFulfilledQty.toString(),
      remainingBackorderQtyScaled: l.remainingBackorderQty.toString(),
      cancelledQtyScaled: l.cancelledQty.toString(),
      backorderStatus: l.backorderStatus,
      exceptionCodes: [...l.exceptionCodes],
    })),
    proposedLegs: normalizedLegs.map((p) => ({
      salesOrderLineId: p.salesOrderLineId,
      productId: p.productId,
      baseUnitId: p.baseUnitId,
      warehouseId: p.warehouseId,
      batchId: p.batchId,
      reservationId: p.reservationId,
      pickSequence: p.pickSequence,
      plannedQtyScaled: p.plannedQty.toString(),
    })),
    backorders: backorders.map((b) => ({
      backorderId: b.backorderId,
      salesOrderId: b.salesOrderId,
      salesOrderLineId: b.salesOrderLineId,
      productId: b.productId,
      baseUnitId: b.baseUnitId,
      warehouseId: b.warehouseId,
      originalOrderedQtyScaled: b.originalOrderedQty.toString(),
      fulfilledToDateIncludingBatchQtyScaled: b.fulfilledToDateIncludingBatchQty.toString(),
      cancelledQtyScaled: b.cancelledQty.toString(),
      openBackorderQtyScaled: b.openBackorderQty.toString(),
      status: b.status,
      reasonCodes: [...b.reasonCodes],
    })),
    totals: {
      totalOrderedQtyScaled: totalOrdered.toString(),
      totalPriorFulfilledQtyScaled: totalPrior.toString(),
      totalThisBatchQtyScaled: totalThisBatch.toString(),
      totalProjectedFulfilledQtyScaled: totalProjected.toString(),
      totalRemainingBackorderQtyScaled: totalRemaining.toString(),
      totalCancelledQtyScaled: totalCancelled.toString(),
      totalProposedLegs: normalizedLegs.length,
      openBackorderCount: backorders.length,
    },
    lifecycleAssessment,
    handoverStatus,
    unmetPrerequisites,
  };

  const snapshot: ImmutablePartialFulfilmentSnapshot = deepFreeze({
    ...unsignedSnapshot,
    integrityDigest: computeCanonicalDigest(unsignedSnapshot),
  });

  return deepFreeze({
    ok: status === 'FULL_FULFILMENT_PLANNED' || status === 'PARTIAL_FULFILMENT_PLANNED',
    status,
    isExecutionReady: false,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isDeliveryPosted: false,
    isInvoiceFinalized: false,
    isPricingSnapshotMutated: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    snapshot,
    linePlans,
    backorders,
    handoverReadiness,
    lifecycleAssessment,
    unmetPrerequisites,
    diagnostics,
  });
}

/**
 * Verify partial-fulfilment snapshot integrity digest, non-claim invariants,
 * AND exact BigInt quantity conservation (`Ordered = Fulfilled + Remaining + Cancelled`).
 */
export function verifyPartialFulfilmentSnapshot(
  snapshot: unknown,
): PartialFulfilmentSnapshotVerificationResult {
  const diagnostics: PartialFulfilmentDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({
      valid: false,
      version: null,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')],
    });
  }

  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== PARTIAL_FULFILMENT_VERSION) {
    return deepFreeze({
      valid: false,
      version,
      diagnostics: [
        diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', `Unsupported version "${String(version)}".`),
      ],
    });
  }
  if (snapshot.integrityAlgorithm !== PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityAlgorithm', 'Unsupported integrity algorithm.'));
  }
  if (snapshot.quantityScale !== PARTIAL_FULFILMENT_QUANTITY_SCALE) {
    diagnostics.push(diag('INVALID_QUANTITY_CONSERVATION', 'blocking', 'snapshot.quantityScale', 'quantityScale must equal 1000.'));
  }
  if (snapshot.isImmutable !== true) {
    diagnostics.push(diag('SNAPSHOT_NOT_IMMUTABLE', 'blocking', 'snapshot.isImmutable', 'Snapshot must declare isImmutable: true.'));
  }
  if (
    snapshot.isStockMovementPosted !== false ||
    snapshot.isReservationConsumed !== false ||
    snapshot.isDeliveryPosted !== false ||
    snapshot.isInvoiceFinalized !== false ||
    snapshot.isPricingSnapshotMutated !== false ||
    snapshot.isWarehousePostingEnabled !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false ||
    snapshot.concurrencyGuaranteed !== false
  ) {
    diagnostics.push(
      diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Snapshot cannot claim stock posting, reservation consumption, delivery posting, invoice finalization, or production authorization.'),
    );
  }
  if (snapshot.domainId !== DomainId.CoreDistribution || snapshot.aiAuthorityLevel !== AiAuthorityLevel.None) {
    diagnostics.push(diag('AI_ACTOR_FORBIDDEN', 'blocking', 'snapshot.aiAuthorityLevel', 'Snapshot must preserve NO_AI on CoreDistribution.'));
  }

  const { header, linePlans, proposedLegs, backorders, totals, lifecycleAssessment, handoverStatus, unmetPrerequisites } = snapshot;
  if (
    !isPlainObject(header) ||
    !Array.isArray(linePlans) ||
    !Array.isArray(proposedLegs) ||
    !Array.isArray(backorders) ||
    !isPlainObject(totals) ||
    !isPlainObject(lifecycleAssessment) ||
    typeof handoverStatus !== 'string' ||
    !Array.isArray(unmetPrerequisites)
  ) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }

  if (
    header.confirmedPricingSnapshotDigestAlgorithm !== 'sha256' &&
    header.confirmedPricingSnapshotDigestAlgorithm !== PARTIAL_FULFILMENT_INTEGRITY_ALGORITHM
  ) {
    diagnostics.push(
      diag(
        'PRICING_SNAPSHOT_MISSING_OR_MISMATCH',
        'blocking',
        'snapshot.header.confirmedPricingSnapshotDigestAlgorithm',
        'Snapshot header must declare "sha256" or "canonical-json-fnv1a64x2".',
      ),
    );
  } else {
    const hdrPattern =
      header.confirmedPricingSnapshotDigestAlgorithm === 'sha256'
        ? SHA256_HEX_PATTERN
        : CANONICAL_FNV_DIGEST_HEX_PATTERN;
    if (
      typeof header.confirmedPricingSnapshotDigest !== 'string' ||
      !hdrPattern.test(header.confirmedPricingSnapshotDigest)
    ) {
      diagnostics.push(
        diag(
          'PRICING_SNAPSHOT_MISSING_OR_MISMATCH',
          'blocking',
          'snapshot.header.confirmedPricingSnapshotDigest',
          'Snapshot header pricing digest does not match declared algorithm format.',
        ),
      );
    }
  }

  const claimedDigest = snapshot.integrityDigest;
  if (typeof claimedDigest !== 'string' || !CANONICAL_FNV_DIGEST_HEX_PATTERN.test(claimedDigest)) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Invalid integrityDigest format.'));
  } else {
    const unsigned = {
      version: snapshot.version,
      integrityAlgorithm: snapshot.integrityAlgorithm,
      planId: snapshot.planId,
      domainId: snapshot.domainId,
      aiAuthorityLevel: snapshot.aiAuthorityLevel,
      quantityScale: snapshot.quantityScale,
      isImmutable: snapshot.isImmutable,
      isStockMovementPosted: snapshot.isStockMovementPosted,
      isReservationConsumed: snapshot.isReservationConsumed,
      isDeliveryPosted: snapshot.isDeliveryPosted,
      isInvoiceFinalized: snapshot.isInvoiceFinalized,
      isPricingSnapshotMutated: snapshot.isPricingSnapshotMutated,
      isWarehousePostingEnabled: snapshot.isWarehousePostingEnabled,
      isPolicyRatified: snapshot.isPolicyRatified,
      isProductionAuthorized: snapshot.isProductionAuthorized,
      concurrencyGuaranteed: snapshot.concurrencyGuaranteed,
      status: snapshot.status,
      header,
      linePlans,
      proposedLegs,
      backorders,
      totals,
      lifecycleAssessment,
      handoverStatus,
      unmetPrerequisites,
    };
    if (computeCanonicalDigest(unsigned) !== claimedDigest) {
      diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Snapshot integrityDigest mismatch.'));
    }
  }

  // Exact BigInt conservation recomputation (catches forged-digest tampering)
  const batchByLine = new Map<string, bigint>();
  for (let i = 0; i < proposedLegs.length; i += 1) {
    const leg = proposedLegs[i];
    if (
      !isPlainObject(leg) ||
      typeof leg.salesOrderLineId !== 'string' ||
      typeof leg.plannedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(leg.plannedQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `proposedLegs[${i}]`, 'Malformed proposed leg.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const q = BigInt(leg.plannedQtyScaled);
    if (q <= 0n) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `proposedLegs[${i}]`, 'Leg qty must be strictly positive.'));
    }
    batchByLine.set(leg.salesOrderLineId, (batchByLine.get(leg.salesOrderLineId) ?? 0n) + q);
  }

  let sumOrdered = 0n;
  let sumPrior = 0n;
  let sumBatch = 0n;
  let sumProjected = 0n;
  let sumRemaining = 0n;
  let sumCancelled = 0n;
  let expectedBackorders = 0;
  const boByLine = new Map<string, bigint>();

  for (let i = 0; i < backorders.length; i += 1) {
    const bo = backorders[i];
    if (
      !isPlainObject(bo) ||
      typeof bo.salesOrderLineId !== 'string' ||
      typeof bo.openBackorderQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(bo.openBackorderQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `backorders[${i}]`, 'Malformed backorder entry.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const q = BigInt(bo.openBackorderQtyScaled);
    if (q <= 0n || boByLine.has(bo.salesOrderLineId)) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `backorders[${i}]`, 'Invalid or duplicate backorder entry.'));
    }
    boByLine.set(bo.salesOrderLineId, q);
  }

  for (let i = 0; i < linePlans.length; i += 1) {
    const lp = linePlans[i];
    if (
      !isPlainObject(lp) ||
      typeof lp.salesOrderLineId !== 'string' ||
      typeof lp.orderedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.orderedQtyScaled) ||
      typeof lp.priorFulfilledQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.priorFulfilledQtyScaled) ||
      typeof lp.thisBatchQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.thisBatchQtyScaled) ||
      typeof lp.projectedFulfilledQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.projectedFulfilledQtyScaled) ||
      typeof lp.remainingBackorderQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.remainingBackorderQtyScaled) ||
      typeof lp.cancelledQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.cancelledQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Malformed line plan.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const ord = BigInt(lp.orderedQtyScaled);
    const prior = BigInt(lp.priorFulfilledQtyScaled);
    const batch = BigInt(lp.thisBatchQtyScaled);
    const proj = BigInt(lp.projectedFulfilledQtyScaled);
    const rem = BigInt(lp.remainingBackorderQtyScaled);
    const canc = BigInt(lp.cancelledQtyScaled);
    const legSum = batchByLine.get(lp.salesOrderLineId) ?? 0n;

    if (
      prior + batch !== proj ||
      batch !== legSum ||
      proj + rem + canc !== ord
    ) {
      diagnostics.push(
        diag(
          'SNAPSHOT_RECOMPUTATION_MISMATCH',
          'blocking',
          `linePlans[${i}]`,
          `Line "${lp.salesOrderLineId}" violated Ordered = Fulfilled + Remaining + Cancelled conservation.`,
        ),
      );
    }
    if (rem > 0n) {
      expectedBackorders += 1;
      if (boByLine.get(lp.salesOrderLineId) !== rem) {
        diagnostics.push(
          diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, `Backorder record mismatch for "${lp.salesOrderLineId}".`),
        );
      }
    } else if (boByLine.has(lp.salesOrderLineId)) {
      diagnostics.push(
        diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, `Unexpected open backorder for fully fulfilled line "${lp.salesOrderLineId}".`),
      );
    }

    sumOrdered += ord;
    sumPrior += prior;
    sumBatch += batch;
    sumProjected += proj;
    sumRemaining += rem;
    sumCancelled += canc;
  }

  const totalLegSum = [...batchByLine.values()].reduce((a, b) => a + b, 0n);
  if (
    totals.totalOrderedQtyScaled !== sumOrdered.toString() ||
    totals.totalPriorFulfilledQtyScaled !== sumPrior.toString() ||
    totals.totalThisBatchQtyScaled !== sumBatch.toString() ||
    totals.totalProjectedFulfilledQtyScaled !== sumProjected.toString() ||
    totals.totalRemainingBackorderQtyScaled !== sumRemaining.toString() ||
    totals.totalCancelledQtyScaled !== sumCancelled.toString() ||
    totals.totalProposedLegs !== proposedLegs.length ||
    totals.openBackorderCount !== expectedBackorders ||
    totalLegSum !== sumBatch ||
    sumProjected + sumRemaining + sumCancelled !== sumOrdered
  ) {
    diagnostics.push(
      diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Totals do not reconcile with linePlans, backorders, and proposedLegs.'),
    );
  }

  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

// ---------------------------------------------------------------------------
// 2. Strictly Fail-Closed Partial Fulfilment & Delivery Handover Boundary
// ---------------------------------------------------------------------------

/**
 * Execution boundary for partial fulfilment and delivery handover.
 *
 * ALWAYS fails closed with zero mutations in P6.13 because:
 * - No live PostgreSQL ACID transaction or durable idempotency store exists (`RC-DB-01`, `RC-IDEM-01`).
 * - P3.3 `StockLedger` and P3.5 `Reservation` remain disjoint (`P3_5_HIGH_01_UNRESOLVED`).
 * - `P6-OD-01`, `P6-OD-06`, and `P6-OD-09` remain `UNRESOLVED_POLICY_REQUIRED`.
 * - `WAREHOUSE_POSTING_DISABLED` remains enforced.
 */
export class SalesPartialFulfilmentCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: PartialFulfilmentExecutionPorts;

  constructor(uow: TransactionalUnitOfWork, ports: PartialFulfilmentExecutionPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  async executePartialFulfilment(
    cmd: ExecutePartialFulfilmentCommand,
  ): Promise<PartialFulfilmentExecutionResult> {
    const base = {
      ok: false as const,
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false as const,
      isProductionSafe: false as const,
      isWarehousePostingEnabled: false as const,
      isStockMovementPosted: false as const,
      isReservationConsumed: false as const,
      isDeliveryPosted: false as const,
      isInvoiceFinalized: false as const,
      mutationsPerformed: false as const,
    };

    const verify = verifyPartialFulfilmentSnapshot(cmd.planSnapshot);
    if (!verify.valid) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: verify.diagnostics[0]?.code ?? 'SNAPSHOT_INTEGRITY_MISMATCH',
        message: 'Partial fulfilment snapshot failed integrity or conservation verification.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const whId = cmd.planSnapshot.header.fulfilmentWarehouseId as WarehouseId;
    const authErr = validateAuthAndWarehouse({
      principal: cmd.principal,
      tenantContext: cmd.tenantContext,
      warehouseAccessGrant: cmd.warehouseAccessGrant,
      targetTenantId: cmd.targetTenantId,
      warehouseId: whId,
    });
    if (authErr) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: authErr.code,
        message: authErr.message,
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.planSnapshot.header.tenantId !== cmd.targetTenantId) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        message: 'Plan snapshot tenantId does not match targetTenantId.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (
      !isValidTrimmedId(cmd.idempotencyKey) ||
      typeof cmd.requestHashSha256 !== 'string' ||
      !SHA256_HEX_PATTERN.test(cmd.requestHashSha256)
    ) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'idempotencyKey and 64-hex requestHashSha256 are required.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.knownIdempotencyOutcome && cmd.knownIdempotencyOutcome.idempotencyKey === cmd.idempotencyKey) {
      const hashMatches = cmd.knownIdempotencyOutcome.requestHashSha256 === cmd.requestHashSha256;
      const isAmbiguous = cmd.knownIdempotencyOutcome.outcome === 'ambiguous_unknown';
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: !hashMatches || isAmbiguous ? 'AMBIGUOUS_RETRY_OUTCOME' : 'DUPLICATE_COMMAND_IDEMPOTENCY',
        message: isAmbiguous
          ? 'Prior command outcome is ambiguous; refusing to re-execute without reconciliation.'
          : !hashMatches
            ? 'Idempotency key reused with a mismatched request hash.'
            : 'Duplicate fulfilment command rejected.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const canonicalLockOrder = buildPartialFulfilmentLockKeys({
      tenantId: cmd.targetTenantId,
      idempotencyKey: cmd.idempotencyKey,
      salesOrderId: cmd.planSnapshot.header.salesOrderId as SalesOrderId,
      warehouseId: whId,
      legs: cmd.planSnapshot.proposedLegs,
    });

    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        message: 'Authoritative PostgreSQL database is unavailable (RC-DB-01 / P2.4). Zero mutations performed.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const allBound =
      this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true &&
      this.ports.reservation?.supportsSharedUnitOfWorkTx === true &&
      this.ports.salesOrder?.supportsSharedUnitOfWorkTx === true &&
      this.ports.backorder?.supportsSharedUnitOfWorkTx === true &&
      this.ports.idempotency?.supportsSharedUnitOfWorkTx === true &&
      this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true;
    if (!allBound) {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        message: 'Shared UnitOfWork transaction participation unavailable across P3.3/P3.5/P6 ports (P3_5_HIGH_01_UNRESOLVED).',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const blocked: ('P6-OD-01' | 'P6-OD-06' | 'P6-OD-09')[] = [];
    if (P6_OWNER_DECISION_REGISTER['P6-OD-01'].status === 'UNRESOLVED_POLICY_REQUIRED') blocked.push('P6-OD-01');
    if (P6_OWNER_DECISION_REGISTER['P6-OD-06'].status === 'UNRESOLVED_POLICY_REQUIRED') blocked.push('P6-OD-06');
    if (P6_OWNER_DECISION_REGISTER['P6-OD-09'].status === 'UNRESOLVED_POLICY_REQUIRED') blocked.push('P6-OD-09');
    if (blocked.length > 0) {
      return deepFreeze({
        ...base,
        status: 'blocked_unresolved_policy',
        code: 'POLICY_GATE_UNRESOLVED',
        message: 'Partial fulfilment and delivery handover blocked by unresolved P6-OD-01/06/09 (caller ratification flags ignored).',
        blockedDecisionIds: blocked,
        canonicalLockOrder,
      });
    }

    return deepFreeze({
      ...base,
      status: 'blocked_no_atomic_transaction',
      code: 'WAREHOUSE_POSTING_DISABLED',
      message: 'Live warehouse posting, reservation consumption, and delivery execution are disabled in P6.13.',
      blockedDecisionIds: [],
      canonicalLockOrder,
    });
  }
}
