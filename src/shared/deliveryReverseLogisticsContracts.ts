/**
 * P8.13 — Reverse Logistics & Warehouse Return Handover Contracts.
 *
 * Pure, DB-agnostic, immutable contracts connecting P8 delivery outcomes to
 * verified P7.07 (inspection), P7.13 (quarantine/quality disposition), and
 * P7.15 (warehouse return governance) contracts without duplicating or
 * bypassing inventory or P3.3 stock movement authority.
 *
 * DISTINCT LIFECYCLE BOUNDARIES (never collapsed):
 * 1. Driver declares goods for return.
 * 2. Return is prepared for handover.
 * 3. Warehouse physically receives goods.
 * 4. Warehouse verifies quantities and condition.
 * 5. P7 determines permitted disposition.
 * 6. P3.3 performs any authorized stock movement (never executed here).
 *
 * STRICT NON-CLAIMS:
 * - Driver declaration != warehouse receipt.
 * - Warehouse receipt != verified sellable stock.
 * - Inspection != inventory posting.
 * - Disposition approval != stock movement execution.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryTripId,
  type DeliveryTripStatus,
  type DeliveryTripStopId,
  type DispatchManifestLineId,
  type DriverReturnDeclarationId,
  type DriverReturnDeclarationStatus,
  type WarehouseReturnHandoverId,
  type WarehouseReturnHandoverStatus,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type {
  DiscrepancyResolutionId,
  InspectionSessionId,
} from './goodsInspectionQualityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  DispositionActionKind,
  DispositionRecommendationId,
  QuarantineCaseId,
} from './warehouseQualityContracts.ts';
import type {
  ReturnDispositionProposalAction,
  ReturnDispositionProposalId,
  ReturnInspectionId,
  ReturnSessionStatus,
  ReturnStockClassification,
  WarehouseReturnSessionId,
} from './warehouseReturnContracts.ts';

export const REVERSE_LOGISTICS_GOVERNANCE_VERSION = 'p8.13.v1' as const;

export const REVERSE_LOGISTICS_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  executesLiveWarehouseReceiving: false as const,
  executesLiveInspection: false as const,
  movesStockLedger: false as const,
  declarationIsWarehouseReceipt: false as const,
  warehouseReceiptIsSellableStock: false as const,
  inspectionIsInventoryPosting: false as const,
  dispositionApprovalIsStockMovement: false as const,
  issuesRefundOrCreditNote: false as const,
  postsFinancialOrKhataMutation: false as const,
  replacesP7ReturnAuthority: false as const,
  enablesWarehousePosting: false as const,
  mutatesP7Authority: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
  hasStockBalanceMutation: false as const,
});

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum ReverseLogisticsErrorCode {
  CrossTenantMismatch = 'DLV_REV_CROSS_TENANT_MISMATCH',
  WarehouseMismatch = 'DLV_REV_WAREHOUSE_MISMATCH',
  P7AuthorityUnavailable = 'DLV_REV_P7_AUTHORITY_UNAVAILABLE',
  InvalidQuantity = 'DLV_REV_INVALID_QUANTITY',
  OverDeclarationForbidden = 'DLV_REV_OVER_DECLARATION_FORBIDDEN',
  DoubleReceiptForbidden = 'DLV_REV_DOUBLE_RECEIPT_FORBIDDEN',
  ReceiptConservationMismatch = 'DLV_REV_RECEIPT_CONSERVATION_MISMATCH',
  DiscrepancyEvidenceRequired = 'DLV_REV_DISCREPANCY_EVIDENCE_REQUIRED',
  SkuUnitBatchMismatch = 'DLV_REV_SKU_UNIT_BATCH_MISMATCH',
  DuplicateLineRef = 'DLV_REV_DUPLICATE_LINE_REF',
  DuplicateOperation = 'DLV_REV_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_REV_IDEMPOTENCY_CONFLICT',
  StaleVersion = 'DLV_REV_STALE_VERSION',
  TerminalStateLocked = 'DLV_REV_TERMINAL_STATE_LOCKED',
  TripClosedUnresolvedReturn = 'DLV_REV_TRIP_CLOSED_UNRESOLVED_RETURN',
  InvalidTransition = 'DLV_REV_INVALID_TRANSITION',
  QuarantineRequired = 'DLV_REV_QUARANTINE_REQUIRED',
  UnsafeSaleableDisposition = 'DLV_REV_UNSAFE_SALEABLE_DISPOSITION',
  UnauthorizedDisposition = 'DLV_REV_UNAUTHORIZED_DISPOSITION',
  MissingReason = 'DLV_REV_MISSING_REASON',
  AuthUnavailable = 'DLV_REV_AUTH_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_REV_UNTRUSTED_AUTH_CLAIM',
  AiActorForbidden = 'DLV_REV_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_REV_SOD_VIOLATION',
  NonClaimBoundaryBreach = 'DLV_REV_NON_CLAIM_BREACH',
}

export interface ReverseLogisticsIssue {
  readonly code: ReverseLogisticsErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Immutable Return & Handover Contracts
// ---------------------------------------------------------------------------

export interface ReverseLogisticsLineInput {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly productId: ProductId;
  readonly expectedProductId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedBaseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expectedBatchId: BatchId | null;
  /** Exact BigInt scaled integer (`QUANTITY_SCALE = 1000`) from P8.12 not-delivered accounting. */
  readonly eligibleNotDeliveredQty: ScaledQuantity;
  readonly priorDeclaredReturnQty: ScaledQuantity;
  readonly declaredReturnQty: ScaledQuantity;
  readonly declarationReason: string;
  /** Physically received at warehouse dock (null if not yet physically received). */
  readonly priorPhysicallyReceivedQty: ScaledQuantity;
  readonly physicallyReceivedQty: ScaledQuantity | null;
  readonly disputedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly unreceivedOrUnresolvedQty: ScaledQuantity;
  /** Explicit authority evidence required when declaredReturnQty exceeds eligibleNotDeliveredQty. */
  readonly excessAuthorityEvidenceRef: string | null;
  readonly conditionClassification: ReturnStockClassification | null;
  readonly requiresQuarantine: boolean;
  readonly quarantineCaseId: QuarantineCaseId | null;
  readonly inspectionId: ReturnInspectionId | null;
  readonly inspectionSessionId: InspectionSessionId | null;
  readonly dispositionProposalId: ReturnDispositionProposalId | null;
  readonly dispositionRecommendationId: DispositionRecommendationId | null;
  readonly dispositionAction: ReturnDispositionProposalAction | null;
  readonly qualityDispositionAction: DispositionActionKind | null;
  readonly discrepancyResolutionId: DiscrepancyResolutionId | null;
  readonly exceptionRefId: DeliveryExceptionId | null;
}

export interface ReturnDeclarationHistoryRef {
  readonly declarationId: DriverReturnDeclarationId;
  readonly returnHandoverId: WarehouseReturnHandoverId | null;
  readonly physicallyReceivedByLineId: ReadonlyMap<DispatchManifestLineId, ScaledQuantity>;
  readonly recordedAtUtc: string;
  readonly reason: string;
}

export interface P7AuthorityAvailability {
  /** P7.15 warehouse return governance contract availability. */
  readonly p7ReturnGovernanceAvailable: boolean;
  /** P7.07 receiving/inspection contract availability. */
  readonly p7InspectionAvailable: boolean;
  /** P7.13 quarantine/quality disposition contract availability. */
  readonly p7QualityDispositionAvailable: boolean;
  /** P3.3 stock movement service availability (never executed in P8.13). */
  readonly p33StockMovementAvailable: boolean;
}

export interface ReverseLogisticsActors {
  readonly driverActorId: ActorId;
  readonly driverActorKind: ActorKind;
  readonly warehouseReceiverActorId: ActorId | null;
  readonly warehouseReceiverActorKind: ActorKind | null;
  readonly inspectorActorId: ActorId | null;
  readonly inspectorActorKind: ActorKind | null;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
}

export interface ReverseLogisticsAuthContext {
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export type ReverseLogisticsAction =
  | 'declare_return'
  | 'prepare_handover'
  | 'receive_physical_handover'
  | 'flag_handover_discrepancy'
  | 'close_physical_handover'
  | 'propose_disposition';

export interface EvaluateReverseLogisticsInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly action: ReverseLogisticsAction;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly expectedWarehouseId: WarehouseId;
  readonly tripId: DeliveryTripId;
  readonly tripStatus: DeliveryTripStatus;
  readonly declarationId: DriverReturnDeclarationId;
  readonly declarationTenantId: TenantId;
  readonly currentDeclarationStatus: DriverReturnDeclarationStatus;
  readonly targetDeclarationStatus: DriverReturnDeclarationStatus;
  readonly declarationVersion: number;
  readonly expectedDeclarationVersion: number;
  readonly returnHandoverId: WarehouseReturnHandoverId | null;
  readonly currentHandoverStatus: WarehouseReturnHandoverStatus | null;
  readonly targetHandoverStatus: WarehouseReturnHandoverStatus | null;
  readonly handoverVersion: number | null;
  readonly expectedHandoverVersion: number | null;
  readonly p7ReturnSessionId: WarehouseReturnSessionId | null;
  readonly p7ReturnSessionStatus: ReturnSessionStatus | null;
  readonly p7Authority: P7AuthorityAvailability;
  readonly lines: readonly ReverseLogisticsLineInput[];
  readonly priorReturnHistory: readonly ReturnDeclarationHistoryRef[];
  readonly existingHandoverIds: readonly WarehouseReturnHandoverId[];
  readonly actors: ReverseLogisticsActors;
  readonly auth: ReverseLogisticsAuthContext;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly evaluatedAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

/** 6 explicitly separated lifecycle boundary stages (never collapsed). */
export interface ReverseLogisticsLifecycleStages {
  readonly driverDeclaredForReturn: boolean;
  readonly preparedForHandover: boolean;
  readonly warehousePhysicallyReceived: boolean;
  readonly warehouseVerifiedQtyAndCondition: boolean;
  readonly p7DeterminedDisposition: boolean;
  /** Always false in P8.13 — P3.3 remains sole stock movement authority. */
  readonly p33AuthorizedStockMovement: false;
}

export interface ReverseLogisticsEvaluationResult {
  readonly governanceVersion: typeof REVERSE_LOGISTICS_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextDeclarationVersion: number | null;
  readonly nextHandoverVersion: number | null;
  readonly p804DeclarationTransitionAllowed: boolean;
  readonly p804HandoverTransitionAllowed: boolean;
  readonly p7AuthorityUnavailable: boolean;
  readonly conservationBalanced: boolean;
  readonly stages: ReverseLogisticsLifecycleStages;
  readonly preservedDeclarationHistoryIds: readonly DriverReturnDeclarationId[];
  readonly totalDeclaredQty: bigint;
  readonly totalPhysicallyReceivedQty: bigint;
  readonly totalDisputedOrDamagedQty: bigint;
  readonly totalUnreceivedOrUnresolvedQty: bigint;
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly ReverseLogisticsIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly executesLiveWarehouseReceiving: false;
  readonly executesLiveInspection: false;
  readonly movesStockLedger: false;
  readonly declarationIsWarehouseReceipt: false;
  readonly warehouseReceiptIsSellableStock: false;
  readonly inspectionIsInventoryPosting: false;
  readonly dispositionApprovalIsStockMovement: false;
  readonly issuesRefundOrCreditNote: false;
  readonly postsFinancialOrKhataMutation: false;
  readonly replacesP7ReturnAuthority: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesP7Authority: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
  readonly hasStockBalanceMutation: false;
}

// ---------------------------------------------------------------------------
// 12 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type ReverseLogisticsRecoveryScenario =
  | 'driver_return_exceeds_eligible_qty'
  | 'missing_physical_goods'
  | 'wrong_sku_unit_or_batch'
  | 'damaged_goods'
  | 'duplicate_warehouse_acknowledgement'
  | 'partial_physical_receipt'
  | 'driver_warehouse_quantity_disagreement'
  | 'interrupted_return_handover'
  | 'inspection_or_disposition_unavailable'
  | 'stale_return_version'
  | 'quarantine_requirement'
  | 'trip_closed_with_unresolved_returns';

export interface ReverseLogisticsRecoveryPlaybook {
  readonly scenario: ReverseLogisticsRecoveryScenario;
  readonly preservesOriginalDeclarationsAndAcks: true;
  readonly autoConvertsDeclaredToReceived: false;
  readonly autoPostsStockMovement: false;
  readonly autoMarksSaleable: false;
  readonly requiresExceptionOrReason: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly recommendedAction: string;
}

export const REVERSE_LOGISTICS_RECOVERY_PLAYBOOKS: Readonly<
  Record<ReverseLogisticsRecoveryScenario, ReverseLogisticsRecoveryPlaybook>
> = Object.freeze({
  driver_return_exceeds_eligible_qty: Object.freeze({
    scenario: 'driver_return_exceeds_eligible_qty',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Block over-declaration unless explicit excessAuthorityEvidenceRef is supplied; open DeliveryException preserving original P8.12 counts.',
  }),
  missing_physical_goods: Object.freeze({
    scenario: 'missing_physical_goods',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact shortfall in unreceivedOrUnresolvedQty, transition handover to handover_discrepancy, and escalate investigation exception.',
  }),
  wrong_sku_unit_or_batch: Object.freeze({
    scenario: 'wrong_sku_unit_or_batch',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Reject substitution immediately; hold goods in quarantine pending independent P7.07/P7.13 verification without altering expected SKU/unit/batch.',
  }),
  damaged_goods: Object.freeze({
    scenario: 'damaged_goods',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Track damagedQty explicitly, block restock_to_saleable/release_to_saleable, and route to P7.13 quarantine/disposition review.',
  }),
  duplicate_warehouse_acknowledgement: Object.freeze({
    scenario: 'duplicate_warehouse_acknowledgement',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject duplicate returnHandoverId or double receipt; return idempotent ack only when operationId and SHA-256 request hash match identically.',
  }),
  partial_physical_receipt: Object.freeze({
    scenario: 'partial_physical_receipt',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record exact physicallyReceivedQty and keep remainder in unreceivedOrUnresolvedQty with handover_discrepancy status.',
  }),
  driver_warehouse_quantity_disagreement: Object.freeze({
    scenario: 'driver_warehouse_quantity_disagreement',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Preserve both driver-declared and dock-counted quantities immutably; open DeliveryException requiring independent supervisor resolution.',
  }),
  interrupted_return_handover: Object.freeze({
    scenario: 'interrupted_return_handover',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Hold declaration in pending_warehouse_unload until dock handover resumes; never assume physical receipt occurred.',
  }),
  inspection_or_disposition_unavailable: Object.freeze({
    scenario: 'inspection_or_disposition_unavailable',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: false,
    requiresIndependentApproval: true,
    recommendedAction:
      'Fail closed with P7AuthorityUnavailable; retain goods uninspected in dock custody without inventing replacement P7 decisions.',
  }),
  stale_return_version: Object.freeze({
    scenario: 'stale_return_version',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject stale mutation; reload latest declaration and handover versions before re-evaluating.',
  }),
  quarantine_requirement: Object.freeze({
    scenario: 'quarantine_requirement',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Require P7.13 QuarantineCaseId and hold goods out of pickable/saleable stock until formal quality release.',
  }),
  trip_closed_with_unresolved_returns: Object.freeze({
    scenario: 'trip_closed_with_unresolved_returns',
    preservesOriginalDeclarationsAndAcks: true,
    autoConvertsDeclaredToReceived: false,
    autoPostsStockMovement: false,
    autoMarksSaleable: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Flag trip_closed_with_unresolved_returns exception retaining unreceivedOrUnresolvedQty explicitly; never silently drop returns on trip close.',
  }),
});

export function getReverseLogisticsRecoveryPlaybook(
  scenario: ReverseLogisticsRecoveryScenario,
): ReverseLogisticsRecoveryPlaybook {
  return REVERSE_LOGISTICS_RECOVERY_PLAYBOOKS[scenario];
}
