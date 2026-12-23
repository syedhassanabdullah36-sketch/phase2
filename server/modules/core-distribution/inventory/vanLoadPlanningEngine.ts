/**
 * P3.7.8 — Demand-Aware Van Load Planning & Optimization Engine.
 *
 * ARCHITECTURAL BOUNDARIES (STRICT):
 * - Pure, deterministic, NON-MUTATING advisory planning engine composing
 *   canonical DISTROVA authorities WITHOUT duplicating any of them:
 *   - P3.7.2-C2 (`vanLoadPlanningContracts.ts`): van-load IDs, permissions,
 *     unresolved policy register, capacity/vehicle/offline contracts
 *   - P3.7.2-C1 (`planningContracts.ts`): `PlanningOutcome`, `PolicyResolutionStatus`,
 *     `EvidenceCondition`
 *   - P3.7.3-F (`securityTenantIsolationContracts.ts`): tenant isolation,
 *     RBAC, AI-mutation denial, fail-closed `MW-GAP-10` warehouse access
 *   - P3.4 (`batchInventory.ts`): `deriveExpiryClassification`, batch ID &
 *     ISO date validation (sole expiry/batch authority — zero competing FEFO)
 *   - Foundation (`constants.ts`, `quantity.ts`, `inventory.ts`,
 *     `catalogueTaxonomy.ts`): exact BigInt scaled arithmetic
 *     (`QUANTITY_SCALE = 1000`) & `convertQuantityExact` rational conversion
 *   - P3.7.6 (`transferExecutionCustody.ts`): open blockers & non-claims
 * - ZERO stock deduction, ZERO reservation mutation, ZERO vehicle stock posting,
 *   ZERO transfer/custody mutation, ZERO ledger changes, ZERO invented defaults
 *   or thresholds, ZERO claims of mathematically optimal routing/packing.
 * - P3.7.5 blockers remain strictly OPEN and ENFORCED (`WAREHOUSE_POSTING_DISABLED`,
 *   Blocker A, Blocker B, `HIGH-01`, `MW-GAP-10`).
 * - Determinism: zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`.
 */

import { createHash } from 'node:crypto';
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
  convertQuantityExact,
  normalizePositiveRational,
  type ExactRational,
  type UnitId,
} from '../../../../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../../../../src/shared/constants.ts';
import type { VehicleRefId } from '../../../../src/shared/custodyContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import type { OrderReferenceId } from '../../../../src/shared/inventoryReservation.ts';
import {
  PlanningOutcome,
  PolicyResolutionStatus,
} from '../../../../src/shared/planningContracts.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from '../../../../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  SecurityIsolationErrorCode,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import {
  UNRESOLVED_VAN_LOAD_POLICY_DECISIONS,
  VAN_LOAD_PERMISSIONS,
  type OfflinePlanningContext,
  type OrderDemandStatus,
  type OrderLineRefId,
  type VanLoadLineId,
  type VanLoadPlanId,
  type VehicleOperationalStatus,
} from '../../../../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';
import {
  OPEN_TRANSFER_EXECUTION_BLOCKERS,
  TRANSFER_EXECUTION_NON_CLAIMS,
  type TransferExecutionNonClaims,
} from './transferExecutionCustody.ts';

// ---------------------------------------------------------------------------
// Constants, Non-Claims & Diagnostic Classifications
// ---------------------------------------------------------------------------

export interface VanLoadPlanningNonClaims extends TransferExecutionNonClaims {
  readonly isAdvisoryProposal: true;
  readonly isCommittedLoad: false;
  readonly isDispatchAuthorized: false;
  readonly establishesVehicleCustody: false;
  readonly mutatesReservations: false;
  readonly mutatesInventory: false;
  readonly isMathematicallyOptimalRouting: false;
  readonly requiresHumanReview: true;
  readonly quantityScale: typeof QUANTITY_SCALE;
}

export const VAN_LOAD_PLANNING_NON_CLAIMS: VanLoadPlanningNonClaims = Object.freeze({
  ...TRANSFER_EXECUTION_NON_CLAIMS,
  isAdvisoryProposal: true,
  isCommittedLoad: false,
  isDispatchAuthorized: false,
  establishesVehicleCustody: false,
  mutatesReservations: false,
  mutatesInventory: false,
  isMathematicallyOptimalRouting: false,
  requiresHumanReview: true,
  quantityScale: QUANTITY_SCALE,
});

export const OPEN_VAN_LOAD_BLOCKERS = OPEN_TRANSFER_EXECUTION_BLOCKERS;
export { UNRESOLVED_VAN_LOAD_POLICY_DECISIONS };

export enum VanLoadDiagnosticCode {
  // 13 required diagnostic classifications
  WarehouseStockShortage = 'VLP_WAREHOUSE_STOCK_SHORTAGE',
  ReservationProtectedStock = 'VLP_RESERVATION_PROTECTED_STOCK',
  BatchExpiryIneligibility = 'VLP_BATCH_EXPIRY_INELIGIBILITY',
  VehicleWeightConstraint = 'VLP_VEHICLE_WEIGHT_CONSTRAINT',
  VehicleVolumeConstraint = 'VLP_VEHICLE_VOLUME_CONSTRAINT',
  ProductCompatibilityRestriction = 'VLP_PRODUCT_COMPATIBILITY_RESTRICTION',
  MissingProductDimensions = 'VLP_MISSING_PRODUCT_DIMENSIONS',
  IneligibleCustomerOrder = 'VLP_INELIGIBLE_CUSTOMER_ORDER',
  StaleAvailabilitySnapshot = 'VLP_STALE_AVAILABILITY_SNAPSHOT',
  MissingCapacityEvidence = 'VLP_MISSING_CAPACITY_EVIDENCE',
  InvalidVehicle = 'VLP_INVALID_VEHICLE',
  ConflictingPlanningInputs = 'VLP_CONFLICTING_PLANNING_INPUTS',
  UnresolvedPolicyDependency = 'VLP_UNRESOLVED_POLICY_DEPENDENCY',

  // Additional security, integrity & freshness codes
  Unauthorized = 'VLP_UNAUTHORIZED',
  AiExecutionDenied = 'VLP_AI_EXECUTION_DENIED',
  TenantMismatch = 'VLP_TENANT_MISMATCH',
  WarehouseAccessDenied = 'VLP_WAREHOUSE_ACCESS_DENIED',
  WarehouseMismatch = 'VLP_WAREHOUSE_MISMATCH',
  DuplicateOrderLine = 'VLP_DUPLICATE_ORDER_LINE',
  DuplicateBatchRef = 'VLP_DUPLICATE_BATCH_REF',
  DuplicateAllocation = 'VLP_DUPLICATE_ALLOCATION',
  FefoOrderViolation = 'VLP_FEFO_ORDER_VIOLATION',
  QuantityInvalid = 'VLP_QUANTITY_INVALID',
  InvalidPolicyRef = 'VLP_INVALID_POLICY_REF',
  PartialFulfilmentDisallowed = 'VLP_PARTIAL_FULFILMENT_DISALLOWED',
  MinLoadingQuantityNotMet = 'VLP_MIN_LOADING_QTY_NOT_MET',
  OfflineRevalidationRequired = 'VLP_OFFLINE_REVALIDATION_REQUIRED',
  OfflineConflictDetected = 'VLP_OFFLINE_CONFLICT_DETECTED',
  StalePlan = 'VLP_STALE_PLAN',
  FingerprintMismatch = 'VLP_FINGERPRINT_MISMATCH',
  ConservationViolation = 'VLP_CONSERVATION_VIOLATION',
}

export type VanLoadDiagnosticSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface VanLoadDiagnostic {
  readonly code: VanLoadDiagnosticCode;
  readonly severity: VanLoadDiagnosticSeverity;
  readonly blocking: boolean;
  readonly message: string;
  readonly productId: ProductId | null;
  readonly orderId: OrderReferenceId | null;
  readonly orderLineId: OrderLineRefId | null;
  readonly batchId: BatchId | null;
  readonly vehicleRefId: VehicleRefId | null;
  readonly requestedQty: string | null;
  readonly proposedQty: string | null;
  readonly unfulfilledQty: string | null;
  readonly evidenceRefs: readonly string[];
}

// ---------------------------------------------------------------------------
// Planning Input Contracts (Narrowly Scoped, Caller-Parameterized)
// ---------------------------------------------------------------------------

export interface VanLoadDemandInput {
  readonly customerId: string;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
  /** Already committed quantity (verified externally, never double-counted). */
  readonly alreadyCommittedQty?: string;
  /** Caller-supplied priority label matched against `policy.priorityOrder`. */
  readonly deliveryPriority: string;
  /** Optional ISO date-only `YYYY-MM-DD` due date. */
  readonly deliveryDueDate: string | null;
  readonly orderStatus: OrderDemandStatus;
  readonly sourceRef: string;
}

export type StockAvailabilityBasis =
  | 'already_reservation_netted'
  | 'gross_physical_minus_reserved';

export interface VanLoadStockBatchInput {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly trackingMode: 'batch_tracked' | 'non_batch';
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
  /** Caller-supplied FEFO rank (0, 1, 2...). Engine never recreates FEFO. */
  readonly fefoOrderRank: number;
  readonly availabilityBasis: StockAvailabilityBasis;
  /** Exact scaled integer strings (`QUANTITY_SCALE = 1000`). */
  readonly physicalStockQty: string;
  readonly activeReservedQty: string;
  /** Required when `availabilityBasis === 'already_reservation_netted'`. */
  readonly eligibleUnreservedQty?: string;
  readonly existingOutboundCommitmentsQty?: string;
  readonly pendingInboundQty?: string;
  readonly quarantinedQty?: string;
  readonly rejectedQty?: string;
  /** Optional exact rational weight & volume per single base unit. */
  readonly unitWeightFactor?: ExactRational | null;
  readonly unitVolumeFactor?: ExactRational | null;
  readonly sourceEvidenceRef: string;
  readonly sourceRevision: string;
  readonly observedAt: string;
}

export interface VanLoadVehicleCapacityInput {
  readonly vehicleRefId: VehicleRefId;
  readonly tenantId: TenantId;
  readonly vehicleCode: string;
  readonly operationalStatus: VehicleOperationalStatus;
  readonly eligibleForLoad: boolean;
  /** Verified max load weight in normalized scaled integer units, or null if missing. */
  readonly maxWeightQty: string | null;
  /** Verified max load volume in normalized scaled integer units, or null if missing. */
  readonly maxVolumeQty: string | null;
  /** Existing already-assigned load on vehicle (subtracted before new load). */
  readonly existingAssignedWeightQty?: string;
  readonly existingAssignedVolumeQty?: string;
  /** Product IDs explicitly prohibited on this vehicle (if any). */
  readonly prohibitedProductIds?: readonly ProductId[];
  readonly sourceEvidenceRef: string;
  readonly sourceRevision: string;
}

export interface VanLoadPlanningPolicyInput {
  readonly policyId: string;
  readonly version: string;
  readonly status: PolicyResolutionStatus;
  /** Ordered list from highest priority to lowest (no invented defaults). */
  readonly priorityOrder: readonly string[];
  /** Non-negative integer basis points [0..9999] reserved as safety margin. */
  readonly capacitySafetyMarginBps: number;
  readonly partialFulfilmentAllowed: boolean;
  readonly requireWeightCapacityCheck: boolean;
  readonly requireVolumeCapacityCheck: boolean;
  readonly allowNearExpiryLoad: boolean;
  readonly maxAvailabilityAgeMs: number;
  /** Optional minimum loading quantity per product (scaled integer string). */
  readonly minLoadingQtyByProduct?: Readonly<Record<string, string>>;
  /** Optional prohibited product pairs (e.g. hazmat vs food). */
  readonly incompatibleProductPairs?: readonly (readonly [ProductId, ProductId])[];
  /** Optional customer allow/block rules. */
  readonly blockedCustomerIds?: readonly string[];
  /** Explicit expiry evaluation policy (delegated solely to P3.4). */
  readonly expiryPolicy: {
    readonly businessDate: string;
    readonly boundaryPolicy: ExpiryBoundaryPolicy;
    readonly nearExpiryThresholdDays: number | null;
  };
}

export type VanLoadExecutionAction = 'plan_advisory' | 'commit_or_post';

export interface VanLoadPlanningRequest {
  readonly planId: VanLoadPlanId;
  readonly tenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId;
  readonly evaluatedAt: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  /** Explicit action intent — AI actors are permanently denied on `commit_or_post`. */
  readonly action?: VanLoadExecutionAction;
  /** Required opt-in for an AI actor to produce an advisory-only proposal. */
  readonly allowAdvisoryAiProposal?: boolean;
  readonly vehicle: VanLoadVehicleCapacityInput;
  readonly policy: VanLoadPlanningPolicyInput;
  readonly demandLines: readonly VanLoadDemandInput[];
  readonly stockBatches: readonly VanLoadStockBatchInput[];
  readonly offlineContext?: OfflinePlanningContext | null;
  readonly availabilitySnapshotRevision: string;
}

// ---------------------------------------------------------------------------
// Output Contracts (Immutable, Traceable, Advisory Only)
// ---------------------------------------------------------------------------

export interface NormalizedDemandSummary {
  readonly totalRequestedQty: string;
  readonly eligibleDemandQty: string;
  readonly alreadyCommittedQty: string;
  readonly remainingDemandQty: string;
  readonly unfulfilledDemandQty: string;
  readonly eligibleLineCount: number;
  readonly ineligibleLineCount: number;
  readonly productTotals: readonly {
    readonly productId: ProductId;
    readonly totalRequestedQty: string;
    readonly eligibleDemandQty: string;
    readonly alreadyCommittedQty: string;
    readonly remainingDemandQty: string;
    readonly orderLineCount: number;
  }[];
}

export interface DemandNormalizationResult {
  readonly ok: boolean;
  readonly eligibleLines: readonly VanLoadDemandInput[];
  readonly ineligibleLines: readonly VanLoadDemandInput[];
  readonly summary: NormalizedDemandSummary;
  readonly diagnostics: readonly VanLoadDiagnostic[];
}

export interface VanLoadProposedAllocation {
  readonly allocationId: VanLoadLineId;
  readonly customerId: string;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId | null;
  readonly requestedQty: string;
  readonly proposedQty: string;
  readonly allocatedWeightQty: string | null;
  readonly allocatedVolumeQty: string | null;
  readonly allocationPriority: string;
  readonly fefoOrderRank: number;
  readonly sourceAvailabilityEvidenceRef: string;
  readonly sourceRevision: string;
  readonly explanation: string;
}

export interface VanLoadOrderFulfilmentSummary {
  readonly customerId: string;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly productId: ProductId;
  readonly priority: string;
  readonly requestedQty: string;
  readonly alreadyCommittedQty: string;
  readonly proposedQty: string;
  readonly unfulfilledQty: string;
  readonly status: 'fulfilled' | 'partially_fulfilled' | 'unfulfilled' | 'ineligible';
  readonly reason: string | null;
}

export interface VanLoadCapacitySummary {
  readonly maxWeightQty: string | null;
  readonly effectiveMaxWeightQty: string | null;
  readonly existingAssignedWeightQty: string;
  readonly totalProposedWeightQty: string | null;
  readonly remainingWeightQty: string | null;
  readonly weightUtilizationBps: number | null;
  readonly maxVolumeQty: string | null;
  readonly effectiveMaxVolumeQty: string | null;
  readonly existingAssignedVolumeQty: string;
  readonly totalProposedVolumeQty: string | null;
  readonly remainingVolumeQty: string | null;
  readonly volumeUtilizationBps: number | null;
  readonly limitingDimension: 'weight' | 'volume' | 'none' | 'unknown';
  readonly unknownDimensions: readonly ('weight' | 'volume')[];
}

export interface VanLoadPlanResult extends VanLoadPlanningNonClaims {
  readonly ok: boolean;
  readonly outcome: PlanningOutcome;
  readonly planId: VanLoadPlanId;
  readonly tenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly evaluatedAt: string;
  readonly selectionStrategy: 'deterministic_priority_due_date_utf16_with_caller_fefo';
  readonly inputSnapshotRefs: {
    readonly availabilitySnapshotRevision: string;
    readonly vehicleRevision: string;
    readonly stockEvidenceRefs: readonly string[];
    readonly orderSourceRefs: readonly string[];
  };
  readonly isProvisionalOffline: boolean;
  readonly offlineContext: OfflinePlanningContext | null;
  readonly planFingerprint: string;
  readonly proposedAllocations: readonly VanLoadProposedAllocation[];
  readonly orderFulfilment: readonly VanLoadOrderFulfilmentSummary[];
  readonly demandSummary: NormalizedDemandSummary;
  readonly capacitySummary: VanLoadCapacitySummary;
  readonly totalPendingInboundExcludedQty: string;
  readonly totalQuarantinedExcludedQty: string;
  readonly totalRejectedExcludedQty: string;
  readonly totalReservedProtectedQty: string;
  readonly diagnostics: readonly VanLoadDiagnostic[];
  readonly unresolvedOwnerPolicies: typeof UNRESOLVED_VAN_LOAD_POLICY_DECISIONS;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now, Zero Math.random, Zero localeCompare)
// ---------------------------------------------------------------------------

const ZERO = asScaledQuantity(0n);
const TEN_THOUSAND = 10_000n;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isNonEmpty(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && raw === raw.trim();
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

function parseNonNeg(raw: unknown): ScaledQuantity | null {
  if (typeof raw !== 'string') return null;
  const res = parseInventoryScaledQuantity(raw);
  if (!res.valid || res.value < ZERO || res.value > MAX_INVENTORY_SCALED_QUANTITY) return null;
  return res.value;
}

function parsePos(raw: unknown): ScaledQuantity | null {
  const q = parseNonNeg(raw);
  return q === null || q === ZERO ? null : q;
}

function checkedAdd(a: ScaledQuantity, b: ScaledQuantity): ScaledQuantity | null {
  const s = addQuantity(a, b);
  return s > MAX_INVENTORY_SCALED_QUANTITY || s < ZERO ? null : s;
}

function applySafetyMarginBps(limit: ScaledQuantity, marginBps: number): ScaledQuantity {
  return asScaledQuantity((limit * (TEN_THOUSAND - BigInt(marginBps))) / TEN_THOUSAND);
}

function computeUtilizationBps(used: ScaledQuantity, limit: ScaledQuantity): number {
  if (limit === ZERO) return used > ZERO ? 10_000 : 0;
  return Number((used * TEN_THOUSAND) / limit);
}

function makeDiag(
  partial: Omit<
    VanLoadDiagnostic,
    'productId' | 'orderId' | 'orderLineId' | 'batchId' | 'vehicleRefId' | 'requestedQty' | 'proposedQty' | 'unfulfilledQty' | 'evidenceRefs'
  > &
    Partial<
      Pick<
        VanLoadDiagnostic,
        'productId' | 'orderId' | 'orderLineId' | 'batchId' | 'vehicleRefId' | 'requestedQty' | 'proposedQty' | 'unfulfilledQty' | 'evidenceRefs'
      >
    >,
): VanLoadDiagnostic {
  return Object.freeze({
    code: partial.code,
    severity: partial.severity,
    blocking: partial.blocking,
    message: partial.message,
    productId: partial.productId ?? null,
    orderId: partial.orderId ?? null,
    orderLineId: partial.orderLineId ?? null,
    batchId: partial.batchId ?? null,
    vehicleRefId: partial.vehicleRefId ?? null,
    requestedQty: partial.requestedQty ?? null,
    proposedQty: partial.proposedQty ?? null,
    unfulfilledQty: partial.unfulfilledQty ?? null,
    evidenceRefs: Object.freeze([...(partial.evidenceRefs ?? [])]),
  });
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(compareStrings);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

/** Deterministic SHA-256 plan fingerprint (zero randomness, zero wall clock). */
export function computeVanLoadPlanFingerprint(payload: {
  readonly planId: string;
  readonly tenantId: string;
  readonly sourceWarehouseId: string;
  readonly vehicleRefId: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly availabilitySnapshotRevision: string;
  readonly vehicleRevision: string;
  readonly evaluatedAt: string;
  readonly isProvisionalOffline: boolean;
  readonly proposedAllocations: readonly VanLoadProposedAllocation[];
}): string {
  return createHash('sha256').update(canonicalize(payload)).digest('hex');
}

function emptyDemandSummary(): NormalizedDemandSummary {
  return Object.freeze({
    totalRequestedQty: '0',
    eligibleDemandQty: '0',
    alreadyCommittedQty: '0',
    remainingDemandQty: '0',
    unfulfilledDemandQty: '0',
    eligibleLineCount: 0,
    ineligibleLineCount: 0,
    productTotals: Object.freeze([]),
  });
}

function emptyCapacitySummary(
  vehicle?: Partial<VanLoadVehicleCapacityInput>,
): VanLoadCapacitySummary {
  return Object.freeze({
    maxWeightQty: vehicle?.maxWeightQty ?? null,
    effectiveMaxWeightQty: null,
    existingAssignedWeightQty: vehicle?.existingAssignedWeightQty ?? '0',
    totalProposedWeightQty: null,
    remainingWeightQty: null,
    weightUtilizationBps: null,
    maxVolumeQty: vehicle?.maxVolumeQty ?? null,
    effectiveMaxVolumeQty: null,
    existingAssignedVolumeQty: vehicle?.existingAssignedVolumeQty ?? '0',
    totalProposedVolumeQty: null,
    remainingVolumeQty: null,
    volumeUtilizationBps: null,
    limitingDimension: 'unknown',
    unknownDimensions: Object.freeze([]),
  });
}

// ---------------------------------------------------------------------------
// 1. Deterministic Demand Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes order demand deterministically without mutating inputs or creating
 * a competing order commitment authority. Separates eligible vs ineligible
 * demand, detects duplicate lines & contradictions, and preserves full order
 * and customer traceability.
 */
export function normalizeVanLoadDemand(
  demandLines: readonly VanLoadDemandInput[],
  expectedTenantId: TenantId,
  expectedWarehouseId: WarehouseId,
  blockedCustomerIds: readonly string[] = [],
): DemandNormalizationResult {
  const diagnostics: VanLoadDiagnostic[] = [];
  const eligibleLines: VanLoadDemandInput[] = [];
  const ineligibleLines: VanLoadDemandInput[] = [];
  const seenKeys = new Set<string>();
  const blockedCustomers = new Set(blockedCustomerIds);

  const productAgg = new Map<
    string,
    {
      productId: ProductId;
      totalReq: ScaledQuantity;
      eligible: ScaledQuantity;
      committed: ScaledQuantity;
      remaining: ScaledQuantity;
      count: number;
    }
  >();

  let totalReq = ZERO;
  let totalEligible = ZERO;
  let totalCommitted = ZERO;
  let totalRemaining = ZERO;

  for (const line of demandLines) {
    const key = `${line.orderId}::${line.orderLineId}`;
    if (seenKeys.has(key)) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.DuplicateOrderLine,
          severity: 'error',
          blocking: true,
          message: `Duplicate order line "${line.orderId}/${line.orderLineId}" rejected.`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }
    seenKeys.add(key);

    if (line.tenantId !== expectedTenantId) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.TenantMismatch,
          severity: 'critical',
          blocking: true,
          message: `Order line "${line.orderId}/${line.orderLineId}" belongs to tenant "${line.tenantId}" instead of "${expectedTenantId}".`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }

    if (line.warehouseId !== expectedWarehouseId) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.WarehouseMismatch,
          severity: 'error',
          blocking: true,
          message: `Order line "${line.orderId}/${line.orderLineId}" targets warehouse "${line.warehouseId}" instead of "${expectedWarehouseId}".`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }

    if (!isNonEmpty(line.productId) || !isNonEmpty(line.customerId) || !isNonEmpty(line.sourceRef)) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
          severity: 'error',
          blocking: true,
          message: `Order line "${line.orderId}/${line.orderLineId}" is missing required productId, customerId, or sourceRef.`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
        }),
      );
      continue;
    }

    if (line.deliveryDueDate !== null) {
      const ddRes = validateIsoDateOnly(line.deliveryDueDate, 'deliveryDueDate');
      if (!ddRes.valid) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
            severity: 'error',
            blocking: true,
            message: `Order line "${line.orderId}/${line.orderLineId}" has invalid deliveryDueDate.`,
            orderId: line.orderId,
            orderLineId: line.orderLineId,
            productId: line.productId,
            evidenceRefs: [line.sourceRef],
          }),
        );
        continue;
      }
    }

    const req = parsePos(line.requestedQty);
    const committed = parseNonNeg(line.alreadyCommittedQty ?? '0');
    if (req === null || committed === null) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          message: `Order line "${line.orderId}/${line.orderLineId}" has invalid requestedQty or alreadyCommittedQty.`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }

    if (committed > req) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
          severity: 'error',
          blocking: true,
          message: `Order line "${line.orderId}/${line.orderLineId}" has alreadyCommittedQty (${serializeScaledQuantity(committed)}) exceeding requestedQty (${serializeScaledQuantity(req)}).`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          requestedQty: serializeScaledQuantity(req),
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }

    totalReq = addQuantity(totalReq, req);
    let entry = productAgg.get(line.productId);
    if (!entry) {
      entry = {
        productId: line.productId,
        totalReq: ZERO,
        eligible: ZERO,
        committed: ZERO,
        remaining: ZERO,
        count: 0,
      };
      productAgg.set(line.productId, entry);
    }
    entry.totalReq = addQuantity(entry.totalReq, req);
    entry.count += 1;

    if (line.orderStatus !== 'active' || blockedCustomers.has(line.customerId)) {
      ineligibleLines.push(line);
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.IneligibleCustomerOrder,
          severity: 'info',
          blocking: false,
          message:
            line.orderStatus !== 'active'
              ? `Order line "${line.orderId}/${line.orderLineId}" excluded because orderStatus is "${line.orderStatus}".`
              : `Order line "${line.orderId}/${line.orderLineId}" excluded because customer "${line.customerId}" is blocked by policy.`,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          requestedQty: serializeScaledQuantity(req),
          proposedQty: '0',
          unfulfilledQty: '0',
          evidenceRefs: [line.sourceRef],
        }),
      );
      continue;
    }

    const remaining = subtractQuantity(req, committed);
    totalEligible = addQuantity(totalEligible, req);
    totalCommitted = addQuantity(totalCommitted, committed);
    totalRemaining = addQuantity(totalRemaining, remaining);
    entry.eligible = addQuantity(entry.eligible, req);
    entry.committed = addQuantity(entry.committed, committed);
    entry.remaining = addQuantity(entry.remaining, remaining);

    eligibleLines.push(line);
  }

  const productTotals = [...productAgg.values()]
    .sort((a, b) => compareStrings(a.productId, b.productId))
    .map((p) =>
      Object.freeze({
        productId: p.productId,
        totalRequestedQty: serializeScaledQuantity(p.totalReq),
        eligibleDemandQty: serializeScaledQuantity(p.eligible),
        alreadyCommittedQty: serializeScaledQuantity(p.committed),
        remainingDemandQty: serializeScaledQuantity(p.remaining),
        orderLineCount: p.count,
      }),
    );

  const hasBlocking = diagnostics.some((d) => d.blocking);
  return Object.freeze({
    ok: !hasBlocking,
    eligibleLines: Object.freeze(eligibleLines),
    ineligibleLines: Object.freeze(ineligibleLines),
    summary: Object.freeze({
      totalRequestedQty: serializeScaledQuantity(totalReq),
      eligibleDemandQty: serializeScaledQuantity(totalEligible),
      alreadyCommittedQty: serializeScaledQuantity(totalCommitted),
      remainingDemandQty: serializeScaledQuantity(totalRemaining),
      unfulfilledDemandQty: serializeScaledQuantity(totalRemaining),
      eligibleLineCount: eligibleLines.length,
      ineligibleLineCount: ineligibleLines.length,
      productTotals: Object.freeze(productTotals),
    }),
    diagnostics: Object.freeze(diagnostics),
  });
}

// ---------------------------------------------------------------------------
// 2. Main Deterministic Demand-Aware Van Load Planning Engine
// ---------------------------------------------------------------------------

/**
 * Computes a deterministic, immutable, non-mutating advisory van load plan.
 *
 * Selection strategy:
 *   Deterministic priority -> deliveryDueDate ascending (nulls last) ->
 *   orderId UTF-16 -> orderLineId UTF-16, consuming eligible batches strictly
 *   in caller-supplied `fefoOrderRank` order. Does NOT claim mathematically
 *   optimal routing or NP-hard bin-packing.
 */
export function planVanLoad(request: VanLoadPlanningRequest): VanLoadPlanResult {
  const diagnostics: VanLoadDiagnostic[] = [];
  const isProvisionalOffline = request.offlineContext?.isOfflineProposal === true;
  const action = request.action ?? 'plan_advisory';

  const finalize = (params: {
    readonly ok: boolean;
    readonly outcome: PlanningOutcome;
    readonly proposedAllocations?: readonly VanLoadProposedAllocation[];
    readonly orderFulfilment?: readonly VanLoadOrderFulfilmentSummary[];
    readonly demandSummary?: NormalizedDemandSummary;
    readonly capacitySummary?: VanLoadCapacitySummary;
    readonly totalPendingInboundExcludedQty?: string;
    readonly totalQuarantinedExcludedQty?: string;
    readonly totalRejectedExcludedQty?: string;
    readonly totalReservedProtectedQty?: string;
  }): VanLoadPlanResult => {
    const allocs = Object.freeze([...(params.proposedAllocations ?? [])]);
    const fp = computeVanLoadPlanFingerprint({
      planId: request.planId,
      tenantId: request.tenantId,
      sourceWarehouseId: request.sourceWarehouseId,
      vehicleRefId: request.vehicle.vehicleRefId,
      policyId: request.policy.policyId,
      policyVersion: request.policy.version,
      availabilitySnapshotRevision: request.availabilitySnapshotRevision,
      vehicleRevision: request.vehicle.sourceRevision,
      evaluatedAt: request.evaluatedAt,
      isProvisionalOffline,
      proposedAllocations: allocs,
    });
    return Object.freeze({
      ...VAN_LOAD_PLANNING_NON_CLAIMS,
      ok: params.ok,
      outcome: params.outcome,
      planId: request.planId,
      tenantId: request.tenantId,
      sourceWarehouseId: request.sourceWarehouseId,
      vehicleRefId: request.vehicle.vehicleRefId,
      policyId: request.policy.policyId,
      policyVersion: request.policy.version,
      evaluatedAt: request.evaluatedAt,
      selectionStrategy: 'deterministic_priority_due_date_utf16_with_caller_fefo',
      inputSnapshotRefs: Object.freeze({
        availabilitySnapshotRevision: request.availabilitySnapshotRevision,
        vehicleRevision: request.vehicle.sourceRevision,
        stockEvidenceRefs: Object.freeze(
          [...new Set(request.stockBatches.map((b) => b.sourceEvidenceRef))].sort(compareStrings),
        ),
        orderSourceRefs: Object.freeze(
          [...new Set(request.demandLines.map((d) => d.sourceRef))].sort(compareStrings),
        ),
      }),
      isProvisionalOffline,
      offlineContext: request.offlineContext ?? null,
      planFingerprint: fp,
      proposedAllocations: allocs,
      orderFulfilment: Object.freeze([...(params.orderFulfilment ?? [])]),
      demandSummary: params.demandSummary ?? emptyDemandSummary(),
      capacitySummary: params.capacitySummary ?? emptyCapacitySummary(request.vehicle),
      totalPendingInboundExcludedQty: params.totalPendingInboundExcludedQty ?? '0',
      totalQuarantinedExcludedQty: params.totalQuarantinedExcludedQty ?? '0',
      totalRejectedExcludedQty: params.totalRejectedExcludedQty ?? '0',
      totalReservedProtectedQty: params.totalReservedProtectedQty ?? '0',
      diagnostics: Object.freeze(diagnostics),
      unresolvedOwnerPolicies: UNRESOLVED_VAN_LOAD_POLICY_DECISIONS,
    });
  };

  // --- Gate 1: Security, AI-actor restrictions & MW-GAP-10 warehouse access ---
  const isAi = request.principal.actorKind === ActorKind.AiAgent;
  if (action === 'commit_or_post' && isAi) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.AiExecutionDenied,
        severity: 'critical',
        blocking: true,
        message: 'AI actors are permanently denied from committing, reserving, or posting van load plans.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  if (isAi && request.allowAdvisoryAiProposal !== true) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.AiExecutionDenied,
        severity: 'critical',
        blocking: true,
        message: 'AI actor advisory planning requires explicit allowAdvisoryAiProposal=true.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  // Validate tenant context and permissions (non-mutating read/eval for advisory AI)
  const secEval = evaluateP373TenantAndAccessScope({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.tenantId,
    requiredPermission: VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN,
    isStateMutating: action === 'commit_or_post' || !isAi,
    warehouseAccessGrant: request.warehouseAccessGrant ?? null,
    allowLegacyUnassignedAccess: false,
  });
  if (!secEval.allowed) {
    const first = secEval.issues[0];
    const code =
      first?.code === SecurityIsolationErrorCode.WarehouseAccessUnavailable ||
      first?.code === SecurityIsolationErrorCode.WarehouseAccessDenied
        ? VanLoadDiagnosticCode.WarehouseAccessDenied
        : first?.code === SecurityIsolationErrorCode.CrossTenantDenied
          ? VanLoadDiagnosticCode.TenantMismatch
          : VanLoadDiagnosticCode.Unauthorized;
    diagnostics.push(
      makeDiag({
        code,
        severity: 'critical',
        blocking: true,
        message: first?.message ?? 'Caller is not authorized to evaluate van load plan.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  const allowedWhSet = new Set(secEval.authorizedWarehouseIds);
  if (!allowedWhSet.has(request.sourceWarehouseId)) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.WarehouseAccessDenied,
        severity: 'critical',
        blocking: true,
        message: `WarehouseAccessGrant does not authorize source warehouse "${request.sourceWarehouseId}".`,
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  const evalMs = parseTimestampMs(request.evaluatedAt);
  if (evalMs === null) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
        severity: 'critical',
        blocking: true,
        message: 'evaluatedAt must be a valid ISO-8601 timestamp with timezone.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  // --- Gate 2: Offline Provisional Warning & Conflict Detection ---
  if (isProvisionalOffline) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.OfflineRevalidationRequired,
        severity: 'warning',
        blocking: false,
        message:
          'Offline provisional plan: allocations are NOT reserved stock and require authoritative revalidation before execution.',
        evidenceRefs: request.offlineContext ? [request.offlineContext.clientPlanId] : [],
      }),
    );
    if (request.offlineContext && request.offlineContext.conflictRefs.length > 0) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.OfflineConflictDetected,
          severity: 'error',
          blocking: true,
          message: `Offline planning conflicts detected: ${request.offlineContext.conflictRefs.join(', ')}.`,
          evidenceRefs: request.offlineContext.conflictRefs,
        }),
      );
    }
  }

  // --- Gate 3: Policy Validation (Zero Invented Defaults) ---
  const policy = request.policy;
  if (
    !isNonEmpty(policy.policyId) ||
    !isNonEmpty(policy.version) ||
    !Number.isInteger(policy.capacitySafetyMarginBps) ||
    policy.capacitySafetyMarginBps < 0 ||
    policy.capacitySafetyMarginBps >= 10_000 ||
    !Number.isInteger(policy.maxAvailabilityAgeMs) ||
    policy.maxAvailabilityAgeMs < 0
  ) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.InvalidPolicyRef,
        severity: 'critical',
        blocking: true,
        message: 'Planning policy is missing valid policyId, version, safety margin [0..9999 bps], or maxAvailabilityAgeMs.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }
  if (policy.status !== PolicyResolutionStatus.Resolved) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.UnresolvedPolicyDependency,
        severity: 'critical',
        blocking: true,
        message: `Planning policy "${policy.policyId}" is not resolved (status="${policy.status}").`,
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }
  if (
    policy.expiryPolicy.boundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
    policy.expiryPolicy.boundaryPolicy !== ExpiryBoundaryPolicy.After
  ) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.InvalidPolicyRef,
        severity: 'critical',
        blocking: true,
        message: 'Invalid expiryPolicy.boundaryPolicy.',
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  // --- Gate 4: Vehicle Identity, Tenant Ownership, Eligibility & Capacity ---
  const vehicle = request.vehicle;
  if (vehicle.tenantId !== request.tenantId) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.TenantMismatch,
        severity: 'critical',
        blocking: true,
        message: `Vehicle "${vehicle.vehicleRefId}" belongs to tenant "${vehicle.tenantId}" instead of "${request.tenantId}".`,
        vehicleRefId: vehicle.vehicleRefId,
        evidenceRefs: [vehicle.sourceEvidenceRef],
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }
  if (
    !isNonEmpty(vehicle.vehicleRefId) ||
    !isNonEmpty(vehicle.vehicleCode) ||
    vehicle.operationalStatus !== 'active' ||
    !vehicle.eligibleForLoad
  ) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.InvalidVehicle,
        severity: 'critical',
        blocking: true,
        message: `Vehicle "${vehicle.vehicleRefId}" is invalid or ineligible (status="${vehicle.operationalStatus}", eligibleForLoad=${vehicle.eligibleForLoad}).`,
        vehicleRefId: vehicle.vehicleRefId,
        evidenceRefs: [vehicle.sourceEvidenceRef],
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  const maxWeight = vehicle.maxWeightQty !== null ? parsePos(vehicle.maxWeightQty) : null;
  const maxVolume = vehicle.maxVolumeQty !== null ? parsePos(vehicle.maxVolumeQty) : null;
  const existingWeight = parseNonNeg(vehicle.existingAssignedWeightQty ?? '0');
  const existingVolume = parseNonNeg(vehicle.existingAssignedVolumeQty ?? '0');

  if (existingWeight === null || existingVolume === null) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.QuantityInvalid,
        severity: 'critical',
        blocking: true,
        message: 'Vehicle existingAssignedWeightQty or existingAssignedVolumeQty is invalid.',
        vehicleRefId: vehicle.vehicleRefId,
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  if (policy.requireWeightCapacityCheck && maxWeight === null) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.MissingCapacityEvidence,
        severity: 'critical',
        blocking: true,
        message: 'Vehicle maxWeightQty is required by policy but missing/invalid.',
        vehicleRefId: vehicle.vehicleRefId,
        evidenceRefs: [vehicle.sourceEvidenceRef],
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }
  if (policy.requireVolumeCapacityCheck && maxVolume === null) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.MissingCapacityEvidence,
        severity: 'critical',
        blocking: true,
        message: 'Vehicle maxVolumeQty is required by policy but missing/invalid.',
        vehicleRefId: vehicle.vehicleRefId,
        evidenceRefs: [vehicle.sourceEvidenceRef],
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  const effMaxWeight =
    maxWeight !== null ? applySafetyMarginBps(maxWeight, policy.capacitySafetyMarginBps) : null;
  const effMaxVolume =
    maxVolume !== null ? applySafetyMarginBps(maxVolume, policy.capacitySafetyMarginBps) : null;

  if (effMaxWeight !== null && existingWeight > effMaxWeight) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.VehicleWeightConstraint,
        severity: 'critical',
        blocking: true,
        message: 'Existing vehicle assigned weight already exceeds effective maximum weight.',
        vehicleRefId: vehicle.vehicleRefId,
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }
  if (effMaxVolume !== null && existingVolume > effMaxVolume) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.VehicleVolumeConstraint,
        severity: 'critical',
        blocking: true,
        message: 'Existing vehicle assigned volume already exceeds effective maximum volume.',
        vehicleRefId: vehicle.vehicleRefId,
      }),
    );
    return finalize({ ok: false, outcome: PlanningOutcome.Blocked });
  }

  let remainingWeight = effMaxWeight !== null ? subtractQuantity(effMaxWeight, existingWeight) : null;
  let remainingVolume = effMaxVolume !== null ? subtractQuantity(effMaxVolume, existingVolume) : null;

  // --- Gate 5: Demand Normalization ---
  const normDemand = normalizeVanLoadDemand(
    request.demandLines,
    request.tenantId,
    request.sourceWarehouseId,
    policy.blockedCustomerIds ?? [],
  );
  diagnostics.push(...normDemand.diagnostics);
  if (!normDemand.ok) {
    return finalize({
      ok: false,
      outcome: PlanningOutcome.Blocked,
      demandSummary: normDemand.summary,
    });
  }

  // --- Gate 6: Stock, Reservation-Safe Netting, P3.4 Expiry & Caller FEFO Integrity ---
  interface PreparedBatch {
    readonly batch: VanLoadStockBatchInput;
    remainingQty: ScaledQuantity;
    readonly reservedQty: ScaledQuantity;
    readonly quarantinedQty: ScaledQuantity;
    readonly rejectedQty: ScaledQuantity;
    readonly pendingInboundQty: ScaledQuantity;
  }

  const seenBatchKeys = new Set<string>();
  const batchesByProduct = new Map<string, PreparedBatch[]>();
  let totalPendingInboundExcluded = ZERO;
  let totalQuarantinedExcluded = ZERO;
  let totalRejectedExcluded = ZERO;
  let totalReservedProtected = ZERO;

  for (const b of request.stockBatches) {
    if (b.tenantId !== request.tenantId) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.TenantMismatch,
          severity: 'critical',
          blocking: true,
          message: `Stock batch "${b.batchId ?? 'non-batch'}" belongs to tenant "${b.tenantId}" instead of "${request.tenantId}".`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }
    if (b.warehouseId !== request.sourceWarehouseId) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.WarehouseMismatch,
          severity: 'critical',
          blocking: true,
          message: `Stock batch "${b.batchId ?? 'non-batch'}" belongs to warehouse "${b.warehouseId}" instead of "${request.sourceWarehouseId}".`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }

    // Duplicate batch ref detection
    const batchKey = `${b.warehouseId}::${b.productId}::${b.batchId ?? '__NON_BATCH__'}`;
    if (seenBatchKeys.has(batchKey)) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.DuplicateBatchRef,
          severity: 'critical',
          blocking: true,
          message: `Duplicate stock batch reference "${batchKey}" detected.`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }
    seenBatchKeys.add(batchKey);

    if (b.trackingMode === 'batch_tracked') {
      if (b.batchId === null || !validateBatchIdentifierStrict(b.batchId, 'batchId').valid) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
            severity: 'critical',
            blocking: true,
            message: `Batch-tracked stock for product "${b.productId}" has missing/invalid batchId.`,
            productId: b.productId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
    } else if (b.batchId !== null) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
          severity: 'critical',
          blocking: true,
          message: `Non-batch stock for product "${b.productId}" must have batchId=null.`,
          productId: b.productId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }

    // Freshness check
    const obsMs = parseTimestampMs(b.observedAt);
    if (obsMs === null || obsMs > evalMs || evalMs - obsMs > policy.maxAvailabilityAgeMs) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.StaleAvailabilitySnapshot,
          severity: 'critical',
          blocking: true,
          message: `Availability snapshot for product "${b.productId}" batch "${b.batchId ?? 'non-batch'}" is stale or invalid (observedAt="${b.observedAt}").`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }

    const phys = parseNonNeg(b.physicalStockQty);
    const resv = parseNonNeg(b.activeReservedQty);
    const outCommit = parseNonNeg(b.existingOutboundCommitmentsQty ?? '0');
    const pendingIn = parseNonNeg(b.pendingInboundQty ?? '0');
    const quar = parseNonNeg(b.quarantinedQty ?? '0');
    const rej = parseNonNeg(b.rejectedQty ?? '0');

    if (
      phys === null ||
      resv === null ||
      outCommit === null ||
      pendingIn === null ||
      quar === null ||
      rej === null
    ) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.QuantityInvalid,
          severity: 'critical',
          blocking: true,
          message: `Invalid stock quantity on product "${b.productId}" batch "${b.batchId ?? 'non-batch'}".`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
    }

    // Single-pass reservation-safe netting (ZERO double subtraction!)
    let eligible: ScaledQuantity;
    if (b.availabilityBasis === 'already_reservation_netted') {
      const suppliedNet = parseNonNeg(b.eligibleUnreservedQty);
      if (suppliedNet === null) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
            severity: 'critical',
            blocking: true,
            message: `Batch "${b.batchId ?? 'non-batch'}" specifies already_reservation_netted without valid eligibleUnreservedQty.`,
            productId: b.productId,
            batchId: b.batchId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
      // Consistency check: already-netted qty cannot exceed physical minus quarantined/rejected/outbound
      const nonLoadable = addQuantity(addQuantity(quar, rej), outCommit);
      if (nonLoadable > phys || suppliedNet > subtractQuantity(phys, nonLoadable)) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
            severity: 'critical',
            blocking: true,
            message: `Supplied already-netted eligibleUnreservedQty contradicts physical/quarantined/rejected totals on batch "${b.batchId ?? 'non-batch'}".`,
            productId: b.productId,
            batchId: b.batchId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
      eligible = suppliedNet;
    } else {
      const deductions = addQuantity(addQuantity(resv, outCommit), addQuantity(quar, rej));
      if (deductions > phys) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ConflictingPlanningInputs,
            severity: 'critical',
            blocking: true,
            message: `Active reservations + outbound commitments + quarantined + rejected exceed physical stock on batch "${b.batchId ?? 'non-batch'}".`,
            productId: b.productId,
            batchId: b.batchId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
      eligible = subtractQuantity(phys, deductions);
    }

    totalPendingInboundExcluded = addQuantity(totalPendingInboundExcluded, pendingIn);
    totalQuarantinedExcluded = addQuantity(totalQuarantinedExcluded, quar);
    totalRejectedExcluded = addQuantity(totalRejectedExcluded, rej);
    totalReservedProtected = addQuantity(totalReservedProtected, resv);

    // Exclude non-Active lifecycle batches (quarantined, recalled, closed, etc.)
    if (b.lifecycleStatus !== BatchLifecycleStatus.Active) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.BatchExpiryIneligibility,
          severity: 'warning',
          blocking: false,
          message: `Batch "${b.batchId ?? 'non-batch'}" excluded because lifecycleStatus is "${b.lifecycleStatus}".`,
          productId: b.productId,
          batchId: b.batchId,
          evidenceRefs: [b.sourceEvidenceRef],
        }),
      );
      continue;
    }

    // Expiry check strictly via P3.4 authority (never recreates expiry logic!)
    if (b.expiryDate !== null) {
      const clsRes = deriveExpiryClassification({
        expiryDate: b.expiryDate,
        businessDate: policy.expiryPolicy.businessDate,
        boundaryPolicy: policy.expiryPolicy.boundaryPolicy,
        nearExpiryThresholdDays: policy.expiryPolicy.nearExpiryThresholdDays,
      });
      if (clsRes.valid) {
        if (clsRes.value.classification === ExpiryClassification.Expired) {
          diagnostics.push(
            makeDiag({
              code: VanLoadDiagnosticCode.BatchExpiryIneligibility,
              severity: 'warning',
              blocking: false,
              message: `Expired batch "${b.batchId ?? 'non-batch'}" excluded from van load plan.`,
              productId: b.productId,
              batchId: b.batchId,
              evidenceRefs: [b.sourceEvidenceRef],
            }),
          );
          continue;
        }
        if (
          clsRes.value.classification === ExpiryClassification.NearExpiry &&
          !policy.allowNearExpiryLoad
        ) {
          diagnostics.push(
            makeDiag({
              code: VanLoadDiagnosticCode.BatchExpiryIneligibility,
              severity: 'warning',
              blocking: false,
              message: `Near-expiry batch "${b.batchId ?? 'non-batch'}" excluded by policy (allowNearExpiryLoad=false).`,
              productId: b.productId,
              batchId: b.batchId,
              evidenceRefs: [b.sourceEvidenceRef],
            }),
          );
          continue;
        }
      } else {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.UnresolvedPolicyDependency,
            severity: 'warning',
            blocking: false,
            message: `Expiry threshold unconfigured for batch "${b.batchId ?? 'non-batch'}": ${clsRes.message}`,
            productId: b.productId,
            batchId: b.batchId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
      }
    }

    if (eligible === ZERO) {
      if (resv > ZERO) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.ReservationProtectedStock,
            severity: 'info',
            blocking: false,
            message: `Batch "${b.batchId ?? 'non-batch'}" has zero eligible loadable stock due to active reservations (${serializeScaledQuantity(resv)}).`,
            productId: b.productId,
            batchId: b.batchId,
            evidenceRefs: [b.sourceEvidenceRef],
          }),
        );
      }
      continue;
    }

    const list = batchesByProduct.get(b.productId) ?? [];
    list.push({
      batch: b,
      remainingQty: eligible,
      reservedQty: resv,
      quarantinedQty: quar,
      rejectedQty: rej,
      pendingInboundQty: pendingIn,
    });
    batchesByProduct.set(b.productId, list);
  }

  // Validate caller-supplied FEFO ranks are valid non-negative distinct integers per product
  for (const [productId, list] of batchesByProduct.entries()) {
    const seenRanks = new Set<number>();
    for (const item of list) {
      if (!Number.isInteger(item.batch.fefoOrderRank) || item.batch.fefoOrderRank < 0) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.FefoOrderViolation,
            severity: 'critical',
            blocking: true,
            message: `Invalid negative/non-integer fefoOrderRank on product "${productId}" batch "${item.batch.batchId ?? 'non-batch'}".`,
            productId: productId as ProductId,
            batchId: item.batch.batchId,
            evidenceRefs: [item.batch.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
      if (seenRanks.has(item.batch.fefoOrderRank)) {
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.FefoOrderViolation,
            severity: 'critical',
            blocking: true,
            message: `Duplicate fefoOrderRank ${item.batch.fefoOrderRank} on product "${productId}"; cannot guess FEFO order.`,
            productId: productId as ProductId,
            batchId: item.batch.batchId,
            evidenceRefs: [item.batch.sourceEvidenceRef],
          }),
        );
        return finalize({ ok: false, outcome: PlanningOutcome.Blocked, demandSummary: normDemand.summary });
      }
      seenRanks.add(item.batch.fefoOrderRank);
    }
    // Preserve caller-supplied FEFO rank strictly (never sort by expiry date here!)
    list.sort((a, b) => a.batch.fefoOrderRank - b.batch.fefoOrderRank);
  }

  // --- Gate 7: Deterministic Multi-Order Allocation ---
  const priorityRank = (priority: string): number => {
    const idx = policy.priorityOrder.indexOf(priority);
    return idx === -1 ? policy.priorityOrder.length : idx;
  };

  const sortedDemand = [...normDemand.eligibleLines].sort((a, b) => {
    const prDiff = priorityRank(a.deliveryPriority) - priorityRank(b.deliveryPriority);
    if (prDiff !== 0) return prDiff;
    const dA = a.deliveryDueDate ?? '9999-99-99';
    const dB = b.deliveryDueDate ?? '9999-99-99';
    const ddDiff = compareStrings(dA, dB);
    if (ddDiff !== 0) return ddDiff;
    const oDiff = compareStrings(a.orderId, b.orderId);
    if (oDiff !== 0) return oDiff;
    return compareStrings(a.orderLineId, b.orderLineId);
  });

  const prohibitedOnVehicle = new Set<string>(vehicle.prohibitedProductIds ?? []);
  const incompatiblePairs = policy.incompatibleProductPairs ?? [];
  const loadedProducts = new Set<string>();
  const proposedAllocations: VanLoadProposedAllocation[] = [];
  const orderFulfilment: VanLoadOrderFulfilmentSummary[] = [];

  let totalProposedWeight = ZERO;
  let totalProposedVolume = ZERO;
  let hasUnknownWeight = false;
  let hasUnknownVolume = false;
  let totalUnfulfilled = ZERO;
  let weightHit = false;
  let volumeHit = false;
  let allocSeq = 0;

  // Helper: check vehicle/product compatibility
  const isProductIncompatible = (productId: ProductId): string | null => {
    if (prohibitedOnVehicle.has(productId)) {
      return `Product "${productId}" is prohibited on vehicle "${vehicle.vehicleRefId}".`;
    }
    for (const [a, b] of incompatiblePairs) {
      if (a === productId && loadedProducts.has(b)) {
        return `Product "${productId}" is incompatible with already-loaded product "${b}".`;
      }
      if (b === productId && loadedProducts.has(a)) {
        return `Product "${productId}" is incompatible with already-loaded product "${a}".`;
      }
    }
    return null;
  };

  // Helper: exact BigInt unit weight/volume per quantity using `convertQuantityExact`
  const computeDimensionLoad = (qty: ScaledQuantity, factor: ExactRational | null | undefined): ScaledQuantity | null => {
    if (!factor) return null;
    try {
      const normalized = normalizePositiveRational(factor.numerator, factor.denominator);
      return convertQuantityExact(qty, normalized);
    } catch {
      return null;
    }
  };

  const maxQtyFittingCapacity = (
    candidateQty: ScaledQuantity,
    factor: ExactRational | null | undefined,
    remCap: ScaledQuantity | null,
  ): ScaledQuantity => {
    if (remCap === null || !factor) return candidateQty;
    if (remCap <= ZERO) return ZERO;
    const fullLoad = computeDimensionLoad(candidateQty, factor);
    if (fullLoad === null) return candidateQty;
    if (fullLoad <= remCap) return candidateQty;
    // Exact BigInt floor of remCap * denominator / numerator
    const norm = normalizePositiveRational(factor.numerator, factor.denominator);
    const maxUnits = asScaledQuantity((remCap * norm.denominator) / norm.numerator);
    return maxUnits < candidateQty ? maxUnits : candidateQty;
  };

  for (const line of sortedDemand) {
    const req = parsePos(line.requestedQty)!;
    const committed = parseNonNeg(line.alreadyCommittedQty ?? '0')!;
    let remainingNeed = subtractQuantity(req, committed);
    let proposedForLine = ZERO;
    let blockingReason: string | null = null;

    if (remainingNeed === ZERO) {
      orderFulfilment.push(
        Object.freeze({
          customerId: line.customerId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          priority: line.deliveryPriority,
          requestedQty: serializeScaledQuantity(req),
          alreadyCommittedQty: serializeScaledQuantity(committed),
          proposedQty: '0',
          unfulfilledQty: '0',
          status: 'fulfilled',
          reason: 'Already fully committed prior to van load planning.',
        }),
      );
      continue;
    }

    const compatErr = isProductIncompatible(line.productId);
    if (compatErr) {
      blockingReason = compatErr;
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.ProductCompatibilityRestriction,
          severity: 'warning',
          blocking: false,
          message: compatErr,
          productId: line.productId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          vehicleRefId: vehicle.vehicleRefId,
          requestedQty: serializeScaledQuantity(remainingNeed),
          proposedQty: '0',
          unfulfilledQty: serializeScaledQuantity(remainingNeed),
          evidenceRefs: [line.sourceRef],
        }),
      );
    }

    const candidateBatches = compatErr ? [] : (batchesByProduct.get(line.productId) ?? []);
    const tentativeAllocs: {
      prepared: PreparedBatch;
      qty: ScaledQuantity;
      weight: ScaledQuantity | null;
      volume: ScaledQuantity | null;
    }[] = [];

    let simWeight = remainingWeight;
    let simVolume = remainingVolume;

    for (const prepared of candidateBatches) {
      if (remainingNeed === ZERO) break;
      if (prepared.remainingQty === ZERO) continue;

      const wFactor = prepared.batch.unitWeightFactor ?? null;
      const vFactor = prepared.batch.unitVolumeFactor ?? null;

      if (policy.requireWeightCapacityCheck && wFactor === null) {
        hasUnknownWeight = true;
        blockingReason = `Missing unit weight dimension for product "${line.productId}".`;
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.MissingProductDimensions,
            severity: 'error',
            blocking: true,
            message: blockingReason,
            productId: line.productId,
            orderId: line.orderId,
            orderLineId: line.orderLineId,
            batchId: prepared.batch.batchId,
            vehicleRefId: vehicle.vehicleRefId,
            evidenceRefs: [prepared.batch.sourceEvidenceRef],
          }),
        );
        return finalize({
          ok: false,
          outcome: PlanningOutcome.Blocked,
          demandSummary: normDemand.summary,
          capacitySummary: Object.freeze({
            ...emptyCapacitySummary(vehicle),
            unknownDimensions: Object.freeze(['weight'] as const),
          }),
        });
      }

      if (policy.requireVolumeCapacityCheck && vFactor === null) {
        hasUnknownVolume = true;
        blockingReason = `Missing unit volume dimension for product "${line.productId}".`;
        diagnostics.push(
          makeDiag({
            code: VanLoadDiagnosticCode.MissingProductDimensions,
            severity: 'error',
            blocking: true,
            message: blockingReason,
            productId: line.productId,
            orderId: line.orderId,
            orderLineId: line.orderLineId,
            batchId: prepared.batch.batchId,
            vehicleRefId: vehicle.vehicleRefId,
            evidenceRefs: [prepared.batch.sourceEvidenceRef],
          }),
        );
        return finalize({
          ok: false,
          outcome: PlanningOutcome.Blocked,
          demandSummary: normDemand.summary,
          capacitySummary: Object.freeze({
            ...emptyCapacitySummary(vehicle),
            unknownDimensions: Object.freeze(['volume'] as const),
          }),
        });
      }

      let take = remainingNeed < prepared.remainingQty ? remainingNeed : prepared.remainingQty;
      const wCap = maxQtyFittingCapacity(take, wFactor, simWeight);
      if (wCap < take) {
        weightHit = true;
        take = wCap;
      }
      const vCap = maxQtyFittingCapacity(take, vFactor, simVolume);
      if (vCap < take) {
        volumeHit = true;
        take = vCap;
      }

      if (take <= ZERO) {
        if (weightHit) {
          blockingReason = `Vehicle weight capacity exhausted before fulfilling "${line.orderId}/${line.orderLineId}".`;
          diagnostics.push(
            makeDiag({
              code: VanLoadDiagnosticCode.VehicleWeightConstraint,
              severity: 'warning',
              blocking: false,
              message: blockingReason,
              productId: line.productId,
              orderId: line.orderId,
              orderLineId: line.orderLineId,
              vehicleRefId: vehicle.vehicleRefId,
              requestedQty: serializeScaledQuantity(remainingNeed),
              proposedQty: serializeScaledQuantity(proposedForLine),
              unfulfilledQty: serializeScaledQuantity(remainingNeed),
            }),
          );
        } else if (volumeHit) {
          blockingReason = `Vehicle volume capacity exhausted before fulfilling "${line.orderId}/${line.orderLineId}".`;
          diagnostics.push(
            makeDiag({
              code: VanLoadDiagnosticCode.VehicleVolumeConstraint,
              severity: 'warning',
              blocking: false,
              message: blockingReason,
              productId: line.productId,
              orderId: line.orderId,
              orderLineId: line.orderLineId,
              vehicleRefId: vehicle.vehicleRefId,
              requestedQty: serializeScaledQuantity(remainingNeed),
              proposedQty: serializeScaledQuantity(proposedForLine),
              unfulfilledQty: serializeScaledQuantity(remainingNeed),
            }),
          );
        }
        break;
      }

      const wLoad = computeDimensionLoad(take, wFactor);
      const vLoad = computeDimensionLoad(take, vFactor);
      if (wFactor === null) hasUnknownWeight = true;
      if (vFactor === null) hasUnknownVolume = true;

      if (simWeight !== null && wLoad !== null) simWeight = subtractQuantity(simWeight, wLoad);
      if (simVolume !== null && vLoad !== null) simVolume = subtractQuantity(simVolume, vLoad);

      tentativeAllocs.push({ prepared, qty: take, weight: wLoad, volume: vLoad });
      remainingNeed = subtractQuantity(remainingNeed, take);
      proposedForLine = addQuantity(proposedForLine, take);
    }

    // Enforce minimum loading quantity policy if configured
    const minLoadRaw = policy.minLoadingQtyByProduct?.[line.productId];
    const minLoadQty = minLoadRaw !== undefined ? parseNonNeg(minLoadRaw) : ZERO;
    if (proposedForLine > ZERO && minLoadQty !== null && proposedForLine < minLoadQty) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.MinLoadingQuantityNotMet,
          severity: 'warning',
          blocking: false,
          message: `Proposed quantity (${serializeScaledQuantity(proposedForLine)}) is below policy minLoadingQty (${serializeScaledQuantity(minLoadQty)}) for "${line.productId}".`,
          productId: line.productId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          requestedQty: serializeScaledQuantity(subtractQuantity(req, committed)),
          proposedQty: '0',
          unfulfilledQty: serializeScaledQuantity(subtractQuantity(req, committed)),
        }),
      );
      tentativeAllocs.length = 0;
      proposedForLine = ZERO;
      remainingNeed = subtractQuantity(req, committed);
      blockingReason = 'Below configured minimum loading quantity.';
    }

    // Enforce partial fulfilment policy
    if (proposedForLine > ZERO && remainingNeed > ZERO && !policy.partialFulfilmentAllowed) {
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.PartialFulfilmentDisallowed,
          severity: 'warning',
          blocking: false,
          message: `Order line "${line.orderId}/${line.orderLineId}" cannot be partially fulfilled under policy (partialFulfilmentAllowed=false).`,
          productId: line.productId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          requestedQty: serializeScaledQuantity(subtractQuantity(req, committed)),
          proposedQty: '0',
          unfulfilledQty: serializeScaledQuantity(subtractQuantity(req, committed)),
        }),
      );
      tentativeAllocs.length = 0;
      proposedForLine = ZERO;
      remainingNeed = subtractQuantity(req, committed);
      blockingReason = 'Partial fulfilment disallowed by policy.';
    }

    // Commit tentative allocations strictly in-memory
    for (const ta of tentativeAllocs) {
      allocSeq += 1;
      ta.prepared.remainingQty = subtractQuantity(ta.prepared.remainingQty, ta.qty);
      if (ta.weight !== null) {
        totalProposedWeight = addQuantity(totalProposedWeight, ta.weight);
        if (remainingWeight !== null) remainingWeight = subtractQuantity(remainingWeight, ta.weight);
      }
      if (ta.volume !== null) {
        totalProposedVolume = addQuantity(totalProposedVolume, ta.volume);
        if (remainingVolume !== null) remainingVolume = subtractQuantity(remainingVolume, ta.volume);
      }
      loadedProducts.add(line.productId);
      proposedAllocations.push(
        Object.freeze({
          allocationId: `vlp-alloc-${allocSeq}` as VanLoadLineId,
          customerId: line.customerId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          productId: line.productId,
          warehouseId: request.sourceWarehouseId,
          batchId: ta.prepared.batch.batchId,
          requestedQty: serializeScaledQuantity(req),
          proposedQty: serializeScaledQuantity(ta.qty),
          allocatedWeightQty: ta.weight !== null ? serializeScaledQuantity(ta.weight) : null,
          allocatedVolumeQty: ta.volume !== null ? serializeScaledQuantity(ta.volume) : null,
          allocationPriority: line.deliveryPriority,
          fefoOrderRank: ta.prepared.batch.fefoOrderRank,
          sourceAvailabilityEvidenceRef: ta.prepared.batch.sourceEvidenceRef,
          sourceRevision: ta.prepared.batch.sourceRevision,
          explanation: `Selected in priority "${line.deliveryPriority}" order using caller FEFO rank ${ta.prepared.batch.fefoOrderRank}.`,
        }),
      );
    }

    if (remainingNeed > ZERO && !blockingReason) {
      const hasReserved = (request.stockBatches ?? []).some(
        (b) => b.productId === line.productId && (parseNonNeg(b.activeReservedQty) ?? ZERO) > ZERO,
      );
      if (hasReserved && proposedForLine === ZERO) {
        blockingReason = `Insufficient unreserved stock for "${line.productId}" due to reservation protection and/or warehouse shortage.`;
      } else {
        blockingReason = `Insufficient eligible stock in warehouse "${request.sourceWarehouseId}" to fulfil remaining quantity.`;
      }
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.WarehouseStockShortage,
          severity: 'warning',
          blocking: false,
          message: blockingReason,
          productId: line.productId,
          orderId: line.orderId,
          orderLineId: line.orderLineId,
          requestedQty: serializeScaledQuantity(subtractQuantity(req, committed)),
          proposedQty: serializeScaledQuantity(proposedForLine),
          unfulfilledQty: serializeScaledQuantity(remainingNeed),
          evidenceRefs: [line.sourceRef],
        }),
      );
    }

    totalUnfulfilled = addQuantity(totalUnfulfilled, remainingNeed);
    orderFulfilment.push(
      Object.freeze({
        customerId: line.customerId,
        orderId: line.orderId,
        orderLineId: line.orderLineId,
        productId: line.productId,
        priority: line.deliveryPriority,
        requestedQty: serializeScaledQuantity(req),
        alreadyCommittedQty: serializeScaledQuantity(committed),
        proposedQty: serializeScaledQuantity(proposedForLine),
        unfulfilledQty: serializeScaledQuantity(remainingNeed),
        status:
          remainingNeed === ZERO
            ? 'fulfilled'
            : proposedForLine > ZERO
              ? 'partially_fulfilled'
              : 'unfulfilled',
        reason: blockingReason,
      }),
    );
  }

  // Record ineligible orders in summary so none are silently discarded
  for (const inelig of normDemand.ineligibleLines) {
    orderFulfilment.push(
      Object.freeze({
        customerId: inelig.customerId,
        orderId: inelig.orderId,
        orderLineId: inelig.orderLineId,
        productId: inelig.productId,
        priority: inelig.deliveryPriority,
        requestedQty: inelig.requestedQty,
        alreadyCommittedQty: inelig.alreadyCommittedQty ?? '0',
        proposedQty: '0',
        unfulfilledQty: '0',
        status: 'ineligible',
        reason: `Order line ineligible (${inelig.orderStatus}).`,
      }),
    );
  }

  // Capacity summary
  const unknownDimensions: ('weight' | 'volume')[] = [];
  if (hasUnknownWeight || maxWeight === null) unknownDimensions.push('weight');
  if (hasUnknownVolume || maxVolume === null) unknownDimensions.push('volume');

  const wUtilBps =
    effMaxWeight !== null && !hasUnknownWeight
      ? computeUtilizationBps(addQuantity(existingWeight, totalProposedWeight), effMaxWeight)
      : null;
  const vUtilBps =
    effMaxVolume !== null && !hasUnknownVolume
      ? computeUtilizationBps(addQuantity(existingVolume, totalProposedVolume), effMaxVolume)
      : null;

  const limitingDimension: 'weight' | 'volume' | 'none' | 'unknown' =
    weightHit
      ? 'weight'
      : volumeHit
        ? 'volume'
        : wUtilBps === null && vUtilBps === null
          ? 'unknown'
          : 'none';

  const capacitySummary: VanLoadCapacitySummary = Object.freeze({
    maxWeightQty: maxWeight !== null ? serializeScaledQuantity(maxWeight) : null,
    effectiveMaxWeightQty: effMaxWeight !== null ? serializeScaledQuantity(effMaxWeight) : null,
    existingAssignedWeightQty: serializeScaledQuantity(existingWeight),
    totalProposedWeightQty: hasUnknownWeight ? null : serializeScaledQuantity(totalProposedWeight),
    remainingWeightQty: remainingWeight !== null && !hasUnknownWeight ? serializeScaledQuantity(remainingWeight) : null,
    weightUtilizationBps: wUtilBps,
    maxVolumeQty: maxVolume !== null ? serializeScaledQuantity(maxVolume) : null,
    effectiveMaxVolumeQty: effMaxVolume !== null ? serializeScaledQuantity(effMaxVolume) : null,
    existingAssignedVolumeQty: serializeScaledQuantity(existingVolume),
    totalProposedVolumeQty: hasUnknownVolume ? null : serializeScaledQuantity(totalProposedVolume),
    remainingVolumeQty: remainingVolume !== null && !hasUnknownVolume ? serializeScaledQuantity(remainingVolume) : null,
    volumeUtilizationBps: vUtilBps,
    limitingDimension,
    unknownDimensions: Object.freeze(unknownDimensions),
  });

  const demandSummary: NormalizedDemandSummary = Object.freeze({
    ...normDemand.summary,
    unfulfilledDemandQty: serializeScaledQuantity(totalUnfulfilled),
  });

  const hasBlocking = diagnostics.some((d) => d.blocking);
  const outcome = hasBlocking
    ? PlanningOutcome.Blocked
    : totalUnfulfilled > ZERO
      ? PlanningOutcome.InsufficientEvidence
      : PlanningOutcome.ReadyForReview;

  return finalize({
    ok: !hasBlocking,
    outcome,
    proposedAllocations,
    orderFulfilment,
    demandSummary,
    capacitySummary,
    totalPendingInboundExcludedQty: serializeScaledQuantity(totalPendingInboundExcluded),
    totalQuarantinedExcludedQty: serializeScaledQuantity(totalQuarantinedExcluded),
    totalRejectedExcludedQty: serializeScaledQuantity(totalRejectedExcluded),
    totalReservedProtectedQty: serializeScaledQuantity(totalReservedProtected),
  });
}

// ---------------------------------------------------------------------------
// 3. Plan Validation & Freshness Check (Replanning Required on Stale State)
// ---------------------------------------------------------------------------

export interface VanLoadPlanValidationReport extends VanLoadPlanningNonClaims {
  readonly valid: boolean;
  readonly requiresReplanning: boolean;
  readonly fingerprintValid: boolean;
  readonly freshnessValid: boolean;
  readonly conservationValid: boolean;
  readonly diagnostics: readonly VanLoadDiagnostic[];
}

export function validateVanLoadPlan(params: {
  readonly plan: VanLoadPlanResult;
  readonly expectedTenantId: TenantId;
  readonly expectedWarehouseId: WarehouseId;
  readonly currentAvailabilitySnapshotRevision: string;
  readonly currentVehicleRevision: string;
  readonly currentEvaluatedAt: string;
  readonly maxPlanAgeMs: number;
}): VanLoadPlanValidationReport {
  const diagnostics: VanLoadDiagnostic[] = [];
  const { plan } = params;

  if (plan.tenantId !== params.expectedTenantId) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.TenantMismatch,
        severity: 'critical',
        blocking: true,
        message: 'Plan tenantId does not match expected tenantId.',
      }),
    );
  }
  if (plan.sourceWarehouseId !== params.expectedWarehouseId) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.WarehouseMismatch,
        severity: 'critical',
        blocking: true,
        message: 'Plan sourceWarehouseId does not match expected warehouseId.',
      }),
    );
  }

  // Verify SHA-256 fingerprint integrity
  const expectedFp = computeVanLoadPlanFingerprint({
    planId: plan.planId,
    tenantId: plan.tenantId,
    sourceWarehouseId: plan.sourceWarehouseId,
    vehicleRefId: plan.vehicleRefId,
    policyId: plan.policyId,
    policyVersion: plan.policyVersion,
    availabilitySnapshotRevision: plan.inputSnapshotRefs.availabilitySnapshotRevision,
    vehicleRevision: plan.inputSnapshotRefs.vehicleRevision,
    evaluatedAt: plan.evaluatedAt,
    isProvisionalOffline: plan.isProvisionalOffline,
    proposedAllocations: plan.proposedAllocations,
  });
  const fingerprintValid = expectedFp === plan.planFingerprint;
  if (!fingerprintValid) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.FingerprintMismatch,
        severity: 'critical',
        blocking: true,
        message: 'Plan fingerprint integrity check failed; plan payload was altered.',
      }),
    );
  }

  // Freshness & snapshot revision drift (including stale offline plans)
  let freshnessValid = true;
  const planMs = parseTimestampMs(plan.evaluatedAt);
  const nowMs = parseTimestampMs(params.currentEvaluatedAt);
  if (
    planMs === null ||
    nowMs === null ||
    nowMs < planMs ||
    nowMs - planMs > params.maxPlanAgeMs ||
    plan.inputSnapshotRefs.availabilitySnapshotRevision !== params.currentAvailabilitySnapshotRevision ||
    plan.inputSnapshotRefs.vehicleRevision !== params.currentVehicleRevision
  ) {
    freshnessValid = false;
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.StalePlan,
        severity: 'error',
        blocking: true,
        message: 'Plan is stale relative to current snapshot revision or age policy; replanning is required.',
      }),
    );
  }

  if (plan.isProvisionalOffline) {
    diagnostics.push(
      makeDiag({
        code: VanLoadDiagnosticCode.OfflineRevalidationRequired,
        severity: 'warning',
        blocking: false,
        message: 'Provisional offline plan must be revalidated against live online stock before execution.',
      }),
    );
  }

  // Duplicate allocation check & conservation verification
  const seenAllocIds = new Set<string>();
  const allocByOrderLine = new Map<string, ScaledQuantity>();
  let conservationValid = true;
  for (const alloc of plan.proposedAllocations) {
    if (seenAllocIds.has(alloc.allocationId)) {
      conservationValid = false;
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.DuplicateAllocation,
          severity: 'critical',
          blocking: true,
          message: `Duplicate allocationId "${alloc.allocationId}" detected.`,
        }),
      );
    }
    seenAllocIds.add(alloc.allocationId);
    const q = parseNonNeg(alloc.proposedQty);
    if (q === null) {
      conservationValid = false;
      continue;
    }
    const olKey = `${alloc.orderId}::${alloc.orderLineId}`;
    const prev = allocByOrderLine.get(olKey) ?? ZERO;
    const sum = checkedAdd(prev, q);
    if (sum === null) {
      conservationValid = false;
    } else {
      allocByOrderLine.set(olKey, sum);
    }
  }

  for (const ofItem of plan.orderFulfilment) {
    if (ofItem.status === 'ineligible') continue;
    const req = parseNonNeg(ofItem.requestedQty) ?? ZERO;
    const comm = parseNonNeg(ofItem.alreadyCommittedQty) ?? ZERO;
    const prop = parseNonNeg(ofItem.proposedQty) ?? ZERO;
    const unf = parseNonNeg(ofItem.unfulfilledQty) ?? ZERO;
    const olKey = `${ofItem.orderId}::${ofItem.orderLineId}`;
    const allocSum = allocByOrderLine.get(olKey) ?? ZERO;
    if (allocSum !== prop || addQuantity(addQuantity(comm, prop), unf) !== req) {
      conservationValid = false;
      diagnostics.push(
        makeDiag({
          code: VanLoadDiagnosticCode.ConservationViolation,
          severity: 'critical',
          blocking: true,
          message: `Quantity conservation violated on order line "${ofItem.orderId}/${ofItem.orderLineId}".`,
          orderId: ofItem.orderId,
          orderLineId: ofItem.orderLineId,
        }),
      );
    }
  }

  const hasBlocking = diagnostics.some((d) => d.blocking);
  return Object.freeze({
    ...VAN_LOAD_PLANNING_NON_CLAIMS,
    valid: !hasBlocking,
    requiresReplanning: !freshnessValid || !fingerprintValid || !conservationValid,
    fingerprintValid,
    freshnessValid,
    conservationValid,
    diagnostics: Object.freeze(diagnostics),
  });
}
