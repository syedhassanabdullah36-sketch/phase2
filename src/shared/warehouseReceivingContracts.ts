/**
 * P7.07 — Goods Receiving, Inspection & Discrepancy Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic operational workflow contracts reusing
 * canonical P3.2, P3.3, P3.4, P4.2/P4.8, and P7.03–P7.06 identities without
 * inventing a competing purchase-order or inventory-ledger authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains the SOLE stock ledger & movement authority.
 * - Received-but-unposted goods are NEVER treated as available inventory.
 * - Discrepancies are NEVER silently converted into accepted quantities.
 * - Zero expiry windows, variance percentages, or supplier-return policies are
 *   invented here; unresolved owner policies fail closed.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReceivingSessionId } from './goodsReceiptReceivingContracts.ts';
import type { PurchaseOrderId } from './procurementContracts.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  WarehouseLocationId,
  WarehouseLocationRecord,
} from './warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';

export const WAREHOUSE_RECEIVING_CONTRACT_VERSION = 'p7.07.v1' as const;
export const WAREHOUSE_RECEIVING_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_RECEIVING_LINES = 200 as const;
export const MAX_RECEIVING_EVIDENCE_REFS = 32 as const;

export const WAREHOUSE_RECEIVING_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isInventoryPosted: false as const,
  mutatesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  isSellableStockAvailable: false as const,
  isPurchaseOrderAuthority: false as const,
  isSupplierMasterAuthority: false as const,
  isSupplierReturnOrPaymentExecuted: false as const,
  isPersisted: false as const,
  isDurableIdempotencyBacked: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_RECEIVING_POLICY_DECISIONS = Object.freeze([
  'acceptable_receipt_variance_percentage_policy',
  'near_expiry_receiving_rejection_window_days_policy',
  'supplier_return_and_claim_policy',
  'partial_receipt_session_limit_policy',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
] as const);

export type ReceivingPlanStatus =
  | 'draft'
  | 'submitted'
  | 'inspected'
  | 'accepted_pending_posting'
  | 'discrepancy'
  | 'closed'
  | 'cancelled';

export const RECEIVING_PLAN_TERMINALS: ReadonlySet<ReceivingPlanStatus> = new Set([
  'closed',
  'cancelled',
]);

export const ALLOWED_RECEIVING_PLAN_TRANSITIONS: Readonly<
  Record<ReceivingPlanStatus, readonly ReceivingPlanStatus[]>
> = Object.freeze({
  draft: Object.freeze(['submitted', 'cancelled'] as const),
  submitted: Object.freeze(['inspected', 'cancelled'] as const),
  inspected: Object.freeze(['discrepancy', 'accepted_pending_posting'] as const),
  discrepancy: Object.freeze(['inspected', 'accepted_pending_posting', 'closed'] as const),
  accepted_pending_posting: Object.freeze(['closed'] as const),
  closed: Object.freeze([] as const),
  cancelled: Object.freeze([] as const),
});

export enum ReceivingDiscrepancyKind {
  ShortQuantity = 'short_quantity',
  ExcessQuantity = 'excess_quantity',
  DamagedGoods = 'damaged_goods',
  ExpiredGoods = 'expired_goods',
  NearExpiryGoods = 'near_expiry_goods',
  WrongProduct = 'wrong_product',
  WrongPackaging = 'wrong_packaging',
  BatchOrExpiryMismatch = 'batch_or_expiry_mismatch',
  MissingDocumentation = 'missing_documentation',
}

export type DiscrepancyResolutionStatus =
  | 'unresolved'
  | 'approved_with_exception'
  | 'rejected_to_supplier_pending'
  | 'quarantine_pending';

export enum ReceivingGovernanceErrorCode {
  MalformedInput = 'WH_RCV_MALFORMED_INPUT',
  HostileInput = 'WH_RCV_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_RCV_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_RCV_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_RCV_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_RCV_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_RCV_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_RCV_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_RCV_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_RCV_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_RCV_MISSING_APPROVAL_EVIDENCE',
  InvalidSupplierRef = 'WH_RCV_INVALID_SUPPLIER_REF',
  InvalidWarehouseRef = 'WH_RCV_INVALID_WAREHOUSE_REF',
  InvalidLocation = 'WH_RCV_INVALID_LOCATION',
  InvalidProductRef = 'WH_RCV_INVALID_PRODUCT_REF',
  InvalidConversion = 'WH_RCV_INVALID_CONVERSION',
  QuantityConservationViolated = 'WH_RCV_QUANTITY_CONSERVATION_VIOLATED',
  PartialReceiptDisabled = 'WH_RCV_PARTIAL_RECEIPT_DISABLED',
  UnresolvedDiscrepanciesBlock = 'WH_RCV_UNRESOLVED_DISCREPANCIES_BLOCK',
  IllegalTransition = 'WH_RCV_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_RCV_TERMINAL_STATE_LOCKED',
  MissingEvidence = 'WH_RCV_MISSING_EVIDENCE',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  IdempotencyBlocked = 'WH_RCV_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_RCV_PERSISTENCE_UNAVAILABLE',
}

// ---------------------------------------------------------------------------
// Server-Trusted Expected Delivery Reference (Never Inferred From Client)
// ---------------------------------------------------------------------------

export interface ExpectedDeliveryLine {
  readonly expectedLineId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedPackagingId: PackagingId | null;
  readonly expectedQtyScaled: string;
  /** Already accepted in prior receiving sessions against this line. */
  readonly priorReceivedAcceptedScaled: string;
  readonly requiresBatchAndExpiry: boolean;
  readonly expectedBatchNumber: string | null;
  readonly expectedExpiryDate: string | null;
}

export interface ExpectedDeliverySnapshot {
  readonly expectedDeliveryRefId: string;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly allowPartialReceipt: boolean;
  readonly documentationCompleteRequired: boolean;
  readonly expectedLines: readonly ExpectedDeliveryLine[];
}

// ---------------------------------------------------------------------------
// Physical Observation Input (Untrusted Client Evidence — Checked Strictly)
// ---------------------------------------------------------------------------

export interface ReceivingObservationLineInput {
  readonly expectedLineId: string;
  readonly observedProductId: ProductId;
  readonly observedPackagingId: PackagingId | null;
  /** Optional exact package count converted via P7.04 `convertPackagesToScaledBaseExact`. */
  readonly packageCount: string | null;
  readonly baseQtyPerPackage: SerializedRational | null;
  /** Explicit observed base-unit scaled quantity (required when packageCount is null). */
  readonly observedQtyScaled: string | null;
  readonly damagedQtyScaled: string;
  readonly expiredQtyScaled: string;
  readonly rejectedWrongItemQtyScaled: string;
  readonly acceptedProposedQtyScaled: string;
  readonly observedBatchNumber: string | null;
  readonly observedExpiryDate: string | null;
  readonly batchId: BatchId | null;
  readonly documentationProvided: boolean;
  readonly evidenceRefs: readonly string[];
}

export interface ReceivingSessionPlanRequest {
  readonly receivingSessionId: ReceivingSessionId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly correlationId: string;
  readonly inspectionDateIso: string;
  /** Explicit owner-supplied near-expiry window in days; null = policy unset (never invented). */
  readonly nearExpiryThresholdDaysPolicy: number | null;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly expectedDelivery: ExpectedDeliverySnapshot;
  readonly receivingLocation: WarehouseLocationRecord;
  readonly observations: readonly ReceivingObservationLineInput[];
  readonly priorSessionIds: readonly ReceivingSessionId[];
  readonly existingDiscrepancies?: readonly ReceivingDiscrepancyRecord[];
}

// ---------------------------------------------------------------------------
// Evaluated Output: Distinct Quantities, Discrepancies & P3.3 Handover Intent
// ---------------------------------------------------------------------------

export interface EvaluatedReceivingLine {
  readonly expectedLineId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedQtyScaled: string;
  readonly priorReceivedAcceptedScaled: string;
  readonly remainingExpectedScaled: string;
  readonly observedQtyScaled: string;
  readonly damagedQtyScaled: string;
  readonly expiredQtyScaled: string;
  readonly rejectedWrongItemQtyScaled: string;
  readonly acceptedProposedQtyScaled: string;
  readonly unexplainedVarianceScaled: string;
  readonly batchId: BatchId | null;
  readonly observedBatchNumber: string | null;
  readonly observedExpiryDate: string | null;
  readonly receivingLocationId: WarehouseLocationId;
  readonly discrepancyKinds: readonly ReceivingDiscrepancyKind[];
  readonly isAvailableInventory: false;
}

export interface ReceivingDiscrepancyRecord {
  readonly discrepancyId: string;
  readonly expectedLineId: string;
  readonly kind: ReceivingDiscrepancyKind;
  readonly quantityScaled: string | null;
  readonly detail: string;
  readonly evidenceRefs: readonly string[];
  readonly resolutionStatus: DiscrepancyResolutionStatus;
  readonly initiatorActorId: ActorId | null;
  readonly resolvedByActorId: ActorId | null;
  readonly approvalRefId: string | null;
}

export interface ReceivingSessionPlanResult {
  readonly ok: boolean;
  readonly code: ReceivingGovernanceErrorCode | null;
  readonly reason: string;
  readonly receivingSessionId: ReceivingSessionId;
  readonly status: ReceivingPlanStatus;
  readonly requestHashSha256: string | null;
  readonly idempotencyKey: string;
  readonly lines: readonly EvaluatedReceivingLine[];
  readonly discrepancies: readonly ReceivingDiscrepancyRecord[];
  readonly unresolvedDiscrepancyCount: number;
  readonly totalExpectedRemainingScaled: string;
  readonly totalObservedScaled: string;
  readonly totalAcceptedProposedScaled: string;
  readonly canProceedToAcceptanceGate: boolean;
  readonly isAvailableInventory: false;
  readonly isInventoryPosted: false;
  readonly invokesStockLedgerService: false;
  readonly warehousePostingEnabled: false;
}

export interface DiscrepancyResolutionRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseId: WarehouseId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly discrepancy: ReceivingDiscrepancyRecord;
  readonly targetResolution: Exclude<DiscrepancyResolutionStatus, 'unresolved'>;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly evidenceRefs: readonly string[];
  readonly reason: string;
}

export interface DiscrepancyResolutionDecision {
  readonly allowed: boolean;
  readonly code: ReceivingGovernanceErrorCode | null;
  readonly reason: string;
  readonly updatedDiscrepancy: ReceivingDiscrepancyRecord | null;
  readonly executesSupplierReturnOrWriteOff: false;
  readonly mutatesStockLedger: false;
}

/**
 * Future handover intent to P3.3 `StockLedgerService` — NEVER posts stock.
 */
export interface P33ReceivingLedgerHandoverLine {
  readonly expectedLineId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly receivingLocationId: WarehouseLocationId;
  readonly acceptedQtyScaled: string;
}

export interface P33ReceivingLedgerHandoverIntent {
  readonly contractVersion: typeof WAREHOUSE_RECEIVING_CONTRACT_VERSION;
  readonly receivingSessionId: ReceivingSessionId;
  readonly expectedDeliveryRefId: string;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly lines: readonly P33ReceivingLedgerHandoverLine[];
  readonly totalAcceptedScaled: string;
  readonly targetAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly gateFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly postingEnabled: false;
  readonly invokesStockLedgerService: false;
  readonly isAvailableInventory: false;
  readonly requiresSharedAcidUnitOfWork: true;
  readonly requiresDurableIdempotency: true;
  readonly requiresPersistedAuditSink: true;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
